// Marketing › posting (MK4, Dec 22): what happens when a scheduled post's time comes. publishRun.ts talks to the
// platforms; this file keeps the state and decides.
//
// Each place a post goes is on its own: WP posts it (Instagram, YouTube), or it becomes a reminder for a person: always
// for TikTok, and for the others when the account isn't connected or stopped working, the platform won't take the file
// from an app, or WP only got to it more than an hour late. Nothing goes out that isn't Scheduled, approved and free of
// problems at that moment, whatever it was when it was scheduled.
//
// One post on its way to one platform is a row in postSends. A run takes the row for ten minutes (its lease), does one
// step, and says how it went; the minute-by-minute job starts a run for any row whose time has come and which nobody
// holds, so a run that was cut off is taken up again. Every step can be done twice without posting twice: Instagram is
// asked whether a post is up before it's told to publish, and YouTube whether it has the whole file. When neither can
// say, it's Failed with "look first", never tried again by itself.
import { v, ConvexError } from "convex/values";
import { api, internal } from "./_generated/api";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation } from "./lib/functions";
import { requireAll } from "./lib/access";
import { businessContact, businessInScope } from "./lib/business";
import { deleteFile, recordFile } from "./lib/fileOwners";
import { mailBrandOf } from "./lib/mail";
import { postAlertMail } from "./lib/mails";
import { PLATFORM_NAMES, problemsOf, type Platform } from "./lib/posts";
import { howItGoes } from "./lib/postHow";
import { reviewForInstagram } from "./lib/postMedia";
import { addLog, approvalOff, bodyOf, stillInReview, wordsOf } from "./lib/postRows";
import { SITE } from "./lib/site";
import { LATE_MS, RETRY_MS, connects, platformsText, type Connects } from "./lib/social";
import { deliverOnce } from "./invoiceReminders";
import { comesAsDownload } from "./library";

type Post = Doc<"posts">;
type Send = Doc<"postSends">;
type State = NonNullable<Post["sends"]>[number];
export const LEASE_MS = 11 * 60_000; // Convex ends an action after ten
const HOUR = 3_600_000;
const titleOf = (p: Post) => p.title || "Untitled post";

const setState = (p: Post, s: State): State[] => [...(p.sends ?? []).filter((x) => x.platform !== s.platform), s];

/** Starts each of these places: on its way, or a reminder. */
async function start(ctx: MutationCtx, p: Post, which: Platform[], why?: string): Promise<void> {
  const now = Date.now(), how = await howItGoes(ctx, p);
  let sends = p.sends ?? [];
  const mine: State[] = [];
  for (const h of how.filter((x) => which.includes(x.platform))) {
    const no = h.platform === "tiktok" ? h.why : why ?? h.why;
    if (no || !connects(h.platform)) { mine.push({ platform: h.platform, state: "reminder", text: no ?? "", at: now }); continue; }
    const on: Connects = h.platform;
    const acct = (await ctx.db.query("socialAccounts").withIndex("by_business_platform", (q) => q.eq("businessId", p.businessId).eq("platform", on)).first())!;
    for (const old of await ctx.db.query("postSends").withIndex("by_post", (q) => q.eq("postId", p._id)).collect()) if (old.platform === on) await drop(ctx, old);
    const id = await ctx.db.insert("postSends", { postId: p._id, platform: on, format: p.places.find((x) => x.platform === on)!.format, step: on === "instagram" ? "files" : "start", run: 0, nextAt: now, tries: 0, startedAt: now, accountId: acct.accountId! });
    mine.push({ platform: on, state: "sending", at: now });
    await ctx.scheduler.runAfter(0, internal.publishRun.step, { sendId: id });
  }
  for (const s of mine) sends = [...sends.filter((x) => x.platform !== s.platform), s];
  await ctx.db.patch(p._id, { sends, sendAt: undefined, updatedAt: now });
  const remind = mine.filter((s) => s.state === "reminder");
  if (remind.length) {
    await addLog(ctx, p._id, "WP", `sent a reminder to post it on ${platformsText(remind.map((s) => s.platform))}`);
    await ctx.scheduler.runAfter(0, internal.publish.tell, { postId: p._id, kind: "reminder", platforms: remind.map((s) => s.platform), at: now });
  }
}
/** A finished or replaced send, and the copies made for it. */
async function drop(ctx: MutationCtx, s: Send) {
  for (const f of s.files ?? []) await deleteFile(ctx, f.storageId, s.businessId ?? null);
  await ctx.db.delete(s._id);
}

// ---------- its time has come ----------

