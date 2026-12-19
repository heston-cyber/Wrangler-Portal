// C-051, C-052, C-053, C-056 (Dec 19, the Manager round): to-do lists the way the app shows them (like Apple's
// Reminders), on the same todoLists rows the website's To-do lists page uses (work.ts).
//   - Lists are kept per business. A list can stand on its own, sit in a project, or sit inside a task (a checklist).
//   - Smart lists: Today, Scheduled, All, Flagged, Urgent and Completed are counted across every live list; a list of
//     type "smart" fills itself from its rules.
//   - A whole list can be checked off: it's archived (Completed) and deleted for good 30 days later unless restored.
//   - New List: a name, colour (0-11), icon, type (standard, groceries, smart), or start from a saved template.
// Who: the owner and team members with the Projects switch (the same as the website's To-do lists).
import { v, ConvexError } from "convex/values";
import { internalMutation, mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll } from "./lib/access";
import { todayCentral } from "./lib/bookings";
import { homeChip } from "./creative";
import { dropLinksOf } from "./lib/links";
import { isDay, TIME } from "./lib/tasks";
import { MAX_ITEMS, aisleOf, cleanExtras, cleanTags } from "./lib/todo";

type Ctx = QueryCtx | MutationCtx;
type List = Doc<"todoLists">;
type Item = List["items"][number];
const DAY = 86_400_000;
export const KEEP_ARCHIVED_DAYS = 30;
const PERM = "projects" as const;
const SMART = ["today", "scheduled", "all", "flagged", "urgent", "completed"] as const;
type Smart = (typeof SMART)[number];

const typeArg = v.union(v.literal("standard"), v.literal("groceries"), v.literal("smart"));
const rulesArg = v.object({ due: v.optional(v.union(v.literal("today"), v.literal("scheduled"), v.literal("overdue"))), flagged: v.optional(v.boolean()), urgent: v.optional(v.boolean()), tags: v.optional(v.array(v.string())) });
type Rules = NonNullable<List["rules"]>;

const tidy = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const who = (me: { name?: string | null; email: string }) => me.name?.trim() || me.email;
const newId = () => { const b = new Uint8Array(8); crypto.getRandomValues(b); return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""); };

function cleanColor(c: number | undefined) {
  if (c === undefined) return undefined;
  if (!Number.isInteger(c) || c < 0 || c > 11) throw new ConvexError("Pick one of the colours.");
  return c;
}
/** An icon from the portal's icon set (its name) or one emoji. */
function cleanIcon(i: string | undefined) {
  if (i === undefined) return undefined;
  const s = i.trim();
  if (!s) return undefined;
  if (/^[a-z0-9-]{1,30}$/.test(s)) return s;
  if (s.length <= 8 && /\p{Extended_Pictographic}/u.test(s) && !/[\p{L}\p{N}<>]/u.test(s.replace(/\p{Extended_Pictographic}/gu, ""))) return s;
  throw new ConvexError("Pick an icon or one emoji.");
}
function cleanRules(r: Rules | undefined): Rules | undefined {
  if (!r) return undefined;
  const tags = cleanTags(r.tags);
  const out: Rules = { ...(r.due ? { due: r.due } : {}), ...(r.flagged ? { flagged: true } : {}), ...(r.urgent ? { urgent: true } : {}), ...(tags ? { tags } : {}) };
  return Object.keys(out).length ? out : undefined;
}
function cleanSections(s: Array<{ id: string; name: string }> | undefined) {
  if (!s) return undefined;
  if (s.length > 30) throw new ConvexError("A list holds up to 30 sections.");
  return s.map((x) => ({ id: tidy(x.id, 40) || newId(), name: tidy(x.name, 40) || "Section" }));
}

