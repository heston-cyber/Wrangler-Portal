// The one access check in front of every app function (client side C1, Oct 23).
//   requireMe       the owner (Heston): signed in, on the allow list. Every function the site had before C1 uses it,
//                   so nothing is visible to anyone else unless a later phase explicitly allows it through a share.
//   requireSignedIn any account, owner or client: for the account page and, later, "Shared with me".
//   viewerOf        who is calling (owner / client / nobody), for functions that answer differently per role.
import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import type { QueryCtx, MutationCtx, ActionCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { isPlatformAdmin } from "./owners";
import { PAUSED, pauseOf } from "./paused";
import { placeOf, placesOf } from "./place";
import type { Scope } from "./scope";
import { assignedOnly, cleanPerms, type Perm, type Perms, type TeamRole } from "./perms";
import { sessionBlocked } from "./sessionLock";

export type Me = { userId: Id<"users">; name: string; email: string; team?: TeamInfo };
// Phase 5e (Nov 5): a team member works in one business with their role's switches (lib/perms.ts).
export type TeamInfo = { businessId: Id<"businesses">; role: TeamRole; perms: Perms; membershipId: Id<"memberships"> };
// businessId (Phase 0.5d step 1): the business they work in or are a client of. Optional until step 3 makes every
// function use it; null only before the default business has been made.
// Phase 3c: "vendor" is a third side (the vendor portal). Vendors never pass requireMe or requireSignedIn; the vendor
// portal's own functions (vendorPortal.ts) check them with requireVendor.
export type Viewer = { kind: "owner" | "client" | "vendor"; userId: Id<"users">; name: string; email: string; businessId: Id<"businesses"> | null }
  | { kind: "team"; userId: Id<"users">; name: string; email: string; businessId: Id<"businesses">; team: TeamInfo }
  | { kind: "nobody"; paused?: true }; // paused (MT4): the business they're in is; they're told so rather than "Not allowed."

export const fallbackName = (email: string) => { const local = email.split("@")[0] ?? ""; return local ? local[0].toUpperCase() + local.slice(1) : "Someone"; };

export async function viewerOf(ctx: QueryCtx | MutationCtx): Promise<Viewer> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return { kind: "nobody" };
  const user = await ctx.db.get(userId);
  const email = (user?.email ?? "").toLowerCase();
  if (!user || !email) return { kind: "nobody" };
  // Phase 5b step 4 (D127): a call-sheet guest's login is never an owner, client or vendor, whatever memberships or
  // allow-list entries its email has (or gets later): it only passes the guest functions' own check (lib/guests.ts).
  if (user.role === "guest") return { kind: "nobody" };
  // MT1 (Dec 21): the platform admin's login belongs to no business: it opens only the admin pages (requirePlatformAdmin).
  if (user.role === "admin") return { kind: "nobody" };
  // Q2 (Nov 17): a phone handed over for a release answers nothing of anyone's until it's handed back (handBack.ts);
  // review H1: nor does a sign-in whose session was ended on the server.
  if (await sessionBlocked(ctx)) return { kind: "nobody" };
  const name = (user.name as string | undefined) || fallbackName(email);
  const { places, place } = await placeOf(ctx, user);
  // MT3: they came through a private link of a business (lib/functions.ts visit). There they are a signed-in person with
  // the link, as a client of another business always was: their own name on what they write, and nothing more unless that
  // business invited them (its own invite is checked wherever it matters). Never its owner, team or vendor without
  // switching to it. `businessId` only when they really are its client.
  const scope = (ctx as { scope?: Scope | null }).scope;
  if (scope?.visit) return !places.length && user.role !== "client" && user.role !== "vendor" ? { kind: "nobody" } : { kind: "client", userId, name, email, businessId: places.some((m) => m.role === "client" && m.businessId === scope.only) ? scope.only : null };
  if (place && (await pauseOf(ctx, place.businessId))) return { kind: "nobody", paused: true }; // MT4
  // MT3: the place this device is in decides who they are here (lib/place.ts). Memberships are only ever made by trusted
  // code: an owner's by a business invite, a team member's, client's and vendor's by accepting that business's invite.
  if (place?.role === "team") {
    const role = place.teamRole as TeamRole;
    return { kind: "team", userId, name, email, businessId: place.businessId, team: { businessId: place.businessId, role, perms: cleanPerms(role, place.perms), membershipId: place._id } };
  }
  // A vendor acting for another business they work for (the apps' "Working for" choice) is that one's vendor for the call.
  if (place?.role === "vendor" && scope?.only && places.some((m) => m.role === "vendor" && m.businessId === scope.only)) return { kind: "vendor", userId, name, email, businessId: scope.only };
  if (place) return { kind: place.role, userId, name, email, businessId: place.businessId };
  // No business has them (any more): a client or vendor login still opens its own account page; anyone else is nobody.
  if (user.role === "client" || user.role === "vendor") return { kind: user.role, userId, name, email, businessId: null };
  return { kind: "nobody" };
}

