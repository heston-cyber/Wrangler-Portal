// Dec 9 (Heston): portal → Dropbox. The folders in Dropbox follow the portal: a client, project or video renamed or
// moved on the portal (or by the connector) has its folder renamed or moved, and a new project or video gets a folder
// (Clients/<Client>/<Project>/<Video>/ or Projects/<Project>/<Video>/). The other direction is dropbox.ts's sync.
//
// What this never does: delete anything in Dropbox, move a file, or touch a folder the portal doesn't follow. A name
// already matched before this (say "26210_Arizona" for job 26210's Arizona) is left as it is until someone renames
// that thing on the portal. When Dropbox refuses (a folder with that name is already there), the portal keeps its
// name and Settings › Dropbox says which folder is out of step and why.
import { internalAction, internalMutation, internalQuery } from "./lib/functions";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { nameKey } from "./lib/names";
import { folderNameError, projectFolderName, projectMatches, safeFolderName } from "./lib/dropboxPath";
import { dbx, DropboxError } from "./dropbox";
import { inside, refolder, repathStored } from "./lib/dropboxRepath";

const kindArg = v.union(v.literal("client"), v.literal("project"), v.literal("video"));
export type FolderKind = "client" | "project" | "video";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Is this business's Dropbox connected with "Folders follow the portal" switched on (Settings › Dropbox)? Without
 *  it names are free and the portal never makes, renames or moves anything in Dropbox. */
export const dropboxOn = async (ctx: QueryCtx) => !!(await ctx.db.query("dropbox").first())?.twoWay;

/**
 * Why a new name can't be used while Dropbox is connected, or null. The folder has to be able to carry the name, and
 * Dropbox holds one folder per name in a place (ignoring capitals), so two videos of a project, or two projects of a
 * client, can't share one.
 */
export async function folderNameProblem(ctx: QueryCtx, kind: FolderKind, a: { name: string; selfId?: string; projectId?: Id<"projects">; clientId?: Id<"clients"> | null; jobNumber?: string | null }): Promise<string | null> {
  if (!(await dropboxOn(ctx))) return null;
  const folder = kind === "project" ? projectFolderName({ name: a.name, jobNumber: a.jobNumber }) : a.name;
  const bad = folderNameError(folder);
  if (bad) return bad.replace("A name", kind === "video" ? "A video's title" : "A name");
  const key = (s: string) => nameKey(s).toLowerCase();
  if (kind === "video" && a.projectId) {
    const twins = (await ctx.db.query("videos").withIndex("by_project", (q) => q.eq("projectId", a.projectId!)).collect()).filter((x) => x._id !== a.selfId && key(x.title) === key(a.name));
    if (twins.length) return `This project already has a video called ${twins[0].title}. Its Dropbox folder needs a name of its own.`;
  }
  if (kind === "project") {
    const twins = (await ctx.db.query("projects").collect()).filter((p) => p._id !== a.selfId && (p.clientId ?? null) === (a.clientId ?? null) && key(projectFolderName(p)) === key(folder));
    if (twins.length) return `There's already a project called ${projectFolderName(twins[0])} ${a.clientId ? "for this client" : "with no client"}. Its Dropbox folder needs a name of its own.`;
  }
  return null;
}

/**
 * Dec 14 (step 7 review M5): where a video's renders go, read from the real folders rather than put together from
 * names (a folder matched before names had to fit, like "26210_Arizona", isn't what its names would give, and a
 * render saved under the made-up path would make a second project). `exists`: the video already has its folder.
 * `twoWay`: the portal makes folders itself; without it the folder has to be made by hand.
 */
