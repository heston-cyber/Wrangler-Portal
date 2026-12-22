// WP Notes (M1; Heston, Dec 21: "Approve, build after multi-business"): the Notes page in Manager.
// A note is private (its author only: not the owner, not the team) or the team's (everyone with the Notes switch). It can
// be linked to a client, a project, both or neither, and shows on their pages. Clients, vendors and guests never see one.
//
// Where the privacy lives: every read goes through `noteFor` (one note), or an index or search that already says whose
// notes it wants (`private: false`, or `private: true` with the caller's own login). A private note someone else wrote
// answers exactly like one that doesn't exist. Nothing about a private note is written to Activity, and the business's
// export (yourData.ts) and the Claude connector (lib/siteActions.ts) leave notes out as described there.
//
// The words live in their own table (workNoteBodies), so a list of notes never reads them.
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll, type Me } from "./lib/access";
import { businessInScope } from "./lib/business";
import { label } from "./lib/bookingRows";
import { audit } from "./lib/audit";
import { claimUpload, deleteFile } from "./lib/fileOwners";
import { nextOrder } from "./work";
import { EMPTY_BODY, MAX_NOTE_FILES, MAX_NOTE_FILE_BYTES, MAX_NOTE_SEARCH, MAX_NOTE_TITLE, canRun, cleanBody, cleanTags, snippetOf, tidyName, whole } from "./lib/noteBody";

type Ctx = QueryCtx | MutationCtx;
type Note = Doc<"workNotes">;
export const LIST_MAX = 500;
const FOUND_MAX = 30; // of the team's and of your own; a search reads each one's words
const DAY = 86_400_000;
const GONE = "That note isn't here any more.";
const who = (me: Me) => me.name?.trim() || me.email;

/** May this person open this note? The author always; anyone else with Notes, only when it's the team's. */
export const mayOpenNote = (me: Me, n: Note) => !n.private || n.authorId === me.userId;

/** One note, or null: gone, another business's (the guard), or someone else's private one, all the same answer. */
export async function noteFor(ctx: Ctx, me: Me, noteId: string): Promise<Note | null> {
  const id = ctx.db.normalizeId("workNotes", noteId);
  const n = id ? await ctx.db.get(id) : null;
  return n && mayOpenNote(me, n) ? n : null;
}
async function mustOpen(ctx: Ctx, me: Me, noteId: string): Promise<Note> {
  const n = await noteFor(ctx, me, noteId);
  if (!n) throw new ConvexError(GONE);
  return n;
}
async function bodyOf(ctx: Ctx, n: Note) {
  return await ctx.db.query("workNoteBodies").withIndex("by_note", (q) => q.eq("noteId", n._id)).unique();
}
const has = async (ctx: Ctx, perm: "clients" | "projects") => { try { await requireAll(ctx, perm); return true; } catch { return false; } };

/** The notes' rows in a list. The client's and project's names only for someone who may open those; each is read once. */
async function rowsOf(ctx: Ctx, me: Me, notes: Note[], can: { clients: boolean; projects: boolean }) {
  const clients = new Map<string, { _id: Id<"clients">; name: string } | null>(), projects = new Map<string, { _id: Id<"projects">; name: string } | null>();
  for (const n of notes) {
    if (can.clients && n.clientId && !clients.has(n.clientId)) { const c = await ctx.db.get(n.clientId); clients.set(n.clientId, c && { _id: c._id, name: c.name }); }
    if (can.projects && n.projectId && !projects.has(n.projectId)) { const p = await ctx.db.get(n.projectId); projects.set(n.projectId, p && { _id: p._id, name: label(p) }); }
  }
  return notes.map((n) => ({
    _id: n._id, title: n.title, snippet: n.snippet, private: n.private, pinned: !!n.pinned, folder: n.folder ?? null, tags: n.tags ?? [],
    mine: n.authorId === me.userId, by: n.authorName, updatedAt: n.updatedAt, files: (n.files ?? []).filter((f) => !f.inline).length,
    client: (n.clientId && clients.get(n.clientId)) || null, project: (n.projectId && projects.get(n.projectId)) || null,
  }));
}
const cans = async (ctx: Ctx) => ({ clients: await has(ctx, "clients"), projects: await has(ctx, "projects") });
const newest = (a: Note, b: Note) => b.updatedAt - a.updatedAt;

