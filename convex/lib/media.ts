// Where a version's picture lives (R3, Oct 22) and, since C3 (Oct 23), signed links to it. "stream" versions are
// Bunny Stream videos (bunnyGuid); "file" versions are the render itself in Bunny Storage, plus an optional 360p
// scrub copy in the scrub library.
//
// Signing: each pull zone has a token key in the Convex dashboard (BUNNY_STILLS_TOKEN_KEY, BUNNY_STREAM_TOKEN_KEY,
// BUNNY_SCRUB_TOKEN_KEY, optional BUNNY_REVIEW_TOKEN_KEY). While a key is missing, that zone's links go out unsigned,
// so Heston can turn token authentication on zone by zone. Expiry is rounded to a 12-hour step (valid 12–24 h), so a
// query that re-runs mid-review hands the page the same URL and the player doesn't reload.
import type { Doc } from "../_generated/dataModel";
import { renderFolder, signBunnyUrl, streamFolder } from "./bunnySign";
import { copySize, isBig, type Size } from "./quality";

export const streamCdn = () => process.env.BUNNY_STREAM_CDN || "vz-3ba0610b-f90.b-cdn.net";
export const scrubCdn = () => process.env.BUNNY_SCRUB_CDN || "";
export const stillsCdn = () => process.env.BUNNY_STILLS_CDN || "";
export const reviewCdn = () => process.env.BUNNY_REVIEW_CDN || stillsCdn();
export const isFile = (v: Pick<Doc<"versions">, "source">) => v.source === "file";

const STEP = 12 * 3600;
/** Unix seconds: the next 12-hour boundary plus 12 hours. Stable for up to 12 hours, valid for at least 12. */
export const stepExpiry = (now = Date.now()) => (Math.floor(now / 1000 / STEP) + 2) * STEP;

function keyFor(host: string): string | null {
  const e = process.env;
  if (host === streamCdn()) return e.BUNNY_STREAM_TOKEN_KEY || null;
  if (scrubCdn() && host === scrubCdn()) return e.BUNNY_SCRUB_TOKEN_KEY || null;
  if (reviewCdn() && host === reviewCdn() && reviewCdn() !== stillsCdn()) return e.BUNNY_REVIEW_TOKEN_KEY || null;
  if (stillsCdn() && host === stillsCdn()) return e.BUNNY_STILLS_TOKEN_KEY || null;
  if (host.endsWith(".b-cdn.net") && e.BUNNY_SIGN_TEST_CDN && host === e.BUNNY_SIGN_TEST_CDN) return e.BUNNY_SIGN_TEST_KEY || null;
  return null;
}

/** Signs a Bunny URL when its zone has a key; otherwise returns it as it is. */
export async function signUrl(url: string, opts: { folder?: string; directory?: boolean; expiresAt?: number } = {}): Promise<string> {
  let host: string;
  try { host = new URL(url).host; } catch { return url; }
  const key = keyFor(host);
  if (!key) return url;
  return await signBunnyUrl(url, key, { ttlSeconds: 0, expiresAt: opts.expiresAt ?? stepExpiry(), folder: opts.folder, directory: opts.directory });
}

/** A note still (or nothing). */
export async function signStillUrl(u: string | undefined | null): Promise<string | undefined> {
  if (!u) return undefined;
  return await signUrl(u);
}

export function thumbUrl(v: Doc<"versions">): string | null {
  if (isFile(v)) return v.scrubStatus === "ready" && v.scrubGuid && scrubCdn() ? `https://${scrubCdn()}/${v.scrubGuid}/thumbnail.jpg` : null;
  return v.bunnyGuid ? `https://${streamCdn()}/${v.bunnyGuid}/thumbnail.jpg` : null;
}
export async function signedThumbUrl(v: Doc<"versions">): Promise<string | null> {
  const u = thumbUrl(v);
  if (!u) return null;
  return await signUrl(u); // review fix H1: this one file, never its folder
}

// The small copy for dragging and its stream (file versions only, once the scrub library has made it).
export function scrubUrls(v: Doc<"versions">): { mp4: string; hls: string } | null {
  if (!isFile(v) || v.scrubStatus !== "ready" || !v.scrubGuid || !scrubCdn()) return null;
  return { mp4: `https://${scrubCdn()}/${v.scrubGuid}/play_360p.mp4`, hls: `https://${scrubCdn()}/${v.scrubGuid}/playlist.m3u8` };
}

