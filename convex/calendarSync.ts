// Phase 5b step 5 (Nov 3, D143): Production › Calendar, two-way synced with Google Calendar.
//
// Pull. Each shown Google Calendar (and always the one picked in Settings › Calendar) is read with Google's incremental
// sync: the first read is a full one (from 90 days back to about 13 months ahead, repeating events as single
// occurrences), then only what changed since its `nextSyncToken`; Google answering 410 means the token expired, so that
// calendar is read in full again and anything it no longer has is dropped. A read longer than the page cap carries on
// from its saved page with the next pull, and the pull says "partial" until it's done. A cron starts one pull per
// business every 5 minutes; Sync now pulls at once. Writes still waiting to reach Google are tried again first.
// Push. Events made, edited, moved or deleted here are saved first (marked pending) and then written to Google by
// `push`; the portal picks each new event's id itself, so a retry can't make two. Shoots keep their own Phase 4 write
// (calendar.syncShoot); each project's edit dates are written by `pushDates` as all-day events, portal → Google only.
// Conflicts: last write wins. A Google change is taken when its `updated` is later than the portal's last write of
// that event; a portal edit still waiting to go loses to a later Google change only where Google changed the same
// things (time, title, place, guests). A shoot changed in the portal after Google's change keeps the portal's version,
// written over Google's with nobody emailed, and the owner gets a Dashboard note.
// No loops. Every write records the `updated` Google answers with; when that same version comes back in a pull it
// matches and nothing happens. A shoot moved in Google is moved in the portal without a write back to Google and
// without any email: the owner gets a Dashboard note instead, and the client's confirmation stands until the owner
// presses Ask to confirm (Heston, Nov 4). Edit dates changed in Google are written back as the portal has them.
// Who Google emails: only the owner's own choice ("Move and notify", guests on an event they save). Anything the portal
// does on its own (a pull, a retry of the portal's version over Google's, a reconnect) writes with sendUpdates=none.
// Disconnected: when Google refuses the saved sign-in (after one fresh token), the connection is marked disconnected;
// nothing throws, Google's events are hidden (not deleted), shoots and edit dates stay, and nothing is written until
// Reconnect Google.
// Businesses (review fix H1): everything here runs for one business. Pages run as the signed-in owner; background work
// carries the business (asBusiness); internal functions called with neither refuse to run.
import { prioOf, type Priority } from "./lib/tasks";
import { arm } from "./lib/taskTime";
import { pausedNow } from "./lib/paused";
import { saveDates } from "./lib/dateReminders";
import { action, forBusiness, internalAction, internalMutation, internalQuery, mutation, query } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import { requireMe, requireAll, type Me } from "./lib/access";
import { Disconnected, google, hasKeys, queueCalendar, scoped, scopedAction, type Google } from "./calendar";
import { ZoomGone, meetingTime, zoom, type ZoomCall } from "./zoom";
import { calendarFor, extraCalendars, queueExtraPush, readExtraForPart, rowAccount } from "./calendarAccounts";
import { ID_OK, NO_TITLE, addDays, dateEventId, fromGoogle, hasDetails, heldBack, isDay, isTime, listItem, newEventId, spanError, toGoogle, updatedMs, type Span } from "./lib/gcal";
import { todayCentral } from "./lib/bookings";
import { label } from "./lib/bookingRows";
import { portalPeople, portalPeopleOf } from "./projects";
import { tell } from "./shoots";
import { clock } from "./lib/mails";
import { calendarHasMeetings, eventDeleted, eventRenamed, followEvent } from "./lib/meetingLink";

type Ctx = QueryCtx | MutationCtx;
type Row = Doc<"calendarEvents">;
type Biz = Id<"businesses">;
const MIN = 60_000;
const FULL_BACK_DAYS = 90;
const FULL_AHEAD_DAYS = 395;     // review fix M6: about 13 months ahead
const PAGES = 40;                // pages per calendar per pull; a longer read carries on next time
const BATCH = 100;               // rows per scheduled delete batch (review fix M7)
/** Events written in one step. Convex stops a step after a second of work: 250 at once (one page of Google's) ran out of
 *  time on the live site on Dec 22, and so did 40 on an added account read in full (about 25 ms an event). The sync token
 *  is only saved after the last one, so a failure is read again. */
export const APPLY = 10;
/** Writes a page of events a step at a time. A step that runs out of time wrote nothing: it's tried again in halves, so a
 *  few very long events can't stop a calendar for good. */
export async function inSteps<T>(items: T[], write: (some: T[]) => Promise<unknown>, size = APPLY): Promise<void> {
  for (let i = 0; i < items.length; i += size) {
    const some = items.slice(i, i + size);
    try { await write(some); }
    catch (e) {
      if (some.length < 2 || !/execution timed out/i.test(e instanceof Error ? e.message : String(e))) throw e;
      await inSteps(some, write, Math.ceil(some.length / 2));
    }
  }
}
const UNDO_MS = 60_000;          // an event's Undo: the toast offers it for about 8 seconds; the server allows a minute
const SHOOT_MAIL_DELAY = 12_000; // a dragged shoot's email 30 waits out the Undo
const SHOOT_UNDO_MS = 10_000;    // review fix L1: a shoot's Undo only while its email 30 is still held
const RETRY_AFTER = 30_000;      // review fix M2: a pending write this old (or one that failed) is tried again by the pull
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const shortDay = (ymd: string) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

/** Review fix H1: the business this call acts for (refuses to run without one). */
const bizOf = (ctx: object): Biz => scoped(ctx);
async function conn(ctx: Ctx) { return await ctx.db.query("calendars").first(); }
const byGoogle = (ctx: Ctx, biz: Biz, calendarId: string, googleId: string) =>
  ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz).eq("calendarId", calendarId).eq("googleId", googleId)).first();

/** The calendar list, with the picked calendar on it even before the first pull. */
export function calendarsOf(c: Doc<"calendars">) {
  const list = c.list ?? [];
  if (c.calendarId && !list.some((x) => x.id === c.calendarId)) return [{ id: c.calendarId, name: c.calendarName ?? "Your calendar", color: 0, on: true, writable: true, primary: false, busyOnly: false, removed: false }, ...list];
  return list;
}
/** C-174: who may show a main-account calendar in a part of WP while the main calendar hides it: the owner, and for the one
 *  shoots go on everyone who may open the calendar. For the rest it stays hidden. */
const HIDDEN = "That calendar is hidden on the main calendar. Show it there first.";
const partMay = (me: Me, c: Doc<"calendars">, calendarId: string) => !me.team || calendarId === c.calendarId;
/** Dec 23: who may show a hidden calendar of the main account on the main calendar, which everyone sees: the owner. A
 *  teammate only the one shoots go on and those a teammate hid (`teamHid`), so nobody is stuck after hiding one by mistake.
 *  The others aren't on a teammate's lists at all (listFor). */
const OWNERS = "Only the owner can show that calendar.";
const mayShow = (me: Me, c: Doc<"calendars">, x: { id: string; on: boolean; teamHid?: boolean }) => !me.team || x.on || !!x.teamHid || x.id === c.calendarId;
export const listFor = (me: Me, c: Doc<"calendars">) => listedOf(c).filter((x) => mayShow(me, c, x));
/** Whether its events are kept here: the main calendar shows it, or a part of WP does (readForPart). */
export const isRead = (x: { on: boolean; parts?: boolean }) => x.on || !!x.parts;
/** The ones not removed (calendarAccounts.setRemoved): all anyone is shown or can use. */
export const listedOf = (c: Doc<"calendars">) => calendarsOf(c).filter((x) => !x.removed);
function state(c: Doc<"calendars"> | null): "none" | "disconnected" | "ok" {
  if (!c) return "none";
  return c.disconnectedAt ? "disconnected" : "ok";
}

/** A project's edit dates, each with the key and the Google event id it's written under ("Shoot" isn't one). */
function dateEntries(p: Doc<"projects">) {
  const seen = new Map<string, number>();
  const out: Array<{ label: string; date: string; dateKey: string; googleId: string; title: string }> = [];
  for (const d of p.keyDates ?? []) {
    if (/^shoot$/i.test(d.label.trim())) continue;
    const base = d.label.trim().toLowerCase();
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    const dateKey = n === 1 ? base : `${base}#${n}`;
    out.push({ label: d.label, date: d.date, dateKey, googleId: dateEventId(p._id, dateKey), title: `${d.label} · ${p.name}` });
  }
  return out;
}
const dateSig = (calendarId: string, title: string, date: string) => `${calendarId}|${title}|${date}`;

// ---------- what the pages read ----------

/** Production › Calendar: one stretch of days (a month, a week, the agenda's next days). */
/** `also` (C-174, Dec 23): calendars whose events come too though the main calendar hides them, for a part of WP that shows
 *  them there (Tasks, Marketing, Shoots). The main account's for the owner, and this person's own added ones; the calendar
 *  shoots go on for anyone here. Any other calendar someone else hid stays hidden (partMay). The `on` in the answer is always the main calendar's own. */