export const due = internalQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const posts = await ctx.db.query("posts").withIndex("by_send", (q) => q.gt("sendAt", 0).lte("sendAt", now)).take(200);
    const again = await ctx.db.query("posts").withIndex("by_remind", (q) => q.gt("remindAt", 0).lte("remindAt", now)).take(200);
    const sends = (await ctx.db.query("postSends").withIndex("by_next", (q) => q.lte("nextAt", now)).take(200)).filter((s) => !s.leaseUntil || s.leaseUntil <= now);
    const of = (x: { _id: string; businessId?: Id<"businesses"> }) => ({ id: x._id, biz: x.businessId ?? null });
    return { posts: posts.map(of), again: again.map(of), sends: sends.map(of) };
  },
});

export const begin = internalMutation({
  args: { postId: v.id("posts") },
  handler: async (ctx, { postId }) => {
    const p = await ctx.db.get(postId), now = Date.now();
    if (!p?.sendAt || p.sendAt > now) return; // moved, or another run has it
    if (p.status !== "scheduled") { await ctx.db.patch(p._id, { sendAt: undefined }); return; }
    const left = p.places.filter((x) => !p.results?.some((r) => r.platform === x.platform)).map((x) => x.platform);
    // Looked at again now: what was right when it was scheduled may not be any more.
    const no = problemsOf(p, wordsOf(await bodyOf(ctx, p)))[0]?.text ?? (!p.approvedAt && !(await approvalOff(ctx)) ? "It isn't approved." : null) ?? (await stillInReview(ctx, p));
    await start(ctx, p, left, no ?? (now - p.sendAt > LATE_MS ? "Its time had already passed when WP got to it, so WP left it for you." : undefined));
  },
});

/** Every minute. One post's trouble doesn't stop the others. */
export const runDue = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    type Item = { id: string; biz: Id<"businesses"> | null };
    const d: { posts: Item[]; again: Item[]; sends: Item[] } = await ctx.runQuery(internal.publish.due, {});
    let bad = "";
    const each = async (xs: Item[], f: (x: { id: string; biz: Id<"businesses"> }) => Promise<unknown>) => { for (const x of xs) { try { if (x.biz) await f({ id: x.id, biz: x.biz }); } catch (e) { bad ||= String((e as Error).message).slice(0, 200); } } };
    await each(d.posts, (x) => ctx.runMutation(internal.publish.begin, { postId: x.id as Id<"posts">, asBusiness: x.biz }));
    await each(d.again, (x) => ctx.runMutation(internal.publish.again, { postId: x.id as Id<"posts">, asBusiness: x.biz }));
    await each(d.sends, (x) => ctx.scheduler.runAfter(0, internal.publishRun.step, { sendId: x.id as Id<"postSends">, asBusiness: x.biz }));
    if (bad) await ctx.runMutation(internal.siteWatch.jobFailed, { name: "publish.runDue", error: bad });
    return d.posts.length + d.sends.length;
  },
});

// ---------- one run ----------

/** Takes the row for one run and gives it all the run needs. Null: nothing to do, or another run has it. */
export const claim = internalMutation({
  args: { sendId: v.id("postSends") },
  handler: async (ctx, { sendId }) => {
    const s = await ctx.db.get(sendId), now = Date.now();
    if (!s || s.nextAt > now + 1_000 || (s.leaseUntil && s.leaseUntil > now)) return null;
    const p = await ctx.db.get(s.postId);
    if (!p || p.status !== "scheduled" || p.sends?.find((x) => x.platform === s.platform)?.state !== "sending") {
      await drop(ctx, s);
      const sends = p?.sends?.filter((x) => x.platform !== s.platform || x.state !== "sending");
      if (p) await ctx.db.patch(p._id, { sends: sends?.length ? sends : undefined }); // taken off the schedule meanwhile: nothing holds it
      return null;
    }
    const run = s.run + 1;
    await ctx.db.patch(s._id, { run, leaseUntil: now + LEASE_MS });
    const media = [];
    for (const m of p.media) {
      const project = m.path && m.projectId ? await ctx.db.get(m.projectId) : null;
      media.push({ ...m, version: m.versionId ? await ctx.db.get(m.versionId) : null, dropbox: m.path && project?.dropboxFolder ? project.dropboxFolder.toLowerCase().replace(/\/$/, "") + m.path : null, url: m.storageId ? await ctx.storage.getUrl(m.storageId) : null });
    }
    const files = await Promise.all((s.files ?? []).map(async (f) => ({ mediaId: f.mediaId, url: await ctx.storage.getUrl(f.storageId) })));
    return { send: { ...s, run }, title: titleOf(p), words: wordsOf(await bodyOf(ctx, p)), media, files, cover: p.cover ? { at: p.cover.at, url: p.cover.storageId ? await ctx.storage.getUrl(p.cover.storageId) : null } : null };
  },
});

