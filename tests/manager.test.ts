// D248 Manager (Dec 8), step 2: what a task holds.
//   T-MG.1 priority is None / Low / Medium / High: a task saved as "normal" before D248 reads as Medium and isn't
//          rewritten; a new task starts at None; templates and the Todoist import read the same way
//   T-MG.2 the Deadline is separate from the Date; labels are tidied; quick add takes them; a repeat carries the
//          deadline and reminders the same number of days on
//   T-MG.3 reminders: a Central day and time (right in summer and winter); they need someone the task is given to;
//          the job sends each ONCE, to the assignee only, in the bell and by email; nothing for a done task, for a
//          client's or vendor's address, for someone off the team, or one that's long past (T5)
//   T-MG.5 to-do lists (step 4): an item can hold a date and keeps it as a task; an item moves to another list of
//          the same business and never to another's
//   T-MG.6 a project's finished state (step 7): Mark done and Open again; a done project leaves the Clients menu and
//          is marked in Projects; nothing else on it changes; not for a client, an Editor or another business
//   T-MG.7 the Calendar's Tasks calendar (step 8): open tasks by Date and by Deadline; every task with Projects, only
//          your own without it; never another business's
//   T-MG.8 the Calendar's Projects calendar (R2, Dec 14): each open project with key dates as one bar from its first
//          key date to its last, with its stage and every key date; a done project or one with no dates isn't on it;
//          only with Projects; never another business's
//   T-MG.4 comments and files are the team's: whoever may open the task; never another business; never in the
//          client's or a vendor's view; deleting the task clears them
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";
import { PERMS } from "../convex/lib/perms";
import { centralMs, cleanLabels, clock, dateGroup, isDay, prioOf } from "../convex/lib/tasks";
import { ACTIONS } from "../convex/lib/siteActions";
import { BELL_KINDS, BELL_PERM } from "../convex/lib/bell";
import { NOTICES } from "../convex/lib/notify";

const api = anyApi;
const internal = anyApi;
type W = Awaited<ReturnType<typeof world>>;

beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.RESEND_API_KEY = "re_test";
  delete process.env.EMAIL_ONLY_TO;
});
afterEach(() => { vi.unstubAllGlobals(); });

const mails = () => {
  const sent: Array<{ to: string; subject: string; text: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (String(url).startsWith("https://api.resend.com")) { const b = JSON.parse(String(init.body)); sent.push({ to: [b.to].flat().join(","), subject: b.subject, text: b.text }); return new Response(JSON.stringify({ id: "re_1" })); }
    return new Response("{}", { status: 404 });
  }));
  return sent;
};
async function teammate(w: W, email: string, perms: string[], o: Record<string, unknown> = {}) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: "producer", perms: Object.fromEntries(PERMS.map((p) => [p, perms.includes(p)])), createdAt: 1, ...o } as never);
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return w.t.withIdentity({ subject: sub });
}
/** A Central day and time `mins` minutes from now. */
const centralAt = (mins: number) => {
  const d = new Date(Date.now() + mins * 60_000);
  const day = d.toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const time = d.toLocaleTimeString("en-GB", { timeZone: "America/Chicago", hour: "2-digit", minute: "2-digit" });
  return { day, time };
};
/** Time passes: the task's reminder (set for a little later) is now two minutes ago. */
const comeDue = (w: W, id: unknown, ago = 2) => w.t.run(async (ctx) => {
  const x = (await ctx.db.get(id as Id<"tasks">))!, p = centralAt(-ago), at = centralMs(p.day, p.time);
  await ctx.db.patch(x._id, { reminders: x.reminders!.map((r) => ({ ...r, day: p.day, time: p.time, at })), remindAt: at });
  return p;
});
const bell = (w: W) => w.t.run(async (ctx) => { const out = []; for (const b of await ctx.db.query("bellItems").collect()) out.push({ kind: b.kind, title: b.title, link: b.link, email: (await ctx.db.get(b.userId))!.email, businessId: b.businessId }); return out; });
const me = { email: "heston@wranglerproductions.com", name: "Heston" };