/**
 * MT1 (Heston, Dec 21; MT1-D1): the platform's admin. Its own login (users.role "admin", made only at sign-in for an
 * email in PLATFORM_ADMINS), not a business's owner or anyone's team member, with a live session. It reaches the
 * platform's own pages (businesses, demos, Site watch, deleted businesses' final exports) and no business's records.
 */
export async function platformAdminOf(ctx: QueryCtx | MutationCtx): Promise<{ userId: Id<"users">; email: string } | null> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const user = await ctx.db.get(userId);
  const email = (user?.email ?? "").toLowerCase();
  if (!user || user.role !== "admin" || !isPlatformAdmin(email)) return null;
  if (await sessionBlocked(ctx)) return null;
  return { userId, email };
}
export async function requirePlatformAdmin(ctx: QueryCtx | MutationCtx): Promise<{ userId: Id<"users">; email: string }> {
  const a = await platformAdminOf(ctx);
  if (!a) throw new ConvexError(await getAuthUserId(ctx) ? "Not allowed." : "Sign in first.");
  return a;
}

/** What someone who is nobody here is told. */
export const whyNobody = async (ctx: QueryCtx | MutationCtx, v: { paused?: true }) => new ConvexError(v.paused ? PAUSED : (await getAuthUserId(ctx)) ? "Not allowed." : "Sign in first.");

/**
 * The owner, or (Phase 5e) a team member whose role has this switch on. With no switch named, the owner only: every
 * function stays closed to the team until it names the switch that opens it.
 */
export async function requireMe(ctx: QueryCtx | MutationCtx, perm?: Perm | readonly Perm[]): Promise<Me> {
  const v = await viewerOf(ctx);
  if (v.kind === "nobody") throw await whyNobody(ctx, v);
  if (v.kind === "team" && perm && (typeof perm === "string" ? v.team.perms[perm] : perm.some((p) => v.team.perms[p]))) {
    return { userId: v.userId, name: v.name, email: v.email, team: v.team };
  }
  if (v.kind !== "owner") throw new ConvexError("Not allowed.");
  return { userId: v.userId, name: v.name, email: v.email };
}

/** The owner only, whatever anyone's switches say (Settings › Team, Your data, Activity). */
export const requireOwner = (ctx: QueryCtx | MutationCtx) => requireMe(ctx);
/** For an action's own later steps on a business's settings and connected accounts: when someone signed in is behind it,
 *  they're still the owner here, checked again in the step that writes (security check, Dec 22, H1). A webhook or a timed
 *  job has nobody behind it. */
export const ownerStep = async (ctx: QueryCtx | MutationCtx) => { if (await ctx.auth.getUserIdentity()) await requireMe(ctx); };

/** True when this caller may see what a project is worth (Heston, Nov 3: the owner and the Bookkeeper). */
export const seesValue = (me: Me) => !me.team || me.team.perms.value;

/**
 * Phase 5e: the projects a team member may open. An Editor only the ones they're assigned to; everyone else (the owner,
 * a Producer) every project of the business. Returns null for "all".
 */
export async function projectsFor(ctx: QueryCtx | MutationCtx, me: Me): Promise<Set<string> | null> {
  if (!me.team || !assignedOnly(me.team.role)) return null;
  const rows = await ctx.db.query("projectTeam").withIndex("by_user", (q) => q.eq("userId", me.userId)).collect();
  return new Set(rows.map((r) => r.projectId as string));
}

/** Refuses a project this caller may not open (an Editor's unassigned project). */
export async function requireProject(ctx: QueryCtx | MutationCtx, me: Me, projectId: Id<"projects"> | null | undefined) {
  const only = await projectsFor(ctx, me);
  if (only && (!projectId || !only.has(projectId))) throw new ConvexError("Not allowed.");
}

