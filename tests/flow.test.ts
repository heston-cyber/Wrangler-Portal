// Marketing › Flow (D242, Dec 22): step lists, started from an idea, that make tasks and end in a Planner post.
//   FL1 a flow's steps are cleaned and kept; two people saving at once don't overwrite each other
//   FL2 starting one makes every task and the post, due counting back, with the idea's words on the post
//   FL3 who may: Marketing and Projects both; a client's name only with Clients; tasks only to the team
//   FL4 how far along: ticked, renamed, deleted; the post made again; taking it off leaves the tasks and the post
//   FL6 (the review) names as long as a task's; the list shows 20 at a time
//   FL5 another business reaches nothing, and nothing half-made is left when a start is refused
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { world } from "./payHarness";
import { PERMS } from "../convex/lib/perms";
import { STARTERS } from "../src/modules/marketing/flow/steps";

const api = anyApi;
type W = Awaited<ReturnType<typeof world>>;
const steps = [{ id: "a", title: "Script", days: 10, note: "First line" }, { id: "b", title: "Shoot", days: 3 }, { id: "c", title: "Post it" }];
const make = (w: W, o: Record<string, unknown> = {}) => w.heston.mutation(api.mktFlow.create, { name: "Video post", steps, ...o }) as Promise<string>;
const all = <T extends "tasks" | "posts" | "postBodies" | "mktRuns">(w: W, t: T) => w.t.run(async (ctx) => ctx.db.query(t).collect());
async function team(w: W, email: string, on: string[]) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: "Mia", role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: "producer", perms: Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])), createdAt: 1 });
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 90 * 86_400_000 })}`;
  });
  return w.t.withIdentity({ subject: sub });
}
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-04T18:00:00Z") }); });
afterEach(() => { vi.useRealTimers(); });

describe("Flow", () => {
  test("FL1 steps are cleaned and kept, and nobody's save is lost", async () => {
    const w = await world();
    const id = await make(w, { name: "  ", steps: [{ id: "a", title: "  Script \n now ", days: 2.6, note: " x " }, { id: "a", title: "Same id" }, { id: "b", title: "  " }, { id: "c", title: "Late", days: 9999 }, { id: "d", title: "Early", days: -4 }] });
    expect(await w.heston.query(api.mktFlow.get, { flowId: id })).toMatchObject({ name: "Untitled flow", rev: 1, steps: [{ id: "a", title: "Script now", days: 3, note: "x" }, { id: "c", days: 365 }, { id: "d", days: 0 }] });
    expect(await w.heston.mutation(api.mktFlow.save, { flowId: id, rev: 1, name: "Reel", steps })).toEqual({ rev: 2, conflict: false });
    expect(await w.heston.mutation(api.mktFlow.save, { flowId: id, rev: 1, name: "Mine", steps: [] })).toEqual({ rev: 2, conflict: true });
    expect(await w.heston.query(api.mktFlow.get, { flowId: id })).toMatchObject({ name: "Reel", steps });
    await expect(make(w, { steps: Array.from({ length: 31 }, (_, i) => ({ id: `${i}`, title: "x" })) })).rejects.toThrow(/up to 30/);
    for (const s of STARTERS) expect((await w.heston.query(api.mktFlow.get, { flowId: await make(w, s) })).steps).toEqual(s.steps); // the ready-made ones pass as they are
  });

  test("FL2 starting from an idea makes the tasks and the post together", async () => {
    const w = await world(), flowId = await make(w);
    const ideaId = await w.heston.mutation(api.mktIdeas.create, { title: "Rooftop at dusk", text: "One long take.", link: "vimeo.com/123", tags: [] });
    const runId = await w.heston.mutation(api.mktFlow.start, { flowId, title: "", ideaId, home: { type: "client", id: w.harbor }, day: "2027-01-10", assignee: "Heston@WranglerProductions.com".toLowerCase() });
    const tasks = await all(w, "tasks");
    expect(tasks.map((t) => [t.title, t.due, t.audience, t.status, t.clientId === w.harbor, !!t.assigneeEmail])).toEqual([
      ["Script: Rooftop at dusk", "2027-01-04", "team", "todo", true, true], // ten days before is already past: due today
      ["Shoot: Rooftop at dusk", "2027-01-07", "team", "todo", true, true], ["Post it: Rooftop at dusk", undefined, "team", "todo", true, true]]);
    expect(tasks[0]!.notes).toBe("First line"); expect(tasks[0]!.order).toBeLessThan(tasks[1]!.order);
    expect(await all(w, "posts")).toMatchObject([{ title: "Rooftop at dusk", status: "idea", day: "2027-01-10", clientId: w.harbor }]);
    expect((await all(w, "postBodies"))[0]).toMatchObject({ caption: "", notes: "One long take.\n\nhttps://vimeo.com/123" });
    expect(await w.heston.query(api.mktFlow.run, { runId })).toMatchObject({ title: "Rooftop at dusk", done: 0, of: 3, idea: { name: "Rooftop at dusk" }, home: { type: "client" }, post: { status: "idea" } });
    expect((await w.heston.query(api.mktIdeas.get, { ideaId })).flows).toEqual([{ _id: runId, name: "Video post" }]);
    // The flow changes, or goes, or the idea does: what was started stays as it was.
    await w.heston.mutation(api.mktFlow.remove, { flowId }); await w.heston.mutation(api.mktIdeas.remove, { ideaId });
    expect(await w.heston.query(api.mktFlow.run, { runId })).toMatchObject({ flowId: null, idea: null, of: 3 });
  });

  test("FL3 it needs Projects too, names a client only with Clients, and gives tasks only to the team", async () => {
    const w = await world(), flowId = await make(w);
    const only = await team(w, "mia@x.example", ["marketing"]), mia = await team(w, "ana@x.example", ["marketing", "projects"]), none = await team(w, "zed@x.example", ["projects"]);
    await expect(only.mutation(api.mktFlow.start, { flowId, title: "A" })).rejects.toThrow(/Not allowed/);
    await expect(none.query(api.mktFlow.list, {})).rejects.toThrow(/Not allowed/);
    await expect(mia.mutation(api.mktFlow.start, { flowId, title: "A", home: { type: "client", id: w.harbor } })).rejects.toThrow(/Not allowed/);
    await expect(w.heston.mutation(api.mktFlow.start, { flowId, title: "A", assignee: "someone@else.example" })).rejects.toThrow(/isn't on your team/);
    for (const [day, why] of [["2027-01-03", /from today/], ["soon", /from today/]] as const) await expect(w.heston.mutation(api.mktFlow.start, { flowId, title: "A", day })).rejects.toThrow(why);
    await expect(w.heston.mutation(api.mktFlow.start, { flowId, title: " " })).rejects.toThrow(/Say what/);
    await expect(w.heston.mutation(api.mktFlow.start, { flowId: await make(w, { steps: [] }), title: "A" })).rejects.toThrow(/no steps/);
    expect([(await all(w, "tasks")).length, (await all(w, "posts")).length, (await all(w, "mktRuns")).length]).toEqual([0, 0, 0]);
    // A project whose client this person can't open: the task goes on the project, the post without the client's name.
    const projectId = await w.t.run(async (ctx) => ctx.db.insert("projects", { businessId: w.A, name: "Launch", clientId: w.harbor, createdAt: 1 }));
    const runId = await mia.mutation(api.mktFlow.start, { flowId, title: "A", home: { type: "project", id: projectId }, assignee: "ana@x.example" });
    expect((await all(w, "posts"))[0]!.clientId).toBeUndefined(); expect((await all(w, "tasks"))[0]).toMatchObject({ projectId, assigneeEmail: "ana@x.example" });
    // Without Projects: the steps as they were started and whether they're done, nothing else from the tasks.
    await w.t.run(async (ctx) => { const t = (await ctx.db.query("tasks").first())!; await ctx.db.patch(t._id, { title: "Private words", status: "doing" }); });
    const seen = await only.query(api.mktFlow.run, { runId });
    expect(JSON.stringify(seen)).not.toMatch(/Private|ana@|Launch/); expect(seen).toMatchObject({ home: null, steps: [{ title: "Script", taskId: null, due: null, who: null, doing: false }, {}, {}] });
    expect(JSON.stringify(await only.query(api.mktFlow.list, {}))).not.toMatch(/Private|ana@|Launch/);
  });

  test("FL4 it shows how far along things are, and taking it off changes nothing else", async () => {
    const w = await world(), flowId = await make(w), runId = await w.heston.mutation(api.mktFlow.start, { flowId, title: "Gym", day: "2027-02-01" });
    const [a, b] = await all(w, "tasks");
    await w.heston.mutation(api.work.done, { taskId: a!._id, done: true }); await w.heston.mutation(api.work.remove, { taskId: b!._id });
    expect(await w.heston.query(api.mktFlow.run, { runId })).toMatchObject({ done: 1, of: 2, steps: [{ done: true }, { gone: true, title: "Shoot", taskId: null }, { done: false }] });
    expect((await w.heston.query(api.mktFlow.list, {})).runs).toMatchObject([{ done: 1, of: 2, next: "Post it" }]);
    const [p] = await all(w, "posts");
    expect(await w.heston.mutation(api.mktFlow.makePost, { runId })).toBe(p!._id); // it's still there: not a second one
    await w.heston.mutation(api.posts.remove, { postId: p!._id });
    expect((await w.heston.query(api.mktFlow.run, { runId })).post).toBeNull();
    await w.heston.mutation(api.mktFlow.makePost, { runId });
    expect((await w.heston.query(api.mktFlow.run, { runId })).post).toMatchObject({ title: "Gym", status: "idea", day: "2027-02-01" });
    await w.heston.mutation(api.mktFlow.removeRun, { runId });
    expect([(await all(w, "tasks")).length, (await all(w, "posts")).length, (await all(w, "mktRuns")).length]).toEqual([2, 1, 0]);
  });

  test("FL6 (the review, Dec 22) long names fit a task, and older ones are a press away", async () => {
    const w = await world(), flowId = await make(w, { steps: [{ id: "a", title: "s".repeat(200) }] });
    const first = await w.heston.mutation(api.mktFlow.start, { flowId, title: "t".repeat(120) });
    expect((await all(w, "tasks"))[0]!.title).toHaveLength(300);
    expect((await w.heston.query(api.mktFlow.run, { runId: first })).steps[0].title).toBe("s".repeat(200)); // not renamed
    for (let i = 0; i < 20; i++) await w.heston.mutation(api.mktFlow.start, { flowId, title: `No. ${i}` });
    const some = await w.heston.query(api.mktFlow.list, {}), every = await w.heston.query(api.mktFlow.list, { show: 40 });
    expect([some.runs.length, some.more, every.runs.length, every.more]).toEqual([20, true, 21, false]);
  });

  test("FL5 another business reaches nothing", async () => {
    const w = await world(), flowId = await make(w), runId = await w.heston.mutation(api.mktFlow.start, { flowId, title: "Gym" }), other = w.boss;
    const ideaId = await w.heston.mutation(api.mktIdeas.create, { title: "Ours", text: "", link: "", tags: [] });
    expect(await other.query(api.mktFlow.list, {})).toMatchObject({ flows: [], runs: [] });
    expect([await other.query(api.mktFlow.get, { flowId }), await other.query(api.mktFlow.run, { runId })]).toEqual([null, null]);
    const mine = await other.mutation(api.mktFlow.create, { name: "Theirs", steps });
    for (const [f, a] of [["start", { flowId, title: "x" }], ["start", { flowId: mine, title: "x", ideaId }], ["start", { flowId: mine, title: "x", home: { type: "client", id: w.harbor } }], ["start", { flowId: mine, title: "x", assignee: "heston@wranglerproductions.com" }], ["save", { flowId, rev: 1, name: "x", steps: [] }], ["makePost", { runId }]] as const) await expect(other.mutation(api.mktFlow[f]!, a)).rejects.toThrow(/isn't/);
    await other.mutation(api.mktFlow.remove, { flowId }); await other.mutation(api.mktFlow.removeRun, { runId });
    expect(await w.heston.query(api.mktFlow.run, { runId })).toMatchObject({ of: 3, flowId });
    expect((await all(w, "tasks")).length).toBe(3);
  });
});
