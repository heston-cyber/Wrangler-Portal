// WP Meetings (M2, Dec 22; "WP - M2 Meetings Plan", M2-T1..T10). The server side: what a meeting keeps, who sees it, its
// link to a calendar event, tasks from action items, and that a private one is its author's alone. Google isn't called:
// the calendar's rows are put in as a read of Google leaves them, and changed through calendarSync's own steps.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { internal } from "../convex/_generated/api";
import { world as base } from "./payHarness";
import { PERMS, SUGGESTED, LOCKED_OFF, type Perm } from "../convex/lib/perms";
import { ACTIONS } from "../convex/lib/siteActions";
import { todayCentral } from "../convex/lib/bookings";
import { addDays } from "../convex/lib/gcal";
import { seriesDay } from "../convex/lib/meetingLink";

const api = anyApi;
const MAIN = "wrangler@group.calendar.google.com", HIDDEN = "hidden@group.calendar.google.com";
const day = (n: number) => addDays(todayCentral(), n);
beforeEach(() => { process.env.GOOGLE_CLIENT_ID = "gid"; process.env.GOOGLE_CLIENT_SECRET = "gsecret"; vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 })); }); // nothing real is called
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET; });

const cal = (id: string, o: Record<string, unknown> = {}) => ({ id, name: id.split("@")[0]!, color: 0, on: true, writable: true, ...o });
async function world() {
  const w = await base();
  const more = await w.t.run(async (ctx) => {
    const B = (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "other")).unique())!._id;
    await ctx.db.insert("calendars", { businessId: w.A, email: "heston@wranglerproductions.com", refreshToken: "rt", calendarId: MAIN, calendarName: "Wrangler", inviteVendors: false, inviteClient: false, connectedAt: 0, list: [cal(MAIN, { primary: true }), cal(HIDDEN, { on: false, primary: false })] } as never);
    return { B };
  });
  return { ...w, ...more };
}
type W = Awaited<ReturnType<typeof world>>;
async function teamUser(w: W, email: string, on: Perm[], role: "producer" | "editor" | "bookkeeper" = "producer", biz?: Id<"businesses">) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: biz ?? w.A, email, userId: u, role: "team", teamRole: role, perms: Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])), createdAt: 1 });
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return Object.assign(w.t.withIdentity({ subject: sub }), { uid: sub.split("|")[0] as Id<"users"> });
}
/** An event as a read of Google leaves it. */
const event = (w: W, o: Record<string, unknown> = {}) => w.t.run(async (ctx) => await ctx.db.insert("calendarEvents", {
  businessId: w.A, kind: "google", calendarId: MAIN, googleId: "ev1", title: "Kickoff call", date: day(3), endDate: day(3), start: "10:00", end: "11:00",
  guests: [{ email: "maya@harbor.example", name: "Maya Brooks" }, { email: "sam@x.example" }], gUpdated: 1, syncedAt: 0, createdAt: 0, ...o,
} as never)) as Promise<Id<"calendarEvents">>;
const google = (d: string, start: string, end: string) => ({ start: { dateTime: `${d}T${start}:00-06:00` }, end: { dateTime: `${d}T${end}:00-06:00` } });
const read = (w: W, items: unknown[], calendarId = MAIN) => w.t.mutation(internal.calendarSync.apply, { asBusiness: w.A, calendarId, items } as never);
const later = () => new Date(Date.now() + 60_000).toISOString();
const meet = (who: any, title: string, o: Record<string, unknown> = {}) => who.mutation(api.meetings.create, { title, date: day(3), start: "10:00", end: "11:00", people: [], ...o }) as Promise<string>;
const get = (who: any, meetingId: string) => who.query(api.meetings.get, { meetingId }) as Promise<any>;
const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]) => JSON.stringify({ type: "doc", content });
const titles = (l: any[]) => l.map((m) => m.title);
const upload = (w: W) => w.t.run(async (ctx) => await ctx.storage.store(new Blob(["x"], { type: "text/plain" })));

