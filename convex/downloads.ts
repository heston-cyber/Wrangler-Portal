// Dec 14 (step 9, Heston: "I want to add download tracking to videos"): who downloaded what. A row is written each
// time someone asks for a file to download: a cut through Review (library.downloadLink) or a final file from a
// project's delivery (projects.deliveryLink, delivery.downloaded). The portal hands over a link and can't see whether
// the download finished, so everything here says "started a download".
//   - The owner sees them on the video (the Views panel), in a review link's activity, on the delivery page and as a
//     count in the library.
//   - Heston: "yes download notifications (toggle switch for sharelinks)": the owner is told (the bell, and an email
//     with its own switch in Settings › Notifications), once per sitting, 10 minutes after the last download. Each
//     review link has its own switch (shares.notifyDownloads).
//   - The owner's and the team's own downloads are kept, never counted and never announced.
import { focusBusiness, internalAction, internalMutation, internalQuery, query } from "./lib/functions";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { addDownload, countedOf, DOWNLOAD_DELAY_MS, FINALS_NOTIFY, finalRow, finalsOf, removeShareDownloads } from "./lib/downloadRows";
import { requireFor, viewerOf } from "./lib/access";
import { accessToVideo, authorOf, limitKey, shareArg, versionShown } from "./lib/viewer";
import { defaultBusiness } from "./lib/business";
import { labelOf, notifiesDownloads } from "./lib/shareAccess";
import { businessContact } from "./lib/business";
import { SITE } from "./lib/email";
import { mailBrandOf } from "./lib/mail";
import { ownerDownloadMail } from "./lib/mails";
import { deliverOnce } from "./invoiceReminders";

const qualityArg = v.optional(v.union(v.literal("original"), v.literal("1080p")));
const projectLabel = (p: { name: string; jobNumber?: string } | null) => (p ? (p.jobNumber ? `${p.jobNumber} ${p.name}` : p.name) : "");

/** A cut was asked for (library.downloadLink calls this after it made the link). Who is asking is worked out again
 *  here, by the same check as the download itself: the owner side, or a link that shows this version with downloads on. */
export const record = internalMutation({
  args: { versionId: v.id("versions"), share: shareArg, quality: qualityArg, name: v.string() },
  handler: async (ctx, a) => {
    const x = await ctx.db.get(a.versionId);
    const vid = x ? await ctx.db.get(x.videoId) : null;
    if (!x || !vid) return null;
    const access = await accessToVideo(ctx, vid._id, a.share);
    if (access.kind !== "owner" && (!access.share?.downloads || !(await versionShown(ctx, access.share, x)))) return null;
    const base = { what: "cut" as const, videoId: vid._id, versionId: x._id, version: x.number, quality: a.quality ?? ("original" as const), name: a.name, projectId: vid.projectId, ...(vid.businessId ? { businessId: vid.businessId } : {}) };
    // Review L3: someone on this business's own team who came in through a link (an Editor on another project, say)
    // is the owner side too: kept, never counted, never announced.
    const me = await viewerOf(ctx);
    const staff = me.kind === "owner" || me.kind === "team" ? me : null;
    const bizOf = vid.businessId ?? (await defaultBusiness(ctx))?._id ?? null;
    if (access.kind === "owner" || (staff && staff.businessId === bizOf)) return await addDownload(ctx, { ...base, viewer: "owner", who: access.kind === "owner" ? access.name : staff!.name, whoKey: "owner" }, false);
    return await addDownload(ctx, {
      ...base, shareId: access.share._id, viewer: access.kind,
      who: access.kind === "client" ? `${access.name} · ${access.email}` : authorOf(access),
      // Review L5: an invited client is one person whichever link they came through; a guest is a browser on a link.
      whoKey: access.kind === "client" ? `u:${access.userId}` : limitKey(access),
    }, notifiesDownloads(access.share));
  },
});

/** A final file was asked for. Trusted: only called by server code that has just checked who is asking
 *  (projects.canDownload), with what that check found. */
export const recordFinal = internalMutation({
  args: {
    projectId: v.id("projects"), fileKey: v.string(), name: v.string(), versionId: v.optional(v.id("versions")),
    viewer: v.union(v.literal("owner"), v.literal("client"), v.literal("guest")), who: v.string(), whoKey: v.string(),
  },
  handler: async (ctx, a) => {
    const p = await ctx.db.get(a.projectId);
    if (!p) return null;
    focusBusiness(ctx, p.businessId); // a client of two businesses: this row and its notice are this project's business's
    return await addDownload(ctx, { ...(await finalRow(ctx, p, a)) }, FINALS_NOTIFY);
  },
});

