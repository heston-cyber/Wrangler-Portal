// D248 step 5 (Dec 8, Manager): linking. Everything still has ONE home (homes.ts: a lead, a client, a project or a
// shoot day). A link lets a thing ALSO show on another project's page: "An item can sit in more than one project.
// Linking never moves it." (S9 "Link an item", 1236:158522).
//
// The rules (access code: the privacy tests and tests/links.test.ts hold each one):
//   1. Links are the team's own view. Nothing a client, a vendor or a guest reads touches this table, so a link never
//      shows anyone outside the team anything, and never changes who a thing is billed or sent to.
//   2. Every function here needs Projects and refuses an Editor (requireAll). A kind of thing is only listed for,
//      linked by or unlinked by someone who also has that kind's own switch (an invoice needs Finances, a cut Review).
//   3. The project and the thing are always the caller's own business's: every read goes through the tenancy guard
//      (another business's ids aren't there), and the link row is stamped with the business like every other row.
//   4. A thing addressed to a client (an invoice, a sent quote, proposal, kickoff brief or file request, a cut) only
//      links to another project of that same client. Tasks, to-do lists, canvases, creative docs and the rest link freely.
//   5. A thing isn't linked to the project it already lives on, and a subtask isn't linked (it goes where its task goes).
import { mutation, query } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll } from "./lib/access";
import { audit } from "./lib/audit";
import { label } from "./lib/bookingRows";
import type { Perm } from "./lib/perms";
import { KINDS, type Kind } from "./homes";

type Ctx = QueryCtx | MutationCtx;
type Row = Record<string, unknown> & { _id: string; _creationTime: number };

