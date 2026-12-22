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
 *  to another hour gives every date a new id. This is the part that stays: the series and the day. Null: not a repeat. */
export function seriesDay(id: string): string | null {
  return (/^(.+_\d{8})(T\d{6}Z)?$/.exec(id) ?? /^([\s\S]+#\d{4}-\d{2}-\d{2})(T\d{2}:\d{2})?$/.exec(id))?.[1] ?? null; // Google's, Apple's (lib/ics.ts)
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
  const day = own.length ? null : seriesDay(e.googleId);
  if (!day) return;
  // The same date of the same series under an older id: its meeting comes along, once that id's event is gone.
  const { from, to } = sameDay(day);
  for (const m of await ctx.db.query("meetings").withIndex("by_event", (q) => q.eq("businessId", biz).eq("event.calendarId", e.calendarId).gte("event.googleId", from).lt("event.googleId", to)).collect()) {
    const old = await ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz).eq("calendarId", e.calendarId).eq("googleId", m.event!.googleId)).first();
    if (!old || old.pending === "delete") await moveTo(ctx, m, e);
  }
}

/** The event was really deleted. (One date of a series that only got a new id: its meeting goes to that one instead.) */
export async function eventDeleted(ctx: MutationCtx, biz: Biz, e: { calendarId: string; googleId: string }) {
  const own = await meetingsOf(ctx, biz, e);
  if (!own.length) return;
  const day = seriesDay(e.googleId);
  if (day) {
    const { from, to } = sameDay(day);
    const next = (await ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz).eq("calendarId", e.calendarId).gte("googleId", from).lt("googleId", to)).take(10))
      .find((r) => r.googleId !== e.googleId && r.pending !== "delete");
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
