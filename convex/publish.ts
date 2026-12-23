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
import { pauseOf, pausedNow } from "./lib/paused";
import { isReadOnly, readOnlyNow } from "./lib/readOnly";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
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
import { LATE_MS, RETRY_MS, connects, maybeText, platformsText, youtubeLink, type Connects } from "./lib/social";
import { deliverOnce } from "./invoiceReminders";
import { comesAsDownload } from "./library";

type Post = Doc<"posts">;
type Send = Doc<"postSends">;
type State = NonNullable<Post["sends"]>[number];
export const LEASE_MS = 11 * 60_000; // Convex ends an action after ten
const HOUR = 3_600_000;
const titleOf = (p: Post) => p.title || "Untitled post";

const without = (xs: Post["maybeUp"], x: Connects) => { const left = xs?.filter((y) => y !== x); return left?.length ? left : undefined; };
/** Approved by the owner, or by anyone while approval is off. */
const approved = async (ctx: MutationCtx, p: Post) => (await approvalOff(ctx)) || (!!p.approvedAt && !!p.approvedByOwner);
const setState = (p: Post, s: State): State[] => [...(p.sends ?? []).filter((x) => x.platform !== s.platform), s];

/** Starts each of these places: on its way, or a reminder. */
async function start(ctx: MutationCtx, p: Post, which: Platform[], why?: string): Promise<void> {
  const now = Date.now(), how = await howItGoes(ctx, p);
  let sends = p.sends ?? [];
  const mine: State[] = [];
  for (const h of how.filter((x) => which.includes(x.platform))) {
    const no = h.platform === "tiktok" ? h.why : why ?? h.why;
    if (no || !connects(h.platform)) { mine.push({ platform: h.platform, state: "reminder", text: no ?? "", at: now, ...(connects(h.platform) && p.maybeUp?.includes(h.platform) ? { unsure: true } : {}) }); continue; }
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
    const now = Date.now(), off = [...(await pausedNow(ctx)), ...(await readOnlyNow(ctx))] as Id<"businesses">[];
    // MT4: a paused business posts nothing. Its posts keep their time, so turned back on, one that's long past is left for
    // a person (begin), and they don't fill this list meanwhile.
    const posts = await ctx.db.query("posts").withIndex("by_send", (q) => q.gt("sendAt", 0).lte("sendAt", now)).filter((q) => q.and(...off.map((b) => q.neq(q.field("businessId"), b)))).take(200);
    const sends = (await ctx.db.query("postSends").withIndex("by_next", (q) => q.lte("nextAt", now)).filter((q) => q.and(...off.map((b) => q.neq(q.field("businessId"), b)))).take(200)).filter((s) => !s.leaseUntil || s.leaseUntil <= now);
    const of = (x: { _id: string; businessId?: Id<"businesses"> }) => ({ id: x._id, biz: x.businessId ?? null });
    return { posts: posts.map(of), sends: sends.map(of) };
  },
});

export const begin = internalMutation({
  args: { postId: v.id("posts") },
  handler: async (ctx, { postId }) => {
    const p = await ctx.db.get(postId), now = Date.now();
    if (!p?.sendAt || p.sendAt > now) return; // moved, or another run has it
    if (p.status !== "scheduled") { await ctx.db.patch(p._id, { sendAt: undefined }); return; }
    const left = p.places.filter((x) => !p.results?.some((r) => r.platform === x.platform) && !p.sends?.some((s) => s.platform === x.platform)).map((x) => x.platform);
    // Looked at again now: what was right when it was scheduled may not be any more.
    const no = problemsOf(p, wordsOf(await bodyOf(ctx, p)))[0]?.text ?? ((await approved(ctx, p)) ? null : "It isn't approved.") ?? (await stillInReview(ctx, p));
    await start(ctx, p, left, no ?? (now - p.sendAt > LATE_MS ? "Its time had already passed when WP got to it, so WP left it for you." : undefined));
  },
});

