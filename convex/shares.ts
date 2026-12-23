// Shares (client side C2, Oct 23): the Share button on a client, a project or a video makes a link that lets
// someone outside see it. Owner functions make and manage shares; `open` and `touch` are what a share link
// calls (anyone, gated by lib/shareAccess). Share links look like review.wranglerportal.com/s/<token>.
import { internalAction, internalMutation, internalQuery, mutation, query } from "./lib/functions";
import { refuseReadOnly } from "./lib/readOnly";
import { audit } from "./lib/audit";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { hasLogin } from "./lib/joining";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { viewsForShare } from "./views";
import { downloadsForShare, removeShareDownloads } from "./lib/downloadRows";
import { requireMe, requireSignedIn, requireAll } from "./lib/access";
import { belonging, recalling } from "./lib/together";
import { accessToVersion, limitKey, shareArg } from "./lib/viewer";
import { bump } from "./lib/rate";
import { ensureInvite } from "./clients";
import { randomToken } from "./lib/hash";
import { SITE, didntGo, sendEmail } from "./lib/email";
import { downloadInfo, downloadName, signedThumbUrl } from "./lib/media";
import { mailBrandOf, type MailBrand } from "./lib/mail";
import { shareInviteMail } from "./lib/mails";
import { publicBrand } from "./lib/business";
import { clientKey, coveredProjects, coveredVideos, gateShare, sameBusiness, shareCovers, labelOf, notifiesDownloads, MIN_PASSCODE, passProof, passcodeHash, shareState, showsAllVersions, type Share, shareByToken } from "./lib/shareAccess";

const target = v.object({ kind: v.union(v.literal("client"), v.literal("project"), v.literal("video")), client: v.optional(v.string()), projectId: v.optional(v.id("projects")), videoId: v.optional(v.id("videos")) });
const settings = { access: v.union(v.literal("view"), v.literal("comment")), allVersions: v.boolean(), downloads: v.boolean(), emailNewVersions: v.boolean(), expiresAt: v.optional(v.number()), passcode: v.optional(v.string()),
  notifyDownloads: v.optional(v.boolean()) /* Dec 14: tell the owner when someone downloads through it (left out: on) */ };

const MAX_PASSCODE = 60;
const cleanPass = (p: string | undefined) => {
  const s = (p ?? "").trim();
  if (s.length > MAX_PASSCODE) throw new ConvexError("Keep the passcode under 60 characters.");
  if (s && s.length < MIN_PASSCODE) throw new ConvexError(`Use at least ${MIN_PASSCODE} characters for the passcode.`);
  return s;
};

/** Checks the target exists and returns the share's target fields. */
async function targetFields(ctx: QueryCtx | MutationCtx, t: { kind: "client" | "project" | "video"; client?: string; projectId?: Id<"projects">; videoId?: Id<"videos"> }) {
  if (t.kind === "client") {
    const name = clientKey(t.client);
    if (!name) throw new ConvexError("Which client?");
    const onProjects = (await ctx.db.query("projects").collect()).some((p) => clientKey(p.client) === name);
    const made = await ctx.db.query("clients").withIndex("by_name", (q) => q.eq("name", name)).first();
    if (!onProjects && !made) throw new ConvexError("That client doesn't exist.");
    return { kind: "client" as const, client: name };
  }
  if (t.kind === "project") {
    if (!t.projectId || !(await ctx.db.get(t.projectId))) throw new ConvexError("That project doesn't exist.");
    return { kind: "project" as const, projectId: t.projectId };
  }
  if (!t.videoId || !(await ctx.db.get(t.videoId))) throw new ConvexError("That video doesn't exist.");
  return { kind: "video" as const, videoId: t.videoId };
}

async function membersOf(ctx: QueryCtx | MutationCtx, shareId: Id<"shares">) {
  return await ctx.db.query("shareMembers").withIndex("by_share", (q) => q.eq("shareId", shareId)).collect();
}

