// D248 Manager step 5 (Dec 8): linking. A thing lives in ONE home; a link lets it ALSO show on another project.
//   L1 link and unlink: the thing stays where it lives; one link a pair; a project's linked items and the picker
//   L2 never across businesses: not the project, not the thing, not reading, not writing
//   L3 each kind needs its own switch as well as Projects; an Editor, a client, a vendor-less stranger: nothing
//   L4 a thing addressed to a client only links to that client's other projects; the rest link freely
//   L5 a subtask isn't linked; a thing isn't linked to the project it lives on
//   L6 deleting the thing, or the project, takes its links with it
//   L7 nothing a client reads changes when things are linked
//   L8 (review) the client rule is exact and holds afterwards too: a thing on no client; a project moved to another
//      client; a thing moved onto the project it was linked to; stale links are cleared and don't count
import { beforeAll, describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { due, world } from "./payHarness";
import { PERMS } from "../convex/lib/perms";
import { GROUP_OF, LINK_GROUPS, LINK_KINDS } from "../convex/links";
import { BUSINESS_TABLES } from "../convex/lib/tenancy";

const api = anyApi;
type W = Awaited<ReturnType<typeof world>>;
beforeAll(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com"; process.env.SITE_URL = "https://app.wranglerportal.com"; });

async function teammate(w: W, email: string, perms: string[], o: Record<string, unknown> = {}) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: "producer", perms: Object.fromEntries(PERMS.map((p) => [p, perms.includes(p)])), createdAt: 1, ...o } as never);
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return w.t.withIdentity({ subject: sub });
}
/** Two more projects in Heston's business (one for Harbor, one for another client), a cut, an invoice, and the other business's own things. */
async function things(w: W) {
  return await w.t.run(async (ctx) => {
    const B = (await ctx.db.query("businesses").collect()).find((b) => b._id !== w.A)!._id;
    const holiday = await ctx.db.insert("projects", { businessId: w.A, name: "Holiday", jobNumber: "26131", client: "Harbor Coffee", clientId: w.harbor, createdAt: 1 });
    const ssm = await ctx.db.insert("clients", { businessId: w.A, name: "SSM Health", createdAt: 1 });
    const stories = await ctx.db.insert("projects", { businessId: w.A, name: "Hospital stories", jobNumber: "26140", client: "SSM Health", clientId: ssm, createdAt: 2 });
    const cut = await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Hero film", createdAt: 0, updatedAt: 0 });
    const theirProject = await ctx.db.insert("projects", { businessId: B, name: "Their film", createdAt: 0 });
    const theirTask = await ctx.db.insert("tasks", { businessId: B, title: "Their task", status: "todo", priority: "none", audience: "team", order: 1, createdAt: 0, updatedAt: 0 });
    return { B, holiday, ssm, stories, cut, theirProject, theirTask };
  });
}
async function more(w: W) {
  const x = await things(w);
  // A real draft invoice for Harbor, on Launch (the site's own way of making one).
  const invoice = await w.heston.mutation(api.invoices.saveDraft, { clientId: w.harbor, projectId: w.p, kind: "final", title: "Final invoice", billTo: { name: "Maya Brooks", email: "maya@harbor.example", company: "Harbor Coffee" }, lines: [{ id: "a", description: "Final payment", qty: 1, unitCents: 450000 }], dueDate: due, memo: "" });
  return { ...x, invoice: invoice as string };
}
const rows = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("links").collect()).map((l) => ({ projectId: l.projectId, kind: l.kind, itemId: l.itemId, businessId: l.businessId })));