/** The Notes page: the team's notes and the caller's own private ones, last changed first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireAll(ctx, "notes");
    const biz = businessInScope(ctx);
    if (!biz) return { notes: [], more: false };
    const team = await ctx.db.query("workNotes").withIndex("by_team", (q) => q.eq("businessId", biz).eq("private", false)).order("desc").take(LIST_MAX);
    const own = await ctx.db.query("workNotes").withIndex("by_author", (q) => q.eq("businessId", biz).eq("private", true).eq("authorId", me.userId)).order("desc").take(LIST_MAX);
    const can = await cans(ctx);
    const all = [...team, ...own].sort(newest);
    return { notes: await rowsOf(ctx, me, all.slice(0, LIST_MAX), can), more: all.length > LIST_MAX || team.length === LIST_MAX || own.length === LIST_MAX };
  },
});

/** Words in a note's name or body. The business, and whose notes, are part of the search itself: another business's (or
 *  someone's private) matches never use up the answers. */
export const search = query({
  args: { text: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "notes");
    const biz = businessInScope(ctx);
    const text = a.text.trim().slice(0, 200);
    if (!biz || !text) return [];
    const team = await ctx.db.query("workNoteBodies").withSearchIndex("words", (q) => q.search("text", text).eq("businessId", biz).eq("private", false)).take(FOUND_MAX);
    const own = await ctx.db.query("workNoteBodies").withSearchIndex("words", (q) => q.search("text", text).eq("businessId", biz).eq("private", true).eq("authorId", me.userId)).take(FOUND_MAX);
    const can = await cans(ctx);
    const found: Note[] = [];
    for (const b of [...team, ...own]) { const n = await noteFor(ctx, me, b.noteId); if (n) found.push(n); }
    return await rowsOf(ctx, me, found.sort(newest), can);
  },
});

/** A client's or project's Notes: the ones linked to it. Needs that page's own switch too. */
export const linked = query({
  args: { clientId: v.optional(v.string()), projectId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "notes");
    await requireAll(ctx, a.projectId ? "projects" : "clients");
    const can = await cans(ctx);
    const pid = a.projectId ? ctx.db.normalizeId("projects", a.projectId) : null;
    const cid = !a.projectId && a.clientId ? ctx.db.normalizeId("clients", a.clientId) : null;
    if (!pid && !cid) return [];
    // Whose notes is part of the index here as well, so nobody else's private notes are read, or crowd these out.
    const notes = ctx.db.query("workNotes");
    const from = (priv: boolean) => (pid
      ? priv ? notes.withIndex("by_project_author", (q) => q.eq("projectId", pid).eq("private", true).eq("authorId", me.userId)) : notes.withIndex("by_project", (q) => q.eq("projectId", pid).eq("private", false))
      : priv ? notes.withIndex("by_client_author", (q) => q.eq("clientId", cid!).eq("private", true).eq("authorId", me.userId)) : notes.withIndex("by_client", (q) => q.eq("clientId", cid!).eq("private", false))
    ).order("desc").take(200);
    const rows = [...(await from(false)), ...(await from(true))].filter((n) => mayOpenNote(me, n)).sort(newest);
    return await rowsOf(ctx, me, rows, can);
  },
});

/** The note itself. null when it's gone or isn't theirs to open. */
export const get = query({
  args: { noteId: v.string() },
  handler: async (ctx, { noteId }) => {
    const me = await requireAll(ctx, "notes");
    const n = await noteFor(ctx, me, noteId);
    if (!n) return null;
    const can = await cans(ctx);
    const files = [];
    for (const f of n.files ?? []) files.push({ id: f.id, name: f.name, size: f.size, type: f.type, inline: !!f.inline, by: f.by, at: f.at, url: await ctx.storage.getUrl(f.storageId) });
    const tasks = can.projects ? (await ctx.db.query("tasks").withIndex("by_note", (q) => q.eq("noteId", n._id)).take(200)).map((t) => ({ _id: t._id, title: t.title, done: t.status === "done" })) : [];
    return {
      ...(await rowsOf(ctx, me, [n], can))[0]!, body: (await bodyOf(ctx, n))?.body ?? EMPTY_BODY, rev: n.rev, fileList: files, tasks,
      createdAt: n.createdAt, editedBy: n.editedBy ?? null, canMakeTask: can.projects, canClient: can.clients, canProject: can.projects,
      canDelete: n.authorId === me.userId || !me.team,
    };
  },
});

