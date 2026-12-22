// What a note (workNotes.ts) and a meeting (meetings.ts) do the same way: whose name goes on it, the client and project
// it's linked to, and its files. Each one's own file decides who may open it before any of this runs.
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { requireAll, type Me } from "./access";
import { label } from "./bookingRows";
import { claimUpload, deleteFile } from "./fileOwners";
import { MAX_NOTE_FILES, MAX_NOTE_FILE_BYTES, canRun, tidyName } from "./noteBody";

type Ctx = QueryCtx | MutationCtx;
export type NoteFile = NonNullable<Doc<"workNotes">["files"]>[number];
export type Can = { clients: boolean; projects: boolean };
export const DAY = 86_400_000;
export const who = (me: Me) => me.name?.trim() || me.email;

export const has = async (ctx: Ctx, perm: "clients" | "projects") => { try { await requireAll(ctx, perm); return true; } catch { return false; } };
export const cans = async (ctx: Ctx): Promise<Can> => ({ clients: await has(ctx, "clients"), projects: await has(ctx, "projects") });

/** The client's and project's names for a list's rows: only for someone who may open those, each read once. */
export async function namesOf(ctx: Ctx, rows: Array<{ clientId?: Id<"clients">; projectId?: Id<"projects"> }>, can: Can) {
  const clients = new Map<string, { _id: Id<"clients">; name: string } | null>(), projects = new Map<string, { _id: Id<"projects">; name: string } | null>();
  for (const n of rows) {
    if (can.clients && n.clientId && !clients.has(n.clientId)) { const c = await ctx.db.get(n.clientId); clients.set(n.clientId, c && { _id: c._id, name: c.name }); }
    if (can.projects && n.projectId && !projects.has(n.projectId)) { const p = await ctx.db.get(n.projectId); projects.set(n.projectId, p && { _id: p._id, name: label(p) }); }
  }
  return (n: { clientId?: Id<"clients">; projectId?: Id<"projects"> }) => ({ client: (n.clientId && clients.get(n.clientId)) || null, project: (n.projectId && projects.get(n.projectId)) || null });
}

