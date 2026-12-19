// Dec 19 (C-017, W3): holding a task or a project gives its quick edits, only where the website already allows them.
//   QE1 a task's hold menu: Rename, Status and Assign (the team), for those who may edit tasks (not an assigned-only role)
//   QE2 a project's hold menu: Rename (the project page's own rename), for those who may change projects
//   QE3 the server still decides: work.update and library.renameProject keep their own checks
//   QE4 a long press that turns into a scroll doesn't open anything (hold.tsx's slop), and nothing that can't be undone runs without asking
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");
const tasks = read("src/modules/work/Tasks.tsx");
const homes = read("src/modules/projects/Homes.tsx");

describe("QE1 a task's quick edits", () => {
  const menu = tasks.slice(tasks.indexOf("export function useTaskMenu"), tasks.indexOf("// ---------- grouping ----------"));
  it("Rename, Status and Assign sit inside the canMove block, with Date, Priority, Move and Delete", () => {
    const block = menu.slice(menu.indexOf("...(canMove ? ["));
    for (const k of ['key: "rename"', 'key: "status"', 'key: "assign"', 'key: "date"', 'key: "prio"', 'key: "home"', 'key: "delete"']) expect(block, k).toContain(k);
    expect(menu.indexOf('key: "rename"')).toBeGreaterThan(menu.indexOf("...(canMove ? ["));
    expect(menu).toContain("const canMove = !P.loading && P.perms.projects && !(P.team && assignedOnly(P.role as TeamRole));");
  });
  it("assigning offers the team and No one, and asks for the people list only when it may edit", () => {
    expect(menu).toContain('const people = useQuery(api.work.people, canMove ? {} : "skip");');
    expect(menu).toContain('[{ value: "", label: "No one" }, ...people.team.map((x) => ({ value: x.email, label: x.name }))]');
  });
  it("a rename to nothing, or to the same name, changes nothing", () => {
    expect(menu).toContain("const x = v?.title?.trim(); if (x && x !== t.title) return update({ taskId: t._id, title: x })");
  });
});

describe("QE2 a project's quick edits", () => {
  it("Rename uses library.renameProject with the plain name, for those who may change stages", () => {
    expect(homes).toContain("const renameP = useMutation(api.library.renameProject);");
    expect(homes).toMatch(/\.\.\.\(canStage \? \[\{ key: "rename", label: "Rename"/);
    expect(homes).toContain('fields: [{ key: "name", label: "Project", value: p.name }]');
    expect(read("convex/homes.ts")).toContain("_id: p._id, label: label(p), name: p.name,");
  });
});

describe("QE3 the server still decides", () => {
  it("work.update: without Projects only one's own task's status, notes, checklist and reminders", () => {
    const w = read("convex/work.ts");
    expect(w).toContain('if (t.assigneeEmail !== me.email.toLowerCase() || a.title !== undefined || a.assignee !== undefined');
  });
  it("library.renameProject needs Projects", () => {
    const l = read("convex/library.ts");
    expect(l.slice(l.indexOf("export const renameProject"), l.indexOf("export const renameProject") + 400)).toContain('await requireAll(ctx, "projects");');
  });
});

describe("QE4 safe holds", () => {
  it("a finger that moves more than 8px is a scroll; deletes ask first", () => {
    expect(read("src/ui/hold.tsx")).toContain("onPointerMove: (e) => { if (t.current.timer && Math.hypot(e.clientX - t.current.x, e.clientY - t.current.y) > SLOP) cancel(); }");
    expect(tasks).toMatch(/key: "delete"[^\n]*await ask\(\{ title: `Delete/);
  });
});

describe("QE5 (review M1) renaming with the name alone keeps the job number", () => {
  it("the hold menu's rename keeps 26127; an empty number still clears it; another business can't", async () => {
    const { world } = await import("./payHarness");
    const { anyApi } = await import("convex/server");
    process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
    const w = await world();
    await w.heston.mutation(anyApi.library.renameProject, { projectId: w.p, name: "Launch Film" });
    let p = await w.t.run((ctx) => ctx.db.get(w.p));
    expect([p?.name, p?.jobNumber]).toEqual(["Launch Film", "26127"]);
    await expect(w.boss.mutation(anyApi.library.renameProject, { projectId: w.p, name: "Mine" })).rejects.toThrow();
    await w.heston.mutation(anyApi.library.renameProject, { projectId: w.p, name: "Launch Film", jobNumber: "" });
    p = await w.t.run((ctx) => ctx.db.get(w.p));
    expect(p?.jobNumber).toBeUndefined();
  });
  it("Assign can save No one; quick add asks for people only with the server's rule", () => {
    expect(tasks).toContain('key: "who", label: "Who", type: "choice" as const, optional: true');
    expect(tasks).toContain("const canEdit = perms.projects && !(team && assignedOnly(role as TeamRole));");
  });
});