export const LINK_KINDS = ["task", "todoList", "cut", "creativeDoc", "proposal", "quote", "estimate", "invoice", "shoot", "shotList", "brief", "fileRequest", "canvas"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export const LINK_GROUPS = ["Tasks", "To-do lists", "Cuts", "Documents", "Invoices", "Shoots", "Forms", "Canvas"] as const;
export type LinkGroup = (typeof LINK_GROUPS)[number];
export const GROUP_OF: Record<LinkKind, LinkGroup> = {
  task: "Tasks", todoList: "To-do lists", cut: "Cuts", creativeDoc: "Documents", proposal: "Documents", quote: "Documents", estimate: "Documents",
  invoice: "Invoices", shoot: "Shoots", shotList: "Shoots", brief: "Forms", fileRequest: "Forms", canvas: "Canvas",
};
const NOUN: Record<LinkKind, string> = { task: "Task", todoList: "To-do list", cut: "Cut", creativeDoc: "Creative doc", proposal: "Proposal", quote: "Quote", estimate: "Estimate", invoice: "Invoice", shoot: "Shoot day", shotList: "Shot list", brief: "Kickoff brief", fileRequest: "File request", canvas: "Canvas" };
export const MAX_LINKS = 200;
const kindArg = v.union(...LINK_KINDS.map((k) => v.literal(k)));

/** The table and the switch for each kind (a cut is a video in Review; the rest are homes.ts's kinds). */
const defOf = (k: LinkKind): { table: (typeof KINDS)[Kind]["table"] | "videos"; perm: Perm } => (k === "cut" ? { table: "videos", perm: "review" } : { table: KINDS[k].table, perm: KINDS[k].perm });
/** Whether this caller has a switch (the owner has them all; an Editor is refused everything here). */
async function can(ctx: Ctx, perm: Perm): Promise<boolean> { try { await requireAll(ctx, perm); return true; } catch { return false; } }

async function thing(ctx: Ctx, k: LinkKind, itemId: string): Promise<Row | null> {
  const id = ctx.db.normalizeId(defOf(k).table, itemId);
  return id ? ((await ctx.db.get(id)) as Row | null) : null;
}
/** Kinds whose rows are big, or whose name needs a second read. */
const HEAVY = new Set<LinkKind>(["canvas", "todoList", "creativeDoc", "proposal"]);
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** What a thing is called, where it lives and whose it is. */
async function describe(ctx: Ctx, k: LinkKind, d: Row, memo: Map<string, unknown> = new Map()) {
  // The same project, shoot or lead is read once however many things sit on it.
  const once = async <T,>(id: string, read: () => Promise<T>): Promise<T> => { if (!memo.has(id)) memo.set(id, await read()); return memo.get(id) as T; };
  const shoot = d.shootId ? await once(String(d.shootId), () => ctx.db.get(d.shootId as Id<"shoots">)) : null;
  const projectId = (d.projectId ?? shoot?.projectId ?? null) as Id<"projects"> | null;
  const project = projectId ? await once(projectId, () => ctx.db.get(projectId)) : null;
  const deal = d.dealId ? await once(String(d.dealId), () => ctx.db.get(d.dealId as Id<"deals">)) : null;
  const clientId = (d.clientId ?? project?.clientId ?? (deal as { clientId?: Id<"clients"> } | null)?.clientId ?? null) as Id<"clients"> | null;
  const build = d.buildId ? await ctx.db.get(d.buildId as Id<"wsBuilds">) : null;
  const title =
    k === "shoot" ? `${project ? label(project) : "Shoot"} · ${String(d.date ?? "")}`
    : k === "shotList" ? String(d.title ?? (shoot ? `Shot list · ${shoot.date}` : "Shot list"))
    : k === "creativeDoc" ? build?.title ?? "Creative doc"
    : k === "proposal" ? `${String(d.number ?? "Proposal")}${build?.title ? ` · ${build.title}` : ""}`
    : k === "quote" ? `Quote ${String(d.number ?? "")}`.trim()
    : k === "invoice" ? `${String(d.number ?? "Draft")} · ${String(d.title ?? "Invoice")}`
    : k === "brief" ? "Kickoff brief"
    : String(d.title ?? d.name ?? NOUN[k]);
  const sub =
    k === "task" ? ({ todo: "To do", doing: "In progress", waiting: "Waiting", done: "Done" } as Record<string, string>)[String(d.status)] ?? null
    : k === "todoList" ? `${((d.items ?? []) as Array<{ done: boolean }>).filter((i) => !i.done).length} to do`
    : k === "shoot" ? String(d.location ?? "") || null
    : k === "canvas" ? (d.kind === "mood" ? "Mood board" : "Canvas")
    : k === "creativeDoc" ? cap(String(d.kind ?? ""))
    : typeof d.status === "string" ? cap(d.status) : null;
  return { title: title.slice(0, 200), sub, projectId, project: project ? label(project) : null, clientId };
}
/** Addressed to a client: it stays with that client's projects (rule 4). */
const bound = (k: LinkKind, d: Row) => k === "cut" || k === "invoice" || (k !== "task" && k !== "todoList" && !!(KINDS[k as Kind] as { sent?: (d: Record<string, unknown>) => boolean }).sent?.(d));

async function projectOf(ctx: Ctx, projectId: string): Promise<Doc<"projects">> {
  const id = ctx.db.normalizeId("projects", projectId);
  const p = id ? await ctx.db.get(id) : null;
  if (!p) throw new ConvexError("That project isn't here.");
  return p;
}
/** Why this thing can't be linked to this project, or null. */
function refusal(k: LinkKind, d: Row, info: { projectId: Id<"projects"> | null; clientId: Id<"clients"> | null }, p: Doc<"projects">): string | null {
  if (k === "task" && d.parentId) return "A subtask goes where its task goes.";
  if (info.projectId === p._id) return "It's already on this project.";
  // Review (Dec 8): exact, both ways. Something addressed to someone but on no client yet (an invoice with only a
  // "bill to") only links to a project with no client; put it on its client first.
  if (bound(k, d) && (info.clientId ?? null) !== (p.clientId ?? null)) return info.clientId ? "It belongs to another client, so it only links to that client's projects." : "It's addressed to someone but isn't on a client yet: put it on its client first.";
  return null;
}
/** A link as it stands NOW (review, Dec 8): the rules are checked again on every read, so a link made when it was
 *  allowed stops showing if the project or the thing has since moved to another client, been sent to one, or the thing
 *  has moved onto this very project. Returns what to show, or null. */
async function live(ctx: Ctx, l: Doc<"links">, p: Doc<"projects">, memo: Map<string, unknown>) {
  const k = l.kind as LinkKind;
  if (!LINK_KINDS.includes(k)) return null;
  const d = await thing(ctx, k, l.itemId);
  if (!d) return null;
  const info = await describe(ctx, k, d, memo);
  return refusal(k, d, info, p) ? null : { k, d, info };
}
const linkRow = (ctx: Ctx, p: Id<"projects">, k: LinkKind, itemId: string) =>
  ctx.db.query("links").withIndex("by_project", (q) => q.eq("projectId", p).eq("kind", k).eq("itemId", itemId)).first();

/** Link a thing to a project (it stays where it lives). */
export const link = mutation({
  args: { projectId: v.string(), kind: kindArg, itemId: v.string() },
  handler: async (ctx, a) => {
    const k = a.kind as LinkKind;
    const me = await requireAll(ctx, "projects");
    await requireAll(ctx, defOf(k).perm);
    const p = await projectOf(ctx, a.projectId);
    const d = await thing(ctx, k, a.itemId);
    if (!d) throw new ConvexError("That isn't here any more.");
    const info = await describe(ctx, k, d);
    const no = refusal(k, d, info, p);
    if (no) throw new ConvexError(no);
    if (await linkRow(ctx, p._id, k, d._id)) return null;
    // Links that no longer hold (the thing is gone, or it or the project has changed client since) are cleared here, so
    // the cap counts only what's really linked.
    const memo = new Map<string, unknown>();
    let n = 0;
    for (const l of await ctx.db.query("links").withIndex("by_project", (q) => q.eq("projectId", p._id)).collect()) { if (await live(ctx, l, p, memo)) n++; else await ctx.db.delete(l._id); }
    if (n >= MAX_LINKS) throw new ConvexError(`A project holds up to ${MAX_LINKS} linked items.`);
    await ctx.db.insert("links", { projectId: p._id, kind: k, itemId: d._id, by: me.name?.trim() || me.email, createdAt: Date.now() });
    await audit(ctx, { kind: "moved", text: `Linked ${NOUN[k].toLowerCase()} "${info.title}" to ${label(p)} (it stays where it lives)`, link: `/projects/${p._id}` });
    return null;
  },
});

/** Take a link away. The thing itself is untouched. */
export const unlink = mutation({
  args: { projectId: v.string(), kind: kindArg, itemId: v.string() },
  handler: async (ctx, a) => {
    const k = a.kind as LinkKind;
    await requireAll(ctx, "projects");
    await requireAll(ctx, defOf(k).perm);
    const p = await projectOf(ctx, a.projectId);
    const row = await linkRow(ctx, p._id, k, a.itemId);
    if (!row) return null;
    await ctx.db.delete(row._id);
    await audit(ctx, { kind: "moved", text: `Took a linked ${NOUN[k].toLowerCase()} off ${label(p)}`, link: `/projects/${p._id}` });
    return null;
  },
});

/** A project's linked items (the ones that live somewhere else), by group. Each kind only for its own switch. */
export const forProject = query({
  args: { projectId: v.string() },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const id = ctx.db.normalizeId("projects", a.projectId);
    const p = id ? await ctx.db.get(id) : null;
    if (!p) return null;
    const seen = new Map<Perm, boolean>();
    const out: Array<{ kind: LinkKind; group: LinkGroup; id: string; title: string; sub: string | null; livesOn: string | null; livesOnId: Id<"projects"> | null; by: string; at: number }> = [];
    const memo = new Map<string, unknown>();
    for (const l of await ctx.db.query("links").withIndex("by_project", (q) => q.eq("projectId", p._id)).take(MAX_LINKS + 50)) {
      const k = l.kind as LinkKind;
      if (!LINK_KINDS.includes(k)) continue;
      const perm = defOf(k).perm;
      if (!seen.has(perm)) seen.set(perm, await can(ctx, perm));
      if (!seen.get(perm)) continue;
      const ok = await live(ctx, l, p, memo);
      if (!ok) continue; // deleted since, or no longer allowed here
      const { d, info } = ok;
      out.push({ kind: k, group: GROUP_OF[k], id: d._id, title: info.title, sub: info.sub, livesOn: info.project, livesOnId: info.projectId, by: l.by, at: l.createdAt });
    }
    return out.sort((x, y) => LINK_GROUPS.indexOf(x.group) - LINK_GROUPS.indexOf(y.group) || y.at - x.at);
  },
});

