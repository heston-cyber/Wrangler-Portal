// Dec 14 (step 7 review M1): who gets to see a video is decided by the project it sits in (the client's people, and
// whoever that project was shared with). Moving a video between two projects keeps the same people only when both
// projects belong to one and the same client record. Two projects with no client are NOT "the same client" (each was
// shared with its own people), and neither is a project that only names a client without being linked to its record.
// Anything else changes who can see the cuts, so it waits for the owner's Confirm.
import type { Id } from "../_generated/dataModel";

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