// ---------- writing ----------

/** The client and project a note goes on. Naming one needs that page's switch, as filing anything there does. */
async function linksOf(ctx: MutationCtx, a: { clientId?: string | null; projectId?: string | null }) {
  const out: { clientId?: Id<"clients">; projectId?: Id<"projects"> } = {};
  if (a.clientId) {
    await requireAll(ctx, "clients");
    const id = ctx.db.normalizeId("clients", a.clientId);
    if (!id || !(await ctx.db.get(id))) throw new ConvexError("That client isn't here any more.");
    out.clientId = id;
  }
  if (a.projectId) {
    await requireAll(ctx, "projects");
    const id = ctx.db.normalizeId("projects", a.projectId);
    if (!id || !(await ctx.db.get(id))) throw new ConvexError("That project isn't here any more.");
    out.projectId = id;
  }
  return out;
}

/** New notes start private: sharing with the team is a choice. */
export const create = mutation({
  args: { title: v.optional(v.string()), clientId: v.optional(v.string()), projectId: v.optional(v.string()), folder: v.optional(v.string()), body: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "notes");
    // Words to start with ("Keep mine as a new note"). In the same step, so words that can't be kept leave no empty note.
    const c = a.body === undefined ? { body: EMPTY_BODY, text: "" } : cleanBody(a.body, new Set());
    const links = await linksOf(ctx, a);
    const now = Date.now(), title = tidyName(a.title ?? "", MAX_NOTE_TITLE), folder = tidyName(a.folder ?? "", 60);
    const id = await ctx.db.insert("workNotes", { authorId: me.userId, authorName: who(me), title, snippet: snippetOf(c.text), private: true, ...links, ...(folder ? { folder } : {}), rev: 1, createdAt: now, updatedAt: now });
    await ctx.db.insert("workNoteBodies", { noteId: id, authorId: me.userId, private: true, body: c.body, text: whole(`${title}\n${c.text}`, MAX_NOTE_SEARCH) });
    return id;
  },
});

/** The name and the words, saved as they're typed. `rev` is the copy the page started from: when someone (or another tab)
 *  saved since, nothing is written and the page is told, so nobody's words are lost quietly. */
export const save = mutation({
  args: { noteId: v.string(), rev: v.number(), title: v.string(), body: v.string() },
  handler: async (ctx, a): Promise<{ rev: number; conflict: boolean }> => {
    const me = await requireAll(ctx, "notes");
    const n = await mustOpen(ctx, me, a.noteId);
    if (n.rev !== a.rev) return { rev: n.rev, conflict: true };
    const now = Date.now(), title = tidyName(a.title, MAX_NOTE_TITLE);
    const c = cleanBody(a.body, new Set((n.files ?? []).filter((f) => f.inline).map((f) => f.id)));
    // A picture taken out of the words keeps its file for a day (undo brings it back), then it's deleted.
    const files: NonNullable<Note["files"]> = [];
    for (const f of n.files ?? []) {
      if (!f.inline || c.images.has(f.id)) { const { goneAt, ...rest } = f; void goneAt; files.push(rest); }
      else if (f.goneAt && f.goneAt < now - DAY) await deleteFile(ctx, f.storageId, n.businessId ?? null);
      else {
        if (!f.goneAt) await ctx.scheduler.runAfter(DAY + 60_000, internal.workNotes.dropGone, { noteId: n._id, fileId: f.id });
        files.push({ ...f, goneAt: f.goneAt ?? now });
      }
    }
    const rev = n.rev + 1;
    await ctx.db.patch(n._id, { title, snippet: snippetOf(c.text), files: files.length ? files : undefined, rev, updatedAt: now, ...(n.authorId === me.userId ? { editedBy: undefined, editedById: undefined } : { editedBy: who(me), editedById: me.userId }) });
    const b = await bodyOf(ctx, n);
    const text = whole(`${title}\n${c.text}`, MAX_NOTE_SEARCH);
    if (b) await ctx.db.patch(b._id, { body: c.body, text });
    else await ctx.db.insert("workNoteBodies", { noteId: n._id, authorId: n.authorId, private: n.private, body: c.body, text });
    return { rev, conflict: false };
  },
});

