// D248 step 6 (Dec 14): the new project page (S9 1236:155501).
//   PP1 the line under the title and the notes (text, headings, checklists) save on the project and come back on
//       the owner's page; the client's view of the project doesn't carry them
//   PP2 what lives on the project, by kind: tasks (open ones, done ones counted), to-do lists, canvases, invoices
//       (no void ones), shoots; each kind only for someone with its own switch
//   PP3 an Editor, a client, a stranger and someone signed out get nothing and change nothing
//   PP4 another business's owner gets nothing back for this project, and can't write its notes
import { beforeAll, describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import { due, world } from "./payHarness";
import { PERMS } from "../convex/lib/perms";

const api = anyApi;
type W = Awaited<ReturnType<typeof world>>;
beforeAll(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com"; process.env.SITE_URL = "https://app.wranglerportal.com"; });

async function teammate(w: W, email: string, perms: string[], o: Record<string, unknown> = {}) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: "producer", perms: Object.fromEntries(PERMS.map((p) => [p, perms.includes(p)])), createdAt: 1, ...o } as never);
    if (o.teamRole === "editor") await ctx.db.insert("projectTeam", { businessId: w.A, projectId: w.p, userId: u, createdAt: 1 } as never);
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return w.t.withIdentity({ subject: sub });
}

async function stuff(w: W) {
  const open = await w.heston.mutation(api.work.create, { title: "Apply Maya's notes", home: { type: "project", id: w.p } });
  const shut = await w.heston.mutation(api.work.create, { title: "Export the 15s", home: { type: "project", id: w.p } });
  await w.heston.mutation(api.work.done, { taskId: shut, done: true });
  await w.heston.mutation(api.work.create, { title: "Somewhere else", mine: true });
  const list = await w.heston.mutation(api.work.createList, { name: "Punch list", home: { type: "project", id: w.p } });
  const draft = await w.heston.mutation(api.invoices.saveDraft, { clientId: w.harbor, projectId: w.p, kind: "final", title: "Final invoice", billTo: { name: "Maya Brooks", email: "maya@harbor.example", company: "Harbor Coffee" }, lines: [{ id: "a", description: "Final payment", qty: 1, unitCents: 450000 }], dueDate: due, memo: "" });
  await w.t.run(async (ctx) => {
    await ctx.db.insert("canvases", { businessId: w.A, projectId: w.p, name: "Mood board", kind: "mood", items: [], rev: 0, files: [], createdAt: 1, updatedAt: 2 } as never);
    await ctx.db.insert("shoots", { businessId: w.A, projectId: w.p, date: "2026-10-14", call: "08:00", location: "Roastery", prepare: [], crew: [{ name: "Jordan Ellis", role: "Shooter" }], status: "scheduled", history: [], createdAt: 1, updatedAt: 1 } as never);
    await ctx.db.insert("invoices", { businessId: w.A, projectId: w.p, clientId: w.harbor, kind: "other", title: "Voided one", billTo: { name: "Maya", email: "maya@harbor.example" }, lines: [], totalCents: 100, amountPaidCents: 0, amountRemainingCents: 0, dueDate: due, status: "void", createdAt: 1, updatedAt: 1, createdBy: "x", history: [] } as never);
  });
  return { open, shut, list, draft };
}

