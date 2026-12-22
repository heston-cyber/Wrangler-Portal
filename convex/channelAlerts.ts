// Channels, phase 3 (Dec 22): who hears about a message, and how. A message in a channel (channels.ts post) starts two
// jobs: `ring` a few seconds later (the bell, a client's Inbox, phones) and `mail` two minutes later. `hear` first notes who
// it's for, so nobody let in afterwards is told of it. Both jobs then ask again who may open the channel and what they've
// read, so someone looking at it, or taken out of it, hears nothing.
//
// Who hears (`hears`), unless they muted the channel:
//   everyone       a message to them directly, or one that names them
//   the business   a client writing in a project's channel or to the business: the owners, and the team with Clients
//   a client       the business writing in their project's channel, or to them
// The rest of a project's or team's talk only shows as unread.
//
// One item and one email for each stretch someone hasn't read, not one a message (a new item after four hours, so a message
// that comes long after the first isn't missed). A mention, and each message of a direct
// conversation, still reaches the phone (a team member hears once of a client's). A phone alert never carries what was said, only who wrote and where: it goes
// through Apple and Google. The team's lists of what a client was sent (inbox.ts) don't say it either.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { previewHolds } from "./lib/email";
import { internalAction, internalMutation, internalQuery } from "./lib/functions";
import { alertClientApp, canPush, hasAppPhone } from "./lib/appPush";
import { postToInbox } from "./lib/inbox";
import { mailBrandOf } from "./lib/mail";
import { channelMail, messageMail } from "./lib/mails";
import { SITE } from "./lib/site";
import { prefsOf } from "./bell";
import { headOf, isStaff, opens, peopleOf, person, readOf, servesClients, type Channel, type Person } from "./channels";
import { deliverOnce } from "./invoiceReminders";

export const RING_AFTER = 10_000, MAIL_AFTER = 2 * 60_000;
const AGAIN = 4 * 3_600_000, CREW_AGAIN = 30 * 60_000, RETRY_AFTER = 10 * 60_000;
type Message = Doc<"channelMessages">;
type Heard = { p: Person; named: boolean; direct: boolean; from: number; read: number };

/** Whether this message is one this person is told about. */
function hears(c: Channel, m: Message, p: Person, alerts: Doc<"channelReads">["alerts"]) {
  if (alerts === "none") return null;
  const named = !!m.mentions?.includes(p.m._id), byClient = m.role === "client", theirs = c.kind === "project" || c.kind === "client";
  const direct = c.kind === "direct" || (c.kind === "client" && (byClient ? p.m.role === "owner" : p.m.role === "client"));
  const across = theirs && (byClient ? servesClients(p) : p.m.role === "client" && m.role !== "vendor");
  return named || direct || alerts === "all" || (across && alerts !== "mentions") ? { named, direct } : null;
}
const forWhom = { messageId: v.id("channelMessages"), to: v.array(v.id("memberships")) };
/** The message, its channel, and who should hear about it now: they can open it and haven't read that far. `only`: the
 *  people `hear` found when it was written. */
async function listeners(ctx: QueryCtx | MutationCtx, id: Id<"channelMessages">, only?: Id<"memberships">[]): Promise<{ m: Message; c: Channel; to: Heard[] } | null> {
  const m = await ctx.db.get(id), c = m ? await ctx.db.get(m.channelId) : null;
  if (!m || !c || !c.businessId) return null;
  const to: Heard[] = [];
  const people = only ? await Promise.all((await Promise.all(only.map((x) => ctx.db.get(x)))).filter((x) => !!x).map((x) => person(ctx, x!))) : await peopleOf(ctx, c);
  for (const p of people) {
    if (p.m._id === m.memberId) continue;
    const r = await readOf(ctx, c, p);
    if ((r?.readSeq ?? 0) >= m.seq) continue;
    const how = hears(c, m, p, r?.alerts), way = how && (await opens(ctx, p, c));
    if (how && way && way.from < m.seq) to.push({ p, ...how, from: way.from, read: Math.max(r?.readSeq ?? 0, way.from) });
  }
  return { m, c, to };
}
/** What the alert says: who wrote and where, never what. */
async function wording(ctx: QueryCtx | MutationCtx, c: Channel, m: Message, h: Heard) {
  const { title } = await headOf(ctx, c, h.p);
  const line = h.direct ? `${m.name} sent you a message` : c.kind === "client" && m.role === "client" && !h.named ? `${m.name} sent a message` : `${m.name} ${h.named ? "mentioned you" : "wrote"} in ${title}`;
  return { title, line, path: `/messages?channel=${c._id}&at=${m.seq - h.from}` };
}
/** Everything one person was told about one channel starts with this. */
const about = (channelId: Id<"channels">, memberId: Id<"memberships">) => `ch:${channelId}:${memberId}:`;
const upTo = (prefix: string) => `${prefix}\uffff`;
const inOrder = (n: number) => String(n).padStart(9, "0"); // so keys sort as the numbers do

/** Straight after a message: who it's for. */
export const hear = internalMutation({
  args: { messageId: v.id("channelMessages") },
  handler: async (ctx, { messageId }) => {
    const to = (await listeners(ctx, messageId))?.to.map((h) => h.p.m._id) ?? [];
    if (!to.length) return;
    await ctx.scheduler.runAfter(RING_AFTER, internal.channelAlerts.ring, { messageId, to });
    await ctx.scheduler.runAfter(MAIL_AFTER, internal.channelAlerts.mail, { messageId, to });
  },
});