export async function requireSignedIn(ctx: QueryCtx | MutationCtx): Promise<Me & { kind: "owner" | "client" }> {
  const v = await viewerOf(ctx);
  if (v.kind === "nobody") throw await whyNobody(ctx, v);
  // Phase 5e: these are the owner's and clients' own pages; a team member is refused unless a function lets them in itself.
  if (v.kind === "vendor" || v.kind === "team") throw new ConvexError("Not allowed.");
  return { userId: v.userId, name: v.name, email: v.email, kind: v.kind };
}

// Actions can't read the db directly: check sign-in through a query (users.assertAllowed does the owner check).
export async function requireMeInAction(ctx: ActionCtx): Promise<Id<"users">> {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new ConvexError("Sign in first.");
  return userId;
}

/**
 * Phase 5e: the project a record belongs to: a project itself, or anything carrying projectId, videoId, versionId,
 * noteId or shootId (followed up to its project). undefined when the record isn't tied to a project at all.
 */
export async function projectOf(ctx: QueryCtx | MutationCtx, id: string): Promise<Id<"projects"> | null | undefined> {
  const asProject = ctx.db.normalizeId("projects", id);
  if (asProject) return (await ctx.db.get(asProject)) ? asProject : null;
  const doc = (await ctx.db.get(id as Id<"videos">)) as Record<string, unknown> | null;
  if (!doc) return null;
  return projectOfDoc(ctx, doc);
}
export async function projectOfDoc(ctx: QueryCtx | MutationCtx, doc: Record<string, unknown>): Promise<Id<"projects"> | null | undefined> {
  if (typeof doc.projectId === "string") return doc.projectId as Id<"projects">;
  for (const k of ["videoId", "versionId", "noteId", "shootId"]) {
    if (typeof doc[k] === "string") {
      const parent = (await ctx.db.get(doc[k] as Id<"videos">)) as Record<string, unknown> | null;
      return parent ? projectOfDoc(ctx, parent) : null;
    }
  }
  return undefined;
}

/**
 * Phase 5e: requireMe for a function that works on particular records. An Editor (assigned projects only) passes only
 * when every record named belongs to a project they're assigned to; a record tied to no project refuses them.
 */
export async function requireFor(ctx: QueryCtx | MutationCtx, perm: Perm | readonly Perm[], ...ids: Array<string | null | undefined>): Promise<Me> {
  const me = await requireMe(ctx, perm);
  const only = await projectsFor(ctx, me);
  if (only) for (const id of ids) {
    if (!id) throw new ConvexError("Not allowed.");
    const p = await projectOf(ctx, id);
    if (!p || !only.has(p)) throw new ConvexError("Not allowed.");
  }
  return me;
}

/** Phase 5e: the owner or a team member who sees every project with this switch (not an Editor, who sees assigned ones). */
export async function requireAll(ctx: QueryCtx | MutationCtx, perm: Perm | readonly Perm[]): Promise<Me> {
  const me = await requireMe(ctx, perm);
  if (me.team && assignedOnly(me.team.role)) throw new ConvexError("Not allowed.");
  return me;
}

/** This call's business, when the signed-in person owns it or works on its team, whichever of their businesses they are
 *  in right now (MT3: they may have opened one business's link while in another). Null for everyone else. */
export async function staffHere(ctx: QueryCtx | MutationCtx): Promise<{ name: string; email: string } | null> {
  const s = (ctx as unknown as { scope?: Scope | null }).scope;
  if (!s || (!s.isOwner && !s.isTeam && !s.visit)) return null;
  const uid = await getAuthUserId(ctx);
  const u = uid ? await ctx.db.get(uid) : null;
  const email = (u?.email ?? "").toLowerCase();
  if (!u || (await sessionBlocked(ctx)) || (s.visit && !(await placesOf(ctx, email)).some((m) => m.businessId === s.only && (m.role === "owner" || m.role === "team")))) return null;
  return { name: (u.name as string | undefined) || fallbackName(email), email };
}

/** Phase 6 review (L7): the owner's side (the owner or a team member) looking at a page meant for `reader`, rather than
 *  the reader themself (a team member can be a briefing's named recipient). Views and reads aren't recorded then. */
export async function ownerSideLooking(ctx: QueryCtx | MutationCtx, reader?: string | null): Promise<boolean> {
  const s = (ctx as unknown as { scope?: Scope | null }).scope;
  const me = await staffHere(ctx);
  if (!me) return !!s?.isOwner; // trusted code acting as the business
  return !reader || me.email !== reader.trim().toLowerCase();
}