export const range = query({
  args: { from: v.string(), to: v.string(), also: v.optional(v.array(v.string())) },
  handler: async (ctx, { from, to, also: more }) => {
    const me = await requireAll(ctx, ["shoots", "production"]);
    const biz = bizOf(ctx);
    if (!isDay(from) || !isDay(to) || to < from) throw new ConvexError("Pick the days to show.");
    if (to > addDays(from, 100)) to = addDays(from, 100);
    const c = await conn(ctx);
    const ok = !!c && !c.disconnectedAt;
    const cals = c ? listedOf(c) : [];
    const also = new Set((more ?? []).slice(0, 200));
    const on = new Set(cals.filter((x) => x.on || (also.has(x.id) && partMay(me, c!, x.id))).map((x) => x.id));
    const busyOnly = new Set(cals.filter((x) => x.busyOnly).map((x) => x.id)); // C-083
    const now = Date.now();
    const events = [];
    // C-058: the added accounts' calendars this person sees (their own, and the team's), with the shown ones' events.
    const extra = await extraCalendars(ctx, me);
    const extraOn = new Set(extra.filter((a) => !a.disconnected).flatMap((a) => a.calendars.filter((x) => x.on || (a.mine && also.has(x.id))).map((x) => x.id)));
    for (const x of extra.flatMap((a) => a.calendars)) if (x.busyOnly) busyOnly.add(x.id);
    if (ok || extraOn.size) {
      for (const r of await ctx.db.query("calendarEvents").withIndex("by_biz_date", (q) => q.eq("businessId", biz).gte("date", addDays(from, -62)).lte("date", to)).collect()) {
        if (r.kind !== "google" || r.endDate < from || r.pending === "delete") continue;
        if (r.accountId ? !extraOn.has(r.calendarId) : !ok || !on.has(r.calendarId)) continue;
        // C-083: Google shares only that it's busy. Details saved before a calendar was cut back never show either.
        const held = heldBack(r, busyOnly.has(r.calendarId));
        const guests = held ? [] : r.guests, description = held ? undefined : r.description;
        events.push({
          _id: r._id, calendarId: r.calendarId, title: held ? "Busy" : r.title, detailsHidden: held, location: (held ? null : r.location) ?? null, date: r.date, endDate: r.endDate, start: r.start ?? null, end: r.end ?? null,
          guests: guests.map((g) => g.name || g.email), guestEmails: guests.map((g) => g.email), recurring: !!r.recurring, readOnly: !!r.readOnly, unanswered: !held && !!r.unanswered, htmlLink: r.htmlLink ?? null,
          // Dec 19 calendar round (C-047): the event sheet's settings, and its Meet or Zoom link
          description: description ?? null, reminders: r.reminders ?? null, busy: !r.free, visibility: r.visibility ?? "default", repeat: r.rrule ?? null,
          conference: held ? null : r.zoom ? { kind: "zoom", url: r.zoom.url } : r.meet ? { kind: "meet", url: r.meet } : zoomIn(r.description) ? { kind: "zoom", url: zoomIn(r.description)! } : r.conf ? { kind: r.conf, url: null } : null,
          pending: !!r.pending, pushError: r.pushError ?? null, syncedAt: r.syncedAt || null, shootId: r.shootId ?? null, projectId: r.projectId ?? null, canUndo: !!r.prev && now - r.prev.at < UNDO_MS,
        });
      }
    }
    const shoots = [];
    const people = new Map<string, string[]>();
    const everyProject = await ctx.db.query("projects").collect(), projectOf = new Map(everyProject.map((p) => [p._id, p])); // MT2: read once
    let peopleOf: Awaited<ReturnType<typeof portalPeopleOf>> | null = null; // MT2: the shares are read once, not per project
    for (const s of await ctx.db.query("shoots").withIndex("by_date", (q) => q.gte("date", from).lte("date", to)).collect()) {
      if (s.status !== "scheduled") continue;
      const p = s.projectId && projectOf.get(s.projectId);
      if (!p) continue;
      if (!people.has(p._id)) people.set(p._id, (await (peopleOf ??= await portalPeopleOf(ctx, biz))(p)).map((x) => x.email));
      const them = people.get(p._id) ?? [];
      const client = p.clientId ? (await ctx.db.get(p.clientId))?.name ?? null : null;
      const sheet = await ctx.db.query("callSheets").withIndex("by_shoot", (q) => q.eq("shootId", s._id)).first();
      // Who Google emails about it: the booked vendors and (review fix L2) the client's people, as Settings › Calendar says.
      const guests = ok && s.calendarEvent ? [...(c!.inviteVendors ? s.crew.filter((m) => m.vendorId).map((m) => m.name) : []), ...(c!.inviteClient && !s.clientHold ? them : [])] : [];
      const onCal = ok && !!c!.calendarId && !!s.calendar;
      shoots.push({
        _id: s._id, projectId: p._id, project: p.name, label: label(p), client, date: s.date, call: s.call, wrap: s.wrap ?? null, location: s.location,
        crew: s.crew.map((m) => m.name), guests, people: them.length, confirmed: !!s.confirmed, sheetId: sheet?._id ?? null,
        onGoogle: !!s.calendarEvent, syncedAt: s.calendarEvent?.at ?? null, canUndo: !!s.dragUndo && now - s.dragUndo.at < SHOOT_UNDO_MS,
        movedInGoogle: !!s.googleMove && !s.googleMove.doneAt && !s.googleMove.kept,
        // Review fix M2: the toast says Saving… until Google has the portal's latest change.
        saving: onCal && !s.calError && (s.calendarEvent?.at ?? 0) < (s.calAt ?? s.createdAt), calError: onCal ? s.calError ?? null : null,
      });
    }
    const dates = [];
    const picked = ok ? c!.calendarId ?? null : null;
    const recent = addDays(todayCentral(), -30);
    for (const p of everyProject) {
      if (!(p.keyDates ?? []).some((d) => d.date >= from && d.date <= to)) continue;
      for (const d of dateEntries(p)) {
        if (d.date < from || d.date > to) continue;
        const row = picked && d.date >= recent ? await byGoogle(ctx, biz, picked, d.googleId) : null;
        dates.push({ projectId: p._id, project: p.name, label: d.label, date: d.date, saving: !!picked && d.date >= recent && row?.sig !== dateSig(picked, d.title, d.date) });
      }
    }
    // D248 step 8 (Dec 8): the Tasks calendar. Open tasks by their Date, and by their Deadline when that's another day.
    // With Projects, every task; without it, only the ones given to you (the same rule as My tasks). Never written to Google.
    const everyTask = !me.team || me.team.perms.projects;
    const mine = me.email.toLowerCase();
    const tasks: Array<{ _id: Id<"tasks">; title: string; priority: Priority; date: string; deadline: boolean }> = [];
    // MT2: only the tasks with a day in this stretch, in the order they were made.
    const dated = new Map([
      ...await ctx.db.query("tasks").withIndex("by_business_due", (q) => q.eq("businessId", biz).gte("due", from).lte("due", to)).collect(),
      ...await ctx.db.query("tasks").withIndex("by_business_deadline", (q) => q.eq("businessId", biz).gte("deadline", from).lte("deadline", to)).collect(),
    ].map((t) => [t._id, t]));
    for (const t of [...dated.values()].sort((a, b) => a._creationTime - b._creationTime)) {
      if (t.parentId || t.status === "done" || (!everyTask && t.assigneeEmail !== mine)) continue;
      if (t.due && t.due >= from && t.due <= to) tasks.push({ _id: t._id, title: t.title, priority: prioOf(t.priority), date: t.due, deadline: false });
      if (t.deadline && t.deadline !== t.due && t.deadline >= from && t.deadline <= to) tasks.push({ _id: t._id, title: t.title, priority: prioOf(t.priority), date: t.deadline, deadline: true });
    }
    // R2 (Dec 14, Heston): the Projects calendar. Each open project is a bar from its first key date to its last,
    // coloured by stage, with its key dates marked. Gated like tasks: a team member without Projects sees none.
    const projects: Array<{ projectId: Id<"projects">; label: string; stage: string; start: string; end: string; marks: Array<{ label: string; date: string }> }> = [];
    if (everyTask) {
      for (const p of everyProject) {
        if (p.doneAt) continue;
        const marks = (p.keyDates ?? []).filter((k) => isDay(k.date)).map((k) => ({ label: k.label, date: k.date })).sort((a, b) => a.date.localeCompare(b.date));
        if (!marks.length) continue;
        const start = marks[0].date, end = marks[marks.length - 1].date;
        if (end < from || start > to) continue;
        projects.push({ projectId: p._id, label: label(p), stage: p.stage ?? "discovery", start, end, marks });
      }
      projects.sort((a, b) => a.start.localeCompare(b.start) || a.label.localeCompare(b.label));
    }
    return {
      today: todayCentral(), tasks, projects,
      // Whether an event here can have a Zoom call. zoom.settings is the owner's alone; everyone who makes events needs only this.
      zoomOn: await (async () => { const z = await ctx.db.query("zoomConnections").first(); return !!z && !z.disconnectedAt; })(),
      conn: c ? { state: state(c), email: c.email, lastSyncedAt: c.lastSyncedAt ?? null, disconnectedAt: c.disconnectedAt ?? null, picked: c.calendarId ?? null, keys: hasKeys(), lastError: c.lastError ?? null,
        calendars: listFor(me, c).map((x) => ({ id: x.id, name: x.name, color: x.color, on: x.on, writable: x.writable, busyOnly: !!x.busyOnly, picked: x.id === c.calendarId })) }
        : { state: "none" as const, email: null, lastSyncedAt: null, disconnectedAt: null, picked: null, keys: hasKeys(), lastError: null, calendars: [] },
      extra, events, shoots: shoots.sort((a, b) => a.date.localeCompare(b.date) || a.call.localeCompare(b.call)), dates,
    };
  },
});

/** New event: projects and upcoming shoots it can be linked to. */
export const linkOptions = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, ["shoots", "production"]);
    const today = todayCentral();
    const shoots = [];
    for (const s of await ctx.db.query("shoots").withIndex("by_date", (q) => q.gte("date", addDays(today, -7))).take(100)) {
      if (s.status !== "scheduled") continue;
      const p = await (s.projectId ? ctx.db.get(s.projectId) : null);
      if (p) shoots.push({ _id: s._id, label: `Shoot ${shortDay(s.date)} · ${p.name}` });
    }
    const projects = (await ctx.db.query("projects").order("desc").take(200)).filter((p) => !(p.stage === "delivery" && p.deliveryUnlockedAt)).map((p) => ({ _id: p._id, label: label(p) }));
    return { shoots, projects };
  },
});

// ---------- the show / hide list ----------

export const setShown = mutation({
  args: { calendarId: v.string(), on: v.boolean() },
  handler: async (ctx, { calendarId, on }) => {
    const me = await requireAll(ctx, ["shoots", "production"]);
    const c = await conn(ctx);
    if (!c) throw new ConvexError("Connect Google Calendar first.");
    const list = calendarsOf(c), was = list.find((x) => x.id === calendarId && !x.removed);
    if (!was) throw new ConvexError("That calendar isn't on your Google account any more.");
    if (!mayShow(me, c, was)) throw new ConvexError(OWNERS);
    const picked = calendarId === c.calendarId;
    const teamHid = !on && !!me.team && (was.on || !!was.teamHid) ? true : undefined;
    await ctx.db.patch(c._id, { list: list.map((x) => (x.id === calendarId ? { ...x, on, teamHid, ...(on && !x.on ? { shownAt: Date.now() } : {}), ...(!on && !picked ? UNREAD : {}) } : x)) });
    if (on) await ctx.scheduler.runAfter(0, internal.calendarSync.pull, {});
    // Hidden: its events aren't kept (the picked one is always kept: shoots and edit dates are on it). Deleted in batches.
    // A part of WP that shows it asks for it again when it's next open (readForPart).
    else if (!picked) await ctx.scheduler.runAfter(0, internal.calendarSync.purge, { why: "hidden", calendarId, before: Date.now() });
    return null;
  },
});

/** What a calendar loses when nothing shows it any more: its place in Google's changes, and that a part of WP shows it. */
const UNREAD = { parts: undefined, syncToken: undefined, syncedAt: undefined, page: undefined };
/** C-174 (Dec 23): a part of WP (Tasks, Marketing, Shoots) shows this calendar. It's read from now on even while the main
 *  calendar hides it, so its events are there for `range`'s `also`. The main calendar's own choice doesn't change.
 *  `on: false`: this person's last part stopped showing it. If the main calendar hides it too, nothing of it is kept. */
export const readForPart = mutation({
  args: { calendarId: v.string(), on: v.optional(v.boolean()) },
  handler: async (ctx, { calendarId, on = true }) => {
    const me = await requireAll(ctx, ["shoots", "production"]);
    if (calendarId.startsWith("acct:")) return await readExtraForPart(ctx, me, calendarId, on);
    const c = await conn(ctx), x = c && listedOf(c).find((y) => y.id === calendarId);
    if (!c || !x) throw new ConvexError("That calendar isn't on your Google account any more.");
    if (!on) {
      if (!x.parts || calendarId === c.calendarId || !partMay(me, c, calendarId)) return null;
      await ctx.db.patch(c._id, { list: calendarsOf(c).map((y) => (y.id === calendarId ? { ...y, ...(y.on ? { parts: undefined } : UNREAD) } : y)) });
      if (!x.on) await ctx.scheduler.runAfter(0, internal.calendarSync.purge, { why: "hidden", calendarId, before: Date.now() });
      return null;
    }
    if (!partMay(me, c, calendarId)) { if (x.on) return null; throw new ConvexError(HIDDEN); }
    if (x.parts || calendarId === c.calendarId) return null; // the one shoots go on is always read
    await ctx.db.patch(c._id, { list: calendarsOf(c).map((y) => (y.id === calendarId ? { ...y, parts: true, ...(isRead(y) ? {} : { shownAt: Date.now() }) } : y)) });
    if (!isRead(x)) await ctx.scheduler.runAfter(0, internal.calendarSync.pull, {});
    return null;
  },
});

// ---------- events made, edited, moved and deleted here ----------

const spanArgs = { date: v.string(), endDate: v.string(), start: v.optional(v.string()), end: v.optional(v.string()) };
// Heston's calendar round (Dec 19, C-041..C-048, the iPhone app's new event sheet). Each is optional; left out on an
// edit: unchanged.
// - conference: "meet" (Google makes a Meet link), "zoom" (a meeting on the business's Zoom account, C-047), "none"
// - description: the event's notes (Google's description)
// - repeat: "Every day", "Every weekday", "Every week", "Every month", "Every year", "Does not repeat", or an RRULE
// - reminders: minutes before (up to 5); [] = none
// - busy: false shows the time as free; visibility: "default", "public" or "private"
const extraArgs = {
  conference: v.optional(v.union(v.literal("meet"), v.literal("zoom"), v.literal("none"))),
  description: v.optional(v.string()), repeat: v.optional(v.string()), reminders: v.optional(v.array(v.number())),
  busy: v.optional(v.boolean()), visibility: v.optional(v.union(v.literal("default"), v.literal("public"), v.literal("private"))),
};
const eventArgs = { title: v.string(), ...spanArgs, location: v.optional(v.string()), guests: v.array(v.string()), shootId: v.optional(v.string()), projectId: v.optional(v.string()), ...extraArgs };
type EventArgs = { title: string; date: string; endDate: string; start?: string; end?: string; location?: string; guests: string[]; shootId?: string; projectId?: string };
type Extras = { conference?: "meet" | "zoom" | "none"; description?: string; repeat?: string; reminders?: number[]; busy?: boolean; visibility?: "default" | "public" | "private" };
const REPEATS: Record<string, string> = { "every day": "FREQ=DAILY", "every weekday": "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "every week": "FREQ=WEEKLY", "every month": "FREQ=MONTHLY", "every year": "FREQ=YEARLY", "does not repeat": "", none: "", "": "" };
/** "Every week" or an RRULE → the rule Google gets ("" = no repeat). */
export function ruleOf(repeat: string): string {
  const t = repeat.trim();
  if (Object.prototype.hasOwnProperty.call(REPEATS, t.toLowerCase())) return REPEATS[t.toLowerCase()];
  const r = t.replace(/^RRULE:/i, "").toUpperCase();
  if (r.length > 200 || !/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;(INTERVAL=\d{1,3}|COUNT=\d{1,3}|UNTIL=\d{8}(T\d{6}Z?)?|BYDAY=(-?\d?(MO|TU|WE|TH|FR|SA|SU),?){1,7}|BYMONTHDAY=-?\d{1,2}|BYMONTH=\d{1,2}|WKST=(MO|SU)))*$/.test(r)) throw new ConvexError("That repeat isn't one the calendar understands.");
  return r;
}
/** The extras, checked, as fields for the row (only the ones given). */
async function cleanExtras(ctx: MutationCtx, a: Extras) {
  const out: { conf?: "meet" | "zoom" | undefined; description?: string | undefined; rrule?: string | undefined; reminders?: number[]; free?: boolean | undefined; visibility?: "public" | "private" | undefined } = {};
  if (a.conference !== undefined) out.conf = await confFor(ctx, a.conference);
  if (a.description !== undefined) { if (a.description.length > 8000) throw new ConvexError("The description is too long (8,000 characters at most)."); out.description = a.description.trim() || undefined; }
  if (a.repeat !== undefined) out.rrule = ruleOf(a.repeat) || undefined;
  if (a.reminders !== undefined) {
    if (a.reminders.length > 5 || a.reminders.some((m) => !Number.isInteger(m) || m < 0 || m > 40320)) throw new ConvexError("Up to 5 reminders, each up to 4 weeks before.");
    out.reminders = [...new Set(a.reminders)].sort((x, y) => x - y);
  }
  if (a.busy !== undefined) out.free = a.busy ? undefined : true;
  if (a.visibility !== undefined) out.visibility = a.visibility === "default" ? undefined : a.visibility;
  return out;
}
// Review M3: a repeating event's occurrences come back from Google one by one, so a Zoom meeting for the whole series
// couldn't be kept in step or deleted with it. Google Meet follows the series by itself.
const NO_ZOOM_REPEAT = "A repeating event can have Google Meet. Zoom is for single events for now.";
/** C-047: Zoom only when this business has connected its Zoom account (and it still lets the portal in). */
async function confFor(ctx: MutationCtx, c: Extras["conference"]): Promise<"meet" | "zoom" | undefined> {
  if (c === "zoom") {
    const z = await ctx.db.query("zoomConnections").first();
    if (!z) throw new ConvexError("Connect Zoom first (Settings › Calendar).");
    if (z.disconnectedAt) throw new ConvexError("Zoom is disconnected. Reconnect Zoom in Settings › Calendar, then try again.");
  }
  return c === "meet" || c === "zoom" ? c : undefined;
}

