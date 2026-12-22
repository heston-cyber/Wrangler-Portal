// C-090 and C-091 (Heston, Dec 22): more suggested reminder times, an optional time on tasks and projects' key dates,
// and reminders 15 minutes, 30 minutes or 1 hour before it that move when it moves.
//   RB-T1  the suggested times: Today 12 and 5, Tomorrow 9, 12 and 5; a passed Today time isn't there; a later day
//          keeps "That day" and "The day before"; the person's own time zone decides what has passed
//   RB-T2  a task's time needs a date; a "before" reminder needs both, and only 15, 30 or 60
//   RB-T3  it moves with the date or time (the sheet, the calendar's drag, the project board), once each time; off when
//          its time has passed or the time is taken off, and back when it's set again
//   RB-T4  it goes once, to the assignee, at its own minute, and says how long before
//   RB-T5  a page or app from before this keeps a "before" reminder when it saves the list back
//   RB-T6  a repeat's next one keeps its time and its "before" reminders
//   RB-T7  a key date's reminder is the person's own: nobody else sees it or gets it, a client never sees it (or the
//          time); it follows its date; not for an Editor; nothing once they've left or the project is finished
//   RB-T8  someone without Projects can set a reminder on their own task but not its time
//   RB-T9  deleting a login takes its key-date reminders still to come
//   RB-T10 two key dates with one name on one day keep their own reminders; a date taken off takes its reminders, even
//          with a new one on that day; renamed and moved in one save, they follow
//   RB-T11 the next reminder on the same task or date gets its own run, when it comes before the job's next one
//   RB-T12 an off reminder on a task given to nobody stays off when the date moves
//   RB-T13 the business's export leaves the team's own reminders out, and nothing else with them
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";
import { PERMS } from "../convex/lib/perms";
import { centralMs, reminderTimes, wallIn, zonedMs } from "../convex/lib/tasks";
import { whenText } from "../convex/taskReminders";

const api = anyApi, internal = anyApi;
type W = Awaited<ReturnType<typeof world>>;
const MIN = 60_000;
beforeAll(() => { process.env.SITE_URL = "https://app.wranglerportal.com"; process.env.RESEND_API_KEY = "re_test"; delete process.env.EMAIL_ONLY_TO; });
afterEach(() => { vi.unstubAllGlobals(); });

const mails = () => {
  const sent: Array<{ to: string; subject: string; text: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (String(url).startsWith("https://api.resend.com")) { const b = JSON.parse(String(init.body)); sent.push({ to: [b.to].flat().join(","), subject: b.subject, text: b.text }); return new Response(JSON.stringify({ id: "re_1" })); }
    return new Response("{}", { status: 404 });
  }));
  return sent;
};
async function teammate(w: W, email: string, perms: string[], role = "producer") {
  const { sub, userId } = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: role, perms: Object.fromEntries(PERMS.map((p) => [p, perms.includes(p)])), createdAt: 1 } as never);
    return { userId: u, sub: `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}` };
  });
  return { as: w.t.withIdentity({ subject: sub }), userId };
}
const at = (mins: number) => wallIn(Math.floor(Date.now() / MIN) * MIN + mins * MIN, "America/Chicago");
const task = (w: W, id: string) => w.heston.query(api.work.get, { taskId: id });
const raw = (w: W, id: string) => w.t.run(async (ctx) => (await ctx.db.get(id as Id<"tasks">))!);
const bell = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("bellItems").collect()).map((b) => ({ userId: b.userId, title: b.title, link: b.link })));
const plus = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

