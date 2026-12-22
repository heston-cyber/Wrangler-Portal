// D248 (Dec 8): Manager's task fields, shared with the pages (no server imports).
//   - Priority is None / Low / Medium / High, separate from Status. Before D248 it was High / Normal / Low; a stored
//     "normal" reads as Medium (Heston, Dec 6) and is never rewritten.
//   - The Date (when it's worked on) and the Deadline (when it must be finished) are separate days.
//   - A reminder is a Central day and time. It goes to the assignee only, by bell and email, once.
//   - C-091 (Dec 22): the Date can have a time (Central, like a shoot's), and a reminder can be so long before it.

export const PRIORITIES = ["high", "medium", "low", "none"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = { high: "High", medium: "Medium", low: "Low", none: "None" };
/** What a stored priority reads as: "normal" (before D248) is Medium; anything unknown is None. */
export const prioOf = (p: string | null | undefined): Priority => (p === "normal" ? "medium" : (PRIORITIES as readonly string[]).includes(p ?? "") ? (p as Priority) : "none");
/** Sorting: High first. */
export const PRIORITY_RANK: Record<Priority, number> = { high: 0, medium: 1, low: 2, none: 3 };

export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** A real calendar day: "2026-02-31" and "2026-13-01" aren't (review, Dec 8). */
export const isDay = (d: unknown): d is string => {
  if (typeof d !== "string" || !DAY.test(d)) return false;
  const t = Date.parse(`${d}T12:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};
export const MAX_LABELS = 12;
export const MAX_REMINDERS = 5;
export const MAX_ATTACHMENTS = 20;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/** Labels as typed: trimmed, 30 characters, no repeats (whatever the capitals), up to twelve. */
export function cleanLabels(xs: string[]): string[] {
  const out: string[] = [];
  for (const x of xs) {
    const t = x.replace(/\s+/g, " ").trim().replace(/^[@#]+/, "").slice(0, 30).trim();
    if (t && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, MAX_LABELS);
}

export const CENTRAL = "America/Chicago";
/** A moment as a clock on the wall there reads it (as if that clock were UTC). */
const partsAt = (t: number, zone: string) => {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(t));
  const g = (k: string) => Number(p.find((x) => x.type === k)?.value ?? 0);
  return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"));
};
/** A day ("2026-12-08") and clock time ("09:00") in a time zone as a moment. Right on both sides of a clock change. */
export function zonedMs(day: string, time: string, zone: string): number {
  const wall = Date.parse(`${day}T${time}:00Z`);
  let t = wall - (partsAt(wall, zone) - wall);
  t = wall - (partsAt(t, zone) - t);
  return t;
}
export const centralMs = (day: string, time: string) => zonedMs(day, time, CENTRAL);
/** A moment as the day and clock time in a time zone. */
export function wallIn(at: number, zone: string): { day: string; time: string } {
  const s = new Date(partsAt(at, zone)).toISOString();
  return { day: s.slice(0, 10), time: s.slice(11, 16) };
}
/** A time zone this server (or browser) knows, by its name ("America/New_York"). */
export function isZone(z: unknown): z is string {
  if (typeof z !== "string" || !z || z.length > 60) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: z }); return true; } catch { return false; }
}

// ---------- C-091 (Dec 22): reminders set by how long before ----------
/** Minutes before the date and time. The reminder is saved as this, so it moves when the date or time moves. */
export const BEFORES = [15, 30, 60] as const;
export const beforeLabel = (m: number) => (m === 60 ? "1 hour before" : `${m} minutes before`);

/** C-090 (Dec 22, Heston): the times a reminder menu suggests, in order. `today` and `now` are the person's own (their
 *  time zone): a Today time that has passed isn't offered. A task on a later day keeps "That day" and "The day before". */
export function reminderTimes(base: string | null, today: string, ahead: (day: string, time: string) => boolean): Array<{ label: string; day: string; time: string }> {
  const plus = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const tomorrow = plus(today, 1);
  const out = [
    { label: "Today, 12:00 PM", day: today, time: "12:00" }, { label: "Today, 5:00 PM", day: today, time: "17:00" },
    { label: "Tomorrow, 9:00 AM", day: tomorrow, time: "09:00" }, { label: "Tomorrow, 12:00 PM", day: tomorrow, time: "12:00" }, { label: "Tomorrow, 5:00 PM", day: tomorrow, time: "17:00" },
    ...(base && base > today ? [{ label: "The day before, 9:00 AM", day: plus(base, -1), time: "09:00" }, { label: "That day, 9:00 AM", day: base, time: "09:00" }] : []),
  ];
  // the same moment is offered once (a task due tomorrow: "That day" is Tomorrow, 9:00 AM)
  return out.filter((r, i) => ahead(r.day, r.time) && out.findIndex((x) => x.day === r.day && x.time === r.time) === i);
}
/** "09:00" → "9:00 AM". */
export function clock(time: string): string {
  const [h, m] = time.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
/** My tasks' groups (S9 1231:152604): Overdue, Today, This week (through Sunday), Later; no date sits in Later. */
export type DateGroup = "overdue" | "today" | "week" | "later";
export function dateGroup(day: string | null | undefined, today: string): DateGroup {
  if (!day) return "later";
  if (day < today) return "overdue";
  if (day === today) return "today";
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7)); // this Sunday (today, if today is Sunday)
  return day <= d.toISOString().slice(0, 10) ? "week" : "later";
}
/** The day a task is filed under: its Date, else its Deadline. */
export const fileDay = (t: { due?: string | null; deadline?: string | null }) => t.due ?? t.deadline ?? null;
