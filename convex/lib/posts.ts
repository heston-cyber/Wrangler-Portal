// Marketing › Planner (MK2, Dec 22; plan approved Dec 21): what a post is and the rules it follows. The server and the
// page both use this file, so what the page says can't differ from what the server allows.
//
// A post's status: Idea → Drafting → Ready for review → Approved → Scheduled → Posted. Only the owner approves (unless
// the business turned approval off), and nothing is scheduled before it's approved.
import { TZ, isDay, isTime, local, zonedMs } from "./gcal";
import { whole } from "./noteBody";

export const PLATFORMS = ["instagram", "tiktok", "youtube"] as const;
export type Platform = (typeof PLATFORMS)[number];
export const PLATFORM_NAMES: Record<Platform, string> = { instagram: "Instagram", tiktok: "TikTok", youtube: "YouTube" };

export const FORMATS = {
  instagram: [{ key: "feed", name: "Photo" }, { key: "carousel", name: "Carousel" }, { key: "reel", name: "Reel" }, { key: "story", name: "Story" }],
  tiktok: [{ key: "video", name: "Video" }],
  youtube: [{ key: "video", name: "Video" }, { key: "short", name: "Short" }],
} as const satisfies Record<Platform, readonly { key: string; name: string }[]>;
export type Place = { platform: Platform; format: string };
export const formatName = (p: Place) => (FORMATS[p.platform] as readonly { key: string; name: string }[]).find((f) => f.key === p.format)?.name ?? "";
export const isPlatform = (x: string): x is Platform => (PLATFORMS as readonly string[]).includes(x);
export const isFormat = (p: { platform: string; format: string }): p is Place => isPlatform(p.platform) && FORMATS[p.platform].some((f) => f.key === p.format);

export const STATUSES = ["idea", "drafting", "review", "approved", "scheduled", "posted"] as const;
export type Status = (typeof STATUSES)[number];
export const STATUS_NAMES: Record<Status, string> = { idea: "Idea", drafting: "Drafting", review: "Ready for review", approved: "Approved", scheduled: "Scheduled", posted: "Posted" };

export const MAX_TITLE = 120, MAX_MEDIA = 10, MAX_NOTES = 5_000, MAX_LOG = 100;
/** What may be typed (and kept) in a caption: past every platform's limit, so a long one is saved and said, not cut. */
export const MAX_CAPTION = 10_000;
export const MAX_PHOTO_BYTES = 30 * 1024 * 1024, MAX_VIDEO_BYTES = 200 * 1024 * 1024, MAX_COVER_BYTES = 4 * 1024 * 1024;
export const CAPTION_LIMIT: Record<Platform, number> = { instagram: 2_200, tiktok: 4_000, youtube: 5_000 };
export const YT_TITLE_LIMIT = 100;
export const HASHTAG_LIMIT = 30; // Instagram's

const PHOTO = /\.(jpe?g|png|webp)$/i, VIDEO = /\.(mp4|mov|m4v)$/i;
/** A file a post can hold, by its name. */
export const kindOf = (name: string): "photo" | "video" | null => (PHOTO.test(name) ? "photo" : VIDEO.test(name) ? "video" : null);

export type Visibility = "public" | "unlisted" | "private";
export type YouTube = { title?: string; visibility?: Visibility; playlist?: string; kids?: boolean };
export type Words = { caption: string; split?: boolean; captions?: Partial<Record<Platform, string>>; notes?: string; youtube?: YouTube };
type Media = { id: string; kind: "photo" | "video" };
export type PostShape = { media: readonly Media[]; places: readonly { platform: string; format: string }[]; cover?: unknown };