// ---------- what the owner sees ----------

export type DownloadRow = { who: string; kind: "client" | "guest"; what: "cut" | "final"; version: number | null; quality: "original" | "1080p" | null; name: string; via: string | null; at: number };

async function rowsOut(ctx: QueryCtx, rows: Doc<"downloads">[]): Promise<DownloadRow[]> {
  const labels = new Map<string, string | null>();
  const out: DownloadRow[] = [];
  for (const r of rows) {
    if (r.viewer === "owner") continue;
    let via: string | null = null;
    if (r.shareId) {
      if (!labels.has(r.shareId)) { const s = await ctx.db.get(r.shareId); labels.set(r.shareId, s ? (await labelOf(ctx, s)).label : "a deleted link"); }
      via = labels.get(r.shareId) ?? null;
    }
    out.push({ who: r.who, kind: r.viewer, what: r.what, version: r.version ?? null, quality: r.what === "cut" ? r.quality ?? "original" : null, name: r.name, via, at: r.at });
  }
  return out;
}

/** The owner's view of a video's downloads: how many, by how many people, and each one (newest first, the latest 500). */
export const forVideo = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => {
    await requireFor(ctx, "review", videoId);
    const all = await countedOf(ctx.db, videoId).take(500);
    const rows = await rowsOut(ctx, all);
    return { downloads: rows.length, people: new Set(all.map((r) => r.whoKey)).size, last: rows[0] ? { who: rows[0].who, at: rows[0].at } : null, rows };
  },
});

/** The owner's view of a project's final-file downloads (newest first, the latest 500). */
export const forProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireFor(ctx, "projects", projectId);
    const all = await finalsOf(ctx.db, projectId).take(500);
    const rows = await rowsOut(ctx, all);
    return { downloads: rows.length, people: new Set(all.map((r) => r.whoKey)).size, rows };
  },
});

// ---------- telling the owner ----------

const groupArgs = { shareId: v.optional(v.id("shares")), projectId: v.optional(v.id("projects")) };
const pendingOf = async (ctx: QueryCtx | MutationCtx, a: { shareId?: Id<"shares">; projectId?: Id<"projects"> }) => {
  const rows = a.shareId
    ? await ctx.db.query("downloads").withIndex("by_share", (q) => q.eq("shareId", a.shareId)).order("desc").take(300)
    : a.projectId ? await finalsOf(ctx.db, a.projectId).take(300) : [];
  return rows.filter((r) => r.notifiedAt === undefined && r.counts);
};

export const notifyData = internalQuery({
  args: groupArgs,
  handler: async (ctx, a) => {
    const rows = await pendingOf(ctx, a);
    if (!rows.length) return null;
    const share = a.shareId ? await ctx.db.get(a.shareId) : null;
    const project = a.projectId ? await ctx.db.get(a.projectId) : rows[0].projectId ? await ctx.db.get(rows[0].projectId) : null;
    const businessId = rows[0].businessId ?? share?.businessId ?? project?.businessId ?? null;
    // Switched off on the link since (or the link is gone): these count as told, so they don't pile up for later.
    const off = a.shareId ? !share || !notifiesDownloads(share) : !FINALS_NOTIFY;
    const lines: Array<{ who: string; text: string }> = [];
    const titles = new Map<string, string | null>();
    for (const r of [...rows].reverse()) {
      if (r.videoId && !titles.has(r.videoId)) titles.set(r.videoId, (await ctx.db.get(r.videoId))?.title ?? null);
      const title = r.videoId ? titles.get(r.videoId) ?? null : null;
      // A cut whose video has gone since is named by its file (which already says the version and the quality).
      lines.push({ who: r.who, text: r.what === "final" || !title ? r.name : `${title}${r.version ? ` v${r.version}` : ""} · ${r.quality === "1080p" ? "1080p" : "Original"}` });
    }
    const first = rows[rows.length - 1];
    // Where the notice opens: the video when it's all one video (and still there), else the links list; a final
    // file's own page. Worked out here, never read back out of the email's words (review M2).
    const firstVideo = rows.find((r) => r.videoId)?.videoId ?? null;
    const oneVideo = !!firstVideo && rows.every((r) => r.videoId === firstVideo) && !!titles.get(firstVideo);
    const link = a.shareId
      ? (oneVideo ? `/v/${firstVideo}` : "/settings/shares")
      : !project ? "/delivery" : `${first.fileKey && ctx.db.normalizeId("deliveryAssets", first.fileKey) ? "/delivery" : "/projects"}/${a.projectId}`;
    return {
      ids: rows.map((r) => r._id), newest: rows[0].at, oldest: first.at, last: rows[0]._id, off, lines, link, final: !a.shareId,
      where: share ? (await labelOf(ctx, share)).label : project ? projectLabel(project) : "a deleted project",
      projectId: project?._id ?? null,
      businessId, brand: await mailBrandOf(ctx, businessId ?? undefined), owner: (await businessContact(ctx, businessId)).ownerEmail,
    };
  },
});