/** Every minute. One post's trouble doesn't stop the others. */
export const runDue = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    type Item = { id: string; biz: Id<"businesses"> | null };
    const d: { posts: Item[]; sends: Item[] } = await ctx.runQuery(internal.publish.due, {});
    let bad = "";
    const each = async (xs: Item[], f: (x: { id: string; biz: Id<"businesses"> }) => Promise<unknown>) => { for (const x of xs) { try { if (x.biz) await f({ id: x.id, biz: x.biz }); } catch (e) { bad ||= String((e as Error).message).slice(0, 200); } } };
    await each(d.posts, (x) => ctx.runMutation(internal.publish.begin, { postId: x.id as Id<"posts">, asBusiness: x.biz }));
    await each(d.sends, (x) => ctx.scheduler.runAfter(0, internal.publishRun.step, { sendId: x.id as Id<"postSends">, asBusiness: x.biz }));
    if (bad) await ctx.runMutation(internal.siteWatch.jobFailed, { name: "publish.runDue", error: bad });
    return d.posts.length + d.sends.length;
  },
});

// ---------- one run ----------

/** What a row in hand means when nobody can say more: told to publish, or given the whole file, it may be up. */
const mayBeUp = (s: Send) => !!s.askedAt || !!s.videoId || (!!s.total && s.offset === s.total);
const MAX_CUTS = 3, MAX_AGE = 24 * HOUR; // then it's a person's: a run cut off again and again, or a day on the way