export async function renderPlace(ctx: QueryCtx, vid: Doc<"videos">): Promise<{ path: string; exists: boolean; twoWay: boolean }> {
  const twoWay = await dropboxOn(ctx);
  // The portal remembers folders in lower case. As Dropbox shows it: the names when they give that very folder, else
  // the way a file inside it is shown, else the lower-case path (Dropbox doesn't mind capitals).
  const shown = async (lower: string, guess: string) => {
    if (guess.toLowerCase() === lower) return guess;
    const r = inside(lower);
    const f = await ctx.db.query("dropFiles").withIndex("by_path", (q) => q.gte("pathLower", r.from).lt("pathLower", r.to)).first();
    return f ? f.pathDisplay.slice(0, lower.length) : lower;
  };
  const p = await ctx.db.get(vid.projectId);
  const c = p?.clientId ? await ctx.db.get(p.clientId) : null;
  const clientPath = c ? (c.dropboxFolder ? await shown(c.dropboxFolder, `/Clients/${safeFolderName(c.name)}`) : `/Clients/${safeFolderName(c.name)}`) : "/Projects";
  const projectGuess = p ? `${clientPath}/${safeFolderName(projectFolderName(p))}` : clientPath;
  const leaf = safeFolderName(vid.title);
  if (vid.dropboxFolder) return { path: await shown(vid.dropboxFolder, `${projectGuess}/${leaf}`), exists: true, twoWay };
  const projectPath = p?.dropboxFolder ? await shown(p.dropboxFolder, projectGuess) : projectGuess;
  return { path: `${projectPath}/${leaf}`, exists: false, twoWay };
}
/** The same, in words for the connector and the New video dialog. */
export const renderWords = (r: { path: string; exists: boolean; twoWay: boolean }) => ({
  render_into: `Dropbox › Apps/Wrangler Review${r.path}/`,
  where: r.exists ? "Save the render in render_into under any file name: it becomes the video's next version."
    : r.twoWay ? "Its folder (render_into) is being made, within a minute. Save the render there under any file name: it becomes the video's next version."
    : "This video has no Dropbox folder yet, and the portal isn't set to make folders (Settings › Dropbox: Folders follow the portal is off). Make the folder render_into in Dropbox, exactly as written, then save the render in it; or upload the render on the video's page.",
});

/** After a create, rename or move on the portal: bring the folder in Dropbox into step (does nothing without Dropbox). */
export async function pushFolder(ctx: MutationCtx, kind: FolderKind, id: string, opts?: { renamed?: boolean }) {
  if (!(await dropboxOn(ctx))) return;
  await ctx.scheduler.runAfter(0, internal.dropboxOut.push, { kind, id, ...(opts?.renamed ? { renamed: true } : {}) });
}

const base = (path: string) => path.split("/").pop() ?? "";
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));

