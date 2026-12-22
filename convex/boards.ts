// C-057 (Dec 19, Heston's two recordings of how a project is set up; notes in the App Changes folder, "C-057 Projects
// Video Notes"): a project's board, monday-style, for the iPhone app (and later the website).
//   - Groups: sections of the project, each a name and a colour, in order. A project with no board yet shows the
//     starting one (one group, Person / Status / Date / Files); the first change saves it.
//   - Items are the project's tasks (the same tasks as Tasks and the project page). Sub-items are a task's subtasks,
//     with their own columns.
//   - Columns: status, people, date, text, number, timeline, tags, checkbox, files, dropdown. Person, Status, Date and
//     Files are tied to the task's own fields, so My tasks, reminders, Done and the project page agree with the board.
//     Each status or dropdown column has its own labels.
//   - Updates are the task's comments (work.comment), files its files (work.attachUrl / work.attach with the column).
//   - Activity: a log of what changed on the board. Export: the board as rows for a spreadsheet.
// Who: the owner and team members with the Projects switch (like Tasks). Clients and vendors never read any of it.
import { v, ConvexError } from "convex/values";
import { internalMutation, mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll } from "./lib/access";
import { businessInScope } from "./lib/business";
import { label } from "./lib/bookingRows";
import { internal } from "./_generated/api";
import { NEEDS_SOMEONE, nextOrder, setStatus } from "./work";
import { moveDue, openReminders } from "./lib/taskTime";
import {
  HEX, MAX_COLUMNS, MAX_GROUPS, MAX_ITEMS, MAX_SUBS, COLORS, boardOf, cleanCell, cleanLabels, newColumn, newId, shownCell,
  startingBoard, statusLabelOf, tidy, type Board, type Column, type Person, type Timeline,
} from "./lib/board";

type Ctx = QueryCtx | MutationCtx;
type Task = Doc<"tasks">;
type Shape = Pick<Board, "groups" | "columns" | "subColumns">;
const PERM = "projects" as const;
const who = (me: { name?: string | null; email: string }) => me.name?.trim() || me.email;

const kindArg = v.union(v.literal("status"), v.literal("people"), v.literal("date"), v.literal("text"), v.literal("number"), v.literal("timeline"),
  v.literal("tags"), v.literal("checkbox"), v.literal("files"), v.literal("dropdown")); // lib/board KINDS
const meansArg = v.union(v.literal("todo"), v.literal("doing"), v.literal("waiting"), v.literal("done"));
const labelsArg = v.array(v.object({ id: v.optional(v.string()), name: v.string(), color: v.string(), means: v.optional(meansArg) }));
const beforeArg = v.optional(v.union(v.string(), v.null()));

// ---------- finding things ----------

async function projectOf(ctx: Ctx, projectId: string) {
  const id = ctx.db.normalizeId("projects", projectId);
  const p = id ? await ctx.db.get(id) : null;
  if (!p) throw new ConvexError("That project isn't here any more.");
  return p;
}
async function taskOf(ctx: Ctx, taskId: string) {
  const id = ctx.db.normalizeId("tasks", taskId);
  const t = id ? await ctx.db.get(id) : null;
  if (!t) throw new ConvexError("That item isn't here any more.");
  return t;
}
/** The project a task's board is (its own, its shoot day's, or its parent's). */
async function homeOf(ctx: Ctx, t: Task): Promise<Doc<"projects">> {
  const root = t.parentId ? await ctx.db.get(t.parentId) : t;
  let pid = root?.projectId;
  if (!pid && root?.shootId) pid = (await ctx.db.get(root.shootId))?.projectId;
  const p = pid ? await ctx.db.get(pid) : null;
  if (!p) throw new ConvexError("That task isn't on a project's board.");
  return p;
}
/** The board, saved or the starting one. */
async function shapeOf(ctx: Ctx, projectId: Id<"projects">): Promise<{ row: Board | null; shape: Shape }> {
  const row = await boardOf(ctx, projectId);
  return { row, shape: row ?? startingBoard() };
}
/** The saved board, saving the starting one first if there's none yet. */
async function ensureBoard(ctx: MutationCtx, projectId: Id<"projects">): Promise<Board> {
  const row = await boardOf(ctx, projectId);
  if (row) return row;
  const now = Date.now();
  const id = await ctx.db.insert("boards", { projectId, ...startingBoard(), createdAt: now, updatedAt: now });
  return (await ctx.db.get(id))!;
}
/** The project's tasks, read by index (review M4): its items (top-level tasks on the project itself or one of its shoot
 *  days), in order, and each item's sub-items (subtasks carry their parent's project or shoot day). */