/** A day after a picture was taken out of the words: its file goes, unless undo put it back since. */
export const dropGone = internalMutation({
  args: { noteId: v.id("workNotes"), fileId: v.string() },
  handler: async (ctx, a) => {
    const n = await ctx.db.get(a.noteId);
    const f = n?.files?.find((x) => x.id === a.fileId);
    if (!n || !f?.goneAt || f.goneAt > Date.now() - DAY) return null;
    await deleteFile(ctx, f.storageId, n.businessId ?? null);
    const left = n.files!.filter((x) => x.id !== f.id);
    await ctx.db.patch(n._id, { files: left.length ? left : undefined });
    return null;
  },
});

/** Pin, folder, tags, the client and project it's on, and who sees it (the author's choice alone). */
export const update = mutation({
  args: {
    noteId: v.string(), pinned: v.optional(v.boolean()), folder: v.optional(v.union(v.string(), v.null())), tags: v.optional(v.array(v.string())),
    clientId: v.optional(v.union(v.string(), v.null())), projectId: v.optional(v.union(v.string(), v.null())), private: v.optional(v.boolean()),
  },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "notes");
    const n = await mustOpen(ctx, me, a.noteId);
    const p: Partial<Note> = {};
    if (a.pinned !== undefined) p.pinned = a.pinned || undefined;
    if (a.folder !== undefined) p.folder = tidyName(a.folder ?? "", 60) || undefined;
    if (a.tags !== undefined) { if (a.tags.length > 50) throw new ConvexError("That's too many tags."); const t = cleanTags(a.tags); p.tags = t.length ? t : undefined; }
    const links = await linksOf(ctx, a);
    // Taking a link off needs the same switch as putting one on.
    if (a.clientId !== undefined) { if (!a.clientId && n.clientId) await requireAll(ctx, "clients"); p.clientId = links.clientId; }
    if (a.projectId !== undefined) { if (!a.projectId && n.projectId) await requireAll(ctx, "projects"); p.projectId = links.projectId; }
    if (a.private !== undefined && a.private !== n.private) {
      if (n.authorId !== me.userId) throw new ConvexError("Only the person who wrote it can change who sees it.");
      p.private = a.private;
      const b = await bodyOf(ctx, n);
      if (b) await ctx.db.patch(b._id, { private: a.private });
    }
    await ctx.db.patch(n._id, p);
    return null;
  },
});

/** Your own notes, or any of the team's for the business's owner. Its files go; tasks made from it stay. */
export const remove = mutation({
  args: { noteId: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "notes");
    const n = await noteFor(ctx, me, a.noteId);
    if (!n) return null;
    if (n.authorId !== me.userId && me.team) throw new ConvexError("Only the person who wrote it, or the owner, can delete it.");
    await clearNote(ctx, n);
    // Activity says only that a team note went. A private one leaves no line: its name is its author's business.
    if (!n.private) await audit(ctx, { kind: "deleted", text: `deleted the note ${n.title || "Untitled"}`, where: "Notes" });
    return null;
  },
});

/** A note and everything that goes with it (also when its author's account is deleted: accountDeletion.ts). */
export async function clearNote(ctx: MutationCtx, n: Note) {
  for (const t of await ctx.db.query("tasks").withIndex("by_note", (q) => q.eq("noteId", n._id)).collect()) await ctx.db.patch(t._id, { noteId: undefined });
  for (const f of n.files ?? []) await deleteFile(ctx, f.storageId, n.businessId ?? null);
  for (const b of await ctx.db.query("workNoteBodies").withIndex("by_note", (q) => q.eq("noteId", n._id)).collect()) await ctx.db.delete(b._id);
  await ctx.db.delete(n._id);
}

/** A checkbox line made into a Manager task, on the note's project (or client). The team sees the task's words; whoever
 *  can't open the note sees nothing of it there (work.get). */
