// C-057 (Dec 19, Heston's project board recordings): a project's board. BD-T1..BD-T7.
import { describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import { world } from "./payHarness";

const api = anyApi;
type W = Awaited<ReturnType<typeof world>>;
const board = (w: W) => w.heston.query(api.boards.get, { projectId: w.p }) as Promise<any>;
const item = (b: any, name: string) => b.items.find((i: any) => i.name === name);
const task = (w: W, id: string) => w.t.run(async (ctx) => await ctx.db.get(id as any)) as Promise<any>;
async function withTeam(w: W) {
  await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: "ed@crew.example", name: "Ed", role: "team" } as any);
    await ctx.db.insert("memberships", { businessId: w.A, email: "ed@crew.example", userId: u, role: "team", perms: ["projects"], createdAt: 0 } as any);
  });
}

describe("C-057 project board", () => {
  test("BD-T1 a project starts with a board (one group, Person / Status / Date / Files); the first change saves it", async () => {
    const w = await world();
    const old = await w.heston.mutation(api.work.create, { title: "Edit", home: { type: "project", id: w.p }, audience: "team", priority: "none" } as any);
    let b = await board(w);
    expect(b.saved).toBe(false);
    expect(b.project).toBe("26127 Launch");
    expect(b.groups).toEqual([{ id: "main", name: "Tasks", color: "#579bfc" }]);
    expect(b.columns.map((c: any) => [c.name, c.kind, c.bind])).toEqual([["Person", "people", "assignee"], ["Status", "status", "status"], ["Date", "date", "due"], ["Files", "files", "files"]]);
    expect(b.subColumns.map((c: any) => c.name)).toEqual(["Owner", "Status", "Date"]);
    expect(item(b, "Edit")).toMatchObject({ _id: old, groupId: "main", subCount: 0, updates: 0, cells: { person: [], status: null, date: null, files: [] } });
    // "+" New Group goes on top, + Add Group at the bottom; each gets the next colour
    const top = await w.heston.mutation(api.boards.addGroup, { projectId: w.p, name: "Q1 launch", top: true });
    await w.heston.mutation(api.boards.addGroup, { projectId: w.p });
    b = await board(w);
    expect(b.saved).toBe(true);
    expect(b.groups.map((g: any) => g.name)).toEqual(["Q1 launch", "Tasks", "New Group"]);
    expect(b.groups[0].id).toBe(top);
    // an item with no group of its own sits in the first group
    expect(item(b, "Edit").groupId).toBe(top);
    await expect(w.heston.mutation(api.boards.addGroup, { projectId: w.p, color: "red" })).rejects.toThrow(/colour/);
    await expect(w.heston.mutation(api.boards.updateGroup, { projectId: w.p, groupId: top, name: " " })).rejects.toThrow(/Name the group/);
    expect(await w.heston.query(api.boards.get, { projectId: "nope" })).toBeNull();
  });

  test("BD-T2 items and sub-items: added in a group (end or top), moved between groups and in order; sub-items under one item", async () => {
    const w = await world();
    const g2 = await w.heston.mutation(api.boards.addGroup, { projectId: w.p, name: "Post" });
    const a = await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Script" });
    const b1 = await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Shoot" });
    const c = await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Scout", top: true });
    await expect(w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "  " })).rejects.toThrow(/Name the item/);
    await expect(w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "x", groupId: "nope" })).rejects.toThrow(/group isn't/);
    let b = await board(w);
    expect(b.items.filter((i: any) => i.groupId === "main").map((i: any) => i.name)).toEqual(["Scout", "Script", "Shoot"]);
    // it's an ordinary task on the project (Tasks and the project page show it)
    expect((await w.heston.query(api.work.forProject, { projectId: w.p })).map((t: any) => t.title)).toContain("Script");
    await w.heston.mutation(api.boards.moveItem, { taskId: b1, before: a });
    await w.heston.mutation(api.boards.moveItem, { taskId: c, groupId: g2 });
    b = await board(w);
    expect(b.items.filter((i: any) => i.groupId === "main").map((i: any) => i.name)).toEqual(["Shoot", "Script"]);
    expect(item(b, "Scout").groupId).toBe(g2);
    // sub-items
    const s1 = await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Lights", parentId: a });
    await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Lenses", parentId: a, top: true });
    b = await board(w);
    expect(item(b, "Script")).toMatchObject({ subCount: 2, subsDone: 0 });
    expect(item(b, "Script").subs.map((s: any) => s.name)).toEqual(["Lenses", "Lights"]);
    expect(Object.keys(item(b, "Script").subs[0].cells).sort()).toEqual(["date", "person", "status"]);
    expect(b.items.some((i: any) => i.name === "Lights")).toBe(false);          // not an item of its own
    await expect(w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "x", parentId: s1 })).rejects.toThrow(/isn't on this board/); // no sub-sub-items
    // a task on another project can't take this board's sub-items
    const other = await w.t.run(async (ctx) => await ctx.db.insert("projects", { businessId: w.A, name: "Other", createdAt: 0 } as any));
    const there = await w.heston.mutation(api.boards.addItem, { projectId: other, name: "Elsewhere" });
    await expect(w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "x", parentId: there })).rejects.toThrow(/isn't on this board/);
    // opening one: its columns and where it sits
    const it = await w.heston.query(api.boards.item, { taskId: s1 });
    expect(it).toMatchObject({ name: "Lights", sub: true, breadcrumb: { project: { name: "26127 Launch" }, group: { id: "main", name: "Tasks" }, parent: { _id: a, name: "Script" } } });
    expect(it.columns.map((x: any) => x.name)).toEqual(["Owner", "Status", "Date"]);
  });

  test("BD-T3 Person, Status and Date are the task's own: who it's given to, its status (Done stamps it), its date", async () => {
    const w = await world();
    await withTeam(w);
    const id = await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Grade" });
    // Status: Monday's labels, each meaning one of the task's statuses
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "status", value: "done" });
    let t = await task(w, id);
    expect(t.status).toBe("done");
    expect(t.doneAt).toBeGreaterThan(0);
    // changed elsewhere (Tasks' Done box): the board follows
    await w.heston.mutation(api.work.done, { taskId: id, done: false });
    expect(item(await board(w), "Grade").cells.status).toBeNull();
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "status", value: "waiting" });
    expect((await task(w, id)).status).toBe("waiting");
    expect(item(await board(w), "Grade").cells.status).toBe("waiting");
    await expect(w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "status", value: "nope" })).rejects.toThrow(/labels/);
    // Person: one person from the team (who the task is given to: My tasks and reminders follow it)
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "person", value: [{ email: "ED@crew.example" }] });
    t = await task(w, id);
    expect(t.assignee).toEqual({ email: "ed@crew.example", name: "Ed" });
    expect(t.assigneeEmail).toBe("ed@crew.example");
    expect(item(await board(w), "Grade").cells.person).toEqual([{ email: "ed@crew.example", name: "Ed" }]);
    await expect(w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "person", value: ["maya@harbor.example"] })).rejects.toThrow(/from the team/); // a client
    await expect(w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "person", value: ["ed@crew.example", "heston@wranglerproductions.com"] })).rejects.toThrow(/one person/);
    expect((await w.heston.query(api.boards.people, {})).map((p: any) => p.email).sort()).toEqual(["ed@crew.example", "heston@wranglerproductions.com"]);
    // Date: the task's date and time
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "date", value: "2027-01-08 14:30" });
    expect((await task(w, id)).due).toBe("2027-01-08");
    expect(item(await board(w), "Grade").cells.date).toBe("2027-01-08 14:30");
    // C-091: the time is the task's own, so it goes along when the task is moved to another day (Tasks' calendar)
    expect((await w.heston.query(api.work.get, { taskId: id }))!.dueTime).toBe("14:30");
    await w.heston.mutation(api.work.place, { taskId: id, due: "2027-01-09" });
    expect(item(await board(w), "Grade").cells.date).toBe("2027-01-09 14:30");
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "date", value: "2027-01-09" });
    expect((await w.heston.query(api.work.get, { taskId: id }))!.dueTime).toBeNull();
    // a time kept in the cell from before C-091 still shows, and goes once the task's own time is set or taken off
    await w.t.run(async (ctx) => { const t = (await ctx.db.get(id))!; await ctx.db.patch(id, { cells: { ...(t.cells ?? {}), date: "2027-01-09 09:15" } }); });
    expect(item(await board(w), "Grade").cells.date).toBe("2027-01-09 09:15");
    await w.heston.mutation(api.work.update, { taskId: id, dueTime: null });
    expect(item(await board(w), "Grade").cells.date).toBe("2027-01-09");
    await expect(w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "date", value: "Friday" })).rejects.toThrow(/Pick a date/);
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "date", value: null });
    expect((await task(w, id)).due).toBeUndefined();
    // the Status labels can be renamed and recoloured, but one must still mean Done
    await w.heston.mutation(api.boards.updateColumn, { projectId: w.p, columnId: "status", labels: [{ id: "doing", name: "Cutting", color: "#123456", means: "doing" }, { id: "done", name: "Locked", color: "#00c875", means: "done" }] });
    await expect(w.heston.mutation(api.boards.updateColumn, { projectId: w.p, columnId: "status", labels: [{ name: "Only", color: "#123456", means: "doing" }] })).rejects.toThrow(/means Done/);
  });

  test("BD-T4 the board's own columns: each kind holds only its kind; relabelling and deleting a column clear what's gone", async () => {
    const w = await world();
    await withTeam(w);
    const id = await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Cut" });
    const col = async (kind: string, name?: string) => await w.heston.mutation(api.boards.addColumn, { projectId: w.p, kind, name }) as string;
    const [txt, num, tl, tags, chk, dd, st, ppl, dt] = [await col("text", "Notes"), await col("number", "Budget"), await col("timeline"), await col("tags"), await col("checkbox"), await col("dropdown", "Deliverable"), await col("status", "Review"), await col("people", "Crew"), await col("date", "Due")];
    const set = (columnId: string, value: unknown) => w.heston.mutation(api.boards.setCell, { taskId: id, columnId, value });
    await set(txt, "  First pass  ");
    await set(num, 1250.5);
    await w.heston.mutation(api.boards.updateColumn, { projectId: w.p, columnId: num, unit: "$" });
    await set(tl, { from: "2027-01-04", to: "2027-01-08" });
    await set(tags, ["Color", "color", "Sound"]);
    await set(chk, true);
    await w.heston.mutation(api.boards.updateColumn, { projectId: w.p, columnId: dd, labels: [{ id: "a", name: "16x9", color: "#579bfc" }, { id: "b", name: "9x16", color: "#fdab3d" }] });
    await set(dd, ["a", "b", "a"]);
    const review = (await board(w)).columns.find((c: any) => c.id === st);
    expect(review.labels.map((l: any) => l.name)).toEqual(["Working on it", "Stuck", "Done"]);
    expect(review.labels[0].means).toBeUndefined();                       // its own labels, not the task's status
    await set(st, review.labels[2].id);
    expect((await task(w, id)).status).toBe("todo");
    await set(ppl, ["ed@crew.example", "heston@wranglerproductions.com"]);
    await set(dt, "2027-02-01");
    const cells = item(await board(w), "Cut").cells;
    expect(cells).toMatchObject({ [txt]: "First pass", [num]: 1250.5, [tl]: { from: "2027-01-04", to: "2027-01-08" }, [tags]: ["Color", "Sound"], [chk]: true, [dd]: ["a", "b"], [st]: review.labels[2].id, [dt]: "2027-02-01" });
    expect(cells[ppl].map((p: any) => p.email)).toEqual(["ed@crew.example", "heston@wranglerproductions.com"]);
    // each kind refuses what isn't it
    await expect(set(num, "12")).rejects.toThrow(/Type a number/);
    await expect(set(num, Number.NaN)).rejects.toThrow(/Type a number/);
    await expect(set(tl, { from: "2027-01-08", to: "2027-01-04" })).rejects.toThrow(/on or after/);
    await expect(set(dd, ["zzz"])).rejects.toThrow(/options/);
    await expect(set(chk, "yes")).rejects.toThrow(/on or off/);
    await expect(set(ppl, ["maya@harbor.example"])).rejects.toThrow(/from the team/);
    await expect(set("files", ["x"])).rejects.toThrow(/file button/);
    // a milestone is one day
    await set(tl, { from: "2027-03-01", to: "2027-03-09", milestone: true });
    expect(item(await board(w), "Cut").cells[tl]).toEqual({ from: "2027-03-01", to: "2027-03-01", milestone: true });
    // a label taken away empties the cells that had it; a deleted column takes its cells with it
    await w.heston.mutation(api.boards.updateColumn, { projectId: w.p, columnId: dd, labels: [{ id: "a", name: "16x9", color: "#579bfc" }] });
    expect(item(await board(w), "Cut").cells[dd]).toBeNull();               // the stored value no longer fits
    await w.heston.mutation(api.boards.removeColumn, { projectId: w.p, columnId: txt });
    expect(item(await board(w), "Cut").cells[txt]).toBeUndefined();        // no longer read
    expect((await board(w)).columns.some((c: any) => c.id === txt)).toBe(false);
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: chk, value: false });
    expect((await task(w, id)).cells[txt]).toBeUndefined();                // and gone once the task's cells are saved
    // a tied column only leaves the board: the task keeps its status; a Status column added again ties back (review L2)
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "status", value: "doing" });
    await w.heston.mutation(api.boards.removeColumn, { projectId: w.p, columnId: "status" });
    expect((await task(w, id)).status).toBe("doing");
    const again = await w.heston.mutation(api.boards.addColumn, { projectId: w.p, kind: "status" });
    expect((await board(w)).columns.find((c: any) => c.id === again)).toMatchObject({ bind: "status" });
    expect(item(await board(w), "Cut").cells[again]).toBe("doing");
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: again, value: "done" });
    expect((await task(w, id)).status).toBe("done");
    expect((await board(w)).columns.find((c: any) => c.id === st).bind).toBeUndefined(); // the one already there stays its own
    // width, hide, describe, move; sub-items have their own columns
    await w.heston.mutation(api.boards.updateColumn, { projectId: w.p, columnId: num, width: 9999, hidden: true, description: " money " });
    expect((await board(w)).columns.find((c: any) => c.id === num)).toMatchObject({ width: 600, hidden: true, description: "money", unit: "$" });
    await w.heston.mutation(api.boards.moveColumn, { projectId: w.p, columnId: num, before: "person" });
    expect((await board(w)).columns[0].id).toBe(num);
    const subCol = await w.heston.mutation(api.boards.addColumn, { projectId: w.p, sub: true, kind: "checkbox", name: "Checked" });
    const b = await board(w);
    expect(b.subColumns.map((c: any) => c.id)).toContain(subCol);
    expect(b.columns.map((c: any) => c.id)).not.toContain(subCol);
    await expect(w.heston.mutation(api.boards.setCell, { taskId: id, columnId: subCol, value: true })).rejects.toThrow(/column isn't on the board/);
  });

  test("BD-T5 Files columns: a file goes in its column; the main Files shows the rest; deleting the column keeps its files", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Deliver" });
    const contracts = await w.heston.mutation(api.boards.addColumn, { projectId: w.p, kind: "files", name: "Contracts" });
    await w.t.run(async (ctx) => {
      const s1 = await ctx.storage.store(new Blob(["a"])), s2 = await ctx.storage.store(new Blob(["b"]));
      const f = (sid: any, name: string, column?: string) => ({ id: String(sid), name, storageId: sid, size: 1, type: "application/pdf", by: "Heston", at: 0, ...(column ? { column } : {}) });
      await ctx.db.patch(id as any, { attachments: [f(s1, "Brief.pdf"), f(s2, "Signed.pdf", contracts)] } as any);
    });
    let cells = item(await board(w), "Deliver").cells;
    expect(cells.files.map((f: any) => f.name)).toEqual(["Brief.pdf"]);
    expect(cells[contracts].map((f: any) => f.name)).toEqual(["Signed.pdf"]);
    expect(item(await board(w), "Deliver").files).toBe(2);
    await w.heston.mutation(api.boards.removeColumn, { projectId: w.p, columnId: contracts });
    cells = item(await board(w), "Deliver").cells;
    expect(cells.files.map((f: any) => f.name)).toEqual(["Brief.pdf", "Signed.pdf"]);
  });

  test("BD-T6 groups: renamed, recoloured, moved; deleting one moves its items where you say; the last one stays", async () => {
    const w = await world();
    const post = await w.heston.mutation(api.boards.addGroup, { projectId: w.p, name: "Post" });
    const id = await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Mix", groupId: post });
    await w.heston.mutation(api.boards.updateGroup, { projectId: w.p, groupId: post, name: "Post production", color: "#A25DDC" });
    await w.heston.mutation(api.boards.moveGroup, { projectId: w.p, groupId: post, before: "main" });
    let b = await board(w);
    expect(b.groups.map((g: any) => [g.name, g.color])).toEqual([["Post production", "#a25ddc"], ["Tasks", "#579bfc"]]);
    await expect(w.heston.mutation(api.boards.removeGroup, { projectId: w.p, groupId: post })).rejects.toThrow(/move to first/);
    await w.heston.mutation(api.boards.removeGroup, { projectId: w.p, groupId: post, moveTo: "main" });
    b = await board(w);
    expect(b.groups.map((g: any) => g.id)).toEqual(["main"]);
    expect(item(b, "Mix").groupId).toBe("main");
    expect((await task(w, id)).groupId).toBe("main");
    await expect(w.heston.mutation(api.boards.removeGroup, { projectId: w.p, groupId: "main" })).rejects.toThrow(/at least one group/);
  });

  test("BD-T7 Activity, export, and a deleted project takes its board along; clients and other businesses see none of it", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Titles" });
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "status", value: "doing" });
    await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Fonts", parentId: id });
    const act = await w.heston.query(api.boards.activity, { projectId: w.p });
    expect(act.map((e: any) => e.text)).toEqual(["added the sub-item Fonts to Titles", "Titles: Status set to Working on it", "added Titles"]);
    // Updates are counted from the task (kept by work.comment)
    await w.heston.mutation(api.work.comment, { taskId: id, text: "first cut up" });
    expect(item(await board(w), "Titles").updates).toBe(1);
    expect(act[0]).toMatchObject({ by: "Heston" });
    expect((await w.heston.query(api.boards.activity, { projectId: w.p, taskId: id })).length).toBe(2);
    // export: by column (a column may be called "Name"; Owner shares Person's column); a formula stays text (review L3)
    const talent = await w.heston.mutation(api.boards.addColumn, { projectId: w.p, kind: "text", name: "Name" });
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: talent, value: "=HYPERLINK(1)" });
    const ex = await w.heston.query(api.boards.exportRows, { projectId: w.p });
    expect(ex.header).toEqual(["Group", "Name", "Sub-item of", "Person", "Status", "Date", "Files", "Name"]);
    expect(ex.rows).toEqual([["Tasks", "Titles", "", "", "Working on it", "", "", "'=HYPERLINK(1)"], ["Tasks", "Fonts", "Titles", "", "", "", "", ""]]);
    // a client never reads it (the access matrix checks every function for every caller); here, the client's own tasks
    await expect(w.maya.query(api.boards.get, { projectId: w.p })).rejects.toThrow();
    expect(await w.boss.query(api.boards.get, { projectId: w.p })).toBeNull();      // another business: not there at all
    await expect(w.boss.mutation(api.boards.addItem, { projectId: w.p, name: "x" })).rejects.toThrow(/project isn't here/);
    // nothing on the board reaches the client's portal (only tasks meant for them, without board fields)
    for (const r of await w.maya.query(api.work.forClient, {})) expect(Object.keys(r)).not.toContain("cells");
    // the project deleted: its board and Activity go too
    await w.heston.mutation(api.library.deleteProject, { projectId: w.p });
    await w.t.finishAllScheduledFunctions(() => {});
    const left = await w.t.run(async (ctx) => [(await ctx.db.query("boards").collect()).length, (await ctx.db.query("boardEvents").collect()).length]);
    expect(left).toEqual([0, 0]);
  });

  test("BD-T8 a repeating task done from the board: the next one keeps its group, not this one's board cells; a deleted task takes its Activity", async () => {
    const w = await world();
    const post = await w.heston.mutation(api.boards.addGroup, { projectId: w.p, name: "Weekly" });
    const id = await w.heston.mutation(api.boards.addItem, { projectId: w.p, name: "Backup drives", groupId: post });
    await w.heston.mutation(api.work.update, { taskId: id, repeat: { every: "week", after: false } });
    const ok = await w.heston.mutation(api.boards.addColumn, { projectId: w.p, kind: "checkbox", name: "Verified" });
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: ok, value: true });
    await w.heston.mutation(api.boards.setCell, { taskId: id, columnId: "status", value: "done" });
    const b = await board(w);
    const next = b.items.find((i: any) => i.name === "Backup drives" && !i.done);
    expect(next.groupId).toBe(post);
    expect(next.cells[ok]).toBeNull();
    expect(item(b, "Backup drives").cells[ok] ?? b.items.find((i: any) => i.done).cells[ok]).toBe(true);
    await w.heston.mutation(api.work.remove, { taskId: id });
    expect((await w.heston.query(api.boards.activity, { projectId: w.p })).some((e: any) => e.taskId === id)).toBe(false);
  });
});