// Where a thing's folder should be, where it is, and whether the folder above it has to be made first.
// keep (Dec 14, review L6): the folder it has already stands for its name on the portal (a name matched before names
// had to fit, like "26210_Arizona" for job 26210's Arizona, or simply the same name), so when it has to move under
// another folder it goes there under the name it has. Only a rename on the portal renames a folder.
export const plan = internalQuery({
  // renamed (Dec 14, Heston on the second review's N-L4): the project was just renamed on the portal. A folder named
  // only by its job number ("26210") still stands for the project, but on a rename it takes the standard name.
  args: { kind: kindArg, id: v.string(), renamed: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ connected: boolean; name: string; current: string | null; dropboxId: string | null; desired: string | null; keep: boolean; parent: { kind: FolderKind; id: string } | null; why?: string }> => {
    const none = { connected: await dropboxOn(ctx), name: "", current: null, dropboxId: null, desired: null, keep: false, parent: null };
    if (!none.connected) return none;
    const key = (s: string) => nameKey(s);
    // The place it should be: under `parent`, called what it's called now when that still stands for `name`.
    const place = (parent: string, current: string | null, standard: string, fits: (leaf: string) => boolean) => {
      const leaf = current ? base(current) : "";
      const keep = !!current && fits(leaf);
      return { desired: `${parent}/${keep ? leaf : standard}`, keep };
    };
    if (a.kind === "client") {
      const id = ctx.db.normalizeId("clients", a.id);
      const c = id ? await ctx.db.get(id) : null;
      if (!c) return none;
      const std = safeFolderName(c.name);
      return { ...none, name: c.name, current: c.dropboxFolder ?? null, dropboxId: c.dropboxId ?? null, ...place("/Clients", c.dropboxFolder ?? null, std, (leaf) => key(leaf) === key(std) || key(leaf) === key(c.name)) };
    }
    if (a.kind === "project") {
      const id = ctx.db.normalizeId("projects", a.id);
      const p = id ? await ctx.db.get(id) : null;
      if (!p) return none;
      const mine = { ...none, name: p.name, current: p.dropboxFolder ?? null, dropboxId: p.dropboxId ?? null };
      const std = safeFolderName(projectFolderName(p));
      const bareJob = (leaf: string) => !!p.jobNumber && key(leaf) === key(p.jobNumber);
      const fits = (leaf: string) => key(leaf) === key(std) || (projectMatches(leaf, p) && !(a.renamed && bareJob(leaf)));
      if (!p.clientId) return p.client?.trim() ? { ...mine, why: `Two clients are called ${p.client}: the portal can't tell which one's folder this project goes in.` } : { ...mine, ...place("/Projects", mine.current, std, fits) };
      const c = await ctx.db.get(p.clientId);
      if (!c) return mine;
      if (!c.dropboxFolder) return { ...mine, parent: { kind: "client", id: c._id } };
      return { ...mine, ...place(c.dropboxFolder, mine.current, std, fits) };
    }
    const id = ctx.db.normalizeId("videos", a.id);
    const x = id ? await ctx.db.get(id) : null;
    if (!x) return none;
    const mine = { ...none, name: x.title, current: x.dropboxFolder ?? null, dropboxId: x.dropboxId ?? null };
    // Waiting for a Confirm to move to another client's project: its folder stays where Dropbox has it.
    if (x.dropboxMoveAsk) return mine;
    const p = await ctx.db.get(x.projectId);
    if (!p) return mine;
    if (!p.dropboxFolder) return { ...mine, parent: { kind: "project", id: p._id } };
    const std = safeFolderName(x.title);
    return { ...mine, ...place(p.dropboxFolder, mine.current, std, (leaf) => key(leaf) === key(std) || key(leaf) === key(x.title)) };
  },
});

