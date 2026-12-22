// Dec 14 (step 7 review M1): who gets to see a video is decided by the project it sits in (the client's people, and
// whoever that project was shared with). Moving a video between two projects keeps the same people only when both
// projects belong to one and the same client record. Two projects with no client are NOT "the same client" (each was
// shared with its own people), and neither is a project that only names a client without being linked to its record.
// Anything else changes who can see the cuts, so it waits for the owner's Confirm.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { inside } from "./dropboxRepath";
import { dropAssets } from "./deliveryDrop";

type HasClient = { clientId?: Id<"clients"> } | null | undefined;
export const sameAudience = (a: HasClient, b: HasClient): boolean => !!a?.clientId && !!b?.clientId && a.clientId === b.clientId;

/** Dec 14 (Heston, second review N-M3: "they lose access"): a cut delivered from a project is still that project's
 *  people's only while its video is in that project, or in another project of the same client. A video moved to another
 *  client takes its cuts with it: the first client's Delivery page, final files and links stop handing them out.
 *  (The move removes those entries too; this is the check at the door, for anything that was missed.) */
export async function cutStillThere(
  ctx: { db: { get: (id: any) => Promise<any> } },
  project: { _id: Id<"projects">; clientId?: Id<"clients"> },
  versionId: Id<"versions"> | undefined,
): Promise<boolean> {
  if (!versionId) return true;
  const ver = await ctx.db.get(versionId);
  const vid = ver ? await ctx.db.get(ver.videoId) : null;
  if (!vid) return false;
  if (vid.projectId === project._id) return true;
  return sameAudience(project, await ctx.db.get(vid.projectId));
}

/** The same for a file handed out by its Dropbox path (third review T-M1): when that file is the original of a cut,
 *  the cut's video decides. A file that isn't a cut (a master, stills, a document) isn't affected here; the move takes
 *  those back (takeBackCuts, takeBackFromOthers). */
export async function fileStillThere(ctx: QueryCtx | MutationCtx, project: { _id: Id<"projects">; clientId?: Id<"clients">; businessId?: Id<"businesses"> }, path: string | undefined): Promise<boolean> {
  if (!path) return true;
  // MT2: in the project's own business. Another one's Dropbox may well hold a file at the same path.
  for (const f of await ctx.db.query("dropFiles").withIndex("by_business_path", (q) => q.eq("businessId", project.businessId).eq("pathLower", path.toLowerCase())).collect()) {
    if (f.versionId && !(await cutStillThere(ctx, project, f.versionId))) return false;
  }
  return true;
}

/** Third review T-L1: a project moved to another client. Delivery files and final files of OTHER projects that point
 *  into its videos' Dropbox folders (a video moved here from a project of the old client, its master left delivered
 *  there) are taken off those projects, unless that project is now the same client's. Returns how many. */
export async function takeBackFromOthers(ctx: MutationCtx, p: Doc<"projects">, newClientId: Id<"clients"> | undefined): Promise<number> {
  let gone = 0;
  const off = new Map<Id<"businesses"> | undefined, Doc<"deliveryAssets">[]>();
  const mine = { clientId: newClientId };
  const theirs = async (projectId: Id<"projects">) => projectId !== p._id && !sameAudience(await ctx.db.get(projectId), mine);
  for (const vid of await ctx.db.query("videos").withIndex("by_project", (q) => q.eq("projectId", p._id)).collect()) {
    if (!vid.dropboxFolder) continue;
    const r = inside(vid.dropboxFolder.toLowerCase());
    for (const f of await ctx.db.query("deliveryFiles").withIndex("by_dropbox_path", (q) => q.gte("dropboxPath", r.from).lt("dropboxPath", r.to)).collect()) {
      if (await theirs(f.projectId)) { await ctx.db.delete(f._id); gone++; }
    }
    for (const a of await ctx.db.query("deliveryAssets").withIndex("by_dropbox_path", (q) => q.gte("dropboxPath", r.from).lt("dropboxPath", r.to)).collect()) {
      const d = await ctx.db.get(a.deliveryId);
      if (!d || !(await theirs(d.projectId))) continue;
      const it = await ctx.db.get(a.itemId);
      if (it?.coverId === a._id) await ctx.db.patch(it._id, { coverId: undefined });
      off.set(d.businessId, [...(off.get(d.businessId) ?? []), a]);
      gone++;
    }
  }
  for (const [biz, xs] of off) await dropAssets(ctx, biz, xs);
  return gone;
}