/** What publicShare looks up for each link; for a long list, read once for them all (MT2). */
async function shareLooks(ctx: QueryCtx | MutationCtx, links: number) {
  return { ctx: await recalling(ctx, ["projects", "videos"], links), members: await belonging(ctx, "shareMembers", "by_share", "shareId", links), invites: await belonging(ctx, "invites", "by_email", "email", links) };
}
async function publicShares(ctx: QueryCtx | MutationCtx, rows: Share[]) {
  const look = await shareLooks(ctx, rows.length);
  const out = [];
  for (const s of rows.sort((a, b) => b.createdAt - a.createdAt || b._creationTime - a._creationTime)) out.push(await publicShare(ctx, s, look));
  return out;
}

async function publicShare(ctx: QueryCtx | MutationCtx, s: Share, look?: Awaited<ReturnType<typeof shareLooks>>) {
  const by = look ?? await shareLooks(ctx, 1);
  const l = await labelOf(by.ctx, s);
  const members = s.who === "invited" ? await by.members(s._id) : [];
  const people = [];
  for (const m of members) {
    const invite = (await by.invites(m.email)).find((i) => !i.revokedAt);
    const user = invite?.userId ? await ctx.db.get(invite.userId) : null;
    people.push({ email: m.email, name: user?.name ?? invite?.name ?? null, hasAccount: invite?.acceptedAt !== undefined, invited: !!invite, emailedAt: m.emailedAt ?? null });
  }
  const now = Date.now();
  return {
    _id: s._id, token: s.token, url: `${SITE()}/s/${s.token}`, kind: s.kind, client: s.client ?? null, projectId: s.projectId ?? null, videoId: s.videoId ?? null,
    label: l.label, sub: l.sub, gone: l.gone,
    access: s.access, who: s.who, allVersions: s.allVersions, downloads: s.downloads, emailNewVersions: s.emailNewVersions, notifyDownloads: notifiesDownloads(s),
    expiresAt: s.expiresAt ?? null, hasPasscode: !!s.passcodeHash, createdAt: s.createdAt, offAt: s.offAt ?? null,
    state: (shareState(s, now) ?? "on") as "on" | "off" | "expired",
    lastOpenedAt: s.lastOpenedAt ?? null, openCount: s.openCount ?? 0, people,
  };
}
export type PublicShare = Awaited<ReturnType<typeof publicShare>>;

// ---------- owner ----------

export const create = mutation({
  args: { target, ...settings, who: v.union(v.literal("link"), v.literal("invited")), emails: v.optional(v.array(v.string())) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "review");
    const t = await targetFields(ctx, a.target);
    const pass = a.who === "link" ? cleanPass(a.passcode) : "";
    if (a.expiresAt !== undefined && a.expiresAt <= Date.now()) throw new ConvexError("The expiry date is already in the past.");
    let token = randomToken(16);
    while (await ctx.db.query("shares").withIndex("by_token", (q) => q.eq("token", token)).unique()) token = randomToken(16);
    const shareId = await ctx.db.insert("shares", {
      token, ...t, access: a.access, who: a.who, allVersions: a.allVersions, downloads: a.downloads, emailNewVersions: a.emailNewVersions,
      ...(a.notifyDownloads !== undefined ? { notifyDownloads: a.notifyDownloads } : {}),
      ...(a.expiresAt !== undefined ? { expiresAt: a.expiresAt } : {}), ...(pass ? { passcodeHash: await passcodeHash(token, pass) } : {}),
      createdAt: Date.now(), createdBy: me.userId,
    });
    const added: string[] = [];
    if (a.who === "invited") for (const e of a.emails ?? []) if (e.trim()) added.push(await addPerson(ctx, shareId, e));
    { const sh = (await ctx.db.get(shareId))!; await audit(ctx, { kind: "sent", text: `shared ${(await labelOf(ctx, sh)).label}${added.length ? ` with ${added.join(", ")}` : " by link"}`, where: "Review › Shares" }); }
    return { shareId, token, url: `${SITE()}/s/${token}`, added };
  },
});

