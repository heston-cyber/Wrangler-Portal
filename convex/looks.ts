// C-166: the team's look recipes and .cube LUTs, the same ones in the phone's Viewfinder and in the site's editor. The
// team's own, with the Shoots switch, as pictures are: no client, guest or crew reaches them. The phone's side is written
// down in the project's files ("WP - Recipes and LUTs contract (C-166)"), so a change here is a change for phones already
// out. Everything goes by the key its maker gave it; the later change wins; what's deleted here is no longer in the list.
import { v, ConvexError } from "convex/values";
import { mutation, query } from "./lib/functions";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll } from "./lib/access";
import { audit } from "./lib/audit";
import { businessInScope } from "./lib/business";
import { claimUpload, deleteFile } from "./lib/fileOwners";
import { MAX_LUTS, MAX_LUT_BYTES, MAX_RECIPES, changedAt, cleanRecipe, goodLookKey, isGone, lutBy, markGone, recipeBy } from "./lib/looks";
import { tidyName } from "./lib/noteBody";
import { bump } from "./lib/rate";

async function team(ctx: QueryCtx | MutationCtx) {
  const me = await requireAll(ctx, "shoots"), biz = businessInScope(ctx);
  if (!biz) throw new ConvexError("Not allowed.");
  return { me, biz };
}
const madeOf = (m: string | null | undefined) => (m && /^[a-z0-9-]{2,20}$/.test(m) ? m : undefined);

type Me = Awaited<ReturnType<typeof team>>["me"];
/** Who changed it last, kept when that isn't who made it; and a line in Activity then, as anyone on the team may. */
async function changedBy(ctx: MutationCtx, me: Me, x: Doc<"recipes"> | Doc<"luts">, what: string) {
  const mine = x.byId === me.userId;
  if (!mine) await audit(ctx, { kind: "settings", text: `Changed ${x.by}'s ${what} "${x.name}"`, link: "/production/looks" });
  return mine ? { lastById: undefined, lastBy: undefined } : { lastById: me.userId, lastBy: me.name?.trim() || me.email };
}

/** Everything, the last changed first. A LUT's `url` is its .cube file. `place`: the business this is; a phone keeps what it
 *  has per place and sends it with every save, so nothing from one business lands in another (lib/functions.ts). */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const { me, biz } = await team(ctx);
    const recipes = await ctx.db.query("recipes").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_RECIPES);
    const luts = await ctx.db.query("luts").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_LUTS);
    const mine = (x: { byId?: Id<"users"> }) => x.byId === me.userId, last = (a: { at: number }, b: { at: number }) => b.at - a.at;
    return {
      place: ctx.scope.place ?? null,
      recipes: recipes.map((r) => ({ id: r.key, name: r.name, star: r.starBy.includes(me.userId), at: r.at, recipe: r.recipe, by: r.by, changedBy: r.lastBy ?? r.by, mine: mine(r) })).sort(last),
      luts: (await Promise.all(luts.map(async (l) => ({ id: l.key, name: l.name, made: l.made ?? null, points: l.points, size: l.size, at: l.at, url: await ctx.storage.getUrl(l.storageId), by: l.by, changedBy: l.lastBy ?? l.by, mine: mine(l) })))).sort(last),
    };
  },
});

/** A new recipe, or a change to one: only what's sent changes. `kept: false`: someone changed it later than this, so theirs
 *  stays; with `gone`, it was deleted here and stays deleted. My own star counts either way. `at` left out: now. */
export const saveRecipe = mutation({
  args: { id: v.string(), name: v.optional(v.string()), recipe: v.optional(v.string()), at: v.optional(v.number()), star: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ id: string; kept: boolean; gone?: boolean }> => {
    const { me, biz } = await team(ctx);
    const recipe = a.recipe === undefined ? null : cleanRecipe(a.recipe), name = tidyName(a.name ?? "", 60), at = changedAt(a.at);
    if (!goodLookKey(a.id) || (a.recipe !== undefined && !recipe)) throw new ConvexError("That recipe can't be saved.");
    const had = await recipeBy(ctx, biz, a.id), stars = (now: Id<"users">[]) => (a.star === undefined ? now : a.star ? [...new Set([...now, me.userId])] : now.filter((x) => x !== me.userId));
    if (had) {
      const starBy = stars(had.starBy), kept = at >= had.at, change = kept && ((!!name && name !== had.name) || (!!recipe && recipe !== had.recipe));
      if (change) await ctx.db.patch("recipes", had._id, { ...(name ? { name } : {}), ...(recipe ? { recipe } : {}), at, starBy, ...(await changedBy(ctx, me, had, "recipe")) });
      else if (a.star !== undefined) await ctx.db.patch("recipes", had._id, { starBy });
      return { id: a.id, kept };
    }
    if (await isGone(ctx, biz, a.id)) return { id: a.id, kept: false, gone: true };
    if (!recipe) throw new ConvexError("That recipe isn't here any more.");
    if ((await ctx.db.query("recipes").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_RECIPES)).length >= MAX_RECIPES) throw new ConvexError(`Up to ${MAX_RECIPES} recipes. Delete one you don't use.`);
    await ctx.db.insert("recipes", { businessId: biz, key: a.id, name: name || "Recipe", recipe, starBy: stars([]), byId: me.userId, by: me.name?.trim() || me.email, at, createdAt: Date.now() });
    return { id: a.id, kept: true };
  },
});

