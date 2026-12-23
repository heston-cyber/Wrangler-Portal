// Marketing › Planner (MK2, Dec 22): the posts a business plans for Instagram, TikTok and YouTube, from idea to posted.
// Nothing here posts anything. A scheduled post is picked up at its time by publish.ts (MK4), which posts it to the
// connected accounts or reminds a person to; whoever posts one themselves says so here (markPosted).
//
// Who may do what: every function needs the Marketing switch (off for every role until the owner turns it on). Approving
// is the owner's alone, unless the owner turned approval off for the business. Picking from Review needs Review too, a
// project's Dropbox needs Projects, and a client's name needs Clients, as everywhere else. The rules a post follows are
// in lib/posts.ts, which the page uses as well.
//
// The words live in their own table (postBodies), so a board of posts never reads them.
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { internalQuery, mutation, query, action } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll, requireOwner, type Me } from "./lib/access";
import { howItGoes } from "./lib/postHow";
import { businessInScope } from "./lib/business";
import { label } from "./lib/bookingRows";
import { audit } from "./lib/audit";
import { claimUpload, deleteFile } from "./lib/fileOwners";
import { signStillUrl, signedThumbUrl, versionMedia } from "./lib/media";
import { tidyName } from "./lib/noteBody";
import { addDays, isDay, isTime } from "./lib/gcal";
import { connects } from "./lib/social";
import { approvalOff, bodyOf, sendingNow, stillInReview, withLines, wordsOf } from "./lib/postRows";
import {
  MAX_COVER_BYTES, MAX_MEDIA, MAX_PHOTO_BYTES, MAX_TITLE, MAX_VIDEO_BYTES, PLATFORM_NAMES, STATUS_NAMES,
  checklistOf, cleanWords, isFormat, kindOf, momentFor, postLink, problemsOf, whyNot, type Status, type Words,
} from "./lib/posts";

type Ctx = QueryCtx | MutationCtx;
type Post = Doc<"posts">;
type Media = Post["media"][number];
const OPEN: Status[] = ["idea", "drafting", "review", "approved", "scheduled"];
const OPEN_MAX = 300, POSTED_MAX = 100, FOUND_MAX = 100;
const GONE = "That post isn't here any more.";
const LOCKED = "It's posted, so it's locked. Duplicate it to post it again.";
const SENDING = "WP is posting it right now. Give it a few minutes.";
/** Not while WP is posting it: what goes up is what was approved, and nothing half changed. */
const notNow = (p: Post) => { if (sendingNow(p)) throw new ConvexError(SENDING); };
const who = (me: Me) => me.name?.trim() || me.email;
const platform = v.union(v.literal("instagram"), v.literal("tiktok"), v.literal("youtube"));
const status = v.union(v.literal("idea"), v.literal("drafting"), v.literal("review"), v.literal("approved"), v.literal("scheduled"), v.literal("posted"));

async function postOf(ctx: Ctx, postId: string): Promise<Post | null> {
  const id = ctx.db.normalizeId("posts", postId);
  return id ? await ctx.db.get(id) : null;
}
async function mustHave(ctx: Ctx, postId: string): Promise<Post> {
  const p = await postOf(ctx, postId);
  if (!p) throw new ConvexError(GONE);
  return p;
}
async function editable(ctx: Ctx, postId: string): Promise<Post> {
  const p = await mustHave(ctx, postId);
  if (p.status === "posted") throw new ConvexError(LOCKED);
  notNow(p);
  return p;
}
const can = async (ctx: Ctx, perm: "clients" | "projects" | "review") => { try { await requireAll(ctx, perm); return true; } catch { return false; } };

// ---------- reading ----------

/** A small picture of one item: its cover frame, its own thumbnail, or the Review cut's. */
async function thumbOf(ctx: Ctx, m: Media | undefined, cover?: Post["cover"]): Promise<string | null> {
  if (!m) return null;
  if (cover?.storageId && cover.mediaId === m.id) return await ctx.storage.getUrl(cover.storageId);
  if (m.thumbId) return await ctx.storage.getUrl(m.thumbId);
  if (m.source === "upload" && m.kind === "photo" && m.storageId) return await ctx.storage.getUrl(m.storageId);
  const ver = m.versionId ? await ctx.db.get(m.versionId) : null;
  return ver ? (await signStillUrl(ver.posterUrl)) ?? (await signedThumbUrl(ver)) : null;
}

async function rowsOf(ctx: Ctx, posts: Post[], names: boolean, off: boolean) {
  const clients = new Map<string, string | null>();
  if (names) for (const p of posts) if (p.clientId && !clients.has(p.clientId)) clients.set(p.clientId, (await ctx.db.get(p.clientId))?.name ?? null);
  return await Promise.all(posts.map(async (p) => ({
    _id: p._id, title: p.title, status: p.status, places: p.places, day: p.day ?? null, time: p.time ?? null, at: p.at ?? null,
    checks: { done: p.checks.done + (!off && p.approvedAt ? 1 : 0), of: p.checks.of + (off ? 0 : 1) }, problem: p.problem ?? null, by: p.createdBy, stamp: p.stamp ?? 0, changed: p.status === "review" && (p.stamp ?? 0) > (p.sentStamp ?? 0), updatedAt: p.updatedAt, postedAt: p.postedAt ?? null, posted: (p.results ?? []).map((r) => r.platform), sends: p.sends ?? [],
    notes: !!p.hasNotes, media: p.media.length, kind: p.media[0]?.kind ?? null, seconds: p.media.length === 1 ? p.media[0]!.seconds ?? null : null,
    thumb: await thumbOf(ctx, p.media[0], p.cover), client: p.clientId && clients.get(p.clientId) ? { _id: p.clientId, name: clients.get(p.clientId)! } : null,
  })));
}

/** The Planner: every open post, and the latest posted ones. With `month` (YYYY-MM): only what's set for that month, or
 *  was posted in it. */