/** The row, if this run still has it. */
async function held(ctx: MutationCtx, a: { sendId: Id<"postSends">; run: number }) {
  const s = await ctx.db.get(a.sendId);
  return s && s.run === a.run ? s : null;
}
const patch = v.object({
  step: v.optional(v.string()), files: v.optional(v.array(v.object({ mediaId: v.string(), storageId: v.id("_storage") }))), children: v.optional(v.array(v.string())), container: v.optional(v.string()), askedAt: v.optional(v.number()),
  session: v.optional(v.string()), total: v.optional(v.number()), offset: v.optional(v.number()), videoId: v.optional(v.string()), checks: v.optional(v.number()),
});
/** Written down before the run goes on (what mustn't be lost if it's cut off). False: the run lost the row, so stop. */
export const note = internalMutation({
  args: { sendId: v.id("postSends"), run: v.number(), patch },
  handler: async (ctx, a): Promise<boolean> => { const s = await held(ctx, a); if (s) await ctx.db.patch(s._id, a.patch); return !!s; },
});
/** A copy made for the platform to fetch: this business's file, on the row until the post is done. */
export const copied = internalMutation({
  args: { sendId: v.id("postSends"), run: v.number(), mediaId: v.string(), storageId: v.id("_storage") },
  handler: async (ctx, a): Promise<boolean> => {
    const s = await held(ctx, a), biz = businessInScope(ctx);
    if (!s || !biz) { await ctx.storage.delete(a.storageId); return false; }
    await recordFile(ctx, a.storageId, biz, "post-copy");
    await ctx.db.patch(s._id, { files: [...(s.files ?? []).filter((f) => f.mediaId !== a.mediaId), { mediaId: a.mediaId, storageId: a.storageId }] });
    return true;
  },
});

/** How a run ended. next: the step after it, and when. */
export const record = internalMutation({
  args: {
    sendId: v.id("postSends"), run: v.number(),
    end: v.union(
      v.object({ is: v.literal("next"), patch, wait: v.number(), keep: v.optional(v.boolean()) }),
      v.object({ is: v.literal("done"), url: v.optional(v.string()), notes: v.array(v.string()) }),
      v.object({ is: v.literal("later"), text: v.string(), restart: v.boolean() }),
      v.object({ is: v.literal("failed"), text: v.string(), unsure: v.optional(v.boolean()) }),
      v.object({ is: v.literal("signin"), text: v.string() }),
    ),
  },
  handler: async (ctx, a) => {
    const s = await held(ctx, a);
    if (!s) return;
    const now = Date.now(), e = a.end, name = PLATFORM_NAMES[s.platform];
    const go = async (more: Partial<Send>, wait: number) => { await ctx.db.patch(s._id, { ...more, leaseUntil: undefined, nextAt: now + wait }); await ctx.scheduler.runAfter(wait, internal.publishRun.step, { sendId: s._id }); };
    if (e.is === "next") return await go({ ...e.patch, ...(e.keep ? {} : { tries: 0 }) }, e.wait);
    const again = e.is === "later" ? RETRY_MS[s.tries] : undefined;
    if (e.is === "later" && again !== undefined && (!e.restart || (s.redone ?? 0) < 3)) {
      const afresh = e.restart ? { step: s.platform === "instagram" ? "make" : "start", children: undefined, container: undefined, askedAt: undefined, session: undefined, total: undefined, offset: undefined, checks: undefined, redone: (s.redone ?? 0) + 1 } : {};
      return await go({ ...afresh, tries: s.tries + 1 }, again);
    }
    const p = await ctx.db.get(s.postId);
    await drop(ctx, s);
    if (!p) return;
    if (e.is === "done") {
      const results = [...(p.results ?? []).filter((r) => r.platform !== s.platform), { platform: s.platform, at: now, by: "WP", auto: true, ...(e.url ? { url: e.url } : {}) }];
      const all = p.places.every((x) => results.some((r) => r.platform === x.platform)), sends = (p.sends ?? []).filter((x) => x.platform !== s.platform);
      await ctx.db.patch(p._id, { results, sends: sends.length ? sends : undefined, updatedAt: now, ...(all ? { status: "posted" as const, postedAt: now, sends: undefined, remindAt: undefined, remindFor: undefined } : {}) });
      await addLog(ctx, p._id, "WP", `posted it to ${name}`, ...e.notes);
      return;
    }
    // Asked to publish, or given the whole file, and never told how it went: it may be up.
    const unsure = e.is === "failed" ? !!e.unsure : !!s.askedAt || (!!s.total && s.offset === s.total);
    const state: State = e.is === "signin"
      ? { platform: s.platform, state: "reminder", text: e.text, at: now, ...(unsure ? { unsure } : {}) }
      : { platform: s.platform, state: "failed", text: e.is === "later" ? `${e.text} WP tried ${s.tries + 1} times.` : e.text, at: now, ...(unsure ? { unsure } : {}) };
    await ctx.db.patch(p._id, { sends: setState(p, state), updatedAt: now });
    await addLog(ctx, p._id, "WP", state.state === "reminder" ? `couldn't sign in to ${name}, so it sent a reminder instead` : `couldn't post it to ${name}`);
    await ctx.scheduler.runAfter(0, internal.publish.tell, { postId: p._id, kind: state.state === "reminder" ? "reminder" : "failed", platforms: [s.platform], at: now });
  },
});