// The folder is where it should be: remember it (and take the folders inside it along when it moved).
export const linked = internalMutation({
  args: { kind: kindArg, id: v.string(), folder: v.string(), dropboxId: v.optional(v.string()), moved: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<boolean> => {
    const table = a.kind === "client" ? "clients" : a.kind === "project" ? "projects" : "videos";
    const id = ctx.db.normalizeId(table, a.id);
    const row = id ? await ctx.db.get(id) : null;
    if (!row) return false;
    // Never two things following one folder.
    const others = (await ctx.db.query(table).withIndex("by_dropbox_folder", (q) => q.eq("dropboxFolder", a.folder)).collect()).filter((r) => r._id !== row._id);
    if (others.length && a.moved) {
      // Dec 14 (review L8): Dropbox has just moved this one's folder to that path, so nothing else was there: what
      // another one remembers about it is out of date. This one keeps its (real) folder; the other forgets its (gone) one.
      for (const o of others) await ctx.db.patch(o._id as never, { dropboxFolder: undefined } as never);
    } else if (others.length) { await note(ctx, a.kind, a.id, nameOf(row), "Another one on the portal already follows the Dropbox folder with this name."); return false; }
    const old = row.dropboxFolder;
    await ctx.db.patch(row._id as never, { dropboxFolder: a.folder, dropboxWas: undefined, ...(a.dropboxId ? { dropboxId: a.dropboxId } : {}) } as never);
    if (old && old !== a.folder) {
      await repathStored(ctx, old, a.folder); // download links and the drop list keep pointing at the files
      // The folders inside it went with it (Dec 14, review M3: found by their paths, not by reading every row).
      if (a.kind === "client") await refolder(ctx, "projects", old, a.folder);
      if (a.kind !== "video") await refolder(ctx, "videos", old, a.folder);
    }
    await clear(ctx, a.id);
    return true;
  },
});

// The folder the portal followed is gone from Dropbox: forget it, so a new one can be made.
export const forget = internalMutation({
  args: { kind: kindArg, id: v.string() },
  handler: async (ctx, a) => {
    const table = a.kind === "client" ? "clients" : a.kind === "project" ? "projects" : "videos";
    const id = ctx.db.normalizeId(table, a.id);
    if (id) await ctx.db.patch(id as never, { dropboxFolder: undefined, dropboxId: undefined, dropboxWas: undefined } as never);
  },
});

const nameOf = (row: Doc<"clients"> | Doc<"projects"> | Doc<"videos">) => ("title" in row ? row.title : row.name);
async function note(ctx: MutationCtx, kind: FolderKind, id: string, name: string, text: string) {
  const conn = await ctx.db.query("dropbox").first();
  if (!conn) return;
  const rest = (conn.outErrors ?? []).filter((e) => e.id !== id);
  await ctx.db.patch(conn._id, { outErrors: [{ kind, id, name: name.slice(0, 200), text: text.slice(0, 300), at: Date.now() }, ...rest].slice(0, 30) });
}
async function clear(ctx: MutationCtx, id: string) {
  const conn = await ctx.db.query("dropbox").first();
  if (conn?.outErrors?.some((e) => e.id === id)) await ctx.db.patch(conn._id, { outErrors: conn.outErrors.filter((e) => e.id !== id) });
}
export const failed = internalMutation({
  args: { kind: kindArg, id: v.string(), name: v.string(), text: v.string() },
  handler: async (ctx, a) => { await note(ctx, a.kind, a.id, a.name, a.text); },
});

export const push = internalAction({
  args: { kind: kindArg, id: v.string(), depth: v.optional(v.number()), renamed: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ result: string }> => {
    // Dec 14 (review L4): always for one named business. Without one this would act on whichever Dropbox comes first.
    if (!ctx.asBusiness && (await ctx.runQuery(internal.dropbox.connectedBusinesses, {})).length > 1) throw new Error("dropboxOut.push was called without a business.");
    const depth = a.depth ?? 0;
    let p = await ctx.runQuery(internal.dropboxOut.plan, { kind: a.kind, id: a.id, ...(a.renamed ? { renamed: true } : {}) });
    if (!p.connected) return { result: "no Dropbox" };
    if (p.parent) {
      // The folder above comes first (a client's folder before its project's, a project's before its video's).
      if (depth >= 2) return { result: "no folder above it" };
      await ctx.runAction(internal.dropboxOut.push, { ...p.parent, depth: depth + 1 });
      p = await ctx.runQuery(internal.dropboxOut.plan, { kind: a.kind, id: a.id, ...(a.renamed ? { renamed: true } : {}) });
      if (p.parent) return { result: "no folder above it" };
    }
    const fail = async (text: string) => { await ctx.runMutation(internal.dropboxOut.failed, { kind: a.kind, id: a.id, name: p.name, text }); return { result: `out of step: ${text}` }; };
    if (!p.desired) return p.why ? await fail(p.why) : { result: "nothing to do" };
    const want = p.desired.toLowerCase();
    try {
      if (p.current && p.current === want) return { result: "in step" };
      if (p.current) {
        // Dropbox doesn't rename when only capitals change; the two are the same folder to it.
        try {
          // Keeping the name it has (see plan): the portal only remembers folders in lower case, so the name as
          // Dropbox shows it is read first, or the move would also rename "26210_Arizona" to "26210_arizona".
          let to = p.desired;
          if (p.keep) {
            const now = await dbx(ctx, "/files/get_metadata", { path: p.dropboxId ?? p.current });
            if (typeof now?.path_display === "string") to = `${parentOf(p.desired)}/${base(now.path_display)}`;
          }
          const r = await dbx(ctx, "/files/move_v2", { from_path: p.dropboxId ?? p.current, to_path: to, autorename: false, allow_ownership_transfer: false });
          await ctx.runMutation(internal.dropboxOut.linked, { kind: a.kind, id: a.id, folder: r.metadata.path_lower, dropboxId: r.metadata.id, moved: true });
          return { result: parentOf(p.current) === parentOf(want) ? "renamed" : "moved" };
        } catch (e) {
          if (!(e instanceof DropboxError) || e.status !== 409) throw e;
          if (/to\/conflict/.test(e.summary)) return await fail(`There's already something called ${base(p.desired)} there in Dropbox. Rename one of them, then try again.`);
          if (!/from_lookup\/not_found|path\/not_found/.test(e.summary)) throw e;
          await ctx.runMutation(internal.dropboxOut.forget, { kind: a.kind, id: a.id }); // its folder is gone: make a new one
          p = await ctx.runQuery(internal.dropboxOut.plan, { kind: a.kind, id: a.id, ...(a.renamed ? { renamed: true } : {}) }); // (under its standard name now)
          if (!p.desired) return { result: "nothing to do" };
        }
      }
      let meta: any;
      try {
        meta = (await dbx(ctx, "/files/create_folder_v2", { path: p.desired, autorename: false })).metadata;
      } catch (e) {
        if (!(e instanceof DropboxError) || e.status !== 409 || !/path\/conflict\/folder/.test(e.summary)) throw e;
        meta = await dbx(ctx, "/files/get_metadata", { path: p.desired }); // a folder with this name is already there: it's this one's
      }
      if (meta?.[".tag"] && meta[".tag"] !== "folder") return await fail(`A file called ${base(p.desired)} is in the way in Dropbox.`);
      const ok: boolean = await ctx.runMutation(internal.dropboxOut.linked, { kind: a.kind, id: a.id, folder: meta.path_lower, dropboxId: meta.id });
      return { result: ok ? "made" : "out of step" };
    } catch (e) {
      return await fail(e instanceof DropboxError && e.status === 409 && /malformed_path|disallowed_name/.test(e.summary) ? `Dropbox can't hold a folder called ${base(p.desired)}.` : `Dropbox didn't take the change (${errText(e).slice(0, 120)}).`);
    }
  },
});

// "Make the folders" (Heston, Dec 9): once, every video already on the portal gets its folder, and with it the
// project's and client's folders it sits in. Adds folders; moves and renames nothing.
export const withoutFolder = internalQuery({
  args: {},
  handler: async (ctx) => (await ctx.db.query("videos").collect()).filter((x) => !x.dropboxFolder && !x.dropboxMoveAsk).map((x) => x._id as string).slice(0, 400),
});
export const madeAll = internalMutation({
  args: {},
  handler: async (ctx) => { const conn = await ctx.db.query("dropbox").first(); if (conn && !conn.foldersMadeAt) await ctx.db.patch(conn._id, { foldersMadeAt: Date.now() }); },
});
export const makeAll = internalAction({
  args: { from: v.optional(v.number()) },
  handler: async (ctx, a): Promise<{ made: number; left: number }> => {
    // The list is the videos still without a folder. One that gets its folder leaves the list; one that can't have
    // one stays, so the next run starts past those.
    if (!ctx.asBusiness && (await ctx.runQuery(internal.dropbox.connectedBusinesses, {})).length > 1) throw new Error("dropboxOut.makeAll was called without a business.");
    const from = a.from ?? 0;
    const ids: string[] = await ctx.runQuery(internal.dropboxOut.withoutFolder, {});
    let made = 0, stuck = 0;
    for (const id of ids.slice(from, from + 40)) { const r = await ctx.runAction(internal.dropboxOut.push, { kind: "video", id }); if (r.result === "made") made++; else stuck++; }
    const left = Math.max(0, ids.length - from - 40);
    if (left > 0) await ctx.scheduler.runAfter(1000, internal.dropboxOut.makeAll, { from: from + stuck });
    else await ctx.runMutation(internal.dropboxOut.madeAll, {});
    return { made, left };
  },
});