export const list = query({
  args: { month: v.optional(v.string()) },
  handler: async (ctx, { month }) => {
    const me = await requireAll(ctx, "marketing");
    const biz = businessInScope(ctx);
    const off = await approvalOff(ctx), rules = { owner: !me.team, approvalOff: off };
    if (!biz) return { posts: [], more: false, ...rules };
    const from = month ? momentFor(`${month}-01`, "00:00") : null;
    if (month && from === null) throw new ConvexError("Pick a month.");
    const [y, m] = (month ?? "2000-01").split("-").map(Number) as [number, number];
    const to = month ? momentFor(m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`, "00:00")! : 0;
    const open: Post[] = [];
    for (const s of OPEN) open.push(...await (month
      ? ctx.db.query("posts").withIndex("by_business_day", (q) => q.eq("businessId", biz).eq("status", s).gte("day", `${month}-01`).lte("day", `${month}-31`))
      : ctx.db.query("posts").withIndex("by_business_status", (q) => q.eq("businessId", biz).eq("status", s)).order("desc")).take(OPEN_MAX));
    const posted = await ctx.db.query("posts").withIndex("by_business_posted", (q) => {
      const x = q.eq("businessId", biz).eq("status", "posted");
      return from === null ? x : x.gte("postedAt", from).lt("postedAt", to);
    }).order("desc").take(from === null ? POSTED_MAX : OPEN_MAX);
    const full = OPEN.some((s) => open.filter((p) => p.status === s).length === OPEN_MAX);
    return { posts: await rowsOf(ctx, [...open, ...posted], await can(ctx, "clients"), off), more: full || posted.length === (from === null ? POSTED_MAX : OPEN_MAX), ...rules };
  },
});

/** Marketing › Calendar (MK3): the posts set for these days (a posted one on the day it went up), and the approved ones
 *  with no day yet. Up to 62 days at a time: a month's grid is 42. */
export const range = query({
  args: { from: v.string(), to: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "marketing");
    if (!isDay(a.from) || !isDay(a.to) || a.to < a.from) throw new ConvexError("Pick the days to show.");
    const to = a.to > addDays(a.from, 61) ? addDays(a.from, 61) : a.to;
    const biz = businessInScope(ctx), off = await approvalOff(ctx), rules = { owner: !me.team, approvalOff: off };
    if (!biz) return { posts: [], waiting: [], more: false, moreWaiting: false, ...rules };
    const names = await can(ctx, "clients");
    const set: Post[] = [];
    let more = false;
    const keep = (rows: Post[]) => { more ||= rows.length === OPEN_MAX; return rows; };
    for (const s of OPEN) set.push(...keep(await ctx.db.query("posts").withIndex("by_business_day", (q) => q.eq("businessId", biz).eq("status", s).gte("day", a.from).lte("day", to)).take(OPEN_MAX)));
    const posted = keep(await ctx.db.query("posts").withIndex("by_business_posted", (q) => q.eq("businessId", biz).eq("status", "posted").gte("postedAt", momentFor(a.from, "00:00")!).lt("postedAt", momentFor(addDays(to, 1), "00:00")!)).take(OPEN_MAX));
    const waiting = await ctx.db.query("posts").withIndex("by_business_day", (q) => q.eq("businessId", biz).eq("status", "approved").eq("day", undefined)).order("desc").take(POSTED_MAX);
    return { posts: await rowsOf(ctx, [...set, ...posted], names, off), waiting: await rowsOf(ctx, waiting, names, off), more, moreWaiting: waiting.length === POSTED_MAX, ...rules };
  },
});

/** One post with everything on it. null when it's gone (or another business's: the same answer). */
export const get = query({
  args: { postId: v.string() },
  handler: async (ctx, { postId }) => {
    const me = await requireAll(ctx, "marketing");
    const p = await postOf(ctx, postId);
    if (!p) return null;
    const names = await can(ctx, "clients");
    const b = await bodyOf(ctx, p), w = wordsOf(b), off = await approvalOff(ctx);
    const media = [];
    for (const m of p.media) {
      const ver = m.versionId ? await ctx.db.get(m.versionId) : null;
      const vid = ver ? await ctx.db.get(ver.videoId) : null;
      const newest = ver ? await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", ver.videoId)).order("desc").filter((q) => q.eq(q.field("status"), "ready")).first() : null;
      const links = ver ? await versionMedia(ver) : null;
      const small = links ? Object.entries(links.mp4).map(([h, url]) => ({ h: +h, url })).sort((a, c) => a.h - c.h) : [];
      media.push({
        id: m.id, source: m.source, kind: m.kind, name: vid ? vid.title : m.name, version: ver?.number ?? null, seconds: m.seconds ?? null, size: m.size ?? null,
        gone: m.source === "review" && !vid, newer: newest && ver && newest.number > ver.number ? newest.number : null, thumb: await thumbOf(ctx, m), hasThumb: m.source === "review" || !!m.thumbId || (m.source === "upload" && m.kind === "photo"),
        // Something to play or show here. A Dropbox file's link is asked for when it's wanted (fileUrl).
        url: m.source === "upload" && m.storageId ? await ctx.storage.getUrl(m.storageId) : links ? small.find((x) => x.h >= 720)?.url ?? links.quality?.q1080 ?? small.at(-1)?.url ?? links.file ?? links.scrub?.mp4 ?? null : null,
      });
    }
    const [row] = await rowsOf(ctx, [p], names, off);
    return {
      ...row!, how: p.status === "posted" ? [] : await howItGoes(ctx, p), words: w, rev: p.rev, mediaList: media, cover: p.cover ? { mediaId: p.cover.mediaId, at: p.cover.at, url: p.cover.storageId ? await ctx.storage.getUrl(p.cover.storageId) : null } : null,
      approvedBy: p.approvedBy ?? null, approvedAt: p.approvedAt ?? null, results: p.results ?? [], log: b?.log ?? [], createdAt: p.createdAt,
      owner: !me.team, approvalOff: off, canClient: names, canReview: await can(ctx, "review"), canDropbox: await can(ctx, "projects"),
    };
  },
});

// ---------- writing ----------

/** Saves a change to a post: its checklist and first problem are worked out again, its Activity gets a line, and a post
 *  that was ready goes back to Drafting when the change means it needs another look. Returns what to tell the person. */
async function settle(ctx: MutationCtx, me: Me, p: Post, patch: Partial<Post>, o: { words?: Words; content?: boolean; log?: string }): Promise<{ status: Status; back: string | null }> {
  const b = await bodyOf(ctx, p);
  const w = o.words ?? wordsOf(b);
  const off = await approvalOff(ctx), now = Date.now();
  const next = { ...p, ...patch };
  const problems = problemsOf(next, w);
  const lines = o.log ? [o.log] : [];
  if (o.content) {
    next.stamp = (p.stamp ?? 0) + 1;
    if (!me.team && p.sentStamp === (p.stamp ?? 0)) next.sentStamp = next.stamp; // the owner's own change is no news to them
  }
  // While approval is off a team member's change stands, but not under the owner's name.
  if (o.content && me.team && off && next.approvedAt) Object.assign(next, { approvedAt: now, approvedBy: who(me), approvedByOwner: false });
  let back: string | null = null;
  if (o.content && (next.status === "review" || next.status === "approved" || next.status === "scheduled")) {
    if (problems.length) back = `It's back in Drafting: ${problems[0]!.text.replace(/\.$/, "")}.`;
    else if (me.team && !off && next.status !== "review") back = "It's back in Drafting, because it changed after it was approved.";
  }
  // A teammate approved it while approval was off, and it's on again: the owner's turn.
  const unapproved = !back && !off && (next.status === "approved" || next.status === "scheduled") && !next.approvedByOwner && !sendingNow(next);
  if (unapproved) { Object.assign(next, { status: "review" as const, sentStamp: next.stamp ?? 0, approvedAt: undefined, approvedBy: undefined, approvedByOwner: undefined }); back = "It's in Ready for review, because the owner hasn't approved it yet."; lines.push("moved it to Ready for review"); }
  else if (back) { Object.assign(next, { status: "drafting" as const, approvedAt: undefined, approvedBy: undefined, approvedByOwner: undefined }); lines.push("moved it back to Drafting"); }
  else if (next.status === "scheduled" && !next.at) { next.status = "approved"; back = "It's off the schedule, because it has no day and time."; lines.push("took it off the schedule"); }
  // Off the schedule, or set for a later time: what happened at the old time is over. Picked up at `sendAt` (publish.ts);
  // once it has been, only a new time still to come sets it again.
  const on = next.status === "scheduled", moved = on && p.at !== next.at && !!next.at && next.at > now;
  if (!on || moved) next.sends = undefined;
  next.sendAt = on ? (next.at && next.at > now ? next.at : p.sendAt) : undefined;
  // Its time has been and gone, and a place it goes to has heard nothing (added since, or its mark was taken off): that
  // one waits for a person, who can post it or let WP. It never goes public because of a switch.
  if (on && !next.sendAt) for (const x of next.places) if (!next.results?.some((r) => r.platform === x.platform) && !next.sends?.some((s) => s.platform === x.platform)) next.sends = [...(next.sends ?? []), { platform: x.platform, state: "reminder", text: "Its time had already passed.", at: now, ...(next.maybeUp?.some((m) => m === x.platform) ? { unsure: true } : {}) }];
  const checks = checklistOf(next, w, true); // "Approved" is counted when it's read (rowsOf): the owner can turn it off
  await ctx.db.patch(p._id, {
    ...patch, status: next.status, approvedAt: next.approvedAt, approvedBy: next.approvedBy, approvedByOwner: next.approvedByOwner, stamp: next.stamp, sentStamp: next.sentStamp, at: next.at, sends: next.sends, sendAt: next.sendAt,
    checks: { done: checks.filter((c) => c.done).length, of: checks.length }, problem: problems[0]?.text, hasNotes: w.notes ? true : undefined, updatedAt: now,
  });
  const log = withLines(b?.log ?? [], who(me), lines, now);
  const words = { caption: w.caption, split: w.split, captions: w.captions, notes: w.notes, youtube: w.youtube };
  if (b) await ctx.db.patch(b._id, { ...(o.words ? words : {}), log });
  else await ctx.db.insert("postBodies", { postId: p._id, ...words, log });
  return { status: next.status, back };
}

async function clientFor(ctx: MutationCtx, clientId: string): Promise<Id<"clients">> {
  await requireAll(ctx, "clients");
  const id = ctx.db.normalizeId("clients", clientId);
  if (!id || !(await ctx.db.get(id))) throw new ConvexError("That client isn't here any more.");
  return id;
}
function timeOf(time: string) { if (!isTime(time)) throw new ConvexError("Pick a time."); return time; }
function dayOf(day: string) { if (!isDay(day)) throw new ConvexError("Pick a day."); return day; }

/** A new post. With only a title it's an Idea. (Ideas' "Make this a post" calls this too: title and notes stay.) */
export const create = mutation({
  args: { title: v.optional(v.string()), notes: v.optional(v.string()), clientId: v.optional(v.string()), day: v.optional(v.string()), time: v.optional(v.string()), status: v.optional(v.union(v.literal("idea"), v.literal("drafting"))) },
  handler: async (ctx, a): Promise<Id<"posts">> => await newPost(ctx, await requireAll(ctx, "marketing"), a),
});
/** Makes a post: the Planner's New post, and the one a flow ends in (mktFlow.ts). The caller has checked Marketing. */
export async function newPost(ctx: MutationCtx, me: Me, a: { title?: string; notes?: string; clientId?: string; day?: string; time?: string; status?: "idea" | "drafting" }): Promise<Id<"posts">> {
  const clientId = a.clientId ? await clientFor(ctx, a.clientId) : undefined;
  const w = cleanWords({ caption: "", notes: a.notes }), now = Date.now();
  const base = { title: tidyName(a.title ?? "", MAX_TITLE), status: a.status ?? ("idea" as const), media: [], places: [], ...(clientId ? { clientId } : {}), ...(a.day ? { day: dayOf(a.day) } : {}), ...(a.time ? { time: timeOf(a.time) } : {}) };
  const checks = checklistOf(base, w, true), at = momentFor(base.day, base.time);
  const id = await ctx.db.insert("posts", { ...base, ...(at ? { at } : {}), checks: { done: 0, of: checks.length }, problem: problemsOf(base, w)[0]?.text, ...(w.notes ? { hasNotes: true } : {}), createdBy: who(me), rev: 1, createdAt: now, updatedAt: now });
  await ctx.db.insert("postBodies", { postId: id, ...w, log: [{ at: now, by: who(me), text: "made this post" }] });
  return id;
}

const words = {
  caption: v.string(), split: v.optional(v.boolean()), captions: v.optional(v.object({ instagram: v.optional(v.string()), tiktok: v.optional(v.string()), youtube: v.optional(v.string()) })), notes: v.optional(v.string()),
  youtube: v.optional(v.object({ title: v.optional(v.string()), visibility: v.optional(v.union(v.literal("public"), v.literal("unlisted"), v.literal("private"))), playlist: v.optional(v.string()), kids: v.optional(v.boolean()) })),
};
/** The words, saved as they're typed. `rev` is the copy the page started from: when someone else saved since, nothing is
 *  written and the page is told, so nobody's words are lost quietly. */
export const saveWords = mutation({
  args: { postId: v.string(), rev: v.number(), ...words },
  handler: async (ctx, { postId, rev, ...a }): Promise<{ rev: number; stamp: number; conflict: boolean; back: string | null }> => {
    const me = await requireAll(ctx, "marketing");
    const p = await editable(ctx, postId);
    if (p.rev !== rev) return { rev: p.rev, stamp: p.stamp ?? 0, conflict: true, back: null };
    const w = cleanWords(a), was = wordsOf(await bodyOf(ctx, p));
    const same = (x: Words, y: Words) => JSON.stringify(cleanWords(x)) === JSON.stringify(cleanWords(y));
    if (same(w, was)) return { rev, stamp: p.stamp ?? 0, conflict: false, back: null };
    // Notes are the team's and never posted, so changing them doesn't ask for another approval.
    const content = !same({ ...w, notes: undefined }, { ...was, notes: undefined });
    const r = await settle(ctx, me, p, { rev: rev + 1 }, { words: w, content, log: content ? "edited the words" : "edited the notes" });
    return { rev: rev + 1, stamp: (p.stamp ?? 0) + (content ? 1 : 0), conflict: false, back: r.back };
  },
});

/** Its name, who it's for, where it goes, and when. */
export const update = mutation({
  args: {
    postId: v.string(), title: v.optional(v.string()), clientId: v.optional(v.union(v.string(), v.null())),
    /** One platform: the format it goes as, or null to take it off. One at a time, so two quick changes both count. */
    where: v.optional(v.object({ platform, format: v.union(v.string(), v.null()) })),
    day: v.optional(v.union(v.string(), v.null())), time: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, a): Promise<{ status: Status; back: string | null }> => {
    const me = await requireAll(ctx, "marketing");
    const p = await editable(ctx, a.postId);
    const patch: Partial<Post> = {}, said: string[] = [];
    if (a.title !== undefined) patch.title = tidyName(a.title, MAX_TITLE);
    if (a.clientId !== undefined) {
      if (a.clientId) patch.clientId = await clientFor(ctx, a.clientId);
      else { if (p.clientId) await requireAll(ctx, "clients"); patch.clientId = undefined; }
    }
    if (a.where) {
      const { platform: on, format } = a.where, x = { platform: on, format: format ?? "" };
      if (format !== null && !isFormat(x)) throw new ConvexError("Pick one of that platform's formats.");
      if (format === null && p.results?.some((r) => r.platform === on)) throw new ConvexError(`It's already on ${PLATFORM_NAMES[on]}.`);
      const there = p.places.some((y) => y.platform === on);
      patch.places = format === null ? p.places.filter((y) => y.platform !== on) : there ? p.places.map((y) => (y.platform === on ? x : y)) : [...p.places, x];
      if (format === null) patch.sends = p.sends?.filter((x) => x.platform !== on);
      // The one it was still waiting for came off: everywhere it goes is done.
      if (p.results?.length && patch.places.every((y) => p.results!.some((r) => r.platform === y.platform))) Object.assign(patch, { status: "posted" as const, postedAt: Date.now() });
      said.push("changed where it goes");
    }
    if (a.day !== undefined || a.time !== undefined) {
      patch.day = a.day === undefined ? p.day : a.day ? dayOf(a.day) : undefined;
      patch.time = a.time === undefined ? p.time : a.time ? timeOf(a.time) : undefined;
      patch.at = momentFor(patch.day, patch.time) ?? undefined;
      if (p.status === "scheduled" && patch.at && patch.at <= Date.now()) throw new ConvexError("That time has passed. Pick a later one.");
      said.push("changed when it goes");
    }
    return await settle(ctx, me, p, patch, { content: !!a.where, ...(said.length ? { log: said.join(" and ") } : {}) });
  },
});

async function mustBeInReview(ctx: MutationCtx, p: Post) { const no = await stillInReview(ctx, p); if (no) throw new ConvexError(no); }

/** Moves it along (a card dropped in another column, or the editor's button). The rules are lib/posts.ts `whyNot`.
 *  `seen` is the post's stamp on the page that asks: an approval is only of what that page showed. */
export const setStatus = mutation({
  args: { postId: v.string(), status, seen: v.optional(v.number()) },
  handler: async (ctx, a): Promise<{ status: Status }> => {
    const me = await requireAll(ctx, "marketing");
    const p = await mustHave(ctx, a.postId);
    if (p.status === a.status) return { status: p.status };
    notNow(p);
    const w = wordsOf(await bodyOf(ctx, p));
    const no = whyNot(p, a.status, problemsOf(p, w), { owner: !me.team, approvalOff: await approvalOff(ctx), now: Date.now() });
    if (no) throw new ConvexError(no);
    const approves = (a.status === "approved" || a.status === "scheduled") && (!p.approvedAt || (!me.team && !p.approvedByOwner && !(await approvalOff(ctx))));
    if (approves && a.seen !== (p.stamp ?? 0)) throw new ConvexError("It changed since you opened it. Look at it again, then approve it.");
    if (a.status === "review" || a.status === "approved" || a.status === "scheduled") await mustBeInReview(ctx, p);
    const patch: Partial<Post> = { status: a.status, ...(a.status === "review" ? { sentStamp: p.stamp ?? 0 } : {}), ...(approves ? { approvedAt: Date.now(), approvedBy: who(me), approvedByOwner: !me.team } : a.status === "approved" || a.status === "scheduled" ? {} : { approvedAt: undefined, approvedBy: undefined, approvedByOwner: undefined }) };
    await settle(ctx, me, p, patch, { log: a.status === "approved" && approves ? "approved it" : a.status === "review" ? "said it's ready for review" : `moved it to ${STATUS_NAMES[a.status]}` });
    if (a.status === "approved" && approves) await audit(ctx, { kind: "settings", text: `approved the post ${p.title || "Untitled"}`, where: "Marketing › Planner", link: `/marketing/planner/${p._id}` });
    return { status: a.status };
  },
});

/** An approved post dropped on a day (MK3): its day and time, and on the schedule, in one save. Nothing is kept unless it
 *  can be scheduled. It never approves one: that stays a step of its own (setStatus). */
export const schedule = mutation({
  args: { postId: v.string(), day: v.string(), time: v.string() },
  handler: async (ctx, a): Promise<{ status: Status }> => {
    const me = await requireAll(ctx, "marketing");
    const p = await editable(ctx, a.postId);
    const off = await approvalOff(ctx);
    if (p.status !== "approved" || (!p.approvedAt && !off)) throw new ConvexError(p.status === "scheduled" ? "It's on the schedule already." : "Approve it first, then schedule it.");
    const day = dayOf(a.day), time = timeOf(a.time), at = momentFor(day, time) ?? undefined;
    const no = whyNot({ status: p.status, at }, "scheduled", problemsOf(p, wordsOf(await bodyOf(ctx, p))), { owner: !me.team, approvalOff: off, now: Date.now() });
    if (no) throw new ConvexError(no);
    await mustBeInReview(ctx, p);
    return { status: (await settle(ctx, me, p, { day, time, at, status: "scheduled" }, { log: "scheduled it" })).status };
  },
});

/** Someone posted it on the platform themselves. When every place it goes has been said, the post is Posted. */
export const markPosted = mutation({
  args: { postId: v.string(), places: v.array(v.object({ platform, url: v.optional(v.string()) })) },
  handler: async (ctx, a): Promise<{ status: Status }> => {
    const me = await requireAll(ctx, "marketing");
    const p = await mustHave(ctx, a.postId);
    if (p.status === "posted") throw new ConvexError(LOCKED);
    // One place still going up doesn't stop someone from saying another is done.
    if (p.sends?.some((s) => s.state === "sending" && a.places.some((x) => x.platform === s.platform))) throw new ConvexError(SENDING);
    if (!a.places.length) throw new ConvexError("Pick where it was posted.");
    const off = await approvalOff(ctx), now = Date.now();
    if (!["approved", "scheduled"].includes(p.status)) {
      if (!off) throw new ConvexError("Approve it first.");
      const no = problemsOf(p, wordsOf(await bodyOf(ctx, p)))[0];
      if (no) throw new ConvexError(no.text);
    }
    const results = [...(p.results ?? [])];
    for (const x of a.places) {
      if (!p.places.some((y) => y.platform === x.platform)) throw new ConvexError(`This post doesn't go to ${PLATFORM_NAMES[x.platform]}.`);
      const url = x.url?.trim() ? postLink(x.platform, x.url) : undefined;
      if (url === null) throw new ConvexError(`That isn't a link to ${PLATFORM_NAMES[x.platform]}. Copy it from the post itself.`);
      const i = results.findIndex((r) => r.platform === x.platform);
      const r = { platform: x.platform, at: i < 0 ? now : results[i]!.at, by: who(me), ...(url ? { url } : i >= 0 && results[i]!.url ? { url: results[i]!.url } : {}) };
      if (i < 0) results.push(r); else results[i] = r;
    }
    const all = p.places.every((x) => results.some((r) => r.platform === x.platform));
    const names = a.places.map((x) => PLATFORM_NAMES[x.platform]).join(" and ");
    const sends = p.sends?.filter((s) => !results.some((r) => r.platform === s.platform));
    await settle(ctx, me, p, { results, sends: sends?.length ? sends : undefined, maybeUp: p.maybeUp?.filter((x) => !results.some((r) => r.platform === x)), ...(all ? { status: "posted" as const, postedAt: now, ...(p.approvedAt ? {} : { approvedAt: now, approvedBy: who(me), approvedByOwner: !me.team }) } : {}) }, { log: `said it's on ${names}` });
    return { status: all ? "posted" : p.status };
  },
});

/** Marked by mistake: the marks people made come off. What WP posted itself is up, so that stays, and the rest waits for a
 *  person again; with nothing left it's Approved again. */
export const unmarkPosted = mutation({
  args: { postId: v.string() },
  handler: async (ctx, { postId }) => {
    const me = await requireAll(ctx, "marketing");
    const p = await mustHave(ctx, postId);
    if (!p.results?.length) return null;
    notNow(p);
    const auto = p.results.filter((r) => r.auto);
    if (auto.length === p.results.length) throw new ConvexError("WP posted it itself, so it is up. Duplicate it to post it again.");
    // Every hand-made mark comes off, so WP doesn't know which one was wrong: it asks before it posts to any of them.
    const maybeUp = [...new Set([...(p.maybeUp ?? []), ...p.results.flatMap((r) => (!r.auto && connects(r.platform) ? [r.platform] : []))])];
    await settle(ctx, me, p, { results: auto.length ? auto : undefined, postedAt: undefined, ...(maybeUp.length ? { maybeUp } : {}), ...(p.status === "posted" ? { status: auto.length ? "scheduled" as const : "approved" as const } : {}) }, { log: "said it isn't posted after all" });
    return null;
  },
});

/** A copy to change and post again: same media and words, no date, not approved. */
export const duplicate = mutation({
  args: { postId: v.string() },
  handler: async (ctx, { postId }): Promise<Id<"posts">> => {
    const me = await requireAll(ctx, "marketing");
    const p = await mustHave(ctx, postId);
    const w = wordsOf(await bodyOf(ctx, p)), now = Date.now();
    const base = { title: tidyName(p.title ? `${p.title} (copy)` : "", MAX_TITLE), status: "drafting" as const, media: p.media, places: p.places, ...(p.cover ? { cover: p.cover } : {}), ...(p.clientId ? { clientId: p.clientId } : {}) };
    const checks = checklistOf(base, w, true);
    const id = await ctx.db.insert("posts", { ...base, from: p.from ?? p._id, checks: { done: checks.filter((c) => c.done).length, of: checks.length }, problem: problemsOf(base, w)[0]?.text, ...(w.notes ? { hasNotes: true } : {}), createdBy: who(me), rev: 1, createdAt: now, updatedAt: now });
    await ctx.db.insert("postBodies", { postId: id, ...w, log: [{ at: now, by: who(me), text: `copied it from ${p.title || "another post"}` }] });
    return id;
  },
});

/** Deletes files a post no longer uses. A copy shares its first post's files, so one another copy still has stays. */
async function dropFiles(ctx: MutationCtx, p: Post, ids: Array<Id<"_storage"> | undefined>) {
  const files = ids.filter((x): x is Id<"_storage"> => !!x);
  if (!files.length) return;
  const root = p.from ?? p._id;
  const family = [await ctx.db.get(root), ...await ctx.db.query("posts").withIndex("by_from", (q) => q.eq("from", root)).collect()].filter((x): x is Post => !!x && x._id !== p._id);
  const used = new Set(family.flatMap((x) => filesOf(x)));
  for (const f of new Set(files)) if (!used.has(f)) await deleteFile(ctx, f, p.businessId ?? null);
}
const filesOf = (p: Pick<Post, "media" | "cover">): Id<"_storage">[] => [...p.media.flatMap((m) => [m.storageId, m.thumbId]), p.cover?.storageId].filter((x): x is Id<"_storage"> => !!x);

/** Deletes a post and the files only it had. What's in Review and Dropbox stays, and so does anything already online. */
export const remove = mutation({
  args: { postId: v.string() },
  handler: async (ctx, { postId }) => {
    await requireAll(ctx, "marketing");
    const p = await postOf(ctx, postId);
    if (!p) return null;
    notNow(p);
    await dropFiles(ctx, p, filesOf(p));
    const b = await bodyOf(ctx, p);
    if (b) await ctx.db.delete(b._id);
    await ctx.db.delete(p._id);
    await audit(ctx, { kind: "deleted", text: `deleted the post ${p.title || "Untitled"}`, where: "Marketing › Planner" });
    return null;
  },
});

/** The owner's choice for the whole business: whether a post needs their approval before it's scheduled. Turned back on,
 *  what the team approved in the meantime waits for the owner again. Returns how many that was. */
export const setApproval = mutation({
  args: { skip: v.boolean() },
  handler: async (ctx, { skip }): Promise<{ waiting: number }> => {
    await requireOwner(ctx);
    const biz = businessInScope(ctx);
    if (!biz) throw new ConvexError("Your business isn't set up yet.");
    if ((await approvalOff(ctx)) === skip) return { waiting: 0 };
    await ctx.db.patch(biz, { marketing: skip ? { skipApproval: true } : undefined });
    await audit(ctx, { kind: "settings", text: skip ? "turned off approval for posts" : "turned on approval for posts", where: "Marketing › Planner" });
    let waiting = 0;
    if (!skip) for (const s of ["approved", "scheduled"] as const) for (const p of await ctx.db.query("posts").withIndex("by_business_status", (q) => q.eq("businessId", biz).eq("status", s)).collect()) {
      if (p.approvedByOwner || sendingNow(p)) continue; // one going up this moment is past stopping
      await ctx.db.patch(p._id, { status: "review", sentStamp: p.stamp ?? 0, approvedAt: undefined, approvedBy: undefined, approvedByOwner: undefined, sendAt: undefined, sends: undefined, updatedAt: Date.now() });
      waiting++;
    }
    return { waiting };
  },
});

// ---------- photos and videos ----------

const inFolder = (folder: string | undefined, path: string) => !!folder && path.startsWith(`${folder.toLowerCase().replace(/\/$/, "")}/`) && !path.split("/").includes("..");

/** Adds cuts from Review, or files from a project's own Dropbox folder. */
export const addMedia = mutation({
  args: { postId: v.string(), items: v.array(v.union(v.object({ from: v.literal("review"), versionId: v.string() }), v.object({ from: v.literal("dropbox"), projectId: v.string(), path: v.string(), size: v.optional(v.number()) }))) },
  handler: async (ctx, a): Promise<{ added: string[]; back: string | null }> => {
    const me = await requireAll(ctx, "marketing");
    const p = await editable(ctx, a.postId);
    const add: Media[] = [];
    if (a.items.length > MAX_MEDIA) throw new ConvexError(`A post holds up to ${MAX_MEDIA} photos and videos.`);
    for (const x of a.items) {
      const id = crypto.randomUUID();
      if (x.from === "review") {
        await requireAll(ctx, "review");
        const vid = ctx.db.normalizeId("versions", x.versionId), ver = vid ? await ctx.db.get(vid) : null, video = ver ? await ctx.db.get(ver.videoId) : null;
        if (!ver || !video || ver.status !== "ready") throw new ConvexError("That video isn't ready in Review.");
        if ([...p.media, ...add].some((m) => m.versionId === ver._id)) continue;
        const seconds = ver.lengthSeconds ?? (ver.frameCount ? (ver.frameCount * (ver.fpsDen ?? 1001)) / (ver.fpsNum ?? 24000) : undefined);
        add.push({ id, source: "review", kind: "video", name: tidyName(video.title, 200), versionId: ver._id, projectId: video.projectId, ...(ver.fileSize ? { size: ver.fileSize } : {}), ...(seconds ? { seconds } : {}) });
      } else {
        await requireAll(ctx, "projects");
        const pid = ctx.db.normalizeId("projects", x.projectId), project = pid ? await ctx.db.get(pid) : null, path = x.path.trim().toLowerCase();
        if (!project || !inFolder(project.dropboxFolder, path) || path.length > 1000) throw new ConvexError("That file isn't in this project's Dropbox folder.");
        const name = path.split("/").pop()!, kind = kindOf(name);
        if (!kind) throw new ConvexError(`${name.slice(0, 80)} can't be posted. Use a JPG, PNG or WebP photo, or an MP4 or MOV video.`);
        const inside = path.slice(project.dropboxFolder!.replace(/\/$/, "").length); // "/shots/a.jpg": it still fits after the folder is renamed
        if ([...p.media, ...add].some((m) => m.path === inside && m.projectId === project._id)) continue;
        add.push({ id, source: "dropbox", kind, name: tidyName(name, 200), path: inside, projectId: project._id, ...(x.size && x.size > 0 ? { size: x.size } : {}) });
      }
    }
    if (!add.length) return { added: [], back: null };
    if (p.media.length + add.length > MAX_MEDIA) throw new ConvexError(`A post holds up to ${MAX_MEDIA} photos and videos.`);
    const r = await settle(ctx, me, p, { media: [...p.media, ...add] }, { content: true, log: add.length === 1 ? `added ${add[0]!.name}` : `added ${add.length} files` });
    return { added: add.map((m) => m.id), back: r.back };
  },
});

export const attachUrl = mutation({
  args: { postId: v.string() },
  handler: async (ctx, { postId }) => { await requireAll(ctx, "marketing"); await editable(ctx, postId); return await ctx.storage.generateUploadUrl(); },
});

const IMAGE = /^image\/(jpeg|png|webp)$/, MOVIE = /^video\/(mp4|quicktime|x-m4v)$/;
/** After the browser uploads a file: a photo or video for the post, a small picture of one of its items, or its cover
 *  frame. A refused file is deleted and the reason returned (throwing would undo the delete). */
export const attach = mutation({
  args: { postId: v.string(), storageId: v.id("_storage"), as: v.union(v.object({ kind: v.literal("media"), name: v.string(), seconds: v.optional(v.number()) }), v.object({ kind: v.literal("thumb"), mediaId: v.string(), seconds: v.optional(v.number()) }), v.object({ kind: v.literal("cover"), mediaId: v.string(), at: v.number() })) },
  handler: async (ctx, a): Promise<{ id: string; back: string | null } | { error: string }> => {
    const me = await requireAll(ctx, "marketing");
    const biz = businessInScope(ctx);
    const lost = { error: "The file didn't upload. Try again." };
    const meta = await ctx.db.system.get(a.storageId);
    // Only this business's own fresh upload, and only that may be deleted on a refusal (lib/fileOwners).
    if (!meta || !(await claimUpload(ctx, a.storageId, biz, "post", me.userId)).fresh) return lost;
    const refuse = async (error: string) => { await deleteFile(ctx, a.storageId, biz); return { error }; };
    const p = await postOf(ctx, a.postId);
    if (!p || p.status === "posted" || sendingNow(p)) return await refuse(!p ? GONE : p.status === "posted" ? LOCKED : SENDING); // deleted or posted while it uploaded
    const type = meta.contentType ?? "", secs = (n: number | undefined) => (n && Number.isFinite(n) && n > 0 && n < 86_400 ? n : undefined);
    const as = a.as;
    if (as.kind === "media") {
      const name = tidyName(as.name, 200).replace(/[\\/]/g, "-") || "File", kind = kindOf(name);
      if (!kind || !(kind === "photo" ? IMAGE : MOVIE).test(type)) return await refuse(`${name.slice(0, 80)} can't be posted. Use a JPG, PNG or WebP photo, or an MP4 or MOV video.`);
      if (meta.size > (kind === "photo" ? MAX_PHOTO_BYTES : MAX_VIDEO_BYTES)) return await refuse(kind === "photo" ? "That photo is over 30 MB." : "That video is over 200 MB. Put it in Review or in the project's Dropbox folder and add it from there.");
      if (p.media.length >= MAX_MEDIA) return await refuse(`A post holds up to ${MAX_MEDIA} photos and videos.`);
      const id = crypto.randomUUID(), seconds = secs(as.seconds);
      const r = await settle(ctx, me, p, { media: [...p.media, { id, source: "upload", kind, name, storageId: a.storageId, size: meta.size, ...(seconds ? { seconds } : {}) }] }, { content: true, log: `added ${name}` });
      return { id, back: r.back };
    }
    const m = p.media.find((x) => x.id === as.mediaId);
    if (!m) return await refuse("That photo or video isn't on this post any more.");
    if (!IMAGE.test(type) || meta.size > MAX_COVER_BYTES) return await refuse("That picture can't be used.");
    if (as.kind === "thumb") {
      // Made once, and only for a file that has no picture of its own: it stands for the file on the board.
      if (m.source === "review" || m.thumbId || (m.source === "upload" && m.kind === "photo")) return await refuse("It has its picture already.");
      const seconds = m.kind === "video" ? secs(as.seconds) : undefined;
      await ctx.db.patch(p._id, { media: p.media.map((x) => (x.id === m.id ? { ...x, thumbId: a.storageId, ...(seconds ? { seconds } : {}) } : x)) });
      return { id: m.id, back: null };
    }
    if (m.kind !== "video") return await refuse("Only a video has a cover frame.");
    const r = await settle(ctx, me, p, { cover: { mediaId: m.id, at: secs(as.at) ?? 0, storageId: a.storageId } }, { content: true, log: "picked the cover" });
    await dropFiles(ctx, p, [p.cover?.storageId]);
    return { id: m.id, back: r.back };
  },
});

/** The cover's moment on its own (when the browser couldn't make a picture of it), or no cover. */
export const setCover = mutation({
  args: { postId: v.string(), cover: v.union(v.object({ mediaId: v.string(), at: v.number() }), v.null()) },
  handler: async (ctx, a): Promise<{ back: string | null }> => {
    const me = await requireAll(ctx, "marketing");
    const p = await editable(ctx, a.postId);
    const c = a.cover;
    if (c && !(Number.isFinite(c.at) && c.at >= 0 && c.at < 86_400 && p.media.some((m) => m.id === c.mediaId && m.kind === "video"))) throw new ConvexError("Pick a frame of the video.");
    const r = await settle(ctx, me, p, { cover: c ?? undefined }, { content: true, log: c ? "picked the cover" : "took the cover off" });
    await dropFiles(ctx, p, [p.cover?.storageId]);
    return { back: r.back };
  },
});

/** The order photos and videos go in, and the ones to take off. Something `ids` doesn't name (added by someone else a
 *  moment ago) stays, at the end: only what's named in `remove` comes off and has its file deleted. */
export const arrangeMedia = mutation({
  args: { postId: v.string(), ids: v.optional(v.array(v.string())), remove: v.optional(v.array(v.string())) },
  handler: async (ctx, a): Promise<{ back: string | null }> => {
    const me = await requireAll(ctx, "marketing");
    const p = await editable(ctx, a.postId);
    const gone = p.media.filter((m) => a.remove?.includes(m.id)), left = p.media.filter((m) => !gone.includes(m));
    const first = [...new Set(a.ids ?? [])].flatMap((id) => left.filter((m) => m.id === id)), media = [...first, ...left.filter((m) => !first.includes(m))];
    if (!gone.length && media.every((m, i) => m.id === p.media[i]!.id)) return { back: null };
    const noCover = p.cover && gone.some((m) => m.id === p.cover!.mediaId);
    const r = await settle(ctx, me, p, { media, ...(noCover ? { cover: undefined } : {}) }, { content: true, log: gone.length ? `took ${gone.length === 1 ? gone[0]!.name : `${gone.length} files`} off` : "changed the order" });
    await dropFiles(ctx, p, [...gone.flatMap((m) => [m.storageId, m.thumbId]), noCover ? p.cover!.storageId : undefined]);
    return { back: r.back };
  },
});

/** A newer cut of the same video from Review, in the old one's place. */
export const useNewest = mutation({
  args: { postId: v.string(), mediaId: v.string() },
  handler: async (ctx, a): Promise<{ back: string | null }> => {
    const me = await requireAll(ctx, "marketing");
    await requireAll(ctx, "review");
    const p = await editable(ctx, a.postId);
    const m = p.media.find((x) => x.id === a.mediaId), ver = m?.versionId ? await ctx.db.get(m.versionId) : null;
    const newest = ver ? await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", ver.videoId)).order("desc").filter((q) => q.eq(q.field("status"), "ready")).first() : null;
    if (!m || !newest) throw new ConvexError("That video isn't in Review any more.");
    const seconds = newest.lengthSeconds ?? m.seconds;
    const { size, ...rest } = m; void size;
    // The old cover is a frame of the old cut, so it's picked again.
    const cover = p.cover?.mediaId === m.id;
    const r = await settle(ctx, me, p, { media: p.media.map((x) => (x.id === m.id ? { ...rest, versionId: newest._id, ...(newest.fileSize ? { size: newest.fileSize } : {}), ...(seconds ? { seconds } : {}) } : x)), ...(cover ? { cover: undefined } : {}) }, { content: true, log: `changed ${m.name} to version ${newest.number}` });
    if (cover) await dropFiles(ctx, p, [p.cover!.storageId]);
    return { back: r.back };
  },
});

// ---------- picking from Review and Dropbox ----------

/** The projects to pick from, and which places this person may pick from. */
export const sources = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "marketing");
    const review = await can(ctx, "review"), dropbox = await can(ctx, "projects"), clients = await can(ctx, "clients");
    const projects = review || dropbox ? (await ctx.db.query("projects").collect()).map((p) => ({ _id: p._id, name: label(p), clientId: clients ? p.clientId ?? null : null, dropbox: dropbox && !!p.dropboxFolder })).sort((a, b) => a.name.localeCompare(b.name)) : [];
    return { review, dropbox, projects: review ? projects : projects.filter((p) => p.dropbox) };
  },
});