async function writable(ctx: MutationCtx) {
  const c = await conn(ctx);
  if (!c || !hasKeys()) throw new ConvexError("Connect Google Calendar first (Settings › Calendar).");
  if (c.disconnectedAt) throw new ConvexError("Google Calendar is disconnected. Reconnect Google, then try again.");
  return c;
}
/** C-058: an event's own account must let the portal in (the main Google account, or the added account it's on,
 *  which this person must be able to see). */
async function writableFor(ctx: MutationCtx, me: Me, r: Row) {
  // Someone on the team can't change what's on a calendar hidden from them: it's kept while a part of WP shows it to the
  // owner (C-174). To them the event isn't there. (An added account's events are only its own person's to change.)
  if (r.accountId) { await rowAccount(ctx, me, r); return; }
  const c = await writable(ctx);
  if (!partMay(me, c, r.calendarId) && !listedOf(c).some((x) => x.id === r.calendarId && x.on)) throw new ConvexError("That event isn't here any more.");
}
async function queuePush(ctx: MutationCtx, r: Row) {
  if (r.accountId) await queueExtraPush(ctx, r._id);
  else await ctx.scheduler.runAfter(0, internal.calendarSync.push, { eventId: r._id });
}
/** v1: Zoom meetings go on the main account's events; Google Meet only on Google calendars. */
async function extraConfOk(ctx: MutationCtx, me: Me, calendarId: string, conf: "meet" | "zoom" | undefined) {
  if (conf === "zoom") throw new ConvexError("Zoom meetings go on events in your main Google calendar for now.");
  if (conf === "meet") { const { account } = await calendarFor(ctx, me, calendarId).catch(() => ({ account: null })); if (account && account.provider !== "google") throw new ConvexError("Google Meet is for Google calendars. Pick a Google calendar for this event."); }
}
async function createExtra(ctx: MutationCtx, me: Me, a: EventArgs & Extras & { calendarId: string }) {
  const { account } = await calendarFor(ctx, me, a.calendarId);
  const e = await cleanEvent(ctx, a);
  const x = defined(await cleanExtras(ctx, a));
  await extraConfOk(ctx, me, a.calendarId, x.conf);
  if (account.provider === "apple" && e.guests.length) throw new ConvexError("Guests can be invited from Google calendars. Pick a Google calendar, or leave the guests out.");
  const now = Date.now();
  const id = await ctx.db.insert("calendarEvents", {
    ...x, ...(x.conf ? { confDirty: true } : {}), accountId: account._id,
    kind: "google", calendarId: a.calendarId, googleId: newEventId(), title: e.title, ...(e.location ? { location: e.location } : {}), date: e.date, endDate: e.endDate, ...(e.start ? { start: e.start, end: e.end } : {}),
    guests: e.guests.map((email) => ({ email })), gUpdated: 0, pending: "create", pendingAt: now, sendUpdates: e.guests.length ? "all" : "none", guestsDirty: true,
    ...(e.shootId ? { shootId: e.shootId } : {}), ...(e.projectId ? { projectId: e.projectId } : {}), syncedAt: 0, createdAt: now,
  });
  await queueExtraPush(ctx, id);
  return id;
}
function cleanSpan(a: Span): Span {
  const s: Span = { date: a.date, endDate: a.endDate || a.date, ...(a.start ? { start: a.start, end: a.end } : {}) };
  const err = spanError(s);
  if (err) throw new ConvexError(err);
  return s;
}
async function cleanEvent(ctx: MutationCtx, a: EventArgs) {
  const title = a.title.trim().replace(/\s+/g, " ").slice(0, 200);
  if (!title) throw new ConvexError("Give the event a title.");
  const span = cleanSpan(a);
  const guests = [...new Set(a.guests.map((g) => g.trim().toLowerCase()).filter(Boolean))];
  const bad = guests.find((g) => !EMAIL.test(g) || g.length > 200);
  if (bad) throw new ConvexError(`“${bad}” isn't an email address.`);
  if (guests.length > 50) throw new ConvexError("Up to 50 guests.");
  const shootId = a.shootId ? ctx.db.normalizeId("shoots", a.shootId) : null;
  if (a.shootId && (!shootId || !(await ctx.db.get(shootId)))) throw new ConvexError("That shoot isn't here any more.");
  const projectId = a.projectId ? ctx.db.normalizeId("projects", a.projectId) : null;
  if (a.projectId && (!projectId || !(await ctx.db.get(projectId)))) throw new ConvexError("That project isn't here any more.");
  return { title, ...span, location: (a.location ?? "").trim().slice(0, 300) || undefined, guests, shootId: shootId ?? undefined, projectId: projectId ?? undefined };
}
async function ownRow(ctx: Ctx, eventId: string) {
  const id = ctx.db.normalizeId("calendarEvents", eventId);
  const r = id ? await ctx.db.get(id) : null;
  if (!r || r.kind !== "google" || r.pending === "delete") throw new ConvexError("That event isn't here any more.");
  if (r.readOnly) throw new ConvexError("You can't change this event here: it's on a calendar you can only read, or someone else's invite.");
  return r;
}

// Review fix M2: what an event looks like, for telling which things a change touched.
type Shape = { title: string; location?: string; date: string; endDate: string; start?: string; end?: string; guests: string[] };
type Part = "title" | "location" | "time" | "guests";
const shapeOf = (r: { title: string; location?: string; date: string; endDate: string; start?: string; end?: string; guests: Array<{ email: string }> }): Shape => ({
  title: r.title, ...(r.location ? { location: r.location } : {}), date: r.date, endDate: r.endDate, ...(r.start ? { start: r.start, end: r.end } : {}), guests: r.guests.map((g) => g.email).sort(),
});
function partsChanged(a: Shape, b: Shape): Part[] {
  const out: Part[] = [];
  if (a.title !== b.title) out.push("title");
  if ((a.location ?? "") !== (b.location ?? "")) out.push("location");
  if (a.date !== b.date || a.endDate !== b.endDate || (a.start ?? "") !== (b.start ?? "") || (a.end ?? "") !== (b.end ?? "")) out.push("time");
  if (a.guests.join("\n") !== b.guests.join("\n")) out.push("guests");
  return out;
}
const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined)) as T;
/** What Google had when this edit started: kept from the first edit while one is still waiting to go. */
const baseFor = (r: Row) => (r.pending ? r.base : shapeOf(r));

export const create = mutation({
  args: { ...eventArgs, calendarId: v.optional(v.string()), /** Made in a part of WP (C-174): a calendar the main calendar hides stays hidden there. */ part: v.optional(v.boolean()) },
  handler: async (ctx, a) => await createEvent(ctx, a),
});
/** Also for a meeting's "Add to calendar" (meetings.ts): the same event, by the same rules, for the same people. */
export async function createEvent(ctx: MutationCtx, a: EventArgs & Extras & { calendarId?: string; part?: boolean }): Promise<Id<"calendarEvents">> {
    const me = await requireAll(ctx, ["shoots", "production"]);
    if (a.calendarId?.startsWith("acct:")) return await createExtra(ctx, me, a as typeof a & { calendarId: string });
    const c = await writable(ctx);
    const calendarId = a.calendarId || c.calendarId;
    if (!calendarId) throw new ConvexError("Pick the calendar for new events in Settings › Calendar first.");
    const cal = listedOf(c).find((x) => x.id === calendarId);
    if (!cal || !cal.writable) throw new ConvexError("You can't add events to that calendar.");
    if (a.part && !cal.on && !partMay(me, c, calendarId)) throw new ConvexError(HIDDEN);
    if (!mayShow(me, c, cal)) throw new ConvexError(OWNERS); // made on the main calendar, it would show it for everyone
    const e = await cleanEvent(ctx, a);
    const x = defined(await cleanExtras(ctx, a));
    if (x.conf === "zoom" && x.rrule) throw new ConvexError(NO_ZOOM_REPEAT);
    const now = Date.now();
    const id = await ctx.db.insert("calendarEvents", {
      ...x, ...(x.conf ? { confDirty: true } : {}),
      kind: "google", calendarId, googleId: newEventId(), title: e.title, ...(e.location ? { location: e.location } : {}), date: e.date, endDate: e.endDate, ...(e.start ? { start: e.start, end: e.end } : {}),
      guests: e.guests.map((email) => ({ email })), gUpdated: 0, pending: "create", pendingAt: now, sendUpdates: e.guests.length ? "all" : "none", guestsDirty: true,
      ...(e.shootId ? { shootId: e.shootId } : {}), ...(e.projectId ? { projectId: e.projectId } : {}), syncedAt: 0, createdAt: now,
    });
    // So it shows: on the main calendar, or only in the part of WP it was made in.
    if (!cal.on && !(a.part && (cal.parts || calendarId === c.calendarId))) await ctx.db.patch(c._id, { list: calendarsOf(c).map((x) => (x.id === calendarId ? { ...x, ...(a.part ? { parts: true, shownAt: now } : { on: true, teamHid: undefined }) } : x)) });
    await ctx.scheduler.runAfter(0, internal.calendarSync.push, { eventId: id });
    return id;
}

/** Edit. `notify`: whether Google emails the guests about the change. Review fix L6: honoured even when the guest list
 *  changed (the form says who's emailed and asks first). */
export const update = mutation({
  args: { eventId: v.string(), ...eventArgs, notify: v.boolean() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, ["shoots", "production"]);
    const r = await ownRow(ctx, a.eventId);
    await writableFor(ctx, me, r);
    const e = await cleanEvent(ctx, a);
    const guestsDirty = JSON.stringify(r.guests.map((g) => g.email).sort()) !== JSON.stringify([...e.guests].sort());
    const x = await cleanExtras(ctx, a);
    if (r.accountId) await extraConfOk(ctx, me, r.calendarId, "conf" in x ? x.conf : r.conf);
    if (r.recurring) delete x.rrule; // one occurrence of a repeating event: its repeat is the series's, not changed here
    const conf = "conf" in x ? x.conf : r.conf, rrule = "rrule" in x ? x.rrule : r.rrule;
    if (conf === "zoom" && (conf !== r.conf || rrule !== r.rrule) && (rrule || r.recurring)) throw new ConvexError(NO_ZOOM_REPEAT);
    const extrasDirty = (Object.keys(x) as Array<keyof typeof x>).some((k) => JSON.stringify(x[k] ?? null) !== JSON.stringify(r[k] ?? null));
    const now = Date.now();
    await ctx.db.patch(r._id, {
      ...x, ...("conf" in x && x.conf !== r.conf ? { confDirty: true } : {}), ...(extrasDirty ? { extrasDirty: true } : {}),
      title: e.title, location: e.location, date: e.date, endDate: e.endDate, start: e.start, end: e.end, shootId: e.shootId, projectId: e.projectId,
      ...(guestsDirty ? { guests: e.guests.map((email) => ({ email, ...(r.guests.find((g) => g.email === email)?.name ? { name: r.guests.find((g) => g.email === email)!.name } : {}) })), guestsDirty: true } : {}),
      pending: r.pending === "create" ? "create" : "update", pendingAt: now, sendUpdates: a.notify ? "all" : "none", prev: undefined, pushError: undefined, base: baseFor(r),
    });
    await followEvent(ctx, bizOf(ctx), { ...e, calendarId: r.calendarId, googleId: r.googleId });
    await queuePush(ctx, r);
    return null;
  },
});