type Loaded = { items: Task[]; subs: Map<string, Task[]> };
async function loadProject(ctx: Ctx, p: Doc<"projects">): Promise<Loaded> {
  const all = await ctx.db.query("tasks").withIndex("by_project", (q) => q.eq("projectId", p._id)).collect();
  for (const s of await ctx.db.query("shoots").withIndex("by_project", (q) => q.eq("projectId", p._id)).collect())
    for (const t of await ctx.db.query("tasks").withIndex("by_shoot", (q) => q.eq("shootId", s._id)).collect()) if (!t.projectId) all.push(t);
  const items = all.filter((t) => !t.parentId).sort((a, b) => a.order - b.order);
  const ids = new Set(items.map((t) => String(t._id)));
  const subs = new Map<string, Task[]>();
  for (const t of all) if (t.parentId && ids.has(String(t.parentId))) { const k = String(t.parentId); subs.set(k, [...(subs.get(k) ?? []), t]); }
  for (const xs of subs.values()) xs.sort((a, b) => a.order - b.order);
  return { items, subs };
}
const itemsOf = async (ctx: Ctx, p: Doc<"projects">) => (await loadProject(ctx, p)).items;
const subsOf = async (ctx: Ctx, t: Task) => (await ctx.db.query("tasks").withIndex("by_parent", (q) => q.eq("parentId", t._id)).collect()).sort((a, b) => a.order - b.order);
const groupOf = (shape: Shape, t: Task) => (t.groupId && shape.groups.some((g) => g.id === t.groupId) ? t.groupId : shape.groups[0]?.id ?? null);

/** The owner and the team (who a Person cell may name), with the caller always in it. A name only where they have one
 *  (review M1: an email never stands in for a name on anything kept). */
async function teamOf(ctx: Ctx, me: { email: string; name?: string | null }): Promise<Map<string, string>> {
  const out = new Map<string, string>([[me.email.toLowerCase(), me.name?.trim() ?? ""]]);
  const biz = businessInScope(ctx);
  if (!biz) return out;
  for (const m of await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", biz)).collect()) {
    if (m.revokedAt || (m.role !== "owner" && m.role !== "team")) continue;
    const u = m.userId ? await ctx.db.get(m.userId) : null;
    const email = m.email.toLowerCase();
    if (!out.has(email)) out.set(email, u?.name?.trim() ?? "");
  }
  return out;
}

async function log(ctx: MutationCtx, projectId: Id<"projects">, me: { email: string; name?: string | null }, text: string, taskId?: Id<"tasks">) {
  await ctx.db.insert("boardEvents", { projectId, ...(taskId ? { taskId } : {}), by: who(me), byEmail: me.email.toLowerCase(), text: text.slice(0, 300), at: Date.now() });
}

// ---------- cells as shown ----------

type FileOut = { id: string; name: string; type: string; size: number };
function cellsOut(cols: Column[], t: Task): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const cells = t.cells ?? {};
  const fileCols = new Set(cols.filter((c) => c.kind === "files" && c.bind !== "files").map((c) => c.id));
  const files = (pick: (col?: string) => boolean): FileOut[] => (t.attachments ?? []).filter((f) => pick(f.column)).map((f) => ({ id: f.id, name: f.name, type: f.type, size: f.size }));
  for (const c of cols) {
    if (c.bind === "assignee") out[c.id] = t.assignee ? [{ email: t.assignee.email, name: t.assignee.name ?? t.assignee.email }] : [];
    else if (c.bind === "status") out[c.id] = statusLabelOf(c, t.status, cells[c.id]);
    else if (c.bind === "due") { const kept = cells[c.id]; out[c.id] = t.due ? (t.dueTime ? `${t.due} ${t.dueTime}` : typeof kept === "string" && kept.startsWith(`${t.due} `) ? kept : t.due) : null; }
    else if (c.bind === "files") out[c.id] = files((col) => !col || !fileCols.has(col));
    else if (c.kind === "files") out[c.id] = files((col) => col === c.id);
    else out[c.id] = shownCell(c, cells[c.id]);
  }
  return out;
}
/** Updates on a task: kept on it (work.comment); a task from before that has them counted, within a budget per read
 *  (review M5): past it, null (the app shows the Updates button without a number). */