/** Review's videos with a cut that's ready, newest first: all of them, one project's, or the ones a search names. */
export const reviewVideos = query({
  args: { projectId: v.optional(v.string()), text: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "marketing");
    await requireAll(ctx, "review");
    const biz = businessInScope(ctx);
    const pid = a.projectId ? ctx.db.normalizeId("projects", a.projectId) : null, text = (a.text ?? "").trim().toLowerCase().slice(0, 100);
    if (!biz || (a.projectId && !pid)) return [];
    const from = pid ? ctx.db.query("videos").withIndex("by_project", (q) => q.eq("projectId", pid)) : ctx.db.query("videos").withIndex("by_business", (q) => q.eq("businessId", biz));
    const videos = text ? (await from.order("desc").collect()).filter((x) => `${x.title} ${x.shortTitle ?? ""} ${x.number ?? ""}`.toLowerCase().includes(text)).slice(0, FOUND_MAX) : await from.order("desc").take(FOUND_MAX);
    const projects = new Map<string, string>(), out = [];
    for (const vid of videos) {
      const ver = await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", vid._id)).order("desc").filter((q) => q.eq(q.field("status"), "ready")).first();
      if (!ver) continue;
      if (!projects.has(vid.projectId)) { const p = await ctx.db.get(vid.projectId); projects.set(vid.projectId, p ? label(p) : ""); }
      out.push({
        versionId: ver._id, title: vid.title, number: ver.number, project: projects.get(vid.projectId)!, width: ver.width ?? null, height: ver.height ?? null,
        seconds: ver.lengthSeconds ?? (ver.frameCount ? (ver.frameCount * (ver.fpsDen ?? 1001)) / (ver.fpsNum ?? 24000) : null), thumb: (await signStillUrl(ver.posterUrl)) ?? (await signedThumbUrl(ver)),
      });
    }
    return out;
  },
});