async function listOf(ctx: Ctx, listId: string): Promise<List> {
  const id = ctx.db.normalizeId("todoLists", listId);
  const l = id ? await ctx.db.get(id) : null;
  if (!l) throw new ConvexError("That list isn't here any more.");
  return l;
}
/** C-056: where a list lives: a project, a task, or nowhere (loose). */
async function parentFields(ctx: MutationCtx, a: { projectId?: string | null; taskId?: string | null }) {
  const out: { projectId?: Id<"projects">; taskId?: Id<"tasks"> } = {};
  if (a.projectId) {
    const id = ctx.db.normalizeId("projects", a.projectId);
    if (!id || !(await ctx.db.get(id))) throw new ConvexError("That project isn't here any more.");
    out.projectId = id;
  }
  if (a.taskId) {
    const id = ctx.db.normalizeId("tasks", a.taskId);
    const t = id ? await ctx.db.get(id) : null;
    if (!t || t.audience !== "team") throw new ConvexError("That task isn't here any more.");
    out.taskId = t._id;
    if (!out.projectId && t.projectId) out.projectId = t.projectId; // a task's list sits in the task's project too
  }
  return out;
}

// ---------- smart lists ----------

const isLive = (l: List) => !l.completedAt;
function matches(it: Item, kind: Smart, today: string): boolean {
  if (kind === "completed") return it.done;
  if (it.done) return false;
  if (kind === "all") return true;
  if (kind === "today") return !!it.due && it.due <= today; // today's and overdue, as Reminders does
  if (kind === "scheduled") return !!it.due;
  if (kind === "flagged") return !!it.flagged;
  return !!it.urgent;
}
function byRules(it: Item, r: Rules | undefined, today: string): boolean {
  if (it.done || !r) return false;
  if (r.due === "today" && !(it.due && it.due === today)) return false;
  if (r.due === "overdue" && !(it.due && it.due < today)) return false;
  if (r.due === "scheduled" && !it.due) return false;
  if (r.flagged && !it.flagged) return false;
  if (r.urgent && !it.urgent) return false;
  if (r.tags?.length && !r.tags.some((t) => it.tags?.includes(t))) return false;
  return true;
}
const itemOut = (it: Item, l?: List) => ({ ...it, ...(l ? { listId: l._id, listName: l.name, listColor: l.color ?? 0 } : {}) });

// ---------- reading ----------

/** The to-do dashboard: smart counts, the live lists, and the archive (with when each goes for good). */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, PERM);
    const today = todayCentral();
    const all = await ctx.db.query("todoLists").collect();
    const live = all.filter(isLive);
    const plain = live.filter((l) => l.type !== "smart");
    const smart = Object.fromEntries(SMART.map((k) => [k, plain.reduce((n, l) => n + l.items.filter((i) => matches(i, k, today)).length, 0)])) as Record<Smart, number>;
    const lists = [];
    for (const l of live.sort((a, b) => (a.order ?? a.createdAt) - (b.order ?? b.createdAt))) {
      const count = l.type === "smart" ? plain.reduce((n, x) => n + x.items.filter((i) => byRules(i, l.rules, today)).length, 0) : l.items.filter((i) => !i.done).length;
      lists.push({ _id: l._id, name: l.name, color: l.color ?? 0, icon: l.icon ?? null, type: l.type ?? "standard", count, projectId: l.projectId ?? null, taskId: l.taskId ?? null, home: await homeChip(ctx, l), updatedAt: l.updatedAt });
    }
    const archived = all.filter((l) => l.completedAt).sort((a, b) => b.completedAt! - a.completedAt!)
      .map((l) => ({ _id: l._id, name: l.name, color: l.color ?? 0, icon: l.icon ?? null, count: l.items.length, completedAt: l.completedAt!, deletesAt: l.completedAt! + KEEP_ARCHIVED_DAYS * DAY }));
    return { smart, lists, archived };
  },
});

