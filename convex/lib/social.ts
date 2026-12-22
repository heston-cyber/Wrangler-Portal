// Marketing › posting (MK4, Dec 22): what Instagram and YouTube take from an app, and what their refusals mean in plain
// words. Checked against both companies' developer pages on Dec 22, 2026. Used by the server and the pages; no secrets.
import { PLATFORM_NAMES, type Place, type Platform } from "./posts";

/** The platforms WP posts to itself. TikTok doesn't let an app like this one post, so its posts are always reminders. */
export const CONNECTS = ["instagram", "youtube"] as const;
export type Connects = (typeof CONNECTS)[number];
export const connects = (p: string): p is Connects => (CONNECTS as readonly string[]).includes(p);

export const IG_SCOPES = "instagram_business_basic,instagram_business_content_publish";
/** Upload, the cover, a playlist by its name, and the channel's own name. youtube.upload alone can't do the last three. */
export const YT_SCOPES = "https://www.googleapis.com/auth/youtube";

/** A post picked up later than this isn't posted by WP: a person decides. */
export const LATE_MS = 60 * 60_000;
/** After a failure that may pass: how long until each next try. After the last one, it's Failed. */
export const RETRY_MS = [1, 5, 15, 30].map((m) => m * 60_000);

/** What's wrong with an app's keys as typed, before anyone is asked about them. */
export function keysProblem(platform: Connects, appId: string, secret: string | null): { field: "appId" | "secret"; text: string } | null {
  if (platform === "instagram") {
    if (!/^\d{8,20}$/.test(appId)) return { field: "appId", text: "An Instagram app ID is only numbers. Copy it from Instagram › API setup in your Meta app." };
    if (secret !== null && !/^[0-9a-f]{32}$/i.test(secret)) return { field: "secret", text: "An Instagram app secret is 32 letters and numbers. Press Show next to it in your Meta app, then copy it again." };
    return null;
  }
  if (!/^[\w-]{10,200}\.apps\.googleusercontent\.com$/.test(appId)) return { field: "appId", text: "A Google client ID ends in .apps.googleusercontent.com. Copy it from Clients in your Google Cloud project." };
  if (secret !== null && !/^[\w-]{16,100}$/.test(secret)) return { field: "secret", text: "That doesn't look like a Google client secret. Copy it again from Clients in your Google Cloud project." };
  return null;
}
/** People paste keys with spaces in them. */
export const cleanKey = (s: string) => s.replace(/\s+/g, "");

export type MediaFacts = { kind: "photo" | "video"; name: string; source: "review" | "dropbox" | "upload"; seconds?: number; size?: number };
const MB = 1024 * 1024;
/** Why the platform wouldn't take this from an app, as far as anyone can tell before sending it. Null: it can go. */
export function cantPost(place: Place, media: readonly MediaFacts[]): string | null {
  if (place.platform === "tiktok") return "TikTok doesn't let apps post for you.";
  if (place.platform === "youtube") return null;
  for (const m of media) {
    if (m.kind === "photo") { if (m.source === "upload" && !/\.jpe?g$/i.test(m.name)) return `Instagram takes only JPG photos from apps, and ${m.name} isn't one.`; continue; }
    const s = m.seconds;
    if (s !== undefined && s < 3) return "Instagram takes videos from 3 seconds up.";
    if (place.format === "story" && s !== undefined && s > 60.5) return "Instagram takes Story videos up to 60 seconds from apps.";
    if (s !== undefined && s > 15 * 60) return "Instagram takes videos up to 15 minutes from apps.";
    if (m.source !== "review" && m.size !== undefined && m.size > (place.format === "story" ? 100 : 300) * MB) return `Instagram takes ${place.format === "story" ? "Story videos up to 100 MB" : "videos up to 300 MB"} from apps.`;
  }
  return null;
}

/** later: try again soon. signin: the account has to be signed in again. no: it won't be taken as it is. restart: what
 *  was made there so far is no use any more. unsure: it may have gone up all the same. */
export type Refusal = { kind: "later" | "signin" | "no"; text: string; restart?: boolean; unsure?: boolean };
export class PlatformError extends Error {
  constructor(readonly refusal: Refusal) { super(refusal.text); }
}
const later = (p: Platform, restart = false): Refusal => ({ kind: "later", text: `${PLATFORM_NAMES[p]} isn't answering properly right now.`, ...(restart ? { restart } : {}) });
const no = (text: string): Refusal => ({ kind: "no", text });

const IG_NO: Record<number, string> = {
  2207051: "Instagram held it back as possible spam. Open the Instagram app to see why.",
  2207042: "Instagram's limit on posts from apps was reached for today.",
  2207050: "The Instagram account is restricted. Open the Instagram app and do what it asks.",
  2207023: "Instagram doesn't know this kind of post.",
  2207028: "Instagram didn't take these files as a carousel. It needs 2 to 10 photos or videos.",
  2207040: "Instagram allows 20 @ mentions in a post.",
  2207026: "Instagram can't use this video. It takes MP4 or MOV in H.264, 23 to 60 frames a second.",
  2207052: "Instagram couldn't open the file.",
  2207004: "Instagram takes photos up to 8 MB.",
  2207005: "Instagram takes only JPG photos from apps.",
  2207009: "Instagram takes photos between 4:5 (tall) and 1.91:1 (wide). Crop this one and try again.",
  2207010: "Instagram says the caption is too long. The most is 2,200 characters, 30 hashtags and 20 @ mentions.",
  2207057: "The cover frame is past the end of the video. Pick it again.",
};
const IG_AGAIN = new Set([2207020, 2207032, 2207053, 2207006, 2207008]); // make it again from the start

