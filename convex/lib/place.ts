// Wrangler Portal, MT3 (Heston, Dec 22: "Approved, all recommendations"): one login, many businesses.
//
// A person can own a business, work on another's team, be a client of a third and a vendor for a fourth, all on one
// login. Each of those is a *place*: a live membership (a business and what they are there). Every signed-in device is in
// exactly one place at a time, and every call answers for that place only: its business, with its rights.
//
// This file is the one rule for which place that is. Everything that asks "who is this, and which business?" (viewerOf,
// scopeFor, the vendor portal, sign-in alerts, Dropbox's connect) asks it, so they can't disagree.
import { getAuthSessionId } from "@convex-dev/auth/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isTeamRole } from "./perms";
import { sideOf } from "./roles";
import { familyOf } from "./sessionLock";

type Ctx = QueryCtx | MutationCtx;
export type Place = Doc<"memberships">;
type Person = Pick<Doc<"users">, "_id" | "email" | "role" | "lastPlace">;

/** Every place this email has, oldest first. A team membership without a role it can hold is none. */
export async function placesOf(ctx: Ctx, email: string): Promise<Place[]> {
  const e = email.trim().toLowerCase();
  if (!e) return [];
  return (await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", e)).collect())
    .filter((m) => !m.revokedAt && (m.role !== "team" || isTeamRole(m.teamRole)))
    .sort((a, b) => a.createdAt - b.createdAt);
}

/** Where someone starts when nothing was chosen: the rule the portal had before MT3. Their own business first; then the
 *  team they work on (a team login); then the side their login is on (lib/roles.ts sideOf), oldest first. */
export function startPlace(role: string | undefined, places: Place[]): Place | null {
  const first = (r: Place["role"]) => places.find((m) => m.role === r) ?? null;
  const own = first("owner");
  if (own) return own;
  if (role === "team" && first("team")) return first("team");
  const side = sideOf(role, places);
  return (side && first(side)) ?? places[0] ?? null;
}

/** The place saved for this device: the app and the pages it opens share one (lib/sessionLock.ts familyOf). */
export async function savedPlace(ctx: Ctx, sessionId: Id<"authSessions">, userId: Id<"users">) {
  const { root } = await familyOf(ctx, sessionId);
  const row = await ctx.db.query("sessionPlaces").withIndex("by_session", (q) => q.eq("sessionId", root)).first();
  return { root, row: row && row.userId === userId ? row : null };
}

/** The place this call is for, out of `places`. A choice that no longer holds (removed there, left) is ignored. */
export async function placeIn(ctx: Ctx, user: Person, places: Place[], sessionId?: Id<"authSessions"> | null): Promise<Place | null> {
  // The connector acts as one named business's owner (lib/siteGuard.ts asUser), whatever that person has chosen.
  const as = (ctx as { actFor?: Id<"businesses"> }).actFor;
  if (as) return places.find((m) => m.businessId === as && m.role === "owner") ?? null;
  if (places.length < 2) return startPlace(user.role, places);
  const sid = sessionId ?? (await getAuthSessionId(ctx));
  const row = sid ? (await savedPlace(ctx, sid, user._id)).row : null;
  const chosen = row ? places.find((m) => m._id === row.membershipId) : null;
  return chosen ?? places.find((m) => m._id === user.lastPlace) ?? startPlace(user.role, places);
}

/** This person's places, and the one this call is for. */
export async function placeOf(ctx: Ctx, user: Person, sessionId?: Id<"authSessions"> | null): Promise<{ places: Place[]; place: Place | null }> {
  const places = await placesOf(ctx, user.email ?? "");
  return { places, place: await placeIn(ctx, user, places, sessionId) };
}

/** Keeps every device this person is signed in on where it is now, before something changes where they'd start (a switch on
 *  one device, a business they join). Devices with a choice of their own keep that; a choice that has ended (they left there,
 *  or were removed) is no choice, so that device is held where it fell back to (review, Dec 22, M1). */
export async function holdDevices(ctx: MutationCtx, user: Person, places: Place[], except?: Id<"authSessions">) {
  const now = Date.now();
  for (const s of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", user._id)).collect()) {
    if (s.expirationTime < now || s._id === except) continue;
    const { root, row } = await savedPlace(ctx, s._id, user._id);
    if (root !== s._id || (row && places.some((m) => m._id === row.membershipId))) continue; // a page follows the session it belongs to
    const at = await placeIn(ctx, user, places, s._id);
    if (at && row) await ctx.db.patch(row._id, { membershipId: at._id, at: now });
    else if (at) await ctx.db.insert("sessionPlaces", { sessionId: s._id, userId: user._id, membershipId: at._id, at: now });
  }
}

/** Moves this device to one of the person's own places. Their other devices stay where they are; a new one starts here. */
export async function goTo(ctx: MutationCtx, user: Person, places: Place[], to: Place) {
  const sid = await getAuthSessionId(ctx);
  const saved = sid ? await savedPlace(ctx, sid, user._id) : null;
  await holdDevices(ctx, user, places, saved?.root);
  if (saved?.row) await ctx.db.patch(saved.row._id, { membershipId: to._id, at: Date.now() });
  else if (saved) await ctx.db.insert("sessionPlaces", { sessionId: saved.root, userId: user._id, membershipId: to._id, at: Date.now() });
  await ctx.db.patch(user._id, { lastPlace: to._id });
}
