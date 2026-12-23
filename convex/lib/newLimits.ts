// MT4-D5 (Heston, Dec 22): what a brand-new business may do until the platform admin trusts it: 50 emails a day, 20 GB of
// video and 3 hours of transcripts. One click on the admin page lifts all three (platform.ts trust). Only a business made
// since MT4 has them (`newLimits` on its record, set when it's made); the ones from before keep what they had. A paid
// plan's own video and transcript limits (lib/wpPlans.ts, MT5) take over from these.
import { ConvexError } from "convex/values";
import { termsOf, type PlanTerms } from "./wpPlans";
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type Ctx = QueryCtx | MutationCtx;
export const EMAILS_A_DAY = 50, VIDEO_BYTES = 20e9, TRANSCRIPT_SECONDS = 3 * 3600;
/** Ceilings nobody working normally meets (security review, M5): codes, signed copies and receipts of one new business in a
 *  day; every email of every new business in a day (so many small ones can't use up the site's own); uploads at once. */
export const ALWAYS_A_DAY = 200, ALL_NEW_A_DAY = 1000, ALL_MUST_A_DAY = 3000, ALL_BLASTS_A_DAY = 1000, UPLOADS_AT_ONCE = 10;
/** The kinds that always go out (lib/email.ts tags): codes, the signed copy, receipts. */
export const ALWAYS_SENT: ReadonlySet<string> = new Set(["guest-code", "call_code", "ws-code", "ws-copy", "ws-copy-owner", "receipt"]);
/** Emails about a person's own login, or from the portal to a business's owner about deleting it. They go out whatever the
 *  business this ran in is: paused or at its limit. */
export const PORTALS_OWN: ReadonlySet<string> = new Set(["code", "reset", "password_changed", "email_changed", "new_device", "account_deleted", "deletion_scheduled", "deletion_reminder", "mac_download", "two_step"]);
export const OVER_EMAILS = `You've sent today's ${EMAILS_A_DAY} emails, the limit for a new business. This one wasn't sent. Try again tomorrow, or ask WranglerPortal support to lift the limit.`;
export const OVER_ALL = "New businesses have sent all the email they can today, so this one wasn't sent. Try again tomorrow.";
export const OVER_ALWAYS = "This business has sent all the email a new business can in one day, so this one wasn't sent. Try again tomorrow.";
export const OVER_VIDEO = "Your videos have reached 20 GB, the limit for a new business. Delete some, or ask WranglerPortal support to lift the limit.";
export const OVER_PLAN_VIDEO = (p: PlanTerms) => `Your videos have reached ${p.bytes! >= 1e12 ? `${p.bytes! / 1e12} TB` : `${p.bytes! / 1e9} GB`}, the most your ${p.name} plan holds. Delete some, or move to a bigger plan.`;
/** Said for no room left: the starting limit or a plan's own. */
export const isNoRoom = (x: unknown) => x === OVER_VIDEO || (typeof x === "string" && x.startsWith("Your videos have reached "));
export const UPLOADS_GOING = "Let the uploads that are going finish first.";
export const OVER_TRANSCRIPTS = "This business has used its 3 hours of transcripts, the limit for a new business. Ask WranglerPortal support to lift it.";
export const OVER_PLAN_TRANSCRIPTS = "Your plan's transcripts for this month are used up. More come on the 1st, or move to a bigger plan.";

export const onNewLimits = async (ctx: Ctx, businessId: Id<"businesses">) => !!(await ctx.db.get(businessId))?.newLimits;
const today = (now = Date.now()) => `d${Math.floor(now / 86_400_000)}`;
export const alwaysKey = (businessId: Id<"businesses">) => `newMust:${businessId}:${today()}`, allNewKey = () => `newMail:all:${today()}`, allMustKey = () => `newMust:all:${today()}`, allBlastsKey = (day: number) => `newBlast:all:d${day}`;
/** Today's count of a business's emails (a UTC day, like the other daily limits). */
export const emailKey = (businessId: Id<"businesses">, now = Date.now()) => `newMail:${businessId}:d${Math.floor(now / 86_400_000)}`;

/** What a business on the limits has used. Transcripts are a running total of what was sent to be transcribed (security
 *  review, M5): doing one again counts again, and deleting a video gives nothing back. */
export async function usedOf(ctx: Ctx, businessId: Id<"businesses">) {
  let bytes = 0;
  for (const x of await ctx.db.query("versions").withIndex("by_business", (q) => q.eq("businessId", businessId)).collect())
    if (!x.takenOut) bytes += x.storageBytes ?? x.fileSize ?? 0; // (one taken out again for its size isn't there)
  return { emails: await countOf(ctx, emailKey(businessId)), bytes, seconds: (await ctx.db.get(businessId))?.sentSeconds ?? 0 };
}
export const countOf = async (ctx: Ctx, key: string) => (await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique())?.count ?? 0;

/** Why a video of this size can't come in, or null. Asked again in the same step that makes the version (library.ts
 *  insertVersion), so uploads started together can't all pass; and once it's in, by its real size (uploads.ts poll). */
export async function noRoomFor(ctx: Ctx, businessId: Id<"businesses"> | null | undefined, size: number | undefined): Promise<string | null> {
  const b = businessId ? await ctx.db.get(businessId) : null;
  if (!businessId || !b) return null;
  const plan = b.newLimits ? null : termsOf(b); // MT5: the plan's own room, once the starting limits are lifted
  if (!b.newLimits && !plan?.bytes) return null;
  if (!size || size < 0) return "This file's size couldn't be read. Try again.";
  if (plan?.bytes) return (await usedOf(ctx, businessId)).bytes + size > plan.bytes ? OVER_PLAN_VIDEO(plan) : null;
  if ((await usedOf(ctx, businessId)).bytes + size > VIDEO_BYTES) return OVER_VIDEO;
  const going = (await ctx.db.query("versions").withIndex("by_business", (q) => q.eq("businessId", businessId)).collect()).filter((x) => x.status === "uploading" && x.createdAt > Date.now() - 86_400_000).length;
  return going >= UPLOADS_AT_ONCE ? UPLOADS_GOING : null;
}
/** Can a business on the limits still send this email? Asked before a save whose whole point is its email (an invite, an
 *  offer, a reminder), so nobody is shown as invited when nothing went out. */
export async function refuseOverEmails(ctx: Ctx, businessId: Id<"businesses"> | null | undefined) {
  if ((await emailsLeft(ctx, businessId)) <= 0) throw new ConvexError((await countOf(ctx, emailKey(businessId!))) >= EMAILS_A_DAY ? OVER_EMAILS : OVER_ALL);
}
export const emailsLeft = async (ctx: Ctx, businessId: Id<"businesses"> | null | undefined) =>
  businessId && (await onNewLimits(ctx, businessId)) ? Math.min(EMAILS_A_DAY - (await countOf(ctx, emailKey(businessId))), ALL_NEW_A_DAY - (await countOf(ctx, allNewKey()))) : Infinity;