/** What an Instagram error answer means. `body`: its JSON, when there was any. */
export function igRefusal(status: number, body: unknown): Refusal {
  const e = (body as { error?: { code?: number; error_subcode?: number } } | null)?.error;
  const code = e?.code, sub = e?.error_subcode ?? 0;
  if (code === 190 || code === 102 || status === 401) return { kind: "signin", text: "Instagram isn't letting WP in any more." };
  if (IG_NO[sub]) return no(IG_NO[sub]!);
  if (IG_AGAIN.has(sub)) return later("instagram", true);
  if (code === 10 || code === 3 || (code !== undefined && code >= 200 && code < 300)) return { kind: "signin", text: "Instagram says WP may not post for this account." };
  if (status >= 500 || status === 429 || status === 408 || code === undefined || [-2, -1, 1, 2, 4, 17, 32, 341, 368, 613, 9007].includes(code)) return later("instagram");
  return no("Instagram didn't take it.");
}
/** A container that didn't work out says why only in words, with the same number in them. */
export function igStatusRefusal(status: string): Refusal {
  const sub = Number(/\b(2207\d{3})\b/.exec(status)?.[1] ?? 0);
  if (IG_NO[sub]) return no(IG_NO[sub]!);
  return sub && !IG_AGAIN.has(sub) && ![2207001, 2207003].includes(sub) ? no("Instagram couldn't use the file.") : later("instagram", true);
}

const YT_NO: Record<string, string> = {
  quotaExceeded: "The Google Cloud project has used up its uploads for today. YouTube counts again from midnight Pacific.",
  dailyLimitExceeded: "The Google Cloud project has used up its uploads for today. YouTube counts again from midnight Pacific.",
  uploadLimitExceeded: "The channel has reached YouTube's limit on uploads for today.",
  accessNotConfigured: "YouTube Data API v3 isn't turned on in the Google Cloud project. Turn it on under APIs & Services › Library.",
  youtubeSignupRequired: "The Google account that signed in has no YouTube channel.",
  invalidTitle: "YouTube didn't take the title.",
  invalidDescription: "YouTube didn't take the description.",
  invalidVideoMetadata: "YouTube didn't take the title, description or audience.",
  uploadTooLarge: "YouTube takes videos up to 256 GB.",
  forbiddenPrivacySetting: "YouTube didn't take who can see it. Pick another and try again.",
};
export function ytRefusal(status: number, body: unknown): Refusal {
  const e = (body as { error?: { errors?: { reason?: string }[]; status?: string; details?: { reason?: string }[] } } | null)?.error;
  const reason = [...(e?.errors ?? []), ...(Array.isArray(e?.details) ? e.details : [])].map((x) => x?.reason ?? "").find((r) => r && YT_NO[r]) ?? e?.errors?.[0]?.reason ?? "";
  if (YT_NO[reason]) return no(YT_NO[reason]!);
  if ([...(e?.details ?? [])].some((d) => d?.reason === "SERVICE_DISABLED")) return no(YT_NO.accessNotConfigured!);
  if (status === 401 || reason === "insufficientPermissions" || reason === "authError") return { kind: "signin", text: "YouTube isn't letting WP in any more." };
  if (status >= 500 || status === 429 || status === 408 || /rateLimit/i.test(reason) || reason === "backendError") return later("youtube");
  return no("YouTube didn't take it.");
}
/** YouTube looked at the finished upload and won't show it. Null while it's fine or still working on it. */
export function ytVerdict(s: { uploadStatus?: string; failureReason?: string; rejectionReason?: string } | undefined): string | null {
  if (s?.uploadStatus === "failed") return s.failureReason === "codec" || s.failureReason === "conversion" || s.failureReason === "invalidFile" ? "YouTube couldn't read the video file." : s.failureReason === "tooSmall" || s.failureReason === "emptyFile" ? "The video file was empty." : "YouTube couldn't finish the upload.";
  if (s?.uploadStatus !== "rejected") return null;
  const why: Record<string, string> = { duplicate: "it's a copy of a video already on the channel", copyright: "of a copyright claim", claim: "of a copyright claim", length: "it's too long for this channel. Verify the channel's phone number on YouTube for videos over 15 minutes", inappropriate: "of its rules on content", termsOfUse: "of its terms", trademark: "of a trademark", legal: "of a legal complaint", uploaderAccountSuspended: "the account is suspended", uploaderAccountClosed: "the account is closed" };
  return `YouTube took the video down because ${why[s.rejectionReason ?? ""] ?? "it breaks one of its rules"}.`;
}

/** "Instagram", "Instagram and YouTube", "Instagram, TikTok and YouTube". */
export const platformsText = (ps: readonly Platform[]) => ps.map((p) => PLATFORM_NAMES[p]).join(", ").replace(/, ([^,]*)$/, " and $1");

export const maybeText = (p: Platform) => `It may already be on ${PLATFORM_NAMES[p]} from the last try.`;
/** Where a finished YouTube upload is. */
export const youtubeLink = (format: string, id: string) => (format === "short" ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}`);
