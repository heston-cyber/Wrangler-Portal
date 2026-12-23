// C-095 and C-096 (Heston, Dec 22): files going into a delivery from the browser, and the pictures made of delivered files.
//   - An upload goes straight into the business's Dropbox, in Apps/Wrangler Review/Delivery files/<Client>/<Project>/
//     (a new file only: nothing there is moved, renamed or replaced, and the render watcher ignores that folder), the
//     same way as a file request's (fileRequests.ts): up to 150 MB directly, bigger in 8 MB pieces, up to 2 GB.
//   - A business with no Dropbox connected keeps small files (100 MB) in the portal itself.
//   - Pictures: Dropbox makes a small and a screen-size one of a photo; the owner's browser makes one of a video.
import { httpAction } from "./_generated/server";
import { action, forBusiness, internalAction, internalMutation, internalQuery, mutation } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { pauseOf } from "./lib/paused";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll } from "./lib/access";
import { label } from "./lib/bookingRows";
import { claimUpload, deleteFile, recordFile } from "./lib/fileOwners";
import { bump } from "./lib/rate";
import { CHUNK, content, DIRECT_MAX, dropboxToken, MAX_BYTES, rpc, safeName } from "./fileRequests";
import { DropboxError } from "./dropbox";
import { deliveryOf, homesOf, MAX_FILES, mediaOf, runsDeliveries, touch } from "./delivery";
import { corsHeaders } from "./signing";

/** The most one file kept in the portal itself may weigh (no Dropbox connected). */
export const PORTAL_MAX = 100 * 1024 ** 2;
const UPLOAD_MS = 24 * 3_600_000;
const PICTURE = /^image\/(jpeg|png|webp)$/, LOGO = /^image\/(jpeg|png|webp|svg\+xml)$/, MAX_PICTURE = 12 * 1024 ** 2;

// ---------- uploads ----------

type Started = { uploadId: Id<"deliveryUploads"> } & ({ mode: "direct" | "portal"; url: string } | { mode: "chunks"; token: string; chunk: number });
/** Starts one file: checks it's allowed, gives it a name nobody else in the folder has, and says where to send it. */
export const start = action({
  args: { itemId: v.id("deliveryItems"), name: v.string(), size: v.number() },
  handler: async (ctx, a): Promise<Started> => {
    const name = safeName(a.name, 140);
    if (!(a.size > 0)) throw new ConvexError(`${name} is empty.`);
    if (a.size > MAX_BYTES) throw new ConvexError(`${name} is over 2 GB. Put it in the project's Dropbox folder, then add it from there.`);
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const token = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const u: { uploadId: Id<"deliveryUploads">; folder: string; mode: "direct" | "chunks" | "portal"; url: string | null; businessId: Id<"businesses"> | null } = await ctx.runMutation(internal.deliveryMedia.open, { itemId: a.itemId, name, size: a.size, token });
    if (u.mode === "portal") return { uploadId: u.uploadId, mode: "portal", url: u.url! };
    try {
      const t = await dropboxToken(ctx, u.businessId);
      const taken: string[] = [];
      let r = await rpc(t, "/files/list_folder", { path: u.folder, limit: 2000 }); // (it may not exist yet)
      for (let page = 0; r.status === 200 && page < 5; page++) {
        for (const e of r.json?.entries ?? []) taken.push(String(e.name));
        if (!r.json?.has_more) break;
        r = await rpc(t, "/files/list_folder/continue", { cursor: r.json.cursor });
      }
      const path: string = await ctx.runMutation(internal.deliveryMedia.reserve, { uploadId: u.uploadId, folder: u.folder, taken });
      if (u.mode === "chunks") return { uploadId: u.uploadId, mode: "chunks", token, chunk: CHUNK };
      const l = await rpc(t, "/files/get_temporary_upload_link", { commit_info: { path, mode: "add", autorename: false, mute: true }, duration: 4 * 3600 });
      if (l.status !== 200 || !l.json?.link) throw new Error(l.json?.error_summary ?? l.text.slice(0, 120));
      return { uploadId: u.uploadId, mode: "direct", url: String(l.json.link) };
    } catch (e) {
      await ctx.runMutation(internal.deliveryMedia.fail, { uploadId: u.uploadId });
      const m = String((e as Error).message);
      console.error("delivery upload start", m.slice(0, 160));
      throw new ConvexError(/missing_scope/.test(m) ? "Your Dropbox isn't set up to take uploads yet. Reconnect it in Settings." : "Dropbox didn't answer. Try again in a minute.");
    }
  },
});