describe("C-090: suggested reminder times", () => {
  test("RB-T1 what's offered, by the person's own clock", () => {
    const names = (base: string | null, now: string, zone = "America/Chicago") => {
      const ms = Date.parse(now), today = wallIn(ms, zone).day;
      return reminderTimes(base, today, (d, t) => zonedMs(d, t, zone) > ms).map((r) => r.label);
    };
    const tomorrow = ["Tomorrow, 9:00 AM", "Tomorrow, 12:00 PM", "Tomorrow, 5:00 PM"];
    expect(names(null, "2026-12-22T14:00:00Z")).toEqual(["Today, 12:00 PM", "Today, 5:00 PM", ...tomorrow]); // 8 AM Central
    expect(names(null, "2026-12-22T19:00:00Z")).toEqual(["Today, 5:00 PM", ...tomorrow]);                     // 1 PM
    expect(names(null, "2026-12-22T18:00:00Z")).toEqual(["Today, 5:00 PM", ...tomorrow]);                     // noon itself has come
    expect(names(null, "2026-12-23T00:00:00Z")).toEqual(tomorrow);                                            // 6 PM
    expect(names("2026-12-26", "2026-12-23T00:00:00Z")).toEqual([...tomorrow, "The day before, 9:00 AM", "That day, 9:00 AM"]);
    expect(names("2026-12-23", "2026-12-22T14:00:00Z")).toEqual(["Today, 12:00 PM", "Today, 5:00 PM", ...tomorrow, "The day before, 9:00 AM"]); // due tomorrow, at 8 AM: "That day" is Tomorrow, 9:00 AM
    // 11:30 AM Central is 12:30 PM in New York: noon has passed there, not here
    expect(names(null, "2026-12-22T17:30:00Z", "America/New_York")).toEqual(["Today, 5:00 PM", ...tomorrow]);
    expect(names(null, "2026-12-22T17:30:00Z")[0]).toBe("Today, 12:00 PM");
    // the clocks' change, both ways, and the way back from a moment
    for (const [d, t] of [["2027-03-14", "09:00"], ["2027-11-07", "17:00"], ["2026-12-22", "00:05"]] as const) for (const z of ["America/Chicago", "America/New_York", "Europe/London", "Asia/Kolkata"]) expect(wallIn(zonedMs(d, t, z), z)).toEqual({ day: d, time: t });
    // the email names the time where it was set
    expect(whenText({ at: zonedMs("2026-12-23", "12:00", "America/New_York"), time: "11:00", zone: "America/New_York" })).toBe("12:00 PM EST");
    expect(whenText({ at: 0, time: "17:00" })).toBe("5:00 PM");
    expect(whenText({ at: 0, time: "17:00", before: 60 })).toBe("1 hour before");
  });
});

