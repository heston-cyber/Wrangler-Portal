// WP Meetings (M2; Heston, Dec 22: "Approve, meetings visible to the team"): the Meetings page in Manager.
// A meeting is the team's (everyone with the Meetings switch) unless it's private (its author only: not the owner, not the
// team). It keeps its own title, time and people, and may be tied to a calendar event, which then keeps its time
// (lib/meetingLink.ts). Clients, vendors and guests never see one.
//
// Where the privacy lives, as in workNotes.ts: every read goes through `meetingFor` (one meeting), or an index or search
// that already says whose meetings it wants. A private one someone else wrote answers exactly like one that doesn't exist.
// A calendar event is read only through `eventFor`: the calendars the caller sees on the Calendar page, by its rules, so
// starting a meeting never hands over an event (or its details) the caller couldn't open there.
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll, type Me } from "./lib/access";
import { businessInScope } from "./lib/business";
import { audit } from "./lib/audit";
import { dropPictureLinks } from "./lib/links";
import { deleteFile } from "./lib/fileOwners";
import { DAY, attachArgs, cans, fileTaken, filesKept, filesShown, filesWithout, filesWithoutGone, has, inlineIds, linksOf, namesOf, pickList, relink, who, type Can } from "./lib/noteShared";
import { MAX_NOTE_SEARCH, MAX_NOTE_TITLE, cleanBody, snippetOf, tidyName, whole } from "./lib/noteBody";
import { heldBack, spanError, type Span } from "./lib/gcal";
import { todayCentral } from "./lib/bookings";
import { meetingsOf, onAccount } from "./lib/meetingLink";
import { createEvent, listedOf, zoomIn } from "./calendarSync";
import { sees } from "./calendarAccounts";
import { calKey } from "./lib/gcal";
import { nextOrder } from "./work";

type Ctx = QueryCtx | MutationCtx;
type Meeting = Doc<"meetings">;
type Row = Doc<"calendarEvents">;
type Person = { name: string; email?: string };
export const PAGE = 200;
const FOUND_MAX = 30;
const MAX_PEOPLE = 60;
const GONE = "That meeting isn't here any more.";
const NO_EVENT = "That event isn't here any more.";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CALENDAR = ["shoots", "production"] as const;

// ---------- the page a meeting starts with ----------

const HEADINGS = ["Agenda", "Notes", "Decisions", "Action items"];
const heading = (text: string) => ({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text }] });
export const STARTER = JSON.stringify({ type: "doc", content: [
  heading("Agenda"), { type: "paragraph" }, heading("Notes"), { type: "paragraph" }, heading("Decisions"), { type: "paragraph" },
  heading("Action items"), { type: "taskList", content: [{ type: "taskItem", attrs: { checked: false }, content: [{ type: "paragraph" }] }] },
] });
/** The line under a meeting in the list: its words, without the four headings it starts with. */
const lineOf = (text: string) => snippetOf(text.split("\n").filter((l) => !HEADINGS.includes(l)).join("\n"));

// ---------- who may open what ----------

export const mayOpenMeeting = (me: Me, m: Meeting) => !m.private || m.authorId === me.userId;
/** One meeting, or null: gone, another business's (the guard), or someone else's private one, all the same answer. */
export async function meetingFor(ctx: Ctx, me: Me, meetingId: string): Promise<Meeting | null> {
  const id = ctx.db.normalizeId("meetings", meetingId);
  const m = id ? await ctx.db.get(id) : null;
  return m && mayOpenMeeting(me, m) ? m : null;
}
async function mustOpen(ctx: Ctx, me: Me, meetingId: string): Promise<Meeting> {
  const m = await meetingFor(ctx, me, meetingId);
  if (!m) throw new ConvexError(GONE);
  return m;
}
const bodyOf = (ctx: Ctx, m: Meeting) => ctx.db.query("meetingBodies").withIndex("by_meeting", (q) => q.eq("meetingId", m._id)).unique();

type Seen = { row: Row; held: boolean; own: boolean; calendar: string };
/** The event, if the caller sees it on the Calendar page (its switches, and a calendar that's shown to them). `held`: the
 *  calendar shares only that it's busy. `own`: it's on an account only the caller sees. */
