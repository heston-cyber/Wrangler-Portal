// D248 step 5: when a thing or a project is deleted, its links (links.ts) go with it. Kept apart from links.ts so the
// files that delete things don't pull in the rest.
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import type { MutationCtx } from "../_generated/server";

export async function dropLinksOf(ctx: MutationCtx, kind: string, itemId: string) {
  await dropPictureLinks(ctx, kind, itemId);
  for (const l of await ctx.db.query("links").withIndex("by_item", (x) => x.eq("kind", kind).eq("itemId", itemId)).collect()) await ctx.db.delete(l._id);
}
export async function dropLinksOn(ctx: MutationCtx, projectId: Id<"projects">) {
  await dropPictureLinks(ctx, "project", projectId);
  for (const l of await ctx.db.query("links").withIndex("by_project", (x) => x.eq("projectId", projectId)).collect()) await ctx.db.delete(l._id);
}
/** C-153: the pictures and folders linked to it are no longer; the pictures themselves stay. The first ones now, the rest
 *  a few at a time after (what was deleted reads as gone meanwhile, so nothing shows). */
export async function dropPictureLinks(ctx: MutationCtx, kind: string, itemId: string): Promise<void> {
  const some = await ctx.db.query("pictureLinks").withIndex("by_item", (x) => x.eq("kind", kind).eq("itemId", itemId)).take(20);
  for (const l of some) await ctx.db.delete("pictureLinks", l._id);
  if (some.length === 20) await ctx.scheduler.runAfter(0, internal.pictures.unlinked, { kind, itemId, businessId: some[0]!.businessId! });
}
