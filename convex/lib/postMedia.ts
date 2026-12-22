// Marketing: which copy of a file goes to which platform (MK4).
import type { Doc } from "../_generated/dataModel";
import { downloadFileUrl, downloadInfo, isFile, scrubCdn, signUrl, streamCdn } from "./media";
import { copySize } from "./quality";

const soon = () => Math.floor(Date.now() / 1000) + 6 * 3600;

/** A Review cut's copies that Instagram can take (at most 1920 pixels across), the best first. An upright video's
 *  "1080p" copy is only 608 across, so its render, or a taller copy, comes before it. */
export async function reviewForInstagram(x: Doc<"versions">, attach = false): Promise<string[]> {
  if (x.status !== "ready") return [];
  const o = { expiresAt: soon() }, mark = attach ? "?download=1" : "", // the mark makes Bunny answer with a download (lib/media.ts)
    fits = (h: number) => { const s = copySize(h, x); return !s || s.width <= 1920; };
  const from = (cdn: string, guid: string, heights: readonly number[]) => [...heights].filter(fits).sort((a, b) => b - a).map((h) => signUrl(`https://${cdn}/${guid}/play_${h}p.mp4${mark}`, o));
  if (!isFile(x)) return x.bunnyGuid ? await Promise.all(from(streamCdn(), x.bunnyGuid, x.mp4Heights ?? [])) : [];
  return await Promise.all([
    ...(x.fileUrl && (x.width ?? 1920) <= 1920 ? [signUrl(`${x.fileUrl}${mark}`, o)] : []),
    ...(x.scrubGuid && scrubCdn() ? from(scrubCdn(), x.scrubGuid, (x.scrubHeights ?? []).filter((h) => h >= 720)) : []),
  ]);
}
/** A Review cut for YouTube: the best there is. A link, or where it is in Dropbox. */
export async function reviewForYouTube(x: Doc<"versions">): Promise<{ url: string } | { dropbox: string } | null> {
  const d = downloadInfo(x);
  if (!d) return null;
  if (d.from === "dropbox") return { dropbox: x.dropboxPath! };
  const url = await downloadFileUrl(x, d.from, soon());
  return url ? { url } : null;
}