async function addPerson(ctx: MutationCtx, shareId: Id<"shares">, rawEmail: string, name?: string) {
  const { email } = await ensureInvite(ctx, rawEmail, name);
  const members = await membersOf(ctx, shareId);
  if (!members.some((m) => m.email === email)) {
    await ctx.db.insert("shareMembers", { shareId, email, addedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.shares.sendInviteEmail, { shareId, email });
  }
  return email;
}

export const update = mutation({
  args: { shareId: v.id("shares"), access: v.optional(settings.access), allVersions: v.optional(v.boolean()), downloads: v.optional(v.boolean()), emailNewVersions: v.optional(v.boolean()), notifyDownloads: v.optional(v.boolean()),
    expiresAt: v.optional(v.union(v.number(), v.null())), passcode: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "review");
    const s = await ctx.db.get(a.shareId);
    if (!s) throw new ConvexError("That share is gone.");
    const patch: Partial<Doc<"shares">> = {};
    if (a.access !== undefined) patch.access = a.access;
    if (a.allVersions !== undefined) patch.allVersions = a.allVersions;
    if (a.downloads !== undefined) patch.downloads = a.downloads;
    if (a.emailNewVersions !== undefined) patch.emailNewVersions = a.emailNewVersions;
    if (a.notifyDownloads !== undefined) patch.notifyDownloads = a.notifyDownloads;
    if (a.expiresAt !== undefined) {
      if (a.expiresAt !== null && a.expiresAt <= Date.now()) throw new ConvexError("The expiry date is already in the past.");
      patch.expiresAt = a.expiresAt ?? undefined;
    }
    if (a.passcode !== undefined) {
      if (s.who === "invited" && a.passcode) throw new ConvexError("Invited shares don't take a passcode; the sign-in is the lock.");
      const pass = a.passcode === null ? "" : cleanPass(a.passcode);
      patch.passcodeHash = pass ? await passcodeHash(s.token, pass) : undefined;
    }
    await ctx.db.patch(a.shareId, patch);
    // Dec 9 (step 8 review L2): the connector changes links directly now, so Activity names the link and the change.
    const bits = [a.access !== undefined && a.access !== s.access ? (a.access === "comment" ? "notes on" : "view only") : "", a.downloads !== undefined && a.downloads !== s.downloads ? `downloads ${a.downloads ? "on" : "off"}` : "",
      a.allVersions !== undefined && a.allVersions !== s.allVersions ? (a.allVersions ? "every version" : "latest version only") : "", a.passcode !== undefined ? (patch.passcodeHash ? "passcode set" : "passcode removed") : "",
      a.expiresAt !== undefined ? (a.expiresAt === null ? "no expiry" : `expires ${new Date(a.expiresAt).toISOString().slice(0, 10)}`) : "", a.emailNewVersions !== undefined && a.emailNewVersions !== s.emailNewVersions ? `new-cut emails ${a.emailNewVersions ? "on" : "off"}` : "",
      a.notifyDownloads !== undefined && a.notifyDownloads !== notifiesDownloads(s) ? `download notices ${a.notifyDownloads ? "on" : "off"}` : ""].filter(Boolean);
    if (bits.length) await audit(ctx, { kind: "settings", text: `changed the review link for ${(await labelOf(ctx, s)).label}: ${bits.join(", ")}`, where: "Review › Shares" });
  },
});

export const setOff = mutation({ whenReadOnly: true,
  args: { shareId: v.id("shares"), off: v.boolean() },
  handler: async (ctx, { shareId, off }) => {
    await requireAll(ctx, "review");
    const s = await ctx.db.get(shareId);
    if (!s) throw new ConvexError("That share is gone.");
    if (!off) await refuseReadOnly(ctx, s.businessId); // MT5: that gives access back
    await ctx.db.patch(shareId, { offAt: off ? Date.now() : undefined });
    if (!!s.offAt !== off) await audit(ctx, { kind: "settings", text: `turned the review link for ${(await labelOf(ctx, s)).label} ${off ? "off" : "back on"}`, where: "Review › Shares" });
  },
});

