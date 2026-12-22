// C-091 (Dec 22): reminders before a project's key date. A key date can have a time (Central); a team member can ask to
// be reminded 15 minutes, 30 minutes or 1 hour before it. Each reminder is the person's own: it goes to them and nobody
// else, and nobody else sees it. It follows its date when that moves (matched by the date's name).
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { BEFORES, centralMs } from "./tasks";

type Project = Doc<"projects">;
export type KeyDate = NonNullable<Project["keyDates"]>[number];
type DateReminder = NonNullable<Project["dateReminders"]>[number];

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export const nextDateAt = (rs: DateReminder[] | undefined) => { const open = (rs ?? []).filter((r) => !r.sentAt && !r.off).map((r) => r.at); return open.length ? Math.min(...open) : undefined; };

/** One reminder at its date's moment now: off when that has passed or the date has no time. */
function placed(r: DateReminder, d: KeyDate, now: number): DateReminder {
  if (!d.time) return { ...r, label: d.label, date: d.date, ...(r.sentAt ? {} : { off: true }) };
  const at = centralMs(d.date, d.time) - r.before * 60_000;
  if (at === r.at && !r.off) return { ...r, label: d.label, date: d.date };
  return { id: r.id, label: d.label, date: d.date, before: r.before, at, userId: r.userId, ...(at <= now ? { off: true } : {}) };
}

/** Which old key date each new one is: the same name and day, then the same name, then (a rename) the same day. */
function matchDates(old: KeyDate[], now: KeyDate[]): Array<KeyDate | null> {
  const left = [...old];
  const out: Array<KeyDate | null> = now.map(() => null);
  const take = (test: (o: KeyDate, n: KeyDate) => boolean) => now.forEach((n, i) => {
    if (out[i]) return;
    const j = left.findIndex((o) => test(o, n));
    if (j >= 0) out[i] = left.splice(j, 1)[0];
  });
  take((o, n) => same(o.label, n.label) && o.date === n.date);
  take((o, n) => same(o.label, n.label));
  take((o, n) => o.date === n.date);
  return out;
}

/** Key dates as saved, with everyone's reminders following. `before` on a date sets the caller's own reminders for it;
 *  left out (an older page or app), they stay as they were. A time left out is kept too; null takes it off. */
export function saveDates(p: Project, me: Id<"users">, dates: Array<{ label: string; date: string; time?: string | null; before?: number[] }>, newId: () => string) {
  const now = Date.now();
  const old = p.keyDates ?? [];
  const was = matchDates(old, dates.map((d) => ({ label: d.label, date: d.date })));
  const keyDates: KeyDate[] = [];
  const reminders: DateReminder[] = [];
  dates.forEach((d, i) => {
    const o = was[i];
    const time = d.time === undefined ? o?.time : d.time ?? undefined;
    const k: KeyDate = { label: d.label, date: d.date, ...(time ? { time } : {}) };
    keyDates.push(k);
    const his = o ? (p.dateReminders ?? []).filter((r) => same(r.label, o.label) && r.date === o.date) : [];
    for (const r of his) if (!reminders.some((x) => x.id === r.id)) if (r.userId !== me || d.before === undefined || d.before.includes(r.before)) reminders.push(placed(r, k, now));
    for (const m of new Set(d.before ?? [])) {
      if (!(BEFORES as readonly number[]).includes(m)) throw new ConvexError("Pick 15 minutes, 30 minutes or 1 hour before.");
      if (his.some((r) => r.userId === me && r.before === m)) continue;
      if (!time) throw new ConvexError(`Give "${d.label}" a time first.`);
      const at = centralMs(d.date, time) - m * 60_000;
      if (at <= now) throw new ConvexError(`"${d.label}": that reminder's time has already passed.`);
      reminders.push({ id: newId(), label: d.label, date: d.date, before: m, at, userId: me });
    }
  });
  keyDates.sort((x, y) => x.date.localeCompare(y.date) || (x.time ?? "").localeCompare(y.time ?? ""));
  return { keyDates, dateReminders: reminders.length ? reminders : undefined, remindAt: nextDateAt(reminders) };
}

/** Key dates for the caller: each with their own reminders before it. */
export const myDates = (p: Project, me: Id<"users">) => (p.keyDates ?? []).map((d) => ({
  label: d.label, date: d.date, time: d.time ?? null,
  before: (p.dateReminders ?? []).filter((r) => r.userId === me && same(r.label, d.label) && r.date === d.date).map((r) => r.before).sort((a, b) => a - b),
}));
/** Key dates as a client sees them: names and days. */
export const clientDates = (p: Project) => (p.keyDates ?? []).map((d) => ({ label: d.label, date: d.date }));
