// D248 step 5: when a thing or a project is deleted, its links (links.ts) go with it. Kept apart from links.ts so the
// files that delete things don't pull in the rest.
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export async function dropLinksOf(ctx: MutationCtx, kind: string, itemId: string) {
  for (const l of await ctx.db.query("links").withIndex("by_item", (x) => x.eq("kind", kind).eq("itemId", itemId)).collect()) await ctx.db.delete(l._id);
}
export async function dropLinksOn(ctx: MutationCtx, projectId: Id<"projects">) {
  for (const l of await ctx.db.query("links").withIndex("by_project", (x) => x.eq("projectId", projectId)).collect()) await ctx.db.delete(l._id);
}