export const remove = mutation({ whenReadOnly: true,
  args: { shareId: v.id("shares") },
  handler: async (ctx, { shareId }) => {
    await requireAll(ctx, "review");
    const s = await ctx.db.get(shareId);
    if (!s) throw new ConvexError("That share is gone."); // (step 8 review L1: said, as off and change say it)
    await audit(ctx, { kind: "settings", text: `deleted the review link for ${(await labelOf(ctx, s)).label}`, where: "Review › Shares" });
    for (const m of await membersOf(ctx, shareId)) await ctx.db.delete(m._id);
    for (const a of await ctx.db.query("shareActivity").withIndex("by_share", (q) => q.eq("shareId", shareId)).collect()) await ctx.db.delete(a._id);
    // Heston, Dec 14: the link's download records are "deleted along with a deleted link" (its activity already was).
    const more = await removeShareDownloads(ctx, shareId);
    await ctx.db.delete(shareId);
    if (more) await ctx.scheduler.runAfter(0, internal.downloads.purgeShare, { shareId });
  },
});

export const addMember = mutation({
  args: { shareId: v.id("shares"), email: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "review");
    const s = await ctx.db.get(a.shareId);
    if (!s) throw new ConvexError("That share is gone.");
    if (s.who !== "invited") throw new ConvexError("This share is open to anyone with the link; there's no list to add to.");
    await audit(ctx, { kind: "sent", text: `shared ${(await labelOf(ctx, s)).label} with ${a.email.trim().toLowerCase()}`, where: "Review › Shares" });
    return { email: await addPerson(ctx, a.shareId, a.email, a.name) };
  },
});

// Send a person's invite email again (owner; at most once a minute per person).
export const resendInvite = mutation({
  args: { shareId: v.id("shares"), email: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "review");
    const email = a.email.trim().toLowerCase();
    const m = (await membersOf(ctx, a.shareId)).find((x) => x.email === email);
    if (!m) throw new ConvexError("That person isn't on this share.");
    if (m.emailedAt && Date.now() - m.emailedAt < 60_000) throw new ConvexError("Sent less than a minute ago; give it a moment.");
    await ctx.scheduler.runAfter(0, internal.shares.sendInviteEmail, { shareId: a.shareId, email });
  },
});

export const removeMember = mutation({ whenReadOnly: true,
  args: { shareId: v.id("shares"), email: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "review");
    const email = a.email.trim().toLowerCase();
    for (const m of await membersOf(ctx, a.shareId)) if (m.email === email) await ctx.db.delete(m._id);
  },
});

// Settings › Shares: every share, newest first.
export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "review");
    const rows = await ctx.db.query("shares").collect();
    return await publicShares(ctx, rows);
  },
});

// The shares on one client, project or video (the Share dialog shows what already exists).
export const forTarget = query({
  args: { target },
  handler: async (ctx, { target: t }) => {
    await requireAll(ctx, "review");
    const rows = (await ctx.db.query("shares").collect()).filter((s) =>
      t.kind === "client" ? s.kind === "client" && clientKey(s.client) === clientKey(t.client)
        : t.kind === "project" ? s.kind === "project" && s.projectId === t.projectId
          : s.kind === "video" && s.videoId === t.videoId);
    return await publicShares(ctx, rows);
  },
});

// Every share that covers a video, however it was made (the video page shows "Shared" when any does).
export const coveringVideo = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => {
    await requireAll(ctx, "review");
    const vid = await ctx.db.get(videoId);
    if (!vid) return [];
    const p = await ctx.db.get(vid.projectId);
    const rows = (await ctx.db.query("shares").collect()).filter((s) => shareCovers(s, vid, p));
    return await publicShares(ctx, rows);
  },
});

