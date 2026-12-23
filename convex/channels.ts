// Channels (Heston, Dec 20: "a simple messenger like slack with channels", for everyone, clients too; Figma page
// "CH · Channels (Messages)" 1360:20522). Phase 1 (Dec 22): the records, who may open what, and the functions the pages
// and the apps use. Who hears about a message is in channelAlerts.ts (phase 3). Today's Messages
// (messages.ts) works as before until Heston moves its conversations over. Leads keep their private-link chat there.
//
// Who may open a channel is worked out on every call by `opens`, and nowhere else:
//   project  an owner; a team member with Projects on (an Editor only on projects they're assigned to); the client's
//            people who can open the project in the portal (after a move to another client, from the move on); crew who
//            were added while booked on it and still are, from the moment they were added
//   team     an owner; the team and crew who were added. Never a client
//   direct   its two people, both of the team or crew
//   client   that one client person; an owner; a team member with Clients and leads on (not an Editor)
//
// A person is a membership: one business, one role (MT3). Someone in two businesses is two people here, and someone
// removed and invited back starts with nothing. Every answer about a channel a caller can't open is the same as for one
// that doesn't exist.
import { v, ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { projectsFor, viewerOf, whyNobody } from "./lib/access";
import { placesOf, type Place } from "./lib/place";
import { ROLE_NAMES, assignedOnly, cleanPerms, isTeamRole, type Perm } from "./lib/perms";
import { bump, bumpDay } from "./lib/rate";
import { fileLink } from "./lib/fileLinks";
import { hasAccess } from "./lib/inbox";
import { coversProject, shareState } from "./lib/shareAccess";
import { checkFiles, tidy } from "./messages";
import { myProjects, portalPeople } from "./projects";
import { asVendor } from "./vendorPortal";
import { linkIn } from "./lib/linkTags";
import { claimUpload, isClaimed } from "./lib/fileOwners";
import { demoFlag } from "./lib/demo";
import { internal } from "./_generated/api";
import { quiet } from "./channelAlerts";

type Ctx = QueryCtx | MutationCtx;
export type Channel = Doc<"channels">;
export type Person = { m: Place; userId: Id<"users"> | null; name: string };
const PAGE = 40;
const LISTED = 150; // of each kind in the list: the ones written in last
const MAX_PEOPLE = 100;
const GONE = "This channel isn't here any more.";
export const LEFT = "Someone who left";
export const biz = v.optional(v.id("businesses")); // which of the businesses they work for a vendor means, as in vendorPortal.ts

// ---------- people ----------

export async function person(ctx: Ctx, m: Place): Promise<Person> {
  const u = m.userId ? await ctx.db.get(m.userId) : await ctx.db.query("users").withIndex("email", (q) => q.eq("email", m.email)).first();
  return { m, userId: u?._id ?? null, name: (u?.name as string | undefined)?.trim() || roleName(m) }; // never a piece of their email
}
/** Who is calling, as a member of the business they're in now (a vendor: of the one they name). */
export async function caller(ctx: Ctx, businessId?: Id<"businesses">): Promise<Person> {
  const me = await viewerOf(ctx);
  if (me.kind === "nobody" && me.paused && businessId) { // MT4: the business they're in is paused; crew may name another
    const x = await asVendor(ctx, businessId), at = (await placesOf(ctx, x.email)).find((m) => m.businessId === x.biz && m.role === "vendor");
    if (at) return await person(ctx, at);
  }
  if (me.kind === "nobody") throw await whyNobody(ctx, me);
  const b = me.kind === "vendor" ? (await asVendor(ctx, businessId)).biz : me.businessId;
  const m = b && (!businessId || businessId === b) ? (await placesOf(ctx, me.email)).find((x) => x.businessId === b && x.role === me.kind) : null;
  if (!m) throw new ConvexError("Not allowed.");
  return await person(ctx, m);
}
/** A client's login that is in no business now (taken out of their only one, or an invite they haven't accepted): their
 *  menu still offers Messages, so what it asks is answered with nothing instead of refused. */
export const nowhere = async (ctx: Ctx) => { const me = await viewerOf(ctx); return me.kind === "client" && !me.businessId; };
/** Someone else, by their member id: only a live member of the caller's own business. */
export async function memberIn(ctx: Ctx, me: Person, id: string): Promise<Person | null> {
  const mid = ctx.db.normalizeId("memberships", id);
  const m = mid ? await ctx.db.get(mid) : null;
  return m && live(m) && m.businessId === me.m.businessId ? await person(ctx, m) : null;
}
const live = (m: Place) => !m.revokedAt && (m.role !== "team" || isTeamRole(m.teamRole));
export const isStaff = (p: Person) => p.m.role === "owner" || p.m.role === "team";
const permsOf = (p: Person) => (p.m.role === "team" && isTeamRole(p.m.teamRole) ? cleanPerms(p.m.teamRole, p.m.perms) : null);
const can = (p: Person, perm: Perm) => p.m.role === "owner" || !!permsOf(p)?.[perm];
/** The owner, or a team member who isn't held to assigned projects (not an Editor). */
const seesAll = (p: Person) => p.m.role === "owner" || (p.m.role === "team" && isTeamRole(p.m.teamRole) && !assignedOnly(p.m.teamRole));
export const servesClients = (p: Person) => seesAll(p) && can(p, "clients");
const roleName = (m: Place) => (m.role === "team" && isTeamRole(m.teamRole) ? ROLE_NAMES[m.teamRole] : m.role === "owner" ? "Owner" : m.role === "client" ? "Client" : "Crew");
const shown = (p: Person) => ({ id: p.m._id, name: p.name, role: roleName(p.m) });
/** The projects a team member may open: null for all of them, none without the Projects switch. */
async function projectSet(ctx: Ctx, p: Person): Promise<Set<string> | null> {
  if (p.m.role === "owner") return null;
  const perms = permsOf(p);
  if (!perms?.projects || !p.userId || !isTeamRole(p.m.teamRole)) return new Set();
  return await projectsFor(ctx, { userId: p.userId, name: p.name, email: p.m.email, team: { businessId: p.m.businessId, role: p.m.teamRole, perms, membershipId: p.m._id } });
}
/** The crew with an accepted booking on this project, by email, and since when without a gap: a booking is changed by
 *  making a new one and cancelling the old, so one accepted before the last one ended carries on from it. */
async function crewOn(ctx: Ctx, projectId: Id<"projects">) {
  const spans = new Map<Id<"vendors">, Array<[from: number, to: number]>>(), out = new Map<string, number>();
  for (const k of await ctx.db.query("vendorBookings").withIndex("by_project", (q) => q.eq("projectId", projectId)).collect()) {
    const to = k.status === "accepted" ? Infinity : k.status === "cancelled" && k.answeredAt ? k.cancelledAt ?? 0 : 0;
    if (to) spans.set(k.vendorId, [...(spans.get(k.vendorId) ?? []), [k.answeredAt ?? k.createdAt, to]]);
  }
  for (const [id, all] of spans) {
    let at = 0, end = -1;
    for (const [from, to] of all.sort((a, b) => a[0] - b[0])) { if (from > end) at = from; end = Math.max(end, to); }
    if (end !== Infinity) continue; // not booked now
    const x = await ctx.db.get(id);
    if (x?.email && !x.archivedAt) out.set(x.email.trim().toLowerCase(), at);
  }
  return out;
}
/** Whether a client's person can open this project in the portal: myProjects' rule, asked about one project. */
async function clientOpens(ctx: Ctx, p: Person, project: Doc<"projects">) {
  for (const m of await ctx.db.query("shareMembers").withIndex("by_email", (q) => q.eq("email", p.m.email)).collect()) {
    const s = await ctx.db.get(m.shareId);
    if (s && !shareState(s) && coversProject(s, project)) return await hasAccess(ctx, p.m.businessId, p.m.email);
  }
  return false;
}

// ---------- who may open a channel ----------

const rowOf = (ctx: Ctx, c: Channel, p: Person) => ctx.db.query("channelMembers").withIndex("by_channel", (q) => q.eq("channelId", c._id).eq("memberId", p.m._id)).first();
export const readOf = (ctx: Ctx, c: Channel, p: Person) => ctx.db.query("channelReads").withIndex("by_channel", (q) => q.eq("channelId", c._id).eq("memberId", p.m._id)).first();

/** What a caller asking about many channels, or many people, has already read: the projects this one person may open
 *  (null: all), or who is on this one channel's project. */
type Known = { projects?: Set<string> | null; crew?: Map<string, number>; clients?: Set<string> };

/** The one rule: whether this person may open this channel, the message number they read from (0: all of it), and since
 *  when (0: always): what isn't a message, a pinned address, is shown only to who was here when it was put there. */
export async function opens(ctx: Ctx, p: Person, c: Channel, known: Known = {}): Promise<{ from: number; since: number } | null> {
  if (c.businessId !== p.m.businessId || !live(p.m)) return null;
  const all = { from: 0, since: 0 };
  if (c.kind === "project") {
    const project = c.projectId ? await ctx.db.get(c.projectId) : null;
    if (!project) return null;
    if (isStaff(p)) { const only = known.projects !== undefined ? known.projects : await projectSet(ctx, p); return !only || only.has(project._id) ? all : null; }
    if (p.m.role === "client") {
      const theirs = known.projects ? known.projects.has(project._id) : known.clients ? known.clients.has(p.m.email) : await clientOpens(ctx, p, project);
      return theirs ? { from: c.clientFromSeq ?? 0, since: c.clientFromAt ?? 0 } : null;
    }
    // Booked since before they were added: someone cancelled and booked again has to be added again, and starts there.
    const row = await rowOf(ctx, c, p);
    return row && ((known.crew ?? (await crewOn(ctx, project._id))).get(p.m.email) ?? Infinity) <= row.addedAt ? { from: row.fromSeq, since: row.addedAt } : null;
  }
  if (c.kind === "client") return p.m.role === "client" ? (c.clientMemberId === p.m._id ? all : null) : servesClients(p) ? all : null;
  if (p.m.role === "client") return null;
  if (c.kind === "team" && p.m.role === "owner") return all;
  return (await rowOf(ctx, c, p)) ? all : null;
}
/** The caller and a channel they may open, or null for the channel. */
export async function mine(ctx: Ctx, channelId: string) {
  const id = ctx.db.normalizeId("channels", channelId);
  const c = id ? await ctx.db.get(id) : null; // another business's is invisible here
  const who = await viewerOf(ctx), me = await caller(ctx, who.kind === "vendor" || (who.kind === "nobody" && who.paused) ? c?.businessId : undefined);
  const way = c ? await opens(ctx, me, c) : null;
  return c && way ? { me, c, ...way } : { me, c: null, from: 0, since: 0 };
}
/** The same for a change: refused when there's no such channel for them. */
export async function must(ctx: MutationCtx, channelId: Id<"channels">) {
  const x = await mine(ctx, channelId);
  if (!x.c) throw new ConvexError(GONE);
  return { me: x.me, c: x.c, from: x.from };
}
/** The same for changing who is in a channel, or its name: never a client, crew or an Editor, whatever they name. */
async function toRun(ctx: MutationCtx, channelId: Id<"channels">, crewToo = true) {
  const x = await mine(ctx, channelId);
  if (!seesAll(x.me)) throw new ConvexError("Not allowed.");
  if (!x.c) throw new ConvexError(GONE);
  if (!runs(x.me, x.c) && !(crewToo && crewsIt(x.me, x.c))) throw new ConvexError("Not allowed.");
  return { me: x.me, c: x.c };
}
/** The other person of a direct message, while they're still in the business. */
async function other(ctx: Ctx, c: Channel, me: Person) {
  const row = (await ctx.db.query("channelMembers").withIndex("by_channel", (q) => q.eq("channelId", c._id)).collect()).find((r) => r.memberId !== me.m._id);
  return row ? await memberIn(ctx, me, row.memberId) : null;
}
/** Why nobody can write in it now, or null. */
export async function shut(ctx: Ctx, c: Channel, me: Person): Promise<"archived" | "left" | null> {
  if (c.archivedAt) return "archived";
  if (c.kind === "project") return c.projectId && (await ctx.db.get(c.projectId))?.doneAt ? "archived" : null;
  if (c.kind === "direct") return (await other(ctx, c, me)) ? null : "left";
  if (c.kind === "client") return c.clientMemberId && (await memberIn(ctx, me, c.clientMemberId)) ? null : "left";
  return null;
}

/** Everyone who can open it now. */
export async function peopleOf(ctx: Ctx, c: Channel): Promise<Person[]> {
  const team = (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", c.businessId!)).collect()).filter(live);
  const project = c.kind === "project" && c.projectId ? await ctx.db.get(c.projectId) : null;
  const known: Known = project ? { clients: new Set((await portalPeople(ctx, project)).map((x) => x.email.toLowerCase())), crew: await crewOn(ctx, project._id) } : {};
  const added = new Set((await ctx.db.query("channelMembers").withIndex("by_channel", (q) => q.eq("channelId", c._id)).collect()).map((r) => r.memberId));
  const maybe = team.filter((m) => m.role === "owner" || m.role === "team" || added.has(m._id) || m._id === c.clientMemberId || (m.role === "client" && known.clients?.has(m.email)));
  const out: Person[] = [];
  for (const m of maybe) { const p = await person(ctx, m); if (await opens(ctx, p, c, known)) out.push(p); }
  const order = { owner: 0, team: 1, client: 2, vendor: 3 };
  return out.sort((a, b) => order[a.m.role] - order[b.m.role] || a.name.localeCompare(b.name));
}

// ---------- reading ----------

export async function headOf(ctx: Ctx, c: Channel, me: Person): Promise<{ title: string; sub: string }> {
  const business = async () => (await ctx.db.get(me.m.businessId))?.name ?? "";
  if (c.kind === "team") return { title: c.name ?? "Channel", sub: "" };
  if (c.kind === "project") {
    const p = c.projectId ? await ctx.db.get(c.projectId) : null;
    // The job number and the client's name are the business's own; a client or crew sees whose project it is instead.
    return { title: p?.name ?? "Project", sub: isStaff(me) ? p?.client ?? "" : await business() };
  }
  if (c.kind === "client") {
    if (me.m.role === "client") return { title: await business(), sub: "" };
    const m = c.clientMemberId ? await ctx.db.get(c.clientMemberId) : null;
    return { title: m ? (await person(ctx, m)).name : LEFT, sub: "Client" };
  }
  const o = await other(ctx, c, me);
  return { title: o?.name ?? LEFT, sub: o ? roleName(o.m) : "" };
}
const alertsOf = (r: Doc<"channelReads"> | null) => r?.alerts ?? "usual" as const; // what channelAlerts.ts tells everyone
function unreadOf(c: Channel, r: Doc<"channelReads"> | null, from: number) {
  const seen = Math.max(r?.readSeq ?? 0, from);
  return { unread: Math.max(0, c.seq - seen), mention: (r?.mentionSeq ?? 0) > seen };
}

/** The channels this person can open, the ones written in last first. */
export async function openTo(ctx: Ctx, me: Person): Promise<Array<{ c: Channel; from: number }>> {
  const found = new Map<string, Channel>();
  const keep = (c: Channel | null) => { if (c) found.set(c._id, c); };
  const latest = async (kind: Channel["kind"]) => { for (const c of await ctx.db.query("channels").withIndex("by_business_kind_last", (q) => q.eq("businessId", me.m.businessId).eq("kind", kind)).order("desc").take(LISTED)) keep(c); };
  const newest = (cs: Channel[]) => cs.sort((a, b) => b.lastAt - a.lastAt).slice(0, LISTED).forEach(keep);
  const onProjects = async (ids: Iterable<string>) => {
    const cs: Channel[] = [];
    for (const id of ids) { const c = await ctx.db.query("channels").withIndex("by_project", (q) => q.eq("projectId", id as Id<"projects">)).first(); if (c) cs.push(c); }
    newest(cs);
  };
  const known: Known = {};
  if (isStaff(me)) {
    const only = known.projects = await projectSet(ctx, me);
    if (only) await onProjects(only); else await latest("project");
    if (me.m.role === "owner") await latest("team");
    if (servesClients(me)) await latest("client");
  }
  if (me.m.role === "client") {
    keep(await ctx.db.query("channels").withIndex("by_client_member", (q) => q.eq("clientMemberId", me.m._id)).first());
    known.projects = new Set((await myProjects(ctx as QueryCtx, me.m.email)).keys());
    await onProjects(known.projects);
  }
  const added: Channel[] = [];
  for (const r of await ctx.db.query("channelMembers").withIndex("by_business_member", (q) => q.eq("businessId", me.m.businessId).eq("memberId", me.m._id)).order("desc").take(LISTED * 2)) { const c = await ctx.db.get(r.channelId); if (c) added.push(c); }
  newest(added);
  const out = [];
  for (const c of [...found.values()].sort((a, b) => b.lastAt - a.lastAt)) {
    const way = await opens(ctx, me, c, known); // however it was found, the one rule decides
    if (way) out.push({ c, from: way.from });
  }
  return out;
}

/** The list (CH1, CH9): the pages split it by kind into Projects, Team channels and Direct messages. */
export const list = query({
  args: { businessId: biz },
  handler: async (ctx, { businessId }) => {
    if (await nowhere(ctx)) return { me: null, channels: [], canMake: false };
    const me = await caller(ctx, businessId);
    const out = [];
    for (const { c, from } of await openTo(ctx, me)) {
      const r = await readOf(ctx, c, me);
      const some = c.seq > from; // crew added later don't see what was said before, here either
      out.push({
        _id: c._id, kind: c.kind, ...(await headOf(ctx, c, me)), projectId: c.projectId ?? null, archived: (await shut(ctx, c, me)) === "archived",
        lastAt: some ? c.lastAt : null, lastText: some ? c.lastText : "", lastName: some ? c.lastName ?? null : null, lastMine: some && c.lastBy === me.m._id, ...unreadOf(c, r, from), alerts: alertsOf(r),
      });
    }
    return { me: shown(me), channels: out, canMake: seesAll(me) };
  },
});

/** The side menu's count: channels with something new, and with a mention (one set to no alerts counts only a mention). */
export const unread = query({
  args: { businessId: biz },
  handler: async (ctx, { businessId }) => {
    const none = { channels: 0, mentions: 0 };
    const v0 = await viewerOf(ctx);
    if ((v0.kind === "nobody" && !(v0.paused && businessId)) || (v0.kind !== "nobody" && v0.kind !== "vendor" && !v0.businessId)) return none; // the menu asks for everyone
    const me = await caller(ctx, businessId).catch((e) => { if (e instanceof ConvexError) return null; throw e; }); // crew no business has any more
    if (!me) return none;
    for (const { c, from } of await openTo(ctx, me)) {
      const r = await readOf(ctx, c, me);
      const u = unreadOf(c, r, from);
      if (u.mention) none.mentions++;
      if (u.mention || (u.unread && alertsOf(r) !== "none")) none.channels++;
    }
    return none;
  },
});

// Each address is a 10 to 20 minute link: someone taken out keeps none that works.
export const fileView = async (f: Doc<"channelMessages">["files"][number]) => ({
  name: f.name, size: f.size, type: f.type, url: await fileLink(f.storageId, f.name), thumb: f.thumb ? await fileLink(f.thumb, "preview") : null, w: f.w ?? null, h: f.h ?? null, secs: f.secs ?? null,
});
const previewView = async (p: NonNullable<Doc<"channelMessages">["previews"]>[number]) => ({ url: p.url, site: p.site, title: p.title, text: p.text ?? null, image: p.image ? await fileLink(p.image, "preview") : null });

// Message numbers go out, and come back in, counted from where this person starts: crew aren't told how much was said before.
/** One channel (CH2, CH4, CH7, CH12). `before`: earlier messages. `at`: the page around one message (an alert opens it
 *  there). `fresh` changes nothing here: a page left open sends a new one every ten minutes, so it's asked again and its
 *  file links still work. */
export const get = query({
  args: { channelId: v.string(), before: v.optional(v.number()), at: v.optional(v.number()), fresh: v.optional(v.number()) },
  handler: async (ctx, a) => {
    if (await nowhere(ctx)) return null;
    const { me, c, from } = await mine(ctx, a.channelId);
    if (!c) return null;
    const top = Math.min(c.seq + 1, from + (a.at !== undefined ? a.at + PAGE / 2 : a.before ?? Infinity));
    const rows = await ctx.db.query("channelMessages").withIndex("by_channel", (q) => q.eq("channelId", c._id).gt("seq", from).lt("seq", top)).order("desc").take(PAGE + 1);
    const page = rows.slice(0, PAGE).reverse();
    const messages = [], names = new Map<string, string>();
    const nameOf = async (id: Id<"memberships">) => { if (!names.has(id)) names.set(id, (await memberIn(ctx, me, id))?.name ?? LEFT); return names.get(id)!; };
    for (const m of page) messages.push({
      _id: m._id, seq: m.seq - from, mine: m.memberId === me.m._id, by: { id: m.memberId, name: m.name, role: m.role }, text: m.text, at: m.createdAt,
      files: await Promise.all(m.files.map(fileView)), link: m.link ?? null, mentions: m.mentions ?? [], mentionsMe: !!m.mentions?.includes(me.m._id),
      previews: await Promise.all((m.previews ?? []).map(previewView)),
      reactions: await Promise.all((m.reactions ?? []).map(async (r) => ({ emoji: r.emoji, n: r.by.length, mine: r.by.includes(me.m._id), names: await Promise.all(r.by.filter((x) => x !== me.m._id).slice(0, 12).map(nameOf)) /* the others' */ }))),
    });
    // "Seen by": who else has read the channel's last message.
    const last = page.at(-1);
    const seenBy: string[] = [];
    let seenAt = 0; // when the latest of them read it
    const known: Known = last && c.kind === "project" && c.projectId ? { crew: await crewOn(ctx, c.projectId) } : {};
    if (last && last.seq === c.seq) for (const r of await ctx.db.query("channelReads").withIndex("by_channel", (q) => q.eq("channelId", c._id)).collect()) {
      if (r.readSeq < last.seq || !r.readAt || r.memberId === me.m._id || r.memberId === last.memberId) continue;
      const p = await memberIn(ctx, me, r.memberId);
      if (p && ((await opens(ctx, p, c, known))?.from ?? Infinity) < last.seq) { seenBy.push(p.name); seenAt = Math.max(seenAt, r.readAt); }
    }
    const r = await readOf(ctx, c, me), why = await shut(ctx, c, me);
    return {
      _id: c._id, kind: c.kind, ...(await headOf(ctx, c, me)), projectId: c.projectId ?? null, me: me.m._id, canWrite: !why, shut: why, alerts: alertsOf(r),
      readSeq: Math.max(r?.readSeq ?? 0, from) - from, seq: c.seq - from, messages, more: rows.length > PAGE, newer: !!last && last.seq < c.seq, seenBy, seenAt: seenAt || null,
    };
  },
});

/** Channel info (CH6, CH11), and the names the @ picker offers (CH3a). */
export const info = query({
  args: { channelId: v.string() },
  handler: async (ctx, { channelId }) => {
    if (await nowhere(ctx)) return null;
    const { me, c, from } = await mine(ctx, channelId);
    if (!c) return null;
    const r = await readOf(ctx, c, me);
    const shared = await ctx.db.query("channelMessages").withIndex("by_channel_shared", (q) => q.eq("channelId", c._id).eq("shared", true).gt("seq", from)).take(200);
    return {
      _id: c._id, kind: c.kind, ...(await headOf(ctx, c, me)), projectId: c.projectId ?? null, archived: (await shut(ctx, c, me)) === "archived", alerts: alertsOf(r),
      files: shared.reduce((n, m) => n + m.files.length + (m.link ? 1 : 0), 0),
      people: (await peopleOf(ctx, c)).map((p) => ({ ...shown(p), me: p.m._id === me.m._id })),
      canEdit: runs(me, c), canAdd: runs(me, c) || crewsIt(me, c), canLeave: await mayLeave(ctx, me, c),
    };
  },
});

/** The channel's files and links, newest first. */
export const files = query({
  args: { channelId: v.string(), fresh: v.optional(v.number()) },
  handler: async (ctx, { channelId }) => {
    if (await nowhere(ctx)) return null;
    const { c, from } = await mine(ctx, channelId);
    if (!c) return null;
    const out = [];
    for (const m of await ctx.db.query("channelMessages").withIndex("by_channel_shared", (q) => q.eq("channelId", c._id).eq("shared", true).gt("seq", from)).order("desc").take(100))
      out.push({ seq: m.seq - from, name: m.name, at: m.createdAt, files: await Promise.all(m.files.map(fileView)), link: m.link ?? null });
    return out;
  },
});

// ---------- who may change a channel, and who may be written to ----------

/** A team channel is run by who made it and by the owners. */
export const runs = (me: Person, c: Channel) => c.kind === "team" && seesAll(me) && (me.m.role === "owner" || c.makerId === me.m._id);
/** Booked crew are added to a project's channel by someone who books crew. */
const crewsIt = (me: Person, c: Channel) => c.kind === "project" && seesAll(me) && can(me, "production");
/** Who may write a channel's description and pin things to its top: whoever runs a team channel; on a project's, an owner
 *  or a team member on it who isn't an Editor; with a client, whoever serves clients; in a direct message, both. */
export const tends = (me: Person, c: Channel) => (c.kind === "team" ? runs(me, c) : c.kind === "direct" || (c.kind === "client" ? servesClients(me) : seesAll(me)));
const mayLeave = async (ctx: Ctx, me: Person, c: Channel) => c.kind !== "direct" && !(c.kind === "team" && me.m.role === "owner") && !!(await rowOf(ctx, c, me));
/** Whether someone may be put in a team channel by this person: the team; crew only by someone who sees Production. */
const addable = (me: Person, m: Place) => m._id !== me.m._id && (m.role === "team" || (m.role === "vendor" && can(me, "production")));
/** Whether this person may start a direct message with someone. Crew write to the owners; a client to the business. */
function reachable(me: Person, m: Place) {
  if (m._id === me.m._id) return false;
  if (me.m.role === "vendor") return m.role === "owner";
  if (!isStaff(me)) return false;
  return m.role === "owner" || m.role === "team" || (m.role === "vendor" ? can(me, "production") : servesClients(me));
}

/** New message and Add people (CH5, CH6): who this person may write to, or may add to this channel; and the projects
 *  they could open a channel on. */
export const people = query({
  args: { channelId: v.optional(v.string()), businessId: biz },
  handler: async (ctx, { channelId, businessId }) => {
    const none = { people: [] as ReturnType<typeof shown>[], projects: [] as Array<{ _id: Id<"projects">; name: string }>, business: false };
    if (await nowhere(ctx)) return none;
    if (channelId !== undefined) {
      const { me, c } = await mine(ctx, channelId);
      if (!c || !(runs(me, c) || crewsIt(me, c))) return none;
      const inIt = new Set((await peopleOf(ctx, c)).map((p) => p.m._id));
      const ok = await mayAdd(ctx, me, c);
      return { ...none, people: (await everyone(ctx, me, (m) => !inIt.has(m._id) && ok(m))).map(shown) };
    }
    const me = await caller(ctx, businessId);
    if (me.m.role === "client") {
      const projects = [...(await myProjects(ctx as QueryCtx, me.m.email)).values()].filter((x) => x.project.businessId === me.m.businessId && !x.project.doneAt);
      return { ...none, projects: projects.map((x) => ({ _id: x.project._id, name: x.project.name })), business: true };
    }
    const out = (await everyone(ctx, me, (m) => reachable(me, m))).map(shown);
    if (me.m.role === "vendor") return { ...none, people: out };
    const only = await projectSet(ctx, me);
    const projects = only ? await Promise.all([...only].map((id) => ctx.db.get(id as Id<"projects">))) : await ctx.db.query("projects").withIndex("by_business", (q) => q.eq("businessId", me.m.businessId)).order("desc").take(200);
    return { ...none, people: out, projects: projects.filter((p) => !!p && !p.doneAt).map((p) => ({ _id: p!._id, name: p!.name })) };
  },
});
/** The business's members this person could ever be offered (clients only to someone who serves them). */
async function everyone(ctx: Ctx, me: Person, ok: (m: Place) => boolean) {
  const rows = (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", me.m.businessId)).collect()).filter((m) => live(m) && ok(m) && (m.role !== "client" || servesClients(me)) && (m.role !== "vendor" || can(me, "production")));
  const out = [];
  for (const m of rows) out.push(await person(ctx, m));
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
/** Who this person may add to this channel. */
async function mayAdd(ctx: Ctx, me: Person, c: Channel): Promise<(m: Place) => boolean> {
  if (runs(me, c)) return (m) => addable(me, m);
  const crew = crewsIt(me, c) && c.projectId ? await crewOn(ctx, c.projectId) : new Map<string, number>();
  return (m) => m.role === "vendor" && crew.has(m.email);
}

// ---------- opening and making channels ----------

const blank = (now: number) => ({ seq: 0, lastAt: now, lastText: "", createdAt: now });
async function add(ctx: MutationCtx, c: Channel, p: Person, fromSeq: number, known?: Known) {
  if (await rowOf(ctx, c, p)) {
    if (await opens(ctx, p, c, known)) return;
    await drop(ctx, c, p.m._id); // crew booked again since: they start from now
  }
  const who = { channelId: c._id, memberId: p.m._id, ...(p.userId ? { userId: p.userId } : {}) };
  await ctx.db.insert("channelMembers", { ...who, fromSeq, addedAt: Date.now() });
  if (!(await readOf(ctx, c, p))) await ctx.db.insert("channelReads", { ...who, readSeq: c.seq, readAt: 0 }); // what came before isn't "new" to them, nor "seen" by them
}

/** A project's channel: opened by anyone who can open the project, made the first time. */
export const openProject = mutation({
  args: { projectId: v.id("projects"), businessId: biz },
  handler: async (ctx, { projectId, businessId }) => {
    const me = await caller(ctx, businessId);
    const p = await ctx.db.get(projectId);
    const have = p ? await ctx.db.query("channels").withIndex("by_project", (q) => q.eq("projectId", p._id)).first() : null;
    if (have && (await opens(ctx, me, have))) return have._id;
    const only = isStaff(me) ? await projectSet(ctx, me) : new Set(me.m.role === "client" ? [...(await myProjects(ctx as unknown as QueryCtx, me.m.email)).keys()] : []);
    if (!p || have || p.businessId !== me.m.businessId || (only && !only.has(p._id))) throw new ConvexError("That project isn't here any more.");
    if (p.doneAt) throw new ConvexError("That project is done, so it can't start a channel.");
    await bump(ctx, "channelMake", me.m._id);
    return await ctx.db.insert("channels", { businessId: me.m.businessId, kind: "project", projectId: p._id, ...blank(Date.now()) });
  },
});

/** A direct message with someone; a client leaves `person` out and gets theirs with the business. */
export const openDirect = mutation({
  args: { person: v.optional(v.id("memberships")), businessId: biz },
  handler: async (ctx, a) => {
    const me = await caller(ctx, a.businessId);
    const p = me.m.role === "client" ? (a.person ? null : me) : a.person ? await memberIn(ctx, me, a.person) : null;
    if (!p || (me.m.role !== "client" && !reachable(me, p.m))) throw new ConvexError("You can't start a message with them.");
    if (p.m.role === "client") {
      const have = await ctx.db.query("channels").withIndex("by_client_member", (q) => q.eq("clientMemberId", p.m._id)).first();
      if (have) return have._id;
      await bump(ctx, "channelMake", me.m._id);
      return await ctx.db.insert("channels", { businessId: me.m.businessId, kind: "client", clientMemberId: p.m._id, ...blank(Date.now()) });
    }
    const pair = [me.m._id, p.m._id].sort().join(" ");
    const have = await ctx.db.query("channels").withIndex("by_business_pair", (q) => q.eq("businessId", me.m.businessId).eq("pair", pair)).first();
    if (have) return have._id;
    await bump(ctx, "channelMake", me.m._id);
    const id = await ctx.db.insert("channels", { businessId: me.m.businessId, kind: "direct", pair, ...blank(Date.now()) });
    const c = (await ctx.db.get(id))!;
    await add(ctx, c, me, 0);
    await add(ctx, c, p, 0);
    return id;
  },
});

const channelName = (s: string) => {
  const n = tidy(s).replace(/\s+/g, " ").replace(/^#\s*/, "").slice(0, 60).trim();
  if (!n) throw new ConvexError("Give the channel a name.");
  return n;
};
/** Who was picked, each one checked: one that can't be added refuses the whole thing. (An owner is always in, so naming one is fine.) */
async function picked(ctx: MutationCtx, me: Person, ids: Id<"memberships">[], ok: (m: Place) => boolean) {
  if (ids.length > MAX_PEOPLE) throw new ConvexError(`Up to ${MAX_PEOPLE} people at a time.`);
  const out: Person[] = [];
  for (const id of new Set(ids)) {
    const p = await memberIn(ctx, me, id);
    if (!p || !(p.m.role === "owner" || ok(p.m))) throw new ConvexError("Someone you picked can't be added to this channel.");
    out.push(p);
  }
  return out;
}

/** A new team channel (CH5): the owner, or a team member who isn't an Editor. */
export const createTeam = mutation({
  args: { name: v.string(), people: v.array(v.id("memberships")) },
  handler: async (ctx, a) => {
    const me = await caller(ctx);
    if (!seesAll(me)) throw new ConvexError("Not allowed.");
    const name = channelName(a.name);
    const who = await picked(ctx, me, a.people, (m) => addable(me, m));
    await bump(ctx, "channelMake", me.m._id);
    const id = await ctx.db.insert("channels", { businessId: me.m.businessId, kind: "team", name, makerId: me.m._id, ...blank(Date.now()) });
    const c = (await ctx.db.get(id))!;
    for (const p of [me, ...who]) if (p.m.role !== "owner") await add(ctx, c, p, 0); // owners are always in
    return id;
  },
});

/** A team channel's name, or archiving it (read-only, and back). */
export const update = mutation({
  args: { channelId: v.id("channels"), name: v.optional(v.string()), archived: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const { c } = await toRun(ctx, a.channelId, false);
    await ctx.db.patch(c._id, { ...(a.name !== undefined ? { name: channelName(a.name) } : {}), ...(a.archived !== undefined ? { archivedAt: a.archived ? c.archivedAt ?? Date.now() : undefined } : {}) });
  },
});

export const addPeople = mutation({
  args: { channelId: v.id("channels"), people: v.array(v.id("memberships")) },
  handler: async (ctx, a) => {
    const { me, c } = await toRun(ctx, a.channelId);
    if ((await shut(ctx, c, me)) === "archived") throw new ConvexError("This channel is archived.");
    const known: Known = c.kind === "project" && c.projectId ? { crew: await crewOn(ctx, c.projectId) } : {};
    // Crew on a project's channel read from here on: what the client and the team said before isn't theirs.
    for (const p of await picked(ctx, me, a.people, await mayAdd(ctx, me, c))) if (p.m.role !== "owner") await add(ctx, c, p, c.kind === "project" ? c.seq : 0, known);
  },
});

async function drop(ctx: MutationCtx, c: Channel, memberId: Id<"memberships">) {
  for (const t of ["channelMembers", "channelReads"] as const)
    for (const r of await ctx.db.query(t).withIndex("by_channel", (q) => q.eq("channelId", c._id).eq("memberId", memberId)).collect()) await ctx.db.delete(r._id);
}
/** Takes out someone who was added. The owners, a project's team and the client's people are in it by what they are. */
export const removePerson = mutation({ whenReadOnly: true,
  args: { channelId: v.id("channels"), person: v.id("memberships") },
  handler: async (ctx, a) => {
    const { me, c } = await toRun(ctx, a.channelId);
    const p = await memberIn(ctx, me, a.person);
    if (!p || p.m.role === "owner" || !(await rowOf(ctx, c, p))) throw new ConvexError("They weren't added to this channel, so they can't be taken out here.");
    await drop(ctx, c, a.person);
  },
});
export const leave = mutation({ whenReadOnly: true,
  args: { channelId: v.id("channels") },
  handler: async (ctx, { channelId }) => {
    const { me, c } = await must(ctx, channelId);
    if (!(await mayLeave(ctx, me, c))) throw new ConvexError("You can't leave this one. You can turn its alerts off instead.");
    await drop(ctx, c, me.m._id);
  },
});

// ---------- writing and reading marks ----------

/** This person's own marks on a channel, made if they have none. Never lets them in (`opens` doesn't look here). */
async function mark(ctx: MutationCtx, c: Channel, p: Person, set: Partial<Pick<Doc<"channelReads">, "readSeq" | "readAt" | "mentionSeq" | "alerts">>) {
  const r = await readOf(ctx, c, p);
  if (r) await ctx.db.patch(r._id, set);
  else await ctx.db.insert("channelReads", { channelId: c._id, memberId: p.m._id, ...(p.userId ? { userId: p.userId } : {}), readSeq: 0, readAt: 0, ...set });
}

/** Read up to a message (the last one, when none is named). Never moves back. */
export const read = mutation({ whenReadOnly: true,
  args: { channelId: v.id("channels"), seq: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { me, c, from } = await must(ctx, a.channelId);
    const to = Math.min(from + Math.floor(a.seq ?? Infinity), c.seq), r = await readOf(ctx, c, me);
    if (to > (r?.readSeq ?? 0) || (r && !r.readAt && to === r.readSeq)) await mark(ctx, c, me, { readSeq: to, readAt: Date.now() });
    if (to === c.seq) await quiet(ctx, c, me);
  },
});

export const setAlerts = mutation({ whenReadOnly: true,
  args: { channelId: v.id("channels"), alerts: v.union(v.literal("all"), v.literal("mentions"), v.literal("none"), v.literal("usual")) },
  handler: async (ctx, a) => {
    const { me, c } = await must(ctx, a.channelId);
    await mark(ctx, c, me, { alerts: a.alerts === "usual" ? undefined : a.alerts });
  },
});

/** An upload address for a file to attach in this channel. */
export const uploadUrl = mutation({
  args: { channelId: v.id("channels") },
  handler: async (ctx, { channelId }) => {
    const { me, c } = await must(ctx, channelId);
    if (await shut(ctx, c, me)) throw new ConvexError("Nobody can write in this channel now.");
    await bump(ctx, "msgUpload", String(me.userId));
    return await ctx.storage.generateUploadUrl();
  },
});

const PICTURE = /^image\/(jpeg|png|webp)$/i, THUMB_BYTES = 600_000;
const whole = (n: number | undefined, max: number) => (n !== undefined && Number.isFinite(n) && n >= 1 ? Math.min(Math.round(n), max) : undefined);
/** A picture's or a video's small picture, its shape and its length, as the sender's device made them. Only ever for looks:
 *  anything not right about it is left out and the message still goes. */
async function smallPicture(ctx: MutationCtx, me: Person, type: string, x: { thumb?: Id<"_storage">; w?: number; h?: number; secs?: number }) {
  if (!/^(image|video)\//i.test(type)) return {};
  const w = whole(x.w, 20_000), h = whole(x.h, 20_000), secs = /^video\//i.test(type) ? whole(x.secs, 86_400) : undefined;
  const meta = x.thumb ? await ctx.db.system.get(x.thumb) : null;
  const good = !!meta && meta.size <= THUMB_BYTES && PICTURE.test(meta.contentType ?? "") && meta._creationTime > Date.now() - 30 * 60_000
    && !(await isClaimed(ctx, meta._id)) && !(await ctx.db.query("msgUploads").withIndex("by_storage", (q) => q.eq("storageId", meta._id)).first());
  if (good) { await claimUpload(ctx, meta._id, me.m.businessId, "message"); await ctx.db.insert("msgUploads", { storageId: meta._id, by: `user:${me.userId}`, at: Date.now() }); }
  return { ...(good ? { held: meta._id } : {}), // shown once the server has seen that it is a small picture (linkPreview.ts small)
    ...(w && h ? { w, h } : {}), ...(secs ? { secs } : {}) };
}
/** Has the server look at the first web address in a message, for its small card (linkPreview.ts). Past the hour's or the
 *  day's count it isn't looked at: the message is sent all the same. */
async function lookAt(ctx: MutationCtx, me: Person, messageId: Id<"channelMessages">, text: string) {
  const url = demoFlag() ? null : linkIn(text);
  if (!url) return;
  try { await bump(ctx, "linkLookMinute", `${me.userId}:${Math.floor(Date.now() / 60_000)}`); await bump(ctx, "linkLook", String(me.userId)); await bumpDay(ctx, "linkLookDay", me.m.businessId); } catch { return; }
  await ctx.scheduler.runAfter(0, internal.linkPreview.look, { messageId, url });
}

const PATH = /^\/(?![/\\])[^\s\\]{0,300}$/; // a page of the portal, never another site
export const post = mutation({
  args: {
    channelId: v.id("channels"), text: v.string(), files: v.optional(v.array(v.object({ storageId: v.id("_storage"), name: v.string(), thumb: v.optional(v.id("_storage")), w: v.optional(v.number()), h: v.optional(v.number()), secs: v.optional(v.number()) }))),
    link: v.optional(v.object({ label: v.string(), path: v.string() })), mentions: v.optional(v.array(v.id("memberships"))),
  },
  handler: async (ctx, a): Promise<{ error: string | null; seq: number | null }> => {
    const { me, c, from } = await must(ctx, a.channelId);
    const why = await shut(ctx, c, me);
    if (why) throw new ConvexError(why === "archived" ? "This channel is archived, so nobody can write in it." : "They aren't here any more, so nobody can write in this one.");
    const text = tidy(a.text);
    if (!text && !a.files?.length && !a.link) throw new ConvexError("Write a message.");
    if (a.link && !isStaff(me)) throw new ConvexError("Not allowed."); // a card that opens a page of the portal is the business's to send
    if (a.link && !PATH.test(a.link.path)) throw new ConvexError("Only a page of the portal can be linked here. Paste other links in the message.");
    if ((a.mentions?.length ?? 0) > 20) throw new ConvexError("Up to 20 people can be mentioned in one message.");
    const f = await checkFiles(ctx, (a.files ?? []).map(({ storageId, name }) => ({ storageId, name })), `user:${me.userId}`, me.m.businessId);
    if (f.error) return { error: f.error, seq: null };
    const sent: Doc<"channelMessages">["files"] = [];
    for (const [i, x] of f.files.entries()) sent.push({ ...x, ...(await smallPicture(ctx, me, x.type, a.files![i])) });
    await bump(ctx, "msgSend", String(me.userId));
    // Only people who can open the channel are mentioned: a mention never tells anyone else it's there.
    const named: Person[] = [];
    for (const id of new Set(a.mentions ?? [])) { const p = id === me.m._id ? null : await memberIn(ctx, me, id); if (p && (await opens(ctx, p, c))) named.push(p); }
    const seq = c.seq + 1, now = Date.now();
    const link = a.link ? { label: tidy(a.link.label).replace(/\s+/g, " ").slice(0, 120) || "Link", path: a.link.path } : undefined;
    const id = await ctx.db.insert("channelMessages", {
      channelId: c._id, seq, memberId: me.m._id, ...(me.userId ? { userId: me.userId } : {}), role: me.m.role, name: me.name, text, files: sent,
      ...(link ? { link } : {}), ...(named.length ? { mentions: named.map((p) => p.m._id) } : {}), shared: !!link || f.files.length > 0, createdAt: now,
    });
    const n = f.files.length;
    await ctx.db.patch(c._id, { seq, lastAt: now, lastName: me.name, lastBy: me.m._id, lastText: text ? text.replace(/\s+/g, " ").slice(0, 140) : n ? `${n} ${n === 1 ? "file" : "files"}` : link!.label });
    await mark(ctx, c, me, { readSeq: seq, readAt: now }); // writing reads it
    for (const p of named) await mark(ctx, c, p, { mentionSeq: seq });
    await quiet(ctx, c, me);
    await ctx.scheduler.runAfter(0, internal.channelAlerts.hear, { messageId: id });
    await lookAt(ctx, me, id, text);
    if (sent.some((x) => x.held)) await ctx.scheduler.runAfter(0, internal.linkPreview.small, { messageId: id });
    return { error: null, seq: seq - from };
  },
});
