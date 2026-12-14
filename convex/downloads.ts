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
import { addDownload, DOWNLOAD_DELAY_MS, FINALS_NOTIFY, finalRow } from "./lib/downloadRows";
import { requireFor } from "./lib/access";
import { accessToVideo, authorOf, limitKey, shareArg, versionShown } from "./lib/viewer";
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
    return await addDownload(ctx, {
      what: "cut", videoId: vid._id, versionId: x._id, version: x.number, quality: a.quality ?? "original", name: a.name,
      ...(access.share ? { shareId: access.share._id } : {}), projectId: vid.projectId,
      viewer: access.kind, who: access.kind === "client" ? `${access.name} · ${access.email}` : authorOf(access), whoKey: limitKey(access),
      ...(vid.businessId ? { businessId: vid.businessId } : {}),
    }, access.share ? notifiesDownloads(access.share) : false);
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

/** The owner's view of a video's downloads: how many, by how many people, and each one (newest first). */
export const forVideo = query({
  args: { videoId: v.id("videos") },
  handler: async (ctx, { videoId }) => {
    await requireFor(ctx, "review", videoId);
    const all = await ctx.db.query("downloads").withIndex("by_video", (q) => q.eq("videoId", videoId)).order("desc").take(500);
    const mine = all.filter((r) => r.viewer !== "owner");
    const rows = await rowsOut(ctx, mine);
    return { downloads: rows.length, people: new Set(mine.map((r) => r.whoKey)).size, last: rows[0] ? { who: rows[0].who, at: rows[0].at } : null, rows };
  },
});

/** The owner's view of a project's final-file downloads (newest first). */
export const forProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireFor(ctx, "projects", projectId);
    const all = (await ctx.db.query("downloads").withIndex("by_project", (q) => q.eq("projectId", projectId)).order("desc").take(500)).filter((r) => r.what === "final" && r.viewer !== "owner");
    const rows = await rowsOut(ctx, all);
    return { downloads: rows.length, people: new Set(all.map((r) => r.whoKey)).size, rows };
  },
});

// ---------- telling the owner ----------

const groupArgs = { shareId: v.optional(v.id("shares")), projectId: v.optional(v.id("projects")) };
const pendingOf = async (ctx: QueryCtx | MutationCtx, a: { shareId?: Id<"shares">; projectId?: Id<"projects"> }) => {
  const rows = a.shareId
    ? await ctx.db.query("downloads").withIndex("by_share", (q) => q.eq("shareId", a.shareId)).order("desc").take(300)
    : a.projectId ? (await ctx.db.query("downloads").withIndex("by_project", (q) => q.eq("projectId", a.projectId)).order("desc").take(300)).filter((r) => r.what === "final" && !r.shareId) : [];
  return rows.filter((r) => r.notifiedAt === undefined && r.viewer !== "owner");
};

export const notifyData = internalQuery({
  args: groupArgs,
  handler: async (ctx, a) => {
    const rows = await pendingOf(ctx, a);
    if (!rows.length) return null;
    const share = a.shareId ? await ctx.db.get(a.shareId) : null;
    const project = a.projectId ? await ctx.db.get(a.projectId) : rows[0].projectId ? await ctx.db.get(rows[0].projectId) : null;
    const businessId = rows[0].businessId ?? share?.businessId ?? project?.businessId ?? null;
    // Switched off on the link since: these count as told, so they don't pile up for a later email.
    const off = a.shareId ? !share || !notifiesDownloads(share) : !FINALS_NOTIFY;
    const lines: Array<{ who: string; text: string }> = [];
    for (const r of [...rows].reverse()) {
      const vid = r.videoId ? await ctx.db.get(r.videoId) : null;
      lines.push({ who: r.who, text: r.what === "final" ? r.name : `${vid?.title ?? r.name}${r.version ? ` v${r.version}` : ""} · ${r.quality === "1080p" ? "1080p" : "Original"}` });
    }
    const first = rows[rows.length - 1];
    const firstVideo = rows.find((r) => r.videoId)?.videoId ?? null;
    const oneVideo = rows.every((r) => r.videoId && r.videoId === firstVideo);
    const link = a.shareId
      ? (oneVideo && firstVideo ? `/v/${firstVideo}` : "/settings/shares")
      : `${first.fileKey && ctx.db.normalizeId("deliveryAssets", first.fileKey) ? "/delivery" : "/projects"}/${a.projectId}`;
    return {
      ids: rows.map((r) => r._id), newest: rows[0].at, last: rows[0]._id, off, lines, link, final: !a.shareId,
      where: share ? (await labelOf(ctx, share)).label : projectLabel(project),
      projectId: rows.find((r) => r.projectId)?.projectId ?? null,
      businessId, brand: await mailBrandOf(ctx, businessId ?? undefined), owner: (await businessContact(ctx, businessId)).ownerEmail,
    };
  },
});

export const markNotified = internalMutation({
  args: { ids: v.array(v.id("downloads")) },
  handler: async (ctx, { ids }) => { const now = Date.now(); for (const id of ids) if (await ctx.db.get(id)) await ctx.db.patch(id, { notifiedAt: now }); },
});

/** Runs 10 minutes after each download. If a newer one landed in the meantime, a later run handles the whole sitting.
 *  The bell hears even when the email is switched off (D146), as with every email to the owner. */
export const notify = internalAction({
  args: groupArgs,
  handler: async (ctx, a): Promise<{ sent: number; reason?: string; downloads?: number }> => {
    const d = await ctx.runQuery(internal.downloads.notifyData, a);
    if (!d) return { sent: 0, reason: "nothing new" };
    if (Date.now() - d.newest < DOWNLOAD_DELAY_MS - 5_000) return { sent: 0, reason: "still downloading" };
    if (d.off) { await ctx.runMutation(internal.downloads.markNotified, { ids: d.ids }); return { sent: 0, reason: "switched off on the link", downloads: d.ids.length }; }
    const m = ownerDownloadMail(d.brand, { lines: d.lines, where: d.where, final: d.final, link: `${SITE()}${d.link}` });
    const r = await deliverOnce(ctx, `download:${a.shareId ?? a.projectId}:${d.last}`, "download", d.owner, m, d.brand.replyTo, d.businessId);
    await ctx.runMutation(internal.downloads.markNotified, { ids: d.ids });
    return { sent: r === "sent" || r === "held" ? 1 : 0, ...(r === "off" ? { reason: "switched off" } : {}), downloads: d.ids.length };
  },
});