export const activity = query({
  args: { shareId: v.id("shares"), limit: v.optional(v.number()) },
  handler: async (ctx, { shareId, limit }) => {
    await requireAll(ctx, "review");
    const n = Math.min(limit ?? 50, 200);
    const rows = await ctx.db.query("shareActivity").withIndex("by_share", (q) => q.eq("shareId", shareId)).order("desc").take(n);
    const out: Array<{ _id: string; kind: "opened" | "viewed" | "note" | "watched" | "downloaded"; download?: { version: number | null; quality: "original" | "1080p"; name: string }; who: string; at: number; videoId: Id<"videos"> | null; videoTitle: string | null; noteId: Id<"notes"> | null; watch?: { version: number; watchedSec: number; maxSec: number; lengthSec: number; completed: boolean } }> = [];
    for (const r of rows) {
      const vid = r.videoId ? await ctx.db.get(r.videoId) : null;
      out.push({ _id: r._id, kind: r.kind, who: r.who, at: r.at, videoId: r.videoId ?? null, videoTitle: vid?.title ?? null, noteId: r.noteId ?? null });
    }
    // C9: what they watched, from the player's heartbeat (one line per sitting, placed by when it was last seen).
    for (const w of await viewsForShare(ctx, shareId, n)) {
      out.push({ _id: `w:${w.videoId}:${w.startedAt}`, kind: "watched", who: w.who, at: w.lastAt, videoId: w.videoId, videoTitle: w.videoTitle, noteId: null, watch: { version: w.version, watchedSec: w.watchedSec, maxSec: w.maxSec, lengthSec: w.lengthSec, completed: w.completed } });
    }
    // Dec 14 (step 9): what they downloaded through it.
    for (const d of await downloadsForShare(ctx, shareId, n)) {
      out.push({ _id: `d:${d._id}`, kind: "downloaded", who: d.who, at: d.at, videoId: d.videoId, videoTitle: d.videoTitle, noteId: null, download: { version: d.version, quality: d.quality, name: d.name } });
    }
    return out.sort((a, b) => b.at - a.at).slice(0, n);
  },
});

// ---------- the share link (anyone; gated) ----------