/** The "Link an item" picker: what could be linked to this project, by group, with where each already sits. */
export const candidates = query({
  args: { projectId: v.string(), q: v.optional(v.string()), group: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await requireAll(ctx, "projects");
    const id = ctx.db.normalizeId("projects", a.projectId);
    const p = id ? await ctx.db.get(id) : null;
    if (!p) return null;
    const q = (a.q ?? "").trim().toLowerCase().slice(0, 80);
    const groups = new Set<LinkGroup>();
    const out: Array<{ kind: LinkKind; group: LinkGroup; id: string; title: string; sub: string | null; state: "here" | "linked" | "also" | "none"; alsoIn: string[]; blocked: string | null }> = [];
    const memo = new Map<string, unknown>();
    const one = !!a.group && a.group !== "All";
    for (const k of LINK_KINDS) {
      const g = GROUP_OF[k];
      if (!(await can(ctx, defOf(k).perm))) continue;
      groups.add(g);
      if (one && a.group !== g) continue;
      // Review (Dec 8): bounded reads. Only the chosen group's kinds are read; the newest of each kind, fewer for the
      // kinds whose rows are big (a canvas, a to-do list) or need a second read for their name (a creative doc, a
      // proposal). Each kind gets its own share of the list, so one kind can't crowd out another.
      const heavy = HEAVY.has(k);
      const scan = q ? (heavy ? 40 : one ? 200 : 100) : heavy ? 12 : one ? 60 : 24;
      const show = one ? 15 : 4;
      let shown = 0;
      const rows = ((await ctx.db.query(defOf(k).table).order("desc").take(scan)) as Row[]).filter((d) => !(k === "task" && (d.parentId || d.status === "done")) && d.status !== "cancelled" && d.status !== "void");
      for (const d of rows) {
        if (shown >= show) break;
        // A name that's on the row itself is checked before anything else is read for it.
        if (q && !heavy && k !== "shoot" && k !== "shotList" && !`${String(d.title ?? d.name ?? "")} ${String(d.number ?? "")} ${NOUN[k]}`.toLowerCase().includes(q) && !d.projectId && !d.shootId) continue;
        const info = await describe(ctx, k, d, memo);
        if (q && !`${info.title} ${info.sub ?? ""} ${info.project ?? ""}`.toLowerCase().includes(q)) continue;
        const links = await ctx.db.query("links").withIndex("by_item", (x) => x.eq("kind", k).eq("itemId", d._id)).collect();
        const here = info.projectId === p._id, linked = links.some((l) => l.projectId === p._id);
        const others: string[] = [];
        if (info.project && !here) others.push(info.project);
        for (const l of links) { if (l.projectId === p._id) continue; const o = await ctx.db.get(l.projectId); if (o) others.push(label(o)); }
        const no = here ? null : refusal(k, d, info, p);
        out.push({ kind: k, group: g, id: d._id, title: info.title, sub: info.sub ? `${NOUN[k]} · ${info.sub}` : NOUN[k], state: here ? "here" : linked && !no ? "linked" : others.length ? "also" : "none", alsoIn: [...new Set(others)].slice(0, 3), blocked: no });
        shown++;
      }
    }
    return { project: label(p), groups: LINK_GROUPS.filter((g) => groups.has(g)), items: out };
  },
});

/** Where else a thing shows: the projects it's linked to (for the thing's own page, e.g. a task's "Linked to"). */
export const of = query({
  args: { kind: kindArg, itemId: v.string() },
  handler: async (ctx, a) => {
    const k = a.kind as LinkKind;
    await requireAll(ctx, "projects");
    await requireAll(ctx, defOf(k).perm);
    const d = await thing(ctx, k, a.itemId);
    if (!d) return [];
    const out: Array<{ projectId: Id<"projects">; label: string }> = [];
    const memo = new Map<string, unknown>();
    for (const l of await ctx.db.query("links").withIndex("by_item", (x) => x.eq("kind", k).eq("itemId", d._id)).take(100)) { const p = await ctx.db.get(l.projectId); if (p && (await live(ctx, l, p, memo))) out.push({ projectId: p._id, label: label(p) }); }
    return out.sort((x, y) => x.label.localeCompare(y.label));
  },
});

export { dropLinksOf, dropLinksOn } from "./lib/links";
