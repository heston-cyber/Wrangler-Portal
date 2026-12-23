// Wrangler Portal, MT5 step 4: the billing row of a business and what follows from it. Used by wpBilling.ts (the pages,
// Stripe's answers and the clock), platform.ts (the admin's own changes) and lib/invites.ts (a new business's trial).
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { deletionAgain } from "../yourData";
import { isDemoDeployment } from "./demo";
import { BY_BILLING, pauseOf } from "./paused";
import { keyMode, platformKey } from "./stripeApi";
import { DAY, TRIAL_DAYS, standingOf, type Standing } from "./wpStage";

/** Is WP charging for itself here? Off until WP_BILLING is "on": then no trial starts, nothing lapses and there's no Plan
 *  page. What's kept already still counts, so switching it off frees everyone at once (stageNow). */
export const billingOn = () => process.env.WP_BILLING === "on" && !isDemoDeployment();

export const billOf = async (ctx: { db: Pick<QueryCtx["db"], "query"> }, businessId: Id<"businesses">) =>
  await ctx.db.query("wpBilling").withIndex("by_business", (q) => q.eq("businessId", businessId)).first();

/** What was read in Stripe's test mode is nobody's plan once the live key is in. (Never the other way round: a test key put
 *  in by mistake mustn't take away what everyone pays for.) */
export const inMode = <T extends Doc<"wpBilling"> | null>(row: T): T =>
  row?.customerId && !row.live && keyMode(platformKey()) === "live" ? { ...row, ok: undefined, failedAt: undefined, endedAt: undefined, sub: undefined, card: undefined } : row;

/** Where it stands now. The platform's own business never lapses, and nobody does while billing is off. */
export function stageNow(row: Doc<"wpBilling"> | null, b: Pick<Doc<"businesses">, "protected"> | null, now = Date.now()): Standing {
  const s = standingOf(billingOn() ? inMode(row) : null, now);
  return b?.protected && (s.stage === "readonly" || s.stage === "lapsed") ? { ...s, stage: "grace" } : s;
}

/** The row, made if there is none. */
export async function ensureBill(ctx: MutationCtx, businessId: Id<"businesses">, start: Partial<Doc<"wpBilling">> = {}): Promise<Doc<"wpBilling">> {
  const had = await billOf(ctx, businessId);
  if (had) return had;
  const now = Date.now();
  return (await ctx.db.get(await ctx.db.insert("wpBilling", { businessId, stage: "none", seq: 0, applied: 0, createdAt: now, updatedAt: now, ...start })))!;
}
/** MT5-D8: a new business's 14 days, no card. */
export async function startTrial(ctx: MutationCtx, businessId: Id<"businesses">, now = Date.now()) {
  if (billingOn()) await ensureBill(ctx, businessId, { stage: "trial", trialEndsAt: now + TRIAL_DAYS * DAY });
}

/** Saves a change to the row and everything its stage means: read-only is the stage itself; lapsed is a pause, and leaving it
 *  ends that pause (and only that one). */
export async function settle(ctx: MutationCtx, billId: Id<"wpBilling">, change: Partial<Doc<"wpBilling">> = {}, now = Date.now()): Promise<Standing | null> {
  const row = await ctx.db.get(billId);
  if (!row) return null;
  const b = await ctx.db.get(row.businessId), s = stageNow({ ...row, ...change }, b, now);
  if (Object.keys(change).length || s.stage !== row.stage) await ctx.db.patch(billId, { ...change, stage: s.stage, updatedAt: now });
  if (!b) return s;
  const open = await pauseOf(ctx, b._id);
  if (s.stage === "lapsed") {
    if (!open) await ctx.db.insert("businessPauses", { businessId: b._id, at: now, by: BY_BILLING, reason: s.why === "card" ? "Its card hasn't gone through for 74 days." : "It has had no plan for 60 days." });
    // Paused means not charged either: its subscription ends at Stripe, and what's still unpaid there is let go. Stripe is
    // asked again first (endAtStripe), and the clock asks again each hour until it's ended.
    const sub = "sub" in change ? change.sub : row.sub;
    if (sub?.alive && row.customerId) await ctx.scheduler.runAfter(0, internal.wpBilling.endAtStripe, { customerId: row.customerId, live: !!row.live, lapsed: { billId, subId: sub.id } });
  } else if (open?.by === BY_BILLING) {
    await ctx.db.patch(open._id, { endedAt: now, endedBy: BY_BILLING });
    await deletionAgain(ctx, b._id);
  }
  return s;
}