describe("C-091: a time on a task, and reminders before it", () => {
  test("RB-T2 what it needs", async () => {
    const w = await world();
    const make = (o: object) => w.heston.mutation(api.work.create, { title: "Upload the cut", mine: true, ...o });
    await expect(make({ dueTime: "14:00" })).rejects.toThrow(/date first/);
    await expect(make({ due: "2030-01-05", dueTime: "2pm" })).rejects.toThrow(/Pick the time/);
    await expect(make({ due: "2030-01-05", reminders: [{ id: "a", before: 15 }] })).rejects.toThrow(/date and time first/);
    await expect(make({ due: "2030-01-05", dueTime: "14:00", reminders: [{ id: "a", before: 20 }] })).rejects.toThrow(/15 minutes, 30 minutes or 1 hour/);
    await expect(make({ due: "2020-01-05", dueTime: "14:00", reminders: [{ id: "a", before: 15 }] })).rejects.toThrow(/already passed/);
    const id = await make({ due: "2030-01-05", dueTime: "14:00", reminders: [{ id: "a", before: 15 }, { id: "b", before: 60 }, { id: "c", before: 15 }] });
    const t = (await task(w, id))!;
    expect([t.due, t.dueTime]).toEqual(["2030-01-05", "14:00"]);
    expect(t.reminders).toEqual([{ id: "a", day: "2030-01-05", time: "13:45", sent: false, before: 15, off: false }, { id: "b", day: "2030-01-05", time: "13:00", sent: false, before: 60, off: false }]);
    expect(t.reminder).toEqual({ day: "2030-01-05", time: "13:00" });
    await expect(w.heston.mutation(api.work.update, { taskId: id, due: null, dueTime: "15:00" })).rejects.toThrow(/date first/);
    await w.heston.mutation(api.work.update, { taskId: id, due: null });
    expect([(await task(w, id))!.due, (await task(w, id))!.dueTime, (await raw(w, id)).remindAt]).toEqual([null, null, undefined]);
  });

  test("RB-T3 it moves with the date and time, wherever they're changed", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.work.create, { title: "Send the cut", home: { type: "project", id: w.p }, assignee: { email: "heston@wranglerproductions.com" }, due: "2030-01-05", dueTime: "14:00", reminders: [{ id: "a", before: 30 }, { id: "f", day: "2030-01-02", time: "09:00" }] });
    const when = async () => { const r = (await raw(w, id)).reminders!.find((x) => x.before === 30)!; return `${r.day} ${r.time}${r.off ? " off" : ""}${r.sentAt ? " sent" : ""}`; };
    expect(await when()).toBe("2030-01-05 13:30");
    await w.heston.mutation(api.work.update, { taskId: id, dueTime: "00:10" });
    expect(await when()).toBe("2030-01-04 23:40");
    await w.heston.mutation(api.work.place, { taskId: id, due: "2030-01-08" });
    expect(await when()).toBe("2030-01-07 23:40");
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "date", value: "2030-01-09 16:00" });
    expect(await when()).toBe("2030-01-09 15:30");
    // the one set for a day and time of its own stays there
    expect((await raw(w, id)).reminders!.find((x) => x.id === "f")).toMatchObject({ day: "2030-01-02", time: "09:00" });
    // sent, then moved later: it goes again; moved into the past: off, and nothing is due
    await w.t.run(async (ctx) => { const t = (await ctx.db.get(id as Id<"tasks">))!; await ctx.db.patch(t._id, { reminders: t.reminders!.map((r) => ({ ...r, sentAt: 1 })), remindAt: undefined }); });
    await w.heston.mutation(api.work.update, { taskId: id, due: "2030-01-10" });
    expect(await when()).toBe("2030-01-10 15:30");
    expect((await raw(w, id)).remindAt).toBe(centralMs("2030-01-10", "15:30"));
    await w.heston.mutation(api.work.update, { taskId: id, due: "2020-01-10" });
    expect(await when()).toBe("2020-01-10 15:30 off");
    expect((await raw(w, id)).remindAt).toBeUndefined();
    await w.heston.mutation(api.work.update, { taskId: id, due: "2030-01-10" });
    expect(await when()).toBe("2030-01-10 15:30");
    await w.heston.mutation(api.work.update, { taskId: id, dueTime: null });
    expect(await when()).toBe("2030-01-10 15:30 off");
    // set again, with the list saved in the same step (as the sheet does)
    await w.heston.mutation(api.work.update, { taskId: id, dueTime: "16:00", reminders: [{ id: "a", before: 30 }] });
    expect(await when()).toBe("2030-01-10 15:30");
    expect((await raw(w, id)).remindAt).toBe(centralMs("2030-01-10", "15:30"));
  });

  test("RB-T4 it goes once, to the assignee, on its own minute", async () => {
    const w = await world();
    const sent = mails();
    const pat = await teammate(w, "pat@studio.example", ["projects"]);
    const due = at(62);
    const id = await w.heston.mutation(api.work.create, { title: "Call the venue", home: { type: "project", id: w.p }, assignee: { email: "pat@studio.example", name: "pat" }, due: due.day, dueTime: due.time, reminders: [{ id: "a", before: 60 }] });
    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(0);
    // the job lined up a run for that minute
    const lined = await w.t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("taskReminders") && f.state.kind === "pending").map((f) => f.scheduledTime));
    expect(lined).toContain(centralMs(due.day, due.time) - 60 * MIN);
    // its minute comes
    await w.t.run(async (ctx) => { const t = (await ctx.db.get(id as Id<"tasks">))!, was = Date.now() - 5000; await ctx.db.patch(t._id, { reminders: t.reminders!.map((r) => ({ ...r, at: was })), remindAt: was }); });
    expect(await w.t.action(internal.taskReminders.runDue, { only: true })).toBe(1);
    expect(await w.t.action(internal.taskReminders.runDue, { only: true })).toBe(0);
    expect(sent.map((m) => m.to)).toEqual(["pat@studio.example"]);
    expect(sent[0].text).toContain("1 hour before");
    expect(await bell(w)).toEqual([{ userId: pat.userId, title: "Reminder: Call the venue", link: `/work?task=${id}` }]);
  });

  test("RB-T5 an older page or app saving the list back keeps it", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.work.create, { title: "Old app", mine: true, due: "2030-01-05", dueTime: "14:00", reminders: [{ id: "a", before: 15 }] });
    const t = (await task(w, id))!;
    await w.heston.mutation(api.work.update, { taskId: id, reminders: [...t.reminders.map(({ id: i, day, time }: { id: string; day: string; time: string }) => ({ id: i, day, time })), { id: "n", day: "2030-01-03", time: "09:00" }] });
    expect((await raw(w, id)).reminders!.map((r) => [r.id, r.before ?? null])).toEqual([["a", 15], ["n", null]]);
    await w.heston.mutation(api.work.place, { taskId: id, due: "2030-01-06" });
    expect((await raw(w, id)).reminders![0]).toMatchObject({ day: "2030-01-06", time: "13:45" });
  });

  test("RB-T6 a repeat's next one keeps its time and its reminders", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.work.create, { title: "Weekly", mine: true, due: "2030-01-05", dueTime: "14:00", reminders: [{ id: "a", before: 60 }, { id: "f", day: "2030-01-04", time: "09:00" }] });
    await w.heston.mutation(api.work.update, { taskId: id, repeat: { every: "week", after: false } });
    const { next } = await w.heston.mutation(api.work.done, { taskId: id, done: true });
    const n = await raw(w, next);
    expect([n.due, n.dueTime]).toEqual(["2030-01-12", "14:00"]);
    expect(n.reminders!.map((r) => [r.day, r.time, r.before ?? null])).toEqual([["2030-01-12", "13:00", 60], ["2030-01-11", "09:00", null]]);
    expect(n.remindAt).toBe(centralMs("2030-01-11", "09:00"));
  });

  test("RB-T8 without Projects: a reminder on their own task, not its time", async () => {
    const w = await world();
    const sam = await teammate(w, "sam@studio.example", ["review"]);
    const id = await w.heston.mutation(api.work.create, { title: "Sam's", home: { type: "project", id: w.p }, assignee: { email: "sam@studio.example" }, due: "2030-01-05", dueTime: "14:00" });
    await sam.as.mutation(api.work.update, { taskId: id, reminders: [{ id: "a", before: 15 }] });
    expect((await task(w, id))!.reminders).toHaveLength(1);
    await expect(sam.as.mutation(api.work.update, { taskId: id, dueTime: "15:00" })).rejects.toThrow(/Not allowed/);
  });
});

