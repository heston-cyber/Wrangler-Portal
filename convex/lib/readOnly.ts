// Wrangler Portal, MT5-D9 (Heston, Dec 23): is a business read-only? Its free trial ended without a plan, its plan ended, or
// its card has failed for two weeks. Its own staff can look at everything and export it, but not add or send anything;
// its clients and vendors go on as they were (they can still sign what was sent, pay and download).
//
// Asked in one place for every save and action staff make (lib/functions.ts), and by the doors that run as trusted code:
// the email door, the connector, posts to social media and Dropbox. tests/readOnly.test.ts calls every public function.
// The stage is kept on the row and moved on by wpBilling.ts, so a page that's open changes when it does.
import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { READ_ONLY } from "./readOnlyText";
export { READ_ONLY };
export const readOnlyError = () => new ConvexError(READ_ONLY);

type Db = Pick<QueryCtx["db"] | MutationCtx["db"], "query">;
export async function isReadOnly(ctx: { db: Db }, businessId: Id<"businesses"> | null | undefined): Promise<boolean> {
  if (!businessId || process.env.WP_BILLING !== "on") return false; // (off: nobody is held, whatever was kept)
  return (await ctx.db.query("wpBilling").withIndex("by_business", (q) => q.eq("businessId", businessId)).first())?.stage === "readonly";
}
/** Every business that's read-only now, for the jobs that go through all of them. */
export async function readOnlyNow(ctx: { db: Db }): Promise<Set<string>> {
  if (process.env.WP_BILLING !== "on") return new Set();
  return new Set((await ctx.db.query("wpBilling").withIndex("by_stage", (q) => q.eq("stage", "readonly")).collect()).map((b) => b.businessId as string));
}
/** For what staff may still do one way only while read-only: take a link or someone's access away, but not give it back. */
export async function refuseReadOnly(ctx: { db: Db }, businessId: Id<"businesses"> | null | undefined) {
  if (await isReadOnly(ctx, businessId)) throw readOnlyError();
}
/** The emails a read-only business still sends, besides codes, signed copies and receipts (lib/newLimits.ts ALWAYS_SENT):
 *  what follows from its clients signing, booking and paying, never something its staff send (they can't, lib/functions.ts). */
const STILL_SENT = new Set([
  "ws-invite", // the next signer's turn, once the one before has signed
  "subscription-upcoming", "subscription-failed", "subscription-failed-owner", "subscription-cancelled", "payment-failed", "owner-paid",
  "export_ready",
]);
export const stillSent = (kind: string) => STILL_SENT.has(kind) || /^(ws-owner|call)[-_]/.test(kind);