type Budget = { left: number };
async function countUpdates(ctx: Ctx, t: Task, budget: Budget): Promise<number | null> {
  if (t.commentCount !== undefined) return t.commentCount;
  if (budget.left <= 0) return null;
  budget.left--;
  return (await ctx.db.query("taskComments").withIndex("by_task", (q) => q.eq("taskId", t._id)).take(501)).length;
}

type ItemOut = {
  _id: Id<"tasks">; name: string; status: Task["status"]; done: boolean; order: number; updates: number | null; files: number; cells: Record<string, unknown>;
  groupId?: string | null; subCount?: number; subsDone?: number; subs?: ItemOut[];
};
function itemOut(shape: Shape, t: Task, updates: number | null, subs?: { all: Task[]; shown: ItemOut[] }): ItemOut {
  const base = { _id: t._id, name: t.title, status: t.status, done: t.status === "done", order: t.order, updates, files: (t.attachments ?? []).length };
  if (!subs) return { ...base, cells: cellsOut(shape.subColumns, t) };
  return { ...base, groupId: groupOf(shape, t), cells: cellsOut(shape.columns, t), subCount: subs.all.length, subsDone: subs.all.filter((x) => x.status === "done").length, subs: subs.shown };
}

// ---------- reading ----------

/** The board: its groups, both sets of columns, and every item with its sub-items. `saved` is false while it's still
 *  the starting board (nothing saved yet). */
export const get = query({
  args: { projectId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const id = ctx.db.normalizeId("projects", a.projectId);
    const p = id ? await ctx.db.get(id) : null;
    if (!p) return null;
    const { row, shape } = await shapeOf(ctx, p._id);
    const { items: all, subs } = await loadProject(ctx, p);
    const budget: Budget = { left: 1500 };
    const items: ItemOut[] = [];
    for (const t of all.slice(0, MAX_ITEMS)) {
      const mine = subs.get(String(t._id)) ?? [];
      const shown: ItemOut[] = [];
      for (const x of mine.slice(0, MAX_SUBS)) shown.push(itemOut(shape, x, await countUpdates(ctx, x, budget)));
      items.push(itemOut(shape, t, await countUpdates(ctx, t, budget), { all: mine, shown }));
    }
    return { projectId: p._id, project: label(p), saved: !!row, groups: shape.groups, columns: shape.columns, subColumns: shape.subColumns, items, more: all.length > MAX_ITEMS };
  },
});

/** One item (or sub-item) opened: its columns as fields, and where it sits (project › group › parent item). Its updates
 *  and files come from work.get. */
export const item = query({
  args: { taskId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const id = ctx.db.normalizeId("tasks", a.taskId);
    const t = id ? await ctx.db.get(id) : null;
    if (!t) return null;
    let p: Doc<"projects">;
    try { p = await homeOf(ctx, t); } catch { return null; }
    const { shape } = await shapeOf(ctx, p._id);
    const parent = t.parentId ? await ctx.db.get(t.parentId) : null;
    const gid = groupOf(shape, parent ?? t);
    const g = shape.groups.find((x) => x.id === gid) ?? null;
    const cols = t.parentId ? shape.subColumns : shape.columns;
    return {
      _id: t._id, name: t.title, status: t.status, done: t.status === "done", sub: !!t.parentId,
      breadcrumb: { project: { _id: p._id, name: label(p) }, group: g, parent: parent ? { _id: parent._id, name: parent.title } : null },
      columns: cols, cells: cellsOut(cols, t), updates: await countUpdates(ctx, t, { left: 1 }), files: (t.attachments ?? []).length,
    };
  },
});

/** Who a Person cell can name: the owner and the team. */
export const people = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireAll(ctx, PERM);
    return [...(await teamOf(ctx, me)).entries()].map(([email, name]) => ({ email, name: name || email })).sort((x, y) => x.name.localeCompare(y.name));
  },
});

