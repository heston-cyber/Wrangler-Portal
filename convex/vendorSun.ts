// C-168, Sun Planner for the crew: the views the team saved to a shoot they're booked on (their booking accepted, the
// shoot still on), and the map each was drawn on. They change nothing, and they can't ask for a map of anywhere else: a
// map is asked for by its view, never by a spot. No other shoot's views, another vendor's or another business's.
import { v, ConvexError } from "convex/values";
import { internalMutation, query, action } from "./lib/functions";
import { internal } from "./_generated/api";
import { bump, bumpDay } from "./lib/rate";
import { MAX_VIEWS, crewView, fetchArea, shootLine } from "./lib/sunViews";
import { asVendor } from "./vendorPortal";
import { booked } from "./vendorPictures";

export const views = query({
  args: { businessId: v.optional(v.id("businesses")) },
  handler: async (ctx, a) => {
    const me = await asVendor(ctx, a.businessId), out = [];
    for (const s of (await booked(ctx, me.vendor._id)).slice(0, 60)) {
      const rows = await ctx.db.query("sunViews").withIndex("by_shoot", (q) => q.eq("shootId", s._id)).take(MAX_VIEWS);
      if (rows.length) { const shoot = await shootLine(ctx, s); out.push(...rows.sort((x, y) => y.at - x.at).map((x) => crewView(x, shoot))); }
    }
    return out;
  },
});

/** The middle of the map a view of theirs was drawn on. A vendor login first, whether or not the view exists. */
export const allow = internalMutation({
  args: { viewId: v.string() },
  handler: async (ctx, a) => {
    const id = ctx.db.normalizeId("sunViews", a.viewId), x = id ? await ctx.db.get("sunViews", id) : null;
    const me = await asVendor(ctx, x?.businessId);
    if (!x?.shootId || !(await booked(ctx, me.vendor._id)).some((s) => s._id === x.shootId)) throw new ConvexError("You can open a shoot's views once you're booked on it.");
    await bump(ctx, "sunCrew", me.user._id); await bump(ctx, "sunCrewAll", String(x.businessId)); await bumpDay(ctx, "sunDay", String(x.businessId));
    return { middle: x.middle, zone: x.zone };
  },
});

/** `businessId`: the business the view is from, for crew who work for more than one (as in `views`). */
export const area = action({ whenReadOnly: true,
  args: { viewId: v.string(), businessId: v.optional(v.id("businesses")) },
  handler: async (ctx, a): Promise<{ zone: string; file: ArrayBuffer }> => {
    const x: { middle: { lat: number; lng: number }; zone: string } = await ctx.runMutation(internal.vendorSun.allow, { viewId: a.viewId });
    return { zone: x.zone, file: await fetchArea(x.middle) };
  },
});
