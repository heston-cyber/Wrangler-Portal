// Wrangler Portal, MT3 (Heston, Dec 22: "Approved, all recommendations"): one login, many businesses. The switcher: the
// businesses a person is in, moving this device from one to another, answering an invite, and leaving. Which business a
// call is for is decided in one place, lib/place.ts; these functions only read and change what it reads.
//
// They work on the person's own login across their businesses, so they use plain access and check it themselves: every
// place and invite is looked up by the signed-in person's own email, never by an id alone.
import { ConvexError, v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { mutation as rawMutation, query as rawQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { MOVED, NOWHERE, internalQuery, stampFor } from "./lib/functions";
import { stopBusinessKeys } from "./lib/businessKeys";
import { pausedError } from "./lib/paused";
import { isReadOnly, readOnlyError } from "./lib/readOnly";
import { goTo, holdDevices, placeOf, placesOf, type Place } from "./lib/place";
import { join, waitingFor, waitingOne } from "./lib/joining";
import { ROLE_NAMES, type TeamRole } from "./lib/perms";
import { sessionBlocked } from "./lib/sessionLock";
import { endAccess } from "./vendors";
import { waitingForVendor } from "./vendorPortal";

type Ctx = QueryCtx | MutationCtx;
const LATEST = 300; // "new" is counted over a person's latest items in all their businesses

/** The signed-in person, or null: signed out, a call-sheet guest, the platform's admin, a phone handed over for a release. */
async function meOf(ctx: Ctx): Promise<(Doc<"users"> & { email: string }) | null> {
  const userId = await getAuthUserId(ctx);
  const user = userId ? await ctx.db.get(userId) : null;
  if (!user?.email || user.role === "guest" || user.role === "admin" || (await sessionBlocked(ctx))) return null;
  return { ...user, email: user.email.toLowerCase() };
}
async function needMe(ctx: Ctx) {
  const me = await meOf(ctx);
  if (!me) throw new ConvexError("Sign in first.");
  return me;
}

/** What's new for them in each of their places, from their latest: the bell for an owner or team member, the Inbox for a
 *  client, bookings to answer and briefings to read for a vendor. */
async function newIn(ctx: Ctx, me: { _id: Id<"users">; email: string }, places: Place[]): Promise<(m: Place) => number> {
  const has = (...roles: Array<Place["role"]>) => places.some((m) => roles.includes(m.role));
  const bell = has("owner", "team") ? (await ctx.db.query("bellItems").withIndex("by_user_at", (q) => q.eq("userId", me._id)).order("desc").take(LATEST)).filter((r) => !r.readAt) : [];
  const inbox = has("client") ? (await ctx.db.query("inboxItems").withIndex("by_email", (q) => q.eq("email", me.email)).order("desc").take(LATEST)).filter((r) => !r.readAt) : [];
  const work = new Map<string, number>();
  if (has("vendor")) for (const x of await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", me.email)).collect())
    if (x.businessId && !x.archivedAt && places.some((m) => m.role === "vendor" && m.businessId === x.businessId)) work.set(x.businessId, (await waitingForVendor(ctx, x._id)).total);
  return (m) => (m.role === "vendor" ? work.get(m.businessId) ?? 0 : (m.role === "client" ? inbox : bell).filter((r) => r.businessId === m.businessId).length);
}

const roleName = (m: Pick<Place, "role" | "teamRole">) => (m.role === "owner" ? "Owner" : m.role === "team" ? ROLE_NAMES[m.teamRole as TeamRole] ?? "Team" : m.role === "client" ? "Client" : "Vendor");

/** The switcher: every business this login is in, which one this device is in now, and the invites waiting for an answer. */
export const mine = rawQuery({
  args: {},
  handler: async (ctx) => {
    const me = await meOf(ctx);
    if (!me) return null;
    const { places, place } = await placeOf(ctx, me);
    const logo = async (b: Doc<"businesses"> | null) => ({
      dark: b?.logoFileId ? await ctx.storage.getUrl(b.logoFileId) : null, light: b?.logoLightFileId ? await ctx.storage.getUrl(b.logoLightFileId) : null,
    });
    const fresh = places.length > 1 ? await newIn(ctx, me, places) : () => 0;
    const out = [];
    for (const m of places) {
      const b = await ctx.db.get(m.businessId);
      if (!b) continue;
      const here = m._id === place?._id;
      out.push({ id: m._id, businessId: m.businessId, name: b.name, kind: m.role, role: roleName(m), logo: await logo(b), here, fresh: here ? 0 : fresh(m), canLeave: await mayLeave(ctx, m) });
    }
    const invites = [];
    for (const w of await waitingFor(ctx, me.email, places)) {
      const b = w.businessId ? await ctx.db.get(w.businessId) : null;
      if (w.businessId && !b) continue;
      invites.push({ id: w.row._id as string, kind: w.kind, name: b?.name ?? (w.kind === "business" ? w.row.business : ""), role: w.kind === "team" ? ROLE_NAMES[w.row.teamRole] : w.kind === "business" ? "Owner" : w.kind === "client" ? "Client" : "Vendor", by: w.kind === "team" ? w.row.invitedBy : null, logo: await logo(b) });
    }
    // MT4 step 4: "Start a business" shows while anyone may sign up (signup.ts startMine checks it all again).
    const canStart = !!(await ctx.db.query("signupMode").withIndex("by_key", (q) => q.eq("key", "signup")).unique())?.open;
    return { here: place?._id ?? null, places: out, invites, canStart };
  },
});

/** Moves this device to another of their businesses. Their other devices stay where they are. */
export const go = rawMutation({
  args: { to: v.string() },
  handler: async (ctx, { to }) => {
    const me = await needMe(ctx);
    const { places, place } = await placeOf(ctx, me);
    const next = places.find((m) => m._id === to) ?? firstIn(places, to);
    if (!next) throw new ConvexError("That business isn't on your login any more.");
    if (next._id !== place?._id) await goTo(ctx, me, places, next);
    return { here: next._id, kind: next.role };
  },
});
/** A link names a business (?in=), not a place: someone with two roles there goes to the one that works in it. */
function firstIn(places: Place[], businessId: string): Place | undefined {
  const there = places.filter((m) => m.businessId === businessId);
  return (["owner", "team", "client", "vendor"] as const).map((r) => there.find((m) => m.role === r)).find((m) => !!m);
}

/** Yes to an invite: the business is added to their login and this device goes there. The others stay where they are. */
export const accept = rawMutation({
  args: { invite: v.string() },
  handler: async (ctx, { invite }) => {
    const me = await needMe(ctx);
    const places = await placesOf(ctx, me.email);
    const w = await waitingOne(ctx, me.email, places, invite);
    await holdDevices(ctx, me, places); // before the new place could change where any of them would start
    const to = await join(ctx, me, me.email, w);
    await goTo(ctx, me, places, to);
    return { here: to._id, kind: to.role };
  },
});

/** No to an invite: it goes away here, and the business sees it was declined. Sending it again asks again. */
export const decline = rawMutation({
  args: { invite: v.string() },
  handler: async (ctx, { invite }) => {
    const me = await needMe(ctx);
    const w = await waitingOne(ctx, me.email, await placesOf(ctx, me.email), invite);
    await ctx.db.patch(w.row._id as Id<"invites">, { declinedAt: Date.now() });
    return null;
  },
});

/** An owner can leave only a business someone else owns too; deleting a business is in Settings › Your data. */
async function mayLeave(ctx: Ctx, m: Place): Promise<boolean> {
  if (m.role !== "owner") return true;
  return (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", m.businessId)).collect()).some((x) => !x.revokedAt && x.role === "owner" && x._id !== m._id);
}

/** Leaves one of their businesses. What they did there stays the business's; coming back takes a new invite. */
export const leave = rawMutation({
  args: { from: v.string() },
  handler: async (ctx, { from }) => {
    const me = await needMe(ctx);
    const m = (await placesOf(ctx, me.email)).find((x) => x._id === from);
    if (!m) throw new ConvexError("That business isn't on your login any more.");
    if (!(await mayLeave(ctx, m))) throw new ConvexError("You're this business's only owner, so you can't leave it. You can delete it in Settings.");
    const now = Date.now(), here = <T extends { businessId?: Id<"businesses"> }>(rows: T[]) => rows.filter((r) => r.businessId === m.businessId);
    await ctx.db.patch(m._id, { revokedAt: now });
    if (m.role === "client") {
      for (const i of here(await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", me.email)).collect())) if (!i.revokedAt) await ctx.db.patch(i._id, { revokedAt: now });
    } else if (m.role === "vendor") {
      for (const x of here(await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", me.email)).collect())) {
        await endAccess(ctx, x);
        await ctx.db.patch(x._id, { invitedAt: undefined, inviteExpiresAt: undefined, joinedAt: undefined, updatedAt: now });
      }
    } else {
      // A team member's (or co-owner's) project places and the calendar accounts they connected to this business.
      for (const r of here(await ctx.db.query("projectTeam").withIndex("by_user", (q) => q.eq("userId", me._id)).collect())) await ctx.db.delete(r._id);
      for (const r of here(await ctx.db.query("calendarAccounts").withIndex("by_user", (q) => q.eq("addedBy", me._id)).collect())) {
        await ctx.db.delete(r._id);
        await ctx.scheduler.runAfter(0, internal.calendarAccounts.purge, { asBusiness: m.businessId, accountId: r._id, before: now + 1 });
      }
    }
    if (m.role === "owner") await stopBusinessKeys(ctx, m.businessId, now);
    const who = (me.name as string | undefined)?.trim() || me.email;
    await ctx.db.insert("auditLog", { businessId: m.businessId, at: now, kind: "team", who: who.slice(0, 80), role: roleName(m), userId: me._id, text: m.role === "vendor" ? "left the vendor portal" : m.role === "client" ? "left the client portal" : "left the business", where: "Settings › Team" });
    return null;
  },
});

/** For actions (lib/functions.ts action): the business of the place a page was showing, or a refusal when this device has
 *  moved to another since. Without `place`: the business this device is in now (NOWHERE: signed in, in none; null: signed
 *  out). `vendorOf`: a business the call names, for a vendor who works for it too. */
export const here = internalQuery({
  args: { place: v.optional(v.string()), vendorOf: v.optional(v.string()), always: v.optional(v.boolean()) },
  handler: async (ctx, { place, vendorOf, always }): Promise<Id<"businesses"> | typeof NOWHERE | null> => {
    const other = vendorOf && ctx.scope && !ctx.scope.client ? ctx.db.normalizeId("businesses", vendorOf) : null; // (members: only a vendor's or a client's place has any)
    const named = other && ctx.scope?.members.has(other) ? other : null;
    if (ctx.scope?.paused && !named) throw pausedError(); // MT4
    if (!always && (ctx.scope?.isOwner || ctx.scope?.isTeam) && (await isReadOnly(ctx, ctx.scope.owner))) throw readOnlyError(); // MT5-D9
    if (place === undefined) return ctx.scope?.place ? named ?? stampFor(ctx.scope) : (await ctx.auth.getUserIdentity()) ? NOWHERE : null;
    const biz = ctx.scope?.place === place ? named ?? stampFor(ctx.scope) : null;
    if (!biz) throw new ConvexError(MOVED);
    return biz;
  },
});