// What a share link shows. The answer depends on who's asking and the share's state; nothing outside the share
// is ever returned. Streams and signed links come with C3; this returns the structure and the metadata.
export const open = query({
  args: { token: v.string(), passcode: v.optional(v.string()) },
  handler: async (ctx, { token, passcode }) => {
    const g = await gateShare(ctx, token, passcode);
    // Step 6b: who shared it (name and logo) goes only where the label already does: a switched-off or expired link, and an open one.
    if (!g.ok) {
      const told = g.share && (g.reason === "off" || g.reason === "expired") ? g.share : null;
      // MT3 (D3): shared with them, but they haven't said yes to this business yet. One tap on Join answers its invite.
      if (g.reason === "join") return { state: "join" as const, invite: g.invite, label: null, ...(await publicBrand(ctx, g.share.businessId ?? null)) };
      return { state: g.reason, label: told ? (await labelOf(ctx, told)).label : null, ...(told ? await publicBrand(ctx, told.businessId ?? null) : { from: null, logo: null }) };
    }
    const s = g.share;
    const projects = await coveredProjects(ctx, s);
    const videos = await coveredVideos(ctx, s);
    const outVideos = [];
    for (const vid of videos) {
      const all = (await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", vid._id)).collect()).filter((x) => x.status === "ready").sort((a, b) => a.number - b.number);
      const shown = showsAllVersions(s) ? all : all.slice(-1);
      if (!shown.length) continue; // nothing playable yet: a client doesn't see an empty video
      outVideos.push({
        _id: vid._id, title: vid.title, number: vid.number ?? null, projectId: vid.projectId, updatedAt: vid.updatedAt,
        versions: await Promise.all(shown.map(async (x) => ({
          _id: x._id, number: x.number, frameCount: x.frameCount ?? null, fpsNum: x.fpsNum ?? 24000, fpsDen: x.fpsDen ?? 1001, startTimecode: x.startTimecode,
          width: x.width ?? null, height: x.height ?? null, createdAt: x.createdAt, description: x.description ?? null, thumbUrl: await signedThumbUrl(x),
          // C3: what Download gives, when the share allows downloads. D152 fix (H1, L2): no link here (made per click
          // by library.downloadLink) and the video's title, not the upload's file name.
          download: s.downloads ? (() => { const d = downloadInfo(x); return d ? { versionId: x._id, name: downloadName(x, d.ext, { owner: false, title: vid.title }), bytes: d.bytes } : null; })() : null,
        }))),
      });
    }
    const l = await labelOf(ctx, s);
    return {
      state: "ok" as const, ...(await publicBrand(ctx, s.businessId ?? null)), token: s.token, kind: s.kind, label: l.label, sub: l.sub, access: s.access, who: s.who, allVersions: s.allVersions, downloads: s.downloads,
      expiresAt: s.expiresAt ?? null, guest: g.guest, viewer: g.viewer.kind === "nobody" ? null : { kind: g.viewer.kind, name: g.viewer.name, email: g.viewer.email },
      client: s.kind === "client" ? s.client ?? null : (projects[0]?.client ?? null),
      projects: projects.map((p) => ({ _id: p._id, name: p.name, jobNumber: p.jobNumber ?? null, client: p.client ?? null })),
      videos: outVideos,
    };
  },
});

// The passcode box on a link share. Five wrong tries lock the share for a minute, doubling each time (an hour at
// most); the page keeps the proof it gets back, never the passcode (security review, Oct 23).
export const unlock = mutation({ whenReadOnly: true,
  args: { token: v.string(), passcode: v.string() },
  handler: async (ctx, { token, passcode }) => {
    const s = await shareByToken(ctx, token);
    if (!s || shareState(s)) return { state: "missing" as const };
    if (!s.passcodeHash) return { state: "none" as const };
    const now = Date.now();
    if (s.passLockedUntil && s.passLockedUntil > now) return { state: "locked" as const, seconds: Math.ceil((s.passLockedUntil - now) / 1000) };
    if ((await passcodeHash(token, passcode.trim())) !== s.passcodeHash) {
      const fails = (s.passFails ?? 0) + 1;
      const lock = fails >= 5 ? Math.min(60, 2 ** (fails - 5)) * 60_000 : 0;
      await ctx.db.patch(s._id, { passFails: fails, ...(lock ? { passLockedUntil: now + lock } : {}) });
      return lock ? { state: "locked" as const, seconds: lock / 1000 } : { state: "wrong" as const };
    }
    if (s.passFails) await ctx.db.patch(s._id, { passFails: 0, passLockedUntil: undefined });
    return { state: "ok" as const, proof: await passProof(token, s.passcodeHash) };
  },
});

// Records an open or a view on a share (the link page calls it). Same gate as `open`; one row per person, kind and
// video per half hour, so a page that refreshes doesn't pile up rows.
export const touch = mutation({ whenReadOnly: true,
  args: { token: v.string(), passcode: v.optional(v.string()), kind: v.union(v.literal("opened"), v.literal("viewed")), videoId: v.optional(v.id("videos")), guestName: v.optional(v.string()), guestKey: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const g = await gateShare(ctx, a.token, a.passcode);
    if (!g.ok) return { recorded: false, state: g.reason };
    const s = g.share;
    if (a.videoId && !(await coveredVideos(ctx, s)).some((x) => x._id === a.videoId)) return { recorded: false, state: "notCovered" };
    const viewer = g.viewer;
    // MT3 (T3.6): signed in for another business, on a plain link: a guest, as they'd be signed out (lib/viewer.ts seenAs).
    const stranger = viewer.kind === "client" && viewer.businessId === null && s.who !== "invited";
    const who = stranger ? "Someone (guest)" : viewer.kind === "owner" ? `${viewer.name?.trim().split(/\s+/)[0] || "Owner"} (owner)` : viewer.kind === "client" ? `${viewer.name} · ${viewer.email}` : `${(a.guestName ?? "").trim().slice(0, 60) || "Someone"} (guest)`;
    // One row per person, kind and video per half hour; guests are told apart by their browser key, not the name they type.
    const whoKey = viewer.kind === "nobody" ? `g:${(a.guestKey ?? "").slice(0, 80)}` : viewer.kind === "client" ? `u:${viewer.userId}` : "owner";
    const now = Date.now();
    const recent = await ctx.db.query("shareActivity").withIndex("by_share", (q) => q.eq("shareId", s._id).gt("at", now - 30 * 60_000)).take(500);
    if (recent.length >= 500) return { recorded: false, state: "busy" };
    if (recent.some((r) => r.kind === a.kind && (r.whoKey ?? r.who) === (r.whoKey ? whoKey : who) && (r.videoId ?? null) === (a.videoId ?? null))) return { recorded: false, state: "recent" };
    await ctx.db.insert("shareActivity", { shareId: s._id, kind: a.kind, who, whoKey, ...(a.videoId ? { videoId: a.videoId } : {}), at: now });
    if (viewer.kind !== "owner" && a.kind === "opened") await ctx.db.patch(s._id, { lastOpenedAt: now, openCount: (s.openCount ?? 0) + 1 });
    return { recorded: true, state: "ok" };
  },
});

// Shared with me (C3): everything an invited client can open, grouped by client and project. Owners get nothing
// here (their side is the whole library).
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireSignedIn(ctx);
    if (me.kind !== "client") return [];
    const invites = (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", me.email)).collect()).filter((i) => !i.revokedAt);
    if (!invites.length) return [];
    const members = await ctx.db.query("shareMembers").withIndex("by_email", (q) => q.eq("email", me.email)).collect();
    const out = [];
    for (const m of members) {
      const s = await ctx.db.get(m.shareId);
      if (!s || shareState(s)) continue;
      if (!invites.some((i) => sameBusiness(s, i))) continue; // step 6: invited by the share's own business
      const l = await labelOf(ctx, s);
      const projects = await coveredProjects(ctx, s);
      const videos = [];
      for (const vid of await coveredVideos(ctx, s)) {
        const ready = (await ctx.db.query("versions").withIndex("by_video", (q) => q.eq("videoId", vid._id)).collect()).filter((x) => x.status === "ready").sort((a, b) => b.number - a.number);
        if (!ready.length) continue;
        const p = projects.find((x) => x._id === vid.projectId);
        // Phase 1: where I am with the latest cut ("Approved" / "Notes sent" / "Not watched").
        const last = ready[0];
        const approved = (await ctx.db.query("clientApprovals").withIndex("by_version_user", (q) => q.eq("versionId", last._id).eq("userId", me.userId)).first()) !== null;
        const noted = !approved && (await ctx.db.query("notes").withIndex("by_version", (q) => q.eq("versionId", last._id)).collect()).some((n) => n.authorId === me.userId);
        const watched = approved || noted || (await ctx.db.query("views").withIndex("by_version", (q) => q.eq("versionId", last._id)).collect()).some((w) => w.whoKey.endsWith(`:u:${me.userId}`) && w.watchedSec >= 1);
        const state = approved ? "approved" : noted ? "notes" : watched ? "watched" : "not_watched";
        videos.push({ _id: vid._id, title: vid.title, number: vid.number ?? null, projectId: vid.projectId, project: p ? projectLabelOf(p) : null, client: p?.client ?? null, updatedAt: vid.updatedAt, latest: last.number, versions: showsAllVersions(s) ? ready.length : 1, thumbUrl: await signedThumbUrl(last), state: state as "approved" | "notes" | "watched" | "not_watched" });
      }
      out.push({ token: s.token, kind: s.kind, label: l.label, sub: l.sub, access: s.access, client: s.kind === "client" ? s.client ?? null : (projects[0]?.client ?? null), createdAt: s.createdAt, videos: videos.sort((a, b) => b.updatedAt - a.updatedAt) });
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  },
});
const projectLabelOf = (p: { name: string; jobNumber?: string }) => (p.jobNumber ? `${p.jobNumber} ${p.name}` : p.name);