export type VersionMedia = {
  /** The stream playlist (Bunny Stream versions) — HLS, token in the path so segments inherit it. */
  hls: string | null;
  /** MP4 copies by height (Bunny Stream versions). */
  mp4: Record<number, string>;
  /** The render itself (file versions). */
  file: string | null;
  /** The 360p scrub copy (file versions, when made). */
  scrub: { mp4: string; hls: string } | null;
  thumb: string | null;
  /** Nov 4 (Heston): the 1080p / 4K choice. Null for versions made before it (they play exactly as before). */
  quality: Quality | null;
};

/** What the player may offer. Every link is signed for its one file (review fix H1), never a folder. */
export type Quality = {
  /** The 1080p picture: the render itself when it's 1080p or smaller; otherwise the 1080p copy (the scrub library's for
   *  a render, Bunny Stream's for a converted file). Null until that copy is ready. */
  q1080: string | null;
  /** The high-resolution picture: the render itself when it's bigger than 1080p, or Bunny Stream's copy taller than
   *  1080p. Null when there isn't one (yet). */
  q4k: string | null;
  /** The high-resolution picture's real size (for its label), when q4k is set. */
  hi: Size | null;
  /** The source is bigger than 1080p: a high-resolution choice exists or is on its way. */
  big: boolean;
};

/** The 1080p and 4K links for a version made since Nov 4 (null for older ones). */
export async function qualityOf(v: Doc<"versions">, expiresAt = stepExpiry()): Promise<Quality | null> {
  if (!v.qualityMenu) return null;
  if (isFile(v)) {
    const big = isBig(v.width, v.height);
    const render = v.fileUrl ? await signUrl(v.fileUrl, { expiresAt }) : null;
    if (!big) return { q1080: render, q4k: null, hi: null, big };
    const copy = (v.scrubHeights ?? []).includes(1080) && v.scrubGuid && scrubCdn() ? await signUrl(`https://${scrubCdn()}/${v.scrubGuid}/play_1080p.mp4`, { expiresAt }) : null;
    return { q1080: copy, q4k: render, hi: render ? { width: v.width!, height: v.height! } : null, big };
  }
  if (!v.bunnyGuid) return { q1080: null, q4k: null, hi: null, big: isBig(v.width, v.height) };
  const base = `https://${streamCdn()}/${v.bunnyGuid}`;
  const hs = v.mp4Heights ?? [];
  const top = Math.max(0, ...hs.filter((h) => h > 1080));
  return {
    q1080: hs.includes(1080) ? await signUrl(`${base}/play_1080p.mp4`, { expiresAt }) : null,
    q4k: top ? await signUrl(`${base}/play_${top}p.mp4`, { expiresAt }) : null,
    hi: top ? copySize(top, v) : null,
    big: isBig(v.width, v.height) || top > 0,
  };
}

/** Every link the player may need for a version, signed where the zone has a key. */
export async function versionMedia(v: Doc<"versions">): Promise<VersionMedia> {
  const expiresAt = stepExpiry();
  const out: VersionMedia = { hls: null, mp4: {}, file: null, scrub: null, thumb: null, quality: await qualityOf(v, expiresAt) };
  if (isFile(v)) {
    if (v.fileUrl && v.storagePath) out.file = await signUrl(v.fileUrl, { folder: renderFolder(v.storagePath), expiresAt });
    else if (v.fileUrl) out.file = await signUrl(v.fileUrl, { expiresAt });
    const s = scrubUrls(v);
    if (s && v.scrubGuid) {
      const folder = streamFolder(v.scrubGuid);
      out.scrub = { mp4: await signUrl(s.mp4, { folder, expiresAt }), hls: await signUrl(s.hls, { folder, directory: true, expiresAt }) };
      out.thumb = await signUrl(`https://${scrubCdn()}/${v.scrubGuid}/thumbnail.jpg`, { folder, expiresAt });
    }
    return out;
  }
  if (!v.bunnyGuid) return out;
  const folder = streamFolder(v.bunnyGuid);
  const base = `https://${streamCdn()}/${v.bunnyGuid}`;
  out.hls = await signUrl(`${base}/playlist.m3u8`, { folder, directory: true, expiresAt });
  // Review fix H1: each copy and the picture are signed alone; only the stream playlist needs the folder token.
  for (const h of v.mp4Heights ?? []) out.mp4[h] = await signUrl(`${base}/play_${h}p.mp4`, { expiresAt });
  out.thumb = await signUrl(`${base}/thumbnail.jpg`, { expiresAt });
  return out;
}

// ---------- downloads (D152, Heston Nov 4: "clients should be able to download the full res") ----------
// Review fix H1 (Nov 4): never through a link a viewer already holds. A Stream video's player token covers its whole
// folder, so the full-resolution file never comes from there: a converted version's master comes from Dropbox (where
// the drop folder found it), fetched with a 4-hour link made per click after the caller's right to download is checked
// (library.downloadLink). Preset renders are the render itself (their own folder). Videos with no Dropbox master
// (uploaded in the browser) download the largest MP4 copy.