describe("C-091: a time on a project's key date, and reminders before it", () => {
  const page = (as: W["heston"], w: W) => as.query(api.projects.page, { projectId: w.p });
  const proj = (w: W) => w.t.run(async (ctx) => (await ctx.db.get(w.p as Id<"projects">))!);

  test("RB-T7 each person's own; it follows its date; never a client's to see", async () => {
    const w = await world();
    const sent = mails();
    const pat = await teammate(w, "pat@studio.example", ["projects", "shoots", "production"]);
    const ed = await teammate(w, "ed@studio.example", ["projects"], "editor");
    const save = (as: W["heston"], dates: object[]) => as.mutation(api.projects.setKeyDates, { projectId: w.p, dates });
    await expect(save(w.heston, [{ label: "Final due", date: "2030-02-01", before: [15] }])).rejects.toThrow(/a time first/);
    await expect(save(w.heston, [{ label: "Final due", date: "2030-02-01", time: "25:00" }])).rejects.toThrow(/Pick a time/);
    await expect(save(w.heston, [{ label: "Final due", date: "2030-02-01", time: "17:00", before: [5] }])).rejects.toThrow(/15 minutes/);
    await expect(save(w.heston, [{ label: "Final due", date: "2020-02-01", time: "17:00", before: [15] }])).rejects.toThrow(/already passed/);
    await expect(save(ed.as, [{ label: "Final due", date: "2030-02-01" }])).rejects.toThrow();
    await save(w.heston, [{ label: "Kickoff", date: "2030-01-10" }, { label: "Final due", date: "2030-02-01", time: "17:00", before: [15, 60] }]);
    await save(pat.as, [{ label: "Kickoff", date: "2030-01-10" }, { label: "Final due", date: "2030-02-01", time: "17:00", before: [30] }]);
    expect((await page(w.heston, w)).keyDates).toEqual([{ id: null, label: "Kickoff", date: "2030-01-10", time: null, before: [] }, { id: expect.any(String), label: "Final due", date: "2030-02-01", time: "17:00", before: [15, 60] }]);
    expect((await page(pat.as, w)).keyDates[1].before).toEqual([30]);
    // an older app's save (names and days only) keeps the time and everyone's reminders, and they move with the day
    await save(w.heston, [{ label: "Kickoff", date: "2030-01-10" }, { label: "Final due", date: "2030-02-03" }]);
    expect((await proj(w)).dateReminders!.map((r) => [r.before, wallIn(r.at, "America/Chicago").time, r.date])).toEqual([[15, "16:45", "2030-02-03"], [60, "16:00", "2030-02-03"], [30, "16:30", "2030-02-03"]]);
    // moved on the calendar, by someone else; and renamed
    await pat.as.mutation(api.calendarSync.moveDate, { projectId: w.p, label: "Final due", from: "2030-02-03", to: "2030-02-04" });
    expect((await proj(w)).keyDates![1]).toEqual({ id: expect.any(String), label: "Final due", date: "2030-02-04", time: "17:00" });
    expect((await proj(w)).remindAt).toBe(centralMs("2030-02-04", "16:00"));
    await save(w.heston, [{ label: "Kickoff", date: "2030-01-10" }, { label: "Delivery", date: "2030-02-04", time: "18:00", before: [60] }]);
    expect((await proj(w)).dateReminders!.map((r) => [r.label, r.before, wallIn(r.at, "America/Chicago").time])).toEqual([["Delivery", 60, "17:00"], ["Delivery", 30, "17:30"]]);
    // what a client reads: names and days only
    const { clientDates } = await import("../convex/lib/dateReminders");
    expect(clientDates(await proj(w))).toEqual([{ label: "Kickoff", date: "2030-01-10" }, { label: "Delivery", date: "2030-02-04" }]);

    // both come: each to the one who set it
    const come = () => w.t.run(async (ctx) => { const p = (await ctx.db.get(w.p as Id<"projects">))!, was = Date.now() - 5000; await ctx.db.patch(p._id, { dateReminders: p.dateReminders!.map(({ sentAt: _s, ...r }) => ({ ...r, at: was })), remindAt: was }); });
    await come();
    expect(await w.t.action(internal.taskReminders.runDue, { only: true })).toBe(2);
    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(0);
    expect(sent.map((m) => m.to).sort()).toEqual(["heston@wranglerproductions.com", "pat@studio.example"]);
    expect(sent.find((m) => m.to.startsWith("pat"))!.text).toContain("30 minutes before");
    expect((await bell(w)).every((b) => b.link === `/projects/${w.p}` && b.title.startsWith("Reminder: Delivery"))).toBe(true);
    // off the team: only the owner's goes
    await w.t.run(async (ctx) => { for (const m of await ctx.db.query("memberships").collect()) if (m.userId === pat.userId) await ctx.db.patch(m._id, { revokedAt: 5 }); });
    await come(); sent.length = 0;
    expect(await w.t.action(internal.taskReminders.runDue, { only: true })).toBe(1);
    expect(sent.map((m) => m.to)).toEqual(["heston@wranglerproductions.com"]);
    // finished: nothing
    await w.t.run(async (ctx) => { await ctx.db.patch(w.p as Id<"projects">, { doneAt: 1 }); });
    await come(); sent.length = 0;
    expect(await w.t.action(internal.taskReminders.runDue, { only: true })).toBe(0);
    expect(sent).toEqual([]);
  });

  test("RB-T9 deleting a login takes its key-date reminders still to come, and nobody else's", async () => {
    const w = await world();
    const pat = await teammate(w, "pat@studio.example", ["projects"]);
    const dates = (before: number[]) => ({ projectId: w.p, dates: [{ label: "Final due", date: "2030-02-01", time: "17:00", before }] });
    await w.heston.mutation(api.projects.setKeyDates, dates([15]));
    await pat.as.mutation(api.projects.setKeyDates, dates([60]));
    expect((await proj(w)).remindAt).toBe(centralMs("2030-02-01", "16:00"));
    const deletionId = await w.t.run(async (ctx) => await ctx.db.insert("accountDeletions", { at: Date.now(), kind: "team", businesses: [w.A], scope: [w.A], status: "running", step: "bell", tableIndex: 0, cursor: null, heartbeat: 1, attempts: 1, userId: pat.userId, emails: [] } as never));
    await w.t.mutation(internal.accountDeletion.step, { deletionId });
    expect((await proj(w)).dateReminders!.map((r) => r.before)).toEqual([15]);
    expect((await proj(w)).remindAt).toBe(centralMs("2030-02-01", "16:45"));
  });

  test("RB-T10 the same name on the same day; one swapped for another; renamed and moved at once", async () => {
    const w = await world();
    const pat = await teammate(w, "pat@studio.example", ["projects"]);
    const save = (as: W["heston"], dates: object[]) => as.mutation(api.projects.setKeyDates, { projectId: w.p, dates });
    const rows = async (as: W["heston"]) => (await page(as, w)).keyDates as Array<{ id: string | null; label: string; date: string; time: string | null; before: number[] }>;
    const times = async () => (await proj(w)).dateReminders?.map((r) => `${r.label} ${r.date} ${wallIn(r.at, "America/Chicago").time}`).sort() ?? [];
    await save(w.heston, [{ id: null, label: "Interview", date: "2030-03-01", time: "10:00", before: [15] }, { id: null, label: "Interview", date: "2030-03-01", time: "14:00", before: [15] }]);
    const both = ["Interview 2030-03-01 09:45", "Interview 2030-03-01 13:45"];
    expect(await times()).toEqual(both);
    await save(w.heston, await rows(w.heston));
    expect(await times()).toEqual(both);
    // an older app's save, and a drag on the calendar
    await save(w.heston, [{ label: "Interview", date: "2030-03-01" }, { label: "Interview", date: "2030-03-01" }]);
    expect(await times()).toEqual(both);
    await pat.as.mutation(api.projects.setKeyDates, { projectId: w.p, dates: (await rows(pat.as)).map((r, i) => (i ? { ...r, before: [60] } : r)) });
    expect(await times()).toEqual(["Interview 2030-03-01 09:45", "Interview 2030-03-01 13:00", "Interview 2030-03-01 13:45"]);
    // renamed and moved in one save: everyone's follow
    await save(w.heston, (await rows(w.heston)).map((r, i) => (i ? { ...r, label: "Pick-ups", date: "2030-03-05" } : r)));
    expect(await times()).toEqual(["Interview 2030-03-01 09:45", "Pick-ups 2030-03-05 13:00", "Pick-ups 2030-03-05 13:45"]);
    // taken off, with another put on the same day: nobody is reminded of the new one
    await save(w.heston, [(await rows(w.heston))[0], { id: null, label: "Client dinner", date: "2030-03-05", time: "19:00", before: [] }]);
    expect(await times()).toEqual(["Interview 2030-03-01 09:45"]);
    expect((await rows(pat.as)).map((r) => r.before)).toEqual([[], []]);
  });

  test("RB-T11 the next one on the same task or date gets a run of its own", async () => {
    const w = await world();
    mails();
    const next = Date.now() + 90_000, past = Date.now() - 5000;
    const id = await w.heston.mutation(api.work.create, { title: "Two close", mine: true, due: "2030-01-05", dueTime: "14:00", reminders: [{ id: "a", before: 15 }, { id: "b", before: 30 }] });
    await w.heston.mutation(api.projects.setKeyDates, { projectId: w.p, dates: [{ label: "Final due", date: "2030-02-01", time: "17:00", before: [15, 30] }] });
    await w.t.run(async (ctx) => {
      const t = (await ctx.db.get(id as Id<"tasks">))!, p = (await ctx.db.get(w.p as Id<"projects">))!;
      await ctx.db.patch(t._id, { reminders: t.reminders!.map((r, i) => ({ ...r, at: i ? next : past })), remindAt: past });
      await ctx.db.patch(p._id, { dateReminders: p.dateReminders!.map((r, i) => ({ ...r, at: i ? next + 1000 : past })), remindAt: past });
    });
    expect(await w.t.action(internal.taskReminders.runDue, { only: true })).toBe(2);
    const lined = await w.t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("taskReminders") && f.state.kind === "pending").map((f) => f.scheduledTime));
    expect(lined.sort()).toEqual([next, next + 1000]);
  });

  test("RB-T12 off, and given to nobody: it stays off", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.work.create, { title: "Nobody's", home: { type: "project", id: w.p }, assignee: { email: "heston@wranglerproductions.com" }, due: "2030-01-05", dueTime: "14:00", reminders: [{ id: "a", before: 15 }] });
    await w.heston.mutation(api.work.update, { taskId: id, due: "2020-01-05" });
    await w.heston.mutation(api.work.update, { taskId: id, assignee: null });
    await w.heston.mutation(api.work.place, { taskId: id, due: "2030-01-08" });
    expect([(await raw(w, id)).reminders![0].off, (await raw(w, id)).remindAt]).toEqual([true, undefined]);
    // given to someone and moved in one save: on again
    await w.heston.mutation(api.work.update, { taskId: id, due: "2030-01-09", assignee: { email: "heston@wranglerproductions.com" } });
    expect((await raw(w, id)).remindAt).toBe(centralMs("2030-01-09", "13:45"));
  });

  test("RB-T13 the export leaves them out, and only them", async () => {
    const w = await world();
    const pat = await teammate(w, "pat@studio.example", ["projects"]);
    await pat.as.mutation(api.projects.setKeyDates, { projectId: w.p, dates: [{ label: "Final_delivery", date: "2030-02-01", time: "17:00", before: [15] }] });
    const out = await w.t.query(internal.yourData.exportPage, { table: "projects", cursor: null, asBusiness: w.A });
    const mine = out.docs.find((d: { _id: string }) => d._id === w.p);
    expect(mine.keyDates[0]).toMatchObject({ label: "Final_delivery", time: "17:00" });
    expect(JSON.stringify(out.docs)).not.toContain(pat.userId);
    expect(mine).not.toHaveProperty("remindAt");
    expect(out.secrets).not.toContain("Final_delivery"); // a private value isn't a secret to blank out everywhere else
  });
});