export const open = internalMutation({
  args: { itemId: v.id("deliveryItems"), name: v.string(), size: v.number(), token: v.string() },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx as unknown as QueryCtx, "projects");
    const it = await ctx.db.get(a.itemId);
    if (!it) throw new ConvexError("That folder isn't here any more.");
    const d = await deliveryOf(ctx, it.deliveryId);
    const p = await ctx.db.get(d.projectId);
    if (!p) throw new ConvexError("That project isn't here any more.");
    await bump(ctx, "deliveryUpload", d._id);
    const now = Date.now();
    const rows = await ctx.db.query("deliveryUploads").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect();
    for (const r of rows) if (r.expiresAt < now) await ctx.db.delete(r._id);
    const have = await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect();
    if (have.length + rows.filter((r) => r.status === "uploading" && r.expiresAt >= now).length >= MAX_FILES) throw new ConvexError("Up to 2,000 files in a delivery.");
    const dropbox = !!(await ctx.db.query("dropbox").withIndex("by_business", (q) => q.eq("businessId", d.businessId)).first());
    if (!dropbox && a.size > PORTAL_MAX) throw new ConvexError(`${a.name} is over 100 MB. Connect Dropbox in Settings to add bigger files.`);
    const mode = !dropbox ? "portal" as const : a.size <= DIRECT_MAX ? "direct" as const : "chunks" as const;
    const client = p.clientId ? (await ctx.db.get(p.clientId))?.name : null;
    const uploadId = await ctx.db.insert("deliveryUploads", { ...(d.businessId ? { businessId: d.businessId } : {}), deliveryId: d._id, itemId: it._id, name: a.name, size: a.size, path: "", mode, ...(mode === "chunks" ? { token: a.token } : {}), email: me.email, offset: 0, status: "uploading", expiresAt: now + UPLOAD_MS, createdAt: now });
    return { uploadId, mode, businessId: d.businessId ?? null, folder: `/Delivery files/${safeName(client || "One-offs", 80)}/${safeName(label(p), 80)}`, url: mode === "portal" ? await ctx.storage.generateUploadUrl() : null };
  },
});
/** A name that's free in Dropbox and among uploads still on their way: "name (2).ext". */
export const reserve = internalMutation({
  args: { uploadId: v.id("deliveryUploads"), folder: v.string(), taken: v.array(v.string()) },
  handler: async (ctx, { uploadId, folder, taken }): Promise<string> => {
    const u = await ctx.db.get(uploadId);
    if (!u) throw new ConvexError("This upload isn't here.");
    const others = (await ctx.db.query("deliveryUploads").withIndex("by_delivery", (q) => q.eq("deliveryId", u.deliveryId)).collect()).filter((x) => x._id !== uploadId && x.path && x.status !== "failed");
    const busy = new Set([...taken, ...others.map((x) => x.path.split("/").pop()!)].map((n) => n.toLowerCase()));
    const dot = u.name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [u.name.slice(0, dot), u.name.slice(dot)] : [u.name, ""];
    let name = u.name;
    for (let n = 2; busy.has(name.toLowerCase()); n++) name = `${stem} (${n})${ext}`;
    await ctx.db.patch(uploadId, { name, path: `${folder}/${name}` });
    return `${folder}/${name}`;
  },
});
export const fail = internalMutation({
  args: { uploadId: v.id("deliveryUploads") },
  handler: async (ctx, { uploadId }) => { const u = await ctx.db.get(uploadId); if (u?.status === "uploading") await ctx.db.patch(uploadId, { status: "failed" }); },
});
const NOT_OPEN = "This upload isn't open any more. Try the file again.";
export const mineUpload = internalQuery({
  args: { uploadId: v.id("deliveryUploads") },
  handler: async (ctx, { uploadId }) => {
    await requireAll(ctx, "projects");
    const u = await ctx.db.get(uploadId);
    const d = u ? await ctx.db.get(u.deliveryId) : null;
    return u && d && u.expiresAt > Date.now() ? { ...u, businessId: d.businessId ?? null } : null;
  },
});
/** After a direct upload: the file is looked for at the exact path it was given, and added if it's all there. */
export const finishDirect = action({
  args: { uploadId: v.id("deliveryUploads") },
  handler: async (ctx, { uploadId }): Promise<{ assetId: Id<"deliveryAssets"> }> => {
    const u: (Omit<Doc<"deliveryUploads">, "businessId"> & { businessId: Id<"businesses"> | null }) | null = await ctx.runQuery(internal.deliveryMedia.mineUpload, { uploadId });
    if (u?.status === "done" && u.assetId) return { assetId: u.assetId };
    if (!u || u.mode !== "direct" || !u.path || u.status !== "uploading") throw new ConvexError(NOT_OPEN);
    const r = await rpc(await dropboxToken(ctx, u.businessId), "/files/get_metadata", { path: u.path });
    if (r.status !== 200 || r.json?.[".tag"] !== "file") throw new ConvexError("Dropbox doesn't have the file yet. Try it again.");
    if (r.json.size !== u.size) { await ctx.runMutation(internal.deliveryMedia.fail, { uploadId }); throw new ConvexError("The file Dropbox got isn't the size it should be. Try it again."); }
    return { assetId: await forBusiness(ctx, u.businessId).runMutation(internal.deliveryMedia.complete, { uploadId, path: String(r.json.path_lower), name: String(r.json.name), ...(r.json.id ? { dbxId: String(r.json.id) } : {}) }) };
  },
});
/** After an upload into the portal itself. */
export const finishPortal = mutation({
  args: { uploadId: v.id("deliveryUploads"), storageId: v.id("_storage") },
  handler: async (ctx, a): Promise<{ assetId: Id<"deliveryAssets"> | null; error: string | null }> => {
    await requireAll(ctx, "projects");
    const u = await ctx.db.get(a.uploadId);
    if (!u || u.mode !== "portal" || u.status !== "uploading" || u.expiresAt < Date.now()) throw new ConvexError(NOT_OPEN);
    if (!(await claimUpload(ctx, a.storageId, u.businessId ?? null, "delivery")).fresh) throw new ConvexError(NOT_OPEN);
    const meta = await ctx.db.system.get(a.storageId);
    // Review L7: a refused one is deleted and the reason returned (a throw would leave the file behind, nobody's).
    const refuse = async (error: string) => { await deleteFile(ctx, a.storageId, u.businessId ?? null); await ctx.db.patch(u._id, { status: "failed" }); return { assetId: null, error }; };
    if (!meta || meta.size > PORTAL_MAX) return await refuse("That file is over 100 MB.");
    if (!(await ctx.db.get(u.itemId))) return await refuse("That folder isn't here any more.");
    return { assetId: await addUploaded(ctx, u, { name: u.name, size: meta.size, source: "file", fileId: a.storageId }), error: null };
  },
});
/** A file that finished arriving becomes one of the folder's, not published yet. */
async function addUploaded(ctx: MutationCtx, u: Doc<"deliveryUploads">, file: { name: string; size: number } & ({ source: "file"; fileId: Id<"_storage"> } | { source: "dropbox"; dropboxPath: string; dbxId?: string })) {
  const it = await ctx.db.get(u.itemId);
  if (!it) throw new ConvexError("That folder isn't here any more.");
  const d = await deliveryOf(ctx, it.deliveryId);
  const order = Math.max(0, ...(await ctx.db.query("deliveryAssets").withIndex("by_item", (q) => q.eq("itemId", it._id)).collect()).map((x) => x.order)) + 1;
  const assetId = await ctx.db.insert("deliveryAssets", { ...(d.businessId ? { businessId: d.businessId } : {}), deliveryId: d._id, itemId: it._id, ...file, order, published: false, createdAt: Date.now() });
  await ctx.db.patch(u._id, { status: "done", offset: u.size, assetId });
  await touch(ctx, d);
  return assetId;
}
export const complete = internalMutation({
  args: { uploadId: v.id("deliveryUploads"), path: v.string(), name: v.string(), dbxId: v.optional(v.string()) },
  handler: async (ctx, a): Promise<Id<"deliveryAssets">> => {
    const u = await ctx.db.get(a.uploadId);
    if (!u) throw new ConvexError(NOT_OPEN);
    if (u.status === "done" && u.assetId) return u.assetId;
    const id = await addUploaded(ctx, u, { source: "dropbox", name: a.name, size: u.size, dropboxPath: a.path.toLowerCase(), ...(a.dbxId ? { dbxId: a.dbxId } : {}) });
    await ctx.scheduler.runAfter(0, internal.deliveryMedia.settle, { deliveryId: u.deliveryId });
    return id;
  },
});