/** The board's Activity log (or one item's), newest first. */
export const activity = query({
  args: { projectId: v.string(), taskId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const pid = ctx.db.normalizeId("projects", a.projectId);
    if (!pid || !(await ctx.db.get(pid))) return [];
    const tid = a.taskId ? ctx.db.normalizeId("tasks", a.taskId) : null;
    if (a.taskId && !tid) return [];
    const rows = tid
      ? (await ctx.db.query("boardEvents").withIndex("by_task", (q) => q.eq("taskId", tid)).order("desc").take(100)).filter((e) => e.projectId === pid)
      : await ctx.db.query("boardEvents").withIndex("by_project_at", (q) => q.eq("projectId", pid)).order("desc").take(100);
    return rows.map((e) => ({ _id: e._id, by: e.by, text: e.text, at: e.at, taskId: e.taskId ?? null }));
  },
});

/** The board as rows for a spreadsheet (the app makes the Excel file): a header, then each item and its sub-items. */
export const exportRows = query({
  args: { projectId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const p = await projectOf(ctx, a.projectId);
    const { shape } = await shapeOf(ctx, p._id);
    const cols = shape.columns.filter((c) => !c.hidden), subCols = shape.subColumns.filter((c) => !c.hidden);
    // review L3: by column, not by name (a column may be called "Name", two may share a name). A tied sub-item column
    // shares the item column tied to the same field (Owner with Person).
    const keys: Array<{ key: string; name: string }> = [{ key: "g", name: "Group" }, { key: "n", name: "Name" }, { key: "p", name: "Sub-item of" }];
    for (const c of cols) keys.push({ key: `i:${c.id}`, name: c.name });
    const subKey = (c: Column) => { const twin = c.bind ? cols.find((x) => x.bind === c.bind) : undefined; return twin ? `i:${twin.id}` : `s:${c.id}`; };
    for (const c of subCols) if (!keys.some((k) => k.key === subKey(c))) keys.push({ key: subKey(c), name: c.name });
    const at = (key: string) => keys.findIndex((k) => k.key === key);
    const rows: string[][] = [];
    const groupName = (gid: string | null) => shape.groups.find((g) => g.id === gid)?.name ?? "";
    const { items, subs } = await loadProject(ctx, p);
    for (const t of items.slice(0, MAX_ITEMS)) {
      const r = keys.map(() => "");
      r[0] = groupName(groupOf(shape, t)); r[1] = t.title;
      const cells = cellsOut(shape.columns, t);
      for (const c of cols) r[at(`i:${c.id}`)] = text(c, cells[c.id], true);
      rows.push(r.map(safeCell));
      for (const s2 of (subs.get(String(t._id)) ?? []).slice(0, MAX_SUBS)) {
        const sr = keys.map(() => "");
        sr[0] = r[0]; sr[1] = s2.title; sr[2] = t.title;
        const sc = cellsOut(shape.subColumns, s2);
        for (const c of subCols) sr[at(subKey(c))] = text(c, sc[c.id], true);
        rows.push(sr.map(safeCell));
      }
    }
    const head = keys.map((k) => k.name);
    return { name: label(p), header: head, rows };
  },
});

/** A spreadsheet won't take a value as a formula (one starting =, +, - or @ is kept as text). */
const safeCell = (x: string) => (/^[=+\-@\t\r]/.test(x) ? `'${x}` : x);

/** A cell in words: the export (`emails`: a person with no name shows as their email) and the Activity log (no email
 *  is ever kept there: a person with no name is "a team member"). */
function text(c: Column, val: unknown, emails = false): string {
  if (val === null || val === undefined) return "";
  switch (c.kind) {
    case "status": return c.labels?.find((l) => l.id === val)?.name ?? "";
    case "dropdown": return (val as string[]).map((id) => c.labels?.find((l) => l.id === id)?.name ?? "").filter(Boolean).join(", ");
    case "people": return (val as Person[]).map((x) => x.name || (emails ? x.email : "a team member")).join(", ");
    case "timeline": { const t = val as Timeline; return t.milestone ? t.from : `${t.from} to ${t.to}`; }
    case "tags": return (val as string[]).join(", ");
    case "checkbox": return val ? "Yes" : "";
    case "files": return (val as FileOut[]).map((f) => f.name).join(", ");
    case "number": return `${val}${c.unit ? ` ${c.unit}` : ""}`;
    default: return String(val);
  }
}