export const ring = internalMutation({
  args: forWhom,
  handler: async (ctx, a): Promise<number> => {
    const x = await listeners(ctx, a.messageId, a.to);
    if (!x) return 0;
    const { m, c } = x, businessId = c.businessId!, now = Date.now();
    const name = (await ctx.db.get(businessId))?.name ?? "WranglerPortal", tag = `ch:${c._id}`;
    let told = 0;
    for (const h of x.to) {
      const { line, path } = await wording(ctx, c, m, h), body = line.slice(0, 160), stretch = `${about(c._id, h.p.m._id)}${inOrder(h.read)}:`, key = `${stretch}${inOrder(m.seq)}`;
      if (h.p.m.role === "client") {
        const had = await ctx.db.query("inboxItems").withIndex("by_key", (q) => q.gte("key", stretch).lt("key", upTo(stretch))).order("desc").first();
        if (!had || h.named || had.createdAt < now - AGAIN) await postToInbox(ctx, { businessId, email: h.p.m.email, kind: "message", title: line, text: c.kind === "client" ? m.text.slice(0, 200) : "Open it to read and reply.", link: path, linkLabel: "Read and reply", source: { module: "messages", id: String(c._id) }, key }); // their iPhone too
        else if (h.direct) await alertClientApp(ctx, { email: h.p.m.email, businessId, title: line, text: "", key });
        else continue;
        told++;
        continue;
      }
      const userId = h.p.userId;
      if (!userId) continue;
      if (h.p.m.role === "vendor") { // crew have no bell: the iPhone app, and the email
        if (!previewHolds(h.p.m.email) && (await hasAppPhone(ctx, userId))) { await ctx.scheduler.runAfter(0, internal.push.send, { userId, head: name, body, url: path, tag, business: businessId, appOnly: true }); told++; }
        continue;
      }
      const prefs = await prefsOf(ctx, userId, businessId);
      if (prefs.bellOff.has("channels")) continue;
      const had = await ctx.db.query("bellItems").withIndex("by_user_key", (q) => q.eq("userId", userId).gte("key", stretch).lt("key", upTo(stretch))).order("desc").first();
      if (!had || h.named || had.at < now - AGAIN) await ctx.db.insert("bellItems", { businessId, userId, kind: "channels", title: body, link: path, key, at: now });
      else if (!h.direct) continue;
      if (prefs.phoneOn.has("channels") && !previewHolds(h.p.m.email) && (await canPush(ctx, userId))) await ctx.scheduler.runAfter(0, internal.push.send, { userId, head: `${name} · Channels`, body, url: path, tag, business: businessId });
      told++;
    }
    return told;
  },
});

/** They've read to the end: what they were told about this channel is read too (the newest first; older ones already are). */
export async function quiet(ctx: MutationCtx, c: Channel, p: Person) {
  const all = about(c._id, p.m._id), readAt = Date.now();
  if (p.m.role === "client") {
    for (const i of await ctx.db.query("inboxItems").withIndex("by_key", (q) => q.gte("key", all).lt("key", upTo(all))).order("desc").take(200)) if (!i.readAt) await ctx.db.patch(i._id, { readAt });
  } else if (isStaff(p) && p.userId) {
    for (const i of await ctx.db.query("bellItems").withIndex("by_user_key", (q) => q.eq("userId", p.userId!).gte("key", all).lt("key", upTo(all))).order("desc").take(200)) if (!i.readAt) await ctx.db.patch(i._id, { readAt });
  }
}

// ---------- the email ----------

/** Who gets an email: whoever hears, but a client's message emails only the owners. The rest of the team has the bell and
 *  the phone for it, as they do for a client's messages today. Crew have no bell or Inbox, so what's said to them mails
 *  again in the same stretch, at most every half hour. */
export const mailData = internalQuery({
  args: forWhom,
  handler: async (ctx, a) => {
    const x = await listeners(ctx, a.messageId, a.to);
    if (!x) return null;
    const { m, c } = x, to = [];
    for (const h of x.to) {
      const mine = c.kind === "direct" || h.p.m.role === "client" || h.p.m.role === "owner";
      if (!mine && !h.named) continue;
      const { title, line, path } = await wording(ctx, c, m, h);
      to.push({ email: h.p.m.email, role: h.p.m.role, title, line, path, key: `chmail:${c._id}:${h.p.m._id}:${h.read}${h.p.m.role === "vendor" ? `:${Math.floor(m.createdAt / CREW_AGAIN)}` : ""}` });
    }
    return { businessId: c.businessId!, brand: await mailBrandOf(ctx, c.businessId!), kind: c.kind, sender: m.name, text: m.text, files: m.files.length, link: m.link?.label ?? null, more: c.seq - m.seq, to };
  },
});

export const mail = internalAction({
  args: { ...forWhom, again: v.optional(v.boolean()) },
  handler: async (ctx, { again, ...a }): Promise<number> => {
    const d = await ctx.runQuery(internal.channelAlerts.mailData, a);
    let sent = 0, failed = false;
    for (const r of d?.to ?? []) {
      const { brand, sender, files, more } = d!, link = `${SITE()}${r.path}`, text = d!.text || d!.link || "";
      const m = r.role === "client" ? messageMail(brand, { name: null, sender, about: d!.kind === "project" ? r.title : "", text, files, more, link, lead: false })
        : channelMail(brand, { line: r.line, sender, text, files, more, link });
      const kind = r.role === "client" ? "message" : r.role === "vendor" ? "channel_message_vendor" : "channel_message";
      // One that fails doesn't stop the others, and is tried once more; whoever got theirs isn't sent it twice.
      try { if ((await deliverOnce(ctx, r.key, kind, r.email, m, brand.replyTo, d!.businessId)) === "sent") sent++; }
      catch (e) { failed = true; console.error("channel email", String((e as Error).message).slice(0, 120)); }
    }
    if (failed && !again) await ctx.scheduler.runAfter(RETRY_AFTER, internal.channelAlerts.mail, { ...a, again: true });
    return sent;
  },
});
