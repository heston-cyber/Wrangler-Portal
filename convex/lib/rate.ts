// Small per-hour counters (security review, Oct 23): a commenter can't run up stills, voice transcriptions or
// notes without limit. Keyed by what's being counted and who (share + guest key, or user). Rows expire by hour.
import { ConvexError } from "convex/values";
import type { MutationCtx } from "../_generated/server";

export const LIMITS = { planPage: 40, agencyAsk: 5, notes: 120, stills: 240, voice: 40, replies: 120, views: 60, downloads: 120, downloadsGroup: 600, wsSigner: 300, guestCode: 6, briefingLink: 300, briefingSend: 200, connectorSend: 120, offerSend: 200, offerLink: 300, offerAnswer: 20, callBook: 5, callBookBiz: 20, callBookDay: 60, callRead: 240, callChange: 10, callChangeBiz: 40, callCode: 3, callVerify: 10, callPickBiz: 60, callPickDay: 200, callCodeDay: 10, callCodeAddr: 20, callWrongDay: 15, msgSend: 120, msgLead: 60, msgUpload: 250, teamInvite: 30, emailChange: 5, businessInvite: 200, inviteSend: 150, inviteTo: 3, w9Upload: 20, accountDelete: 10, appHandoff: 240, appDevice: 30, deliveryComment: 40, deliveryCommentLink: 200, deliveryUpload: 600, macDownload: 30, macDownloadPage: 120, macDownloadMail: 3, accessRequest: 60, accessRequestDay: 200, accessMail: 5, accessMailDay: 20, signupTo: 15, codes: 5, codesNew: 5, signupAll: 60, signupAllDay: 300, newBusiness: 3, channelMake: 60, msgReact: 600, linkLook: 60, linkLookMinute: 6, linkLookDay: 1000, blastTest: 20, secondStep: 10, pictureUpload: 1500, lutUpload: 200, sunArea: 60, sunFind: 120, sunCrew: 40, sunCrewAll: 120, sunDay: 400, appOpened: 120 } as const;

export async function bump(ctx: MutationCtx, what: keyof typeof LIMITS, who: string, limit: number = LIMITS[what]) {
  const hour = Math.floor(Date.now() / 3_600_000);
  const key = `${what}:${who}:${hour}`;
  const row = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique();
  const n = (row?.count ?? 0) + 1;
  if (n > limit) throw new ConvexError("That's a lot in one hour. Try again a little later.");
  if (row) await ctx.db.patch(row._id, { count: n }); else await ctx.db.insert("rateLimits", { key, count: 1, hour });
}

/** The same, counted per day (UTC). Booking calls (review H1): a daily cap per business on top of the hourly one. */
export async function bumpDay(ctx: MutationCtx, what: keyof typeof LIMITS, who: string, limit: number = LIMITS[what]) {
  const day = Math.floor(Date.now() / 86_400_000);
  const key = `${what}:${who}:d${day}`;
  const row = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique();
  const n = (row?.count ?? 0) + 1;
  if (n > limit) throw new ConvexError("That's a lot for one day. Try again tomorrow.");
  if (row) await ctx.db.patch(row._id, { count: n }); else await ctx.db.insert("rateLimits", { key, count: 1, hour: day * 24 });
}

/** Today's count starts again. */
export async function clearDay(ctx: MutationCtx, what: keyof typeof LIMITS, who: string) {
  const row = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", `${what}:${who}:d${Math.floor(Date.now() / 86_400_000)}`)).unique();
  if (row) await ctx.db.delete(row._id);
}

/** Phase 7 reviews (M4): now that other businesses' owners send invites from WranglerPortal's address, each business
 *  sends at most 150 portal invites a day, and at most 3 a day to any one address. */
export async function inviteCap(ctx: MutationCtx, business: string, email: string) {
  await bumpDay(ctx, "inviteSend", business);
  await bumpDay(ctx, "inviteTo", `${business}:${email.trim().toLowerCase()}`);
}