/** My own favorites; nobody else's list changes. */
export const starRecipe = mutation({
  args: { id: v.string(), on: v.boolean() },
  handler: async (ctx, a) => {
    const { me, biz } = await team(ctx);
    const r = await recipeBy(ctx, biz, a.id);
    if (r && r.starBy.includes(me.userId) !== a.on) await ctx.db.patch("recipes", r._id, { starBy: a.on ? [...r.starBy, me.userId] : r.starBy.filter((x) => x !== me.userId) });
    return null;
  },
});

export const removeRecipe = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    const { me, biz } = await team(ctx);
    const r = await recipeBy(ctx, biz, a.id);
    if (!r) return null;
    if (me.team && r.byId !== me.userId) throw new ConvexError("You can delete the recipes you saved. The owner can delete the others.");
    await ctx.db.delete("recipes", r._id);
    await markGone(ctx, biz, a.id);
    await audit(ctx, { kind: "deleted", text: `Deleted the recipe "${r.name}"`, link: "/production/looks" });
    return null;
  },
});

export const uploadUrl = mutation({
  args: {},
  handler: async (ctx) => { const { me } = await team(ctx); await bump(ctx, "lutUpload", me.userId); return await ctx.storage.generateUploadUrl(); },
});

/** After the .cube file is up. The same id again adds no second one. A file that's refused is deleted and the reason
 *  returned (throwing would undo the delete). */
export const saveLut = mutation({
  args: { id: v.string(), name: v.string(), made: v.optional(v.union(v.string(), v.null())), points: v.number(), storageId: v.id("_storage"), at: v.optional(v.number()) },
  handler: async (ctx, a): Promise<{ id: string; again: boolean } | { error: string; gone?: boolean }> => {
    const { me, biz } = await team(ctx);
    if (!(await ctx.db.system.get(a.storageId))) return { error: "The LUT didn't upload. Try again." };
    const { fresh } = await claimUpload(ctx, a.storageId, biz, "lut", me.userId);
    const refuse = async (error: string) => { if (fresh) await deleteFile(ctx, a.storageId, biz); return { error }; };
    if (!goodLookKey(a.id)) return await refuse("That LUT can't be saved.");
    const had = await lutBy(ctx, biz, a.id);
    if (had) { if (fresh && had.storageId !== a.storageId) await deleteFile(ctx, a.storageId, biz); return { id: a.id, again: true }; }
    if (await isGone(ctx, biz, a.id)) return { ...(await refuse("This LUT was deleted. Import it again to have it back.")), gone: true };
    if (!fresh) return { error: "The LUT didn't upload. Try again." };
    const f = await ctx.db.system.get(a.storageId);
    // Never a page or a picture: the file is handed out again from an address of its own.
    if (!/^(text\/plain|application\/octet-stream)\s*(;[^,]*)?$/.test(f?.contentType ?? "")) return await refuse("Only .cube LUTs can be saved.");
    if (!f?.size || f.size > MAX_LUT_BYTES) return await refuse("This LUT is too large. WP keeps LUTs up to 60 MB.");
    if ((await ctx.db.query("luts").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_LUTS)).length >= MAX_LUTS) return await refuse(`Up to ${MAX_LUTS} LUTs. Delete one you don't use.`);
    const made = madeOf(a.made);
    await ctx.db.insert("luts", { businessId: biz, key: a.id, name: tidyName(a.name, 60) || "LUT", ...(made ? { made } : {}), points: Math.min(65536, Math.max(2, Math.round(a.points) || 2)), storageId: a.storageId, size: f.size, byId: me.userId, by: me.name?.trim() || me.email, at: changedAt(a.at), createdAt: Date.now() });
    return { id: a.id, again: false };
  },
});

/** Its name, or the log it was made for (null: not said). */
export const changeLut = mutation({
  args: { id: v.string(), name: v.optional(v.string()), made: v.optional(v.union(v.string(), v.null())), at: v.optional(v.number()) },
  handler: async (ctx, a): Promise<{ id: string; kept: boolean }> => {
    const { me, biz } = await team(ctx);
    const l = await lutBy(ctx, biz, a.id), at = changedAt(a.at), name = a.name === undefined ? "" : tidyName(a.name, 60);
    if (!l) throw new ConvexError("That LUT isn't here any more.");
    if (at < l.at) return { id: a.id, kept: false };
    await ctx.db.patch("luts", l._id, { ...(name ? { name } : {}), ...(a.made === undefined ? {} : { made: madeOf(a.made) }), at, ...(await changedBy(ctx, me, l, "LUT")) });
    return { id: a.id, kept: true };
  },
});

/** The file too. Recipes that use it stay, without it, and say so. */
export const removeLut = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    const { me, biz } = await team(ctx);
    const l = await lutBy(ctx, biz, a.id);
    if (!l) return null;
    if (me.team && l.byId !== me.userId) throw new ConvexError("You can delete the LUTs you added. The owner can delete the others.");
    await deleteFile(ctx, l.storageId, biz);
    await ctx.db.delete("luts", l._id);
    await markGone(ctx, biz, a.id);
    await audit(ctx, { kind: "deleted", text: `Deleted the LUT "${l.name}"`, link: "/production/looks" });
    return null;
  },
});