// ---------- telling people ----------

export const tellData = internalQuery({
  args: { postId: v.id("posts"), platforms: v.array(v.string()) },
  handler: async (ctx, a) => {
    const p = await ctx.db.get(a.postId), biz = businessInScope(ctx);
    const sends = p?.sends?.filter((s) => a.platforms.includes(s.platform)) ?? [];
    if (!p || !biz || !sends.length) return null; // dealt with already
    return { businessId: biz, brand: await mailBrandOf(ctx, biz), to: (await businessContact(ctx, biz)).ownerEmail, title: titleOf(p), sends: sends.map((s) => ({ platform: s.platform, state: s.state, text: s.text ?? "", unsure: !!s.unsure })) };
  },
});
/** The bell and phone of everyone on the team with Marketing, and the owner's email: once each time. */
export const tell = internalAction({
  args: { postId: v.id("posts"), kind: v.union(v.literal("reminder"), v.literal("failed")), platforms: v.array(v.string()), at: v.number() },
  handler: async (ctx, a): Promise<string> => {
    const d = await ctx.runQuery(internal.publish.tellData, { postId: a.postId, platforms: a.platforms });
    if (!d) return "skipped";
    const link = `/marketing/planner/${a.postId}${a.kind === "reminder" ? "?post=now" : ""}`;
    return await deliverOnce(ctx, `post-${a.kind}:${a.postId}:${a.platforms.join("+")}:${a.at}`, a.kind === "failed" ? "post_failed" : "post_reminder", d.to, postAlertMail(d.brand, { ...d, kind: a.kind, link: `${SITE()}${link}` }), d.brand.replyTo, d.businessId, { link });
  },
});

// ---------- the buttons ----------

const postOf = async (ctx: MutationCtx, postId: string): Promise<Post> => {
  const id = ctx.db.normalizeId("posts", postId), p = id ? await ctx.db.get(id) : null;
  if (!p) throw new ConvexError("That post isn't here any more.");
  return p;
};

/** Try again: sends it to that platform now. For one that failed, or became a reminder and could go by itself again. */
export const tryAgain = mutation({
  args: { postId: v.string(), platform: v.union(v.literal("instagram"), v.literal("youtube")) },
  handler: async (ctx, a): Promise<{ sending: boolean; why: string | null }> => {
    await requireAll(ctx, "marketing");
    const p = await postOf(ctx, a.postId), s = p.sends?.find((x) => x.platform === a.platform);
    if (s?.state === "sending") return { sending: true, why: null };
    if (!s || p.status !== "scheduled") throw new ConvexError("It isn't waiting to be posted there any more.");
    if (!p.approvedAt && !(await approvalOff(ctx))) throw new ConvexError("Approve it first.");
    const no = problemsOf(p, wordsOf(await bodyOf(ctx, p)))[0]?.text ?? (await stillInReview(ctx, p)) ?? (await howItGoes(ctx, p)).find((h) => h.platform === a.platform)?.why;
    if (no) return { sending: false, why: no };
    await addLog(ctx, p._id, (await requireAll(ctx, "marketing")).name || "Someone", `tried ${PLATFORM_NAMES[a.platform]} again`);
    await start(ctx, p, [a.platform]);
    return { sending: true, why: null };
  },
});