/** One list with its items. A smart list's items are gathered from the other lists (each says which list it's on). */
export const get = query({
  args: { listId: v.string() },
  handler: async (ctx, { listId }) => {
    await requireAll(ctx, PERM);
    const l = await listOf(ctx, listId);
    const today = todayCentral();
    let items: Array<ReturnType<typeof itemOut>>;
    if (l.type === "smart") {
      items = [];
      for (const x of await ctx.db.query("todoLists").collect()) if (isLive(x) && x.type !== "smart") for (const it of x.items) if (byRules(it, l.rules, today)) items.push(itemOut(it, x));
    } else items = l.items.map((it) => itemOut(it));
    return {
      _id: l._id, name: l.name, color: l.color ?? 0, icon: l.icon ?? null, type: l.type ?? "standard", rules: l.rules ?? null, sections: l.sections ?? [],
      showCompleted: !!l.showCompleted, completedAt: l.completedAt ?? null, deletesAt: l.completedAt ? l.completedAt + KEEP_ARCHIVED_DAYS * DAY : null,
      projectId: l.projectId ?? null, taskId: l.taskId ?? null, home: await homeChip(ctx, l), items, updatedAt: l.updatedAt,
    };
  },
});

/** A smart list's items across every live list: Today (and overdue), Scheduled, All, Flagged, Urgent, Completed. */
export const smart = query({
  args: { kind: v.union(...SMART.map((k) => v.literal(k))) },
  handler: async (ctx, { kind }) => {
    await requireAll(ctx, PERM);
    const today = todayCentral();
    const out = [];
    for (const l of await ctx.db.query("todoLists").collect()) if (isLive(l) && l.type !== "smart") for (const it of l.items) if (matches(it, kind, today)) out.push(itemOut(it, l));
    return out.sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || (a.time ?? "").localeCompare(b.time ?? "")).slice(0, 1000);
  },
});

/** C-056: the lists inside a task. */
export const forTask = query({
  args: { taskId: v.string() },
  handler: async (ctx, { taskId }) => {
    await requireAll(ctx, PERM);
    const id = ctx.db.normalizeId("tasks", taskId);
    if (!id) return [];
    return (await ctx.db.query("todoLists").withIndex("by_task", (q) => q.eq("taskId", id)).collect()).filter(isLive)
      .map((l) => ({ _id: l._id, name: l.name, color: l.color ?? 0, icon: l.icon ?? null, count: l.items.filter((i) => !i.done).length, total: l.items.length }));
  },
});

// ---------- lists ----------

export const create = mutation({
  args: { name: v.string(), color: v.optional(v.number()), icon: v.optional(v.string()), type: v.optional(typeArg), rules: v.optional(rulesArg),
    projectId: v.optional(v.string()), taskId: v.optional(v.string()), templateId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERM);
    const tplId = a.templateId ? ctx.db.normalizeId("listTemplates", a.templateId) : null;
    const tpl = tplId ? await ctx.db.get(tplId) : null;
    if (a.templateId && !tpl) throw new ConvexError("That template isn't here any more.");
    const name = tidy(a.name, 80) || tpl?.name || "";
    if (!name) throw new ConvexError("Name the list.");
    const type = a.type ?? tpl?.type ?? "standard";
    const now = Date.now();
    const sections = tpl?.sections ?? (type === "groceries" ? [] : undefined);
    const items: Item[] = (tpl?.items ?? []).slice(0, MAX_ITEMS).map((x) => ({ id: newId(), text: x.text, done: false, ...cleanExtras({ note: x.note, section: x.section }) }));
    const rules = type === "smart" ? cleanRules(a.rules ?? tpl?.rules) : undefined;
    if (type === "smart" && !rules) throw new ConvexError("Pick what a smart list gathers (a date, flagged, urgent or tags).");
    const color = cleanColor(a.color) ?? tpl?.color ?? 0;
    const icon = cleanIcon(a.icon) ?? tpl?.icon;
    return await ctx.db.insert("todoLists", {
      name, items: type === "smart" ? [] : items, color, ...(icon ? { icon } : {}), type, ...(rules ? { rules } : {}), ...(sections ? { sections } : {}),
      ...(await parentFields(ctx, a)), order: now, createdBy: who(me), createdAt: now, updatedAt: now,
    });
  },
});