/** A project's Dropbox folder, for someone who may pick from it. */
export const folderFor = internalQuery({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    await requireAll(ctx, "marketing");
    await requireAll(ctx, "projects");
    const id = ctx.db.normalizeId("projects", projectId), p = id ? await ctx.db.get(id) : null;
    if (!p?.dropboxFolder) throw new ConvexError("This project has no Dropbox folder.");
    return { folder: p.dropboxFolder, businessId: p.businessId ?? null };
  },
});
/** Small pictures of a project's Dropbox photos (the files themselves come from projects.dropboxFiles). */
export const dropboxThumbs = action({ whenReadOnly: true,
  args: { projectId: v.string(), paths: v.array(v.string()) },
  handler: async (ctx, a): Promise<{ path: string; image: string }[]> => {
    const f: { folder: string; businessId: Id<"businesses"> | null } = await ctx.runQuery(internal.posts.folderFor, { projectId: a.projectId });
    const paths = [...new Set(a.paths.map((x) => x.trim().toLowerCase()))].filter((x) => inFolder(f.folder, x) && kindOf(x) === "photo").slice(0, 25);
    if (!paths.length || !f.businessId) return [];
    return await ctx.runAction(internal.dropbox.thumbs, { paths, asBusiness: f.businessId });
  },
});