/** Drag to move or resize (the expanded view). Undo puts it back. */
export const move = mutation({
  args: { eventId: v.string(), ...spanArgs, notify: v.boolean() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, ["shoots", "production"]);
    const r = await ownRow(ctx, a.eventId);
    await writableFor(ctx, me, r);
    const s = cleanSpan(a);
    if (!r.start !== !s.start) throw new ConvexError("Use Edit to change an all-day event to a timed one.");
    const now = Date.now();
    await ctx.db.patch(r._id, {
      date: s.date, endDate: s.endDate, start: s.start, end: s.end, pending: r.pending === "create" ? "create" : "update", pendingAt: now, pushError: undefined, base: baseFor(r),
      sendUpdates: a.notify ? "all" : "none", prev: { date: r.date, endDate: r.endDate, ...(r.start ? { start: r.start, end: r.end } : {}), at: now, notify: a.notify },
    });
    await followEvent(ctx, bizOf(ctx), { ...s, calendarId: r.calendarId, googleId: r.googleId });
    await queuePush(ctx, r);
    return null;
  },
});

export const undoMove = mutation({
  args: { eventId: v.string() },
  handler: async (ctx, { eventId }) => {
    const me = await requireAll(ctx, ["shoots", "production"]);
    const r = await ownRow(ctx, eventId);
    await writableFor(ctx, me, r);
    if (!r.prev || Date.now() - r.prev.at > UNDO_MS) throw new ConvexError("It's too late to undo that move. Move it back instead.");
    const now = Date.now();
    await ctx.db.patch(r._id, { date: r.prev.date, endDate: r.prev.endDate, start: r.prev.start, end: r.prev.end, prev: undefined, pending: r.pending === "create" ? "create" : "update", pendingAt: now, pushError: undefined, sendUpdates: r.prev.notify ? "all" : "none", base: baseFor(r) });
    await followEvent(ctx, bizOf(ctx), { date: r.prev.date, endDate: r.prev.endDate, start: r.prev.start, end: r.prev.end, calendarId: r.calendarId, googleId: r.googleId });
    await queuePush(ctx, r);
    return null;
  },
});

export const remove = mutation({
  args: { eventId: v.string() },
  handler: async (ctx, { eventId }) => {
    const me = await requireAll(ctx, ["shoots", "production"]);
    const r = await ownRow(ctx, eventId);
    await writableFor(ctx, me, r);
    // Guests get Google's cancellation (the confirm says so).
    await ctx.db.patch(r._id, { pending: "delete", pendingAt: Date.now(), pushError: undefined, sendUpdates: r.guests.length ? "all" : "none", base: baseFor(r) });
    await eventDeleted(ctx, bizOf(ctx), r);
    await queuePush(ctx, r);
    return null;
  },
});

// ---------- shoots and edit dates moved on the calendar ----------

/** A shoot dragged to another day or time. As editing the shoot does: its people are asked to confirm again (Inbox,
 *  email 30), held back for the Undo; Google emails its guests only with "Move and notify". */
export const moveShoot = mutation({
  args: { shootId: v.string(), date: v.string(), call: v.string(), wrap: v.optional(v.string()), notify: v.boolean() },
  handler: async (ctx, a) => {
    await requireAll(ctx, ["shoots", "production"]);
    const id = ctx.db.normalizeId("shoots", a.shootId);
    const s = id ? await ctx.db.get(id) : null;
    if (!s || s.status !== "scheduled") throw new ConvexError("That shoot isn't here any more.");
    const p = await (s.projectId ? ctx.db.get(s.projectId) : null);
    if (!p) throw new ConvexError("This project doesn't exist any more.");
    // Review fix M1: Google would keep the old time (and its guests the old invite) until a reconnect, so not while it's off.
    if ((await conn(ctx))?.disconnectedAt) throw new ConvexError("Google Calendar is disconnected. Reconnect Google before moving shoots on the calendar.");
    if (!isDay(a.date) || !isTime(a.call) || (a.wrap && !isTime(a.wrap))) throw new ConvexError("Pick the day and time.");
    if (a.wrap && a.wrap <= a.call) throw new ConvexError("Wrap is before the call time.");
    if (a.date < todayCentral()) throw new ConvexError("That date has passed.");
    if (a.date === s.date && a.call === s.call && (a.wrap ?? null) === (s.wrap ?? null)) return { told: 0 };
    const now = Date.now();
    const was = { date: s.date, call: s.call, location: s.location, at: now };
    const moved = a.date !== s.date || a.call !== s.call;
    await ctx.db.patch(s._id, {
      date: a.date, call: a.call, wrap: a.wrap, updatedAt: now, calAt: now,
      ...(moved ? { moved: was, confirmed: undefined } : {}),
      dragUndo: { at: now, was: { date: s.date, call: s.call, wrap: s.wrap ?? null, moved: s.moved ?? null, confirmed: s.confirmed ?? null, notify: a.notify } },
      history: [...s.history, { at: now, text: moved ? `Moved on the calendar from ${shortDay(s.date)} ${clock(s.call)}` : "Wrap changed on the calendar" }],
    });
    const told = moved ? await tell(ctx, p, { _id: s._id, date: a.date, call: a.call, location: s.location }, was, now, SHOOT_MAIL_DELAY) : 0;
    await queueCalendar(ctx, s._id, a.notify ? "all" : "none");
    return { told };
  },
});

type DragWas = { date: string; call: string; wrap: string | null; moved: Doc<"shoots">["moved"] | null; confirmed: Doc<"shoots">["confirmed"] | null; notify: boolean };
/** A drag taken back: the "please confirm again" Inbox items go (their email hasn't left yet, and now won't). */
async function dropDragNotes(ctx: MutationCtx, s: Doc<"shoots">, at: number) {
  const p = await (s.projectId ? ctx.db.get(s.projectId) : null);
  if (p) for (const person of await portalPeople(ctx, p)) {
    const it = await ctx.db.query("inboxItems").withIndex("by_key", (q) => q.eq("key", `shoot:${s._id}:${at}:${person.email.toLowerCase()}`)).first();
    if (it) await ctx.db.delete(it._id);
  }
}

export const undoShoot = mutation({
  args: { shootId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, ["shoots", "production"]);
    const id = ctx.db.normalizeId("shoots", a.shootId);
    const s = id ? await ctx.db.get(id) : null;
    if (!s || s.status !== "scheduled") throw new ConvexError("That shoot isn't here any more.");
    const u = s.dragUndo;
    // Review fix L1: only while email 30 is still held back (after that the client has been told).
    if (!u || Date.now() - u.at > SHOOT_UNDO_MS) throw new ConvexError("It's too late to undo that move. Move it back instead.");
    const w = u.was as DragWas;
    const now = Date.now();
    await ctx.db.patch(s._id, {
      date: w.date, call: w.call, wrap: w.wrap ?? undefined, moved: w.moved ?? undefined, confirmed: w.confirmed ?? undefined, dragUndo: undefined, updatedAt: now, calAt: now,
      history: [...s.history, { at: now, text: "Move undone" }],
    });
    await dropDragNotes(ctx, s, u.at);
    await queueCalendar(ctx, s._id, w.notify ? "all" : "none");
    return null;
  },
});

/** An edit date dragged to another day (Undo moves it back the same way). Written to Google from here. */
export const moveDate = mutation({
  args: { projectId: v.string(), label: v.string(), from: v.string(), to: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, ["shoots", "production"]);
    const id = ctx.db.normalizeId("projects", a.projectId);
    const p = id ? await ctx.db.get(id) : null;
    if (!p) throw new ConvexError("This project doesn't exist any more.");
    if (!isDay(a.to)) throw new ConvexError("Pick the day.");
    const dates = [...(p.keyDates ?? [])];
    const i = dates.findIndex((d) => d.label === a.label && d.date === a.from);
    if (i < 0) throw new ConvexError("That date changed meanwhile. Refresh and try again.");
    dates[i] = { ...dates[i], date: a.to };
    const saved = saveDates(p, me.userId, dates); // its time and everyone's reminders go with it (C-091)
    await ctx.db.patch(p._id, { ...saved, updatedAt: Date.now() });
    await arm(ctx, saved.remindAt, p.remindAt);
    await ctx.scheduler.runAfter(0, internal.calendarSync.pushDates, {});
    return null;
  },
});

// ---------- the Dashboard note for a shoot moved in Google ----------

async function movedShoot(ctx: MutationCtx, shootId: string) {
  const id = ctx.db.normalizeId("shoots", shootId);
  const s = id ? await ctx.db.get(id) : null;
  if (!s?.googleMove) throw new ConvexError("That shoot isn't here any more.");
  return { s, g: s.googleMove };
}
/** Done: the owner told the crew and client themselves (or there was nothing to tell). The confirmation stands. */
export const shootMoveDone = mutation({
  args: { shootId: v.string() },
  handler: async (ctx, { shootId }) => {
    await requireAll(ctx, ["shoots", "production"]);
    const { s, g } = await movedShoot(ctx, shootId);
    if (!g.doneAt) await ctx.db.patch(s._id, { googleMove: { ...g, doneAt: Date.now() } });
    return null;
  },
});
/** Ask the client to confirm again: the same Inbox item and email 30 a move made in the portal sends. Only now is the
 *  client's confirmation cleared and the shoot shown as moved (Heston, Nov 4). */
export const askConfirmAgain = mutation({
  args: { shootId: v.string() },
  handler: async (ctx, { shootId }) => {
    await requireAll(ctx, ["shoots", "production"]);
    const { s, g } = await movedShoot(ctx, shootId);
    if (g.doneAt) return { told: 0 };
    if (g.kept) { await ctx.db.patch(s._id, { googleMove: { ...g, doneAt: Date.now() } }); return { told: 0 }; } // nothing moved
    const p = await (s.projectId ? ctx.db.get(s.projectId) : null);
    if (!p || s.status !== "scheduled") throw new ConvexError("That shoot isn't here any more.");
    const now = Date.now();
    const was = { date: g.was.date, call: g.was.call, location: g.was.location, at: now };
    await ctx.db.patch(s._id, { googleMove: { ...g, doneAt: now, told: true }, moved: was, confirmed: undefined, updatedAt: now, history: [...s.history, { at: now, text: "Asked to confirm again (moved in Google Calendar)" }] });
    return { told: await tell(ctx, p, s, was, now) };
  },
});

/** For home.ts: shoots moved in Google (or a Google change the portal wrote over), not dealt with yet. */
export async function shootMoveNeeds(ctx: QueryCtx) {
  const out = [];
  let peopleOf: Awaited<ReturnType<typeof portalPeopleOf>> | null = null;
  for (const s of await ctx.db.query("shoots").withIndex("by_date", (q) => q.gte("date", addDays(todayCentral(), -1))).collect()) {
    if (!s.googleMove || s.googleMove.doneAt || s.status !== "scheduled") continue;
    const p = await (s.projectId ? ctx.db.get(s.projectId) : null);
    if (!p) continue;
    const sheet = await ctx.db.query("callSheets").withIndex("by_shoot", (q) => q.eq("shootId", s._id)).first();
    out.push({ kind: "shootMoved" as const, at: s.googleMove.at, shootId: s._id, projectId: p._id, project: label(p), date: s.date, call: s.call, wasDate: s.googleMove.was.date, wasCall: s.googleMove.was.call,
      people: p.businessId ? (await (peopleOf ??= await portalPeopleOf(ctx, p.businessId))(p)).length : 0, crew: s.crew.filter((m) => !m.owner).length, sheetId: sheet?.status === "sent" ? sheet._id : null, kept: !!s.googleMove.kept });
  }
  return out;
}

// ---------- Sync now and the cron ----------

export const syncNow = action({
  args: {},
  handler: async (ctx): Promise<{ state: string }> => {
    const me: { businessId: Biz | null } = await ctx.runQuery(internal.users.assertAllowed, { perm: ["shoots", "production"] });
    if (!hasKeys()) throw new ConvexError("Google Calendar isn't set up for the portal yet (the Google sign-in keys go in Convex).");
    if (!me.businessId) throw new ConvexError("Which business this is for isn't clear.");
    return { state: await forBusiness(ctx, me.businessId).runAction(internal.calendarSync.pull, {}) };
  },
});

/** Every business with a Google connection (the cron). Trusted server code: it sees every business, and hands each its
 *  own pull; it's the only function here that runs for no business in particular. */