describe("Manager: linking (D248 step 5)", () => {
  test("L1 link and unlink: the thing stays where it lives", async () => {
    expect(BUSINESS_TABLES).toContain("links");
    expect(LINK_KINDS.every((k) => LINK_GROUPS.includes(GROUP_OF[k]))).toBe(true);
    const w = await world(), x = await more(w);
    const task = await w.heston.mutation(api.work.create, { title: "Confirm the venue", home: { type: "project", id: w.p } });
    const loose = await w.heston.mutation(api.work.create, { title: "Check unpaid invoices", mine: true });
    const list = await w.heston.mutation(api.work.createList, { name: "Shoot day kit" });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: task });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: task }); // twice: still one
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: loose });
    await w.heston.mutation(api.links.link, { projectId: x.stories, kind: "task", itemId: loose }); // several projects, any client
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "todoList", itemId: list });
    expect(await rows(w)).toHaveLength(4);
    expect((await rows(w)).every((r) => r.businessId === w.A)).toBe(true);
    // The task still lives on Launch, and Launch's own task list is unchanged.
    expect((await w.heston.query(api.work.get, { taskId: task }))!.home).toMatchObject({ type: "project", id: w.p });
    expect(await w.heston.query(api.work.forProject, { projectId: x.holiday })).toEqual([]);
    const linked = (await w.heston.query(api.links.forProject, { projectId: x.holiday }))!;
    expect(linked.map((l: { group: string; title: string; livesOn: string | null }) => [l.group, l.title, l.livesOn]).sort()).toEqual([["Tasks", "Check unpaid invoices", null], ["Tasks", "Confirm the venue", "26127 Launch"], ["To-do lists", "Shoot day kit", null]]);
    expect(await w.heston.query(api.links.of, { kind: "task", itemId: loose })).toEqual([{ projectId: x.stories, label: "26140 Hospital stories" }, { projectId: x.holiday, label: "26131 Holiday" }].sort((a, b) => a.label.localeCompare(b.label)));
    // The picker, for Launch: the venue task is "here"; the loose one sits in two others.
    const pick = (await w.heston.query(api.links.candidates, { projectId: w.p }))!;
    const by = (title: string) => pick.items.find((i: { title: string }) => i.title === title)!;
    expect(by("Confirm the venue")).toMatchObject({ state: "here", blocked: null });
    expect(by("Check unpaid invoices")).toMatchObject({ state: "also", alsoIn: expect.arrayContaining(["26131 Holiday", "26140 Hospital stories"]) });
    expect(by("Shoot day kit")).toMatchObject({ state: "also", alsoIn: ["26131 Holiday"] });
    expect((await w.heston.query(api.links.candidates, { projectId: x.holiday, q: "venue" }))!.items.map((i: { title: string; state: string }) => [i.title, i.state])).toEqual([["Confirm the venue", "linked"]]);
    // Unlink: the link goes, the task doesn't.
    await w.heston.mutation(api.links.unlink, { projectId: x.holiday, kind: "task", itemId: task });
    expect(await rows(w)).toHaveLength(3);
    expect((await w.heston.query(api.work.get, { taskId: task }))!.title).toBe("Confirm the venue");
  });

  test("L2 never across businesses", async () => {
    const w = await world(), x = await more(w);
    const task = await w.heston.mutation(api.work.create, { title: "Ours", mine: true });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: task });
    // Their thing onto our project; our thing onto their project; as either owner.
    await expect(w.heston.mutation(api.links.link, { projectId: w.p, kind: "task", itemId: x.theirTask })).rejects.toThrow(/isn't here any more/);
    await expect(w.heston.mutation(api.links.link, { projectId: x.theirProject, kind: "task", itemId: task })).rejects.toThrow(/project isn't here/);
    await expect(w.boss.mutation(api.links.link, { projectId: w.p, kind: "task", itemId: x.theirTask })).rejects.toThrow(/project isn't here/);
    await expect(w.boss.mutation(api.links.link, { projectId: x.theirProject, kind: "task", itemId: task })).rejects.toThrow(/isn't here any more/);
    await expect(w.boss.mutation(api.links.unlink, { projectId: x.holiday, kind: "task", itemId: task })).rejects.toThrow(/project isn't here/);
    expect(await w.boss.query(api.links.forProject, { projectId: x.holiday })).toBeNull();
    expect(await w.boss.query(api.links.candidates, { projectId: x.holiday })).toBeNull();
    expect(await w.boss.query(api.links.of, { kind: "task", itemId: task })).toEqual([]);
    // Their picker never offers ours, and ours never theirs.
    expect((await w.boss.query(api.links.candidates, { projectId: x.theirProject }))!.items.map((i: { title: string }) => i.title)).toEqual(["Their task"]);
    expect((await w.heston.query(api.links.candidates, { projectId: w.p }))!.items.some((i: { title: string }) => i.title === "Their task")).toBe(false);
    expect(await rows(w)).toEqual([{ projectId: x.holiday, kind: "task", itemId: task, businessId: w.A }]);
  });

  test("L3 each kind needs its own switch; an Editor and a client get nothing", async () => {
    const w = await world(), x = await more(w);
    const task = await w.heston.mutation(api.work.create, { title: "Grade the hero", mine: true });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: task });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "invoice", itemId: x.invoice });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "cut", itemId: x.cut });
    // Projects only: tasks yes; invoices (Finances) and cuts (Review) are neither listed nor linkable nor removable.
    const pat = await teammate(w, "pat@studio.example", ["projects"]);
    expect((await pat.query(api.links.forProject, { projectId: x.holiday }))!.map((l: { group: string }) => l.group)).toEqual(["Tasks"]);
    const pick = (await pat.query(api.links.candidates, { projectId: x.stories }))!;
    expect(pick.groups).toEqual(["Tasks", "To-do lists", "Documents", "Forms", "Canvas"]);
    expect(pick.items.every((i: { group: string }) => i.group === "Tasks")).toBe(true);
    await expect(pat.mutation(api.links.link, { projectId: x.stories, kind: "invoice", itemId: x.invoice })).rejects.toThrow(/Not allowed/);
    await expect(pat.mutation(api.links.unlink, { projectId: x.holiday, kind: "invoice", itemId: x.invoice })).rejects.toThrow(/Not allowed/);
    await expect(pat.mutation(api.links.unlink, { projectId: x.holiday, kind: "cut", itemId: x.cut })).rejects.toThrow(/Not allowed/);
    await expect(pat.query(api.links.of, { kind: "invoice", itemId: x.invoice })).rejects.toThrow(/Not allowed/);
    await pat.mutation(api.links.link, { projectId: x.stories, kind: "task", itemId: task });
    // Finances without Projects: nothing here at all.
    const bo = await teammate(w, "bo@studio.example", ["payments"]);
    await expect(bo.query(api.links.forProject, { projectId: x.holiday })).rejects.toThrow(/Not allowed/);
    await expect(bo.mutation(api.links.link, { projectId: x.stories, kind: "invoice", itemId: x.invoice })).rejects.toThrow(/Not allowed/);
    // With both, they see and link invoices.
    const fin = await teammate(w, "fin@studio.example", ["projects", "payments"]);
    expect((await fin.query(api.links.forProject, { projectId: x.holiday }))!.map((l: { group: string }) => l.group)).toEqual(["Tasks", "Invoices"]);
    // An Editor (even with the switches), a client and someone signed out.
    const ed = await teammate(w, "ed@studio.example", ["projects", "review", "payments"], { teamRole: "editor" });
    for (const who of [ed, w.maya, w.t]) {
      await expect(who.query(api.links.forProject, { projectId: x.holiday })).rejects.toThrow();
      await expect(who.query(api.links.candidates, { projectId: x.holiday })).rejects.toThrow();
      await expect(who.query(api.links.of, { kind: "task", itemId: task })).rejects.toThrow();
      await expect(who.mutation(api.links.link, { projectId: x.stories, kind: "task", itemId: task })).rejects.toThrow();
      await expect(who.mutation(api.links.unlink, { projectId: x.holiday, kind: "task", itemId: task })).rejects.toThrow();
    }
    expect(await rows(w)).toHaveLength(4);
  });

  test("L4 addressed to a client: only that client's projects. L5 no subtasks, not where it lives", async () => {
    const w = await world(), x = await more(w);
    // The invoice and the cut are Harbor's: Harbor's other project yes, SSM's no.
    for (const [kind, id] of [["invoice", x.invoice], ["cut", x.cut]] as const) {
      await expect(w.heston.mutation(api.links.link, { projectId: x.stories, kind, itemId: id })).rejects.toThrow(/belongs to another client/);
      await expect(w.heston.mutation(api.links.link, { projectId: w.p, kind, itemId: id })).rejects.toThrow(/already on this project/);
      await w.heston.mutation(api.links.link, { projectId: x.holiday, kind, itemId: id });
    }
    const pick = (await w.heston.query(api.links.candidates, { projectId: x.stories }))!;
    expect(pick.items.find((i: { title: string }) => i.title === "Hero film")).toMatchObject({ state: "also", blocked: expect.stringMatching(/another client/) });
    // A project with no client can't take a client's invoice either.
    const own = await w.t.run(async (ctx) => await ctx.db.insert("projects", { businessId: w.A, name: "Reel", createdAt: 3 }));
    await expect(w.heston.mutation(api.links.link, { projectId: own, kind: "invoice", itemId: x.invoice })).rejects.toThrow(/belongs to another client/);
    // L5
    const task = await w.heston.mutation(api.work.create, { title: "Parent", home: { type: "project", id: w.p } });
    const sub = await w.heston.mutation(api.work.create, { title: "Child", parentId: task });
    await expect(w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: sub })).rejects.toThrow(/subtask/);
    await expect(w.heston.mutation(api.links.link, { projectId: w.p, kind: "task", itemId: task })).rejects.toThrow(/already on this project/);
    await expect(w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: "nope" })).rejects.toThrow(/isn't here any more/);
    await expect(w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "nonsense", itemId: task } as never)).rejects.toThrow();
    // A cut's id passed as a task (a wrong kind for the id) finds nothing.
    await expect(w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: x.cut })).rejects.toThrow(/isn't here any more/);
  });

  test("L6 deleting the thing or the project takes its links; L7 the client's view is unchanged", async () => {
    const w = await world(), x = await more(w);
    const before = JSON.stringify([await w.maya.query(api.work.forClient, {}), await w.maya.query(api.projects.mine, {})]);
    const task = await w.heston.mutation(api.work.create, { title: "For Maya", home: { type: "project", id: w.p }, audience: "client" });
    const list = await w.heston.mutation(api.work.createList, { name: "Kit" });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: task });
    await w.heston.mutation(api.links.link, { projectId: x.stories, kind: "task", itemId: task });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "todoList", itemId: list });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "cut", itemId: x.cut });
    // L7: linking a client task into another client's project shows that other client nothing, and Maya the same as before.
    expect(JSON.stringify([(await w.maya.query(api.work.forClient, {})).filter((t: { title: string }) => t.title !== "For Maya"), await w.maya.query(api.projects.mine, {})])).toBe(before);
    expect(await w.sam.query(api.work.forClient, {})).toEqual([]);
    expect(await rows(w)).toHaveLength(4);
    await w.heston.mutation(api.work.remove, { taskId: task });
    await w.heston.mutation(api.work.removeList, { listId: list });
    expect((await rows(w)).map((r) => r.kind)).toEqual(["cut"]);
    // A thing deleted some other way just stops showing.
    await w.t.run(async (ctx) => { await ctx.db.delete(x.cut as Id<"videos">); });
    expect(await w.heston.query(api.links.forProject, { projectId: x.holiday })).toEqual([]);
  });

  test("L8 the client rule is exact, and still holds after things move", async () => {
    const w = await world(), x = await more(w);
    // An invoice addressed to someone but on no client: not onto a client's project; a project with no client, yes.
    const loose = await w.heston.mutation(api.invoices.saveDraft, { kind: "other", title: "Extra day", billTo: { name: "Maya Brooks", email: "maya@harbor.example" }, lines: [{ id: "a", description: "Extra shoot day", qty: 1, unitCents: 90000 }], dueDate: due, memo: "" });
    await expect(w.heston.mutation(api.links.link, { projectId: x.stories, kind: "invoice", itemId: loose })).rejects.toThrow(/isn't on a client yet/);
    await expect(w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "invoice", itemId: loose })).rejects.toThrow(/isn't on a client yet/);
    const own = await w.t.run(async (ctx) => await ctx.db.insert("projects", { businessId: w.A, name: "Reel", createdAt: 3 }));
    await w.heston.mutation(api.links.link, { projectId: own, kind: "invoice", itemId: loose });
    // Harbor's invoice and a task are linked to Holiday (Harbor's). Then Holiday moves to SSM.
    const task = await w.heston.mutation(api.work.create, { title: "Grade the hero", home: { type: "project", id: w.p } });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "invoice", itemId: x.invoice });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: task });
    const titles = async (p: unknown) => (await w.heston.query(api.links.forProject, { projectId: p }))!.map((l: { title: string }) => l.title).sort();
    expect(await titles(x.holiday)).toEqual(["Draft · Final invoice", "Grade the hero"]);
    await w.heston.mutation(api.homes.moveProject, { projectId: x.holiday, clientId: x.ssm });
    expect(await titles(x.holiday)).toEqual(["Grade the hero"]); // Harbor's invoice no longer shows on SSM's project
    expect(await w.heston.query(api.links.of, { kind: "invoice", itemId: x.invoice })).toEqual([]);
    const pick = (await w.heston.query(api.links.candidates, { projectId: x.holiday, group: "Invoices" }))!;
    expect(pick.items.find((i: { id: string }) => i.id === x.invoice)).toMatchObject({ state: "also", alsoIn: ["26127 Launch"], blocked: expect.stringMatching(/another client/) }); // not "linked" any more
    // The task moves onto Holiday itself: it lives there now, so it isn't "linked from elsewhere" any more.
    await w.heston.mutation(api.homes.move, { kind: "task", id: task, to: { type: "project", id: x.holiday } });
    expect(await titles(x.holiday)).toEqual([]);
    // The next link made on Holiday clears both stale rows, so only real links count.
    const other = await w.heston.mutation(api.work.create, { title: "Check unpaid invoices", mine: true });
    await w.heston.mutation(api.links.link, { projectId: x.holiday, kind: "task", itemId: other });
    expect((await rows(w)).filter((r) => r.projectId === x.holiday).map((r) => r.itemId)).toEqual([other]);
    // A deleted draft invoice takes its link with it.
    await w.heston.mutation(api.invoices.deleteDraft, { invoiceId: loose });
    expect((await rows(w)).some((r) => r.itemId === loose)).toBe(false);
  });
});
