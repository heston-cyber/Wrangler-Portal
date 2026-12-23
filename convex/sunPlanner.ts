// C-168, Sun Planner (Heston, Dec 23: "Approve, one sun planner"): where the shadows fall for a place, a day and a time.
// The team's side, with the Shoots switch: an area's map from WP's map maker, an address, and saved views, which can be
// for a shoot. Crew booked on that shoot open its views (vendorSun.ts); clients and guests get nothing. The phone calls
// the same functions ("WP - Sun Planner contract (C-168)" in the project's files), so a change here is a change there.
// The spots people look at are never logged; Activity names a view, not where it is.
import { v, ConvexError } from "convex/values";
import { internalMutation, mutation, query, action } from "./lib/functions";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll } from "./lib/access";
import { audit } from "./lib/audit";
import { businessInScope } from "./lib/business";
import { demoFlag } from "./lib/demo";
import { bump, bumpDay } from "./lib/rate";
import { drawn } from "./lib/sunShape";
import { GONE, MAX_VIEWS, NO_DEMO, cleanDrawn, fetchArea, onEarth, shootLine, showView, words, zoneOf } from "./lib/sunViews";
import { geocode } from "./lib/weather";

type Ctx = QueryCtx | MutationCtx;
async function team(ctx: Ctx) {
  const me = await requireAll(ctx, "shoots"), biz = businessInScope(ctx);
  if (!biz) throw new ConvexError("Not allowed.");
  return { me, biz };
}
async function viewOf(ctx: Ctx, viewId: string) {
  const id = ctx.db.normalizeId("sunViews", viewId), x = id ? await ctx.db.get("sunViews", id) : null;
  if (!x) throw new ConvexError(GONE);
  return x;
}
async function shootOf(ctx: Ctx, shootId: string) {
  const id = ctx.db.normalizeId("shoots", shootId), s = id ? await ctx.db.get("shoots", id) : null;
  if (!s) throw new ConvexError("That shoot isn't here any more.");
  return s;
}
const PAGE = "/production/sun";

/** Whether the caller may, counted: each new area costs WP money, so a business gets 60 an hour and,
 *  with its crew, 400 a day; an address is per person. */
export const allow = internalMutation({
  args: { what: v.union(v.literal("area"), v.literal("find")) },
  handler: async (ctx, a) => {
    const { me, biz } = await team(ctx);
    if (a.what === "area") { await bump(ctx, "sunArea", biz); await bumpDay(ctx, "sunDay", biz); } else await bump(ctx, "sunFind", me.userId);
    return null;
  },
});

/** The map a spot is on: `file` is gzip JSON, {map, buildings, trees, source}. `zone`: the spot's time zone. A new area
 *  takes the map maker 10 to 30 seconds. */
export const area = action({ whenReadOnly: true,
  args: { lat: v.number(), lng: v.number() },
  handler: async (ctx, a): Promise<{ zone: string; file: ArrayBuffer }> => {
    await ctx.runMutation(internal.sunPlanner.allow, { what: "area" });
    if (!onEarth(a)) throw new ConvexError("There's no map for that place.");
    return { zone: zoneOf(a), file: await fetchArea(a) };
  },
});

/** A US street address to a point. Null: no such address. Coordinates are read on the page and never sent here. */
export const find = action({ whenReadOnly: true,
  args: { text: v.string() },
  handler: async (ctx, a): Promise<{ lat: number; lng: number } | null> => {
    await ctx.runMutation(internal.sunPlanner.allow, { what: "find" });
    if (demoFlag()) throw new ConvexError(NO_DEMO);
    const r = await geocode(words(a.text, 240));
    if (r.kind === "error") throw new ConvexError("The address search isn't answering. Try again in a minute.");
    return r.kind === "found" ? { lat: r.geo.lat, lng: r.geo.lon } : null;
  },
});

/** The shoot it's opened from: its day, its hours and its places, the shoot's own first. */
export const shoot = query({
  args: { shootId: v.string() },
  handler: async (ctx, a) => {
    await team(ctx);
    const id = ctx.db.normalizeId("shoots", a.shootId), s = id ? await ctx.db.get("shoots", id) : null;
    if (!s) return null;
    const places = [];
    for (const l of await ctx.db.query("placeLinks").withIndex("by_shoot", (q) => q.eq("shootId", s._id)).take(40)) {
      const p = await ctx.db.get("places", l.placeId);
      if (p) places.push({ id: p._id, name: p.name, address: p.address, lat: p.lat ?? null, lng: p.lng ?? null, main: p.name === s.location });
    }
    return { ...(await shootLine(ctx, s)), location: s.location, places: places.sort((x, y) => Number(y.main) - Number(x.main)) };
  },
});