/** A post's Dropbox file, while it's still in its project's folder. */
export const fileFor = internalQuery({
  args: { postId: v.string(), mediaId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "marketing");
    const p = await postOf(ctx, a.postId), m = p?.media.find((x) => x.id === a.mediaId);
    if (!p || !m?.path || !m.projectId) throw new ConvexError("That file isn't on this post any more.");
    const project = await ctx.db.get(m.projectId);
    if (!project?.dropboxFolder) throw new ConvexError("That file's project has no Dropbox folder any more. Take it off and add it again.");
    return { path: project.dropboxFolder.toLowerCase().replace(/\/$/, "") + m.path, businessId: p.businessId ?? null };
  },
});
/** A link to play or show a post's Dropbox file (it lasts four hours). */
export const fileUrl = action({ whenReadOnly: true,
  args: { postId: v.string(), mediaId: v.string() },
  handler: async (ctx, a): Promise<string> => {
    const f: { path: string; businessId: Id<"businesses"> | null } = await ctx.runQuery(internal.posts.fileFor, a);
    if (!f.businessId) throw new ConvexError(GONE);
    try { return await ctx.runAction(internal.dropbox.temporaryLink, { path: f.path, asBusiness: f.businessId }); }
    catch { throw new ConvexError("Dropbox couldn't open that file. It may have been moved or deleted."); }
  },
});