async function seenBy(ctx: Ctx, me: Me, row: Row | null): Promise<Seen | null> {
  if (!row || row.kind !== "google" || row.pending === "delete") return null;
  try { await requireAll(ctx, [...CALENDAR]); } catch { return null; }
  if (row.accountId) {
    const a = await ctx.db.get(row.accountId);
    if (!a || a.disconnectedAt || !sees(a, me)) return null;
    const cal = a.list.find((x) => calKey(a._id, x.id) === row.calendarId && x.on && !x.removed);
    return cal ? { row, held: heldBack(row, !!cal.busyOnly), own: !a.team, calendar: cal.ownName ?? cal.name } : null;
  }
  const c = await ctx.db.query("calendars").first();
  const cal = c && !c.disconnectedAt ? listedOf(c).find((x) => x.id === row.calendarId && x.on) : null;
  return cal ? { row, held: heldBack(row, !!cal.busyOnly), own: false, calendar: cal.name } : null;
}
async function eventFor(ctx: Ctx, me: Me, eventId: string): Promise<Seen | null> {
  const id = ctx.db.normalizeId("calendarEvents", eventId);
  return await seenBy(ctx, me, id ? await ctx.db.get(id) : null);
}
/** The portal's own copy of a meeting's event, if it has one now. */
async function rowOf(ctx: Ctx, m: Meeting): Promise<Row | null> {
  if (!m.event || m.event.removedAt || !m.businessId) return null;
  const { calendarId, googleId } = m.event;
  const r = await ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", m.businessId).eq("calendarId", calendarId).eq("googleId", googleId)).first();
  return r && r.pending !== "delete" ? r : null;
}

// ---------- reading ----------

async function rowsOf(ctx: Ctx, me: Me, meetings: Meeting[], can: Can) {
  const names = await namesOf(ctx, meetings, can);
  return meetings.map((m) => ({
    _id: m._id, title: m.title, snippet: m.snippet, private: m.private, mine: m.authorId === me.userId, by: m.authorName, updatedAt: m.updatedAt,
    date: m.date, endDate: m.endDate, start: m.start ?? null, end: m.end ?? null, people: m.people,
    files: (m.files ?? []).filter((f) => !f.inline).length, onCalendar: !!m.event && !m.event.removedAt, eventRemoved: !!m.event?.removedAt, ...names(m),
  }));
}
const when = (m: Meeting) => `${m.date} ${m.start ?? ""}`;
const soonest = (a: Meeting, b: Meeting) => when(a).localeCompare(when(b)) || a.createdAt - b.createdAt;

/** The Meetings page: what's coming (soonest first; one that's still running counts), then what's been (latest first). */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireAll(ctx, "meetings");
    const biz = businessInScope(ctx), today = todayCentral();
    if (!biz) return { today, upcoming: [], past: [], more: false };
    const meetings = () => ctx.db.query("meetings");
    const [teamNext, ownNext, teamPast, ownPast] = [
      await meetings().withIndex("by_team", (q) => q.eq("businessId", biz).eq("private", false).gte("date", today)).order("asc").take(PAGE),
      await meetings().withIndex("by_author", (q) => q.eq("businessId", biz).eq("private", true).eq("authorId", me.userId).gte("date", today)).order("asc").take(PAGE),
      await meetings().withIndex("by_team", (q) => q.eq("businessId", biz).eq("private", false).lt("date", today)).order("desc").take(PAGE),
      await meetings().withIndex("by_author", (q) => q.eq("businessId", biz).eq("private", true).eq("authorId", me.userId).lt("date", today)).order("desc").take(PAGE),
    ];
    const before = [...teamPast, ...ownPast];
    const upcoming = [...before.filter((m) => m.endDate >= today), ...teamNext, ...ownNext].sort(soonest);
    const past = before.filter((m) => m.endDate < today).sort((a, b) => soonest(b, a));
    const can = await cans(ctx);
    return {
      today, upcoming: await rowsOf(ctx, me, upcoming.slice(0, PAGE), can), past: await rowsOf(ctx, me, past.slice(0, PAGE), can),
      more: [teamNext, ownNext, teamPast, ownPast].some((x) => x.length === PAGE) || upcoming.length > PAGE || past.length > PAGE,
    };
  },
});

