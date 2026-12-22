// The Planner's shared pieces: platform marks, a post's status tag, its picture, and the words for when and where.
import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../../convex/_generated/api";
import { addDays, local } from "../../../../convex/lib/gcal";
import { FORMATS, PLATFORM_NAMES, STATUS_NAMES, formatName, nowOf, type Now, type Place, type Platform, type Status } from "../../../../convex/lib/posts";
import { Icon } from "../../../ui/Icon";
import { clockText } from "../../../lib/format";

export type Board = FunctionReturnType<typeof api.posts.list>;
export type Row = Board["posts"][number];
export type Post = NonNullable<FunctionReturnType<typeof api.posts.get>>;
export type MediaItem = Post["mediaList"][number];

export { nowOf } from "../../../../convex/lib/posts";
export const listOf = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "");
export const postHref = (id: string) => `/marketing/planner/${id}`;
export const nameOf = (p: { title: string }) => p.title || "Untitled post";

/** The platform's mark, one colour, drawn small (the portal's icon set has no brand marks). */
export function Mark({ platform, size = 14 }: { platform: Platform; size?: number }) {
  return (
    <svg className="mkp-mark" width={size} height={size} viewBox="0 0 24 24" fill="none" role="img" aria-label={PLATFORM_NAMES[platform]}>
      {platform === "instagram" ? <><rect x="2.8" y="2.8" width="18.4" height="18.4" rx="5.4" stroke="currentColor" strokeWidth="2" /><circle cx="12" cy="12" r="4.3" stroke="currentColor" strokeWidth="2" /><circle cx="17.3" cy="6.7" r="1.3" fill="currentColor" /></>
        : platform === "tiktok" ? <path fill="currentColor" d="M16.2 2h-3.6v13.7a2.9 2.9 0 1 1-2.9-2.9c.3 0 .6 0 .9.1V9.2a6.6 6.6 0 1 0 5.6 6.5V8.8a8 8 0 0 0 4.6 1.5V6.7a4.6 4.6 0 0 1-4.6-4.7Z" />
        : <><rect x="2" y="4.6" width="20" height="14.8" rx="4.4" stroke="currentColor" strokeWidth="2" /><path fill="currentColor" d="M10 8.9v6.2l5.2-3.1L10 8.9Z" /></>}
    </svg>
  );
}
export const Marks = ({ places, size }: { places: readonly { platform: Platform }[]; size?: number }) => <>{places.map((p) => <Mark key={p.platform} platform={p.platform} size={size} />)}</>;

/** "Reel", "Carousel · 6", "Reel · Short", "3 formats". */
export function formatsText(p: Pick<Row, "places" | "media">): string {
  const names = [...new Set(p.places.map((x) => formatName(x as Place)))];
  const n = p.media > 1 ? ` · ${p.media}` : "";
  return names.length > 2 ? `${names.length} formats` : names.length ? names.join(" · ") + (names.length === 1 ? n : "") : p.media > 1 ? `${p.media} files` : "";
}
/** "Instagram Reel", "YouTube Short", "TikTok video". */
export const placeName = (p: Place) => `${PLATFORM_NAMES[p.platform]} ${p.platform === "tiktok" || p.format === "video" || p.format === "feed" ? formatName(p).toLowerCase() : formatName(p)}`;
export const formatsOf = (p: Platform) => FORMATS[p] as readonly { key: string; name: string }[];

const TONE: Record<Status, string> = { idea: "gray", drafting: "gray", review: "orange", approved: "green", scheduled: "blue", posted: "gray" };
export const StatusTag = ({ status, now }: { status: Status; now?: Now }) => (
  now === "failed" ? <span className="mkp-tag t-red">Failed</span> : now === "due" ? <span className="mkp-tag t-orange">Time to post</span> : now === "sending" ? <span className="mkp-tag t-blue">Posting now</span>
    : <span className={`mkp-tag t-${TONE[status]}`}>{STATUS_NAMES[status]}</span>);

// ---------- when (everything here is the portal's clock, Central) ----------
export const today = () => local(Date.now()).date;
const asDate = (day: string) => new Date(`${day}T12:00:00Z`);
const day = (d: string, o: Intl.DateTimeFormatOptions) => asDate(d).toLocaleDateString("en-US", { timeZone: "UTC", ...o });
export function timeText(t: string, short = false): string {
  const [h, m] = t.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}${short && !m ? "" : `:${String(m).padStart(2, "0")}`} ${h < 12 ? "AM" : "PM"}`;
}
const year = (d: string): Intl.DateTimeFormatOptions => (d.slice(0, 4) === today().slice(0, 4) ? {} : { year: "numeric" });
/** "Dec 23, 10:00 AM", "Today, 9:00 AM", "Dec 27". */
export function whenText(p: { day: string | null; time: string | null }, o: { weekday?: boolean; short?: boolean } = {}): string {
  if (!p.day) return "";
  const d = p.day === today() ? "Today" : day(p.day, { ...(o.weekday ? { weekday: "short" } : {}), month: "short", day: "numeric", ...year(p.day) });
  return p.time ? `${d}, ${timeText(p.time, o.short)}` : d;
}
export const dayText = (ms: number) => { const d = local(ms).date; return d === today() ? "Today" : day(d, { month: "short", day: "numeric", ...year(d) }); };
/** The last day (Saturday) of this week and of next week. */
export function weekEnds(): { thisWeek: string; nextWeek: string } {
  const t = today(), left = 6 - asDate(t).getUTCDay();
  return { thisWeek: addDays(t, left), nextWeek: addDays(t, left + 7) };
}
/** Its time has passed and it's waiting for a person: to post it, or to look at what went wrong. */
export const overdue = (p: Pick<Row, "status" | "at" | "sends">, now = Date.now()) => { const n = nowOf(p, now); return n === "due" || n === "failed"; };
/** Why it's waiting on the person looking, in a few words. Null when it isn't. */
export function needs(p: Row, owner: boolean): string | null {
  const n = nowOf(p);
  if (n === "failed") return `${listOf(p.sends.filter((s) => s.state === "failed").map((s) => PLATFORM_NAMES[s.platform]))} didn't take it`;
  if (n === "due") { const on = p.sends.filter((s) => s.state === "reminder").map((s) => PLATFORM_NAMES[s.platform]); return on.length ? `Time to post on ${listOf(on)}` : "Time to post"; }
  if (p.status === "review" && owner) return p.changed ? "Changed since it was sent. Look again" : "Waiting on your approval";
  return null;
}

/** A post's picture: its cover or first item, with the length on a video. A broken or missing one is an empty frame. */
export function Pic({ src, kind, seconds, className = "" }: { src: string | null; kind: "photo" | "video" | null; seconds?: number | null; className?: string }) {
  const [bad, setBad] = useState<string | null>(null);
  return (
    <span className={`mkp-pic ${className}`}>
      {src && bad !== src ? <img src={src} alt="" loading="lazy" onError={() => setBad(src)} draggable={false} /> : <Icon name={kind === "photo" ? "image" : kind === "video" ? "video" : "note"} size={16} />}
      {!!seconds && <span className="len">{clockText(seconds)}</span>}
    </span>
  );
}
