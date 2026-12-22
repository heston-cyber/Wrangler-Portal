// WP Meetings (M2): how the Meetings page groups its list and says when a meeting is. No React here, so the tests can read it.
import { clock, dayShort } from "../modules/production/calendarModel";

export type When = { date: string; endDate: string; start: string | null; end: string | null };
export type Person = { name: string; email?: string };
export type MeetingRow = When & {
  _id: string; title: string; snippet: string; private: boolean; mine: boolean; by: string; updatedAt: number; files: number; people: Person[]; onCalendar: boolean; eventRemoved: boolean;
  client: { _id: string; name: string } | null; project: { _id: string; name: string } | null;
};
export type MeetingView = "all" | "private" | "team";
export const VIEW_NAME: Record<MeetingView, string> = { all: "All meetings", private: "Only me", team: "Team" };
const inView = (m: MeetingRow, v: MeetingView) => v === "all" || (v === "private") === m.private;

/** Today (what's still running from before counts), Coming up (soonest first), Past (latest first). */
export function groups(d: { today: string; upcoming: MeetingRow[]; past: MeetingRow[] }, v: MeetingView): { label: string; meetings: MeetingRow[] }[] {
  const next = d.upcoming.filter((m) => inView(m, v));
  return [
    { label: "Today", meetings: next.filter((m) => m.date <= d.today) },
    { label: "Coming up", meetings: next.filter((m) => m.date > d.today) },
    { label: "Past", meetings: d.past.filter((m) => inView(m, v)) },
  ].filter((g) => g.meetings.length);
}
export const only = (list: MeetingRow[], v: MeetingView) => list.filter((m) => inView(m, v));

const day = (d: string, today: string) => (d.slice(0, 4) === today.slice(0, 4) ? dayShort(d) : `${dayShort(d)}, ${d.slice(0, 4)}`);
/** "Tue Dec 22 · 2:00 PM – 3:00 PM", "Tue Dec 22 · All day", or with both days when it runs over more than one. */
export function whenText(m: When, today: string): string {
  if (m.endDate !== m.date) return `${day(m.date, today)}${m.start ? `, ${clock(m.start)}` : ""} – ${day(m.endDate, today)}${m.end ? `, ${clock(m.end)}` : ""}`;
  return `${day(m.date, today)} · ${m.start ? `${clock(m.start)}${m.end && m.end !== m.start ? ` – ${clock(m.end)}` : ""}` : "All day"}`;
}
/** Short, for a row: the time today ("2 PM"; "Today, 2 PM" where nothing else says it's today), the day and time otherwise. */
export function rowWhen(m: When, today: string, sayToday = false): string {
  const t = m.start ? clock(m.start, true) : "All day";
  return m.date === today ? (sayToday ? `Today, ${m.start ? t : "all day"}` : t) : m.start ? `${day(m.date, today)}, ${t}` : day(m.date, today);
}
/** "Dana, Maya and 2 more". */
export function peopleText(people: Person[]): string {
  const n = people.map((p) => p.name);
  return n.length <= 3 ? n.join(", ") : `${n.slice(0, 2).join(", ")} and ${n.length - 2} more`;
}
/** What was typed into the people box: names or email addresses, with commas (or lines) between them. */
export const readPeople = (typed: string): Person[] => typed.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean).map((x) => {
  const both = /^(.+?)\s*<([^<>\s]+@[^<>\s]+)>$/.exec(x); // "Dana Lee <dana@…>", as mail apps copy it
  return both ? { name: both[1].replace(/^"|"$/g, ""), email: both[2] } : { name: x };
});
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const invitable = (people: Person[]) => people.filter((p) => p.email || EMAIL.test(p.name)).length;
export const personKey = (p: Person) => (p.email ?? (EMAIL.test(p.name) ? p.name : "")).toLowerCase() || p.name.trim().toLowerCase();