/** Words in a meeting's title or page. The business, and whose meetings, are part of the search itself. */
export const search = query({
  args: { text: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "meetings");
    const biz = businessInScope(ctx), text = a.text.trim().slice(0, 200);
    if (!biz || !text) return [];
    const team = await ctx.db.query("meetingBodies").withSearchIndex("words", (q) => q.search("text", text).eq("businessId", biz).eq("private", false)).take(FOUND_MAX);
    const own = await ctx.db.query("meetingBodies").withSearchIndex("words", (q) => q.search("text", text).eq("businessId", biz).eq("private", true).eq("authorId", me.userId)).take(FOUND_MAX);
    const found: Meeting[] = [];
    for (const b of [...team, ...own]) { const m = await meetingFor(ctx, me, b.meetingId); if (m) found.push(m); }
    return await rowsOf(ctx, me, found.sort((x, y) => soonest(y, x)), await cans(ctx));
  },
});

/** A client's or project's Meetings: the ones linked to it. Needs that page's own switch too. */
export const linked = query({
  args: { clientId: v.optional(v.string()), projectId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "meetings");
    await requireAll(ctx, a.projectId ? "projects" : "clients");
    const pid = a.projectId ? ctx.db.normalizeId("projects", a.projectId) : null;
    const cid = !a.projectId && a.clientId ? ctx.db.normalizeId("clients", a.clientId) : null;
    if (!pid && !cid) return [];
    const meetings = ctx.db.query("meetings");
    const from = (priv: boolean) => (pid
      ? priv ? meetings.withIndex("by_project_author", (q) => q.eq("projectId", pid).eq("private", true).eq("authorId", me.userId)) : meetings.withIndex("by_project", (q) => q.eq("projectId", pid).eq("private", false))
      : priv ? meetings.withIndex("by_client_author", (q) => q.eq("clientId", cid!).eq("private", true).eq("authorId", me.userId)) : meetings.withIndex("by_client", (q) => q.eq("clientId", cid!).eq("private", false))
    ).order("desc").take(PAGE);
    const rows = [...(await from(false)), ...(await from(true))].filter((m) => mayOpenMeeting(me, m)).sort((x, y) => soonest(y, x));
    return await rowsOf(ctx, me, rows, await cans(ctx));
  },
});

/** The meeting itself. null when it's gone or isn't theirs to open. */
export const get = query({
  args: { meetingId: v.string() },
  handler: async (ctx, { meetingId }) => {
    const me = await requireAll(ctx, "meetings");
    const m = await meetingFor(ctx, me, meetingId);
    if (!m) return null;
    const can = await cans(ctx);
    const row = await rowOf(ctx, m), seen = await seenBy(ctx, me, row);
    const join = seen && !seen.held ? row!.zoom?.url ?? row!.meet ?? zoomIn(row!.description) ?? null : null;
    const tasks = can.projects ? (await ctx.db.query("tasks").withIndex("by_meeting", (q) => q.eq("meetingId", m._id)).take(200)).map((t) => ({ _id: t._id, title: t.title, done: t.status === "done" })) : [];
    let calendars = true;
    try { await requireAll(ctx, [...CALENDAR]); } catch { calendars = false; }
    return {
      ...(await rowsOf(ctx, me, [m], can))[0]!, body: (await bodyOf(ctx, m))?.body ?? STARTER, rev: m.rev, fileList: await filesShown(ctx, m.files), tasks,
      createdAt: m.createdAt, editedBy: m.editedBy ?? null, canMakeTask: can.projects, canClient: can.clients, canProject: can.projects, canCalendar: calendars,
      canDelete: m.authorId === me.userId || !me.team,
      // The time is the event's while the portal has the event: it's changed there. Its links and calendar, only for someone who sees it.
      timeFromEvent: !!row, event: seen ? { _id: row!._id, calendar: seen.calendar, join, zoom: !!join && join !== row!.meet, url: seen.held ? null : row!.htmlLink ?? null, saving: !!row!.pending } : null,
    };
  },
});

