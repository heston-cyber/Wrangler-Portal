// WP Meetings (M2, Dec 22): how a meeting stays with its calendar event. The calendar's own copies of events
// (calendarEvents) come and go: a full read, a hidden calendar or a disconnect deletes and remakes them. So a meeting
// keeps the event's calendar and Google/Apple id, not the row's, and its own copy of the title, time and people.
// - followEvent: the event's time was written (by a read, or here): the meeting moves with it.
// - eventDeleted: the event itself is gone (deleted here, or in Google or Apple): the meeting stays and says so.
// A copy merely dropped (sweep, purge, disconnect, a calendar hidden) calls neither, so the meeting keeps its date.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type Biz = Id<"businesses">;
type Meeting = Doc<"meetings">;
export type EventTime = { calendarId: string; googleId: string; date: string; endDate: string; start?: string; end?: string };

export const meetingsOf = (ctx: QueryCtx | MutationCtx, biz: Biz, e: { calendarId: string; googleId: string }) =>
  ctx.db.query("meetings").withIndex("by_event", (q) => q.eq("businessId", biz).eq("event.calendarId", e.calendarId).eq("event.googleId", e.googleId)).collect();
/** Does this calendar have any meetings at all? Asked once for a page of events, so a calendar without them costs nothing more. */
export const calendarHasMeetings = async (ctx: QueryCtx | MutationCtx, biz: Biz, calendarId: string) =>
  !!(await ctx.db.query("meetings").withIndex("by_event", (q) => q.eq("businessId", biz).eq("event.calendarId", calendarId)).first());

/** One date of a repeating event is named after the series and the time it was first planned for, so moving the whole series
 *  to another hour gives every date a new id, and Google's "This and following" gives the rest a new series ("<id>_R<when>").
 *  What stays is the series and the day. Null: not one date of a repeat.
 *  - `days`: how an id for that date can start. `bases`: the series' own id. `split`: how a later part of the series starts. */
export function seriesDay(id: string): { day: string; days: string[]; bases: string[]; split: string | null } | null {
  const g = /^(.+)_(\d{8})(T\d{6}Z)?$/.exec(id); // Google's
  if (g) {
    const base = g[1], root = base.replace(/_R\d{8}(T\d{6}Z?)?$/, ""), bases = [...new Set([base, root])];
    return { day: g[2], days: bases.map((b) => `${b}_${g[2]}`), bases, split: `${root}_R` };
  }
  const a = /^([\s\S]+)#(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2})?$/.exec(id); // Apple's (lib/ics.ts)
  return a ? { day: a[2], days: [`${a[1]}#${a[2]}`], bases: [a[1]], split: null } : null;
}
const sameDay = (day: string) => ({ from: day, to: `${day}\uffff` });

async function moveTo(ctx: MutationCtx, m: Meeting, e: EventTime) {
  const linked = m.event!.googleId === e.googleId && !m.event!.removedAt;
  if (linked && m.date === e.date && m.endDate === e.endDate && m.start === e.start && m.end === e.end) return;
  await ctx.db.patch(m._id, { date: e.date, endDate: e.endDate, start: e.start, end: e.end, event: { calendarId: e.calendarId, googleId: e.googleId } });
}

/** An event was made, read again or moved. */
export async function followEvent(ctx: MutationCtx, biz: Biz, e: EventTime) {
  const own = await meetingsOf(ctx, biz, e);
  for (const m of own) await moveTo(ctx, m, e);
  const s = own.length ? null : seriesDay(e.googleId);
  if (!s) return;
  // The same date of the same series under an older id: its meeting comes along, once that id's event is gone.
  const older: Meeting[] = [];
  for (const { from, to } of s.days.map(sameDay)) older.push(...(await ctx.db.query("meetings").withIndex("by_event", (q) => q.eq("businessId", biz).eq("event.calendarId", e.calendarId).gte("event.googleId", from).lt("event.googleId", to)).collect()));
  // A single event that was made to repeat: its meeting goes to that day's date of the series.
  for (const googleId of s.bases) older.push(...(await meetingsOf(ctx, biz, { calendarId: e.calendarId, googleId })).filter((m) => m.date === e.date));
  for (const m of older) {
    const old = await ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz).eq("calendarId", e.calendarId).eq("googleId", m.event!.googleId)).first();
    if (!old || old.pending === "delete") await moveTo(ctx, m, e);
  }
}

/** The event was really deleted. (One date of a series that only got a new id: its meeting goes to that one instead.) */
export async function eventDeleted(ctx: MutationCtx, biz: Biz, e: { calendarId: string; googleId: string }) {
  const own = await meetingsOf(ctx, biz, e);
  if (!own.length) return;
  const s = seriesDay(e.googleId);
  if (s) {
    const events = (from: string, to: string, n: number) => ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz).eq("calendarId", e.calendarId).gte("googleId", from).lt("googleId", to)).take(n);
    const rows: Doc<"calendarEvents">[] = [];
    for (const { from, to } of s.days.map(sameDay)) rows.push(...(await events(from, to, 10)));
    if (s.split) rows.push(...(await events(s.split, `${s.split}\uffff`, 400)).filter((r) => seriesDay(r.googleId)?.day === s.day));
    const next = rows.find((r) => r.googleId !== e.googleId && r.pending !== "delete");
    if (next) { for (const m of own) await moveTo(ctx, m, next); return; }
  }
  for (const m of own) if (!m.event!.removedAt) await ctx.db.patch(m._id, { event: { ...m.event!, removedAt: Date.now() } });
}

/** A new event's id changed before it reached Google (calendarSync.renewId). */
export async function eventRenamed(ctx: MutationCtx, biz: Biz, e: { calendarId: string; googleId: string }, googleId: string) {
  for (const m of await meetingsOf(ctx, biz, e)) await ctx.db.patch(m._id, { event: { ...m.event!, googleId } });
}
/** The calendar refused a new event (Apple keeps some calendars view only), so there never was one: the meeting stands alone. */
export async function eventNeverMade(ctx: MutationCtx, biz: Biz, e: { calendarId: string; googleId: string }) {
  for (const m of await meetingsOf(ctx, biz, e)) await ctx.db.patch(m._id, { event: undefined });
}
/** Every meeting on an added account's calendars (their ids start with it, calendarAccounts.calKey), a page at a time. */
export const onAccount = (ctx: MutationCtx, biz: Biz, accountId: Id<"calendarAccounts">, cursor: string | null) =>
  ctx.db.query("meetings").withIndex("by_event", (q) => q.eq("businessId", biz).gte("event.calendarId", `acct:${accountId}:`).lt("event.calendarId", `acct:${accountId}:\uffff`)).paginate({ cursor, numItems: 100 });
