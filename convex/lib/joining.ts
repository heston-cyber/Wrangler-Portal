// Wrangler Portal, MT3 (Heston, Dec 22, MT3-D3): someone who already has a login is asked before a business is added to
// it. An invite to them waits, whoever sent it and whatever it's for (a client, a vendor, a team member, a business of
// their own), until they press Accept; nothing of the inviting business opens before that. The first business of a login
// still joins by itself: at sign-up, and for a login that has nowhere left to go (as before MT3).
// A business is never told what else an email is used for: an invite answers the same for every address.
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { closing, ensureMembership } from "./business";
import { isPlatformAdmin } from "./owners";
import { makeBusiness } from "./invites";
import { clientLive, vendorLive } from "./inviteLive";
import { rolePerms } from "./perms";
import { pauseOf } from "./paused";
import { placesOf, type Place } from "./place";

type Ctx = QueryCtx | MutationCtx;
export type Waiting =
  | { kind: "client"; row: Doc<"invites">; businessId: Id<"businesses"> }
  | { kind: "vendor"; row: Doc<"vendors">; businessId: Id<"businesses"> }
  | { kind: "team"; row: Doc<"teamInvites">; businessId: Id<"businesses"> }
  | { kind: "business"; row: Doc<"businessInvites">; businessId: null };

/** Every invite waiting for this email's answer: still open, not declined, and not something they already are there.
 *  Plain access: invites come from businesses the person isn't in yet. */
export async function waitingFor(ctx: Ctx, rawEmail: string, places: Place[], now = Date.now()): Promise<Waiting[]> {
  const email = rawEmail.trim().toLowerCase();
  if (!email || isPlatformAdmin(email)) return [];
  const isIn = (kind: Place["role"], b: Id<"businesses">) => places.some((m) => m.role === kind && m.businessId === b);
  const out: Waiting[] = [];
  for (const row of await ctx.db.query("businessInvites").withIndex("by_email", (q) => q.eq("email", email)).collect())
    if (!row.acceptedAt && !row.revokedAt && !row.declinedAt && row.expiresAt > now) out.push({ kind: "business", row, businessId: null });
  for (const row of await ctx.db.query("teamInvites").withIndex("by_email", (q) => q.eq("email", email)).collect())
    if (row.businessId && !row.acceptedAt && !row.revokedAt && !row.declinedAt && row.expiresAt > now && !isIn("team", row.businessId)) out.push({ kind: "team", row, businessId: row.businessId });
  for (const row of await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect())
    if (row.businessId && !row.acceptedAt && clientLive(row, now) && !isIn("client", row.businessId)) out.push({ kind: "client", row, businessId: row.businessId });
  for (const row of await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", email)).collect())
    if (row.businessId && !row.joinedAt && vendorLive(row, now) && !isIn("vendor", row.businessId)) out.push({ kind: "vendor", row, businessId: row.businessId });
  for (const b of new Set(out.map((w) => w.businessId))) if (b && ((await closing(ctx, b)) || (await pauseOf(ctx, b)))) for (let i = out.length - 1; i >= 0; i--) if (out[i].businessId === b) out.splice(i, 1);
  return out;
}

/** The invite `id` names, if it's waiting for this person. Anything else (another person's, used, run out) is refused alike. */
export async function waitingOne(ctx: Ctx, email: string, places: Place[], id: string): Promise<Waiting> {
  const w = (await waitingFor(ctx, email, places)).find((x) => x.row._id === id);
  if (!w) throw new ConvexError("That invite isn't open any more. Ask whoever invited you to send it again.");
  return w;
}

/** They said yes (or it's their first business): adds the business to their login. Returns the new place. */
export async function join(ctx: MutationCtx, user: Pick<Doc<"users">, "_id" | "name">, rawEmail: string, w: Waiting, now = Date.now()): Promise<Place> {
  const email = rawEmail.trim().toLowerCase();
  let businessId = w.businessId;
  if (w.kind === "business") businessId = await makeBusiness(ctx, w.row, email, user, now);
  else if (w.kind === "client") {
    await ctx.db.patch(w.row._id, { acceptedAt: now, userId: user._id });
    await ensureMembership(ctx, w.businessId, email, "client", user._id);
  } else if (w.kind === "vendor") {
    await ctx.db.patch(w.row._id, { joinedAt: now });
    await ensureMembership(ctx, w.businessId, email, "vendor", user._id);
  } else {
    const biz = await ctx.db.get(w.businessId);
    await ctx.db.insert("memberships", { businessId: w.businessId, email, role: "team", teamRole: w.row.teamRole, perms: rolePerms(biz?.teamRoles, w.row.teamRole), userId: user._id, invitedBy: w.row.invitedBy, createdAt: now });
    await ctx.db.patch(w.row._id, { acceptedAt: now, userId: user._id });
  }
  const role = w.kind === "business" ? "owner" : w.kind;
  return (await placesOf(ctx, email)).find((m) => m.businessId === businessId && m.role === role)!;
}

/** Does this address already have a login of its own? Only for what its own email says ("Sign in", not "create your
 *  account"); a business is never shown the answer. */
export async function hasLogin(ctx: Ctx, email: string): Promise<boolean> {
  const u = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email.trim().toLowerCase())).unique();
  return !!u && u.role !== "guest";
}

/** Is this address the inviting business's own owner? The one thing an invite may say no to: it's their own business. */
export async function ownsHere(ctx: Ctx, email: string, businessId: Id<"businesses"> | null): Promise<boolean> {
  if (!businessId) return false;
  return (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", businessId).eq("email", email)).collect()).some((m) => !m.revokedAt && m.role === "owner");
}

/** A login with nowhere to go: it joins the business that invited it at once, as before MT3 (there's nothing to mix up,
 *  and the apps have no Accept yet). Never an owner's login: whatever it's asked to join waits for its answer. A
 *  call-sheet guest has no sign-in of its own yet, so nothing to accept with: it's added as before, for when they sign up. */
export async function joinsAtOnce(ctx: Ctx, user: Doc<"users"> | null): Promise<boolean> {
  return !!user && (user.role === "guest" || (user.role !== "owner" && user.role !== "admin" && !(await placesOf(ctx, user.email ?? "")).length));
}