/** For an event on the calendar: the meeting its notes are in, if there's one the caller may open. */
export const forEvent = query({
  args: { eventId: v.string() },
  handler: async (ctx, { eventId }): Promise<{ meetingId: Id<"meetings"> | null } | null> => {
    const me = await requireAll(ctx, "meetings");
    const biz = businessInScope(ctx), e = await eventFor(ctx, me, eventId);
    if (!biz || !e) return null;
    return { meetingId: (await meetingsOf(ctx, biz, e.row)).find((m) => mayOpenMeeting(me, m))?._id ?? null };
  },
});

export const choices = query({ args: {}, handler: async (ctx) => { await requireAll(ctx, "meetings"); return await pickList(ctx); } });

// ---------- writing ----------

const spanArgs = { date: v.string(), endDate: v.optional(v.string()), start: v.optional(v.string()), end: v.optional(v.string()) };
const personV = v.object({ name: v.string(), email: v.optional(v.string()) });
const calendarV = v.object({ calendarId: v.optional(v.string()), conference: v.optional(v.union(v.literal("meet"), v.literal("zoom"), v.literal("none"))), invite: v.boolean() });

function cleanSpan(a: { date: string; endDate?: string; start?: string; end?: string }): Span {
  const s: Span = { date: a.date, endDate: a.endDate || a.date, ...(a.start ? { start: a.start, end: a.end } : {}) };
  const err = spanError(s);
  if (err) throw new ConvexError(err.replace("Keep an event", "Keep a meeting"));
  return s;
}
const or = <T,>(f: () => T): T | null => { try { return f(); } catch { return null; } };
const samePerson = (a: Person, b: Person) => (a.email || b.email ? a.email === b.email : a.name.toLowerCase() === b.name.toLowerCase());
/** Names and email addresses, each person once. Someone typed as an address alone is named by it. */
function cleanPeople(list: Person[]): Person[] {
  const out: Person[] = [];
  if (list.length > MAX_PEOPLE * 2) throw new ConvexError(`Up to ${MAX_PEOPLE} people.`);
  for (const p of list) {
    const typed = tidyName(p.name, 120), email = (p.email ?? (EMAIL.test(typed) ? typed : "")).trim().toLowerCase();
    if (email && (!EMAIL.test(email) || email.length > 200)) throw new ConvexError(`“${tidyName(email, 80)}” isn't an email address.`);
    const name = typed || email;
    const one = { name, ...(email ? { email } : {}) };
    if (name && !out.some((x) => samePerson(x, one))) out.push(one);
  }
  if (out.length > MAX_PEOPLE) throw new ConvexError(`Up to ${MAX_PEOPLE} people.`);
  return out;
}

async function insert(ctx: MutationCtx, me: Me, m: { title: string; private: boolean; people: Person[]; clientId?: Id<"clients">; projectId?: Id<"projects">; event?: Meeting["event"] } & Span, words = { body: STARTER, text: HEADINGS.join("\n") }) {
  const now = Date.now();
  const id = await ctx.db.insert("meetings", { authorId: me.userId, authorName: who(me), snippet: lineOf(words.text), rev: 1, createdAt: now, updatedAt: now, ...m });
  await ctx.db.insert("meetingBodies", { meetingId: id, authorId: me.userId, private: m.private, body: words.body, text: whole(`${m.title}\n${words.text}`, MAX_NOTE_SEARCH) });
  return id;
}
/** A calendar event for the meeting, made as the Calendar page makes one: its switches, its calendars, its rules. The
 *  people are invited (Google emails them) only when that was asked for. */
async function putOnCalendar(ctx: MutationCtx, m: { title: string; people: Person[]; projectId?: Id<"projects"> } & Span, c: { calendarId?: string; conference?: "meet" | "zoom" | "none"; invite: boolean }): Promise<NonNullable<Meeting["event"]>> {
  const id = await createEvent(ctx, {
    title: m.title || "Meeting", date: m.date, endDate: m.endDate, ...(m.start ? { start: m.start, end: m.end } : {}), ...(m.projectId ? { projectId: m.projectId } : {}),
    guests: c.invite ? m.people.flatMap((p) => (p.email ? [p.email] : [])) : [], ...(c.calendarId ? { calendarId: c.calendarId } : {}), ...(c.conference && c.conference !== "none" ? { conference: c.conference } : {}),
  });
  const row = (await ctx.db.get(id))!;
  return { calendarId: row.calendarId, googleId: row.googleId };
}