// ---------- groups ----------

const cleanColor = (c: string | undefined, fallback: string) => { if (c === undefined) return fallback; if (!HEX.test(c)) throw new ConvexError("Pick the group's colour."); return c.toLowerCase(); };
const GROUP_COLORS = [COLORS.blue, COLORS.orange, COLORS.red, COLORS.green, COLORS.purple];

/** A new group: at the top (the "+" menu's New Group) or the bottom (+ Add Group). */
export const addGroup = mutation({
  args: { projectId: v.string(), name: v.optional(v.string()), color: v.optional(v.string()), top: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERM);
    const p = await projectOf(ctx, a.projectId);
    const b = await ensureBoard(ctx, p._id);
    if (b.groups.length >= MAX_GROUPS) throw new ConvexError(`A board holds up to ${MAX_GROUPS} groups.`);
    const g = { id: newId(), name: tidy(a.name, 60) || "New Group", color: cleanColor(a.color, GROUP_COLORS[b.groups.length % GROUP_COLORS.length]) };
    await ctx.db.patch(b._id, { groups: a.top ? [g, ...b.groups] : [...b.groups, g], updatedAt: Date.now() });
    await log(ctx, p._id, me, `added the group ${g.name}`);
    return g.id;
  },
});

export const updateGroup = mutation({
  args: { projectId: v.string(), groupId: v.string(), name: v.optional(v.string()), color: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERM);
    const p = await projectOf(ctx, a.projectId);
    const b = await ensureBoard(ctx, p._id);
    const g = b.groups.find((x) => x.id === a.groupId);
    if (!g) throw new ConvexError("That group isn't on the board any more.");
    const name = a.name === undefined ? g.name : tidy(a.name, 60);
    if (!name) throw new ConvexError("Name the group.");
    await ctx.db.patch(b._id, { groups: b.groups.map((x) => (x.id === g.id ? { ...x, name, color: cleanColor(a.color, x.color) } : x)), updatedAt: Date.now() });
    if (name !== g.name) await log(ctx, p._id, me, `renamed the group ${g.name} to ${name}`);
    return null;
  },
});

/** Move a group in front of another (null: to the end). */
export const moveGroup = mutation({
  args: { projectId: v.string(), groupId: v.string(), before: beforeArg },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const p = await projectOf(ctx, a.projectId);
    const b = await ensureBoard(ctx, p._id);
    await ctx.db.patch(b._id, { groups: moved(b.groups, a.groupId, a.before ?? null, "group"), updatedAt: Date.now() });
    return null;
  },
});

/** Delete a group. Its items move to another group (moveTo); a group with items needs one. The last group stays. */
export const removeGroup = mutation({
  args: { projectId: v.string(), groupId: v.string(), moveTo: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERM);
    const p = await projectOf(ctx, a.projectId);
    const b = await ensureBoard(ctx, p._id);
    const g = b.groups.find((x) => x.id === a.groupId);
    if (!g) return null;
    if (b.groups.length === 1) throw new ConvexError("A board keeps at least one group.");
    const left = b.groups.filter((x) => x.id !== g.id);
    const inIt = (await itemsOf(ctx, p)).filter((t) => groupOf(b, t) === g.id);
    if (inIt.length && !a.moveTo) throw new ConvexError("Pick the group its items move to first.");
    const to = a.moveTo ? left.find((x) => x.id === a.moveTo) : undefined;
    if (a.moveTo && !to) throw new ConvexError("Pick another group for its items.");
    // the first group is where an item with no group of its own sits; it stays the items' home when it's deleted
    for (const t of inIt) await ctx.db.patch(t._id, { groupId: to!.id, updatedAt: Date.now() });
    await ctx.db.patch(b._id, { groups: left, updatedAt: Date.now() });
    await log(ctx, p._id, me, inIt.length ? `deleted the group ${g.name} (its ${inIt.length} ${inIt.length === 1 ? "item" : "items"} moved to ${to!.name})` : `deleted the group ${g.name}`);
    return null;
  },
});