/** The client and project it goes on. Naming one needs that page's switch, as filing anything there does. */
export async function linksOf(ctx: MutationCtx, a: { clientId?: string | null; projectId?: string | null }) {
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
/** The same, as a change to one already saved: taking a link off needs the same switch as putting one on. */
export async function relink(ctx: MutationCtx, now: { clientId?: Id<"clients">; projectId?: Id<"projects"> }, a: { clientId?: string | null; projectId?: string | null }) {
  const p: { clientId?: Id<"clients"> | undefined; projectId?: Id<"projects"> | undefined } = {}, links = await linksOf(ctx, a);
  if (a.clientId !== undefined) { if (!a.clientId && now.clientId) await requireAll(ctx, "clients"); p.clientId = links.clientId; }
  if (a.projectId !== undefined) { if (!a.projectId && now.projectId) await requireAll(ctx, "projects"); p.projectId = links.projectId; }
  return p;
}
/** Clients and projects to pick from: only the kinds the caller may open. */
export async function pickList(ctx: QueryCtx) {
  const can = await cans(ctx);
  return {
    clients: can.clients ? (await ctx.db.query("clients").collect()).map((c) => ({ _id: c._id, name: c.name })).sort((a, b) => a.name.localeCompare(b.name)) : null,
    projects: can.projects ? (await ctx.db.query("projects").collect()).map((p) => ({ _id: p._id, name: label(p) })).sort((a, b) => a.name.localeCompare(b.name)) : null,
  };
}

// ---------- files ----------

export async function filesShown(ctx: Ctx, files: NoteFile[] | undefined) {
  const out = [];
  for (const f of files ?? []) out.push({ id: f.id, name: f.name, size: f.size, type: f.type, inline: !!f.inline, by: f.by, at: f.at, url: await ctx.storage.getUrl(f.storageId) });
  return out;
}
export const inlineIds = (files: NoteFile[] | undefined) => new Set((files ?? []).filter((f) => f.inline).map((f) => f.id));

/** The files after a save. A picture taken out of the words keeps its file for a day (undo brings it back), then it's
 *  deleted: `later` books that. */
export async function filesKept(ctx: MutationCtx, all: NoteFile[] | undefined, images: Set<string>, biz: Id<"businesses"> | null, later: (fileId: string) => Promise<unknown>) {
  const files: NoteFile[] = [], now = Date.now();
  for (const f of all ?? []) {
    if (!f.inline || images.has(f.id)) { const { goneAt, ...rest } = f; void goneAt; files.push(rest); }
    else if (f.goneAt && f.goneAt < now - DAY) await deleteFile(ctx, f.storageId, biz);
    else {
      if (!f.goneAt) await later(f.id);
      files.push({ ...f, goneAt: f.goneAt ?? now });
    }
  }
  return files.length ? files : undefined;
}
/** A day after a picture was taken out of the words: its file goes, unless undo put it back since (null: nothing to do). */
export async function filesWithoutGone(ctx: MutationCtx, d: { files?: NoteFile[]; businessId?: Id<"businesses"> } | null, fileId: string) {
  const f = d?.files?.find((x) => x.id === fileId);
  if (!d || !f?.goneAt || f.goneAt > Date.now() - DAY) return null;
  return await filesWithout(ctx, d, f);
}
export async function filesWithout(ctx: MutationCtx, d: { files?: NoteFile[]; businessId?: Id<"businesses"> }, f: NoteFile) {
  await deleteFile(ctx, f.storageId, d.businessId ?? null);
  const left = (d.files ?? []).filter((x) => x.id !== f.id);
  return { files: left.length ? left : undefined };
}

/** After the browser uploads a file: up to 25 MB, fifty a note. `inline` is a picture in the words. A refused file is
 *  deleted and the reason returned (throwing would undo the delete). */
export async function fileTaken(ctx: MutationCtx, me: Me, d: { files?: NoteFile[]; businessId?: Id<"businesses"> }, a: { storageId: Id<"_storage">; name: string; inline: boolean }, what: "note" | "meeting"): Promise<{ file: NoteFile; url: string | null } | { error: string }> {
  const lost = { error: "The file didn't upload. Try again." };
  const meta = await ctx.db.system.get(a.storageId);
  if (!meta) return lost;
  // Only this business's own fresh upload, and only that may be deleted on a refusal (lib/fileOwners).
  if (!(await claimUpload(ctx, a.storageId, d.businessId ?? null, what, me.userId)).fresh) return lost;
  const refuse = async (error: string) => { await deleteFile(ctx, a.storageId, d.businessId ?? null); return { error }; };
  const type = (meta.contentType ?? "application/octet-stream").slice(0, 100);
  if (meta.size > MAX_NOTE_FILE_BYTES) return await refuse("That file is over 25 MB.");
  if ((d.files ?? []).length >= MAX_NOTE_FILES) return await refuse(`A ${what} holds up to ${MAX_NOTE_FILES} files.`);
  if (canRun(type, a.name)) return await refuse(`${tidyName(a.name, 80)} can't be attached: web pages, scripts and SVG files aren't allowed. Zip it, or add a link.`);
  if (a.inline && !/^image\/(png|jpeg|gif|webp|avif)$/.test(type)) return await refuse("That isn't a picture this page can show. Attach it as a file instead.");
  const name = tidyName(a.name, 160).replace(/[\\/]/g, "-") || "File";
  return { file: { id: String(a.storageId), name, storageId: a.storageId, size: meta.size, type, by: who(me), byId: me.userId, at: Date.now(), ...(a.inline ? { inline: true } : {}) }, url: await ctx.storage.getUrl(a.storageId) };
}
export const attachArgs = { storageId: v.id("_storage"), name: v.string(), inline: v.boolean() };