// For actions (stills, voice transcription): may this caller comment on this version? Throws if not.
export const assertCanComment = internalMutation({
  args: { versionId: v.id("versions"), share: shareArg, count: v.optional(v.union(v.literal("stills"), v.literal("voice"))) },
  handler: async (ctx, { versionId, share, count }) => {
    const { access } = await accessToVersion(ctx, versionId, share, "comment");
    if (count && access.kind !== "owner") await bump(ctx, count, limitKey(access));
    // Step 6: the version's business, so the calling action acts for it (asBusiness) from here on.
    const biz = (await ctx.db.get(versionId))?.businessId ?? null;
    if (access.kind === "owner") await refuseReadOnly(ctx, biz); // MT5: its own staff, through one of its links (lib/functions.ts lets those by)
    return biz;
  },
});

// ---------- the invite email ----------

export const inviteEmailData = internalQuery({
  args: { shareId: v.id("shares"), email: v.string() },
  handler: async (ctx, { shareId, email }) => {
    const s = await ctx.db.get(shareId);
    if (!s || shareState(s)) return null;
    const member = (await membersOf(ctx, shareId)).find((m) => m.email === email);
    if (!member) return null;
    const invite = (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()).find((i) => !i.revokedAt);
    if (!invite) return null;
    const l = await labelOf(ctx, s);
    const videos = await coveredVideos(ctx, s);
    const user = invite.userId ? await ctx.db.get(invite.userId) : null;
    return { token: s.token, kind: s.kind, label: l.label, sub: l.sub, access: s.access, hasAccount: invite.acceptedAt !== undefined || (await hasLogin(ctx, email)), name: user?.name ?? invite.name ?? null, videoCount: videos.length, memberId: member._id, brand: await mailBrandOf(ctx, s.businessId) };
  },
});

