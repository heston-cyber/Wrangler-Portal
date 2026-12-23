// C-166 (Heston, Dec 23: "Keep on the Mac: editor and importer for luts and recipes"): what the shared recipes and LUTs
// (looks.ts) are checked for. What a recipe means is the phone's and the editor's (src/lib/look/recipe.ts); here it only
// has to be small, plain and readable, so a field a newer phone adds isn't lost on the way through.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";

/** As many as the phone keeps. */
export const MAX_RECIPES = 200, MAX_LUTS = 100;
/** A 129-point .cube, the largest there is, is about 58 MB. */
export const MAX_LUT_BYTES = 60 * 1024 * 1024;
const MAX_RECIPE = 4000;

/** An id from the phone (rx-…, lut-…) or the editor. */
export const goodLookKey = (k: string) => /^[A-Za-z0-9_-]{8,40}$/.test(k);

/** The recipe as it's kept, or null when it isn't one: one flat object of numbers, short words, yes or no, and short
 *  rows of numbers. */
export function cleanRecipe(text: string): string | null {
  if (text.length > MAX_RECIPE) return null;
  let o: unknown;
  try { o = JSON.parse(text); } catch { return null; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const all = Object.entries(o);
  const num = (x: unknown) => typeof x === "number" && Number.isFinite(x);
  const ok = all.length > 0 && all.length <= 60 && all.every(([k, x]) => /^[A-Za-z][A-Za-z0-9]{0,30}$/.test(k)
    && (x === null || typeof x === "boolean" || num(x) || (typeof x === "string" && x.length <= 60) || (Array.isArray(x) && x.length <= 32 && x.every(num))));
  const kept = ok ? JSON.stringify(o) : null;
  return kept && kept.length <= MAX_RECIPE ? kept : null; // written out again a number can take more room (1e20)
}
/** When something was changed, never later than now: a phone whose clock runs ahead can't win for good. Left out: now (the
 *  site). A time that isn't one is the oldest there is, so an old record without one never beats a real change. */
export const changedAt = (at: number | undefined) => (at === undefined ? Date.now() : at > 0 ? Math.min(at, Date.now()) : 1);

type Ctx = QueryCtx | MutationCtx;
export const recipeBy = (ctx: Ctx, biz: Id<"businesses">, key: string): Promise<Doc<"recipes"> | null> => ctx.db.query("recipes").withIndex("by_key", (q) => q.eq("businessId", biz).eq("key", key)).first();
const goneBy = (ctx: Ctx, biz: Id<"businesses">, key: string) => ctx.db.query("looksGone").withIndex("by_key", (q) => q.eq("businessId", biz).eq("key", key)).first();
/** Deleted here before: it stays deleted, whatever a phone still sends. */
export const isGone = async (ctx: Ctx, biz: Id<"businesses">, key: string) => !!(await goneBy(ctx, biz, key));
const YEAR = 366 * 86_400_000;
export async function markGone(ctx: MutationCtx, biz: Id<"businesses">, key: string) {
  if (!(await goneBy(ctx, biz, key))) await ctx.db.insert("looksGone", { businessId: biz, key, at: Date.now() });
  for (const old of await ctx.db.query("looksGone").withIndex("by_business", (q) => q.eq("businessId", biz)).take(5)) if (old.at < Date.now() - YEAR) await ctx.db.delete("looksGone", old._id); // the oldest first, a few at a time
}
export const lutBy = (ctx: Ctx, biz: Id<"businesses">, key: string): Promise<Doc<"luts"> | null> => ctx.db.query("luts").withIndex("by_key", (q) => q.eq("businessId", biz).eq("key", key)).first();
