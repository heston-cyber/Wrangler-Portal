// Social posts on the calendar (MK3): which ones show, where each one sits, its colour, and what a drop means. The dates
// are the portal's clock (Central), as everywhere on the calendar.
import { PLATFORMS, PLATFORM_NAMES, nowOf, type Platform, type Status } from "../../../../convex/lib/posts";
import { toHHMM, toMin } from "../../production/calendarModel";
import { local } from "../../../../convex/lib/gcal";

// ---------- where a post sits ----------
type PostLike = { _id: string; title: string; status: Status; day: string | null; time: string | null; at: number | null; postedAt: number | null; places: readonly { platform: Platform }[] };
/** A post's day and time here: when it went up, for a posted one. */
export function spot(p: Pick<PostLike, "status" | "day" | "time" | "postedAt">): { day: string | null; time: string | null } {
  if (p.status !== "posted" || !p.postedAt) return { day: p.day, time: p.time };
  const { date, time } = local(p.postedAt);
  return { day: date, time };
}
/** Whether one of its platforms is turned on. One that goes nowhere yet shows while any platform does. */
export const isShown = (p: Pick<PostLike, "places">, s: Record<Platform, boolean>) => (p.places.length ? p.places.some((x) => s[x.platform]) : PLATFORMS.some((x) => s[x]));
export type Tone = "gray" | "orange" | "green" | "blue" | "red";
const TONE: Record<Status, Tone> = { idea: "gray", drafting: "gray", review: "orange", approved: "green", scheduled: "blue", posted: "gray" };
/** Its colour. Red: its time has come and it's waiting for a person, to post it or to look at what went wrong. */
export const toneOf = (p: Parameters<typeof nowOf>[0], now = Date.now()): Tone => { const n = nowOf(p, now); return n === "due" || n === "failed" ? "red" : TONE[p.status]; };

// ---------- moving ----------
export const NOON = "12:00";
/** The time an unscheduled post gets on a day with no hours to drop on: noon, or later today. Null: today is over. */
export function dropTime(day: string, now: { date: string; min: number }): string | null {
  if (day > now.date || now.min < toMin(NOON) - 15) return NOON;
  const m = Math.ceil((now.min + 15) / 30) * 30;
  return m < 24 * 60 ? toHHMM(m) : null;
}
/** Why it can't go there, or null. Only what's posted by itself or by hand at that time has to be in the future. */
export function whyNotThere(p: Pick<PostLike, "status">, to: { day: string; time: string | null }, now: { date: string; min: number }): string | null {
  if (p.status === "posted") return "It's posted, so it stays on its day.";
  if (to.day < now.date) return "That day has passed.";
  const timed = p.status === "scheduled" && to.time;
  return timed && to.day === now.date && toMin(to.time!) <= now.min ? "That time has passed. Pick a later one." : null;
}
/** The time to put an unscheduled post at on a day: the one it already had, when that still fits, or `dropTime`'s. */
export function timeOn(p: { time: string | null }, day: string, now: { date: string; min: number }): string | null {
  return p.time && !whyNotThere({ status: "scheduled" }, { day, time: p.time }, now) ? p.time : dropTime(day, now);
}
export type To = { day: string; time: string | null; /** Dropped on the week's "No time" row. */ loose?: boolean };
type When = { day: string | null; time: string | null };
export type Plan = { no: string } | { stay: true } | { save: { day: string; time: string | null }; /** Where Undo puts it back. Null: it can't go back, that time has passed. */ undo: When | null };
/** What letting go of a post there does. From Unscheduled (`tray`) it goes on the schedule, at the time it already had when
 *  that still fits; otherwise it only moves, and its status stays. */
export function planDrop(p: Pick<PostLike, "status" | "day" | "time">, tray: boolean, to: To, now: { date: string; min: number }): Plan {
  if (to.loose && !tray && p.time) return { no: "It has a time. Drop it on an hour." };
  const time = to.time ?? (tray ? timeOn(p, to.day, now) : p.time);
  const no = whyNotThere(tray ? { status: "scheduled" } : p, { day: to.day, time }, now);
  if (no) return { no };
  if (tray) return time ? { save: { day: to.day, time }, undo: { day: p.day, time: p.time } } : { no: "It's too late today. Pick another day." };
  if (to.day === p.day && time === p.time) return { stay: true };
  const back = p.status !== "scheduled" || (!!p.day && !whyNotThere(p, { day: p.day, time: p.time }, now));
  return { save: { day: to.day, time }, undo: back ? { day: p.day, time: p.time } : null };
}
export const platformWord = (p: Platform) => (p === "tiktok" ? "TikTok reminders" : PLATFORM_NAMES[p]);