function moved<T extends { id: string }>(xs: T[], id: string, before: string | null, what: string): T[] {
  const x = xs.find((y) => y.id === id);
  if (!x) throw new ConvexError(`That ${what} isn't on the board any more.`);
  if (before === id) return xs;
  const rest = xs.filter((y) => y.id !== id);
  const i = before ? rest.findIndex((y) => y.id === before) : -1;
  if (before && i < 0) throw new ConvexError(`That ${what} isn't on the board any more.`);
  return i < 0 ? [...rest, x] : [...rest.slice(0, i), x, ...rest.slice(i)];
}

// ---------- columns ----------

const setKey = (sub: boolean | undefined) => (sub ? "subColumns" : "columns") as "subColumns" | "columns";

/** "+ Add Column": a column of a kind, after another (left out: at the end). On items, or on sub-items (sub: true). */
export const addColumn = mutation({
  args: { projectId: v.string(), sub: v.optional(v.boolean()), kind: kindArg, name: v.optional(v.string()), after: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERM);
    const p = await projectOf(ctx, a.projectId);
    const b = await ensureBoard(ctx, p._id);
    const cols = b[setKey(a.sub)];
    if (cols.length >= MAX_COLUMNS) throw new ConvexError(`Up to ${MAX_COLUMNS} columns.`);
    // Review L2: a Person, Status, Date or Files column added to a board that has none tied to the task's own field
    // (it was deleted) is tied again, so the board and Tasks agree once more.
    const c = newColumn(a.kind, a.name, cols.map((x) => x.bind).filter((x): x is NonNullable<Column["bind"]> => !!x));
    const i = a.after ? cols.findIndex((x) => x.id === a.after) : -1;
    const next = i < 0 ? [...cols, c] : [...cols.slice(0, i + 1), c, ...cols.slice(i + 1)];
    await ctx.db.patch(b._id, { [setKey(a.sub)]: next, updatedAt: Date.now() });
    await log(ctx, p._id, me, `added the column ${c.name}${a.sub ? " (sub-items)" : ""}`);
    return c.id;
  },
});

/** Rename, describe, size, hide or relabel a column (Status and Dropdown: the labels, in order; Numbers: a unit). */
export const updateColumn = mutation({
  args: {
    projectId: v.string(), sub: v.optional(v.boolean()), columnId: v.string(), name: v.optional(v.string()), description: v.optional(v.string()),
    width: v.optional(v.union(v.number(), v.null())), hidden: v.optional(v.boolean()), labels: v.optional(labelsArg), unit: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERM);
    const p = await projectOf(ctx, a.projectId);
    const b = await ensureBoard(ctx, p._id);
    const cols = b[setKey(a.sub)];
    const c = cols.find((x) => x.id === a.columnId);
    if (!c) throw new ConvexError("That column isn't on the board any more.");
    const n: Column = { ...c };
    if (a.name !== undefined) { const x = tidy(a.name, 60); if (!x) throw new ConvexError("Name the column."); n.name = x; }
    if (a.description !== undefined) { const d = a.description.trim().slice(0, 500); if (d) n.description = d; else delete n.description; }
    if (a.width !== undefined) { if (a.width === null) delete n.width; else { if (!Number.isFinite(a.width)) throw new ConvexError("Pick a width."); n.width = Math.round(Math.min(600, Math.max(60, a.width))); } }
    if (a.hidden !== undefined) { if (a.hidden) n.hidden = true; else delete n.hidden; }
    if (a.labels !== undefined) n.labels = cleanLabels(c, a.labels);
    if (a.unit !== undefined) { if (c.kind !== "number") throw new ConvexError("Only a Numbers column has a unit."); const u = tidy(a.unit, 8); if (u) n.unit = u; else delete n.unit; }
    await ctx.db.patch(b._id, { [setKey(a.sub)]: cols.map((x) => (x.id === c.id ? n : x)), updatedAt: Date.now() });
    if (n.name !== c.name) await log(ctx, p._id, me, `renamed the column ${c.name} to ${n.name}`);
    return null;
  },
});