// The pieces of a big file: POST /upload/delivery?t=<upload token>&o=<offset>, the bytes as the body (as /upload/chunk).
export const chunkPreflight = httpAction(async (_ctx, req) => new Response(null, { status: 204, headers: corsHeaders(req) }));
export const chunk = httpAction(async (ctx, req) => {
  const out = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...corsHeaders(req) } });
  const url = new URL(req.url);
  const token = (url.searchParams.get("t") ?? "").slice(0, 80);
  const offset = Number(url.searchParams.get("o"));
  if (!token || !Number.isSafeInteger(offset) || offset < 0) return out({ error: "Bad request." }, 400);
  const u = await ctx.runQuery(internal.deliveryMedia.byToken, { token });
  if (u?.status === "done") return out({ done: true, assetId: u.assetId }); // a lost reply to the last piece
  if (!u || u.status !== "uploading" || u.expiresAt < Date.now() || !u.path) return out({ error: NOT_OPEN }, 410);
  if (offset !== u.offset) return out({ offset: u.offset }, 409); // the browser picks up where the portal is
  const body = await req.arrayBuffer();
  const len = body.byteLength, last = offset + len === u.size;
  if (offset < u.size ? !len || len > CHUNK || offset + len > u.size || (!last && len !== CHUNK) : len > 0) return out({ error: "That piece is the wrong size." }, 400);
  try {
    const t = await dropboxToken(ctx, u.businessId ?? null);
    let sessionId = u.sessionId;
    if (offset < u.size) {
      const r = offset === 0 ? await content(t, "/files/upload_session/start", { close: false }, body) : await content(t, "/files/upload_session/append_v2", { cursor: { session_id: sessionId, offset }, close: false }, body);
      if (offset === 0 && r.json?.session_id) sessionId = String(r.json.session_id);
      if (r.status !== 200 || !sessionId) {
        const right = r.json?.error?.correct_offset;
        if (typeof right === "number" && sessionId) { await ctx.runMutation(internal.deliveryMedia.advance, { uploadId: u._id, from: u.offset, to: right, sessionId }); return out({ offset: right }, 409); }
        throw new Error(r.json?.error_summary ?? r.text.slice(0, 160));
      }
      await ctx.runMutation(internal.deliveryMedia.advance, { uploadId: u._id, from: offset, to: offset + len, sessionId });
      if (!last) return out({ offset: offset + len });
    }
    // Every byte is in: commit it at its own name. If an earlier try committed it and the answer was lost, it's there.
    const f = await content(t, "/files/upload_session/finish", { cursor: { session_id: sessionId, offset: u.size }, commit: { path: u.path, mode: "add", autorename: false, mute: true } }, null);
    let meta = f.status === 200 && f.json?.path_lower ? f.json : null;
    if (!meta) { const m = await rpc(t, "/files/get_metadata", { path: u.path }); if (m.status === 200 && m.json?.[".tag"] === "file" && m.json.size === u.size) meta = m.json; }
    if (!meta) throw new Error(f.json?.error_summary ?? f.text.slice(0, 160));
    const assetId = await forBusiness(ctx, u.businessId ?? null).runMutation(internal.deliveryMedia.complete, { uploadId: u._id, path: String(meta.path_lower), name: String(meta.name), ...(meta.id ? { dbxId: String(meta.id) } : {}) });
    return out({ done: true, assetId });
  } catch (e) {
    console.error("delivery upload chunk", String((e as Error).message).slice(0, 200));
    return out({ error: "Dropbox didn't take that piece. The upload will try again." }, 502);
  }
});
export const byToken = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const u = await ctx.db.query("deliveryUploads").withIndex("by_token", (q) => q.eq("token", token)).first();
    if (await pauseOf(ctx, u?.businessId)) return null; // MT4: paused, the upload stops
    // Review L10: the token alone isn't enough once the person who started it no longer runs deliveries here.
    return u?.mode === "chunks" && (!u.email || await runsDeliveries(ctx, u.email, u.businessId)) ? u : null;
  },
});
export const advance = internalMutation({
  args: { uploadId: v.id("deliveryUploads"), from: v.number(), to: v.number(), sessionId: v.string() },
  handler: async (ctx, a) => { const u = await ctx.db.get(a.uploadId); if (u?.status === "uploading" && u.offset === a.from) await ctx.db.patch(a.uploadId, { offset: a.to, sessionId: a.sessionId }); },
});

