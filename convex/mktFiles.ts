// Marketing: pictures and files on an idea, a creative kit, an article or a packet. One place for all four, so the rules
// (this business's own fresh upload, 25 MB, nothing that can run when it's opened) are written once.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./lib/functions";
import { claimUpload, deleteFile } from "./lib/fileOwners";
import { canRun, tidyName } from "./lib/noteBody";
import { label } from "./lib/bookingRows";
import { MAX_FILES, MAX_FILE_BYTES, find, has, isPicture, marketing, must } from "./lib/mkt";
import type { Doc } from "./_generated/dataModel";

const DAY = 86_400_000, MAX_MAIL_PICTURE = 5 * 1024 * 1024;
const on = v.object({ table: v.union(v.literal("mktIdeas"), v.literal("mktKits"), v.literal("mktArticles"), v.literal("mktPackets"), v.literal("mktBlasts")), id: v.string() });

/** The clients and projects a record can be for, for the picker. null: this person doesn't have that page. */
export const homes = query({
  args: {},
  handler: async (ctx) => {
    await marketing(ctx);
    const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
    const clients = (await has(ctx, "clients")) ? (await ctx.db.query("clients").collect()).map((c) => ({ id: c._id as string, name: c.name })).sort(byName) : null;
    const projects = (await has(ctx, "projects")) ? (await ctx.db.query("projects").collect()).map((x) => ({ id: x._id as string, name: label(x) })).sort(byName) : null;
    return { clients, projects };
  },
});

export const uploadUrl = mutation({
  args: { on },
  handler: async (ctx, a) => { await marketing(ctx); await must(ctx, a.on.table, a.on.id); return await ctx.storage.generateUploadUrl(); },
});

/** After the browser uploads a file. A refused one is deleted and the reason returned (throwing would undo the delete).
 *  `inline`: a picture in an article's words. */
export const attach = mutation({
  args: { on, storageId: v.id("_storage"), name: v.string(), inline: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ id: string; url: string | null } | { error: string }> => {
    const { me, biz } = await marketing(ctx);
    const d = await must(ctx, a.on.table, a.on.id);
    const lost = { error: "The file didn't upload. Try again." };
    const meta = await ctx.db.system.get(a.storageId);
    if (!meta || !(await claimUpload(ctx, a.storageId, biz, "marketing", me.userId)).fresh) return lost;
    const refuse = async (error: string) => { await deleteFile(ctx, a.storageId, biz); return { error }; };
    const type = (meta.contentType ?? "application/octet-stream").slice(0, 100), files = d.files ?? [];
    if (meta.size > MAX_FILE_BYTES) return await refuse("That file is over 25 MB. Add a link to it instead.");
    if (files.length >= MAX_FILES) return await refuse(`Up to ${MAX_FILES} files here.`);
    if (canRun(type, a.name)) return await refuse(`${tidyName(a.name, 80)} can't be added: web pages, scripts and SVG files aren't allowed. Zip it, or add a link.`);
    if (a.on.table === "mktBlasts") {
      if ((d as Doc<"mktBlasts">).status !== "draft") return await refuse("This email has been sent. Copy it to change it.");
      if (!a.inline || !/^image\/(png|jpeg|gif)$/.test(type)) return await refuse("Only PNG, JPEG and GIF pictures show in every mail app.");
      if (meta.size > MAX_MAIL_PICTURE) return await refuse("That picture is over 5 MB: too heavy for an email. Make it smaller first.");
    }
    if (a.inline && !isPicture(type)) return await refuse("That isn't a picture this page can show.");
    const id = String(a.storageId), name = tidyName(a.name, 160).replace(/[\\/]/g, "-") || "File", now = Date.now();
    // A picture for an article's or an email's words is theirs once the words are saved with it (lib/mkt.ts keepPictures).
    // Until then it's on the way out, so one that never made it in (the page was left) is deleted a day later.
    const words = !!a.inline && (a.on.table === "mktArticles" || a.on.table === "mktBlasts");
    if (words) await ctx.scheduler.runAfter(DAY + 60_000, internal.mktFiles.dropGone, { on: a.on, fileId: id });
    const next = { files: [...files, { id, name, storageId: a.storageId, size: meta.size, type, at: now, ...(words ? { inline: true, goneAt: now } : {}) }], updatedAt: now };
    await ctx.db.patch(d._id, next);
    // A file added to a packet is an item of it, in the order it was added.
    if (a.on.table === "mktPackets") await ctx.db.patch((d as Doc<"mktPackets">)._id, { items: [...(d as Doc<"mktPackets">).items, { id, kind: "file", ref: id }] });
    return { id, url: await ctx.storage.getUrl(a.storageId) };
  },
});

/** A day after a picture was taken out of the words: its file goes, unless undo put it back since. */
export const dropGone = internalMutation({
  args: { on, fileId: v.string() },
  handler: async (ctx, a) => {
    const x = await find(ctx, a.on.table, a.on.id), f = x?.files?.find((y) => y.id === a.fileId);
    if (!x || !f?.goneAt || f.goneAt > Date.now() - DAY) return null;
    await deleteFile(ctx, f.storageId, x.businessId ?? null);
    const left = x.files!.filter((y) => y.id !== f.id);
    await ctx.db.patch(x._id, { files: left.length ? left : undefined });
    return null;
  },
});

export const detach = mutation({
  args: { on, fileId: v.string() },
  handler: async (ctx, a) => {
    const { biz } = await marketing(ctx);
    const d = await find(ctx, a.on.table, a.on.id);
    const f = d?.files?.find((x) => x.id === a.fileId && !x.inline); // a picture in the words goes with the words (lib/mkt.ts keepPictures)
    if (!d || !f) return null;
    await deleteFile(ctx, f.storageId, biz);
    const left = d.files!.filter((x) => x.id !== f.id);
    await ctx.db.patch(d._id, { files: left.length ? left : undefined, updatedAt: Date.now() });
    if (a.on.table === "mktPackets") await ctx.db.patch((d as Doc<"mktPackets">)._id, { items: (d as Doc<"mktPackets">).items.filter((i) => !(i.kind === "file" && i.ref === f.id)) });
    if (a.on.table === "mktArticles" && (d as Doc<"mktArticles">).coverId === f.id) await ctx.db.patch((d as Doc<"mktArticles">)._id, { coverId: undefined });
    return null;
  },
});
