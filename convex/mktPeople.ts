// Marketing › Threads › People: who the business may email. Only people who asked to hear from it (the email service
// closes an account that emails anyone else, and most countries' laws ask for the same), so adding someone means saying
// how they asked. Unsubscribing is theirs alone: nobody here can turn a person back on, and adding them again doesn't.
import { v, ConvexError } from "convex/values";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import { audit } from "./lib/audit";
import { okEmail } from "./lib/contacts";
import { randomToken } from "./lib/hash";
import { esc } from "./lib/mail";
import { cleanTags } from "./lib/noteBody";
import { find, marketing, oneLine, type Ctx } from "./lib/mkt";
import { requireAll } from "./lib/access";
import { page } from "./emails";

export const MAX_PEOPLE = 2000, KEPT = 5000, SHOWN = 200, ADD_MAX = 500;
type Contact = Doc<"mktContacts">;
const tagsArg = v.optional(v.array(v.string()));

/** Everyone kept here (removed people too: their choice still counts). At most KEPT, so one read is enough. */
const everyone = (ctx: Ctx, biz: Id<"businesses">) => ctx.db.query("mktContacts").withIndex("by_business", (q) => q.eq("businessId", biz)).take(KEPT);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** May this person get an email for these tags (none: everyone)? */
export const reaches = (c: Contact, tags: string[] | undefined) => c.status === "on" && !c.removedAt && (!tags?.length || !!c.tags?.some((t) => tags.some((x) => same(x, t))));
/** Who an email goes to. `leaveOut`: the ones it's a copy of, whose people already got its words (unless `everyone`).
 *  A group that was tried and never answered may have arrived, so those people count as having it. `waiting`: the places
 *  in those earlier emails that haven't gone yet. */
export async function whoGets(ctx: Ctx, biz: Id<"businesses">, x: Pick<Doc<"mktBlasts">, "tags" | "leaveOut" | "everyone">): Promise<{ who: Contact[]; waiting: Doc<"mktBlastSends">[] }> {
  const got = new Set<string>(), waiting: Doc<"mktBlastSends">[] = [];
  for (const id of x.leaveOut ?? []) {
    const p = (await ctx.db.get(id))?.pending, maybe = p?.open || p?.lost ? p.n : null;
    for (const s of await ctx.db.query("mktBlastSends").withIndex("by_blast", (q) => q.eq("blastId", id)).take(MAX_PEOPLE)) {
      if (s.state === "queued" && s.batch !== maybe) waiting.push(s);
      else if (s.state !== "skipped") got.add(s.contactId);
    }
  }
  return { who: (await everyone(ctx, biz)).filter((c) => reaches(c, x.tags) && (x.everyone || !got.has(c._id))), waiting };
}

export const list = query({
  args: { text: v.optional(v.string()), tag: v.optional(v.string()), show: v.optional(v.union(v.literal("on"), v.literal("off"))) },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    const all = (await everyone(ctx, biz)).filter((c) => !c.removedAt), tags = new Map<string, { name: string; count: number }>();
    for (const c of all) if (c.status === "on") for (const t of c.tags ?? []) { const k = t.toLowerCase(), x = tags.get(k); if (x) x.count++; else tags.set(k, { name: t, count: 1 }); }
    const text = (a.text ?? "").trim().toLowerCase().slice(0, 100);
    const found = all.filter((c) => (a.show === "off" ? c.status !== "on" : c.status === "on") && (!a.tag || c.tags?.some((t) => same(t, a.tag!))) && (!text || c.email.includes(text) || c.name?.toLowerCase().includes(text)))
      .sort((x, y) => (x.name || x.email).localeCompare(y.name || y.email));
    return {
      people: found.slice(0, SHOWN).map((c) => ({ _id: c._id, email: c.email, name: c.name ?? "", tags: c.tags ?? [], status: c.status, how: c.how, consentAt: c.consentAt, offAt: c.offAt ?? null })),
      found: found.length, on: all.filter((c) => c.status === "on").length, off: all.filter((c) => c.status !== "on").length,
      tags: [...tags.values()].sort((x, y) => x.name.localeCompare(y.name)),
    };
  },
});

/** How many people an email for these tags would reach right now (`blastId`: less those a copy leaves out). */
export const reach = query({
  args: { tags: v.array(v.string()), blastId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx), x = a.blastId ? await find(ctx, "mktBlasts", a.blastId) : null;
    return (await whoGets(ctx, biz, { tags: a.tags.slice(0, 50), leaveOut: x?.leaveOut, everyone: x?.everyone })).who.length;
  },
});

