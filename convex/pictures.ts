// C-153: the team's pictures: stills the phone's Scout tools keep (Viewfinder, Light Meter, Sun Tracker) and ones
// added on the site, in folders. The rules are in lib/pictures.ts; the phone's contract is in the project's files
// ("WP - Pictures contract (C-153)"), so a change here is a change for phones already out.
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import { requireAll } from "./lib/access";
import { audit } from "./lib/audit";
import { businessInScope } from "./lib/business";
import { bump } from "./lib/rate";
import { dropPictureLinks } from "./lib/links";
import { tidyName } from "./lib/noteBody";
import { FOLDER_GONE, GONE, MAX_FOLDERS, MAX_IN_FOLDER, PAGE, STEP, STEP_REMOVE, byKey, clearPicture, folderOf, goodKey, groupsOf, inGroup, kindArg, linkOn, looseOnes, mayCount, noRoomOn, pictureName, pictureOf, recount, saveArgs, showAll, takePicture, target, type Ctx, type Group, type Picture, type Saved } from "./lib/pictures";

async function team(ctx: Ctx) {
  const me = await requireAll(ctx, "shoots"), biz = businessInScope(ctx);
  if (!biz) throw new ConvexError("Not allowed.");
  return { me, biz };
}
/** The pictures named, each once; ones that are gone are left out. */
async function picked(ctx: Ctx, ids: string[], max = STEP): Promise<Picture[]> {
  if (ids.length > max) throw new ConvexError(`Up to ${max} pictures at a time.`);
  const out: Picture[] = [];
  for (const id of new Set(ids)) { const p = await pictureOf(ctx, id); if (p) out.push(p); }
  return out;
}

/** Which of my own captures are here already, by the key the phone gave them. */
export const have = query({
  args: { keys: v.array(v.string()) },
  handler: async (ctx, a) => {
    const { me, biz } = await team(ctx);
    const out: Array<{ key: string; id: Id<"pictures">; name: string; folderId: Id<"pictureFolders"> | null }> = [];
    for (const key of [...new Set(a.keys)].slice(0, 100)) { const p = await byKey(ctx, biz, me.userId, key); if (p) out.push({ key, id: p._id, name: p.name, folderId: p.folderId ?? null }); }
    return out;
  },
});

const inFolder = (ctx: Ctx, biz: Id<"businesses">, folderId: Id<"pictureFolders"> | undefined) => ctx.db.query("pictures").withIndex("by_home", (q) => q.eq("businessId", biz).eq("folderId", folderId)).order("desc");

export const folders = query({
  args: {},
  handler: async (ctx) => {
    const { me, biz } = await team(ctx);
    const out = [];
    for (const f of await ctx.db.query("pictureFolders").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_FOLDERS)) {
      const p = f.count ? await inFolder(ctx, biz, f._id).first() : null;
      const links = (await ctx.db.query("pictureLinks").withIndex("by_folder", (q) => q.eq("folderId", f._id)).take(50)).filter((l) => mayCount(me, l.kind)).length;
      out.push({ _id: f._id, name: f.name, count: f.count, cover: p ? await ctx.storage.getUrl(p.thumbId ?? p.storageId) : null, key: f.byId === me.userId ? f.key ?? null : null, links });
    }
    return out.sort((x, y) => x.name.localeCompare(y.name));
  },
});

/** C-184: the clients and projects with pictures, for the Gallery's own way in. */
export const groups = query({ args: {}, handler: async (ctx) => { const { me, biz } = await team(ctx); return await groupsOf(ctx, me, biz); } });

/** Pictures, the newest first, a page at a time: all of them, one folder's, one client's or project's (C-184), the ones in
 *  no folder, or the loose ones (no folder, client or project). */
