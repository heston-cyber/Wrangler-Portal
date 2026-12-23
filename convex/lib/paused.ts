// Wrangler Portal, MT4 (Heston, Dec 22: "looks good"): pausing a business. The platform admin pauses one from the admin
// page (platform.ts); while it's paused its people are shut out, its private links and booking page are closed, its jobs
// are skipped and none of its email goes out. Nothing is deleted or changed, so turning it back on brings everything back.
//
// The one place that says whether a business is paused. Asked by the guard under every public function (lib/functions.ts),
// by "who is calling" (lib/access.ts), and by each door that runs as trusted code: the signing page, the connector,
// uploads, the scheduled jobs and the email door. tests/paused.test.ts calls every public function on a paused business.
//
// A pause is a row of its own, not a field on the business: every page reads this, and a business's own row changes often.
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

import { PAUSED } from "./pausedText";
export { PAUSED };
export const pausedError = () => new ConvexError(PAUSED);

type Db = Pick<QueryCtx["db"] | MutationCtx["db"], "query">;

/** `by` on a pause the clock made for not paying (MT5, lib/wpBill.ts), so paying ends that one and never one the platform
 *  admin made. */
export const BY_BILLING = "billing";
/** The pause a business is under now, or null. */
export async function pauseOf(ctx: { db: Db }, businessId: Id<"businesses"> | null | undefined): Promise<Doc<"businessPauses"> | null> {
  if (!businessId) return null;
  return await ctx.db.query("businessPauses").withIndex("by_business_ended", (q) => q.eq("businessId", businessId).eq("endedAt", undefined)).first();
}
export async function refusePaused(ctx: { db: Db }, businessId: Id<"businesses"> | null | undefined) {
  if (await pauseOf(ctx, businessId)) throw pausedError();
}
/** Every business paused now, for the jobs that go through all of them. */
export async function pausedNow(ctx: { db: Db }): Promise<Set<string>> {
  return new Set((await ctx.db.query("businessPauses").withIndex("by_ended", (q) => q.eq("endedAt", undefined)).collect()).map((p) => p.businessId as string));
}