/** People on the business's client records, to pick from. Being a client isn't a yes, so none is picked to start. */
export const fromClients = query({
  args: {},
  handler: async (ctx) => {
    const { biz } = await marketing(ctx);
    await requireAll(ctx, "clients");
    const have = new Set((await everyone(ctx, biz)).filter((c) => !c.removedAt || c.status !== "on").map((c) => c.email));
    const names = new Map<string, string>(), out = new Map<string, { email: string; name: string; client: string }>();
    for (const p of await ctx.db.query("clientPeople").withIndex("by_business", (q) => q.eq("businessId", biz)).take(KEPT)) {
      const email = p.email.trim().toLowerCase();
      if (p.removedAt || have.has(email) || out.has(email) || !okEmail(email)) continue;
      if (!names.has(p.clientId)) names.set(p.clientId, (await ctx.db.get(p.clientId))?.name ?? "");
      out.set(email, { email, name: p.name ?? "", client: names.get(p.clientId)! });
    }
    return [...out.values()].sort((a, b) => a.client.localeCompare(b.client) || a.email.localeCompare(b.email));
  },
});

/** Adds people who said yes. `sure` is the box the page asks to be ticked; `how` is how they asked, kept on each. */
export const add = mutation({
  args: { people: v.array(v.object({ email: v.string(), name: v.string() })), how: v.string(), sure: v.boolean(), tags: tagsArg },
  handler: async (ctx, a): Promise<{ added: number; already: number; off: number; bad: number }> => {
    const { biz } = await marketing(ctx);
    const how = oneLine(a.how, 200);
    if (!a.sure || !how) throw new ConvexError("Say how these people asked to hear from you first.");
    if (a.people.length > ADD_MAX) throw new ConvexError(`Add up to ${ADD_MAX} people at a time.`);
    const tags = cleanTags((a.tags ?? []).slice(0, 50)), now = Date.now(), out = { added: 0, already: 0, off: 0, bad: 0 };
    const kept = await everyone(ctx, biz);
    let room = Math.min(MAX_PEOPLE - kept.filter((c) => c.status === "on" && !c.removedAt).length, KEPT - kept.length);
    for (const p of a.people) {
      const email = p.email.trim().toLowerCase(), name = oneLine(p.name, 100);
      if (!okEmail(email)) { out.bad++; continue; }
      const was = await ctx.db.query("mktContacts").withIndex("by_email", (q) => q.eq("businessId", biz).eq("email", email)).first();
      if (was && was.status !== "on") { out.off++; continue; } // they said stop (or it bounced): only they can undo that
      if (was && !was.removedAt) {
        out.already++;
        const all = [...(was.tags ?? [])];
        for (const t of tags) if (all.length < 10 && !all.some((x) => same(x, t))) all.push(t);
        if (all.length !== (was.tags ?? []).length || (!was.name && name)) await ctx.db.patch(was._id, { tags: all.length ? all : undefined, ...(!was.name && name ? { name } : {}) });
        continue;
      }
      if (room-- <= 0) throw new ConvexError(`That would be more than ${MAX_PEOPLE.toLocaleString("en-US")} people. Nobody in this group was added.`);
      if (was) await ctx.db.patch(was._id, { removedAt: undefined, name: name || undefined, tags: tags.length ? tags : undefined, how, consentAt: now });
      else await ctx.db.insert("mktContacts", { email, ...(name ? { name } : {}), ...(tags.length ? { tags } : {}), status: "on", how, consentAt: now, key: randomToken(24), createdAt: now });
      out.added++;
    }
    if (out.added) await audit(ctx, { kind: "settings", text: `added ${out.added} ${out.added === 1 ? "person" : "people"} to the email list (${how})`, where: "Marketing › Threads" });
    return out;
  },
});

const one = async (ctx: Ctx, raw: string) => {
  const id = ctx.db.normalizeId("mktContacts", raw), c = id ? await ctx.db.get(id) : null;
  if (!c || c.removedAt) throw new ConvexError("That person isn't on the list any more.");
  return c;
};
export const set = mutation({
  args: { contactId: v.string(), name: v.optional(v.string()), tags: tagsArg },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const c = await one(ctx, a.contactId), tags = a.tags && cleanTags(a.tags.slice(0, 50));
    await ctx.db.patch(c._id, { ...(a.name !== undefined ? { name: oneLine(a.name, 100) || undefined } : {}), ...(tags ? { tags: tags.length ? tags : undefined } : {}) });
    return null;
  },
});
/** They asked in person, or by replying: the same as pressing Unsubscribe themselves. */
export const stop = mutation({
  args: { contactId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const c = await one(ctx, a.contactId);
    if (c.status === "on") await ctx.db.patch(c._id, { status: "off", offAt: Date.now() });
    return null;
  },
});
export const remove = mutation({
  args: { contactId: v.string() },
  handler: async (ctx, a) => {
    await marketing(ctx);
    const c = await one(ctx, a.contactId);
    await ctx.db.patch(c._id, { removedAt: Date.now(), name: undefined, tags: undefined });
    return null;
  },
});

