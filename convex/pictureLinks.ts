// C-153: a picture, several, or a whole folder shown on something else: a shoot, a project, a board item, a mood board,
// a client and more (lib/pictures.ts TARGETS). A linked folder is read as it is now, so pictures added to it later show
// there too. Every read checks again that the person may open the thing.
import { v, ConvexError } from "convex/values";
import { mutation, query } from "./lib/functions";
import { requireAll } from "./lib/access";
import { audit } from "./lib/audit";
import { businessInScope } from "./lib/business";
import { FOLDER_GONE, MAX_LINKS, MAX_ON, STEP, STRIP, TARGETS, TARGET_KINDS, canKind, findTargets, folderOf, kindArg, linkOn, pictureOf, showAll, target, type Picture, type TargetKind } from "./lib/pictures";

const NOT_HERE = "That isn't here any more.";

/** What this person may link to: the newest of each kind, or the ones with these words in their name. */
export const targets = query({
  args: { q: v.optional(v.string()), kind: v.optional(kindArg) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "shoots");
    return { kinds: TARGET_KINDS.filter((k) => canKind(me, k)).map((k) => ({ kind: k, label: TARGETS[k].label })), items: await findTargets(ctx, me, a.q ?? "", a.kind ?? null) };
  },
});

export const link = mutation({
  args: { ids: v.optional(v.array(v.string())), folderId: v.optional(v.string()), kind: kindArg, itemId: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "shoots"), biz = businessInScope(ctx);
    if ((a.ids?.length ?? 0) > STEP) throw new ConvexError(`Up to ${STEP} pictures at a time.`);
    const on = await target(ctx, me, a.kind, a.itemId);
    if (!on || !biz) throw new ConvexError(NOT_HERE);
    const f = a.folderId ? await folderOf(ctx, a.folderId) : null;
    if (a.folderId && !f) throw new ConvexError(FOLDER_GONE);
    const now = Date.now(), room = MAX_ON - (await ctx.db.query("pictureLinks").withIndex("by_item", (q) => q.eq("kind", a.kind).eq("itemId", on.id)).take(MAX_ON)).length;
    let n = 0;
    const add = async (what: Parameters<typeof linkOn>[1]) => {
      if (await linkOn(ctx, what, a.kind, on.id)) return;
      const links = await ("pictureId" in what ? ctx.db.query("pictureLinks").withIndex("by_picture", (q) => q.eq("pictureId", what.pictureId)) : ctx.db.query("pictureLinks").withIndex("by_folder", (q) => q.eq("folderId", what.folderId))).take(MAX_LINKS);
      if (links.length >= MAX_LINKS) throw new ConvexError(`A picture or a folder can be linked to up to ${MAX_LINKS} things.`);
      if (n >= room) throw new ConvexError(`Up to ${MAX_ON} linked pictures and folders here. Link a folder instead.`);
      await ctx.db.insert("pictureLinks", { businessId: biz, ...what, kind: a.kind, itemId: on.id, createdAt: now }); n++;
    };
    if (f) await add({ folderId: f._id });
    for (const id of new Set(a.ids ?? [])) { const p = await pictureOf(ctx, id); if (p) await add({ pictureId: p._id }); }
    // A private note's or meeting's name isn't for Activity.
    if (n) await audit(ctx, { kind: "moved", text: `Linked ${f ? `the picture folder "${f.name}"` : n === 1 ? "a picture" : `${n} pictures`} to ${TARGETS[a.kind].private ? `a ${a.kind}` : on.title}`, ...(TARGETS[a.kind].private ? {} : { link: on.path }) });
    return n;
  },
});

/** Takes a link away. The picture or folder, and what it was on, stay as they are. */
export const unlink = mutation({
  args: { id: v.optional(v.string()), folderId: v.optional(v.string()), kind: kindArg, itemId: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "shoots");
    const on = await target(ctx, me, a.kind, a.itemId);
    if (!on) throw new ConvexError(NOT_HERE);
    const f = a.folderId ? await folderOf(ctx, a.folderId) : null, p = a.id ? await pictureOf(ctx, a.id) : null;
    for (const w of [f && { folderId: f._id }, p && { pictureId: p._id }]) { const l = w ? await linkOn(ctx, w, a.kind, on.id) : null; if (l) await ctx.db.delete("pictureLinks", l._id); }
    return null;
  },
});

/** Where a picture or a folder shows. `folder`: through the folder it's in. Only what this person may open. */
export const of = query({
  args: { id: v.optional(v.string()), folderId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "shoots");
    const p = a.id ? await pictureOf(ctx, a.id) : null, f = a.folderId ? await folderOf(ctx, a.folderId) : null, fid = f?._id ?? p?.folderId;
    const rows = [
      ...(p ? (await ctx.db.query("pictureLinks").withIndex("by_picture", (q) => q.eq("pictureId", p._id)).take(50)).map((l) => ({ l, folder: false })) : []),
      ...(fid ? (await ctx.db.query("pictureLinks").withIndex("by_folder", (q) => q.eq("folderId", fid)).take(50)).map((l) => ({ l, folder: !f })) : []),
    ];
    const memo = new Map<string, unknown>(), out = [];
    for (const { l, folder } of rows) {
      const t = await target(ctx, me, l.kind as TargetKind, l.itemId, memo);
      if (t) out.push({ kind: l.kind as TargetKind, itemId: t.id, title: t.title, path: t.path, folder });
    }
    return out;
  },
});

/** What's linked to a thing, for its own page: its folders (with their newest pictures) and single pictures. */
export const on = query({
  args: { kind: kindArg, itemId: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "shoots");
    const t = await target(ctx, me, a.kind, a.itemId);
    if (!t) return null;
    const folders = [], single: Picture[] = [], inside = new Set<string>();
    for (const l of await ctx.db.query("pictureLinks").withIndex("by_item", (q) => q.eq("kind", a.kind).eq("itemId", t.id)).order("desc").take(MAX_ON)) {
      const f = l.folderId ? await ctx.db.get("pictureFolders", l.folderId) : null, p = l.pictureId ? await ctx.db.get("pictures", l.pictureId) : null;
      if (p) single.push(p);
      if (!f) continue;
      inside.add(f._id);
      const strip: Picture[] = folders.length < 20 ? await ctx.db.query("pictures").withIndex("by_home", (q) => q.eq("businessId", f.businessId).eq("folderId", f._id)).order("desc").take(STRIP) : [];
      folders.push({ _id: f._id, name: f.name, count: f.count, pictures: await showAll(ctx, strip, me.userId) });
    }
    // One that also comes with its folder shows once.
    const loose = single.filter((p) => !p.folderId || !inside.has(p.folderId)).sort((x, y) => y.at - x.at);
    return { title: t.title, folders, pictures: await showAll(ctx, loose, me.userId) };
  },
});
