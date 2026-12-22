// MT4-D5 (Heston, Dec 22): the starting limits of a new business (lib/newLimits.ts), as its staff see them and as the
// upload and transcript jobs ask about them. The platform admin lifts them (platform.ts trust).
import { v } from "convex/values";
import { internalQuery, query } from "./lib/functions";
import { viewerOf } from "./lib/access";
import { EMAILS_A_DAY, TRANSCRIPT_SECONDS, VIDEO_BYTES, hoursFor, onNewLimits, roomFor, usedOf } from "./lib/newLimits";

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
  args: { videoId: v.id("videos"), size: v.number() },
  handler: async (ctx, { videoId, size }) => await roomFor(ctx, (await ctx.db.get(videoId))?.businessId, size),
});
export const hours = internalQuery({
  args: { versionId: v.id("versions") },
  handler: async (ctx, { versionId }) => {
    const ver = await ctx.db.get(versionId);
    return !ver || (await hoursFor(ctx, ver.businessId, ver));
  },
});