export const connections = internalQuery({
  args: {},
  handler: async (ctx) => {
    const off = await pausedNow(ctx); // MT4
    return [...new Set((await ctx.db.query("calendars").collect()).filter((c) => !c.disconnectedAt).map((c) => c.businessId).filter((b): b is Biz => !!b && !off.has(b)))];
  },
});
/** Review fix M7: one pull per business, each its own scheduled job (one slow or failing account doesn't hold up the rest). */
export const pullAll = internalAction({
  args: {},
  handler: async (ctx) => {
    if (!hasKeys()) return 0;
    const bizs: Biz[] = await ctx.runQuery(internal.calendarSync.connections, {});
    for (const b of bizs) await ctx.scheduler.runAfter(0, internal.calendarSync.pull, { asBusiness: b });
    return bizs.length;
  },
});

// ---------- pull ----------

export type Slim = {
  id: string; status?: string; summary?: string; location?: string; start?: { date?: string; dateTime?: string }; end?: { date?: string; dateTime?: string };
  attendees?: Array<{ email: string; name?: string; self?: boolean }>; recurring?: boolean; updated?: string; htmlLink?: string; mine?: boolean; canEdit?: boolean;
  priv?: Record<string, string>;
  // Dec 19 calendar round: what the event sheet shows
  description?: string; meet?: string; free?: boolean; visibility?: string; reminders?: number[];
  unanswered?: boolean; // C-123: this account is invited and hasn't said yes, no or maybe
};
export function slim(e: any): Slim {
  return {
    id: String(e.id), status: e.status, summary: typeof e.summary === "string" ? e.summary.slice(0, 200) : undefined, location: typeof e.location === "string" ? e.location.slice(0, 300) : undefined,
    start: e.start ? { date: e.start.date, dateTime: e.start.dateTime } : undefined, end: e.end ? { date: e.end.date, dateTime: e.end.dateTime } : undefined,
    attendees: Array.isArray(e.attendees) ? e.attendees.filter((x: any) => x?.email && !x.resource).slice(0, 60).map((x: any) => ({ email: String(x.email).toLowerCase(), ...(x.displayName ? { name: String(x.displayName).slice(0, 80) } : {}), ...(x.self ? { self: true } : {}) })) : undefined,
    recurring: !!e.recurringEventId, updated: e.updated, htmlLink: typeof e.htmlLink === "string" ? e.htmlLink : undefined,
    mine: !e.organizer || !!e.organizer.self, canEdit: !!e.guestsCanModify,
    priv: e.extendedProperties?.private && typeof e.extendedProperties.private === "object" ? Object.fromEntries(Object.entries(e.extendedProperties.private).filter(([k]) => /^portal/.test(k)).map(([k, x]) => [k, String(x)])) : undefined,
    description: typeof e.description === "string" ? e.description.slice(0, 8000) : undefined, meet: meetOf(e), free: e.transparency === "transparent" || undefined,
    visibility: e.visibility === "public" || e.visibility === "private" ? e.visibility : undefined,
    reminders: e.reminders && e.reminders.useDefault === false && Array.isArray(e.reminders.overrides) ? e.reminders.overrides.map((o: any) => Number(o?.minutes)).filter((m: number) => Number.isInteger(m) && m >= 0 && m <= 40320).slice(0, 5) : undefined,
    unanswered: (Array.isArray(e.attendees) && e.attendees.some((x: any) => x?.self && x.responseStatus === "needsAction")) || undefined,
  };
}

type PageState = { token: string; run: number; timeMin?: string; timeMax?: string };
type ToPull = { id: string; syncToken?: string; page?: PageState };

/** "ok", "partial" (a read isn't finished: it carries on next time), "busy", "disconnected", "failed" or "off". */
export const pull = internalAction({
  args: {},
  handler: async (ctx): Promise<string> => {
    scopedAction(ctx);
    if (!hasKeys()) return "off";
    const c: Doc<"calendars"> | null = await ctx.runQuery(internal.calendar.getConnection, {});
    if (!c) return "off";
    if (c.disconnectedAt) return "disconnected";
    const run: string | null = await ctx.runMutation(internal.calendarSync.lock, {});
    if (!run) return "busy";
    let result = "ok";
    const began = Date.now();
    try {
      const call = await google(ctx);
      // Review fix M2: writes that didn't reach Google (or failed) go first, so a Google change read below meets them there.
      const stuck: Array<Id<"calendarEvents">> = await ctx.runQuery(internal.calendarSync.stuck, {});
      for (const eventId of stuck) await ctx.runAction(internal.calendarSync.push, { eventId });
      const lr = await call("GET", "/users/me/calendarList?maxResults=250");
      if (lr.status !== 200) throw new Error(`calendar list ${lr.status}`);
      const items = (lr.json?.items ?? []).map(listItem);
      const toPull: ToPull[] = await ctx.runMutation(internal.calendarSync.setList, { items });
      for (const cal of toPull) if ((await pullCalendar(ctx, call, cal, began)) === "partial") result = "partial";
      const dates: { n: number; error: string | null } = await ctx.runAction(internal.calendarSync.pushDates, {});
      // Review fix H3: an edit-date error pushDates just recorded stays (it's still true).
      if (!dates.error) await ctx.runMutation(internal.calendar.patchConnection, { clearError: true });
      return result;
    } catch (e) {
      if (e instanceof Disconnected) return (result = "disconnected");
      result = "failed";
      await ctx.runMutation(internal.calendar.patchConnection, { lastError: `Google Calendar didn't sync: ${String((e as Error).message).slice(0, 160)}` });
      return result;
    } finally {
      await ctx.runMutation(internal.calendarSync.unlock, { run, ok: result === "ok" });
    }
  },
});

async function pullCalendar(ctx: { runMutation: any }, call: Google, cal: ToPull, began: number): Promise<"ok" | "partial" | "gone"> {
  let tok = cal.syncToken;
  let saved = cal.page;
  for (let attempt = 0; attempt < 2; attempt++) {
    const full = saved ? !!saved.timeMin : !tok;
    const run = saved?.run ?? Date.now();
    const timeMin = saved?.timeMin ?? (full ? new Date(Date.now() - FULL_BACK_DAYS * 86_400_000).toISOString() : undefined);
    const timeMax = saved?.timeMax ?? (full ? new Date(Date.now() + FULL_AHEAD_DAYS * 86_400_000).toISOString() : undefined);
    let page = saved?.token;
    let restart = false;
    for (let n = 0; n < PAGES; n++) {
      const q = new URLSearchParams({ singleEvents: "true", maxResults: "250" });
      if (full) { q.set("timeMin", timeMin!); q.set("timeMax", timeMax!); } else q.set("syncToken", tok!);
      if (page) q.set("pageToken", page);
      const r = await call("GET", `/calendars/${encodeURIComponent(cal.id)}/events?${q}`);
      // 410: the sync token expired; 400 on a saved page: Google forgot it. Either way: read it in full again.
      if (r.status === 410 || (r.status === 400 && page && saved)) {
        tok = undefined; saved = undefined; restart = true;
        await ctx.runMutation(internal.calendarSync.saveToken, { calendarId: cal.id, began });
        break;
      }
      if (r.status === 404) { await ctx.runMutation(internal.calendarSync.calendarGone, { calendarId: cal.id }); return "gone"; }
      if (r.status !== 200) throw new Error(`events ${r.status}: ${r.json?.error?.message ?? ""}`);
      const items: Slim[] = (r.json?.items ?? []).map(slim);
      await inSteps(items, (some) => ctx.runMutation(internal.calendarSync.apply, { calendarId: cal.id, items: some, run: full ? run : undefined }));
      page = r.json?.nextPageToken;
      if (page) continue;
      if (full) await ctx.runMutation(internal.calendarSync.sweep, { calendarId: cal.id, run });
      await ctx.runMutation(internal.calendarSync.saveToken, { calendarId: cal.id, syncToken: r.json?.nextSyncToken, began });
      return "ok";
    }
    if (!restart) {
      // Review fix M6: the page cap: the next pull carries on from this page (same query, same run), and says "partial".
      await ctx.runMutation(internal.calendarSync.savePage, { calendarId: cal.id, page: { token: page!, run, ...(timeMin ? { timeMin, timeMax } : {}) }, began });
      return "partial";
    }
  }
  return "partial";
}

/** Review fix M4: the lock carries this pull's own token; only the pull holding it lets it go. */
export const lock = internalMutation({
  args: {},
  handler: async (ctx) => {
    bizOf(ctx);
    const c = await conn(ctx);
    if (!c) return null;
    if (c.pullingSince && Date.now() - c.pullingSince < 3 * MIN) return null;
    const run = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    await ctx.db.patch(c._id, { pullingSince: Date.now(), pullRun: run });
    return run;
  },
});
export const unlock = internalMutation({
  args: { run: v.string(), ok: v.boolean() },
  handler: async (ctx, { run, ok }) => {
    bizOf(ctx);
    const c = await conn(ctx);
    if (!c || c.pullRun !== run) return false; // another pull took over (this one ran past 3 minutes): that one's lock stays
    await ctx.db.patch(c._id, { pullingSince: undefined, pullRun: undefined, ...(ok ? { lastSyncedAt: Date.now() } : {}) });
    return true;
  },
});

/** Review fix M2: events whose write to Google failed, or is taking too long. */
export const stuck = internalQuery({
  args: {},
  handler: async (ctx) => {
    const biz = bizOf(ctx);
    const out: Array<Id<"calendarEvents">> = [];
    for (const kind of ["create", "update", "delete"] as const) {
      for (const r of await ctx.db.query("calendarEvents").withIndex("by_biz_pending", (q) => q.eq("businessId", biz).eq("pending", kind)).take(50)) {
        if (r.accountId) continue; // C-058: an added account's writes are retried by its own pull
        if (r.pushError || (r.pendingAt ?? 0) < Date.now() - RETRY_AFTER) out.push(r._id);
      }
    }
    return out.slice(0, 50);
  },
});

/** The account's calendars, merged with what's saved. Returns the ones to pull: shown ones and the picked one. */
export const setList = internalMutation({
  args: { items: v.array(v.object({ id: v.string(), name: v.string(), primary: v.boolean(), writable: v.boolean(), busyOnly: v.optional(v.boolean()) })) },
  handler: async (ctx, { items }) => {
    bizOf(ctx);
    const c = await conn(ctx);
    if (!c) return [];
    const old = new Map((c.list ?? []).map((x) => [x.id, x]));
    const used = new Set((c.list ?? []).map((x) => x.color));
    let next = 0;
    const color = (id: string) => {
      const o = old.get(id);
      if (o) return o.color;
      if (id === c.calendarId && !used.has(0)) { used.add(0); return 0; }
      while (used.has(next)) next++;
      used.add(next);
      return next;
    };
    const list = items.slice(0, 100).map((x) => {
      const o = old.get(x.id);
      // C-083: what's shared changed (full details or busy times only): read it all again (the events themselves didn't change
      // in Google, so a sync token would bring nothing).
      // C-123: and once more for events read before the portal noted unanswered invites.
      if (o && (!!o.busyOnly !== !!x.busyOnly || !o.answers)) { delete o.syncToken; delete o.page; }
      return { id: x.id, name: x.name, primary: x.primary, writable: x.writable, answers: true, ...(x.busyOnly ? { busyOnly: true } : {}), ...(o?.removed ? { removed: true } : {}), ...(o?.parts ? { parts: true } : {}), ...(o?.teamHid ? { teamHid: true } : {}), color: color(x.id), on: o ? o.on : x.id === c.calendarId, ...(o?.syncToken ? { syncToken: o.syncToken } : {}), ...(o?.syncedAt ? { syncedAt: o.syncedAt } : {}), ...(o?.page ? { page: o.page } : {}), ...(o?.shownAt ? { shownAt: o.shownAt } : {}) };
    });
    // Dec 22: a removed one stays removed even while Google leaves it off the list (it would come back as a new calendar).
    for (const o of c.list ?? []) if (o.removed && !list.some((x) => x.id === o.id)) list.push(o as (typeof list)[number]);
    await ctx.db.patch(c._id, { list });
    // A calendar gone from the account: its events go too (in batches).
    for (const o of c.list ?? []) if (!list.some((x) => x.id === o.id)) await ctx.scheduler.runAfter(0, internal.calendarSync.purge, { why: "gone", calendarId: o.id, before: Date.now() });
    return list.filter((x) => isRead(x) || x.id === c.calendarId).map((x) => ({ id: x.id, ...(x.syncToken ? { syncToken: x.syncToken } : {}), ...(x.page ? { page: x.page } : {}) }));
  },
});
/** Dec 22 (review M1, M2): a read that began before its calendar was hidden, removed, or shown again: its events may have
 *  been deleted since, so it saves nothing and the next pull reads the calendar in full. */
