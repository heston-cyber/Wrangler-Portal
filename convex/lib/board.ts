// C-057 (Dec 19): a project's board, the parts with no database in them: the starting board, the column kinds, and
// what each kind of cell may hold. boards.ts reads and writes the rows.
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isDay, TIME } from "./tasks";
import { internal } from "../_generated/api";

export type Board = Doc<"boards">;
export type Column = Board["columns"][number];
export type Label = NonNullable<Column["labels"]>[number];
export type Kind = Column["kind"];
export type Means = NonNullable<Label["means"]>;
export const KINDS: readonly Kind[] = ["status", "people", "date", "text", "number", "timeline", "tags", "checkbox", "files", "dropdown"];

export const MAX_GROUPS = 50;
export const MAX_COLUMNS = 40;
export const MAX_LABELS = 40;
export const MAX_PEOPLE = 20;
export const MAX_TAGS = 20;
export const MAX_TEXT = 2000;
export const MAX_ITEMS = 1000; // items a board shows (sub-items not counted)
export const MAX_SUBS = 100;   // sub-items under one item

export const HEX = /^#[0-9a-f]{6}$/i;
export const tidy = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
export const newId = () => { const b = new Uint8Array(6); crypto.getRandomValues(b); return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""); };

/** Monday's own status colours (the recordings: Working on it orange, Stuck red, Done green), and a group's blue. */
export const COLORS = { blue: "#579bfc", orange: "#fdab3d", red: "#df2f4a", green: "#00c875", purple: "#a25ddc", grey: "#c4c4c4" };
const statusLabels = (): Label[] => [
  { id: "doing", name: "Working on it", color: COLORS.orange, means: "doing" },
  { id: "waiting", name: "Stuck", color: COLORS.red, means: "waiting" },
  { id: "done", name: "Done", color: COLORS.green, means: "done" },
];

/** The board a project starts with: one group, Person / Status / Date / Files on items, Person / Status / Date on
 *  sub-items, each tied to the task's own field so My tasks, reminders and the project page agree with it. */
export function startingBoard(): Pick<Board, "groups" | "columns" | "subColumns"> {
  return {
    groups: [{ id: "main", name: "Tasks", color: COLORS.blue }],
    columns: [
      { id: "person", kind: "people", name: "Person", bind: "assignee" },
      { id: "status", kind: "status", name: "Status", bind: "status", labels: statusLabels() },
      { id: "date", kind: "date", name: "Date", bind: "due" },
      { id: "files", kind: "files", name: "Files", bind: "files" },
    ],
    subColumns: [
      { id: "person", kind: "people", name: "Owner", bind: "assignee" },
      { id: "status", kind: "status", name: "Status", bind: "status", labels: statusLabels() },
      { id: "date", kind: "date", name: "Date", bind: "due" },
    ],
  };
}

/** A new column of a kind: a status column starts with Monday's three labels (not tied to the task's status). `tied`:
 *  the fields the board's columns are already tied to; a Person, Status, Date or Files column ties to its field when
 *  none is. */
const TIE: Partial<Record<Kind, NonNullable<Column["bind"]>>> = { people: "assignee", status: "status", date: "due", files: "files" };
export function newColumn(kind: Kind, name: string | undefined, tied: Array<NonNullable<Column["bind"]>> = []): Column {
  const base: Column = { id: newId(), kind, name: tidy(name, 60) || defaultName(kind) };
  const bind = TIE[kind];
  if (bind && !tied.includes(bind)) return kind === "status" ? { ...base, bind, labels: statusLabels() } : { ...base, bind };
  if (kind === "status") return { ...base, labels: statusLabels().map((l) => ({ id: newId(), name: l.name, color: l.color })) };
  if (kind === "dropdown") return { ...base, labels: [] };
  return base;
}
const defaultName = (k: Kind) => ({ status: "Status", people: "People", date: "Date", text: "Text", number: "Numbers", timeline: "Timeline", tags: "Tags", checkbox: "Check", files: "Files", dropdown: "Dropdown" })[k];