describe("The project page (D248 step 6)", () => {
  test("PP1 the description and notes save and come back", async () => {
    const w = await world();
    await w.heston.mutation(api.projects.setDescription, { projectId: w.p, text: "  Launch campaign for Harbor Coffee.\n 3 videos.  " });
    const blocks = [{ id: "a", type: "h", text: "Shoot plan" }, { id: "b", type: "text", text: "Two cameras." }, { id: "c", type: "check", text: "Book the roastery", done: true }];
    await w.heston.mutation(api.projects.setNotes, { projectId: w.p, blocks });
    const page = await w.heston.query(api.projects.page, { projectId: w.p });
    expect(page.description).toBe("Launch campaign for Harbor Coffee. 3 videos.");
    expect(page.notes).toEqual(blocks);
    await expect(w.heston.mutation(api.projects.setDescription, { projectId: w.p, text: "x".repeat(401) })).rejects.toThrow();
    await w.heston.mutation(api.projects.setNotes, { projectId: w.p, blocks: [{ id: "z", type: "text", text: "y".repeat(2500) }] }); // a line keeps its first 2,000 characters
    expect((await w.heston.query(api.projects.page, { projectId: w.p })).notes[0].text).toHaveLength(2000);
    await expect(w.heston.mutation(api.projects.setNotes, { projectId: w.p, blocks: Array.from({ length: 301 }, (_, i) => ({ id: String(i), type: "text", text: "." })) })).rejects.toThrow();
    // Cleared: empty again.
    await w.heston.mutation(api.projects.setNotes, { projectId: w.p, blocks: [] });
    await w.heston.mutation(api.projects.setDescription, { projectId: w.p, text: "" });
    const again = await w.heston.query(api.projects.page, { projectId: w.p });
    expect(again.notes).toEqual([]);
    expect(again.description).toBeNull();
    // The client's own view of the project carries neither.
    await w.heston.mutation(api.projects.setNotes, { projectId: w.p, blocks });
    const theirs = JSON.stringify(await w.maya.query(api.projects.forClient, { projectId: w.p }).catch(() => null));
    expect(theirs).not.toContain("Book the roastery");
    expect(theirs).not.toContain("Shoot plan");
  });

  test("PP2 what lives on the project, by kind, each with its own switch", async () => {
    const w = await world(), x = await stuff(w);
    const all = await w.heston.query(api.projectItems.forProject, { projectId: w.p });
    expect(all.tasks.done).toBe(1);
    expect(all.tasks.rows.map((t: { title: string }) => t.title)).toEqual(["Apply Maya's notes"]);
    expect(all.todoLists).toEqual([{ id: x.list, name: "Punch list", done: 0, total: 0 }]);
    expect(all.canvases.map((c: { name: string }) => c.name)).toEqual(["Mood board"]);
    expect(all.invoices.map((i: { title: string; status: string }) => [i.title, i.status])).toEqual([["Final invoice", "draft"]]);
    expect(all.shoots).toEqual([expect.objectContaining({ date: "2026-10-14", crew: ["Jordan Ellis (Shooter)"] })]);
    // Projects alone: tasks, lists and canvases; no invoices, shoots, proposals or estimates.
    const pat = await teammate(w, "pat@studio.example", ["projects"]);
    const p = await pat.query(api.projectItems.forProject, { projectId: w.p });
    expect(p.tasks.rows).toHaveLength(1);
    expect([p.invoices, p.quotes, p.shoots, p.shotLists, p.proposals, p.estimates]).toEqual([null, null, null, null, null, null]);
    // With Finances and Shoots too.
    const fin = await teammate(w, "fin@studio.example", ["projects", "payments", "shoots"]);
    const f = await fin.query(api.projectItems.forProject, { projectId: w.p });
    expect(f.invoices).toHaveLength(1);
    expect(f.invoices[0].totalCents).toBeNull(); // R9: no amounts without "See what a project is worth"
    const val = await teammate(w, "val@studio.example", ["projects", "payments", "value"]);
    expect((await val.query(api.projectItems.forProject, { projectId: w.p })).invoices[0].totalCents).toBeGreaterThan(0);
    expect(f.shoots).toHaveLength(1);
    expect(f.estimates).toBeNull();
    // Finances without Projects: nothing at all.
    const bo = await teammate(w, "bo@studio.example", ["payments", "shoots"]);
    await expect(bo.query(api.projectItems.forProject, { projectId: w.p })).rejects.toThrow(/Not allowed/);
  });

  test("PP3 an Editor, a client and a stranger get nothing and change nothing", async () => {
    const w = await world();
    await stuff(w);
    await w.heston.mutation(api.projects.setNotes, { projectId: w.p, blocks: [{ id: "a", type: "text", text: "Ours" }] });
    const ed = await teammate(w, "ed@studio.example", ["projects", "review", "payments", "shoots"], { teamRole: "editor" });
    for (const who of [ed, w.maya, w.sam, w.t]) {
      await expect(who.query(api.projectItems.forProject, { projectId: w.p })).rejects.toThrow();
      await expect(who.mutation(api.projects.setNotes, { projectId: w.p, blocks: [] })).rejects.toThrow();
      await expect(who.mutation(api.projects.setDescription, { projectId: w.p, text: "Theirs" })).rejects.toThrow();
    }
    const page = await w.heston.query(api.projects.page, { projectId: w.p });
    expect(page.notes).toEqual([{ id: "a", type: "text", text: "Ours" }]);
    expect(page.description).toBeNull();
  });

  test("PP4 another business's owner gets nothing back and writes nothing", async () => {
    const w = await world();
    await stuff(w);
    expect(await w.boss.query(api.projectItems.forProject, { projectId: w.p })).toBeNull();
    await expect(w.boss.mutation(api.projects.setNotes, { projectId: w.p, blocks: [{ id: "a", type: "text", text: "Theirs" }] })).rejects.toThrow();
    await expect(w.boss.mutation(api.projects.setDescription, { projectId: w.p, text: "Theirs" })).rejects.toThrow();
    const page = await w.heston.query(api.projects.page, { projectId: w.p });
    expect(page.notes).toEqual([]);
    expect(page.description).toBeNull();
  });
});