export const update = mutation({
  args: { listId: v.string(), name: v.optional(v.string()), color: v.optional(v.number()), icon: v.optional(v.union(v.string(), v.null())), type: v.optional(typeArg),
    rules: v.optional(v.union(rulesArg, v.null())), sections: v.optional(v.array(v.object({ id: v.string(), name: v.string() }))), showCompleted: v.optional(v.boolean()),
    projectId: v.optional(v.union(v.string(), v.null())), taskId: v.optional(v.union(v.string(), v.null())), order: v.optional(v.number()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const l = await listOf(ctx, a.listId);
    const patch: Partial<List> = { updatedAt: Date.now() };
    if (a.name !== undefined) patch.name = tidy(a.name, 80) || l.name;
    if (a.color !== undefined) patch.color = cleanColor(a.color);
    if (a.icon !== undefined) patch.icon = a.icon === null ? undefined : cleanIcon(a.icon);
    if (a.type !== undefined && a.type !== (l.type ?? "standard")) {
      if ((a.type === "smart") !== (l.type === "smart") && (a.type === "smart" ? l.items.length : 0)) throw new ConvexError("A list with items can't become a smart list. Make a new smart list instead.");
      patch.type = a.type;
    }
    if (a.rules !== undefined) patch.rules = a.rules === null ? undefined : cleanRules(a.rules);
    if ((patch.type ?? l.type) === "smart" && !(a.rules !== undefined ? patch.rules : l.rules)) throw new ConvexError("Pick what a smart list gathers (a date, flagged, urgent or tags).");
    if (a.sections !== undefined) {
      patch.sections = cleanSections(a.sections);
      const ids = new Set((patch.sections ?? []).map((s) => s.id));
      patch.items = l.items.map((it) => (it.section && !ids.has(it.section) ? { ...it, section: undefined } : it)); // a removed section's items stay, unsectioned
    }
    if (a.showCompleted !== undefined) patch.showCompleted = a.showCompleted || undefined;
    if (a.order !== undefined && Number.isFinite(a.order)) patch.order = a.order;
    if (a.projectId !== undefined || a.taskId !== undefined) {
      const p = await parentFields(ctx, { projectId: a.projectId === undefined ? l.projectId : a.projectId, taskId: a.taskId === undefined ? l.taskId : a.taskId });
      patch.projectId = p.projectId; patch.taskId = p.taskId;
    }
    await ctx.db.patch(l._id, patch);
    return null;
  },
});

/** C-051: the whole list checked off: it moves to the archive (Completed) and is deleted for good 30 days later. */
export const complete = mutation({
  args: { listId: v.string() },
  handler: async (ctx, { listId }) => {
    await requireAll(ctx, PERM);
    const l = await listOf(ctx, listId);
    if (l.completedAt) return { deletesAt: l.completedAt + KEEP_ARCHIVED_DAYS * DAY };
    const now = Date.now();
    await ctx.db.patch(l._id, { completedAt: now, items: l.items.map((i) => (i.done ? i : { ...i, done: true, doneAt: now })), updatedAt: now });
    return { deletesAt: now + KEEP_ARCHIVED_DAYS * DAY };
  },
});
/** Back from the archive, as it was (items stay ticked; untick them as needed). */
export const restore = mutation({
  args: { listId: v.string() },
  handler: async (ctx, { listId }) => {
    await requireAll(ctx, PERM);
    const l = await listOf(ctx, listId);
    if (l.completedAt) await ctx.db.patch(l._id, { completedAt: undefined, updatedAt: Date.now() });
    return null;
  },
});
/** Deleted now (the list menu's red Delete list; the app confirms first). */
export const remove = mutation({
  args: { listId: v.string() },
  handler: async (ctx, { listId }) => {
    await requireAll(ctx, PERM);
    const l = await listOf(ctx, listId);
    await dropLinksOf(ctx, "todoList", l._id);
    await ctx.db.delete(l._id);
    return null;
  },
});

/** Every day: archived lists past their 30 days go for good (every business; at most 200 a run). */
export const sweepArchived = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cut = Date.now() - KEEP_ARCHIVED_DAYS * DAY;
    const old = await ctx.db.query("todoLists").withIndex("by_completed", (q) => q.gt("completedAt", 0).lt("completedAt", cut)).take(200);
    for (const l of old) { await dropLinksOf(ctx, "todoList", l._id); await ctx.db.delete(l._id); }
    return old.length;
  },
});

