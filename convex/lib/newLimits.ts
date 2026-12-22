// MT4-D5 (Heston, Dec 22): what a brand-new business may do until the platform admin trusts it: 50 emails a day, 20 GB of
// video and 3 hours of transcripts. One click on the admin page lifts all three (platform.ts trust). Only a business made
// since MT4 has them (`newLimits` on its record, set when it's made); the ones from before keep what they had. MT5's plan
// limits replace these.
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type Ctx = QueryCtx | MutationCtx;
export const EMAILS_A_DAY = 50, VIDEO_BYTES = 20e9, TRANSCRIPT_SECONDS = 3 * 3600;
/** The kinds that always go out (lib/email.ts tags): codes, the signed copy, receipts. */
export const ALWAYS_SENT: ReadonlySet<string> = new Set(["guest-code", "ws-code", "ws-copy", "ws-copy-owner", "receipt"]);
/** Emails about a person's own login, or from the portal to a business's owner about deleting it. They go out whatever the
 *  business this ran in is: paused or at its limit. */
export const PORTALS_OWN: ReadonlySet<string> = new Set(["code", "reset", "password_changed", "email_changed", "new_device", "account_deleted", "deletion_scheduled", "deletion_reminder"]);
export const OVER_EMAILS = `You've sent today's ${EMAILS_A_DAY} emails, the limit for a new business. This one wasn't sent. Try again tomorrow, or ask WranglerPortal support to lift the limit.`;
export const OVER_VIDEO = "Your videos have reached 20 GB, the limit for a new business. Delete some, or ask WranglerPortal support to lift the limit.";
export const OVER_TRANSCRIPTS = "This business has used its 3 hours of transcripts, the limit for a new business. Ask WranglerPortal support to lift it.";

export const onNewLimits = async (ctx: Ctx, businessId: Id<"businesses">) => !!(await ctx.db.get(businessId))?.newLimits;
/** Today's count of a business's emails (a UTC day, like the other daily limits). */
export const emailKey = (businessId: Id<"businesses">, now = Date.now()) => `newMail:${businessId}:d${Math.floor(now / 86_400_000)}`;

/** What a business on the limits has used. */
export async function usedOf(ctx: Ctx, businessId: Id<"businesses">, except?: Id<"versions">) {
  const vs = await ctx.db.query("versions").withIndex("by_business", (q) => q.eq("businessId", businessId)).collect();
  let bytes = 0, seconds = 0;
  for (const x of vs) bytes += x.storageBytes ?? x.fileSize ?? 0;
  for (const t of await ctx.db.query("transcripts").withIndex("by_business", (q) => q.eq("businessId", businessId)).collect())
    if (t.status !== "failed" && t.versionId !== except) seconds += vs.find((x) => x._id === t.versionId)?.lengthSeconds ?? 0;
  const mail = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", emailKey(businessId))).unique();
  return { emails: mail?.count ?? 0, bytes, seconds };
}
/** Is there room for a video of this size? */
export const roomFor = async (ctx: Ctx, businessId: Id<"businesses"> | null | undefined, size: number) =>
  !businessId || !(await onNewLimits(ctx, businessId)) || (await usedOf(ctx, businessId)).bytes + size <= VIDEO_BYTES;
/** Are there transcript hours left for this version? Its own earlier try doesn't count against it. */
export async function hoursFor(ctx: Ctx, businessId: Id<"businesses"> | null | undefined, version: { _id: Id<"versions">; lengthSeconds?: number }) {
  if (!businessId || !(await onNewLimits(ctx, businessId))) return true;
  return (await usedOf(ctx, businessId, version._id)).seconds + (version.lengthSeconds ?? 0) <= TRANSCRIPT_SECONDS;
}
