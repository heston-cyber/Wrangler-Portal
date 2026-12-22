// C-091 (Dec 22): a task's reminders as saved, and what happens to them when its date or time moves. Every place that
// changes a task's Date goes through moveDue, so a reminder "1 hour before" always follows it.
import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { BEFORES, CENTRAL, MAX_REMINDERS, TIME, centralMs, isDay, isZone, wallIn } from "./tasks";
import { boardOf, boardProjectOf } from "./board";

type Task = Doc<"tasks">;
type Reminder = NonNullable<Task["reminders"]>[number];
/** One as a page sends it: a Central day and time, or so many minutes before the Date's time. */
export type ReminderIn = { id: string; day?: string; time?: string; before?: number; zone?: string };
type When = Pick<Task, "due" | "dueTime">;

const dueMs = (w: When) => (w.due && w.dueTime ? centralMs(w.due, w.dueTime) : null);
/** The earliest one still to send. */
export const nextAt = (rs: Reminder[] | undefined) => { const open = (rs ?? []).filter((r) => !r.sentAt && !r.off).map((r) => r.at); return open.length ? Math.min(...open) : undefined; };
export const openReminders = (t: Pick<Task, "reminders">) => (t.reminders ?? []).filter((r) => !r.sentAt && !r.off);
const packed = (rs: Reminder[]) => ({ reminders: rs.length ? rs : undefined, remindAt: nextAt(rs) });

/** Reminders as saved: each a Central day and time, or so long before the Date's time. One already sent stays sent
 *  unless its time changes. `t` is the task as it will be (its new date and time). */
export function cleanReminders(t: (When & Pick<Task, "reminders">) | null, xs: ReminderIn[], opts: { dropPast?: boolean } = {}) {
  if (xs.length > MAX_REMINDERS) throw new ConvexError(`A task holds up to ${MAX_REMINDERS} reminders.`);
  const now = Date.now();
  const had = t?.reminders ?? [];
  const out: Reminder[] = [];
  for (const x of xs) {
    if (x.before !== undefined) {
      if (!(BEFORES as readonly number[]).includes(x.before)) throw new ConvexError("Pick 15 minutes, 30 minutes or 1 hour before.");
      if (out.some((r) => r.before === x.before)) continue;
      const base = t ? dueMs(t) : null;
      const was = had.find((r) => r.before === x.before);
      const at = base === null ? null : base - x.before * 60_000;
      if (was && (at === null || at === was.at)) { out.push(was); continue; }
      if (at === null) { if (opts.dropPast) continue; throw new ConvexError("Give the task a date and time first."); }
      if (at <= now) { if (opts.dropPast) continue; throw new ConvexError("That time has already passed. Pick a later one."); }
      out.push({ id: x.id.slice(0, 40), ...wallIn(at, CENTRAL), at, before: x.before });
      continue;
    }
    if (!isDay(x.day) || !TIME.test(x.time ?? "")) throw new ConvexError("Pick the reminder's day and time.");
    const day = x.day, time = x.time!, at = centralMs(day, time);
    // One already on the task at that same moment is kept as it is (sent or not); matched by its time, so saving it
    // again under a new id can't send it twice. (A page from before C-091 sends a "before" one back as its day and
    // time: this keeps it a "before" one.)
    const was = had.find((r) => r.at === at);
    // Review (Dec 8): a new reminder, or one moved to a new time, has to be still to come: nothing fires the moment
    // it's saved. (A repeat's carried reminders that would already be past are left off instead.)
    if (!was && at <= now) { if (opts.dropPast) continue; throw new ConvexError("That time has already passed. Pick a later one."); }
    if (out.some((r) => r.at === at)) continue;
    const zone = isZone(x.zone) && x.zone !== CENTRAL ? x.zone : undefined;
    out.push(was ? { ...was, id: x.id.slice(0, 40) } : { id: x.id.slice(0, 40), day, time, at, ...(zone ? { zone } : {}) });
  }
  return packed(out);
}

/** The "before" reminders after the Date or its time moved: each at its new moment, to be sent again if that's still to
 *  come; off when it has passed or there's no time any more. One that's off stays off on a task given to nobody. The
 *  others stay where they were set. */
export function movedReminders(t: When & Pick<Task, "reminders" | "assigneeEmail">, now = Date.now()) {
  const base = dueMs(t);
  return packed((t.reminders ?? []).map((r) => {
    if (r.before === undefined) return r;
    if (base === null) return r.sentAt ? r : { ...r, off: true };
    const at = base - r.before * 60_000;
    if (at === r.at && !r.off) return r;
    return { id: r.id, ...wallIn(at, CENTRAL), at, before: r.before, ...(at <= now || (r.off && !t.assigneeEmail) ? { off: true } : {}) };
  }));
}

/** The reminder job runs every five minutes and lines up the ones coming before its next run (taskReminders.lineUp), so
 *  "15 minutes before" is 15 minutes, not 11. One saved for sooner than that next run is lined up here. (An extra run
 *  finds nothing: each reminder is marked before it's sent.) */
export const LOOK_AHEAD = 6 * 60_000;
export async function arm(ctx: MutationCtx, at: number | undefined, was?: number) {
  const now = Date.now();
  if (at !== undefined && at !== was && at > now && at <= now + LOOK_AHEAD) await ctx.scheduler.runAt(at, internal.taskReminders.runDue, { only: true });
}

/** Moves a task's Date (and its time, when given: null takes it off), with its reminders. No Date, no time. */
export async function moveDue(ctx: MutationCtx, t: Task, to: { due?: string | null; dueTime?: string | null }) {
  const due = to.due === undefined ? t.due : to.due ?? undefined;
  const dueTime = !due ? undefined : to.dueTime === undefined ? t.dueTime : to.dueTime ?? undefined;
  const rem = movedReminders({ ...t, due, dueTime });
  await ctx.db.patch(t._id, { due, dueTime, ...rem, updatedAt: Date.now() });
  await arm(ctx, rem.remindAt, t.remindAt);
}

/** Before C-091 a board's Date column kept a time of its own beside the task. Once the task's time is set or taken off
 *  anywhere, that older one goes. */
export async function dropBoardTime(ctx: MutationCtx, t: Task): Promise<Task["cells"]> {
  if (!t.cells) return t.cells;
  const pid = await boardProjectOf(ctx, t);
  const b = pid ? await boardOf(ctx, pid) : null;
  const col = (t.parentId ? b?.subColumns : b?.columns)?.find((c) => c.bind === "due");
  if (!col || t.cells[col.id] === undefined) return t.cells;
  const { [col.id]: _gone, ...rest } = t.cells; void _gone;
  return Object.keys(rest).length ? rest : undefined;
}
