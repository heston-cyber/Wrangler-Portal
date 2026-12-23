// MT4-D5 (Heston, Dec 22): the starting limits of a new business (lib/newLimits.ts), as its staff see them and as the
// upload and transcript jobs ask about them. The platform admin lifts them (platform.ts trust).
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { internalMutation, internalQuery, query } from "./lib/functions";
import { viewerOf } from "./lib/access";
import { monthOf, monthSecondsOf, termsOf } from "./lib/wpPlans";
import { EMAILS_A_DAY, OVER_PLAN_TRANSCRIPTS, OVER_PLAN_VIDEO, OVER_TRANSCRIPTS, OVER_VIDEO, TRANSCRIPT_SECONDS, VIDEO_BYTES, noRoomFor, onNewLimits, usedOf } from "./lib/newLimits";

/** For the owner and team: null when the business has no starting limits. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await viewerOf(ctx);
    if ((me.kind !== "owner" && me.kind !== "team") || !me.businessId || !(await onNewLimits(ctx, me.businessId))) return null;
    return { used: await usedOf(ctx, me.businessId), max: { emails: EMAILS_A_DAY, bytes: VIDEO_BYTES, seconds: TRANSCRIPT_SECONDS } };
  },
});

export const room = internalQuery({
  args: { videoId: v.id("videos"), size: v.optional(v.number()) },
  handler: async (ctx, { videoId, size }) => await noRoomFor(ctx, (await ctx.db.get(videoId))?.businessId, size),
});
/** A finished upload: far bigger than the browser said, and the business is over its 20 GB, or its plan's room, with it? Then
 *  why it can't stay; null when it can. (uploads.ts takes it out again. What Bunny keeps is the file and its smaller copies, so an honest one is up to about three times its size.) */
export const tooMuch = internalQuery({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }): Promise<string | null> => {
    const ver = await ctx.db.get(versionId), b = ver?.businessId ? await ctx.db.get(ver.businessId) : null;
    if (!b || (ver!.storageBytes ?? 0) <= 3 * (ver!.fileSize ?? 0) + 1e9) return null;
    const plan = b.newLimits ? null : termsOf(b), most = b.newLimits ? VIDEO_BYTES : plan?.bytes;
    return most && (await usedOf(ctx, b._id)).bytes > most ? (plan ? OVER_PLAN_VIDEO(plan) : OVER_VIDEO) : null;
  },
});
/** Is this upload of a business whose video is counted: on the starting limits, or on a plan with its own? (uploads.ts then looks after what a browser left behind.) */
export const limited = internalQuery({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => { const biz = (await ctx.db.get(versionId))?.businessId, b = biz ? await ctx.db.get(biz) : null; return !!b && (!!b.newLimits || !!termsOf(b)?.bytes); },
});
const UNKNOWN_LENGTH = 1800; // a render whose length nobody knows yet counts as half an hour
/** Just before something is sent to be transcribed: is there time left for it, and if so, count it (null); if not, why. In one step, so two at
 *  once can't both take the last of it. `seconds`: a voice note's own length, known only once it's done. */
export const takeHours = internalMutation({
  args: { versionId: v.optional(v.id("versions")), businessId: v.optional(v.id("businesses")), seconds: v.optional(v.number()), after: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<string | null> => {
    const ver = a.versionId ? await ctx.db.get(a.versionId) : null, b = await ctx.db.get((a.businessId ?? ver?.businessId)!);
    const most = b && !b.newLimits ? termsOf(b)?.seconds : null; // MT5: the plan's hours in a calendar month
    if (!b || (!b.newLimits && !most)) return null;
    const want = Math.max(1, Math.ceil(a.seconds ?? ver?.lengthSeconds ?? UNKNOWN_LENGTH)), had = most ? monthSecondsOf(b) : b.sentSeconds ?? 0;
    if (!a.after && had + want > (most ?? TRANSCRIPT_SECONDS)) return most ? OVER_PLAN_TRANSCRIPTS : OVER_TRANSCRIPTS;
    await ctx.db.patch(b._id, most ? { monthSeconds: { month: monthOf(), n: had + want } } : { sentSeconds: had + want });
    const row = ver ? await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", ver._id)).first() : null;
    // On its row until this try ends (tryEnded). The first try has no row yet (transcripts.begin counts the try).
    if (row) await ctx.db.patch(row._id, { taken: [...(row.taken ?? []), want] });
    else if (ver) await ctx.db.insert("transcripts", { versionId: ver._id, status: "pending", attempts: 0, taken: [want], updatedAt: Date.now() });
    return null;
  },
});
/** One try at a transcript ended. If it didn't work, the time counted for it goes back; a try that never got as far as
 *  being sent counted none. */
export async function tryEnded(ctx: MutationCtx, row: Doc<"transcripts"> | null, worked: boolean) {
  const n = row?.taken?.[row.taken.length - 1];
  if (!row || !n) return;
  await ctx.db.patch(row._id, { taken: row.taken!.length > 1 ? row.taken!.slice(0, -1) : undefined });
  const ver = worked ? null : await ctx.db.get(row.versionId), b = ver?.businessId ? await ctx.db.get(ver.businessId) : null;
  if (b?.newLimits) await ctx.db.patch(b._id, { sentSeconds: Math.max(0, (b.sentSeconds ?? 0) - n) });
  else if (b && monthSecondsOf(b)) await ctx.db.patch(b._id, { monthSeconds: { month: monthOf(), n: Math.max(0, monthSecondsOf(b) - n) } });
}
export const giveHours = internalMutation({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => await tryEnded(ctx, await ctx.db.query("transcripts").withIndex("by_version", (q) => q.eq("versionId", versionId)).first(), false),
});