/** "Remind me in 1 hour": the person who pressed it, in their bell and on their phone. */
export const remindLater = mutation({
  args: { postId: v.string() },
  handler: async (ctx, { postId }): Promise<{ at: number }> => {
    const me = await requireAll(ctx, "marketing");
    const p = await postOf(ctx, postId);
    if (!p.sends?.some((s) => s.state !== "sending")) throw new ConvexError("There's nothing left to post yourself.");
    const at = Date.now() + HOUR;
    await ctx.db.patch(p._id, { remindAt: at, remindFor: me.userId });
    return { at };
  },
});

// The reminder's "Save the video": one of the post's files, as a copy a phone can post. A Review cut's is the one
// Instagram would get (an MP4, at most 1920 across), not its master.
export const saveFor = internalQuery({
  args: { postId: v.string(), mediaId: v.string() },
  handler: async (ctx, a): Promise<{ name: string; from: "dropbox" } | { name: string; from: "here"; url: string | null }> => {
    await requireAll(ctx, "marketing");
    const id = ctx.db.normalizeId("posts", a.postId), m = (id ? await ctx.db.get(id) : null)?.media.find((x) => x.id === a.mediaId);
    if (!m) throw new ConvexError("That file isn't on this post any more.");
    if (m.source === "dropbox") return { name: m.name, from: "dropbox" };
    if (m.source === "upload") return { name: m.name, from: "here", url: m.storageId ? await ctx.storage.getUrl(m.storageId) : null };
    const ver = m.versionId ? await ctx.db.get(m.versionId) : null, vid = ver ? await ctx.db.get(ver.videoId) : null;
    if (!ver || !vid) throw new ConvexError("That video was deleted from Review.");
    return { name: `${vid.title} v${ver.number}.mp4`, from: "here", url: (await reviewForInstagram(ver, true))[0] ?? null };
  },
});
export const saveLink = action({
  args: { postId: v.string(), mediaId: v.string() },
  handler: async (ctx, a): Promise<{ url: string; name: string; attachment: boolean }> => {
    const f: { name: string; from: "dropbox" } | { name: string; from: "here"; url: string | null } = await ctx.runQuery(internal.publish.saveFor, a);
    const url: string | null = f.from === "dropbox" ? await ctx.runAction(api.posts.fileUrl, a) : f.url;
    if (!url) throw new ConvexError("That file can't be downloaded right now. Try again in a few minutes.");
    return { url, name: f.name, attachment: await comesAsDownload(url) };
  },
});
export const again = internalMutation({
  args: { postId: v.id("posts") },
  handler: async (ctx, { postId }) => {
    const p = await ctx.db.get(postId), now = Date.now();
    if (!p?.remindAt || p.remindAt > now) return;
    const who = p.remindFor, was = p.remindAt;
    await ctx.db.patch(p._id, { remindAt: undefined, remindFor: undefined });
    const left = p.sends?.filter((s) => s.state !== "sending") ?? [];
    if (!who || !left.length || p.status !== "scheduled") return;
    await ctx.runMutation(internal.bell.post, { kind: "posts", ...(p.businessId ? { businessId: p.businessId } : {}), title: `Time to post on ${platformsText(left.map((s) => s.platform))}: ${titleOf(p)}`, key: `post-again:${p._id}:${was}`, link: `/marketing/planner/${p._id}?post=now`, only: who });
  },
});

/** For home.needs: posts that didn't go out or wait for a person, and accounts that need a new sign-in. */
export async function postNeeds(ctx: QueryCtx) {
  const biz = businessInScope(ctx);
  if (!biz) return [];
  const out: Array<{ kind: "post"; at: number; postId: Id<"posts">; title: string; what: "failed" | "remind"; on: string } | { kind: "social"; at: number; platform: Connects; name: string; text: string }> = [];
  for (const p of await ctx.db.query("posts").withIndex("by_business_status", (q) => q.eq("businessId", biz).eq("status", "scheduled")).take(500)) {
    const failed = p.sends?.filter((s) => s.state === "failed") ?? [], mine = failed.length ? failed : p.sends?.filter((s) => s.state === "reminder") ?? [];
    if (mine.length) out.push({ kind: "post", at: Math.max(...mine.map((s) => s.at)), postId: p._id, title: titleOf(p), what: failed.length ? "failed" : "remind", on: platformsText(mine.map((s) => s.platform)) });
  }
  for (const r of await ctx.db.query("socialAccounts").withIndex("by_business", (q) => q.eq("businessId", biz)).collect()) if (r.trouble) out.push({ kind: "social", at: r.trouble.at, platform: r.platform, name: PLATFORM_NAMES[r.platform], text: r.trouble.text });
  return out;
}