// ---------- templates (C-052) ----------

export const templates = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, PERM);
    return (await ctx.db.query("listTemplates").collect()).sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({ _id: t._id, name: t.name, color: t.color ?? 0, icon: t.icon ?? null, type: t.type, count: t.items.length }));
  },
});
/** "Save as template" from a list's menu: its name, look, sections and items (unticked, no dates). */
export const saveTemplate = mutation({
  args: { listId: v.string(), name: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const l = await listOf(ctx, a.listId);
    const now = Date.now();
    if ((await ctx.db.query("listTemplates").collect()).length >= 200) throw new ConvexError("You have 200 templates. Delete one first.");
    return await ctx.db.insert("listTemplates", {
      name: tidy(a.name, 80) || l.name, ...(l.color !== undefined ? { color: l.color } : {}), ...(l.icon ? { icon: l.icon } : {}), type: l.type ?? "standard",
      ...(l.rules ? { rules: l.rules } : {}), ...(l.sections ? { sections: l.sections } : {}),
      items: l.items.slice(0, MAX_ITEMS).map((i) => ({ text: i.text, ...(i.note ? { note: i.note } : {}), ...(i.section ? { section: i.section } : {}) })),
      createdAt: now, updatedAt: now,
    });
  },
});
export const removeTemplate = mutation({
  args: { templateId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const id = ctx.db.normalizeId("listTemplates", a.templateId);
    if (id && (await ctx.db.get(id))) await ctx.db.delete(id);
    return null;
  },
});

// ---------- items (C-053) ----------

const itemFields = {
  note: v.optional(v.union(v.string(), v.null())), due: v.optional(v.union(v.string(), v.null())), time: v.optional(v.union(v.string(), v.null())),
  flagged: v.optional(v.boolean()), urgent: v.optional(v.boolean()), tags: v.optional(v.array(v.string())), section: v.optional(v.union(v.string(), v.null())),
};
type ItemIn = { note?: string | null; due?: string | null; time?: string | null; flagged?: boolean; urgent?: boolean; tags?: string[]; section?: string | null };
function applyItem(it: Item, a: ItemIn, l: List): Item {
  const next: Item = { ...it };
  if (a.due !== undefined) { if (a.due !== null && !isDay(a.due)) throw new ConvexError("Pick the day."); next.due = a.due ?? undefined; if (!next.due) next.time = undefined; }
  if (a.time !== undefined) { if (a.time !== null && !TIME.test(a.time)) throw new ConvexError("Pick the time."); if (a.time && !next.due) throw new ConvexError("Pick a day for the time."); next.time = a.time ?? undefined; }
  if (a.note !== undefined) next.note = a.note ?? undefined;
  if (a.flagged !== undefined) next.flagged = a.flagged;
  if (a.urgent !== undefined) next.urgent = a.urgent;
  if (a.tags !== undefined) next.tags = a.tags;
  if (a.section !== undefined) { if (a.section && !(l.sections ?? []).some((s) => s.id === a.section)) throw new ConvexError("That section isn't on the list any more."); next.section = a.section ?? undefined; }
  const extras = cleanExtras(next);
  return { id: next.id, text: next.text, done: next.done, ...(next.due ? { due: next.due } : {}), ...extras };
}
async function writable(ctx: MutationCtx, listId: string): Promise<List> {
  const l = await listOf(ctx, listId);
  if (l.type === "smart") throw new ConvexError("A smart list fills itself. Add the item to one of your lists.");
  if (l.completedAt) throw new ConvexError("This list is completed. Restore it to change it.");
  return l;
}
async function itemIn(ctx: MutationCtx, listId: string, itemId: string) {
  const l = await writable(ctx, listId);
  const i = l.items.findIndex((x) => x.id === itemId);
  if (i < 0) throw new ConvexError("That item isn't on the list any more.");
  return { l, i };
}