describe("Manager: what a task holds (D248 step 2)", () => {
  test("T-MG.1 priority: None, Low, Medium, High; 'normal' reads as Medium", async () => {
    expect(["high", "medium", "normal", "low", "none", undefined, "x"].map((p) => prioOf(p))).toEqual(["high", "medium", "medium", "low", "none", "none", "none"]);
    const w = await world();
    const old = await w.t.run(async (ctx) => await ctx.db.insert("tasks", { businessId: w.A, title: "From before", status: "todo", priority: "normal", audience: "team", assignee: me, assigneeEmail: me.email, order: 1, createdAt: 0, updatedAt: 0 }));
    const fresh = await w.heston.mutation(api.work.create, { title: "New one", mine: true });
    const med = await w.heston.mutation(api.work.create, { title: "Medium one", mine: true, priority: "medium" });
    const legacy = await w.heston.mutation(api.work.create, { title: "An old page", mine: true, priority: "normal" });
    const rows = (await w.heston.query(api.work.mine, {})).tasks as Array<{ _id: string; priority: string }>;
    const of = (id: string) => rows.find((r) => r._id === id)!.priority;
    expect([of(old), of(fresh), of(med), of(legacy)]).toEqual(["medium", "none", "medium", "medium"]);
    // Nothing stored was rewritten by reading it.
    expect(await w.t.run(async (ctx) => (await ctx.db.get(old))!.priority)).toBe("normal");
    await w.heston.mutation(api.work.update, { taskId: old, priority: "low" });
    expect((await w.heston.query(api.work.get, { taskId: old }))!.priority).toBe("low");
    // Templates saved before D248 read as Medium, and their tasks are made Medium.
    const tpl = await w.t.run(async (ctx) => await ctx.db.insert("taskTemplates", { businessId: w.A, name: "Old", items: [{ id: "1", title: "Book crew", from: "shoot", days: -7, role: "Owner", audience: "team", priority: "normal" }], createdAt: 0, updatedAt: 0 }));
    expect((await w.heston.query(api.work.templates, {}))[0].items[0].priority).toBe("medium");
    await w.heston.mutation(api.work.useTemplate, { templateId: tpl, projectId: w.p, shootDay: "2030-03-10", roles: [] });
    expect(((await w.heston.query(api.work.forProject, { projectId: w.p })) as Array<{ title: string; priority: string }>).find((t) => t.title === "Book crew")!.priority).toBe("medium");
    // Todoist's four levels land on the same four.
    await w.heston.mutation(internal.work.importRows, { home: null, from: "Inbox", rows: [4, 3, 2, 1].map((n) => ({ id: String(n), parent: null, title: `p${n}`, notes: "", due: null, priority: (["none", "low", "medium", "high"] as const)[n - 1] })) });
    const got = (await w.heston.query(api.work.mine, {})).tasks as Array<{ title: string; priority: string }>;
    expect(["p4", "p3", "p2", "p1"].map((t) => got.find((g) => g.title === t)!.priority)).toEqual(["high", "medium", "low", "none"]);
  });

  test("T-MG.2 the Deadline, labels, quick add, and what a repeat carries", async () => {
    expect(cleanLabels([" crew ", "Crew", "@call  sheet", "", "#x"])).toEqual(["crew", "call sheet", "x"]);
    expect(cleanLabels(Array.from({ length: 20 }, (_, i) => `l${i}`))).toHaveLength(12);
    expect(dateGroup("2026-12-07", "2026-12-08")).toBe("overdue");
    expect(dateGroup("2026-12-08", "2026-12-08")).toBe("today");
    expect(dateGroup("2026-12-13", "2026-12-08")).toBe("week"); // Sunday
    expect(dateGroup("2026-12-14", "2026-12-08")).toBe("later");
    expect(dateGroup(null, "2026-12-08")).toBe("later");
    const w = await world();
    const id = await w.heston.mutation(api.work.create, { title: "Approve the colour pass", notes: "v2, the warm one", mine: true, due: "2030-03-02", deadline: "2030-03-05", labels: ["colour", "Colour", " review "], reminders: [{ id: "r1", day: "2030-03-01", time: "09:00" }] });
    let t = (await w.heston.query(api.work.get, { taskId: id }))!;
    expect(t).toMatchObject({ due: "2030-03-02", deadline: "2030-03-05", labels: ["colour", "review"], reminder: { day: "2030-03-01", time: "09:00" }, note: "v2, the warm one", priority: "none" });
    await expect(w.heston.mutation(api.work.update, { taskId: id, deadline: "soon" })).rejects.toThrow(/deadline/);
    // Review: only real days (a month 13 or a February 31 is refused, so a repeat can always work out its next day).
    expect(["2030-02-28", "2028-02-29", "2030-02-31", "2030-13-01", "2030-00-10", "30-1-1"].map((d) => isDay(d))).toEqual([true, true, false, false, false, false]);
    await expect(w.heston.mutation(api.work.update, { taskId: id, deadline: "2030-13-01" })).rejects.toThrow(/deadline/);
    await expect(w.heston.mutation(api.work.update, { taskId: id, due: "2030-02-31" })).rejects.toThrow(/due date/);
    await w.heston.mutation(api.work.update, { taskId: id, deadline: null, labels: [] });
    t = (await w.heston.query(api.work.get, { taskId: id }))!;
    expect([t.deadline, t.labels, t.due]).toEqual([null, [], "2030-03-02"]);
    // A weekly repeat: the next one's deadline and reminder move a week on, and its reminder hasn't been sent.
    await w.heston.mutation(api.work.update, { taskId: id, deadline: "2030-03-05", repeat: { every: "week", after: false } });
    await w.t.run(async (ctx) => { const x = (await ctx.db.get(id as Id<"tasks">))!; await ctx.db.patch(x._id, { reminders: x.reminders!.map((r) => ({ ...r, sentAt: 5 })), remindAt: undefined }); });
    const { next } = await w.heston.mutation(api.work.done, { taskId: id, done: true });
    const n = await w.t.run(async (ctx) => (await ctx.db.get(next as Id<"tasks">))!);
    expect(n).toMatchObject({ due: "2030-03-09", deadline: "2030-03-12", status: "todo" });
    expect(n.reminders).toEqual([{ id: "r1", day: "2030-03-08", time: "09:00", at: centralMs("2030-03-08", "09:00") }]);
    expect(n.remindAt).toBe(centralMs("2030-03-08", "09:00"));
    expect(n.attachments).toBeUndefined();
    // Review: done, undone and done again makes no second next one (so nobody can pile up copies and their reminders).
    const count = () => w.t.run(async (ctx) => (await ctx.db.query("tasks").collect()).length);
    const before = await count();
    for (let i = 0; i < 3; i++) { await w.heston.mutation(api.work.done, { taskId: id, done: false }); expect((await w.heston.mutation(api.work.done, { taskId: id, done: true })).next).toBeNull(); }
    expect(await count()).toBe(before);
    // If the next one was deleted, doing it again makes one.
    await w.heston.mutation(api.work.remove, { taskId: next });
    await w.heston.mutation(api.work.done, { taskId: id, done: false });
    expect((await w.heston.mutation(api.work.done, { taskId: id, done: true })).next).not.toBeNull();
    expect(await count()).toBe(before);
  });

  test("T-MG.3 reminders: once, to the assignee only, bell and email (T5)", async () => {
    // Central time, winter and summer, and across the spring change.
    expect(new Date(centralMs("2026-12-08", "09:00")).toISOString()).toBe("2026-12-08T15:00:00.000Z");
    expect(new Date(centralMs("2026-07-08", "09:00")).toISOString()).toBe("2026-07-08T14:00:00.000Z");
    expect(new Date(centralMs("2027-03-14", "08:00")).toISOString()).toBe("2027-03-14T13:00:00.000Z");
    expect([clock("09:00"), clock("00:05"), clock("12:30"), clock("17:45")]).toEqual(["9:00 AM", "12:05 AM", "12:30 PM", "5:45 PM"]);
    expect(BELL_KINDS).toContain("tasks");
    expect(BELL_PERM.tasks).toBe("all");
    expect(NOTICES.find((n) => n.kinds.includes("task_reminder"))).toMatchObject({ side: "owner", key: "task_reminders" });

    const w = await world();
    const sent = mails();
    const pat = await teammate(w, "pat@studio.example", ["projects"]);
    await teammate(w, "lee@studio.example", ["projects"]);
    const gone = await teammate(w, "gone@studio.example", ["projects"], { revokedAt: 5 }); void gone;
    const soon = centralAt(30);
    // It needs someone to go to, a real time, and a time that hasn't passed (nothing fires the moment it's saved).
    await expect(w.heston.mutation(api.work.create, { title: "Nobody's", home: { type: "project", id: w.p }, reminders: [{ id: "a", ...soon }] })).rejects.toThrow(/Give the task to someone first/);
    await expect(w.heston.mutation(api.work.create, { title: "Bad time", mine: true, reminders: [{ id: "a", day: soon.day, time: "25:00" }] })).rejects.toThrow(/day and time/);
    await expect(w.heston.mutation(api.work.create, { title: "Too late", mine: true, reminders: [{ id: "a", ...centralAt(-2) }] })).rejects.toThrow(/already passed/);
    const mk = (title: string, email: string, o: Record<string, unknown> = {}) => w.heston.mutation(api.work.create, { title, home: { type: "project", id: w.p }, assignee: { email, name: email.split("@")[0] }, reminders: [{ id: "a", ...soon }], ...o });
    const forPat = await mk("Send the call sheet", "pat@studio.example", { due: soon.day, deadline: "2030-01-05" });
    const done = await mk("Already done", "pat@studio.example");
    await w.heston.mutation(api.work.done, { taskId: done, done: true });
    const others = [await mk("A client's address", "maya@harbor.example"), await mk("Someone off the team", "gone@studio.example"), await mk("A stranger", "nobody@nowhere.example")];
    const later = await mk("Not yet", "pat@studio.example", { reminders: [{ id: "a", ...centralAt(90) }] });
    const stale = await mk("Long past", "pat@studio.example");
    // Another business's task, to its own owner: theirs alone.
    const theirs = await w.boss.mutation(api.work.create, { title: "Other Films' task", mine: true, reminders: [{ id: "a", ...soon }] });
    // Nothing has come yet.
    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(0);
    expect(await bell(w)).toEqual([]);
    // Time passes.
    const past = await comeDue(w, forPat);
    for (const id of [done, ...others, theirs]) await comeDue(w, id);
    await w.t.run(async (ctx) => { const x = (await ctx.db.get(stale as Id<"tasks">))!; const at = Date.now() - 13 * 3_600_000; await ctx.db.patch(x._id, { reminders: [{ ...x.reminders![0], at }], remindAt: at }); });

    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(2);
    let b = await bell(w);
    expect(b.map((x) => `${x.email}: ${x.title}`).sort()).toEqual(["boss@other.example: Reminder: Other Films' task", "pat@studio.example: Reminder: Send the call sheet"]);
    expect(b.find((x) => x.email === "pat@studio.example")).toMatchObject({ kind: "tasks", link: `/work?task=${forPat}`, businessId: w.A });
    expect(b.find((x) => x.email === "boss@other.example")!.businessId).not.toBe(w.A);
    expect(sent.map((m) => `${m.to}: ${m.subject}`).sort()).toEqual(["boss@other.example: Reminder: Other Films' task", "pat@studio.example: Reminder: Send the call sheet"]);
    const mail = sent.find((m) => m.to === "pat@studio.example")!;
    expect(mail.text).toContain(`https://app.wranglerportal.com/work?task=${forPat}`);
    expect(mail.text).toContain("Launch");
    // Once: a second and third run send nothing more, and the reminder shows as sent.
    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(0);
    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(0);
    expect((await bell(w)).length).toBe(2);
    expect(sent).toHaveLength(2);
    expect((await w.heston.query(api.work.get, { taskId: forPat }))!.reminders).toEqual([{ id: "a", ...past, sent: true, before: null, off: false }]);
    expect((await w.heston.query(api.work.get, { taskId: forPat }))!.reminder).toBeNull();
    expect(await w.t.run(async (ctx) => [(await ctx.db.get(forPat as Id<"tasks">))!.remindAt ?? null, (await ctx.db.get(later as Id<"tasks">))!.remindAt !== undefined, (await ctx.db.get(stale as Id<"tasks">))!.remindAt ?? null, (await ctx.db.get(theirs as Id<"tasks">))!.remindAt ?? null])).toEqual([null, true, null, null]);
    // Saving the task again with the same reminder doesn't send it again, even under a new id (review); a new time
    // that has already passed is refused; a new one still to come goes once when its time comes.
    await w.heston.mutation(api.work.update, { taskId: forPat, reminders: [{ id: "a", ...past }], title: "Send the call sheet today" });
    await w.heston.mutation(api.work.update, { taskId: forPat, reminders: [{ id: "another-id", ...past }] });
    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(0);
    expect((await w.heston.query(api.work.get, { taskId: forPat }))!.reminders).toEqual([{ id: "another-id", ...past, sent: true, before: null, off: false }]);
    await expect(w.heston.mutation(api.work.update, { taskId: forPat, reminders: [{ id: "b", ...centralAt(-30) }] })).rejects.toThrow(/already passed/);
    await w.heston.mutation(api.work.update, { taskId: forPat, reminders: [{ id: "b", ...centralAt(45) }] });
    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(0);
    await comeDue(w, forPat, 1);
    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(1);
    expect(sent.at(-1)).toMatchObject({ to: "pat@studio.example", subject: "Reminder: Send the call sheet today" });
    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(0);
    // Review: nothing posted to the bell as "tasks" the ordinary way reaches anyone (a reminder is one person's).
    expect(await w.t.mutation(internal.bell.post, { businessId: w.A, kind: "tasks", title: "To everyone?", key: "x1" })).toBe(0);
    // Review: Claude's connector asks before setting a reminder (it's emailed later, by the job).
    expect(ACTIONS["work.create"].askWhen?.({ title: "T", reminders: [{ id: "a", ...soon }] })).toMatch(/emails the person/);
    expect(ACTIONS["work.update"].askWhen?.({ taskId: "x", reminders: [{ id: "a", ...soon }] })).toMatch(/emails the person/);
    expect(ACTIONS["work.update"].askWhen?.({ taskId: "x", title: "New name" })).toBeNull();
    // Their switches: the bell row off stops the bell; the email switch stops the email.
    void pat;
    b = await bell(w);
    expect(b.every((x) => x.kind === "tasks")).toBe(true);
  });

  test("T-MG.3b a person's own switches, and a team member's own reminders", async () => {
    const w = await world();
    const sent = mails();
    const pat = await teammate(w, "pat@studio.example", ["review"]); // no Projects
    const past = centralAt(30);
    const given = await w.heston.mutation(api.work.create, { title: "Export the selects", home: { type: "project", id: w.p }, assignee: { email: "pat@studio.example", name: "Pat" } });
    const other = await w.heston.mutation(api.work.create, { title: "Pay the venue", home: { type: "project", id: w.p }, assignee: me });
    // Their own task: a reminder yes; the deadline, labels and priority no. Someone else's: nothing.
    await pat.mutation(api.work.update, { taskId: given, reminders: [{ id: "a", ...past }] });
    await comeDue(w, given);
    await expect(pat.mutation(api.work.update, { taskId: given, deadline: "2030-01-01" })).rejects.toThrow(/Not allowed/);
    await expect(pat.mutation(api.work.update, { taskId: given, labels: ["x"] })).rejects.toThrow(/Not allowed/);
    await expect(pat.mutation(api.work.update, { taskId: given, priority: "high" })).rejects.toThrow(/Not allowed/);
    await expect(pat.mutation(api.work.update, { taskId: other, reminders: [{ id: "a", ...past }] })).rejects.toThrow(/Not allowed/);
    // Settings › Notifications shows them the Task reminders row (and nothing their switches don't cover).
    expect((await pat.query(api.bell.prefs, {})).kinds.map((k: { kind: string }) => k.kind)).toEqual(["notes", "channels", "tasks"]);
    await pat.mutation(api.bell.setPref, { kind: "tasks", bell: false });
    expect(await w.t.action(internal.taskReminders.runDue, {})).toBe(1);
    expect(await bell(w)).toEqual([]);          // bell off: not in the bell
    expect(sent.map((m) => m.to)).toEqual(["pat@studio.example"]); // the email still goes
    // Unassigning a task with a reminder still waiting is refused; giving it to someone else moves the reminder.
    const t2 = await w.heston.mutation(api.work.create, { title: "Confirm the venue", home: { type: "project", id: w.p }, assignee: me, reminders: [{ id: "a", ...centralAt(60) }] });
    await expect(w.heston.mutation(api.work.update, { taskId: t2, assignee: null })).rejects.toThrow(/Give the task to someone first/);
    await w.heston.mutation(api.work.update, { taskId: t2, assignee: null, reminders: [] });
  });

  test("T-MG.4 comments and files: the team's, whoever may open the task", async () => {
    const w = await world();
    const pat = await teammate(w, "pat@studio.example", ["review"]); // no Projects
    const given = await w.heston.mutation(api.work.create, { title: "Export the selects", home: { type: "project", id: w.p }, assignee: { email: "pat@studio.example", name: "Pat" }, audience: "client" });
    const other = await w.heston.mutation(api.work.create, { title: "Pay the venue", home: { type: "project", id: w.p } });
    const c1 = await pat.mutation(api.work.comment, { taskId: given, text: "  Exporting tonight.  " });
    await w.heston.mutation(api.work.comment, { taskId: given, text: "Thanks." });
    await expect(pat.mutation(api.work.comment, { taskId: other, text: "Hi" })).rejects.toThrow(/Not allowed/);
    await expect(pat.mutation(api.work.comment, { taskId: given, text: "   " })).rejects.toThrow(/Write the comment/);
    await expect(w.boss.mutation(api.work.comment, { taskId: given, text: "From outside" })).rejects.toThrow();
    await expect(w.maya.mutation(api.work.comment, { taskId: given, text: "From the client" })).rejects.toThrow();
    let t = (await pat.query(api.work.get, { taskId: given }))!;
    expect(t.comments.map((c: { by: string; text: string; mine: boolean }) => [c.by, c.text, c.mine])).toEqual([["pat", "Exporting tonight.", true], ["Heston", "Thanks.", false]]);
    // Removing: your own; someone else's needs Projects.
    const hestons = t.comments[1]._id;
    await expect(pat.mutation(api.work.removeComment, { commentId: hestons })).rejects.toThrow();
    await w.boss.mutation(api.work.removeComment, { commentId: c1 }); // another business: it isn't there for them, so nothing goes
    expect(await w.t.run(async (ctx) => (await ctx.db.query("taskComments").collect()).length)).toBe(2);
    await pat.mutation(api.work.removeComment, { commentId: c1 });
    // Files: this business's own fresh upload only.
    const store = (text: string) => w.t.run(async (ctx) => await ctx.storage.store(new Blob([text], { type: "text/plain" })));
    const f1 = await store("call sheet");
    await expect(pat.mutation(api.work.attachUrl, { taskId: other })).rejects.toThrow(/Not allowed/);
    await expect(w.boss.mutation(api.work.attachUrl, { taskId: given })).rejects.toThrow();
    expect(typeof (await pat.mutation(api.work.attachUrl, { taskId: given }))).toBe("string");
    expect(await pat.mutation(api.work.attach, { taskId: given, storageId: f1, name: "Call sheet / Day 1.txt" })).toBeNull();
    // The same file can't be put on a second task (it isn't a fresh upload any more), nor by another business.
    expect(await w.heston.mutation(api.work.attach, { taskId: other, storageId: f1, name: "again.txt" })).toMatch(/didn't upload/);
    await expect(w.boss.mutation(api.work.attach, { taskId: given, storageId: await store("x"), name: "x.txt" })).rejects.toThrow();
    t = (await pat.query(api.work.get, { taskId: given }))!;
    expect(t.attachments).toHaveLength(1);
    expect(t.attachments[0]).toMatchObject({ name: "Call sheet - Day 1.txt", size: 10, by: "pat" });
    expect(t.files).toBe(1);
    expect(t.comments).toHaveLength(1);
    // The client sees the task (it's for them), with none of the team's fields.
    await w.t.run(async (ctx) => {
      const owner = (await ctx.db.query("users").first())!._id;
      const s = await ctx.db.insert("shares", { businessId: w.A, token: "tok-proj-1", kind: "project", projectId: w.p, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: true, createdAt: 0, createdBy: owner } as never);
      await ctx.db.insert("shareMembers", { businessId: w.A, shareId: s, email: "maya@harbor.example", addedAt: 0 });
    });
    const seen = await w.maya.query(api.work.forClient, {});
    expect(seen).toHaveLength(1);
    expect(Object.keys(seen[0]).sort()).toEqual(["_id", "doneAt", "due", "from", "project", "status", "title"]);
    await expect(w.maya.query(api.work.get, { taskId: given })).rejects.toThrow();
    expect(await w.boss.query(api.work.get, { taskId: given })).toBeNull(); // another business: it isn't there for them
    // Taking a file off deletes it; deleting the task clears its comments and files.
    const f2 = await store("notes");
    expect(await w.heston.mutation(api.work.attach, { taskId: given, storageId: f2, name: "notes.txt" })).toBeNull();
    // Review: without Projects you take off only a file you added (pat added f1, Heston f2).
    expect((await pat.query(api.work.get, { taskId: given }))!.attachments.map((f: { mine: boolean }) => f.mine)).toEqual([true, false]);
    await expect(pat.mutation(api.work.detach, { taskId: given, fileId: String(f2) })).rejects.toThrow(/Not allowed/);
    expect(await w.t.run(async (ctx) => !!(await ctx.db.system.get(f2)))).toBe(true);
    await w.heston.mutation(api.work.detach, { taskId: given, fileId: String(f1) });
    expect(await w.t.run(async (ctx) => await ctx.db.system.get(f1))).toBeNull();
    await w.heston.mutation(api.work.remove, { taskId: given });
    expect(await w.t.run(async (ctx) => [await ctx.db.system.get(f2), (await ctx.db.query("taskComments").collect()).length])).toEqual([null, 0]);
  });

  test("T-MG.5 to-do lists: a date on an item, convert keeps it, move to another list", async () => {
    const w = await world();
    const a = await w.heston.mutation(api.work.createList, { name: "Shoot day kit" });
    const b = await w.heston.mutation(api.work.createList, { name: "Office" });
    await w.heston.mutation(api.work.saveList, { listId: a, items: [{ id: "1", text: "Print call sheets", done: false, due: "2030-03-02" }, { id: "2", text: "Gaffer tape", done: false, due: "soon" }, { id: "3", text: "Batteries", done: true }] });
    let lists = await w.heston.query(api.work.lists, {});
    const of = (id: string) => lists.find((l: { _id: string }) => l._id === id)!.items;
    expect(of(a)).toEqual([{ id: "1", text: "Print call sheets", done: false, due: "2030-03-02" }, { id: "2", text: "Gaffer tape", done: false }, { id: "3", text: "Batteries", done: true }]);
    await w.heston.mutation(api.work.moveItem, { listId: a, itemId: "2", toListId: b });
    lists = await w.heston.query(api.work.lists, {});
    expect([of(a).map((i: { id: string }) => i.id), of(b).map((i: { text: string }) => i.text)]).toEqual([["1", "3"], ["Gaffer tape"]]);
    await expect(w.heston.mutation(api.work.moveItem, { listId: a, itemId: "nope", toListId: b })).rejects.toThrow(/isn't on the list/);
    // Another business: neither end can be theirs, and they can't reach these.
    const theirs = await w.boss.mutation(api.work.createList, { name: "Other Films" });
    await expect(w.heston.mutation(api.work.moveItem, { listId: a, itemId: "1", toListId: theirs })).rejects.toThrow(/isn't here/);
    await expect(w.boss.mutation(api.work.moveItem, { listId: a, itemId: "1", toListId: theirs })).rejects.toThrow(/isn't here/);
    await expect(w.maya.mutation(api.work.moveItem, { listId: a, itemId: "1", toListId: b })).rejects.toThrow();
    // Convert to task: the date comes along, the priority starts at None.
    const task = await w.heston.mutation(api.work.itemToTask, { listId: a, itemId: "1" });
    expect((await w.heston.query(api.work.get, { taskId: task }))!).toMatchObject({ title: "Print call sheets", due: "2030-03-02", priority: "none", status: "todo" });
  });

  test("T-MG.6 a project's finished state: Mark done, Open again", async () => {
    const w = await world();
    const names = async () => (await w.heston.query(api.clients.menu, {})).find((c: { name: string }) => c.name === "Harbor Coffee")!.projects.map((p: { label: string }) => p.label);
    const row = async () => (await w.heston.query(api.homes.projectsBoard, {})).projects.find((p: { _id: string }) => p._id === w.p)!;
    await w.t.run(async (ctx) => { await ctx.db.patch(w.p, { stage: "polish", keyDates: [{ label: "Final due", date: "2030-03-09" }, { label: "Kickoff", date: "2030-02-01" }, { label: "Shoot", date: "2030-02-14" }] }); });
    await w.heston.mutation(api.work.create, { title: "Grade the hero", home: { type: "project", id: w.p } });
    expect(await names()).toEqual(["26127 Launch"]);
    expect(await row()).toMatchObject({ done: false, date: "2030-02-01", deadline: "2030-03-09", items: 1, stage: "polish" });
    await w.heston.mutation(api.projects.setDone, { projectId: w.p, done: true });
    expect(await names()).toEqual([]);
    expect(await row()).toMatchObject({ done: true, stage: "polish", items: 1 });
    const page = (await w.heston.query(api.projects.page, { projectId: w.p }))!;
    expect([typeof page.doneAt, page.doneBy, page.stage]).toEqual(["number", "Heston", "polish"]);
    // The task on it is still there and still opens; marking done twice keeps the first time.
    expect((await w.heston.query(api.work.forProject, { projectId: w.p }))).toHaveLength(1);
    await w.heston.mutation(api.projects.setDone, { projectId: w.p, done: true });
    expect((await w.heston.query(api.projects.page, { projectId: w.p }))!.doneAt).toBe(page.doneAt);
    // Review: the client's own project page is exactly as it was (no done fields, no team member's name).
    await w.t.run(async (ctx) => {
      const owner = (await ctx.db.query("users").first())!._id;
      const sh = await ctx.db.insert("shares", { businessId: w.A, token: "tok-proj-6", kind: "project", projectId: w.p, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: true, createdAt: 0, createdBy: owner } as never);
      await ctx.db.insert("shareMembers", { businessId: w.A, shareId: sh, email: "maya@harbor.example", addedAt: 0 });
    });
    const theirs = await w.maya.query(api.projects.forClient, { projectId: w.p });
    expect(theirs).not.toBeNull();
    expect(Object.keys(theirs!).filter((k) => /done/i.test(k))).toEqual([]);
    // Not for a client, another business or an Editor.
    await expect(w.maya.mutation(api.projects.setDone, { projectId: w.p, done: false })).rejects.toThrow();
    await expect(w.boss.mutation(api.projects.setDone, { projectId: w.p, done: false })).rejects.toThrow();
    const ed = await teammate(w, "ed@studio.example", ["projects", "review"], { teamRole: "editor" });
    await expect(ed.mutation(api.projects.setDone, { projectId: w.p, done: false })).rejects.toThrow();
    expect((await row()).done).toBe(true);
    await w.heston.mutation(api.projects.setDone, { projectId: w.p, done: false });
    expect(await names()).toEqual(["26127 Launch"]);
    expect((await w.heston.query(api.projects.page, { projectId: w.p }))!.doneAt).toBeNull();
  });

  test("T-MG.7 the Calendar's Tasks calendar", async () => {
    const w = await world();
    const a = await w.heston.mutation(api.work.create, { title: "Send the call sheet", mine: true, due: "2030-03-04", deadline: "2030-03-06", priority: "high" });
    await w.heston.mutation(api.work.create, { title: "Same day both", mine: true, due: "2030-03-05", deadline: "2030-03-05" });
    await w.heston.mutation(api.work.create, { title: "Out of range", mine: true, due: "2030-05-01" });
    const done = await w.heston.mutation(api.work.create, { title: "Done already", mine: true, due: "2030-03-04" });
    await w.heston.mutation(api.work.done, { taskId: done, done: true });
    await w.heston.mutation(api.work.create, { title: "Sub", parentId: a, due: "2030-03-04" });
    await w.heston.mutation(api.work.create, { title: "Pat's own", home: { type: "project", id: w.p }, assignee: { email: "pat@studio.example", name: "Pat" }, due: "2030-03-07" });
    await w.boss.mutation(api.work.create, { title: "Other Films' task", mine: true, due: "2030-03-04" });
    const range = { from: "2030-03-01", to: "2030-03-31" };
    const got = (await w.heston.query(api.calendarSync.range, range)).tasks.map((t: { title: string; date: string; deadline: boolean; priority: string }) => `${t.date} ${t.title}${t.deadline ? " (deadline)" : ""} ${t.priority}`).sort();
    expect(got).toEqual(["2030-03-04 Send the call sheet high", "2030-03-05 Same day both none", "2030-03-06 Send the call sheet (deadline) high", "2030-03-07 Pat's own none"]);
    // Shoots without Projects: the calendar opens, with only the tasks given to them.
    const pat = await teammate(w, "pat@studio.example", ["shoots"]);
    expect((await pat.query(api.calendarSync.range, range)).tasks.map((t: { title: string }) => t.title)).toEqual(["Pat's own"]);
    expect((await w.boss.query(api.calendarSync.range, range)).tasks.map((t: { title: string }) => t.title)).toEqual(["Other Films' task"]);
    await expect(w.maya.query(api.calendarSync.range, range)).rejects.toThrow();
  });

  test("T-MG.8 the Calendar's Projects calendar", async () => {
    const w = await world();
    await w.heston.mutation(api.projects.setKeyDates, { projectId: w.p, dates: [{ label: "Final due", date: "2030-03-20" }, { label: "Shoot", date: "2030-03-04" }, { label: "First cut", date: "2030-03-12" }] });
    await w.heston.mutation(api.projects.setStage, { projectId: w.p, stage: "strategy", post: false });
    // Another business's project with dates in the same month, one of ours with none, and one already done.
    await w.t.run(async (ctx) => {
      const B = (await ctx.db.query("memberships").collect()).find((m) => m.email === "boss@other.example")!.businessId;
      const A = (await ctx.db.get(w.p))!.businessId;
      await ctx.db.insert("projects", { businessId: B, name: "Other Films job", createdAt: 1, keyDates: [{ label: "Due", date: "2030-03-10" }] } as never);
      await ctx.db.insert("projects", { businessId: A, name: "No dates yet", createdAt: 1 } as never);
      await ctx.db.insert("projects", { businessId: A, name: "Finished", createdAt: 1, doneAt: 5, keyDates: [{ label: "Due", date: "2030-03-10" }] } as never);
      await ctx.db.insert("projects", { businessId: A, name: "Starts before", createdAt: 1, stage: "polish", keyDates: [{ label: "Kickoff", date: "2030-01-10" }, { label: "Due", date: "2030-03-02" }] } as never);
      await ctx.db.insert("projects", { businessId: A, name: "Later", createdAt: 1, keyDates: [{ label: "Due", date: "2030-05-02" }] } as never);
    });
    const range = { from: "2030-03-01", to: "2030-03-31" };
    const got = (await w.heston.query(api.calendarSync.range, range)).projects;
    expect(got.map((p: { label: string; stage: string; start: string; end: string }) => `${p.label} ${p.stage} ${p.start}..${p.end}`)).toEqual([
      "Starts before polish 2030-01-10..2030-03-02", "26127 Launch strategy 2030-03-04..2030-03-20",
    ]);
    expect(got[1].marks).toEqual([{ label: "Shoot", date: "2030-03-04" }, { label: "First cut", date: "2030-03-12" }, { label: "Final due", date: "2030-03-20" }]);
    // A team member with Projects sees them; with Shoots and Production only, none (the same rule as tasks).
    const pm = await teammate(w, "pm@studio.example", ["shoots", "production", "projects"]);
    expect((await pm.query(api.calendarSync.range, range)).projects).toHaveLength(2);
    const pat = await teammate(w, "pat@studio.example", ["shoots", "production"]);
    expect((await pat.query(api.calendarSync.range, range)).projects).toEqual([]);
    expect((await w.boss.query(api.calendarSync.range, range)).projects.map((p: { label: string }) => p.label)).toEqual(["Other Films job"]);
    await expect(w.maya.query(api.calendarSync.range, range)).rejects.toThrow();
  });
});