// ---------- the unsubscribe link in every blast ----------
// Found by the link's own long random key, and only ever changes that one person. GET shows a button (mail scanners
// follow links; they don't press buttons); POST does it, which is also what a mail app's own Unsubscribe button sends.

const keyed = (ctx: Ctx, key: string) => ctx.db.query("mktContacts").withIndex("by_key", (q) => q.eq("key", key)).unique();
export const byKey = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, a) => { const c = await keyed(ctx, a.key), b = c?.businessId ? await ctx.db.get(c.businessId) : null; return c && { from: b?.name ?? "this business", status: c.status }; },
});
export const choose = internalMutation({
  args: { key: v.string(), on: v.boolean(), sendId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const c = await keyed(ctx, a.key);
    if (!c) return null;
    if (a.on && c.status === "off") await ctx.db.patch(c._id, { status: "on", offAt: undefined, consentAt: Date.now() });
    if (!a.on && c.status === "on") {
      await ctx.db.patch(c._id, { status: "off", offAt: Date.now() });
      // Counted on the email they left from, when the link says which and it really was theirs.
      const id = a.sendId ? ctx.db.normalizeId("mktBlastSends", a.sendId) : null, s = id ? await ctx.db.get(id) : null, x = s && s.contactId === c._id ? await ctx.db.get(s.blastId) : null;
      if (x) await ctx.db.patch(x._id, { counts: { ...x.counts, off: x.counts.off + 1 } });
    }
    return null;
  },
});

export const stopUrl = (key: string, sendId?: string) => `${process.env.CONVEX_SITE_URL ?? ""}/blast/stop?k=${encodeURIComponent(key)}${sendId ? `&s=${encodeURIComponent(sendId)}` : ""}`;
const BTN = "font:400 15px/15px 'Industry','Saira',-apple-system,Helvetica,Arial,sans-serif;border-radius:12px;height:44px;padding:0 20px;cursor:pointer;";
export const stopPage = httpAction(async (ctx, req) => {
  const u = new URL(req.url), key = u.searchParams.get("k") ?? "", sendId = (u.searchParams.get("s") ?? "").slice(0, 64), undo = u.searchParams.get("undo") === "1";
  const html = (s: string, b: string, status = 200, icon: "mail" | "check" | "alert" = "mail") => new Response(page(s, b, icon), { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  const wrong = () => html("That link isn't right.", "Use the link at the bottom of the email, whole.", 404, "alert");
  if (!key || key.length > 64) return wrong();
  const was = await ctx.runQuery(internal.mktPeople.byKey, { key });
  if (!was) return wrong();
  const from = esc(was.from), form = (label: string, extra: string, quiet = false) => `<form method="post" action="${esc(u.pathname)}?k=${encodeURIComponent(key)}${sendId ? `&amp;s=${encodeURIComponent(sendId)}` : ""}${extra}" style="margin:0"><button style="${BTN}${quiet ? "background:none;color:var(--tx);border:1px solid var(--line)" : "background:#E10600;color:#fff;border:0"}">${label}</button></form>`;
  if (req.method === "POST") {
    await ctx.runMutation(internal.mktPeople.choose, { key, on: undo, ...(sendId ? { sendId } : {}) });
    if (undo) return html("You're back on the list.", was.status === "off" ? `${from} can email you again.` : "Nothing needed changing.", 200, "check");
  } else if (was.status === "on") {
    return html(`Stop emails from ${from}?`, `${form("Yes, stop them", "")}<span style="display:block;margin-top:16px;font-size:13px;color:var(--se)">This stops their news and offers. Emails about work you have with them, like invoices, still arrive.</span>`);
  }
  return html("Done. You're off the list.", `${from} won't send you news and offers any more.<div style="margin-top:16px">${was.status === "on" || was.status === "off" ? form("I didn't mean to, undo", "&amp;undo=1", true) : ""}</div>`, 200, "check");
});