export const addItem = mutation({
  args: { listId: v.string(), text: v.string(), ...itemFields, after: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const l = await writable(ctx, a.listId);
    if (l.items.length >= MAX_ITEMS) throw new ConvexError("A list holds up to 300 items.");
    const text = tidy(a.text, 300);
    if (!text) throw new ConvexError("Type the item.");
    let it = applyItem({ id: newId(), text, done: false }, a, l);
    // Groceries: an item with no section goes to its aisle (the section is made the first time it's needed).
    let sections = l.sections;
    if ((l.type ?? "standard") === "groceries" && !it.section) {
      const aisle = aisleOf(text);
      const have = (sections ?? []).find((s) => s.name === aisle);
      const sec = have ?? { id: newId(), name: aisle };
      if (!have) { if ((sections ?? []).length >= 30) sec.id = ""; else sections = [...(sections ?? []), sec]; }
      if (sec.id) it = { ...it, section: sec.id };
    }
    const after = a.after ? l.items.findIndex((x) => x.id === a.after) : -1;
    const items = [...l.items];
    items.splice(after >= 0 ? after + 1 : items.length, 0, it);
    await ctx.db.patch(l._id, { items, ...(sections !== l.sections ? { sections } : {}), updatedAt: Date.now() });
    return it.id;
  },
});
export const updateItem = mutation({
  args: { listId: v.string(), itemId: v.string(), text: v.optional(v.string()), ...itemFields },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const { l, i } = await itemIn(ctx, a.listId, a.itemId);
    const items = [...l.items];
    const text = a.text === undefined ? items[i].text : tidy(a.text, 300);
    if (!text) throw new ConvexError("Type the item.");
    items[i] = applyItem({ ...items[i], text }, a, l);
    await ctx.db.patch(l._id, { items, updatedAt: Date.now() });
    return null;
  },
});
/** Tapping the circle. The app hides done items unless Show completed is on. */
export const completeItem = mutation({
  args: { listId: v.string(), itemId: v.string(), done: v.boolean() },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const { l, i } = await itemIn(ctx, a.listId, a.itemId);
    const items = [...l.items];
    const { doneAt: _d, ...rest } = items[i]; void _d;
    items[i] = a.done ? { ...rest, done: true, doneAt: Date.now() } : { ...rest, done: false };
    await ctx.db.patch(l._id, { items, updatedAt: Date.now() });
    return null;
  },
});
/** The items in a new order (by id). Ids the caller didn't know about keep their place at the end. */
export const reorderItems = mutation({
  args: { listId: v.string(), itemIds: v.array(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const l = await writable(ctx, a.listId);
    const byId = new Map(l.items.map((x) => [x.id, x]));
    const seen = new Set<string>();
    const items: Item[] = [];
    for (const id of a.itemIds.slice(0, MAX_ITEMS)) { const x = byId.get(id); if (x && !seen.has(id)) { items.push(x); seen.add(id); } }
    for (const x of l.items) if (!seen.has(x.id)) items.push(x);
    await ctx.db.patch(l._id, { items, updatedAt: Date.now() });
    return null;
  },
});
export const removeItem = mutation({
  args: { listId: v.string(), itemId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const l = await writable(ctx, a.listId);
    await ctx.db.patch(l._id, { items: l.items.filter((x) => x.id !== a.itemId), updatedAt: Date.now() });
    return null;
  },
});
/** The list menu's Auto-categorize (groceries): items with no section go to their aisle. */
export const autoCategorize = mutation({
  args: { listId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const l = await writable(ctx, a.listId);
    const sections = [...(l.sections ?? [])];
    let moved = 0;
    const items = l.items.map((it) => {
      if (it.section) return it;
      const aisle = aisleOf(it.text);
      let sec = sections.find((s) => s.name === aisle);
      if (!sec) { if (sections.length >= 30) return it; sec = { id: newId(), name: aisle }; sections.push(sec); }
      moved++;
      return { ...it, section: sec.id };
    });
    await ctx.db.patch(l._id, { items, sections, updatedAt: Date.now() });
    return { moved };
  },
});
