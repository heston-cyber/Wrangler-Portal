// WP Notes (M1; Heston, Dec 21: "Approve, build after multi-business"): the Notes page in Manager.
// A note is private (its author only: not the owner, not the team) or the team's (everyone with the Notes switch). It can
// be linked to a client, a project, both or neither, and shows on their pages. Clients, vendors and guests never see one.
//
// Where the privacy lives: every read goes through `noteFor` (one note), or an index or search that already says whose
// notes it wants (`private: false`, or `private: true` with the caller's own login). A private note someone else wrote
// answers exactly like one that doesn't exist. Nothing about a private note is written to Activity, and the business's
// export (yourData.ts) leaves private ones out. The Claude connector (C-197, lib/siteMore.ts) opens what its owner may: the
// team's and the owner's own, never someone else's private note.
//
// The words live in their own table (workNoteBodies), so a list of notes never reads them.
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll, type Me } from "./lib/access";
import { businessInScope } from "./lib/business";
import { audit } from "./lib/audit";
import { dropPictureLinks } from "./lib/links";
import { deleteFile } from "./lib/fileOwners";
import { DAY, attachArgs, cans, fileTaken, filesKept, filesShown, filesWithout, filesWithoutGone, has, inlineIds, linksOf, namesOf, pickList, relink, who, type Can } from "./lib/noteShared";
import { nextOrder } from "./work";
import { EMPTY_BODY, MAX_NOTE_SEARCH, MAX_NOTE_TITLE, cleanBody, cleanTags, snippetOf, tidyName, whole } from "./lib/noteBody";

type Ctx = QueryCtx | MutationCtx;
type Note = Doc<"workNotes">;
export const LIST_MAX = 500;
const FOUND_MAX = 30; // of the team's and of your own; a search reads each one's words
const GONE = "That note isn't here any more.";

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

/** The notes' rows in a list. The client's and project's names only for someone who may open those; each is read once. */
async function rowsOf(ctx: Ctx, me: Me, notes: Note[], can: Can) {
  const names = await namesOf(ctx, notes, can);
  return notes.map((n) => ({
    _id: n._id, title: n.title, snippet: n.snippet, private: n.private, pinned: !!n.pinned, folder: n.folder ?? null, tags: n.tags ?? [],
    mine: n.authorId === me.userId, by: n.authorName, updatedAt: n.updatedAt, files: (n.files ?? []).filter((f) => !f.inline).length,
    ...names(n),
  }));
}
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
    const tasks = can.projects ? (await ctx.db.query("tasks").withIndex("by_note", (q) => q.eq("noteId", n._id)).take(200)).map((t) => ({ _id: t._id, title: t.title, done: t.status === "done" })) : [];
    return {
      ...(await rowsOf(ctx, me, [n], can))[0]!, body: (await bodyOf(ctx, n))?.body ?? EMPTY_BODY, rev: n.rev, fileList: await filesShown(ctx, n.files), tasks,
      createdAt: n.createdAt, editedBy: n.editedBy ?? null, canMakeTask: can.projects, canClient: can.clients, canProject: can.projects,
      canDelete: n.authorId === me.userId || !me.team,
    };
  },
});

// ---------- writing ----------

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
    const c = cleanBody(a.body, inlineIds(n.files));
    const files = await filesKept(ctx, n.files, c.images, n.businessId ?? null, (fileId) => ctx.scheduler.runAfter(DAY + 60_000, internal.workNotes.dropGone, { noteId: n._id, fileId }));
    const rev = n.rev + 1;
    await ctx.db.patch(n._id, { title, snippet: snippetOf(c.text), files, rev, updatedAt: now, ...(n.authorId === me.userId ? { editedBy: undefined, editedById: undefined } : { editedBy: who(me), editedById: me.userId }) });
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
    const p = await filesWithoutGone(ctx, n, a.fileId);
    if (n && p) await ctx.db.patch(n._id, p);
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
    Object.assign(p, await relink(ctx, n, a));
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
  await dropPictureLinks(ctx, "note", n._id); // C-153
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

export const attach = mutation({
  args: { noteId: v.string(), ...attachArgs },
  handler: async (ctx, a): Promise<{ id: string; url: string | null } | { error: string }> => {
    const me = await requireAll(ctx, "notes");
    const n = await mustOpen(ctx, me, a.noteId);
    const r = await fileTaken(ctx, me, n, a, "note");
    if ("error" in r) return r;
    await ctx.db.patch(n._id, { files: [...(n.files ?? []), r.file], updatedAt: Date.now() });
    return { id: r.file.id, url: r.url };
  },
});

export const detach = mutation({
  args: { noteId: v.string(), fileId: v.string() },
  handler: async (ctx, a) => {
    const n = await mustOpen(ctx, await requireAll(ctx, "notes"), a.noteId);
    const f = (n.files ?? []).find((x) => x.id === a.fileId && !x.inline);
    if (!f) return null;
    await ctx.db.patch(n._id, { ...(await filesWithout(ctx, n, f)), updatedAt: Date.now() });
    return null;
  },
});

/** Clients and projects to link a note to: only the kinds the caller may open. */
export const choices = query({ args: {}, handler: async (ctx) => { await requireAll(ctx, "notes"); return await pickList(ctx); } });
