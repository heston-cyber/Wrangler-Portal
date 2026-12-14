// Dec 14 (step 9): download tracking's shared pieces (see convex/downloads.ts): writing a row, and the small reads
// other files need (a review link's activity, the library's count). Kept apart from the functions so library.ts,
// shares.ts and delivery.ts can use them without pulling in the email code.
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { bump } from "./rate";

/** The owner hears once per sitting: this long after the last download (the same wait as notes and uploads). */
export const DOWNLOAD_DELAY_MS = 10 * 60_000;
/** The same person asking for the same file again inside this is one download (a retry, a second tap, a resumed one). */
export const REPEAT_MS = 5 * 60_000;
/** Final files have no per-link switch: their downloads are announced whenever the Settings switch is on. */
export const FINALS_NOTIFY = true;

/** With pending downloads this old and still no notice, the job that should have sent it is taken as lost. */
const STALE_MS = 3 * DOWNLOAD_DELAY_MS;

export type NewRow = Omit<Doc<"downloads">, "_id" | "_creationTime" | "at" | "notifiedAt" | "counts">;
type Db = (QueryCtx | MutationCtx)["db"];
/** The counted final-file downloads of a project (never the owner side's own), newest first. */
export const finalsOf = (db: Db, projectId: Id<"projects">) =>
  db.query("downloads").withIndex("by_project", (q) => q.eq("projectId", projectId).eq("what", "final").eq("counts", true)).order("desc");
/** The counted downloads of a video's files (its cuts, and final files that are one of its cuts), newest first. */
export const countedOf = (db: Db, videoId: Id<"videos">) =>
  db.query("downloads").withIndex("by_video", (q) => q.eq("videoId", videoId).eq("counts", true)).order("desc");

/** Writes one download and, when the owner should hear, books the notice for the end of the sitting. Returns the
 *  row's id, or null when it's a repeat or far too many. Never throws for those: a download is never held up by this. */
export async function addDownload(ctx: MutationCtx, row: NewRow, tell: boolean): Promise<Id<"downloads"> | null> {
  const now = Date.now();
  const counts = row.viewer !== "owner";
  const recent = row.what === "cut" && row.videoId
    ? await ctx.db.query("downloads").withIndex("by_video", (q) => q.eq("videoId", row.videoId).eq("counts", counts).gt("at", now - REPEAT_MS)).take(300)
    : await ctx.db.query("downloads").withIndex("by_project", (q) => q.eq("projectId", row.projectId).eq("what", row.what).eq("counts", counts).gt("at", now - REPEAT_MS)).take(300);
  if (recent.length >= 300) return null; // a runaway page can't fill the table
  const same = (r: Doc<"downloads">) => r.whoKey === row.whoKey && r.what === row.what && (r.versionId ?? null) === (row.versionId ?? null)
    && (r.quality ?? "original") === (row.quality ?? "original") && (r.fileKey ?? null) === (row.fileKey ?? null);
  if (recent.some(same)) return null;
  const group = row.shareId ? { shareId: row.shareId } : row.projectId ? { projectId: row.projectId } : null;
  if (counts) {
    // At most 120 an hour per person, and (review M3: a guest picks their own browser key, so "per person" alone
    // can be walked around) 600 an hour through one link or for one project's final files. Quietly dropped past
    // that; the owner side's own aren't limited.
    // The link's count first (second review N4): past it, a made-up browser key doesn't even leave a counter behind.
    try {
      await bump(ctx, "downloadsGroup", row.shareId ? `s:${row.shareId}` : `p:${row.projectId}`);
      await bump(ctx, "downloads", row.whoKey);
    } catch { return null; }
  }
  const announce = counts && tell && !!group;
  // Review M3: one notice job per sitting, not one per download. A job is already booked when the link (or the
  // project's final files) has a download still waiting to be told; it books itself again if more keep coming.
  let booked = false;
  if (announce) {
    const last = row.shareId
      ? await ctx.db.query("downloads").withIndex("by_share", (q) => q.eq("shareId", row.shareId)).order("desc").take(40)
      : await finalsOf(ctx.db, row.projectId!).take(40);
    booked = last.some((r) => r.notifiedAt === undefined && now - r.at < STALE_MS);
  }
  const id = await ctx.db.insert("downloads", { ...row, counts, name: row.name.slice(0, 240), who: row.who.slice(0, 200), at: now, ...(announce ? {} : { notifiedAt: now }) });
  // The business is named outright: a guest's call carries no sign-in, so nothing else would say whose job this is.
  if (announce && !booked) await ctx.scheduler.runAfter(DOWNLOAD_DELAY_MS, internal.downloads.notify, { ...group!, ...(row.businessId ? { asBusiness: row.businessId } : {}) });
  return id;
}

/** The row for a final file: tied to its cut too when the file is one of the project's versions. */
export async function finalRow(ctx: QueryCtx | MutationCtx, p: Doc<"projects">, a: { fileKey: string; name: string; versionId?: Id<"versions">; viewer: "owner" | "client" | "guest"; who: string; whoKey: string }): Promise<NewRow> {
  const ver = a.versionId ? await ctx.db.get(a.versionId) : null;
  const vid = ver ? await ctx.db.get(ver.videoId) : null;
  return {
    what: "final", projectId: p._id, fileKey: a.fileKey, name: a.name, viewer: a.viewer, who: a.who, whoKey: a.whoKey,
    ...(ver && vid && vid.projectId === p._id ? { videoId: vid._id, versionId: ver._id, version: ver.number } : {}),
    ...(p.businessId ? { businessId: p.businessId } : {}),
  };
}

/** Downloads through one review link (for its activity list), newest first. Every row on a link is a counted one. */
export async function downloadsForShare(ctx: QueryCtx, shareId: Id<"shares">, limit = 100) {
  const rows = (await ctx.db.query("downloads").withIndex("by_share", (q) => q.eq("shareId", shareId)).order("desc").take(limit)).filter((r) => r.counts);
  const out = [];
  for (const r of rows) {
    const vid = r.videoId ? await ctx.db.get(r.videoId) : null;
    out.push({ _id: r._id, who: r.who, at: r.at, videoId: r.videoId ?? null, videoTitle: vid?.title ?? null, version: r.version ?? null, quality: r.quality ?? "original", name: r.name });
  }
  return out;
}

/** How many times a video's files were downloaded by someone else, for the library row. Counts to 100 ("99+"):
 *  the library reads this for every video, so it stays small (review L2). */
export const COUNT_CAP = 100;
export async function downloadCount(ctx: QueryCtx, videoId: Id<"videos">): Promise<number> {
  return (await countedOf(ctx.db, videoId).take(COUNT_CAP)).length;
}

/** Heston, Dec 14: a link's download records are "deleted along with a deleted link". Removes up to `batch` of them
 *  and says whether more are left (a busy link can hold more than one step may delete). */
export async function removeShareDownloads(ctx: MutationCtx, shareId: Id<"shares">, batch = 1000): Promise<boolean> {
  const rows = await ctx.db.query("downloads").withIndex("by_share", (q) => q.eq("shareId", shareId)).take(batch);
  for (const r of rows) await ctx.db.delete(r._id);
  return rows.length === batch;
}