// ---------- pictures ----------

/** Where the owner's browser puts a picture (a video's frame, a page's cover or logo). */
export const pictureUrl = mutation({
  args: { deliveryId: v.string() },
  handler: async (ctx, a) => { await requireAll(ctx, "projects"); await deliveryOf(ctx, a.deliveryId); return await ctx.storage.generateUploadUrl(); },
});
/** Uses it: as the page's cover or logo, or as a file's picture. A refused one is deleted and the reason returned. */
export const setPicture = mutation({
  args: { deliveryId: v.string(), storageId: v.id("_storage"), as: v.union(v.literal("cover"), v.literal("logo"), v.object({ assetId: v.id("deliveryAssets"), size: v.union(v.literal("small"), v.literal("large")) })) },
  handler: async (ctx, a): Promise<{ error: string | null }> => {
    await requireAll(ctx, "projects");
    const d = await deliveryOf(ctx, a.deliveryId);
    const biz = d.businessId ?? null;
    if (!(await claimUpload(ctx, a.storageId, biz, "delivery-picture")).fresh) throw new ConvexError("The picture didn't upload. Try again.");
    const meta = await ctx.db.system.get(a.storageId);
    const refuse = async (error: string) => { await deleteFile(ctx, a.storageId, biz); return { error }; };
    if (!meta || !(a.as === "logo" ? LOGO : PICTURE).test(meta.contentType ?? "")) return await refuse(a.as === "logo" ? "A logo needs to be an SVG, PNG, JPG or WebP." : "A picture needs to be a PNG, JPG or WebP.");
    if (meta.size > MAX_PICTURE) return await refuse("That picture is over 12 MB. Pick a smaller one.");
    if (typeof a.as === "object") {
      const x = await ctx.db.get(a.as.assetId);
      if (!x || x.deliveryId !== d._id) return await refuse("That file isn't here any more.");
      const field = a.as.size === "small" ? "previewId" as const : "largeId" as const;
      await deleteFile(ctx, x[field], biz);
      await ctx.db.patch(x._id, { [field]: a.storageId, previewTried: x.previewTried ?? Date.now() });
      return { error: null };
    }
    const look = { ...(d.look ?? {}) };
    if (a.as === "cover") { await deleteFile(ctx, look.coverFileId, biz); look.coverFileId = a.storageId; look.noCover = undefined; look.coverAssetId = undefined; }
    else { await deleteFile(ctx, look.logoFileId, biz); look.logoFileId = a.storageId; }
    await ctx.db.patch(d._id, { look, updatedAt: Date.now() });
    return { error: null };
  },
});