/** Marks a sitting as told. Second review N1: a download that landed while the notice was being sent saw a job
 *  already booked and booked none of its own, so the check is made again here, in the same step as the marking
 *  (this and addDownload can't both miss each other): anything still waiting gets its own notice. */
export const markNotified = internalMutation({
  args: { ids: v.array(v.id("downloads")), ...groupArgs },
  handler: async (ctx, { ids, ...g }) => {
    const now = Date.now();
    for (const id of ids) if (await ctx.db.get(id)) await ctx.db.patch(id, { notifiedAt: now });
    const left = await pendingOf(ctx, g);
    if (left.length) await ctx.scheduler.runAfter(Math.max(0, left[0].at + DOWNLOAD_DELAY_MS - now), internal.downloads.notify, g);
    return left.length;
  },
});

/** A sitting that never pauses is told after this long anyway. */
const LONGEST_SITTING_MS = 60 * 60_000;

/** Runs 10 minutes after the first download of a sitting. If newer ones have landed since, it books itself again for
 *  10 minutes after the newest (one job per sitting; review M3). The bell hears even when the email is switched off
 *  (D146), as with every email to the owner. If the email can't be sent it tries twice more, then lets the bell stand. */
export const notify = internalAction({
  args: { ...groupArgs, attempt: v.optional(v.number()), since: v.optional(v.number()) },
  handler: async (ctx, { attempt, since, ...a }): Promise<{ sent: number; reason?: string; downloads?: number }> => {
    const d = await ctx.runQuery(internal.downloads.notifyData, a);
    if (!d) return { sent: 0, reason: "nothing new" };
    // When this sitting began: carried from run to run (second review N3), so a sitting that never pauses is still
    // told after an hour however many downloads it holds.
    const began = Math.min(since ?? d.oldest, d.oldest);
    const wait = d.newest + DOWNLOAD_DELAY_MS - Date.now();
    if (wait > 5_000 && Date.now() - began < LONGEST_SITTING_MS) {
      await ctx.scheduler.runAfter(wait, internal.downloads.notify, { ...a, since: began });
      return { sent: 0, reason: "still downloading" };
    }
    if (d.off) { await ctx.runMutation(internal.downloads.markNotified, { ids: d.ids, ...a }); return { sent: 0, reason: "switched off on the link", downloads: d.ids.length }; }
    const m = ownerDownloadMail(d.brand, { lines: d.lines, where: d.where, final: d.final, link: `${SITE()}${d.link}` });
    let r: string;
    try {
      // Final files are Projects' (the bell's "uploads" kind); cuts are Review's ("notes").
      r = await deliverOnce(ctx, `download:${a.shareId ?? a.projectId}:${d.last}`, d.final ? "download_final" : "download", d.owner, m, d.brand.replyTo, d.businessId, { link: d.link, projectId: d.projectId });
    } catch (e) {
      console.error("download notice", String((e as Error).message).slice(0, 120));
      if ((attempt ?? 0) < 2) { await ctx.scheduler.runAfter(DOWNLOAD_DELAY_MS, internal.downloads.notify, { ...a, attempt: (attempt ?? 0) + 1, since: began }); return { sent: 0, reason: "email failed, trying again", downloads: d.ids.length }; }
      await ctx.runMutation(internal.downloads.markNotified, { ids: d.ids, ...a });
      return { sent: 0, reason: "email failed", downloads: d.ids.length };
    }
    await ctx.runMutation(internal.downloads.markNotified, { ids: d.ids, ...a });
    return { sent: r === "sent" || r === "held" ? 1 : 0, ...(r === "off" ? { reason: "switched off" } : {}), downloads: d.ids.length };
  },
});

/** The rest of a deleted link's download records, when there were more than one step could remove (shares.remove
 *  books this). Only ever for a link that is gone. */
export const purgeShare = internalMutation({
  args: { shareId: v.id("shares") },
  handler: async (ctx, { shareId }) => {
    if (await ctx.db.get(shareId)) return null;
    if (await removeShareDownloads(ctx, shareId)) await ctx.scheduler.runAfter(0, internal.downloads.purgeShare, { shareId });
    return null;
  },
});