function stale(c: Doc<"calendars">, calendarId: string, began?: number) {
  const x = calendarsOf(c).find((y) => y.id === calendarId);
  return !!x && calendarId !== c.calendarId && (!isRead(x) || (began !== undefined && (x.shownAt ?? 0) >= began));
}
/** A finished read: its sync token (none: read it in full next time). Either way the saved page is done with. */
export const saveToken = internalMutation({
  args: { calendarId: v.string(), syncToken: v.optional(v.string()), began: v.optional(v.number()) },
  handler: async (ctx, { calendarId, syncToken, began }) => {
    bizOf(ctx);
    const c = await conn(ctx);
    if (!c?.list || stale(c, calendarId, began)) return;
    await ctx.db.patch(c._id, { list: c.list.map((x) => (x.id === calendarId ? { ...x, syncToken, page: undefined, ...(syncToken ? { syncedAt: Date.now() } : {}) } : x)) });
  },
});
export const savePage = internalMutation({
  args: { calendarId: v.string(), page: v.object({ token: v.string(), run: v.number(), timeMin: v.optional(v.string()), timeMax: v.optional(v.string()) }), began: v.optional(v.number()) },
  handler: async (ctx, { calendarId, page, began }) => {
    bizOf(ctx);
    const c = await conn(ctx);
    if (!c?.list || stale(c, calendarId, began)) return;
    await ctx.db.patch(c._id, { list: c.list.map((x) => (x.id === calendarId ? { ...x, page } : x)) });
  },
});
export const calendarGone = internalMutation({
  args: { calendarId: v.string() },
  handler: async (ctx, { calendarId }) => {
    bizOf(ctx);
    const c = await conn(ctx);
    if (c?.list) await ctx.db.patch(c._id, { list: c.list.filter((x) => x.id !== calendarId || x.id === c.calendarId).map((x) => (x.id === calendarId ? { ...x, syncToken: undefined, page: undefined } : x)) });
    await ctx.scheduler.runAfter(0, internal.calendarSync.purge, { why: "gone", calendarId, before: Date.now() });
  },
});

/** After a full read: what Google no longer has goes (not events made here and still on their way to Google). In
 *  batches (review fix M7). */
export const sweep = internalMutation({
  args: { calendarId: v.string(), run: v.number(), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { calendarId, run, cursor }) => {
    const biz = bizOf(ctx);
    const page = await ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz).eq("calendarId", calendarId)).paginate({ cursor: cursor ?? null, numItems: BATCH });
    for (const r of page.page) {
      if (r.kind !== "google" || r.pending === "create" || (r.seen ?? 0) >= run) continue;
      await ctx.db.delete(r._id);
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.calendarSync.sweep, { calendarId, run, cursor: page.continueCursor });
  },
});

/** Review fix M7: the portal's copies of Google's events, deleted in scheduled batches. "all": every copy (Disconnect,
 *  another account); "hidden" / "gone": one calendar's Google events (a calendar shown again or read again meanwhile
 *  keeps them). Only rows made before `before`, so anything a later connection or read makes stays. */
export const purge = internalMutation({
  args: { why: v.union(v.literal("all"), v.literal("hidden"), v.literal("gone")), before: v.number(), calendarId: v.optional(v.string()), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a) => {
    const biz = bizOf(ctx);
    let removed = false; // Dec 22: a removed calendar keeps nothing, a write stuck for over a day included
    if (a.why !== "all") {
      const c = await conn(ctx);
      const x = c ? calendarsOf(c).find((y) => y.id === a.calendarId) : undefined;
      if (c && (a.calendarId === c.calendarId || (x && !x.removed && (isRead(x) || x.syncToken || x.page)))) return 0;
      removed = !!x?.removed;
    }
    const q = a.calendarId !== undefined
      ? ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz).eq("calendarId", a.calendarId!))
      : ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz));
    const page = await q.paginate({ cursor: a.cursor ?? null, numItems: BATCH });
    let n = 0;
    for (const r of page.page) {
      if (r.accountId || r.createdAt >= a.before || (a.why !== "all" && (r.kind !== "google" || (r.pending && !removed)))) continue; // C-058: added accounts' events aren't the main account's
      await ctx.db.delete(r._id);
      n++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.calendarSync.purge, { ...a, cursor: page.continueCursor });
    return n;
  },
});

/** "shoot" + the shoot id in hex (calendar.eventId), back to the id. */
function shootFromEventId(id: string): string | null {
  const m = /^shoot((?:[0-9a-f]{2})+)$/.exec(id);
  if (!m) return null;
  try { return new TextDecoder().decode(new Uint8Array(m[1].match(/../g)!.map((h) => parseInt(h, 16)))); } catch { return null; }
}
const defaultEnd = (call: string) => { const h = Number(call.slice(0, 2)); return h >= 22 ? "23:59" : `${String(h + 2).padStart(2, "0")}${call.slice(2)}`; };

const slimV = v.object({
  id: v.string(), status: v.optional(v.string()), summary: v.optional(v.string()), location: v.optional(v.string()),
  start: v.optional(v.object({ date: v.optional(v.string()), dateTime: v.optional(v.string()) })), end: v.optional(v.object({ date: v.optional(v.string()), dateTime: v.optional(v.string()) })),
  attendees: v.optional(v.array(v.object({ email: v.string(), name: v.optional(v.string()), self: v.optional(v.boolean()) }))),
  recurring: v.optional(v.boolean()), updated: v.optional(v.string()), htmlLink: v.optional(v.string()), mine: v.optional(v.boolean()), canEdit: v.optional(v.boolean()),
  priv: v.optional(v.record(v.string(), v.string())),
  description: v.optional(v.string()), meet: v.optional(v.string()), free: v.optional(v.boolean()), visibility: v.optional(v.string()), reminders: v.optional(v.array(v.number())), unanswered: v.optional(v.boolean()),
});

/** One page of Google's answer. */
export const apply = internalMutation({
  args: { calendarId: v.string(), items: v.array(slimV), run: v.optional(v.number()) },
  handler: async (ctx, { calendarId, items, run }) => {
    const biz = bizOf(ctx);
    const c = await conn(ctx);
    if (!c) return;
    if (stale(c, calendarId)) return; // hidden or removed while it was being read
    const cal = calendarsOf(c).find((x) => x.id === calendarId);
    const writableCal = cal?.writable ?? true;
    const now = Date.now();
    const meetings = await calendarHasMeetings(ctx, biz, calendarId); // WP Meetings (M2): they move with their events
    for (const it of items) {
      const up = updatedMs(it.updated) || (it.status === "cancelled" ? now : 0); // a deletion may come with only its id
      const row = await byGoogle(ctx, biz, calendarId, it.id);
      // Review fix M4: `seen` only ever goes up (an older, slower read can't mark a row as unseen by a newer one).
      const seen = run && (row?.seen ?? 0) < run ? { seen: run } : {};
      const shootRef = it.priv?.portalShoot ?? (it.status === "cancelled" ? shootFromEventId(it.id) : null);
      if (shootRef) { await applyShoot(ctx, calendarId, it, shootRef, up); continue; }
      if (it.status === "cancelled") {
        if (!row) continue;
        if (row.pending && row.pending !== "delete" && (row.pendingAt ?? 0) > up && up) continue; // edited here after: the write finds it gone
        if (row.zoom && !row.recurring && !row.readOnly) await ctx.scheduler.runAfter(0, internal.calendarSync.dropZoomMeeting, { meetingId: row.zoom.id }); // review M3
        if (meetings) await eventDeleted(ctx, biz, row);
        await ctx.db.delete(row._id); // an edit date comes back with the next pushDates (portal → Google only)
        continue;
      }
      // Review fix M5: an edit date is only adopted when its project is this business's. Another business's (a shared
      // calendar) is shown as a read-only Google event and never written or deleted from here.
      const ownDate = !!it.priv?.portalDate && !!(await ownProject(ctx, it.priv.portalDate));
      if (row?.kind === "date" || (ownDate && !row)) {
        // An edit date: Google's changes don't come back. Changed there → written again as the portal has it.
        if (row) { if (up > row.gUpdated) await ctx.db.patch(row._id, { sig: "", gUpdated: up }); }
        else {
          const span = fromGoogle(it.start, it.end);
          const pid = ctx.db.normalizeId("projects", it.priv!.portalDate);
          await ctx.db.insert("calendarEvents", { kind: "date", calendarId, googleId: it.id, title: it.summary ?? "", date: span?.date ?? "1970-01-01", endDate: span?.endDate ?? "1970-01-01", guests: [], gUpdated: up, sig: "", dateKey: it.priv!.portalDateKey ?? "", ...(pid ? { projectId: pid } : {}), syncedAt: now, createdAt: now });
        }
        continue;
      }
      const foreign = !!it.priv?.portalDate;
      const span = fromGoogle(it.start, it.end);
      if (!span) continue;
      const guests = (it.attendees ?? []).filter((a) => !a.self).map((a) => ({ email: a.email, ...(a.name ? { name: a.name } : {}) }));
      const g = { title: it.summary?.trim() || NO_TITLE, location: it.location?.trim() || undefined, date: span.date, endDate: span.endDate, start: span.start, end: span.end, guests };
      const meta = {
        recurring: it.recurring || undefined, readOnly: foreign || !writableCal || (it.mine === false && !it.canEdit) || undefined, htmlLink: it.htmlLink, gUpdated: up, syncedAt: now, ...seen,
        description: it.description || undefined, meet: it.meet,
        ...(it.priv?.portalZoom && zoomIn(it.description) ? { zoom: { id: it.priv.portalZoom.slice(0, 20), url: zoomIn(it.description)! }, conf: "zoom" as const } : {}), free: it.free, visibility: it.visibility === "public" || it.visibility === "private" ? (it.visibility as "public" | "private") : undefined, reminders: it.reminders, unanswered: it.unanswered,
      };
      if (row) {
        const named = row.title === NO_TITLE && g.title !== NO_TITLE && !row.pending; // C-083: the title is shared now
        const cut = !!cal?.busyOnly && hasDetails(row) && !hasDetails(g) && !row.pending; // it went back to busy times only: the old details go
        if (up <= row.gUpdated && !named && !cut) { // our own write coming back, or nothing new (C-123: but whether the invite is answered is still noted)
          const answer = !!row.unanswered !== !!it.unanswered ? { unanswered: it.unanswered } : {};
          if (Object.keys({ ...seen, ...answer }).length) await ctx.db.patch(row._id, { ...seen, ...answer });
          continue;
        }
        if (row.pending && (row.pendingAt ?? 0) >= up) { await ctx.db.patch(row._id, { ...seen }); continue; } // the portal's later edit wins (its write is on its way)
        // Review fix M2: Google changed it after a portal edit that hasn't reached Google yet. Google wins only where it
        // changed the same things; otherwise its other changes are taken and the portal's edit is written again.
        if (row.pending && row.pending !== "create" && row.base) {
          const theirs = partsChanged(row.base, shapeOf({ ...g, guests }));
          const ours: Part[] = row.pending === "delete" ? ["title", "location", "time", "guests"] : partsChanged(row.base, shapeOf(row));
          if (!theirs.some((x) => ours.includes(x))) {
            const take = {
              ...(theirs.includes("title") ? { title: g.title } : {}), ...(theirs.includes("location") ? { location: g.location } : {}),
              ...(theirs.includes("time") ? { date: g.date, endDate: g.endDate, start: g.start, end: g.end } : {}), ...(theirs.includes("guests") ? { guests } : {}),
            };
            await ctx.db.patch(row._id, { ...take, ...meta, base: defined({ ...shapeOf(g), ...partsOnly(ours, row.base) }) });
            if (meetings && row.pending !== "delete" && theirs.includes("time")) await followEvent(ctx, biz, { ...span, calendarId, googleId: it.id });
            await ctx.scheduler.runAfter(0, internal.calendarSync.push, { eventId: row._id });
            continue;
          }
        }
      }
      if (row) await ctx.db.patch(row._id, { ...g, ...meta, ...(cal?.busyOnly ? { zoom: undefined, conf: undefined } : {}), pending: undefined, pendingAt: undefined, prev: undefined, guestsDirty: undefined, extrasDirty: undefined, confDirty: undefined, pushError: undefined, base: undefined });
      else await ctx.db.insert("calendarEvents", { kind: "google", calendarId, googleId: it.id, ...g, ...meta, createdAt: now });
      if (meetings) await followEvent(ctx, biz, { ...span, calendarId, googleId: it.id });
    }
  },
});
/** The base after a merge: Google's version, except the parts the portal is changing keep their old base. */
function partsOnly(ours: Part[], base: Shape): Partial<Shape> {
  const out: Partial<Shape> = {};
  if (ours.includes("title")) out.title = base.title;
  if (ours.includes("location")) out.location = base.location;
  if (ours.includes("time")) { out.date = base.date; out.endDate = base.endDate; out.start = base.start; out.end = base.end; }
  if (ours.includes("guests")) out.guests = base.guests;
  return out;
}
async function ownProject(ctx: MutationCtx, id: string) {
  const pid = ctx.db.normalizeId("projects", id);
  return pid ? await ctx.db.get(pid) : null; // the business guard: another business's project reads as null
}