/** New meetings are the team's unless made private. */
export const create = mutation({
  args: { title: v.string(), ...spanArgs, people: v.array(personV), clientId: v.optional(v.string()), projectId: v.optional(v.string()), private: v.optional(v.boolean()), calendar: v.optional(calendarV), body: v.optional(v.string()), keep: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "meetings");
    // Words to start with ("Keep mine as a new meeting"), in the same step, so words that can't be kept leave nothing behind.
    const words = a.body === undefined ? undefined : cleanBody(a.body, new Set());
    const title = tidyName(a.title, MAX_NOTE_TITLE);
    if (!title) throw new ConvexError("Give the meeting a title.");
    // `keep`: words that would be lost otherwise. Its time, people and links come from a meeting (an event's time can be one a
    // meeting made here can't have), so what can't come along is left out instead of refusing the words.
    const m = a.keep && words
      ? { title, ...(or(() => cleanSpan(a)) ?? or(() => cleanSpan({ date: a.date })) ?? { date: todayCentral(), endDate: todayCentral() }), people: or(() => cleanPeople(a.people)) ?? [], ...(await linksOf(ctx, a).catch(() => ({}))) }
      : { title, ...cleanSpan(a), people: cleanPeople(a.people), ...(await linksOf(ctx, a)) };
    const event = a.calendar ? await putOnCalendar(ctx, m, a.calendar) : undefined;
    return await insert(ctx, me, { ...m, private: !!a.private, ...(event ? { event } : {}) }, words && { body: words.body, text: words.text });
  },
});

/** "Start meeting notes" on a calendar event: the meeting it already has, or a new one with its title, time and people. */
export const startFrom = mutation({
  args: { eventId: v.string() },
  handler: async (ctx, { eventId }) => {
    const me = await requireAll(ctx, "meetings");
    const biz = businessInScope(ctx), e = await eventFor(ctx, me, eventId);
    if (!biz || !e) throw new ConvexError(NO_EVENT);
    const r = e.row;
    const has1 = (await meetingsOf(ctx, biz, r)).find((m) => mayOpenMeeting(me, m));
    if (has1) return has1._id;
    // The whole series, just made: the calendar's own copies of its dates haven't come back yet, and each gets its own meeting.
    if (r.rrule && !r.recurring) throw new ConvexError("This repeating event is still being saved. Try again in a minute.");
    const can = await cans(ctx);
    const shoot = r.shootId ? await ctx.db.get(r.shootId) : null;
    const pid = r.projectId ?? shoot?.projectId, project = !e.held && can.projects && pid ? await ctx.db.get(pid) : null;
    const client = project?.clientId && can.clients ? await ctx.db.get(project.clientId) : null;
    return await insert(ctx, me, {
      title: e.held ? "Busy" : tidyName(r.title, MAX_NOTE_TITLE), date: r.date, endDate: r.endDate, ...(r.start ? { start: r.start, end: r.end } : {}),
      people: e.held ? [] : r.guests.slice(0, MAX_PEOPLE).map((g) => ({ name: tidyName(g.name || g.email, 120), email: g.email })),
      // On a calendar only they see, or an event marked private: it starts private, so nothing of it reaches the team by itself.
      private: e.own || e.held || r.visibility === "private",
      ...(project ? { projectId: project._id } : {}), ...(client ? { clientId: client._id } : {}), event: { calendarId: r.calendarId, googleId: r.googleId },
    });
  },
});

/** "Add to calendar" on a meeting that isn't on one (or whose event was removed). */
export const addEvent = mutation({
  args: { meetingId: v.string(), calendar: calendarV },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "meetings");
    const m = await mustOpen(ctx, me, a.meetingId);
    if (m.event && !m.event.removedAt) throw new ConvexError("This meeting is already on a calendar.");
    const projectId = m.projectId && (await has(ctx, "projects")) ? m.projectId : undefined;
    const event = await putOnCalendar(ctx, { title: m.title, people: m.people, date: m.date, endDate: m.endDate, start: m.start, end: m.end, projectId }, a.calendar);
    await ctx.db.patch(m._id, { event, updatedAt: Date.now() });
    return null;
  },
});