export const markEmailed = internalMutation({
  args: { memberId: v.id("shareMembers") },
  handler: async (ctx, { memberId }) => { if (await ctx.db.get(memberId)) await ctx.db.patch(memberId, { emailedAt: Date.now() }); },
});

/** Email 03 (Phase 1 step 5): the approved share invite. */
export function inviteEmail(d: { token: string; kind: string; label: string; sub: string | null; access: string; hasAccount: boolean; name: string | null; brand: MailBrand }) {
  const link = `${SITE()}/s/${d.token}`;
  return { ...shareInviteMail(d.brand, { ...d, link }), link };
}

export const sendInviteEmail = internalAction({
  args: { shareId: v.id("shares"), email: v.string() },
  handler: async (ctx, { shareId, email }) => {
    const d = await ctx.runQuery(internal.shares.inviteEmailData, { shareId, email });
    if (!d) return { sent: false };
    const m = inviteEmail(d);
    const id = await sendEmail({ from: m.from, to: email, subject: m.subject, text: m.text, html: m.html, replyTo: d.brand.replyTo, tag: "share-invite", business: d.brand.businessId ?? null }, ctx);
    if (didntGo(id)) return { sent: false }; // MT4: the share still says it hasn't been emailed
    await ctx.runMutation(internal.shares.markEmailed, { memberId: d.memberId });
    return { sent: true };
  },
});

// Used by C3/C4: is this viewer allowed to see this video through any share? (Owners see everything.)
export async function sharesCovering(ctx: QueryCtx | MutationCtx, videoId: Id<"videos">): Promise<Share[]> {
  const vid = await ctx.db.get(videoId);
  if (!vid) return [];
  const p = await ctx.db.get(vid.projectId);
  return (await ctx.db.query("shares").collect()).filter((s) => !shareState(s) && shareCovers(s, vid, p));
}