/** What Dropbox can make a picture of (its list), up to 20 MB. */
const THUMBS = /\.(jpe?g|png|tiff?|gif|webp|ppm|bmp)$/i, THUMB_MAX = 20 * 1024 ** 2;
const canThumb = (x: Pick<Doc<"deliveryAssets">, "dropboxPath" | "size">) => THUMBS.test(x.dropboxPath ?? "") && (x.size ?? 0) <= THUMB_MAX;
const formatOf = (path: string) => (/\.(png|gif|webp)$/i.test(path) ? "png" : "jpeg"); // a logo keeps its see-through parts

export const unsettled = internalQuery({
  args: { deliveryId: v.id("deliveries") },
  handler: async (ctx, a) => {
    const d = await ctx.db.get(a.deliveryId);
    if (!d) return null;
    const connected = !!(await ctx.db.query("dropbox").withIndex("by_business", (q) => q.eq("businessId", d.businessId)).first());
    const files = connected ? (await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", d._id)).collect()).filter((x) => x.source === "dropbox" && !x.previewTried).slice(0, 25) : [];
    return { businessId: d.businessId ?? null, files: files.map((x) => ({ _id: x._id, path: x.dropboxPath!, thumb: canThumb(x) && !x.previewId })) };
  },
});
/** Looks at new files in Dropbox, 25 at a time: keeps Dropbox's own id for each (so a file moved or renamed there is still
 *  found) and a small picture of each photo. Reads only. */
export const settle = internalAction({
  args: { deliveryId: v.id("deliveries") },
  handler: async (ctx, a): Promise<number> => {
    const q: { businessId: Id<"businesses"> | null; files: Array<{ _id: Id<"deliveryAssets">; path: string; thumb: boolean }> } | null = await ctx.runQuery(internal.deliveryMedia.unsettled, a);
    if (!q?.files.length) return 0;
    const t = await dropboxToken(ctx, q.businessId);
    const pics = q.files.filter((f) => f.thumb);
    const found = new Map<string, { dbxId?: string; previewId?: Id<"_storage"> }>();
    if (pics.length) {
      const r = await fetch("https://content.dropboxapi.com/2/files/get_thumbnail_batch", { method: "POST", headers: { Authorization: `Bearer ${t}`, "content-type": "application/json" }, body: JSON.stringify({ entries: pics.map((f) => ({ path: f.path, format: formatOf(f.path), size: "w640h480", mode: "fitone_bestfit" })) }) });
      if (r.status === 429 || r.status >= 500) throw new Error(`Dropbox thumbnails: ${r.status}`); // the next change to the delivery tries again
      const entries = r.ok ? ((await r.json()) as { entries?: Array<{ ".tag": string; thumbnail?: string; metadata?: { id?: string } }> }).entries ?? [] : [];
      for (let i = 0; i < pics.length; i++) {
        const e = entries[i];
        if (e?.[".tag"] !== "success" || !e.thumbnail) continue;
        const bytes = Uint8Array.from(atob(e.thumbnail), (c) => c.charCodeAt(0));
        found.set(pics[i]._id, { previewId: await ctx.storage.store(new Blob([bytes], { type: `image/${formatOf(pics[i].path)}` })), ...(e.metadata?.id ? { dbxId: e.metadata.id } : {}) });
      }
    }
    const rest = q.files.filter((f) => !found.get(f._id)?.dbxId);
    for (let i = 0; i < rest.length; i += 5) await Promise.all(rest.slice(i, i + 5).map(async (f) => {
      const m = await rpc(t, "/files/get_metadata", { path: f.path });
      if (m.status === 200 && m.json?.id) found.set(f._id, { ...found.get(f._id), dbxId: String(m.json.id) });
    }));
    const as = forBusiness(ctx, q.businessId);
    await as.runMutation(internal.deliveryMedia.settled, { files: q.files.map((f) => ({ assetId: f._id, ...(found.get(f._id) ?? {}) })) });
    if (q.files.length === 25) await as.scheduler.runAfter(0, internal.deliveryMedia.settle, a);
    return q.files.length;
  },
});
export const settled = internalMutation({
  args: { files: v.array(v.object({ assetId: v.id("deliveryAssets"), dbxId: v.optional(v.string()), previewId: v.optional(v.id("_storage")), largeId: v.optional(v.id("_storage")) })) },
  handler: async (ctx, { files }) => {
    for (const f of files) {
      const x = await ctx.db.get(f.assetId);
      const keep: Partial<Doc<"deliveryAssets">> = { previewTried: Date.now(), ...(f.dbxId ? { dbxId: f.dbxId } : {}) };
      for (const k of ["previewId", "largeId"] as const) {
        const id = f[k];
        if (!id) continue;
        if (!x || x[k]) { await ctx.storage.delete(id); continue; } // gone meanwhile, or made twice
        await recordFile(ctx, id, x.businessId ?? null, "delivery-picture");
        keep[k] = id;
      }
      if (x) await ctx.db.patch(x._id, keep);
    }
    return null;
  },
});
const foldersOf = async (ctx: QueryCtx, x: Doc<"deliveryAssets">) => { const d = await ctx.db.get(x.deliveryId); return await homesOf(ctx, d ? await ctx.db.get(d.projectId) : null); };
/** Where a delivered file went when it was moved or renamed in Dropbox, or null. Its id alone isn't enough (review L6):
 *  the same size, and still in this project's folders or its client's part of Delivery files. A file filed under someone
 *  else, or saved over, isn't this client's any more. */
type Moved = { dbxId?: string; size?: number; folders: string[] };
async function movedTo(token: string, was: string, m: Moved): Promise<string | null> {
  if (!m.dbxId || !m.size) return null;
  const r = await rpc(token, "/files/get_metadata", { path: m.dbxId });
  const at = r.status === 200 && r.json?.[".tag"] === "file" && r.json.size === m.size ? String(r.json.path_lower ?? "") : "";
  const own = /^\/delivery files\/[^/]+\/[^/]+(?=\/)/.exec(was.toLowerCase())?.[0];
  return at && [...m.folders, ...(own ? [own] : [])].some((f) => at.startsWith(`${f.toLowerCase()}/`)) ? at : null;
}
export const pictureSource = internalQuery({
  args: { assetId: v.id("deliveryAssets") },
  handler: async (ctx, a) => { const x = await ctx.db.get(a.assetId); return x ? { path: x.source === "dropbox" && canThumb(x) ? x.dropboxPath! : null, moved: { dbxId: x.dbxId, size: x.size, folders: await foldersOf(ctx, x) }, largeId: x.largeId ?? null, businessId: x.businessId ?? null } : null; },
});
/** The screen-size picture of a photo in Dropbox, made the first time someone opens it. Null: none can be made. The
 *  caller has already been checked (delivery.assetUrl). */
export const large = internalAction({
  args: { assetId: v.id("deliveryAssets") },
  handler: async (ctx, a): Promise<Id<"_storage"> | null> => {
    const s: { path: string | null; moved: Moved; largeId: Id<"_storage"> | null; businessId: Id<"businesses"> | null } | null = await ctx.runQuery(internal.deliveryMedia.pictureSource, a);
    if (!s || s.largeId || !s.path) return s?.largeId ?? null;
    try {
      const t = await dropboxToken(ctx, s.businessId);
      for (const at of ["its path", "moved"]) {
        const path = at === "moved" ? await movedTo(t, s.path, s.moved) : s.path;
        if (!path) continue;
        const r = await fetch("https://content.dropboxapi.com/2/files/get_thumbnail_v2", { method: "POST", headers: { Authorization: `Bearer ${t}`, "Dropbox-API-Arg": JSON.stringify({ resource: { ".tag": "path", path }, format: formatOf(s.path), size: "w2048h1536", mode: "fitone_bestfit" }).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`) } });
        if (!r.ok) continue;
        const largeId = await ctx.storage.store(new Blob([await r.arrayBuffer()], { type: `image/${formatOf(s.path)}` }));
        await forBusiness(ctx, s.businessId).runMutation(internal.deliveryMedia.settled, { files: [{ assetId: a.assetId, largeId }] });
        const now: { largeId: Id<"_storage"> | null } | null = await ctx.runQuery(internal.deliveryMedia.pictureSource, a);
        return now?.largeId ?? null;
      }
    } catch (e) { console.error("delivery picture", String((e as Error).message).slice(0, 120)); }
    return null;
  },
});
/** A link to the file itself, about 4 hours: at its path, or by Dropbox's own id when it was moved or renamed there. */
export const fileUrl = internalAction({
  args: { path: v.string(), moved: v.object({ dbxId: v.optional(v.string()), size: v.optional(v.number()), folders: v.array(v.string()) }) },
  handler: async (ctx: ActionCtx, { path, moved }): Promise<string> => {
    try { return await ctx.runAction(internal.dropbox.temporaryLink, { path }); }
    catch (e) {
      if (!(e instanceof DropboxError) && !/Dropbox 409/.test(String((e as Error).message))) throw e;
      const at = await movedTo(await dropboxToken(ctx, (ctx as { asBusiness?: Id<"businesses"> }).asBusiness ?? null), path, moved);
      if (!at) throw new ConvexError("This file isn't in Dropbox any more.");
      return await ctx.runAction(internal.dropbox.temporaryLink, { path: at });
    }
  },
});