/** The title and the words, saved as they're typed. As a note's save: an older copy never overwrites a newer one. */
export const save = mutation({
  args: { meetingId: v.string(), rev: v.number(), title: v.string(), body: v.string() },
  handler: async (ctx, a): Promise<{ rev: number; conflict: boolean }> => {
    const me = await requireAll(ctx, "meetings");
    const m = await mustOpen(ctx, me, a.meetingId);
    if (m.rev !== a.rev) return { rev: m.rev, conflict: true };
    const title = tidyName(a.title, MAX_NOTE_TITLE), c = cleanBody(a.body, inlineIds(m.files)), rev = m.rev + 1;
    const files = await filesKept(ctx, m.files, c.images, m.businessId ?? null, (fileId) => ctx.scheduler.runAfter(DAY + 60_000, internal.meetings.dropGone, { meetingId: m._id, fileId }));
    await ctx.db.patch(m._id, { title, snippet: lineOf(c.text), files, rev, updatedAt: Date.now(), ...(m.authorId === me.userId ? { editedBy: undefined, editedById: undefined } : { editedBy: who(me), editedById: me.userId }) });
    const b = await bodyOf(ctx, m), text = whole(`${title}\n${c.text}`, MAX_NOTE_SEARCH);
    if (b) await ctx.db.patch(b._id, { body: c.body, text });
    else await ctx.db.insert("meetingBodies", { meetingId: m._id, authorId: m.authorId, private: m.private, body: c.body, text });
    return { rev, conflict: false };
  },
});

export const dropGone = internalMutation({
  args: { meetingId: v.id("meetings"), fileId: v.string() },
  handler: async (ctx, a) => {
    const m = await ctx.db.get(a.meetingId), p = await filesWithoutGone(ctx, m, a.fileId);
    if (m && p) await ctx.db.patch(m._id, p);
    return null;
  },
});

/** When, who was there, the client and project it's on, and who sees it (the author's choice alone). */
export const update = mutation({
  args: {
    meetingId: v.string(), when: v.optional(v.object(spanArgs)),
    // People one change at a time, so two people (or two quick clicks) never undo each other.
    addPeople: v.optional(v.array(personV)), dropPerson: v.optional(personV),
    offCalendar: v.optional(v.literal(true)), // stop following its event; the event stays where it is
    clientId: v.optional(v.union(v.string(), v.null())), projectId: v.optional(v.union(v.string(), v.null())), private: v.optional(v.boolean()),
  },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "meetings");
    const m = await mustOpen(ctx, me, a.meetingId);
    const p: Partial<Meeting> = { ...(await relink(ctx, m, a)) };
    if (a.when) {
      if (!a.offCalendar && (await rowOf(ctx, m))) throw new ConvexError("This meeting is on the calendar. Change its time on the event, and the meeting moves with it.");
      const s = cleanSpan(a.when);
      Object.assign(p, { date: s.date, endDate: s.endDate, start: s.start, end: s.end });
    }
    if (a.dropPerson || a.addPeople) { const gone = a.dropPerson; p.people = cleanPeople([...m.people.filter((x) => !gone || !samePerson(x, gone)), ...(a.addPeople ?? [])]); }
    if (a.offCalendar) p.event = undefined;
    if (a.private !== undefined && a.private !== m.private) {
      if (m.authorId !== me.userId) throw new ConvexError("Only the person who wrote it can change who sees it.");
      p.private = a.private;
      const b = await bodyOf(ctx, m);
      if (b) await ctx.db.patch(b._id, { private: a.private });
    }
    await ctx.db.patch(m._id, p);
    return null;
  },
});

/** An added calendar account was removed, or its person stopped showing it to the team: meetings on it stand alone from here
 *  (their time stays). Its person's own meetings keep following it while it's still theirs. */