/** Labels as saved: names, colours, and for a status column tied to the task's status, the status each one means
 *  (one left out means "in progress"). Ids are kept so cells keep their label through a rename or a recolour. */
export function cleanLabels(col: Column, xs: Array<{ id?: string; name: string; color: string; means?: Means }>): Label[] {
  if (col.kind !== "status" && col.kind !== "dropdown") throw new ConvexError("Only Status and Dropdown columns have labels.");
  if (xs.length > MAX_LABELS) throw new ConvexError(`A column holds up to ${MAX_LABELS} labels.`);
  const seen = new Set<string>();
  const out: Label[] = [];
  for (const x of xs) {
    const name = tidy(x.name, 40);
    if (!HEX.test(x.color)) throw new ConvexError("Pick the label's colour.");
    if (col.kind === "dropdown" && !name) throw new ConvexError("Name each option.");
    let id = tidy(x.id, 20) || newId();
    if (seen.has(id)) id = newId();
    seen.add(id);
    out.push({ id, name, color: x.color.toLowerCase(), ...(col.bind === "status" ? { means: x.means ?? "doing" } : {}) });
  }
  if (col.bind === "status" && !out.some((l) => l.means === "done")) throw new ConvexError("Keep one label that means Done.");
  return out;
}

export type Person = { email: string; name?: string };
export type Timeline = { from: string; to: string; milestone?: boolean };
const isDayTime = (s: string) => { const [d, t, extra] = s.split(" "); return !extra && isDay(d) && (t === undefined || TIME.test(t)); };

/** What a cell may hold, by its column's kind. `team`: the emails a Person cell may name (the owner and team). Returns
 *  undefined for an empty cell. Files are added with the file button, not typed in. */
export function cleanCell(col: Column, value: unknown, team: Map<string, string>): unknown {
  if (value === null || value === undefined || value === "") return undefined;
  switch (col.kind) {
    case "status": {
      if (typeof value !== "string" || !(col.labels ?? []).some((l) => l.id === value)) throw new ConvexError("Pick one of the column's labels.");
      return value;
    }
    case "dropdown": {
      const ids = Array.isArray(value) ? value : [value];
      if (ids.length > MAX_TAGS || ids.some((x) => typeof x !== "string" || !(col.labels ?? []).some((l) => l.id === x))) throw new ConvexError("Pick from the column's options.");
      const out = [...new Set(ids as string[])];
      return out.length ? out : undefined;
    }
    case "people": {
      if (!Array.isArray(value)) throw new ConvexError("Pick people from the team.");
      const max = col.bind === "assignee" ? 1 : MAX_PEOPLE;
      if (value.length > max) throw new ConvexError(max === 1 ? "A task is given to one person." : `Up to ${MAX_PEOPLE} people.`);
      const out: Person[] = [];
      for (const p of value) {
        const email = typeof p === "string" ? p : typeof p === "object" && p && typeof (p as Person).email === "string" ? (p as Person).email : "";
        const key = email.trim().toLowerCase();
        if (!team.has(key)) throw new ConvexError("Pick people from the team.");
        const name = team.get(key);
        if (!out.some((x) => x.email === key)) out.push({ email: key, ...(name ? { name } : {}) });
      }
      return out.length ? out : undefined;
    }
    case "date": {
      if (typeof value !== "string" || !isDayTime(value.trim())) throw new ConvexError("Pick a date (and a time if you like).");
      return value.trim();
    }
    case "text": {
      if (typeof value !== "string") throw new ConvexError("Type the text.");
      const t = value.replace(/\r/g, "").trim().slice(0, MAX_TEXT);
      return t || undefined;
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 1e12) throw new ConvexError("Type a number.");
      return value;
    }
    case "timeline": {
      const t = value as Partial<Timeline>;
      if (typeof t !== "object" || typeof t.from !== "string" || !isDay(t.from)) throw new ConvexError("Pick the start of the timeline.");
      const to = t.milestone ? t.from : t.to;
      if (typeof to !== "string" || !isDay(to) || to < t.from) throw new ConvexError("Pick the end of the timeline (on or after its start).");
      return { from: t.from, to, ...(t.milestone ? { milestone: true } : {}) };
    }
    case "tags": {
      if (!Array.isArray(value)) throw new ConvexError("Add tags as words.");
      if (value.length > MAX_TAGS) throw new ConvexError(`Up to ${MAX_TAGS} tags.`);
      const out: string[] = [];
      for (const x of value) { const t = typeof x === "string" ? tidy(x, 40) : ""; if (t && !out.some((y) => y.toLowerCase() === t.toLowerCase())) out.push(t); }
      return out.length ? out : undefined;
    }
    case "checkbox": {
      if (typeof value !== "boolean") throw new ConvexError("A check is on or off.");
      return value || undefined;
    }
    case "files": throw new ConvexError("Add files with the file button.");
  }
}

