// D212/D216 (Dec 4): the demo deployment's shared sample cuts (Blender Foundation's Tears of Steel, CC BY 3.0,
// mango.blender.org). The demo deploy workflow downloads and trims them on GitHub (this deployment never fetches
// anything) and posts each one here with the shared secret. Copies point at them by address; nothing deletes them.
import { v } from "convex/values";
import { httpAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { isDemoDeployment, secretOk } from "./lib/demo";
import type { SampleCut } from "./lib/demoSeed";

/** Files each new copy gets its own copy of (none: contract PDFs are made per copy). */
export const list = internalQuery({
  args: {},
  handler: async () => [] as Array<{ key: string; id: Id<"_storage"> }>,
});

/** The shared sample cuts, in key order. */
export const cuts = internalQuery({
  args: {},
  handler: async (ctx): Promise<SampleCut[]> => (await ctx.db.query("demoAssets").collect()).sort((a, b) => a.key.localeCompare(b.key))
    .map(({ key, url, frames, fpsNum, fpsDen, width, height, bytes }) => ({ key, url, frames, fpsNum, fpsDen, width, height, bytes })),
});

export const save = internalMutation({
  args: { key: v.string(), storageId: v.id("_storage"), frames: v.number(), fpsNum: v.number(), fpsDen: v.number(), width: v.number(), height: v.number(), bytes: v.number() },
  handler: async (ctx, a) => {
    if (!isDemoDeployment()) throw new Error("Not allowed."); // R9 review: a second layer
    const url = await ctx.storage.getUrl(a.storageId);
    if (!url) throw new Error("stored file has no address");
    const old = await ctx.db.query("demoAssets").withIndex("by_key", (q) => q.eq("key", a.key)).unique();
    if (old) { await ctx.db.delete(old._id); await ctx.storage.delete(old.storageId); }
    await ctx.db.insert("demoAssets", { ...a, url, createdAt: Date.now() });
  },
});

/** POST /demo-asset?key=a1&frames=1440&fps=24/1&w=1280&h=534 with the MP4 as the body (the shared secret). */
export const upload = httpAction(async (ctx, req) => {
  if (!isDemoDeployment()) return new Response("Not here.", { status: 404 });
  if (!(await secretOk(req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null, process.env.DEMO_ADMIN_SECRET))) return new Response("Not allowed.", { status: 401 });
  const u = new URL(req.url);
  const key = u.searchParams.get("key") ?? "", [fn, fd] = (u.searchParams.get("fps") ?? "24/1").split("/").map(Number);
  const frames = Number(u.searchParams.get("frames")), w = Number(u.searchParams.get("w")), h = Number(u.searchParams.get("h"));
  if (!/^[a-z0-9-]{1,32}$/.test(key) || !(frames > 0) || !(fn > 0) || !(fd > 0) || !(w > 0) || !(h > 0)) return new Response("Bad request.", { status: 400 });
  const blob = await req.blob();
  if (!blob.size || blob.size > 200 * 1024 * 1024) return new Response("Bad file.", { status: 400 });
  const storageId = await ctx.storage.store(new Blob([await blob.arrayBuffer()], { type: "video/mp4" }));
  await ctx.runMutation(internal.demoAssets.save, { key, storageId, frames, fpsNum: fn, fpsDen: fd, width: w, height: h, bytes: blob.size });
  return new Response(JSON.stringify({ ok: true, key }), { status: 200, headers: { "content-type": "application/json" } });
});