/** Takes the row for one run and gives it all the run needs. Null: nothing to do, or another run has it. */
export const claim = internalMutation({
  args: { sendId: v.id("postSends") },
  handler: async (ctx, { sendId }) => {
    const s = await ctx.db.get(sendId), now = Date.now();
    if (!s || s.nextAt > now + 1_000 || (s.leaseUntil && s.leaseUntil > now)) return null;
    if ((await pauseOf(ctx, s.businessId)) || (await isReadOnly(ctx, s.businessId))) return null; // MT4, MT5-D9: it waits where it is
    const p = await ctx.db.get(s.postId);
    if (!p || p.status !== "scheduled" || p.sends?.find((x) => x.platform === s.platform)?.state !== "sending") {
      await drop(ctx, s);
      const sends = p?.sends?.filter((x) => x.platform !== s.platform || x.state !== "sending");
      if (p) await ctx.db.patch(p._id, { sends: sends?.length ? sends : undefined }); // taken off the schedule meanwhile: nothing holds it
      return null;
    }
    // A lease still on it means the last run never said how it ended.
    const cuts = s.leaseUntil ? (s.cuts ?? 0) + 1 : s.cuts ?? 0;
    if (cuts >= MAX_CUTS || now - s.startedAt > MAX_AGE) {
      if (s.videoId) await finished(ctx, s, p, { url: youtubeLink(s.format, s.videoId), notes: ["couldn't check it, or add its cover and playlist. Look at it in YouTube Studio"] });
      else await ended(ctx, s, p, { state: "failed", text: cuts >= MAX_CUTS ? "WP was cut off each time it tried." : "It was still on its way after a day.", unsure: mayBeUp(s) });
      return null;
    }
    const run = s.run + 1;
    await ctx.db.patch(s._id, { run, cuts, leaseUntil: now + LEASE_MS, nextAt: now + LEASE_MS });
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

/** It's up. */
async function finished(ctx: MutationCtx, s: Send, p: Post, e: { url?: string; notes: string[]; look?: string }) {
  const now = Date.now(), name = PLATFORM_NAMES[s.platform];
  await drop(ctx, s);
  const results = [...(p.results ?? []).filter((r) => r.platform !== s.platform), { platform: s.platform, at: now, by: "WP", auto: true, ...(e.url ? { url: e.url } : {}) }];
  const all = p.places.every((x) => results.some((r) => r.platform === x.platform)), sends = (p.sends ?? []).filter((x) => x.platform !== s.platform);
  await ctx.db.patch(p._id, { results, sends: sends.length && !all ? sends : undefined, maybeUp: without(p.maybeUp, s.platform), updatedAt: now, ...(all ? { status: "posted" as const, postedAt: now } : {}) });
  await addLog(ctx, p._id, "WP", `posted it to ${name}`, ...e.notes);
  if (e.look && p.businessId) await ctx.scheduler.runAfter(0, internal.bell.post, { kind: "posts", businessId: p.businessId, title: `Look at ${titleOf(p)}: ${e.look}`, key: `post-look:${p._id}:${s.platform}:${now}`, link: `/marketing/planner/${p._id}` });
}
/** It isn't, or nobody can say (unsure). Said once, to everyone with Marketing. */
async function ended(ctx: MutationCtx, s: Send, p: Post, e: { state: "failed" | "reminder"; text: string; unsure: boolean }) {
  const now = Date.now(), name = PLATFORM_NAMES[s.platform];
  await drop(ctx, s);
  await ctx.db.patch(p._id, { sends: setState(p, { platform: s.platform, state: e.state, text: e.text, at: now, ...(e.unsure ? { unsure: true } : {}) }), ...(e.unsure ? { maybeUp: [...(without(p.maybeUp, s.platform) ?? []), s.platform] } : {}), updatedAt: now });
  await addLog(ctx, p._id, "WP", e.state === "reminder" ? `couldn't sign in to ${name}, so it sent a reminder instead` : `couldn't post it to ${name}`);
  await ctx.scheduler.runAfter(0, internal.publish.tell, { postId: p._id, kind: e.state, platforms: [s.platform], at: now });
}

/** How a run ended. next: the step after it, and when. */
export const record = internalMutation({
  args: {
    sendId: v.id("postSends"), run: v.number(),
    end: v.union(
      v.object({ is: v.literal("next"), patch, wait: v.number(), keep: v.optional(v.boolean()) }),
      v.object({ is: v.literal("done"), url: v.optional(v.string()), notes: v.array(v.string()), look: v.optional(v.string()) }),
      v.object({ is: v.literal("later"), text: v.string(), restart: v.boolean() }),
      v.object({ is: v.literal("failed"), text: v.string(), unsure: v.optional(v.boolean()) }),
      v.object({ is: v.literal("signin"), text: v.string() }),
    ),
  },
  handler: async (ctx, a) => {
    const s = await held(ctx, a);
    if (!s) return;
    const now = Date.now(), e = a.end;
    const go = async (more: Partial<Send>, wait: number) => { await ctx.db.patch(s._id, { ...more, leaseUntil: undefined, cuts: undefined, nextAt: now + wait }); await ctx.scheduler.runAfter(wait, internal.publishRun.step, { sendId: s._id }); };
    if (e.is === "next") return await go({ ...e.patch, ...(e.keep ? {} : { tries: 0 }) }, e.wait);
    const again = e.is === "later" ? RETRY_MS[s.tries] : undefined;
    // Starting over after it was told to publish, or had the whole file, could post it twice.
    if (e.is === "later" && again !== undefined && !(e.restart && mayBeUp(s)) && (!e.restart || (s.redone ?? 0) < 3)) {
      const afresh = e.restart ? { step: s.platform === "instagram" ? "make" : "start", children: undefined, container: undefined, askedAt: undefined, session: undefined, total: undefined, offset: undefined, checks: undefined, redone: (s.redone ?? 0) + 1 } : {};
      return await go({ ...afresh, tries: s.tries + 1 }, again);
    }
    const p = await ctx.db.get(s.postId);
    if (!p) return await drop(ctx, s);
    if (e.is === "done") return await finished(ctx, s, p, e);
    await ended(ctx, s, p, {
      state: e.is === "signin" ? "reminder" : "failed", text: e.is === "later" ? `${e.text} WP tried ${s.tries + 1} times.` : e.text,
      unsure: e.is === "failed" ? !!e.unsure : mayBeUp(s), // a plain refusal means it isn't up
    });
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

async function isntThere(ctx: MutationCtx, p: Post, on: Connects, by: string): Promise<Post> {
  const sends = p.sends?.map((s) => (s.platform === on ? { ...s, unsure: undefined } : s));
  await ctx.db.patch(p._id, { maybeUp: without(p.maybeUp, on), sends });
  await addLog(ctx, p._id, by, `looked, and it isn't on ${PLATFORM_NAMES[on]}`);
  return (await ctx.db.get(p._id))!;
}
/** Someone looked: it isn't on that platform after all, so WP may post it there at its time. */
export const notThere = mutation({
  args: { postId: v.string(), platform: v.union(v.literal("instagram"), v.literal("youtube")) },
  handler: async (ctx, a): Promise<null> => {
    const me = await requireAll(ctx, "marketing"), p = await postOf(ctx, a.postId);
    if (p.maybeUp?.includes(a.platform) && p.status !== "posted") await isntThere(ctx, p, a.platform, me.name || "Someone");
    return null;
  },
});

/** Try again: sends it to that platform now. For one that failed, or became a reminder and could go by itself again. */
export const tryAgain = mutation({
  args: { postId: v.string(), platform: v.union(v.literal("instagram"), v.literal("youtube")), notThere: v.optional(v.boolean()), seen: v.optional(v.number()) },
  handler: async (ctx, a): Promise<{ sending: boolean; why: string | null }> => {
    const me = await requireAll(ctx, "marketing");
    let p = await postOf(ctx, a.postId);
    const s = p.sends?.find((x) => x.platform === a.platform);
    if (s?.state === "sending") return { sending: true, why: null };
    if (!s || p.status !== "scheduled") throw new ConvexError("It isn't waiting to be posted there any more.");
    if (a.seen !== undefined && a.seen !== (p.stamp ?? 0)) throw new ConvexError("It changed since you opened it. Look at it again, then try again.");
    if (!(await approved(ctx, p))) { // a teammate did, while approval was off. The owner's own press is their approval of what they see.
      if (me.team || a.seen === undefined) throw new ConvexError("The owner has to approve it first.");
      await ctx.db.patch(p._id, { approvedAt: Date.now(), approvedBy: me.name || me.email, approvedByOwner: true });
      await addLog(ctx, p._id, me.name || me.email, "approved it");
      p = await postOf(ctx, a.postId);
    }
    if (p.maybeUp?.includes(a.platform)) {
      if (!a.notThere) return { sending: false, why: `${maybeText(a.platform)} Look there first.` };
      p = await isntThere(ctx, p, a.platform, me.name || "Someone");
    }
    const no = problemsOf(p, wordsOf(await bodyOf(ctx, p)))[0]?.text ?? (await stillInReview(ctx, p)) ?? (await howItGoes(ctx, p)).find((h) => h.platform === a.platform)?.why;
    if (no) return { sending: false, why: no };
    await addLog(ctx, p._id, me.name || "Someone", `tried ${PLATFORM_NAMES[a.platform]} again`);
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
    await ctx.scheduler.runAt(at, internal.publish.again, { postId: p._id, who: me.userId, was: p.at ?? 0, at });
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
    let url: string | null = f.from === "here" ? f.url : null;
    if (f.from === "dropbox") {
      const at: { path: string; businessId: Id<"businesses"> | null } = await ctx.runQuery(internal.posts.fileFor, a);
      if (at.businessId) url = await ctx.runAction(internal.dropbox.temporaryLink, { path: at.path, asBusiness: at.businessId }).catch(() => null);
      if (!url) throw new ConvexError("Dropbox couldn't open that file. It may have been moved or deleted.");
    }
    if (!url) throw new ConvexError("That file can't be downloaded right now. Try again in a few minutes.");
    return { url, name: f.name, attachment: await comesAsDownload(url) };
  },
});
/** An hour later, if it still waits at the same time and still for a person. */
export const again = internalMutation({
  args: { postId: v.id("posts"), who: v.id("users"), was: v.number(), at: v.number() },
  handler: async (ctx, a) => {
    const p = await ctx.db.get(a.postId), left = p?.sends?.filter((s) => s.state !== "sending") ?? [];
    if (!p?.businessId || !left.length || p.status !== "scheduled" || (p.at ?? 0) !== a.was) return;
    await ctx.runMutation(internal.bell.post, { kind: "posts", businessId: p.businessId, title: `Time to post on ${platformsText(left.map((s) => s.platform))}: ${titleOf(p)}`, key: `post-again:${p._id}:${a.who}:${a.at}`, link: `/marketing/planner/${p._id}?post=now`, only: a.who });
  },
});
/** Once, only if Planner went live before this did: posts already on the schedule are given their time to go. Run it for
 *  each business: `npx convex run publish:catchUp '{"asBusiness":"<id>"}'`. */
export const catchUp = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const biz = businessInScope(ctx), now = Date.now();
    if (!biz) return 0;
    let n = 0;
    for (const p of await ctx.db.query("posts").withIndex("by_business_status", (q) => q.eq("businessId", biz).eq("status", "scheduled")).take(1000)) if (p.at && p.at > now && !p.sendAt) { await ctx.db.patch(p._id, { sendAt: p.at }); n++; }
    return n;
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