/** A stored cell as it's shown: anything that no longer fits its column (a deleted label, a kind changed) reads empty. */
export function shownCell(col: Column, value: unknown): unknown {
  if (value === undefined || value === null) return null;
  try { return cleanCell(col, value, new Map(Array.isArray(value) && col.kind === "people" ? (value as Person[]).map((p) => [p.email, p.name ?? p.email]) : [])) ?? null; }
  catch { return null; }
}

/** The label a status column tied to the task's status shows: the one picked, while it still means the task's status;
 *  else the first label that means it; "To do" with no label of its own reads blank. */
export function statusLabelOf(col: Column, status: Doc<"tasks">["status"], picked: unknown): string | null {
  const labels = col.labels ?? [];
  const p = labels.find((l) => l.id === picked);
  if (p && p.means === status) return p.id;
  return labels.find((l) => l.means === status)?.id ?? null;
}

type Ctx = QueryCtx | MutationCtx;
/** The project a task's board is: its own project, its shoot day's, or (a sub-item) its parent's. */
export async function boardProjectOf(ctx: Ctx, t: Doc<"tasks">): Promise<Id<"projects"> | null> {
  const root = t.parentId ? await ctx.db.get(t.parentId) : t;
  if (!root) return null;
  if (root.projectId) return root.projectId;
  const s = root.shootId ? await ctx.db.get(root.shootId) : null;
  return s?.projectId ?? null;
}
export async function boardOf(ctx: Ctx, projectId: Id<"projects">): Promise<Board | null> {
  return await ctx.db.query("boards").withIndex("by_project", (q) => q.eq("projectId", projectId)).first();
}
/** A Files column a file may go in: one of the task's board's own (not the main one, which is "no column"). */
export async function filesColumnOf(ctx: Ctx, t: Doc<"tasks">, column: string): Promise<string | undefined> {
  const pid = await boardProjectOf(ctx, t);
  const b = pid ? await boardOf(ctx, pid) : null;
  const col = (t.parentId ? b?.subColumns : b?.columns)?.find((c) => c.id === column);
  return col && col.kind === "files" && col.bind !== "files" ? col.id : undefined;
}
/** A deleted project takes its board and the board's Activity with it (its tasks stay, as before). */
export async function dropBoardOf(ctx: MutationCtx, projectId: Id<"projects">) {
  for (const b of await ctx.db.query("boards").withIndex("by_project", (q) => q.eq("projectId", projectId)).collect()) await ctx.db.delete(b._id);
  // review L6: its Activity a page at a time, however long it is
  if (await ctx.db.query("boardEvents").withIndex("by_project_at", (q) => q.eq("projectId", projectId)).first()) await ctx.scheduler.runAfter(0, internal.boards.dropEvents, { projectId });
}