export const leaveAccount = internalMutation({
  args: { accountId: v.id("calendarAccounts"), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { accountId, cursor }) => {
    const biz = businessInScope(ctx), a = await ctx.db.get(accountId);
    if (!biz || a?.team) return null; // shown to the team again meanwhile
    const page = await onAccount(ctx, biz, accountId, cursor ?? null);
    for (const m of page.page) if (!a || m.authorId !== a.addedBy) await ctx.db.patch(m._id, { event: undefined });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.meetings.leaveAccount, { accountId, cursor: page.continueCursor });
    return null;
  },
});

/** Your own meetings, or any of the team's for the business's owner. The calendar's event stays, and so do its tasks. */
export const remove = mutation({
  args: { meetingId: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "meetings");
    const m = await meetingFor(ctx, me, a.meetingId);
    if (!m) return null;
    if (m.authorId !== me.userId && me.team) throw new ConvexError("Only the person who wrote it, or the owner, can delete it.");
    await clearMeeting(ctx, m);
    if (!m.private) await audit(ctx, { kind: "deleted", text: `deleted the meeting ${m.title || "Untitled"}`, where: "Meetings" });
    return null;
  },
});
/** A meeting and everything that goes with it (also when its author's account is deleted: accountDeletion.ts). */
export async function clearMeeting(ctx: MutationCtx, m: Meeting) {
  for (const t of await ctx.db.query("tasks").withIndex("by_meeting", (q) => q.eq("meetingId", m._id)).collect()) await ctx.db.patch(t._id, { meetingId: undefined });
  for (const f of m.files ?? []) await deleteFile(ctx, f.storageId, m.businessId ?? null);
  for (const b of await ctx.db.query("meetingBodies").withIndex("by_meeting", (q) => q.eq("meetingId", m._id)).collect()) await ctx.db.delete(b._id);
  await dropPictureLinks(ctx, "meeting", m._id); // C-153
  await ctx.db.delete(m._id);
}

/** An action item made into a Manager task, as a note's checkbox line is (workNotes.makeTask). */
export const makeTask = mutation({
  args: { meetingId: v.string(), text: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "meetings");
    await requireAll(ctx, "projects");
    const m = await mustOpen(ctx, me, a.meetingId);
    const title = tidyName(a.text, 300);
    if (!title) throw new ConvexError("Write the line first, then make it a task.");
    const same = (await ctx.db.query("tasks").withIndex("by_meeting", (q) => q.eq("meetingId", m._id)).take(200)).find((t) => t.title === title && t.status !== "done");
    if (same) return same._id;
    const project = m.projectId ? await ctx.db.get(m.projectId) : null;
    const client = !project && m.clientId && (await has(ctx, "clients")) ? await ctx.db.get(m.clientId) : null;
    const now = Date.now();
    return await ctx.db.insert("tasks", {
      title, status: "todo", priority: "none", audience: "team", meetingId: m._id, ...(project ? { projectId: project._id } : client ? { clientId: client._id } : {}),
      order: await nextOrder(ctx), createdBy: who(me), createdAt: now, updatedAt: now,
    });
  },
});

// ---------- files ----------

export const attachUrl = mutation({
  args: { meetingId: v.string() },
  handler: async (ctx, a) => { await mustOpen(ctx, await requireAll(ctx, "meetings"), a.meetingId); return await ctx.storage.generateUploadUrl(); },
});
export const attach = mutation({
  args: { meetingId: v.string(), ...attachArgs },
  handler: async (ctx, a): Promise<{ id: string; url: string | null } | { error: string }> => {
    const me = await requireAll(ctx, "meetings");
    const m = await mustOpen(ctx, me, a.meetingId);
    const r = await fileTaken(ctx, me, m, a, "meeting");
    if ("error" in r) return r;
    await ctx.db.patch(m._id, { files: [...(m.files ?? []), r.file], updatedAt: Date.now() });
    return { id: r.file.id, url: r.url };
  },
});
export const detach = mutation({
  args: { meetingId: v.string(), fileId: v.string() },
  handler: async (ctx, a) => {
    const m = await mustOpen(ctx, await requireAll(ctx, "meetings"), a.meetingId);
    const f = (m.files ?? []).find((x) => x.id === a.fileId && !x.inline);
    if (f) await ctx.db.patch(m._id, { ...(await filesWithout(ctx, m, f)), updatedAt: Date.now() });
    return null;
  },
});
