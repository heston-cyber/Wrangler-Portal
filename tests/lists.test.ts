// C-051, C-052, C-053, C-056 (Dec 19, the Manager round): the app's to-do lists. LT-T1..LT-T8.
import { describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { world } from "./payHarness";
import { todayCentral } from "../convex/lib/bookings";
import { aisleOf } from "../convex/lib/todo";

const api = anyApi;
const day = (n: number) => { const d = new Date(`${todayCentral()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
type W = Awaited<ReturnType<typeof world>>;
const mine = (w: W) => w.heston.query(api.lists.mine, {}) as Promise<any>;
const get = (w: W, listId: string) => w.heston.query(api.lists.get, { listId }) as Promise<any>;

describe("C-051..C-056 to-do lists", () => {
  test("LT-T1 a list is made with its look and kind, kept, and counted in the smart lists", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.lists.create, { name: "  Errands ", color: 4, icon: "cart" });
    await expect(w.heston.mutation(api.lists.create, { name: " " })).rejects.toThrow(/Name the list/);
    await expect(w.heston.mutation(api.lists.create, { name: "x", color: 12 })).rejects.toThrow(/colours/);
    await expect(w.heston.mutation(api.lists.create, { name: "x", icon: "<script>" })).rejects.toThrow(/icon/);
    expect(await w.heston.mutation(api.lists.create, { name: "Fun", icon: "🎉" })).toBeTruthy();
    const a = await w.heston.mutation(api.lists.addItem, { listId: id, text: "Stamps", due: day(0), flagged: true });
    await w.heston.mutation(api.lists.addItem, { listId: id, text: "Tape", due: day(3), time: "09:30", urgent: true, tags: ["#gear", "gear", "shop"] });
    await w.heston.mutation(api.lists.addItem, { listId: id, text: "Overdue thing", due: day(-2) });
    const done = await w.heston.mutation(api.lists.addItem, { listId: id, text: "Done thing" });
    await w.heston.mutation(api.lists.completeItem, { listId: id, itemId: done, done: true });
    const m = await mine(w);
    expect(m.smart).toEqual({ today: 2, scheduled: 3, all: 3, flagged: 1, urgent: 1, completed: 1 });
    expect(m.lists.find((l: any) => l._id === id)).toMatchObject({ name: "Errands", color: 4, icon: "cart", type: "standard", count: 3 });
    const l = await get(w, id);
    expect(l.items.find((i: any) => i.text === "Tape")).toMatchObject({ time: "09:30", urgent: true, tags: ["gear", "shop"] });
    expect(l.items.find((i: any) => i.text === "Done thing").doneAt).toBeGreaterThan(0);
    expect((await w.heston.query(api.lists.smart, { kind: "today" })).map((i: any) => [i.text, i.listName])).toEqual([["Overdue thing", "Errands"], ["Stamps", "Errands"]]);
    // A time needs a day; a bad day is refused.
    await expect(w.heston.mutation(api.lists.updateItem, { listId: id, itemId: done, time: "10:00" })).rejects.toThrow(/day for the time/);
    await expect(w.heston.mutation(api.lists.updateItem, { listId: id, itemId: a, due: "tomorrow" })).rejects.toThrow(/Pick the day/);
    // Clearing the day clears its time.
    const tape = l.items.find((i: any) => i.text === "Tape").id;
    await w.heston.mutation(api.lists.updateItem, { listId: id, itemId: tape, due: null });
    expect((await get(w, id)).items.find((i: any) => i.id === tape).time).toBeUndefined();
  });

  test("LT-T2 the website's list page keeps what the app added (notes, flags, tags) when it saves", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.lists.create, { name: "Prep" });
    await w.heston.mutation(api.lists.addItem, { listId: id, text: "Batteries", note: "AA and 9V", flagged: true, tags: ["gear"] });
    const site = (await w.heston.query(api.work.lists, {})).find((l: any) => l._id === id);
    await w.heston.mutation(api.work.saveList, { listId: id, items: site.items.map((i: any) => ({ ...i, text: `${i.text}!` })) });
    expect((await get(w, id)).items[0]).toMatchObject({ text: "Batteries!", note: "AA and 9V", flagged: true, tags: ["gear"] });
  });

  test("LT-T3 completing a whole list archives it; it can be restored; 30 days later it's deleted for good", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.lists.create, { name: "Wrap" });
    await w.heston.mutation(api.lists.addItem, { listId: id, text: "Return lenses" });
    const r = await w.heston.mutation(api.lists.complete, { listId: id });
    let m = await mine(w);
    expect(m.lists.some((l: any) => l._id === id)).toBe(false);
    expect(m.archived[0]).toMatchObject({ _id: id, name: "Wrap" });
    expect(r.deletesAt - m.archived[0].completedAt).toBe(30 * 86_400_000);
    expect((await w.heston.query(api.work.lists, {})).some((l: any) => l._id === id)).toBe(false); // off the website's list too
    await expect(w.heston.mutation(api.lists.addItem, { listId: id, text: "x" })).rejects.toThrow(/Restore it/);
    await w.heston.mutation(api.lists.restore, { listId: id });
    m = await mine(w);
    expect(m.lists.some((l: any) => l._id === id)).toBe(true);
    expect(m.archived).toEqual([]);
    // The sweep deletes only lists completed more than 30 days ago.
    await w.heston.mutation(api.lists.complete, { listId: id });
    const keep = await w.heston.mutation(api.lists.create, { name: "Recent" });
    await w.heston.mutation(api.lists.complete, { listId: keep });
    await w.t.run(async (ctx) => { await ctx.db.patch(id as never, { completedAt: Date.now() - 31 * 86_400_000 } as never); });
    expect(await w.t.mutation(anyApi.lists.sweepArchived as any, {})).toBe(1);
    expect((await mine(w)).archived.map((l: any) => l.name)).toEqual(["Recent"]);
  });

  test("LT-T4 templates: save a list as one, start a new list from it (unticked, no dates)", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.lists.create, { name: "Shoot day", color: 2, icon: "camera" });
    await w.heston.mutation(api.lists.addItem, { listId: id, text: "Charge batteries", due: day(1), note: "All of them" });
    const it = await w.heston.mutation(api.lists.addItem, { listId: id, text: "Format cards" });
    await w.heston.mutation(api.lists.completeItem, { listId: id, itemId: it, done: true });
    const tpl = await w.heston.mutation(api.lists.saveTemplate, { listId: id, name: "Shoot checklist" });
    expect(await w.heston.query(api.lists.templates, {})).toEqual([expect.objectContaining({ _id: tpl, name: "Shoot checklist", color: 2, icon: "camera", type: "standard", count: 2 })]);
    const copy = await w.heston.mutation(api.lists.create, { name: "", templateId: tpl });
    const l = await get(w, copy);
    expect(l).toMatchObject({ name: "Shoot checklist", color: 2, icon: "camera" });
    expect(l.items.map((i: any) => [i.text, i.done, i.due ?? null, i.note ?? null])).toEqual([["Charge batteries", false, null, "All of them"], ["Format cards", false, null, null]]);
    await w.heston.mutation(api.lists.removeTemplate, { templateId: tpl });
    expect(await w.heston.query(api.lists.templates, {})).toEqual([]);
  });

  test("LT-T5 a smart list fills itself from its rules and can't be written to", async () => {
    const w = await world();
    const a = await w.heston.mutation(api.lists.create, { name: "A" });
    await w.heston.mutation(api.lists.addItem, { listId: a, text: "Flag me", flagged: true, tags: ["client"] });
    await w.heston.mutation(api.lists.addItem, { listId: a, text: "Plain" });
    await expect(w.heston.mutation(api.lists.create, { name: "S", type: "smart" })).rejects.toThrow(/smart list gathers/);
    const s = await w.heston.mutation(api.lists.create, { name: "Client flags", type: "smart", rules: { flagged: true, tags: ["client"] } });
    expect((await get(w, s)).items.map((i: any) => [i.text, i.listName])).toEqual([["Flag me", "A"]]);
    expect((await mine(w)).lists.find((l: any) => l._id === s).count).toBe(1);
    await expect(w.heston.mutation(api.lists.addItem, { listId: s, text: "x" })).rejects.toThrow(/fills itself/);
    await expect(w.heston.mutation(api.lists.update, { listId: a, type: "smart", rules: { flagged: true } })).rejects.toThrow(/can't become a smart list/);
  });

  test("LT-T6 groceries: items go to their aisle; Auto-categorize sorts the rest; sections stay tidy", async () => {
    expect(aisleOf("2 avocados")).toBe("Produce");
    expect(aisleOf("Oat milk")).toBe("Dairy & eggs");
    expect(aisleOf("gaff tape")).toBe("Other");
    const w = await world();
    const g = await w.heston.mutation(api.lists.create, { name: "Groceries", type: "groceries" });
    await w.heston.mutation(api.lists.addItem, { listId: g, text: "Bananas" });
    await w.heston.mutation(api.lists.addItem, { listId: g, text: "Bread" });
    let l = await get(w, g);
    expect(l.sections.map((s: any) => s.name)).toEqual(["Produce", "Bakery"]);
    expect(l.items.map((i: any) => l.sections.find((s: any) => s.id === i.section).name)).toEqual(["Produce", "Bakery"]);
    // A standard list's items, sorted on asking.
    const s = await w.heston.mutation(api.lists.create, { name: "Mixed" });
    await w.heston.mutation(api.lists.addItem, { listId: s, text: "Eggs" });
    expect(await w.heston.mutation(api.lists.autoCategorize, { listId: s })).toEqual({ moved: 1 });
    // Removing a section leaves its items, unsectioned.
    await w.heston.mutation(api.lists.update, { listId: g, sections: [l.sections[1]] });
    l = await get(w, g);
    expect(l.items.find((i: any) => i.text === "Bananas").section).toBeUndefined();
    await expect(w.heston.mutation(api.lists.updateItem, { listId: g, itemId: l.items[0].id, section: "nope" })).rejects.toThrow(/section/);
  });

  test("LT-T7 lists live in projects and inside tasks; a deleted task leaves its lists loose", async () => {
    const w = await world();
    const taskId = await w.heston.mutation(api.work.create, { title: "Color pass", home: { type: "project", id: w.p }, audience: "team", priority: "none" } as any);
    const inTask = await w.heston.mutation(api.lists.create, { name: "Grade notes", taskId });
    expect(await get(w, inTask)).toMatchObject({ taskId, projectId: w.p });
    expect((await w.heston.query(api.lists.forTask, { taskId })).map((l: any) => l.name)).toEqual(["Grade notes"]);
    const inProject = await w.heston.mutation(api.lists.create, { name: "Deliverables", projectId: w.p });
    expect((await get(w, inProject)).projectId).toBe(w.p);
    await expect(w.heston.mutation(api.lists.create, { name: "x", projectId: "nope" })).rejects.toThrow(/project isn't here/);
    // Moving a list out of its task.
    await w.heston.mutation(api.lists.update, { listId: inTask, taskId: null });
    expect((await get(w, inTask)).taskId).toBeNull();
    await w.heston.mutation(api.lists.update, { listId: inTask, taskId });
    await w.heston.mutation(api.work.remove, { taskId });
    expect(await get(w, inTask)).toMatchObject({ taskId: null, projectId: w.p });
  });

  test("LT-T8 order: items reorder by id, unknown ids are ignored, missing ones keep their place at the end", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.lists.create, { name: "Order" });
    const a = await w.heston.mutation(api.lists.addItem, { listId: id, text: "a" });
    const b = await w.heston.mutation(api.lists.addItem, { listId: id, text: "b" });
    const c = await w.heston.mutation(api.lists.addItem, { listId: id, text: "c" });
    const d = await w.heston.mutation(api.lists.addItem, { listId: id, text: "d", after: a });
    expect((await get(w, id)).items.map((i: any) => i.text)).toEqual(["a", "d", "b", "c"]);
    await w.heston.mutation(api.lists.reorderItems, { listId: id, itemIds: [c, "ghost", a, c] });
    expect((await get(w, id)).items.map((i: any) => i.text)).toEqual(["c", "a", "d", "b"]);
    await w.heston.mutation(api.lists.removeItem, { listId: id, itemId: d });
    expect((await get(w, id)).items.map((i: any) => i.id)).toEqual([c, a, b]);
    // Clients never reach any of it.
    await expect(w.maya.query(api.lists.mine, {})).rejects.toThrow();
    await expect(w.boss.query(api.lists.get, { listId: id })).rejects.toThrow(/isn't here/);
    void vi;
  });
});