export const moveColumn = mutation({
  args: { projectId: v.string(), sub: v.optional(v.boolean()), columnId: v.string(), before: beforeArg },
  handler: async (ctx, a) => {
    await requireAll(ctx, PERM);
    const p = await projectOf(ctx, a.projectId);
    const b = await ensureBoard(ctx, p._id);
    await ctx.db.patch(b._id, { [setKey(a.sub)]: moved(b[setKey(a.sub)], a.columnId, a.before ?? null, "column"), updatedAt: Date.now() });
    return null;
  },
});

/** Delete a column. What was in it no longer shows. A column tied to the task's own field only leaves the board: the
 *  task keeps who it's given to, its status, date and files (adding that kind of column again ties it back). Files in a
 *  Files column of its own show in the item's main Files. */
export const removeColumn = mutation({
  args: { projectId: v.string(), sub: v.optional(v.boolean()), columnId: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERM);
    const p = await projectOf(ctx, a.projectId);
    const b = await ensureBoard(ctx, p._id);
    const cols = b[setKey(a.sub)];
    const c = cols.find((x) => x.id === a.columnId);
    if (!c) return null;
    await ctx.db.patch(b._id, { [setKey(a.sub)]: cols.filter((x) => x.id !== c.id), updatedAt: Date.now() });
    // Review L1: nothing is rewritten on every task. A gone column's cells are no longer read (and go the next time the
    // task's cells are saved); files that were in it show in the main Files.
    await log(ctx, p._id, me, `deleted the column ${c.name}${a.sub ? " (sub-items)" : ""}`);
    return null;
  },
});

// ---------- items ----------

/** "+ Add item" (in a group: at its end, or its top) and "+ Add subitem" (parentId). A new task on the project. */
export const addItem = mutation({
  args: { projectId: v.string(), name: v.string(), groupId: v.optional(v.string()), parentId: v.optional(v.string()), top: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERM);
    const p = await projectOf(ctx, a.projectId);
    const title = tidy(a.name, 300);
    if (!title) throw new ConvexError("Name the item.");
    const b = await ensureBoard(ctx, p._id);
    const now = Date.now();
    let parent: Task | null = null;
    if (a.parentId) {
      parent = await taskOf(ctx, a.parentId);
      if (parent.parentId || (await homeOf(ctx, parent))._id !== p._id) throw new ConvexError("That item isn't on this board.");
      if ((await subsOf(ctx, parent)).length >= MAX_SUBS) throw new ConvexError(`An item holds up to ${MAX_SUBS} sub-items.`);
    }
    const groupId = parent ? undefined : a.groupId ?? b.groups[0]?.id;
    if (groupId && !b.groups.some((g) => g.id === groupId)) throw new ConvexError("That group isn't on the board any more.");
    const siblings = parent ? await subsOf(ctx, parent) : (await itemsOf(ctx, p)).filter((t) => groupOf(b, t) === groupId);
    if (!parent && siblings.length >= MAX_ITEMS) throw new ConvexError(`A group holds up to ${MAX_ITEMS} items.`);
    const order = a.top && siblings.length ? siblings[0].order - 1 : await nextOrder(ctx);
    const home = parent
      ? { ...(parent.projectId ? { projectId: parent.projectId } : {}), ...(parent.shootId ? { shootId: parent.shootId } : {}), ...(parent.clientId ? { clientId: parent.clientId } : {}) }
      : { projectId: p._id };
    const id = await ctx.db.insert("tasks", {
      title, status: "todo", priority: "none", audience: "team", ...home, ...(parent ? { parentId: parent._id } : { groupId }),
      order, createdBy: who(me), createdAt: now, updatedAt: now,
    });
    await log(ctx, p._id, me, parent ? `added the sub-item ${title} to ${parent.title}` : `added ${title}`, id);
    return id;
  },
});