type GEvent = { id: string; status?: string; location?: string; start?: { date?: string; dateTime?: string }; end?: { date?: string; dateTime?: string } };
async function applyShoot(ctx: MutationCtx, calendarId: string, it: GEvent, shootRef: string, up: number) {
  const id = ctx.db.normalizeId("shoots", shootRef);
  const s = id ? await ctx.db.get(id) : null;
  // Not (or no longer) this shoot's event, or a copy of its id on another calendar (review fix M3): the portal tidies it.
  if (!s || s.status !== "scheduled" || !s.calendarEvent || s.calendarEvent.id !== it.id || s.calendarEvent.calendarId !== calendarId) return;
  const ev = s.calendarEvent;
  if (ev.updated && up <= ev.updated) return; // the portal's own write coming back
  const now = Date.now();
  const portalNewer = (s.calAt ?? s.createdAt) > up; // review fix H2: only calendar changes count, not a confirmation
  if (it.status === "cancelled") {
    if (portalNewer) return await keepPortal(ctx, s, up, null, now);
    // Deleted in Google: it comes off the calendar (unticked); the shoot itself stays.
    await ctx.db.patch(s._id, { calendar: false, calendarEvent: undefined, updatedAt: now, history: [...s.history, { at: now, text: "Taken off Google Calendar (deleted there)" }] });
    return;
  }
  const span = fromGoogle(it.start, it.end);
  if (!span) return;
  const call = span.start ?? s.call;
  let wrap = span.start ? span.end : s.wrap;
  if (span.start && !s.wrap && wrap === defaultEnd(call)) wrap = undefined; // the end the portal adds when there's no wrap
  if (wrap && wrap <= call) wrap = undefined;
  const location = it.location?.trim() ? it.location.trim().slice(0, 200) : s.location;
  const record = { ...ev, calendarId, updated: up, at: ev.at ?? now };
  const moved = span.date !== s.date || call !== s.call || location !== s.location; // a new place counts as a move (Heston, Nov 4)
  if (!moved && (wrap ?? null) === (s.wrap ?? null)) { await ctx.db.patch(s._id, { calendarEvent: record }); return; }
  if (portalNewer) return await keepPortal(ctx, s, up, { date: span.date, call, ...(wrap ? { wrap } : {}), location }, now);
  // Review fix L3: moved straight back in Google while a drag's email 30 is still held: that's the drag taken back.
  const u = s.dragUndo;
  if (u && now - u.at < SHOOT_MAIL_DELAY) {
    const w = u.was as DragWas;
    if (span.date === w.date && call === w.call && location === s.location) {
      await ctx.db.patch(s._id, {
        date: span.date, call, wrap, calendarEvent: record, moved: w.moved ?? undefined, confirmed: w.confirmed ?? undefined, dragUndo: undefined, updatedAt: now,
        history: [...s.history, { at: now, text: "Moved back in Google Calendar" }],
      });
      await dropDragNotes(ctx, s, u.at);
      return;
    }
  }
  // Heston (Nov 4): the shoot moves; the client's confirmation stands and nothing says "moved" to anyone until the
  // owner presses Ask to confirm on the Dashboard note.
  const was = { date: s.date, call: s.call, ...(s.wrap ? { wrap: s.wrap } : {}), location: s.location };
  const open = s.googleMove && !s.googleMove.doneAt && !s.googleMove.kept ? s.googleMove : null;
  await ctx.db.patch(s._id, {
    date: span.date, call, wrap, location, calendarEvent: record, updatedAt: now,
    ...(moved ? { googleMove: { at: now, was: open ? open.was : was } } : {}),
    history: [...s.history, { at: now, text: moved ? `Moved in Google Calendar from ${shortDay(s.date)} ${clock(s.call)}${location !== s.location ? `, ${s.location}` : ""}` : "Wrap changed in Google Calendar" }],
  });
}
/** Review fix H2: the portal changed the shoot after Google's change, so the portal's version is written over Google's
 *  (sendUpdates none: nobody is emailed) and the owner gets a Dashboard note saying what Google had. */
async function keepPortal(ctx: MutationCtx, s: Doc<"shoots">, up: number, theirs: { date: string; call: string; wrap?: string; location: string } | null, now: number) {
  await ctx.db.patch(s._id, {
    calendarEvent: { ...s.calendarEvent!, updated: up },
    googleMove: { at: now, was: theirs ?? { date: s.date, call: s.call, ...(s.wrap ? { wrap: s.wrap } : {}), location: s.location }, kept: true },
    history: [...s.history, { at: now, text: theirs ? `A change made in Google Calendar (${shortDay(theirs.date)} ${clock(theirs.call)}) was put back: the portal's was newer` : "Deleted in Google Calendar, put back: the portal's change was newer" }],
  });
  await queueCalendar(ctx, s._id, "none");
}

// ---------- push ----------

/** C-047: the Meet link in Google's answer, if it has one. */
export function meetOf(e: any): string | undefined {
  const u = (typeof e?.hangoutLink === "string" ? e.hangoutLink : undefined) ?? (Array.isArray(e?.conferenceData?.entryPoints) ? e.conferenceData.entryPoints.find((x: any) => x?.entryPointType === "video")?.uri : undefined);
  return typeof u === "string" && /^https:\/\/meet\.google\.com\//.test(u) ? u.slice(0, 200) : undefined;
}
const ZOOM_LINE = /\n*Join Zoom meeting: \S+\s*$/;
/** The description with the Zoom meeting's link on its last line (an old one taken off first). */
export function withZoom(description: string | undefined, url: string | undefined) {
  const base = (description ?? "").replace(ZOOM_LINE, "");
  return url ? `${base}${base ? "\n\n" : ""}Join Zoom meeting: ${url}` : base;
}
/** The Zoom link written in a description (events read back from Google). */
export const zoomIn = (description?: string) => { const u = /Join Zoom meeting: (\S+)\s*$/.exec(description ?? "")?.[1]; return zoomOk(u) ? u : undefined; }; // review M2: zoom.us itself only
const zoomOk = (u: unknown): u is string => typeof u === "string" && /^https:\/\/([\w-]+\.)*zoom\.us\/\S+$/.test(u) && u.length <= 300;
/** What zoomFor did: the meeting the event should carry now; touched: the event's Zoom changed or is Zoom's; error:
 *  Zoom couldn't be reached (review L5: the Google write still goes, with this as its error). */
type ZoomNow = { id?: string; url?: string; touched: boolean; error?: string };
/** Makes, moves or takes off the event's Zoom meeting, as its row says. */
async function zoomFor(ctx: Pick<ActionCtx, "runQuery" | "runMutation">, row: Row): Promise<ZoomNow> {
  const keep = row.conf === "zoom" && row.pending !== "delete";
  const own = !row.recurring && !row.readOnly; // an occurrence's meeting is the series's; a read-only event's isn't ours
  if (!keep) {
    if (!row.zoom) return { touched: false };
    if (own) {
      try { const z = await zoom(ctx); const d = await z("DELETE", `/meetings/${encodeURIComponent(row.zoom.id)}`); if (d.status >= 300 && d.status !== 404) throw new Error(`Zoom didn't delete the meeting (${d.status}).`); }
      catch (e) { if (!(e instanceof ZoomGone)) throw e; } // disconnected: the meeting stays on that Zoom account
    }
    await ctx.runMutation(internal.calendarSync.setZoom, { eventId: row._id });
    return { touched: true };
  }
  let z: ZoomCall;
  try { z = await zoom(ctx); }
  catch (e) { if (e instanceof ZoomGone) return { id: row.zoom?.id, url: row.zoom?.url, touched: true, error: "Zoom is disconnected. Reconnect Zoom in Settings › Calendar." }; throw e; }
  const when = meetingTime(row);
  if (!row.zoom) {
    // Review L7: one push makes the meeting; another one for the same event waits for it.
    for (let i = 0; i < 10; i++) {
      const c: { zoom?: { id: string; url: string }; mine?: boolean } = await ctx.runMutation(internal.calendarSync.startZoom, { eventId: row._id });
      if (c.zoom) return { ...c.zoom, touched: true };
      if (c.mine) break;
      await new Promise((r) => setTimeout(r, 1000));
      if (i === 9) throw new Error("Zoom is still making the meeting. Try again in a minute.");
    }
    const m = await z("POST", "/users/me/meetings", when);
    if (m.status >= 300 || !zoomOk(m.json?.join_url) || m.json?.id === undefined || !/^\d{1,20}$/.test(String(m.json.id))) {
      await ctx.runMutation(internal.calendarSync.setZoom, { eventId: row._id, keep: true });
      throw new Error(`Zoom didn't make the meeting (${m.status}).`);
    }
    const made = { id: String(m.json.id), url: m.json.join_url as string };
    await ctx.runMutation(internal.calendarSync.setZoom, { eventId: row._id, zoom: made });
    return { ...made, touched: true };
  }
  if (row.pending === "update" && own) {
    const m = await z("PATCH", `/meetings/${encodeURIComponent(row.zoom.id)}`, when);
    if (m.status === 404) { await ctx.runMutation(internal.calendarSync.setZoom, { eventId: row._id }); return await zoomFor(ctx, { ...row, zoom: undefined }); } // deleted in Zoom: a new one
    if (m.status >= 300) throw new Error(`Zoom didn't move the meeting (${m.status}).`);
  }
  return { ...row.zoom, touched: true };
}
/** Review L7: whether this push makes the meeting (mine), or it's made already (zoom), or another push is making it. */
export const startZoom = internalMutation({
  args: { eventId: v.id("calendarEvents") },
  handler: async (ctx, { eventId }): Promise<{ zoom?: { id: string; url: string }; mine?: boolean }> => {
    bizOf(ctx);
    const r = await ctx.db.get(eventId);
    if (!r) return { mine: false };
    if (r.zoom) return { zoom: r.zoom };
    if ((r.zoomMaking ?? 0) > Date.now() - 30_000) return {};
    await ctx.db.patch(r._id, { zoomMaking: Date.now() });
    return { mine: true };
  },
});
/** Review M3: a meeting whose event was deleted in Google goes too. */
export const dropZoomMeeting = internalAction({
  args: { meetingId: v.string() },
  handler: async (ctx, { meetingId }) => {
    scopedAction(ctx);
    try { const z = await zoom(ctx); await z("DELETE", `/meetings/${encodeURIComponent(meetingId)}`); } catch { /* disconnected or gone: nothing to do */ }
  },
});
export const setZoom = internalMutation({
  args: { eventId: v.id("calendarEvents"), zoom: v.optional(v.object({ id: v.string(), url: v.string() })), keep: v.optional(v.boolean()) },
  handler: async (ctx, { eventId, zoom: z, keep }) => { bizOf(ctx); const r = await ctx.db.get(eventId); if (r) await ctx.db.patch(r._id, { ...(keep ? {} : { zoom: z }), zoomMaking: undefined }); },
});

export const rowFor = internalQuery({ args: { eventId: v.id("calendarEvents") }, handler: async (ctx, { eventId }) => { bizOf(ctx); return await ctx.db.get(eventId); } });