describe("WP Meetings (M2)", () => {
  test("M2-T1 made, written, renamed, moved and deleted; upcoming is soonest first, past is latest first; one still running is upcoming", async () => {
    const w = await world();
    const id = await meet(w.heston, "  Kick  off ", { people: [{ name: "Maya", email: "MAYA@harbor.example" }, { name: "maya@harbor.example" }, { name: "Jo" }, { name: "jo" }, { name: "new@x.example" }] });
    let m = await get(w.heston, id);
    expect(m).toMatchObject({ title: "Kick off", private: false, mine: true, by: "Heston", rev: 1, snippet: "", date: day(3), start: "10:00", end: "11:00", onCalendar: false, timeFromEvent: false,
      people: [{ name: "Maya", email: "maya@harbor.example" }, { name: "Jo" }, { name: "new@x.example", email: "new@x.example" }] });
    expect(JSON.parse(m.body).content.filter((x: any) => x.type === "heading").map((x: any) => x.content[0].text)).toEqual(["Agenda", "Notes", "Decisions", "Action items"]);
    // The words, without the headings it starts with; an older copy never wins.
    const body = doc({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Notes" }] }, p("Budget is fine"));
    expect(await w.heston.mutation(api.meetings.save, { meetingId: id, rev: 1, title: "Kickoff", body })).toEqual({ rev: 2, conflict: false });
    expect(await w.heston.mutation(api.meetings.save, { meetingId: id, rev: 1, title: "Old", body: doc(p("old")) })).toEqual({ rev: 2, conflict: true });
    expect(await get(w.heston, id)).toMatchObject({ title: "Kickoff", snippet: "Budget is fine" });
    await w.heston.mutation(api.meetings.update, { meetingId: id, when: { date: day(1) } });
    expect(await get(w.heston, id)).toMatchObject({ date: day(1), endDate: day(1), start: null, end: null });
    for (const bad of [{ date: "nope" }, { date: day(2), endDate: day(1) }, { date: day(1), start: "11:00", end: "10:00" }]) await expect(w.heston.mutation(api.meetings.update, { meetingId: id, when: bad })).rejects.toThrow();
    await expect(meet(w.heston, " ")).rejects.toThrow(/title/);
    await expect(meet(w.heston, "x", { people: [{ name: "A", email: "nope" }] })).rejects.toThrow(/isn't an email/);

    await meet(w.heston, "Later today", { date: day(0), start: "23:00", end: "23:30" });
    await meet(w.heston, "Retreat", { date: day(-2), endDate: day(1), start: undefined, end: undefined });
    await meet(w.heston, "Last week", { date: day(-7) }); await meet(w.heston, "Yesterday", { date: day(-1) }); await meet(w.heston, "Mine alone", { date: day(2), private: true });
    const l = await w.heston.query(api.meetings.list, {});
    expect(titles(l.upcoming)).toEqual(["Retreat", "Later today", "Kickoff", "Mine alone"]);
    expect(titles(l.past)).toEqual(["Yesterday", "Last week"]);
    expect(l.more).toBe(false);
    await w.heston.mutation(api.meetings.remove, { meetingId: id });
    expect(await get(w.heston, id)).toBeNull();
    expect((await w.t.run(async (ctx) => await ctx.db.query("meetingBodies").collect())).length).toBe(5);
  });

  test("M2-T2 notes from an event carry its title, time, people and project; asked again, it opens the same ones; another person gets the team's", async () => {
    const w = await world();
    const e = await event(w, { projectId: w.p, meet: "https://meet.google.com/abc", htmlLink: "https://calendar.google.com/e" });
    expect(await w.heston.query(api.meetings.forEvent, { eventId: e })).toEqual({ meetingId: null });
    const id = await w.heston.mutation(api.meetings.startFrom, { eventId: e });
    expect(await get(w.heston, id)).toMatchObject({ title: "Kickoff call", date: day(3), start: "10:00", end: "11:00", private: false, timeFromEvent: true, onCalendar: true,
      people: [{ name: "Maya Brooks", email: "maya@harbor.example" }, { name: "sam@x.example", email: "sam@x.example" }], project: { _id: w.p }, client: { _id: w.harbor },
      event: { _id: e, join: "https://meet.google.com/abc", url: "https://calendar.google.com/e" } });
    expect(await w.heston.mutation(api.meetings.startFrom, { eventId: e })).toBe(id);
    const pat = await teamUser(w, "pat@x.example", ["meetings", "production", "shoots"]);
    expect(await pat.mutation(api.meetings.startFrom, { eventId: e })).toBe(id);
    expect(await pat.query(api.meetings.forEvent, { eventId: e })).toEqual({ meetingId: id });
    // Without Projects or Clients, what the event is linked to isn't told; without the calendar's switches, the event isn't.
    expect(await get(pat, id)).toMatchObject({ project: null, client: null });
    const noCal = await teamUser(w, "nocal@x.example", ["meetings"]);
    expect(await get(noCal, id)).toMatchObject({ title: "Kickoff call", event: null, canCalendar: false });
    expect(await noCal.query(api.meetings.forEvent, { eventId: e })).toBeNull();
    await expect(noCal.mutation(api.meetings.startFrom, { eventId: e })).rejects.toThrow(/isn't here any more/);
    await expect(meet(noCal, "x", { calendar: { invite: false } })).rejects.toThrow(/Not allowed/);
    // A series still being saved has no dates of its own yet.
    const s = await event(w, { googleId: "series", rrule: "RRULE:FREQ=WEEKLY", pending: "create" });
    await expect(w.heston.mutation(api.meetings.startFrom, { eventId: s })).rejects.toThrow(/still being saved/);
  });

  test("M2-T3 the meeting moves with its event, in Google or here, and back on Undo; its own time can't be changed while it's on one", async () => {
    const w = await world();
    const e = await event(w), id = await w.heston.mutation(api.meetings.startFrom, { eventId: e });
    await read(w, [{ id: "ev1", summary: "Renamed there", ...google(day(5), "14:00", "15:00"), updated: later() }]);
    expect(await get(w.heston, id)).toMatchObject({ title: "Kickoff call", date: day(5), start: "14:00", end: "15:00" }); // its own title stays
    await w.heston.mutation(api.calendarSync.move, { eventId: e, date: day(6), endDate: day(6), start: "09:00", end: "10:00", notify: false });
    expect(await get(w.heston, id)).toMatchObject({ date: day(6), start: "09:00" });
    await w.heston.mutation(api.calendarSync.undoMove, { eventId: e });
    expect(await get(w.heston, id)).toMatchObject({ date: day(5), start: "14:00" });
    await expect(w.heston.mutation(api.meetings.update, { meetingId: id, when: { date: day(1) } })).rejects.toThrow(/on the event/);
    // A full read that drops and remakes the calendar's copy, or a disconnect, leaves the meeting tied to the same event.
    await w.t.run(async (ctx) => { await ctx.db.delete(e); });
    expect(await get(w.heston, id)).toMatchObject({ date: day(5), onCalendar: true, eventRemoved: false, event: null, timeFromEvent: false });
    await read(w, [{ id: "ev1", summary: "x", ...google(day(8), "08:00", "09:00"), updated: later() }]);
    expect(await get(w.heston, id)).toMatchObject({ date: day(8), start: "08:00", timeFromEvent: true });
  });

  test("M2-T4 the event deleted, here or in Google: the meeting and its words stay and say so; it can go on a calendar again", async () => {
    const w = await world();
    const e = await event(w), id = await w.heston.mutation(api.meetings.startFrom, { eventId: e });
    await w.heston.mutation(api.meetings.save, { meetingId: id, rev: 1, title: "Kickoff", body: doc(p("kept")) });
    await w.heston.mutation(api.calendarSync.remove, { eventId: e });
    expect(await get(w.heston, id)).toMatchObject({ eventRemoved: true, onCalendar: false, event: null, timeFromEvent: false, snippet: "kept", date: day(3) });
    await w.heston.mutation(api.meetings.update, { meetingId: id, when: { date: day(4), start: "10:00", end: "10:30" } });
    await w.heston.mutation(api.meetings.addEvent, { meetingId: id, calendar: { invite: false } });
    const m = await get(w.heston, id);
    expect(m).toMatchObject({ eventRemoved: false, onCalendar: true, timeFromEvent: true, event: { saving: true } });
    expect(await w.t.run(async (ctx) => await ctx.db.get(m.event._id))).toMatchObject({ title: "Kickoff", date: day(4), start: "10:00", calendarId: MAIN, guests: [], sendUpdates: "none" });
    await expect(w.heston.mutation(api.meetings.addEvent, { meetingId: id, calendar: { invite: false } })).rejects.toThrow(/already on a calendar/);

    const e2 = await event(w, { googleId: "ev2" }), id2 = await w.heston.mutation(api.meetings.startFrom, { eventId: e2 });
    await read(w, [{ id: "ev2", status: "cancelled", updated: later() }]);
    expect(await get(w.heston, id2)).toMatchObject({ eventRemoved: true });
    // Deleting a meeting leaves its event alone.
    const e3 = await event(w, { googleId: "ev3" }), id3 = await w.heston.mutation(api.meetings.startFrom, { eventId: e3 });
    await w.heston.mutation(api.meetings.remove, { meetingId: id3 });
    expect(await w.t.run(async (ctx) => (await ctx.db.get(e3))?.pending ?? "still")).toBe("still");
  });

  test("M2-T5 each date of a repeating event has its own meeting; the series moved to another hour takes them along", async () => {
    expect(["abc_20301203T160000Z", "abc_20301203", "abc", "u1#2030-12-03T09:00", "u1", "abc_R20301201T160000_20301203T160000Z"].map((x) => seriesDay(x)?.days ?? null))
      .toEqual([["abc_20301203"], ["abc_20301203"], null, ["u1#2030-12-03"], null, ["abc_R20301201T160000_20301203", "abc_20301203"]]);
    const w = await world();
    const ymd = (d: string) => d.replaceAll("-", ""), one = `ser_${ymd(day(3))}T160000Z`, two = `ser_${ymd(day(10))}T160000Z`;
    const a = await event(w, { googleId: one, recurring: true }), b = await event(w, { googleId: two, recurring: true, date: day(10), endDate: day(10) });
    const ma = await w.heston.mutation(api.meetings.startFrom, { eventId: a }), mb = await w.heston.mutation(api.meetings.startFrom, { eventId: b });
    expect(ma).not.toBe(mb);
    const na = `ser_${ymd(day(3))}T200000Z`;
    // Google sends the old dates as cancelled and the new ones as new events, in either order.
    for (const items of [[{ id: one, status: "cancelled" }, { id: na, summary: "S", recurring: true, ...google(day(3), "14:00", "15:00"), updated: later() }]]) await read(w, items);
    expect(await get(w.heston, ma)).toMatchObject({ start: "14:00", eventRemoved: false, timeFromEvent: true });
    const nb = `ser_${ymd(day(10))}T200000Z`;
    await read(w, [{ id: nb, summary: "S", recurring: true, ...google(day(10), "14:00", "15:00"), updated: later() }, { id: two, status: "cancelled" }]);
    expect(await get(w.heston, mb)).toMatchObject({ date: day(10), start: "14:00", eventRemoved: false, timeFromEvent: true });
    // One date really taken out: only its meeting says so.
    await read(w, [{ id: na, status: "cancelled", updated: later() }]);
    expect(await get(w.heston, ma)).toMatchObject({ eventRemoved: true }); expect(await get(w.heston, mb)).toMatchObject({ eventRemoved: false });
  });

  test("M2-T6 a new meeting put on a calendar: guests are asked only when that's ticked; the meeting's own calendar rules are the Calendar page's", async () => {
    const w = await world();
    const people = [{ name: "Maya", email: "maya@harbor.example" }, { name: "Jo" }];
    const quiet = await get(w.heston, await meet(w.heston, "Quiet", { people, calendar: { invite: false } }));
    const loud = await get(w.heston, await meet(w.heston, "Loud", { people, calendar: { invite: true, conference: "meet" }, projectId: w.p }));
    const row = (m: any) => w.t.run(async (ctx) => await ctx.db.get(m.event._id)) as Promise<any>;
    expect(await row(quiet)).toMatchObject({ guests: [], sendUpdates: "none", title: "Quiet", start: "10:00" });
    expect(await row(loud)).toMatchObject({ guests: [{ email: "maya@harbor.example" }], sendUpdates: "all", conf: "meet", projectId: w.p });
    await expect(meet(w.heston, "x", { calendar: { calendarId: "someone@else.example", invite: false } })).rejects.toThrow(/can't add events/);
    expect(titles((await w.heston.query(api.meetings.list, {})).upcoming)).toEqual(["Quiet", "Loud"]); // the refused one left nothing
  });

  test("M2-T7 an event the caller can't see, or only sees as busy, gives nothing away; one from their own account starts private", async () => {
    const w = await world();
    const pat = await teamUser(w, "pat@x.example", ["meetings", "production", "shoots"]);
    const acct = (o: Record<string, unknown>, l: Record<string, unknown> = {}) => w.t.run(async (ctx) => {
      const a = await ctx.db.insert("calendarAccounts", { businessId: w.A, provider: "google", email: "p@x.example", addedBy: pat.uid, team: false, list: [], connectedAt: 0, ...o } as never);
      await ctx.db.patch(a, { list: [cal("home", l)] } as never);
      return a;
    });
    const own = await acct({}), e = await event(w, { accountId: own, calendarId: `acct:${own}:home`, googleId: "p1", title: "Doctor" });
    const id = await pat.mutation(api.meetings.startFrom, { eventId: e });
    expect(await get(pat, id)).toMatchObject({ title: "Doctor", private: true });
    // Someone else's own account, a hidden calendar, a disconnected account: as if the event weren't there.
    const off = await acct({ disconnectedAt: 5 }), hidden = await event(w, { calendarId: HIDDEN, googleId: "h1" });
    const gone = await event(w, { accountId: off, calendarId: `acct:${off}:home`, googleId: "p2" });
    for (const [who, x] of [[w.heston, e], [w.heston, hidden], [pat, gone], [w.boss, hidden]] as const) {
      expect(await who.query(api.meetings.forEvent, { eventId: x })).toBeNull();
      await expect(who.mutation(api.meetings.startFrom, { eventId: x })).rejects.toThrow(/isn't here any more/);
    }
    // Only busy times are shared: the time, and nothing of what an older copy still says.
    const busy = await acct({ team: true }, { busyOnly: true });
    const b = await event(w, { accountId: busy, calendarId: `acct:${busy}:home`, googleId: "p3", title: "Busy", guests: [] });
    const mb = await get(pat, await pat.mutation(api.meetings.startFrom, { eventId: b }));
    expect(mb).toMatchObject({ title: "Busy", people: [], private: true, start: "10:00", event: { join: null, url: null } });
    // An event its owner marked private starts private too.
    const v = await event(w, { googleId: "v1", visibility: "private" });
    expect(await get(w.heston, await w.heston.mutation(api.meetings.startFrom, { eventId: v }))).toMatchObject({ private: true });
    // A private meeting on a shared event isn't told to anyone else: they get one of their own.
    const other = await pat.mutation(api.meetings.startFrom, { eventId: v });
    expect((await w.heston.query(api.meetings.forEvent, { eventId: v })).meetingId).not.toBe(other);
  });

  test("M2-T8 a private meeting is its author's alone, by any door; the team's needs the Meetings switch; another business sees none", async () => {
    const w = await world();
    const all: Perm[] = ["meetings", "projects", "clients"];
    const pat = await teamUser(w, "pat@x.example", all), sue = await teamUser(w, "sue@x.example", all);
    const without = await teamUser(w, "without@x.example", PERMS.filter((x) => x !== "meetings")), editor = await teamUser(w, "ed@x.example", [...PERMS], "editor");
    const other = await teamUser(w, "ot@x.example", [...PERMS], "bookkeeper", w.B);
    const id = await meet(pat, "Raise talk", { private: true, clientId: w.harbor, projectId: w.p }), team = await meet(pat, "Shared", { projectId: w.p });
    await pat.mutation(api.meetings.save, { meetingId: id, rev: 1, title: "Raise talk", body: doc(p("kumquat")) }); await pat.mutation(api.meetings.save, { meetingId: team, rev: 1, title: "Shared", body: doc(p("kumquat")) });
    const file = await upload(w);
    await pat.mutation(api.meetings.attach, { meetingId: id, storageId: file, name: "pay.txt", inline: false });
    const taskId = await pat.mutation(api.meetings.makeTask, { meetingId: id, text: "Ask" });
    expect((await pat.query(api.work.get, { taskId })).fromMeeting).toEqual({ _id: id, title: "Raise talk" });
    for (const who of [w.heston, sue]) {
      expect(titles((await who.query(api.meetings.list, {})).upcoming)).toEqual(["Shared"]);
      expect((await who.query(api.meetings.search, { text: "kumquat" })).map((m: any) => m._id)).toEqual([team]);
      expect((await who.query(api.meetings.linked, { projectId: w.p })).map((m: any) => m._id)).toEqual([team]);
      expect(await who.query(api.meetings.linked, { clientId: w.harbor })).toEqual([]);
      expect(await get(who, id)).toBeNull();
      expect((await who.query(api.work.get, { taskId })).fromMeeting).toBeNull();
      for (const [fn, args] of [[api.meetings.save, { rev: 2, title: "x", body: doc(p("x")) }], [api.meetings.update, { private: false }], [api.meetings.makeTask, { text: "x" }], [api.meetings.attachUrl, {}], [api.meetings.detach, { fileId: String(file) }], [api.meetings.addEvent, { calendar: { invite: false } }]] as const)
        await expect(who.mutation(fn, { meetingId: id, ...args })).rejects.toThrow(/isn't here any more/);
      await who.mutation(api.meetings.remove, { meetingId: id });
      await expect(who.mutation(api.meetings.update, { meetingId: team, private: true })).rejects.toThrow(/Only the person who wrote it/);
    }
    await expect(sue.mutation(api.meetings.remove, { meetingId: team })).rejects.toThrow(/or the owner/);
    for (const who of [without, editor, w.maya, w.sam, w.t]) for (const [fn, args] of [[api.meetings.list, {}], [api.meetings.search, { text: "kumquat" }], [api.meetings.get, { meetingId: team }], [api.meetings.linked, { projectId: w.p }]] as const)
      await expect((who as any).query(fn, args)).rejects.toThrow(/Not allowed|Sign in/);
    expect((await without.query(api.work.get, { taskId })).fromMeeting).toBeNull();
    for (const who of [w.boss, other]) {
      expect(await who.query(api.meetings.list, {})).toMatchObject({ upcoming: [], past: [] });
      expect(await who.query(api.meetings.search, { text: "kumquat" })).toEqual([]); expect(await get(who, team)).toBeNull();
    }
    expect(await get(pat, id)).toMatchObject({ files: 1 });
    // The business's export has the team's and nothing of the private one; Activity names only the team's; no connector action.
    let out = "";
    for (const table of ["meetings", "meetingBodies", "tasks"]) out += JSON.stringify(await w.t.query(internal.yourData.exportPage, { table, cursor: null, asBusiness: w.A } as never));
    expect(out).toContain("Shared"); for (const x of [id, "Raise talk", "pay.txt", String(file)]) expect(out).not.toContain(x);
    const said = JSON.stringify(await w.t.query(internal.siteRun.read, { asBusiness: w.A, action: "work.get", args: { taskId } } as never));
    expect(said).toContain("Ask"); expect(said).not.toContain("Raise talk"); expect(said).not.toContain(id);
    // C-197: the connector opens the owner's meetings, and someone else's private one is no more there for it than for them.
    expect(ACTIONS["meetings.get"].mode).toBe("read");
    expect(await w.t.query(internal.siteRun.read, { asBusiness: w.A, action: "meetings.get", args: { meetingId: id } } as never)).toBeNull();
    expect(await w.t.query(internal.siteRun.read, { asBusiness: w.A, action: "meetings.get", args: { meetingId: team } } as never)).toMatchObject({ title: "Shared" });
    const act = (dry: boolean) => w.t.mutation(internal.siteRun.act, { asBusiness: w.A, action: "work.update", said: "yes go ahead", dry, args: { taskId, title: id, audience: "client" } } as never);
    const tried = await act(true).then(JSON.stringify, (e) => JSON.stringify(e.data ?? e.message)); expect(tried).not.toContain("Raise talk");
    await pat.mutation(api.meetings.remove, { meetingId: id }); await pat.mutation(api.meetings.remove, { meetingId: team });
    expect((await w.t.run(async (ctx) => await ctx.db.query("auditLog").collect())).map((a) => a.text)).toEqual(["deleted the meeting Shared"]);
    expect(await w.t.run(async (ctx) => [!!(await ctx.db.system.get(file)), (await ctx.db.get(taskId as Id<"tasks">))!.meetingId ?? null])).toEqual([false, null]);
  });

  test("M2-T8b the switch is off for every role until the owner turns it on, and never an Editor's", () => {
    for (const r of ["producer", "editor", "bookkeeper"] as const) expect(SUGGESTED[r].meetings).toBe(false);
    expect(LOCKED_OFF.editor).toContain("meetings");
  });

  test("M2-T9 an action item becomes one task on the project; a client shown that task learns nothing of the meeting", async () => {
    const w = await world();
    const id = await meet(w.heston, "Secret plan", { projectId: w.p });
    const taskId = await w.heston.mutation(api.meetings.makeTask, { meetingId: id, text: " Rent  a dome " });
    expect(await w.heston.mutation(api.meetings.makeTask, { meetingId: id, text: "Rent a dome" })).toBe(taskId);
    expect((await get(w.heston, id)).tasks).toEqual([{ _id: taskId, title: "Rent a dome", done: false }]);
    await w.t.run(async (ctx) => {
      const boss = (await ctx.db.query("users").first())!._id;
      const s = await ctx.db.insert("shares", { businessId: w.A, token: "tok-meet-1", kind: "project", projectId: w.p, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: true, createdAt: 0, createdBy: boss });
      await ctx.db.insert("shareMembers", { businessId: w.A, shareId: s, email: "maya@harbor.example", addedAt: 0 } as never);
      await ctx.db.patch(taskId, { audience: "client" });
    });
    const forMaya = JSON.stringify(await w.maya.query(api.work.forClient, {}));
    expect(forMaya).toContain("Rent a dome"); for (const x of [id, "Secret plan", "eeting"]) expect(forMaya).not.toContain(x);
    const pat = await teamUser(w, "pat@x.example", ["projects"]);
    for (const [fn, args] of [[api.work.all, {}], [api.work.forProject, { projectId: w.p }], [api.boards.get, { projectId: w.p }], [api.boards.item, { taskId }], [api.boards.exportRows, { projectId: w.p }], [api.projectItems.forProject, { projectId: w.p }]] as const)
      expect(JSON.stringify(await pat.query(fn, args))).not.toContain(id);
  });

  test("M2-T10 a teammate deletes their account: their private meetings and files go; the team's stay, without their name anywhere", async () => {
    const w = await world();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
    const pat = await teamUser(w, "pat@x.example", ["meetings"]);
    const f = await upload(w), g = await upload(w);
    const priv = await meet(pat, "Private", { private: true }), team = await meet(pat, "Team");
    const boss = await meet(w.heston, "Boss's", { people: [{ name: "Pat Reed", email: "pat@x.example" }, { name: "Jo" }] });
    await pat.mutation(api.meetings.attach, { meetingId: priv, storageId: f, name: "a.txt", inline: false }); await pat.mutation(api.meetings.attach, { meetingId: boss, storageId: g, name: "b.txt", inline: false });
    await pat.mutation(api.meetings.save, { meetingId: boss, rev: 1, title: "Boss's", body: doc(p("edited")) });
    vi.useFakeTimers();
    await pat.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" }); await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers();
    const rows = await w.t.run(async (ctx) => ({ meetings: await ctx.db.query("meetings").collect(), bodies: await ctx.db.query("meetingBodies").collect() }));
    expect(rows.meetings.map((m) => String(m._id)).sort()).toEqual([team, boss].sort());
    for (const x of [pat.uid, "Pat Reed", "pat@x.example"]) expect(JSON.stringify(rows)).not.toContain(x);
    expect(rows.meetings.find((m) => m._id === team)!.authorName).toMatch(/^Former/);
    expect(rows.meetings.find((m) => m._id === boss)).toMatchObject({ authorName: "Heston", editedBy: expect.stringMatching(/^Former/), files: [{ by: expect.stringMatching(/^Former/) }], people: [{ name: expect.stringMatching(/^Former/) }, { name: "Jo" }] });
    expect(await w.t.run(async (ctx) => [!!(await ctx.db.system.get(f)), !!(await ctx.db.system.get(g))])).toEqual([false, true]);
  });

  test("M2-T11 a meeting can start with words (Keep mine as a new meeting); words that can't be kept leave nothing behind", async () => {
    const w = await world();
    const id = await meet(w.heston, "Kickoff (my version)", { private: true, body: doc(p("mine, kept")) });
    expect(await get(w.heston, id)).toMatchObject({ title: "Kickoff (my version)", snippet: "mine, kept", private: true, rev: 1 });
    expect(await w.heston.query(api.meetings.search, { text: "kept" })).toMatchObject([{ _id: id }]);
    const before = await w.t.run(async (ctx) => (await ctx.db.query("meetings").collect()).length);
    await expect(meet(w.heston, "Broken", { body: "not a page" })).rejects.toThrow();
    expect(await w.t.run(async (ctx) => (await ctx.db.query("meetings").collect()).length)).toBe(before);
  });

  test("M2-T12 the calendars a team member can use say whether Zoom is on, without the owner's Zoom settings", async () => {
    const w = await world(), pat = await teamUser(w, "pat@x.example", ["meetings", "production", "shoots"]);
    const range = () => pat.query(api.calendarSync.range, { from: day(0), to: day(0) }) as Promise<any>;
    expect((await range()).zoomOn).toBe(false);
    await expect(pat.query(api.zoom.settings, {})).rejects.toThrow();
    const z = await w.t.run(async (ctx) => await ctx.db.insert("zoomConnections", { businessId: w.A, email: "zoom@wrangler.example", refreshToken: "zrt-secret", connectedAt: 0 } as never));
    const on = await range();
    expect(on.zoomOn).toBe(true); expect(JSON.stringify(on)).not.toMatch(/zoom@wrangler|zrt-secret/);
    await w.t.run(async (ctx) => { await ctx.db.patch(z as Id<"zoomConnections">, { disconnectedAt: 5 } as never); });
    expect((await range()).zoomOn).toBe(false);
  });

  test("M2-T13 words kept from a meeting are never refused over its time, people or links; the words themselves still are", async () => {
    const w = await world(), pat = await teamUser(w, "pat@x.example", ["meetings"]);
    const bad = { start: "10:00", end: "10:00", people: [{ name: "A", email: "nope" }], projectId: w.p, body: doc(p("mine")), private: true };
    await expect(meet(pat, "Kept", bad)).rejects.toThrow();
    const kept = await get(pat, await meet(pat, "Kept", { ...bad, keep: true }));
    expect(kept).toMatchObject({ date: day(3), start: null, people: [], project: null, private: true, snippet: "mine" });
    expect(await get(pat, await meet(pat, "Long", { ...bad, endDate: day(200), keep: true }))).toMatchObject({ date: day(3), endDate: day(3) });
    expect(await get(pat, await meet(pat, "Good", { keep: true, body: doc(p("x")), people: [{ name: "Jo" }] }))).toMatchObject({ start: "10:00", end: "11:00", people: [{ name: "Jo" }] });
    await expect(meet(pat, "Broken", { ...bad, keep: true, body: "not a page" })).rejects.toThrow();
  });

  test("M2-T14 a calendar account removed, or no longer shown to the team: others' meetings on it stand alone, and nothing says whose calendar it was", async () => {
    const w = await world();
    const pat = await teamUser(w, "pat@x.example", ["meetings", "production", "shoots"]);
    const a = await w.t.run(async (ctx) => await ctx.db.insert("calendarAccounts", { businessId: w.A, provider: "google", email: "pat@x.example", addedBy: pat.uid, team: true, list: [cal("pat@x.example")], connectedAt: 0 } as never)) as Id<"calendarAccounts">;
    const calendarId = `acct:${a}:pat@x.example`, e1 = await event(w, { accountId: a, calendarId, googleId: "a1" }), e2 = await event(w, { accountId: a, calendarId, googleId: "a2" });
    const boss = await w.heston.mutation(api.meetings.startFrom, { eventId: e1 }), mine = await pat.mutation(api.meetings.startFrom, { eventId: e2 });
    const main = await w.heston.mutation(api.meetings.startFrom, { eventId: await event(w) });
    const rows = async () => await w.t.run(async (ctx) => await ctx.db.query("meetings").collect());
    const page = async () => JSON.stringify(((await w.t.query(internal.yourData.exportPage, { asBusiness: w.A, table: "meetings", cursor: null } as never)) as { docs: unknown[] }).docs);
    expect(await page()).toContain(calendarId);
    const run = async (f: () => Promise<unknown>) => { vi.useFakeTimers(); await f(); await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
    // Not shown any more: Heston's meeting keeps its time and stops following; Pat's own still follows Pat's own calendar.
    await run(() => pat.mutation(api.calendarAccounts.setShare, { accountId: a, team: false }));
    expect(await get(w.heston, boss)).toMatchObject({ onCalendar: false, eventRemoved: false, date: day(3), start: "10:00", timeFromEvent: false });
    await w.t.mutation(internal.meetings.leaveAccount, { asBusiness: w.A, accountId: a } as never);
    expect(await get(pat, mine)).toMatchObject({ onCalendar: true, timeFromEvent: true });
    await w.t.run(async (ctx) => { await ctx.db.patch(mine as Id<"meetings">, { private: false } as never); });
    expect(await page()).not.toContain("pat@x.example"); expect(await page()).toContain(MAIN);
    // Pat's account is deleted: Pat's team meeting stays, on no calendar.
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
    await run(() => pat.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" }));
    expect((await rows()).map((m) => String(m._id)).sort()).toEqual([boss, mine, main].sort());
    expect(JSON.stringify((await rows()).map((m) => m.event ?? null))).not.toContain("acct:");
    expect(await get(w.heston, main)).toMatchObject({ onCalendar: true });
  });

  test("M2-T15 a meeting can stop following its event: the event stays, and the meeting has its own time again", async () => {
    const w = await world(), pat = await teamUser(w, "pat@x.example", ["meetings"]);
    const e = await event(w), id = await w.heston.mutation(api.meetings.startFrom, { eventId: e });
    await pat.mutation(api.meetings.update, { meetingId: id, offCalendar: true }); // a teammate without the Calendar isn't stuck
    expect(await get(w.heston, id)).toMatchObject({ onCalendar: false, eventRemoved: false, timeFromEvent: false, date: day(3) });
    await pat.mutation(api.meetings.update, { meetingId: id, when: { date: day(9) } });
    await read(w, [{ id: "ev1", summary: "x", ...google(day(5), "14:00", "15:00"), updated: later() }]);
    expect(await get(w.heston, id)).toMatchObject({ date: day(9) });
    expect(await w.t.run(async (ctx) => (await ctx.db.get(e))?.date)).toBe(day(5));
  });

  test("M2-T16 a series cut in two (This and following), and an event made to repeat, keep their dates' meetings", async () => {
    const w = await world();
    const ymd = (d: string) => d.replaceAll("-", ""), old = `ser_${ymd(day(10))}T160000Z`, cut = `ser_R${ymd(day(10))}T160000_${ymd(day(10))}T200000Z`;
    for (const order of [0, 1]) {
      const id = await w.heston.mutation(api.meetings.startFrom, { eventId: await event(w, { googleId: old, recurring: true, date: day(10), endDate: day(10) }) });
      const items = [{ id: old, status: "cancelled" }, { id: cut, summary: "S", recurring: true, ...google(day(10), "14:00", "15:00"), updated: later() }];
      await read(w, order ? items.reverse() : items);
      expect(await get(w.heston, id)).toMatchObject({ start: "14:00", eventRemoved: false, timeFromEvent: true });
      await w.heston.mutation(api.meetings.remove, { meetingId: id });
      await w.t.run(async (ctx) => { for (const r of await ctx.db.query("calendarEvents").collect()) await ctx.db.delete(r._id); });
    }
    // One event, then made to repeat: the portal's row makes way for the dates Google sends back.
    const e = await event(w, { googleId: "solo" }), id = await w.heston.mutation(api.meetings.startFrom, { eventId: e });
    await w.t.run(async (ctx) => { await ctx.db.delete(e); });
    await read(w, [day(3), day(10)].map((d) => ({ id: `solo_${ymd(d)}T160000Z`, summary: "S", recurring: true, ...google(d, "10:00", "11:00"), updated: later() })));
    expect(await get(w.heston, id)).toMatchObject({ date: day(3), timeFromEvent: true, eventRemoved: false });
  });

  test("M2-T17 people are added and taken off one at a time, so two people at once never undo each other", async () => {
    const w = await world(), id = await meet(w.heston, "Kickoff", { people: [{ name: "Maya", email: "maya@harbor.example" }, { name: "Jo" }] });
    const up = (o: Record<string, unknown>) => w.heston.mutation(api.meetings.update, { meetingId: id, ...o });
    await up({ addPeople: [{ name: "Sam" }] }); await up({ addPeople: [{ name: "sam" }, { name: "new@x.example" }] }); await up({ dropPerson: { name: "jo" } }); await up({ dropPerson: { name: "Someone else", email: "maya@harbor.example" } });
    expect((await get(w.heston, id)).people).toEqual([{ name: "Sam" }, { name: "new@x.example", email: "new@x.example" }]);
    await expect(up({ addPeople: [{ name: "A", email: "nope" }] })).rejects.toThrow(/isn't an email/);
  });
});