/** The words that go to one platform: its own when "Edit per platform" is on and it has some, else the shared caption. */
export const captionFor = (w: Words, p: Platform) => (w.split ? w.captions?.[p] ?? w.caption : w.caption);
/** How long a platform counts it. YouTube counts bytes in a description (its API's own limit), the others characters. */
export const captionLength = (text: string, p: Platform) => (p === "youtube" ? new TextEncoder().encode(text).length : [...text].length);
/** YouTube's title: the one written, else the caption's first line. */
export const youtubeTitle = (w: Words) => (w.youtube?.title?.trim() || captionFor(w, "youtube").trim().split("\n")[0]!.trim());
const hashtags = (t: string) => (t.match(/(^|[^\p{L}\p{N}_&/])#[\p{L}\p{N}_]+/gu) ?? []).length;
const num = (n: number) => n.toLocaleString("en-US");
const over = (n: number) => `${num(n)} character${n === 1 ? "" : "s"} too long`;

export type Problem = { key: "media" | "places" | "format" | "caption" | "title" | "kids"; platform?: Platform; text: string; detail?: string };

/** What stops a post from going for review, being approved or being scheduled. Empty when it's good to go. */
export function problemsOf(post: PostShape, w: Words): Problem[] {
  const out: Problem[] = [];
  const places = post.places.filter(isFormat);
  const videos = post.media.filter((m) => m.kind === "video").length, n = post.media.length;
  if (!n) out.push({ key: "media", text: "Add a video or a photo." });
  if (!places.length) out.push({ key: "places", text: "Pick where it goes." });
  for (const p of places) {
    const name = PLATFORM_NAMES[p.platform];
    if (n) {
      const one = n === 1;
      const bad = p.platform === "instagram"
        ? p.format === "reel" ? (one && videos === 1 ? null : "An Instagram Reel is one video.")
          : p.format === "feed" ? (one && !videos ? null : videos && one ? "Instagram posts a single video as a Reel." : "An Instagram photo post is one photo. Use a carousel for more.")
          : p.format === "carousel" ? (n >= 2 && n <= MAX_MEDIA ? null : "An Instagram carousel is 2 to 10 photos or videos.")
          : one ? null : "An Instagram Story is one photo or video."
        : one && videos === 1 ? null : `${name} takes one video.`;
      if (bad) out.push({ key: "format", platform: p.platform, text: bad });
    }
    if (p.platform === "instagram" && p.format === "story") continue; // a Story has no caption
    const text = captionFor(w, p.platform), len = captionLength(text, p.platform), max = CAPTION_LIMIT[p.platform];
    if (len > max) out.push({ key: "caption", platform: p.platform, text: `${name} caption is ${over(len - max)}`, detail: `${num(len)} of ${num(max)}.` });
    if (p.platform === "instagram" && hashtags(text) > HASHTAG_LIMIT) out.push({ key: "caption", platform: p.platform, text: `Instagram allows ${HASHTAG_LIMIT} hashtags`, detail: `This caption has ${hashtags(text)}.` });
    if (p.platform !== "youtube") continue;
    const title = youtubeTitle(w), tl = [...title].length;
    if (!title) out.push({ key: "title", platform: "youtube", text: "YouTube needs a title." });
    else if (tl > YT_TITLE_LIMIT) out.push({ key: "title", platform: "youtube", text: `YouTube title is ${over(tl - YT_TITLE_LIMIT)}`, detail: `${tl} of ${YT_TITLE_LIMIT}.` });
    if (/[<>]/.test(title + text)) out.push({ key: "caption", platform: "youtube", text: "YouTube doesn't allow < or > in a title or description." });
    if (w.youtube?.kids === undefined) out.push({ key: "kids", platform: "youtube", text: "Say whether the YouTube video is made for kids." });
  }
  return out;
}

export type Check = { key: "media" | "caption" | "cover" | "audience" | "approved"; name: string; done: boolean };
/** The card's own checklist: it ticks itself. A cover is only asked of a video, and never stops a post. */
export function checklistOf(post: PostShape & { status: Status; approvedAt?: number }, w: Words, approvalOff = false): Check[] {
  const problems = problemsOf(post, w);
  const has = (...k: Problem["key"][]) => problems.some((p) => k.includes(p.key));
  const captioned = post.places.some((p) => !(p.platform === "instagram" && p.format === "story"));
  const words = !captioned || post.places.filter(isFormat).every((p) => captionFor(w, p.platform).trim());
  return [
    { key: "media", name: "Media added", done: post.media.length > 0 && !has("format") },
    { key: "caption", name: "Caption fits every platform", done: post.places.length > 0 && words && !has("caption", "title") },
    ...(post.media.some((m) => m.kind === "video") ? [{ key: "cover" as const, name: "Cover picked", done: !!post.cover }] : []),
    ...(post.places.some((p) => p.platform === "youtube") ? [{ key: "audience" as const, name: "YouTube audience answered", done: !has("kids") }] : []),
    ...(approvalOff ? [] : [{ key: "approved" as const, name: "Approved", done: !!post.approvedAt }]),
  ];
}

/** The format to start with, from what's in the post. */
export function suggestFormat(platform: Platform, media: readonly Media[]): string {
  if (platform === "tiktok") return "video";
  if (platform === "youtube") return "video";
  return media.length > 1 ? "carousel" : media[0]?.kind === "photo" ? "feed" : "reel";
}

/** The moment it's set for, from its day and time (the portal's wall clock, Central). Null without both. */
export function momentFor(day?: string | null, time?: string | null): number | null {
  if (!day || !time || !isDay(day) || !isTime(time)) return null;
  const ms = zonedMs(`${day}T${time}:00`, TZ);
  return Number.isFinite(ms) ? ms : null;
}
export const centralNow = (now = Date.now()) => local(now);

export type MoveBy = { owner: boolean; approvalOff: boolean; now: number };
/**
 * Why a post can't go to a status, or null when it can. The server asks this on every move, and the page uses it to say
 * so before asking. "Posted" isn't here: it's reached by saying where it was posted (posts.markPosted).
 */
export function whyNot(post: { status: Status; at?: number | null }, to: Status, problems: readonly Problem[], by: MoveBy): string | null {
  if (post.status === to) return null;
  if (post.status === "posted") return "It's posted, so it's locked. Duplicate it to post it again.";
  if (to === "posted") return "Say where it was posted first.";
  if (to === "idea" || to === "drafting") return null;
  if (post.status === "scheduled" && to === "approved") return null; // taken off the schedule: it was approved already
  const first = problems[0];
  if (first) return [first.text.replace(/\.$/, ""), first.detail?.replace(/\.$/, "")].filter(Boolean).join(": ") + ".";
  if (to === "review") return null;
  if (to === "approved") return by.owner || by.approvalOff ? null : "Only the owner can approve a post.";
  if (post.status !== "approved" && !by.approvalOff) return "Approve it first, then schedule it.";
  if (!post.at) return "Pick a day and a time first.";
  return post.at > by.now ? null : "That time has passed. Pick a later one.";
}

/** A link to a finished post, on that platform's own site. Null for anything else. */
export function postLink(platform: Platform, url: string): string | null {
  let u: URL;
  try { u = new URL(url.trim()); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^(www|m|vm|vt)\./, "");
  const ok = platform === "instagram" ? host === "instagram.com" : platform === "tiktok" ? host === "tiktok.com" : host === "youtube.com" || host === "youtu.be" || host === "studio.youtube.com";
  return ok && u.protocol === "https:" && !u.username && !u.port && u.href.length <= 500 ? u.href : null;
}

/** Words as they're kept: whole characters, at most what a field holds. */
export function cleanWords(w: Words): Words {
  const text = (s: string | undefined, max: number) => (s === undefined ? undefined : whole(s.replace(/\r\n?/g, "\n"), max));
  const captions: Partial<Record<Platform, string>> = {};
  for (const p of PLATFORMS) if (w.captions?.[p] !== undefined) captions[p] = text(w.captions[p], MAX_CAPTION);
  const y = w.youtube;
  const youtube: YouTube = { ...(y?.title?.trim() ? { title: text(y.title.replace(/\s+/g, " "), 300) } : {}), ...(y?.visibility ? { visibility: y.visibility } : {}), ...(y?.playlist?.trim() ? { playlist: text(y.playlist.trim(), 150) } : {}), ...(y?.kids !== undefined ? { kids: y.kids } : {}) };
  return { caption: text(w.caption, MAX_CAPTION)!, ...(w.split ? { split: true } : {}), ...(Object.keys(captions).length ? { captions } : {}), ...(w.notes?.trim() ? { notes: text(w.notes, MAX_NOTES) } : {}), ...(Object.keys(youtube).length ? { youtube } : {}) };
}

/** Where a scheduled post stands (MK4). failed: a platform didn't take it. due: a person has to post it. sending: its time
 *  has come and WP is on it. Null: nothing's happening yet, or it's done. */
export type Now = "failed" | "due" | "sending" | null;
export function nowOf(p: { status: Status; at?: number | null; sends?: readonly { state: "sending" | "failed" | "reminder" }[] }, now = Date.now()): Now {
  if (p.status !== "scheduled") return null;
  const has = (s: "failed" | "reminder" | "sending") => !!p.sends?.some((x) => x.state === s);
  if (has("failed")) return "failed";
  if (has("reminder")) return "due";
  if (has("sending")) return "sending";
  return !p.at || p.at > now ? null : now - p.at < 5 * 60_000 ? "sending" : "due"; // WP looks every minute
}