export const push = internalAction({
  args: { eventId: v.id("calendarEvents") },
  handler: async (ctx, { eventId }): Promise<string> => {
    scopedAction(ctx);
    let r: Row | null = await ctx.runQuery(internal.calendarSync.rowFor, { eventId });
    if (!r || !r.pending || r.accountId) return "nothing"; // C-058: an added account's event is written by calendarAccounts.push
    const c: Doc<"calendars"> | null = await ctx.runQuery(internal.calendar.getConnection, {});
    if (!hasKeys() || !c || c.disconnectedAt) { await ctx.runMutation(internal.calendarSync.pushFailed, { eventId, pendingAt: r.pendingAt ?? 0, error: "Google Calendar is disconnected." }); return "disconnected"; }
    try {
      // An id Google would refuse (made before review fix H3) gets a new one before it's ever sent.
      if (r.pending === "create" && !ID_OK.test(r.googleId)) r = (await ctx.runMutation(internal.calendarSync.renewId, { eventId })) ?? r;
      const row = r;
      const call = await google(ctx);
      const confSend = !!row.confDirty && (row.conf === "meet" || !!row.meet); // a Meet asked for, or one to take off
      const path = (id?: string) => `/calendars/${encodeURIComponent(row.calendarId)}/events${id ? `/${encodeURIComponent(id)}` : ""}?sendUpdates=${row.sendUpdates ?? "none"}${confSend ? "&conferenceDataVersion=1" : ""}`;
      // C-047: the Zoom meeting first (made, moved with the event, or taken off), so its link can go in the description.
      const zr = await zoomFor(ctx, row);
      if (row.pending === "delete") {
        const d = await call("DELETE", path(row.googleId));
        if (d.status >= 300 && d.status !== 404 && d.status !== 410) throw new Error(`${d.status}: ${d.json?.error?.message ?? ""}`);
        await ctx.runMutation(internal.calendarSync.gone, { eventId });
        return "deleted";
      }
      const body: Record<string, unknown> = { summary: row.title, location: row.location ?? "", ...toGoogle(row), status: "confirmed" };
      if (row.guestsDirty || row.pending === "create") body.attendees = row.guests.map((g) => ({ email: g.email }));
      // The event sheet's settings (Dec 19), sent when made or changed in the portal; Google's own stay otherwise.
      // Review L6: the Zoom line is only touched on events whose Zoom the portal keeps.
      if (row.pending === "create" || row.extrasDirty || row.confDirty) body.description = zr.touched ? withZoom(row.description, zr.url) : row.description ?? "";
      if (row.pending === "create" || row.extrasDirty) {
        body.reminders = row.reminders ? { useDefault: false, overrides: row.reminders.map((minutes) => ({ method: "popup", minutes })) } : { useDefault: true };
        body.transparency = row.free ? "transparent" : "opaque";
        body.visibility = row.visibility ?? "default";
        if (!row.recurring && (row.rrule || row.pending !== "create")) body.recurrence = row.rrule ? [`RRULE:${row.rrule}`] : [];
      }
      if (confSend) body.conferenceData = row.conf === "meet" ? { createRequest: { requestId: `meet-${row.googleId}-${row.pendingAt ?? 0}`.slice(0, 60), conferenceSolutionKey: { type: "hangoutsMeet" } } } : null;
      if (row.pending === "create") {
        const priv: Record<string, string> = { portalEvent: "1" };
        if (row.shootId) priv.portalLinkShoot = String(row.shootId);
        if (row.projectId) priv.portalLinkProject = String(row.projectId);
        body.extendedProperties = { private: priv };
      }
      // Review M3: the meeting's id rides on the event, so a copy read back later (a reconnect) still knows its meeting.
      if (zr.touched && (row.confDirty || row.pending === "create")) body.extendedProperties = { private: { ...((body.extendedProperties as { private?: object } | undefined)?.private ?? {}), portalZoom: zr.id ?? "" } };
      let w = row.pending === "create" ? await call("POST", path(), { ...body, id: row.googleId }) : await call("PATCH", path(row.googleId), body);
      if (w.status === 409) w = await call("PATCH", path(row.googleId), body); // a retried create: it's there already
      if (row.pending !== "create" && (w.status === 404 || w.status === 410)) { await ctx.runMutation(internal.calendarSync.gone, { eventId }); return "gone"; } // deleted in Google first
      if (w.status >= 300 || !w.json?.id) throw new Error(`${w.status}: ${w.json?.error?.message ?? w.text.slice(0, 120)}`);
      await ctx.runMutation(internal.calendarSync.pushed, { eventId, pendingAt: row.pendingAt ?? 0, updated: updatedMs(w.json.updated) || Date.now(), htmlLink: typeof w.json.htmlLink === "string" ? w.json.htmlLink : undefined, meet: meetOf(w.json) ?? (row.conf === "meet" ? undefined : ""), ...(zr.error && !zr.url ? {} : { confSent: row.conf ?? "none" }), ...(zr.error ? { note: zr.error } : {}) });
      return "written";
    } catch (e) {
      await ctx.runMutation(internal.calendarSync.pushFailed, { eventId, pendingAt: r.pendingAt ?? 0, error: e instanceof Disconnected ? "Google Calendar is disconnected." : e instanceof ZoomGone ? "Zoom is disconnected. Reconnect Zoom in Settings › Calendar." : String((e as Error).message).slice(0, 200) });
      return "failed";
    }
  },
});
export const renewId = internalMutation({
  args: { eventId: v.id("calendarEvents") },
  handler: async (ctx, { eventId }) => {
    const biz = bizOf(ctx);
    const r = await ctx.db.get(eventId);
    if (!r || r.pending !== "create" || ID_OK.test(r.googleId)) return r;
    const googleId = newEventId();
    await ctx.db.patch(r._id, { googleId });
    await eventRenamed(ctx, biz, r, googleId);
    return await ctx.db.get(eventId);
  },
});
export const pushed = internalMutation({
  args: { eventId: v.id("calendarEvents"), pendingAt: v.number(), updated: v.number(), htmlLink: v.optional(v.string()), meet: v.optional(v.string()), confSent: v.optional(v.string()), note: v.optional(v.string()) },
  handler: async (ctx, a) => {
    bizOf(ctx);
    const r = await ctx.db.get(a.eventId);
    if (!r) return;
    const same = (r.pendingAt ?? 0) === a.pendingAt; // nothing newer waiting (a newer edit has its own push queued)
    // C-047: the Meet link Google made ("" = it's gone); conferencing sent as it stands now needn't go again.
    const conf = { ...(a.meet !== undefined ? { meet: a.meet || undefined } : {}), ...(a.confSent !== undefined && (r.conf ?? "none") === a.confSent ? { confDirty: undefined } : {}) };
    // A new repeating event: Google sends back its occurrences, one row each; this row (the series) makes way for them.
    if (same && r.pending === "create" && r.rrule) {
      await ctx.db.delete(r._id);
      await ctx.scheduler.runAfter(0, internal.calendarSync.pull, {});
      return;
    }
    await ctx.db.patch(r._id, { gUpdated: Math.max(r.gUpdated, a.updated), syncedAt: Date.now(), pushError: a.note, ...conf, ...(a.htmlLink ? { htmlLink: a.htmlLink } : {}), ...(same ? { pending: undefined, pendingAt: undefined, guestsDirty: undefined, extrasDirty: undefined, base: undefined } : r.pending === "create" ? { pending: "update" as const, base: undefined } : {}) }); // (what Google has isn't known here: a later Google change simply wins)
  },
});
export const pushFailed = internalMutation({
  args: { eventId: v.id("calendarEvents"), pendingAt: v.number(), error: v.string() },
  handler: async (ctx, a) => {
    bizOf(ctx);
    const r = await ctx.db.get(a.eventId);
    if (r && (r.pendingAt ?? 0) === a.pendingAt) await ctx.db.patch(r._id, { pushError: a.error });
  },
});
/** Google has just deleted it, or says it isn't there any more. */
export const gone = internalMutation({
  args: { eventId: v.id("calendarEvents") },
  handler: async (ctx, { eventId }) => {
    const biz = bizOf(ctx);
    const r = await ctx.db.get(eventId);
    if (!r) return;
    if (r.kind === "google") await eventDeleted(ctx, biz, r);
    await ctx.db.delete(eventId);
  },
});

// ---------- edit dates → Google (all day, portal → Google only) ----------

/** What should be on the picked calendar, against what the portal wrote before. This business's projects and rows only. */
export const datesPlan = internalQuery({
  args: {},
  handler: async (ctx) => {
    const biz = bizOf(ctx);
    const c = await conn(ctx);
    if (!c?.calendarId || c.disconnectedAt) return null;
    const calendarId = c.calendarId;
    const from = addDays(todayCentral(), -30);
    const wanted = new Map<string, { googleId: string; projectId: Id<"projects">; dateKey: string; title: string; date: string; sig: string }>();
    const exists = new Set<string>();
    for (const p of await ctx.db.query("projects").collect()) {
      for (const d of dateEntries(p)) {
        exists.add(d.googleId);
        if (d.date < from) continue;
        wanted.set(d.googleId, { googleId: d.googleId, projectId: p._id, dateKey: d.dateKey, title: d.title, date: d.date, sig: dateSig(calendarId, d.title, d.date) });
      }
    }
    const upserts: Array<{ googleId: string; projectId: Id<"projects">; dateKey: string; title: string; date: string; sig: string; oldCalendarId?: string }> = [];
    const deletes: Array<{ rowId: Id<"calendarEvents">; googleId: string; calendarId: string }> = [];
    const have = new Set<string>();
    for (const r of await ctx.db.query("calendarEvents").withIndex("by_biz_kind", (q) => q.eq("businessId", biz).eq("kind", "date")).collect()) {
      const w = wanted.get(r.googleId);
      if (w && !have.has(r.googleId)) {
        have.add(r.googleId);
        if (r.sig !== w.sig || r.calendarId !== calendarId) upserts.push({ ...w, ...(r.calendarId !== calendarId ? { oldCalendarId: r.calendarId } : {}) });
        if (r.calendarId !== calendarId) deletes.push({ rowId: r._id, googleId: r.googleId, calendarId: r.calendarId });
        continue;
      }
      // Not wanted: a date removed (or a project gone). One that has only gone by stays on the calendar.
      if (exists.has(r.googleId) && r.date < from && r.calendarId === calendarId) continue;
      deletes.push({ rowId: r._id, googleId: r.googleId, calendarId: r.calendarId });
    }
    for (const [id, w] of wanted) if (!have.has(id)) upserts.push(w);
    return { calendarId, upserts, deletes };
  },
});

/** Returns how many it wrote, and the error it recorded (null when everything went). */
export const pushDates = internalAction({
  args: {},
  handler: async (ctx): Promise<{ n: number; error: string | null }> => {
    scopedAction(ctx);
    if (!hasKeys()) return { n: 0, error: null };
    const plan: { calendarId: string; upserts: Array<{ googleId: string; projectId: Id<"projects">; dateKey: string; title: string; date: string; sig: string }>; deletes: Array<{ rowId: Id<"calendarEvents">; googleId: string; calendarId: string }> } | null = await ctx.runQuery(internal.calendarSync.datesPlan, {});
    if (!plan || (!plan.upserts.length && !plan.deletes.length)) return { n: 0, error: null };
    let n = 0;
    try {
      const call = await google(ctx);
      for (const d of plan.deletes) {
        const r = await call("DELETE", `/calendars/${encodeURIComponent(d.calendarId)}/events/${encodeURIComponent(d.googleId)}?sendUpdates=none`);
        // 400: an id Google never took (made before review fix H3), so there's nothing there to delete.
        if (r.status >= 300 && r.status !== 400 && r.status !== 404 && r.status !== 410) throw new Error(`delete ${r.status}`);
        await ctx.runMutation(internal.calendarSync.gone, { eventId: d.rowId });
        n++;
      }
      for (const u of plan.upserts.slice(0, 200)) {
        const path = (id?: string) => `/calendars/${encodeURIComponent(plan.calendarId)}/events${id ? `/${encodeURIComponent(id)}` : ""}?sendUpdates=none`;
        const body = {
          summary: u.title, ...toGoogle({ date: u.date, endDate: u.date }), transparency: "transparent", status: "confirmed",
          description: "An edit date from Wrangler Portal. Change it in the portal: changes made here are put back.",
          extendedProperties: { private: { portalDate: String(u.projectId), portalDateKey: u.dateKey } },
        };
        let r = await call("PATCH", path(u.googleId), body);
        if (r.status === 404 || r.status === 410) r = await call("POST", path(), { ...body, id: u.googleId });
        if (r.status === 409) r = await call("PATCH", path(u.googleId), body);
        if (r.status >= 300 || !r.json?.id) throw new Error(`${r.status}: ${r.json?.error?.message ?? ""}`);
        await ctx.runMutation(internal.calendarSync.datePushed, { calendarId: plan.calendarId, googleId: u.googleId, projectId: u.projectId, dateKey: u.dateKey, title: u.title, date: u.date, sig: u.sig, updated: updatedMs(r.json.updated) || Date.now(), htmlLink: typeof r.json.htmlLink === "string" ? r.json.htmlLink : undefined });
        n++;
      }
      return { n, error: null };
    } catch (e) {
      if (e instanceof Disconnected) return { n, error: "disconnected" };
      const error = `An edit date didn't reach your calendar: ${String((e as Error).message).slice(0, 160)}`;
      await ctx.runMutation(internal.calendar.patchConnection, { lastError: error });
      return { n, error };
    }
  },
});
export const datePushed = internalMutation({
  args: { calendarId: v.string(), googleId: v.string(), projectId: v.id("projects"), dateKey: v.string(), title: v.string(), date: v.string(), sig: v.string(), updated: v.number(), htmlLink: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const biz = bizOf(ctx);
    const now = Date.now();
    const fields = { kind: "date" as const, calendarId: a.calendarId, googleId: a.googleId, projectId: a.projectId, dateKey: a.dateKey, title: a.title, date: a.date, endDate: a.date, guests: [], gUpdated: a.updated, sig: a.sig, syncedAt: now, ...(a.htmlLink ? { htmlLink: a.htmlLink } : {}) };
    const row = await byGoogle(ctx, biz, a.calendarId, a.googleId);
    if (row) await ctx.db.patch(row._id, fields);
    else await ctx.db.insert("calendarEvents", { ...fields, createdAt: now });
  },
});