/** The shoots a view can be saved to: what's scheduled from yesterday on, the next one first. */
export const shoots = query({
  args: {},
  handler: async (ctx) => {
    const { biz } = await team(ctx), since = new Date(Date.now() - 36 * 3_600_000).toISOString().slice(0, 10), out = [];
    for (const s of await ctx.db.query("shoots").withIndex("by_business_date", (q) => q.eq("businessId", biz).gte("date", since)).take(200)) if (s.status === "scheduled") out.push(await shootLine(ctx, s));
    return out;
  },
});

/** The saved views, the last changed first: all of them, or one shoot's. `mine`: I saved it. */
export const views = query({
  args: { shootId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { me, biz } = await team(ctx);
    const on = a.shootId === undefined ? undefined : ctx.db.normalizeId("shoots", a.shootId);
    if (on === null) return [];
    const rows = on ? await ctx.db.query("sunViews").withIndex("by_shoot", (q) => q.eq("shootId", on)).take(MAX_VIEWS) : await ctx.db.query("sunViews").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_VIEWS);
    const shoots = new Map<Id<"shoots">, Awaited<ReturnType<typeof shootLine>> | null>();
    for (const x of rows) if (x.shootId && !shoots.has(x.shootId)) { const s = await ctx.db.get("shoots", x.shootId); shoots.set(x.shootId, s ? await shootLine(ctx, s) : null); }
    return rows.sort((x, y) => y.at - x.at).map((x) => ({ ...showView(x, (x.shootId && shoots.get(x.shootId)) || null), mine: x.byId === me.userId }));
  },
});

type Me = Awaited<ReturnType<typeof team>>["me"];
/** Who changed it last, kept when that isn't who saved it; and a line in Activity then, as anyone on the team may. */
async function changedBy(ctx: MutationCtx, me: Me, x: Doc<"sunViews">) {
  if (x.byId === me.userId) return { lastById: undefined, lastBy: undefined };
  await audit(ctx, { kind: "settings", text: `Changed ${x.by}'s Sun Planner view "${x.name}"`, link: PAGE });
  return { lastById: me.userId, lastBy: me.name?.trim() || me.email };
}

/** A new view, or with `id` the same one again with what's on the map now. `shootId`: the shoot it's for, whose booked crew
 *  can open it; null takes it off one; left out, a view that's there keeps its own. */
export const saveView = mutation({
  args: { id: v.optional(v.string()), name: v.string(), shootId: v.optional(v.union(v.string(), v.null())), ...drawn },
  handler: async (ctx, { id, name, shootId, ...a }): Promise<{ id: Id<"sunViews"> }> => {
    const { me, biz } = await team(ctx);
    const had = id === undefined ? null : await viewOf(ctx, id), now = { ...cleanDrawn(a), at: Date.now() };
    const on = shootId === undefined ? {} : { shootId: shootId === null ? undefined : (await shootOf(ctx, shootId))._id };
    if (had) {
      await ctx.db.patch("sunViews", had._id, { name: words(name, 80) || had.name, ...now, ...on, ...(await changedBy(ctx, me, had)) });
      return { id: had._id };
    }
    if ((await ctx.db.query("sunViews").withIndex("by_business", (q) => q.eq("businessId", biz)).take(MAX_VIEWS)).length >= MAX_VIEWS) throw new ConvexError(`Up to ${MAX_VIEWS} saved views. Delete one you don't use.`);
    return { id: await ctx.db.insert("sunViews", { businessId: biz, name: words(name, 80) || "Sun view", ...now, ...on, byId: me.userId, by: me.name?.trim() || me.email, createdAt: now.at }) };
  },
});

/** Its name, or the shoot it's for (null: none). */
export const renameView = mutation({
  args: { id: v.string(), name: v.optional(v.string()), shootId: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a) => {
    const { me } = await team(ctx), x = await viewOf(ctx, a.id), name = words(a.name, 80);
    const on = a.shootId === undefined ? {} : { shootId: a.shootId === null ? undefined : (await shootOf(ctx, a.shootId))._id };
    await ctx.db.patch("sunViews", x._id, { ...(name ? { name } : {}), ...on, at: Date.now(), ...(await changedBy(ctx, me, x)) });
    return null;
  },
});

export const deleteView = mutation({
  args: { id: v.string() },
  handler: async (ctx, a) => {
    const { me } = await team(ctx), id = ctx.db.normalizeId("sunViews", a.id), x = id ? await ctx.db.get("sunViews", id) : null;
    if (!x) return null;
    if (me.team && x.byId !== me.userId) throw new ConvexError("You can delete the views you saved. The owner can delete the others.");
    await ctx.db.delete("sunViews", x._id);
    await audit(ctx, { kind: "deleted", text: `Deleted the Sun Planner view "${x.name}"`, link: PAGE });
    return null;
  },
});