export const library = query({
  args: { folderId: v.optional(v.string()), clientId: v.optional(v.string()), projectId: v.optional(v.string()), unfiled: v.optional(v.boolean()), loose: v.optional(v.boolean()), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a) => {
    const { me, biz } = await team(ctx);
    const f = a.folderId ? await folderOf(ctx, a.folderId) : null;
    if (a.folderId && !f) return null;
    if (a.clientId || a.projectId || a.loose) {
      // Its name is checked as its own page has it: a client needs Clients, a project Projects (or a shoot of it).
      let g: Group | null = null, group: { kind: "client" | "project"; _id: string; name: string } | null = null;
      if (a.clientId || a.projectId) {
        const kind = a.clientId ? "client" as const : "project" as const, gid = a.clientId ?? a.projectId!;
        const all = await groupsOf(ctx, me, biz), hit = kind === "client" ? all.clients.find((c) => c._id === gid) : [...all.projects, ...all.clients.flatMap((c) => c.projects)].find((p) => p._id === gid);
        const own = hit ? null : await target(ctx, me, kind, gid); // one with no pictures yet
        if (!hit && !own) return null;
        group = { kind, _id: gid, name: hit?.name ?? own!.title };
        g = kind === "client" ? { clientId: gid as Id<"clients"> } : { projectId: gid as Id<"projects"> };
      }
      const r = g ? await inGroup(ctx, me, biz, g, a.cursor ?? null) : await looseOnes(ctx, me, biz, a.cursor ?? null);
      return { folder: null, group, pictures: await showAll(ctx, r.pictures, me.userId), next: r.next };
    }
    const q = f || a.unfiled ? inFolder(ctx, biz, f?._id) : ctx.db.query("pictures").withIndex("by_business_at", (x) => x.eq("businessId", biz)).order("desc");
    const r = await q.paginate({ cursor: a.cursor ?? null, numItems: PAGE });
    return { folder: f ? { _id: f._id, name: f.name, count: f.count } : null, group: null, pictures: await showAll(ctx, r.page, me.userId), next: r.isDone ? null : r.continueCursor };
  },
});

export const addFolder = mutation({
  args: { name: v.string(), key: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { me, biz } = await team(ctx);
    if (a.key !== undefined && !goodKey(a.key)) throw new ConvexError("That folder can't be saved.");
    const all = await ctx.db.query("pictureFolders").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_FOLDERS);
    const had = a.key ? all.find((f) => f.byId === me.userId && f.key === a.key) : null;
    if (had) return had._id;
    if (all.length >= MAX_FOLDERS) throw new ConvexError(`Up to ${MAX_FOLDERS} folders.`);
    return await ctx.db.insert("pictureFolders", { businessId: biz, name: tidyName(a.name, 60) || "New folder", byId: me.userId, ...(a.key ? { key: a.key } : {}), count: 0, createdAt: Date.now() });
  },
});

export const renameFolder = mutation({
  args: { folderId: v.string(), name: v.string() },
  handler: async (ctx, a) => {
    await team(ctx);
    const f = await folderOf(ctx, a.folderId), name = tidyName(a.name, 60);
    if (!f) throw new ConvexError(FOLDER_GONE);
    if (name) await ctx.db.patch("pictureFolders", f._id, { name });
    return null;
  },
});

/** The folder and where it was linked. Its pictures stay, in no folder. */
export const removeFolder = mutation({
  args: { folderId: v.string() },
  handler: async (ctx, a) => {
    const { biz } = await team(ctx);
    const f = await folderOf(ctx, a.folderId);
    if (!f) return null;
    await ctx.db.delete("pictureFolders", f._id);
    await ctx.scheduler.runAfter(0, internal.pictures.emptied, { folderId: f._id, businessId: biz });
    await audit(ctx, { kind: "deleted", text: `Deleted the picture folder "${f.name}" (its pictures stay)`, link: "/production/pictures" });
    return null;
  },
});
/** A deleted folder's pictures and links, a few at a time. */
export const emptied = internalMutation({
  args: { folderId: v.id("pictureFolders"), businessId: v.id("businesses") },
  handler: async (ctx, a) => {
    if (await ctx.db.get("pictureFolders", a.folderId)) return null;
    const links = await ctx.db.query("pictureLinks").withIndex("by_folder", (q) => q.eq("folderId", a.folderId)).take(STEP);
    for (const l of links) await ctx.db.delete("pictureLinks", l._id);
    const pics = await ctx.db.query("pictures").withIndex("by_home", (q) => q.eq("businessId", a.businessId).eq("folderId", a.folderId)).take(STEP);
    for (const p of pics) await ctx.db.patch("pictures", p._id, { folderId: undefined });
    if (links.length === STEP || pics.length === STEP) await ctx.scheduler.runAfter(0, internal.pictures.emptied, a);
    return null;
  },
});

