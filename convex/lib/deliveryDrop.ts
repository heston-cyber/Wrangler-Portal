// Dec 22 (review M4, L7): taking files, or a whole delivery, off the page. What people see goes at once; what was kept
// for each file (its pictures, a file the portal was holding, its comments) is cleared up right after, a few at a time,
// so a folder of 2,000 photos comes off as surely as one. Nothing here touches Dropbox or a cut in Review.
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { deleteFile } from "./fileOwners";

const NOW = 800, EACH = 40, ROWS = 200;
export type Leftover = { id: Id<"deliveryAssets">; parts: Id<"_storage">[] };
type Biz = Id<"businesses"> | undefined;
const as = (biz: Biz) => (biz ? { asBusiness: biz } : {});
const partsOf = (x: Doc<"deliveryAssets">) => [x.previewId, x.largeId, x.fileId].filter((f): f is Id<"_storage"> => !!f);

export async function dropAssets(ctx: MutationCtx, biz: Biz, xs: Doc<"deliveryAssets">[]) {
  if (xs.length <= EACH) return await sweepUp(ctx, biz, { files: xs.map((x) => ({ id: x._id, parts: partsOf(x) })) });
  for (const x of xs.slice(0, NOW)) await ctx.db.delete(x._id); // (past that, their folder is gone already, so nobody sees them)
  for (let i = 0; i < xs.length; i += EACH) await ctx.scheduler.runAfter(0, internal.delivery.sweep, { ...as(biz), files: xs.slice(i, i + EACH).map((x) => ({ id: x._id, parts: partsOf(x) })) });
}

/** The whole delivery (its project was deleted): no page and no link opens it from now on. */
export async function dropDeliveries(ctx: MutationCtx, projectId: Id<"projects">) {
  for (const d of await ctx.db.query("deliveries").withIndex("by_project", (q) => q.eq("projectId", projectId)).collect()) {
    for (const f of [d.look?.coverFileId, d.look?.logoFileId]) await deleteFile(ctx, f, d.businessId ?? null);
    await ctx.db.delete(d._id);
    await ctx.scheduler.runAfter(0, internal.delivery.sweep, { ...as(d.businessId), deliveryId: d._id });
  }
}
export const dropLinkComments = (ctx: MutationCtx, biz: Biz, linkId: Id<"deliveryLinks">) => sweepUp(ctx, biz, { linkId });

export async function sweepUp(ctx: MutationCtx, biz: Biz, a: { files?: Leftover[]; linkId?: Id<"deliveryLinks">; deliveryId?: Id<"deliveries"> }) {
  const more: Leftover[] = [];
  for (const f of a.files ?? []) {
    if (await ctx.db.get(f.id)) await ctx.db.delete(f.id);
    for (const p of f.parts) await deleteFile(ctx, p, biz ?? null);
    const talk = await ctx.db.query("deliveryComments").withIndex("by_asset", (q) => q.eq("assetId", f.id)).take(20);
    for (const c of talk) await ctx.db.delete(c._id);
    if (talk.length === 20) more.push({ id: f.id, parts: [] });
  }
  if (more.length) await ctx.scheduler.runAfter(0, internal.delivery.sweep, { ...as(biz), files: more });
  if (a.linkId) {
    const talk = await ctx.db.query("deliveryComments").withIndex("by_link_asset", (q) => q.eq("linkId", a.linkId!)).take(ROWS);
    for (const c of talk) await ctx.db.delete(c._id);
    if (talk.length === ROWS) await ctx.scheduler.runAfter(0, internal.delivery.sweep, { ...as(biz), linkId: a.linkId });
  }
  if (a.deliveryId) {
    const id = a.deliveryId;
    const files = await ctx.db.query("deliveryAssets").withIndex("by_delivery", (q) => q.eq("deliveryId", id)).take(ROWS);
    if (files.length) await dropAssets(ctx, biz, files);
    let n = files.length;
    for (const t of ["deliveryItems", "deliveryLinks", "deliveryUploads", "deliveryComments"] as const) {
      const rows = await ctx.db.query(t).withIndex("by_delivery", (q) => q.eq("deliveryId", id)).take(ROWS);
      for (const r of rows) await ctx.db.delete(r._id);
      n += rows.length;
    }
    if (n) await ctx.scheduler.runAfter(0, internal.delivery.sweep, { ...as(biz), deliveryId: id });
  }
}