export type DownloadFrom = "file" | "dropbox" | "copy";
const extOf = (s: string | null | undefined) => /\.([A-Za-z0-9]{2,5})$/.exec(s ?? "")?.[1]?.toLowerCase() ?? null;
export const bestCopy = (x: Pick<Doc<"versions">, "mp4Heights">) => Math.max(0, ...(x.mp4Heights ?? []).filter((n) => n <= 2160));

/** What Download gives for a version (no link: links are made per click). Null when nothing can be downloaded yet. */
export function downloadInfo(x: Doc<"versions">): { from: DownloadFrom; ext: string; bytes: number | null } | null {
  if (x.status !== "ready") return null;
  if (isFile(x) && x.fileUrl) return { from: "file", ext: extOf(x.fileName) ?? extOf(x.storagePath) ?? "mp4", bytes: x.fileSize ?? null };
  if (x.dropboxPath) return { from: "dropbox", ext: extOf(x.dropboxPath) ?? extOf(x.fileName) ?? "mov", bytes: x.fileSize ?? null };
  if (x.bunnyGuid && bestCopy(x)) return { from: "copy", ext: "mp4", bytes: null };
  return null;
}

// Dec 9 (Heston): when downloads are on, a 1080p copy can be picked instead of the original ("Original (4K) and
// 1080p. That's it."). It's offered only when the portal holds a 1080p copy that isn't the original itself: the copy
// made for playback of a render bigger than 1080p, or the 1080p MP4 of a master that lives in Dropbox.
export function has1080Copy(x: Doc<"versions">): boolean {
  if (x.status !== "ready") return false;
  if (isFile(x)) return isBig(x.width, x.height) && (x.scrubHeights ?? []).includes(1080) && !!x.scrubGuid && !!scrubCdn();
  if (!x.bunnyGuid || !(x.mp4Heights ?? []).includes(1080)) return false;
  return !!x.dropboxPath || bestCopy(x) > 1080;
}
/** A Bunny link to a version's 1080p copy only (never a folder). `expiresAt` in unix seconds. */
export async function hd1080Url(x: Doc<"versions">, expiresAt = stepExpiry(), attach = false): Promise<string | null> {
  if (!has1080Copy(x)) return null;
  const mark = attach ? "?download=1" : ""; // for a browser with no save box (see downloadFileUrl)
  return isFile(x) ? await signUrl(`https://${scrubCdn()}/${x.scrubGuid}/play_1080p.mp4${mark}`, { expiresAt }) : await signUrl(`https://${streamCdn()}/${x.bunnyGuid}/play_1080p.mp4${mark}`, { expiresAt });
}

/** The saved file's name: the owner gets the name as uploaded; anyone else the video's title (Oct 23 review: clients
 *  never see upload names; review fix L2). */
export function downloadName(x: Pick<Doc<"versions">, "fileName" | "number">, ext: string, opts: { owner: boolean; title: string }) {
  const base = opts.owner && x.fileName ? x.fileName.replace(/\.[A-Za-z0-9]{2,5}$/, "") : `${(opts.title || "video").replace(/[^\w\- ]+/g, "").trim() || "video"}_v${x.number}`;
  return `${base}.${ext}`;
}

/** A Bunny link to one file only (never a folder), for a "file" or "copy" download. `expiresAt` in unix seconds. */
export async function downloadFileUrl(x: Doc<"versions">, from: "file" | "copy", expiresAt = stepExpiry(), attach = false): Promise<string | null> {
  // Dec 9 (phones): `attach` marks the link "download=1" (inside what's signed). A Bunny edge rule on that mark makes
  // the CDN send the file as a download, so a phone's own download manager can take it instead of the page.
  const mark = (u: string) => (attach ? `${u}${u.includes("?") ? "&" : "?"}download=1` : u);
  if (from === "file") return x.fileUrl ? await signUrl(mark(x.fileUrl), { expiresAt }) : null;
  const h = bestCopy(x);
  return h && x.bunnyGuid ? await signUrl(mark(`https://${streamCdn()}/${x.bunnyGuid}/play_${h}p.mp4`), { expiresAt }) : null;
}

/** A version's picture for an email: signed for 60 days, since an email is opened long after it's sent. */
export async function emailThumbUrl(v: Doc<"versions">): Promise<string | null> {
  const expiresAt = Math.floor(Date.now() / 1000) + 60 * 86400;
  if (v.posterUrl) return await signUrl(v.posterUrl, { expiresAt });
  const u = thumbUrl(v);
  if (!u) return null;
  return await signUrl(u, { expiresAt }); // review fix H1: this one file, never its folder
}