/** The rest of a deleted thing's links (lib/links.ts took the first ones). The pictures stay. */
export const unlinked = internalMutation({
  args: { kind: v.string(), itemId: v.string(), businessId: v.id("businesses") },
  handler: async (ctx, a) => { await dropPictureLinks(ctx, a.kind, a.itemId); return null; },
});

export const uploadUrl = mutation({
  args: {},
  handler: async (ctx) => { const { me } = await team(ctx); await bump(ctx, "pictureUpload", me.userId); return await ctx.storage.generateUploadUrl(); },
});

/** After the file is up. The same key again makes no second picture. `to` links it in the same step. */
export const save = mutation({
  args: { ...saveArgs, folderId: v.optional(v.string()), to: v.optional(v.object({ kind: kindArg, id: v.string() })) },
  handler: async (ctx, { folderId, to, ...a }): Promise<Saved> => {
    const { me, biz } = await team(ctx);
    const f = folderId ? await folderOf(ctx, folderId) : null, on = to ? await target(ctx, me, to.kind, to.id) : null;
    const r = await takePicture(ctx, { biz, userId: me.userId, name: me.name?.trim() || me.email }, a, f, folderId && !f ? FOLDER_GONE : to && !on ? "What it goes on isn't here any more." : to && on ? await noRoomOn(ctx, to.kind, on.id) : null);
    if (!("error" in r) && to && on && !(await linkOn(ctx, { pictureId: r.id }, to.kind, on.id))) await ctx.db.insert("pictureLinks", { businessId: biz, pictureId: r.id, kind: to.kind, itemId: on.id, createdAt: Date.now() });
    return r;
  },
});

export const rename = mutation({
  args: { id: v.string(), name: v.string() },
  handler: async (ctx, a) => {
    await team(ctx);
    const p = await pictureOf(ctx, a.id);
    if (!p) throw new ConvexError(GONE);
    if (a.name.trim()) await ctx.db.patch("pictures", p._id, { name: pictureName(a.name) });
    return null;
  },
});

/** Into a folder, or out of every folder. What a picture is linked to stays as it is. */
export const move = mutation({
  args: { ids: v.array(v.string()), folderId: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    await team(ctx);
    const f: Doc<"pictureFolders"> | null = a.folderId ? await folderOf(ctx, a.folderId) : null;
    if (a.folderId && !f) throw new ConvexError(FOLDER_GONE);
    const go = (await picked(ctx, a.ids)).filter((p) => p.folderId !== f?._id), counts = new Map<Id<"pictureFolders">, number>();
    if (f && f.count + go.length > MAX_IN_FOLDER) throw new ConvexError(`A folder holds up to ${MAX_IN_FOLDER} pictures.`);
    for (const p of go) {
      if (p.folderId) counts.set(p.folderId, (counts.get(p.folderId) ?? 0) - 1);
      await ctx.db.patch("pictures", p._id, { folderId: f?._id });
    }
    if (f) counts.set(f._id, go.length);
    await recount(ctx, counts);
    return null;
  },
});

/** Deleted for good, with their files. A team member's own; the owner can delete anyone's. */
export const remove = mutation({
  args: { ids: v.array(v.string()) },
  handler: async (ctx, a) => {
    const { me } = await team(ctx);
    const go = await picked(ctx, a.ids, STEP_REMOVE), counts = new Map<Id<"pictureFolders">, number>();
    if (me.team && go.some((p) => p.byId !== me.userId)) throw new ConvexError("You can delete the pictures you saved. The owner can delete the others.");
    for (const p of go) { if (p.folderId) counts.set(p.folderId, (counts.get(p.folderId) ?? 0) - 1); await clearPicture(ctx, p); }
    await recount(ctx, counts);
    if (go.length) await audit(ctx, { kind: "deleted", text: go.length === 1 ? `Deleted the picture "${go[0]!.name}"` : `Deleted ${go.length} pictures`, link: "/production/pictures" });
    return go.length;
  },
});
