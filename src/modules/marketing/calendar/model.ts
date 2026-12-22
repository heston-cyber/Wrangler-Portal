// Marketing › Calendar's pure parts (MK3): which posts and other things show, where each one sits, what a drop means, and
// the switches this browser remembers. The dates are the portal's clock (Central), as on Production › Calendar.
import { PLATFORMS, PLATFORM_NAMES, type Platform, type Status } from "../../../../convex/lib/posts";
import { addDays, addMonths, firstOfMonth, monthGrid, monthOf, startOfWeek, toHHMM, toMin } from "../../production/calendarModel";
import { local } from "../../../../convex/lib/gcal";

export type View = "month" | "week" | "agenda";
export const isView = (v: unknown): v is View => v === "month" || v === "week" || v === "agenda";

// ---------- the switches on the right ----------
export type Portal = "shoots" | "dates" | "projects" | "tasks";
/** cals: the Google (and other) calendars turned on here, by id. */
export type Shown = Record<Platform, boolean> & Record<Portal, boolean> & { cals: string[] };
export const FIRST: Shown = { instagram: true, tiktok: true, youtube: true, shoots: false, dates: false, projects: false, tasks: false, cals: [] };
/** What was saved, over what a first visit shows. Anything unreadable is a first visit. */
export function readShown(raw: string | null): Shown {
  try {
    const x = JSON.parse(raw ?? "{}") as Record<string, unknown>;
    const out = { ...FIRST, cals: Array.isArray(x.cals) ? x.cals.filter((c): c is string => typeof c === "string") : [] };
    for (const k of ["instagram", "tiktok", "youtube", "shoots", "dates", "projects", "tasks"] as const) if (typeof x[k] === "boolean") out[k] = x[k] as boolean;
    return out;
  } catch { return { ...FIRST }; }
}
export const others = (s: Shown) => s.shoots || s.dates || s.projects || s.tasks || s.cals.length > 0;

// ---------- where a post sits ----------
type PostLike = { _id: string; title: string; status: Status; day: string | null; time: string | null; at: number | null; postedAt: number | null; places: readonly { platform: Platform }[] };
/** A post's day and time here: when it went up, for a posted one. */
export function spot(p: Pick<PostLike, "status" | "day" | "time" | "postedAt">): { day: string | null; time: string | null } {
  if (p.status !== "posted" || !p.postedAt) return { day: p.day, time: p.time };
  const { date, time } = local(p.postedAt);
  return { day: date, time };
}
/** The platforms of a post that are turned on. One that goes nowhere yet shows while any platform does. */
export const shownPlaces = (p: Pick<PostLike, "places">, s: Shown): Platform[] => PLATFORMS.filter((x) => s[x] && p.places.some((y) => y.platform === x));
export const isShown = (p: Pick<PostLike, "places">, s: Shown) => (p.places.length ? shownPlaces(p, s).length > 0 : PLATFORMS.some((x) => s[x]));
/** A day's posts in order: by time, the ones with no time first. */
export function onThisDay<P extends PostLike>(posts: readonly P[], day: string): P[] {
  return posts.filter((p) => spot(p).day === day).sort((a, b) => (spot(a).time ?? "").localeCompare(spot(b).time ?? "") || a.title.localeCompare(b.title) || a._id.localeCompare(b._id));
}
/** The month view's lines for a post: one for each platform it goes to. */
export const linesOf = (p: Pick<PostLike, "places">, s: Shown): (Platform | null)[] => { const on = shownPlaces(p, s); return on.length ? on : [null]; };

export type Tone = "gray" | "orange" | "green" | "blue" | "red";
const TONE: Record<Status, Tone> = { idea: "gray", drafting: "gray", review: "orange", approved: "green", scheduled: "blue", posted: "gray" };
/** Its colour. Red: it was set for a time that has passed and nobody has said it's posted. */
export const toneOf = (p: Pick<PostLike, "status" | "at">, now = Date.now()): Tone => (p.status === "scheduled" && p.at && p.at <= now ? "red" : TONE[p.status]);

// ---------- the days on screen ----------
export function daysOf(view: View, anchor: string): { from: string; to: string } {
  if (view === "month") { const w = weeksOf(anchor); return { from: w[0]!, to: w.at(-1)! }; }
  if (view === "week") { const s = startOfWeek(anchor); return { from: s, to: addDays(s, 6) }; }
  return { from: anchor, to: addDays(addMonths(anchor, 1), -1) }; // the rest of that month
}
/** The month's weeks, Sunday first, without a last week that is all next month. */
export function weeksOf(anchor: string): string[] {
  const g = monthGrid(anchor);
  while (g.length > 28 && monthOf(g[g.length - 7]!) !== monthOf(anchor)) g.length -= 7;
  return g;
}
export const stepFrom = (view: View, anchor: string, n: number) => (view === "week" ? addDays(startOfWeek(anchor), 7 * n) : addMonths(anchor, n));
export const inMonth = (day: string, anchor: string) => monthOf(day) === monthOf(anchor);
export { firstOfMonth };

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
export const platformWord = (p: Platform) => (p === "tiktok" ? "TikTok reminders" : PLATFORM_NAMES[p]);