export const makeTask = mutation({
  args: { noteId: v.string(), text: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "notes");
    await requireAll(ctx, "projects");
    const n = await mustOpen(ctx, me, a.noteId);
    const title = tidyName(a.text, 300);
    if (!title) throw new ConvexError("Write the line first, then make it a task.");
    // Asked twice (the page closed before the line got its link): the same task, not a second one.
    const same = (await ctx.db.query("tasks").withIndex("by_note", (q) => q.eq("noteId", n._id)).take(200)).find((t) => t.title === title && t.status !== "done");
    if (same) return same._id;
    const project = n.projectId ? await ctx.db.get(n.projectId) : null;
    // The client's name on a task is for people who may open clients; without that switch the task goes on nothing.
    const client = !project && n.clientId && (await has(ctx, "clients")) ? await ctx.db.get(n.clientId) : null;
    const now = Date.now();
    return await ctx.db.insert("tasks", {
      title, status: "todo", priority: "none", audience: "team", noteId: n._id, ...(project ? { projectId: project._id } : client ? { clientId: client._id } : {}),
      order: await nextOrder(ctx), createdBy: who(me), createdAt: now, updatedAt: now,
    });
  },
});

// ---------- files ----------

export const attachUrl = mutation({
  args: { noteId: v.string() },
  handler: async (ctx, a) => { await mustOpen(ctx, await requireAll(ctx, "notes"), a.noteId); return await ctx.storage.generateUploadUrl(); },
});

/** After the browser uploads a file: up to 25 MB, fifty a note. `inline` is a picture in the words. A refused file is
 *  deleted and the reason returned (throwing would undo the delete). */
export const attach = mutation({
  args: { noteId: v.string(), storageId: v.id("_storage"), name: v.string(), inline: v.boolean() },
  handler: async (ctx, a): Promise<{ id: string; url: string | null } | { error: string }> => {
    const me = await requireAll(ctx, "notes");
    const n = await mustOpen(ctx, me, a.noteId);
    const lost = { error: "The file didn't upload. Try again." };
    const meta = await ctx.db.system.get(a.storageId);
    if (!meta) return lost;
    // Only this business's own fresh upload, and only that may be deleted on a refusal (lib/fileOwners).
    if (!(await claimUpload(ctx, a.storageId, n.businessId ?? null, "note", me.userId)).fresh) return lost;
    const refuse = async (error: string) => { await deleteFile(ctx, a.storageId, n.businessId ?? null); return { error }; };
    const type = (meta.contentType ?? "application/octet-stream").slice(0, 100);
    if (meta.size > MAX_NOTE_FILE_BYTES) return await refuse("That file is over 25 MB.");
    if ((n.files ?? []).length >= MAX_NOTE_FILES) return await refuse(`A note holds up to ${MAX_NOTE_FILES} files.`);
    if (canRun(type, a.name)) return await refuse(`${tidyName(a.name, 80)} can't be attached: web pages, scripts and SVG files aren't allowed. Zip it, or add a link.`);
    if (a.inline && !/^image\/(png|jpeg|gif|webp|avif)$/.test(type)) return await refuse("That isn't a picture this page can show. Attach it as a file instead.");
    const name = tidyName(a.name, 160).replace(/[\\/]/g, "-") || "File";
    const id = String(a.storageId);
    await ctx.db.patch(n._id, { files: [...(n.files ?? []), { id, name, storageId: a.storageId, size: meta.size, type, by: who(me), byId: me.userId, at: Date.now(), ...(a.inline ? { inline: true } : {}) }], updatedAt: Date.now() });
    return { id, url: await ctx.storage.getUrl(a.storageId) };
  },
});

export const detach = mutation({
  args: { noteId: v.string(), fileId: v.string() },
  handler: async (ctx, a) => {
    const n = await mustOpen(ctx, await requireAll(ctx, "notes"), a.noteId);
    const f = (n.files ?? []).find((x) => x.id === a.fileId && !x.inline);
    if (!f) return null;
    await deleteFile(ctx, f.storageId, n.businessId ?? null);
    const left = (n.files ?? []).filter((x) => x.id !== f.id);
    await ctx.db.patch(n._id, { files: left.length ? left : undefined, updatedAt: Date.now() });
    return null;
  },
});

/** Clients and projects to link a note to: only the kinds the caller may open. */
export const choices = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "notes");
    const can = await cans(ctx);
    return {
      clients: can.clients ? (await ctx.db.query("clients").collect()).map((c) => ({ _id: c._id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)) : null,
      projects: can.projects ? (await ctx.db.query("projects").collect()).map((p) => ({ _id: p._id, name: label(p) })).sort((a, b) => a.name.localeCompare(b.name)) : null,
    };
  },
});
