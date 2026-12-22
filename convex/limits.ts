// MT4-D5 (Heston, Dec 22): the starting limits of a new business (lib/newLimits.ts), as its staff see them and as the
// upload and transcript jobs ask about them. The platform admin lifts them (platform.ts trust).
import { v } from "convex/values";
import { internalMutation, internalQuery, query } from "./lib/functions";
import { viewerOf } from "./lib/access";
import { EMAILS_A_DAY, TRANSCRIPT_SECONDS, VIDEO_BYTES, noRoomFor, onNewLimits, usedOf } from "./lib/newLimits";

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
/** A finished upload: far bigger than the browser said, and the business is over its 20 GB with it? (uploads.ts then takes
 *  it out again. What Bunny keeps is the file and its smaller copies, so an honest one is up to about three times its size.) */
export const tooMuch = internalQuery({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    const ver = await ctx.db.get(versionId), biz = ver?.businessId;
    return !!biz && (ver.storageBytes ?? 0) > 3 * (ver.fileSize ?? 0) + 1e9 && (await onNewLimits(ctx, biz)) && (await usedOf(ctx, biz)).bytes > VIDEO_BYTES;
  },
});
const UNKNOWN_LENGTH = 1800; // a render whose length nobody knows yet counts as half an hour
/** Just before something is sent to be transcribed: is there time left for it, and if so, count it. In one step, so two at
 *  once can't both take the last of it. `seconds`: a voice note's own length, known only once it's done. */
export const takeHours = internalMutation({
  args: { versionId: v.optional(v.id("versions")), businessId: v.optional(v.id("businesses")), seconds: v.optional(v.number()), after: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<boolean> => {
    const ver = a.versionId ? await ctx.db.get(a.versionId) : null, b = await ctx.db.get((a.businessId ?? ver?.businessId)!);
    if (!b?.newLimits) return true;
    const want = Math.max(1, Math.ceil(a.seconds ?? ver?.lengthSeconds ?? UNKNOWN_LENGTH)), had = b.sentSeconds ?? 0;
    if (!a.after && had + want > TRANSCRIPT_SECONDS) return false;
    await ctx.db.patch(b._id, { sentSeconds: had + want });
    return true;
  },
});
/** It didn't work: the time goes back. */
export const giveHours = internalMutation({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    const ver = await ctx.db.get(versionId), b = ver?.businessId ? await ctx.db.get(ver.businessId) : null;
    if (b?.newLimits) await ctx.db.patch(b._id, { sentSeconds: Math.max(0, (b.sentSeconds ?? 0) - Math.max(1, Math.ceil(ver!.lengthSeconds ?? UNKNOWN_LENGTH))) });
  },
});
