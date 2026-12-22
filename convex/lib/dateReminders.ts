// C-091 (Dec 22): reminders before a project's key date. A key date can have a time (Central); a team member can ask to
// be reminded 15 minutes, 30 minutes or 1 hour before it. Each reminder is the person's own: it goes to them and nobody
// else, and nobody else sees it. It follows its date when that moves: a date with a reminder has an id, which its reminders carry.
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
  return { id: r.id, dateId: r.dateId, label: d.label, date: d.date, before: r.before, at, userId: r.userId, ...(at <= now ? { off: true } : {}) };
}

const newId = () => Math.random().toString(36).slice(2, 12);
/** As a page sends one. `id` is what the page was given (null: it had none, or it's new). A page or app from before ids
 *  leaves it out. */
export type DateIn = { id?: string | null; label: string; date: string; time?: string | null; before?: number[] };

/** Which old key date each new one is: by its id. One with no id has no reminders, and a page that sends no ids can't
 *  say, so those go by the same name, day and time, then name and day, then name, then (a rename) the same day. */
function matchDates(old: KeyDate[], now: DateIn[]): Array<KeyDate | null> {
  const left = [...old];
  const out: Array<KeyDate | null> = now.map(() => null);
  const take = (test: (o: KeyDate, n: DateIn) => boolean) => now.forEach((n, i) => {
    if (out[i]) return;
    const j = left.findIndex((o) => test(o, n));
    if (j >= 0) out[i] = left.splice(j, 1)[0];
  });
  const knows = now.some((n) => n.id !== undefined);
  take((o, n) => !!n.id && o.id === n.id);
  const loose = (test: (o: KeyDate, n: DateIn) => boolean) => take((o, n) => (!knows || (!o.id && !n.id)) && test(o, n));
  loose((o, n) => same(o.label, n.label) && o.date === n.date && !!n.time && o.time === n.time);
  loose((o, n) => same(o.label, n.label) && o.date === n.date);
  loose((o, n) => same(o.label, n.label));
  loose((o, n) => o.date === n.date);
  return out;
}

/** Key dates as saved, with everyone's reminders following. `before` on a date sets the caller's own reminders for it;
 *  left out (an older page or app), they stay as they were. A time left out is kept too; null takes it off. */
export function saveDates(p: Project, me: Id<"users">, dates: DateIn[]) {
  const now = Date.now();
  const old = p.keyDates ?? [];
  const was = matchDates(old, dates);
  const keyDates: KeyDate[] = [];
  const reminders: DateReminder[] = [];
  dates.forEach((d, i) => {
    const o = was[i];
    const time = d.time === undefined ? o?.time : d.time ?? undefined;
    const id = o?.id ?? (d.before?.length ? newId() : undefined);
    const k: KeyDate = { ...(id ? { id } : {}), label: d.label, date: d.date, ...(time ? { time } : {}) };
    keyDates.push(k);
    const his = o?.id ? (p.dateReminders ?? []).filter((r) => r.dateId === o.id) : [];
    for (const r of his) if (r.userId !== me || d.before === undefined || d.before.includes(r.before)) reminders.push(placed(r, k, now));
    for (const m of new Set(d.before ?? [])) {
      if (!(BEFORES as readonly number[]).includes(m)) throw new ConvexError("Pick 15 minutes, 30 minutes or 1 hour before.");
      if (his.some((r) => r.userId === me && r.before === m)) continue;
      if (!time) throw new ConvexError(`Give "${d.label}" a time first.`);
      const at = centralMs(d.date, time) - m * 60_000;
      if (at <= now) throw new ConvexError(`"${d.label}": that reminder's time has already passed.`);
      reminders.push({ id: newId(), dateId: id!, label: d.label, date: d.date, before: m, at, userId: me });
    }
  });
  keyDates.sort((x, y) => x.date.localeCompare(y.date) || (x.time ?? "").localeCompare(y.time ?? ""));
  return { keyDates, dateReminders: reminders.length ? reminders : undefined, remindAt: nextDateAt(reminders) };
}

/** Key dates for the caller: each with their own reminders before it. */
export const myDates = (p: Project, me: Id<"users">) => (p.keyDates ?? []).map((d) => ({
  id: d.id ?? null, label: d.label, date: d.date, time: d.time ?? null,
  before: (p.dateReminders ?? []).filter((r) => r.userId === me && !!d.id && r.dateId === d.id).map((r) => r.before).sort((a, b) => a - b),
}));
/** Key dates as a client sees them: names and days. */
export const clientDates = (p: Project) => (p.keyDates ?? []).map((d) => ({ label: d.label, date: d.date }));