/** Move an item to another group and/or in front of another item (null: to the end); a sub-item within its item. */
export const moveItem = mutation({
  args: { taskId: v.string(), groupId: v.optional(v.string()), before: beforeArg },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERM);
    const t = await taskOf(ctx, a.taskId);
    const p = await homeOf(ctx, t);
    const b = await ensureBoard(ctx, p._id);
    const patch: Partial<Task> = { updatedAt: Date.now() };
    let gid = t.parentId ? null : groupOf(b, t);
    if (a.groupId !== undefined && !t.parentId) {
      const g = b.groups.find((x) => x.id === a.groupId);
      if (!g) throw new ConvexError("That group isn't on the board any more.");
      if (g.id !== gid) { patch.groupId = g.id; await log(ctx, p._id, me, `moved ${t.title} to ${g.name}`, t._id); }
      gid = g.id;
    }
    if (a.before !== undefined) {
      const parent = t.parentId ? await ctx.db.get(t.parentId) : null;
      const siblings = (parent ? await subsOf(ctx, parent) : (await itemsOf(ctx, p)).filter((x) => groupOf(b, x) === gid)).filter((x) => x._id !== t._id);
      if (a.before) {
        const i = siblings.findIndex((x) => x._id === a.before);
        if (i < 0) throw new ConvexError("That item isn't in the same place any more.");
        patch.order = i === 0 ? siblings[0].order - 1 : (siblings[i - 1].order + siblings[i].order) / 2;
      } else patch.order = await nextOrder(ctx);
    }
    await ctx.db.patch(t._id, patch);
    return null;
  },
});

/** Change one cell. Person, Status and Date tied to the task change the task itself (who it's given to, its status,
 *  with Done's stamp and a repeat's next one, and its date); the rest are the board's own. null empties the cell. */
export const setCell = mutation({
  args: { taskId: v.string(), columnId: v.string(), value: v.any() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERM);
    const t = await taskOf(ctx, a.taskId);
    const p = await homeOf(ctx, t);
    const b = await ensureBoard(ctx, p._id);
    const cols = t.parentId ? b.subColumns : b.columns;
    const c = cols.find((x) => x.id === a.columnId);
    if (!c) throw new ConvexError("That column isn't on the board any more.");
    const val = cleanCell(c, a.value, await teamOf(ctx, me));
    const now = Date.now();
    // the board's own cells, without any column the board no longer has
    const keep = new Set(cols.map((x) => x.id));
    const cells: Record<string, unknown> = Object.fromEntries(Object.entries(t.cells ?? {}).filter(([k]) => keep.has(k)));
    const setOwn = (x: unknown) => { if (x === undefined) delete cells[c.id]; else cells[c.id] = x; };
    const before = text(c, cellsOut(cols, t)[c.id]);
    if (c.bind === "assignee") {
      const person = (val as Person[] | undefined)?.[0];
      if (!person && openReminders(t).length) throw new ConvexError(NEEDS_SOMEONE);
      await ctx.db.patch(t._id, { assignee: person ? { email: person.email, ...(person.name ? { name: person.name } : {}) } : undefined, assigneeEmail: person?.email, updatedAt: now });
    } else if (c.bind === "status") {
      const means = val ? c.labels?.find((l) => l.id === val)?.means ?? "doing" : "todo";
      setOwn(val);
      await ctx.db.patch(t._id, { cells: Object.keys(cells).length ? cells : undefined });
      if (means !== t.status) await setStatus(ctx, (await ctx.db.get(t._id))!, means, who(me));
    } else if (c.bind === "due") {
      const s = val as string | undefined;
      // C-091: the time is the task's own now (it was kept in the cell before), so its reminders follow it.
      setOwn(undefined);
      await ctx.db.patch(t._id, { cells: Object.keys(cells).length ? cells : undefined });
      await moveDue(ctx, t, { due: s ? s.slice(0, 10) : null, dueTime: s?.split(" ")[1] ?? null });
    } else {
      setOwn(val);
      await ctx.db.patch(t._id, { cells: Object.keys(cells).length ? cells : undefined, updatedAt: now });
    }
    const after = text(c, cellsOut(cols, (await ctx.db.get(t._id))!)[c.id]);
    if (after !== before) await log(ctx, p._id, me, `${t.title}: ${c.name} ${after ? `set to ${after.slice(0, 80)}` : "cleared"}`, t._id);
    return null;
  },
});

/** A deleted project's board Activity, a page at a time (lib/board dropBoardOf starts it). */
export const dropEvents = internalMutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const rows = await ctx.db.query("boardEvents").withIndex("by_project_at", (q) => q.eq("projectId", projectId)).take(2000);
    for (const e of rows) await ctx.db.delete(e._id);
    if (rows.length === 2000) await ctx.scheduler.runAfter(0, internal.boards.dropEvents, { projectId });
    return null;
  },
});
