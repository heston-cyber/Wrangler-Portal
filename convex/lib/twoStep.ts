// Two-step sign-in (MF, Heston approved Dec 22, "Approved, all recommendations"): after the password, owners, team members
// and the platform's admin give a second step: an authenticator app's code, a passkey, or a recovery code. Never an
// emailed code ("Forgot my password" uses the same inbox).
//
// The door: a sign-in that still owes its second step is nobody (sessionLock.sessionBlocked asks owedStep, and everything
// that asks who is calling asks that). It passes once, for as long as that sign-in lasts; the app and the pages it opens
// are one sign-in. It belongs to the person, not the business: owning or working in any business asks it of the whole
// login, so switching business neither asks again nor gets around it.
//
// Who has to: anyone who turned it on, and from the day in SECOND_STEP_FROM (a Convex setting, "2026-12-30") every owner,
// team member and the admin. No date: nobody has to. SECOND_STEP_OFF=1 stops asking altogether (an emergency's way out;
// connecting a bank still asks). Clients and vendors only when they turn it on.
import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isDemoDeployment } from "./demo";
import { sha256Hex } from "./hash";
import { placesOf } from "./place";
import { PROOF, STEP_NEEDED, STRONG, passedAt, requireSecondStep, stepRow } from "./secondStep";
import { familyOf } from "./sessionLock";

type Ctx = QueryCtx | MutationCtx;
export type Owed = "ask" | "setup" | null; // ask: pass it now. setup: they have none yet, so set one up first

export const stepOff = () => process.env.SECOND_STEP_OFF === "1" || isDemoDeployment();
/** The moment it's required from, or null. A date is midnight Central; one that can't be read counts as already here. */
export function requiredFrom(): number | null {
  const s = (process.env.SECOND_STEP_FROM ?? "").trim();
  if (!s) return null;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T06:00:00Z` : s);
  return Number.isNaN(t) ? 0 : t;
}

export const loginRow = (ctx: Ctx, userId: Id<"users">) => ctx.db.query("twoStep").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
/** The passkeys that count as a second step (added by someone who had just proved who they were). */
export async function strongKeys(ctx: Ctx, userId: Id<"users">) {
  const r = await ctx.db.query("handBack").withIndex("by_user", (q) => q.eq("userId", userId)).first();
  return (r?.passkeys ?? []).filter((k) => k.proved);
}
export const hasStrong = async (ctx: Ctx, userId: Id<"users">, row?: Doc<"twoStep"> | null) => !!(row === undefined ? await loginRow(ctx, userId) : row)?.app || (await strongKeys(ctx, userId)).length > 0;

/** An owner, a team member or the admin, in any business: decided as viewerOf decides it, by live memberships. */
export async function isStaff(ctx: Ctx, user: Pick<Doc<"users">, "email" | "role">) {
  if (user.role === "guest") return false;
  return user.role === "admin" || (await placesOf(ctx, user.email ?? "")).some((m) => m.role === "owner" || m.role === "team");
}
/** Is this login held to a second step now? */
export async function mustStep(ctx: Ctx, user: Doc<"users">, row: Doc<"twoStep"> | null) {
  if (stepOff() || user.role === "guest") return false;
  if (row?.onAt) return true;
  const from = requiredFrom();
  return from !== null && from <= Date.now() && (await isStaff(ctx, user));
}

/** What this sign-in still owes, or null. No session in the token (the connector, a job): nothing to ask of it. */
export async function owedStep(ctx: Ctx): Promise<Owed> {
  if (stepOff()) return null;
  const here = await getAuthSessionId(ctx), userId = here ? await getAuthUserId(ctx) : null;
  return here && userId ? await owedBy(ctx, userId, here) : null;
}
/** The same for a sign-in that isn't the caller's (a phone about to get an alert). */
export async function owedBy(ctx: Ctx, userId: Id<"users">, here: Id<"authSessions">): Promise<Owed> {
  if (stepOff()) return null;
  const user = await ctx.db.get(userId), row = user ? await loginRow(ctx, userId) : null;
  if (!user || !(await mustStep(ctx, user, row))) return null;
  const { root } = await familyOf(ctx, here);
  const door = await ctx.db.query("stepDoors").withIndex("by_session", (q) => q.eq("sessionId", root)).unique();
  if (door?.userId === userId) return null;
  return (await hasStrong(ctx, userId, row)) ? "ask" : "setup";
}

/** Before something that could do lasting harm: a login held to a second step gives it again when its last one is over ten
 *  minutes old. One that isn't goes on as before. Claude's connector has no device to ask (C-197: it has no Confirm page
 *  any more), so for a login held to a second step, what asks for one is done by the owner on the site. */
export async function freshStep(ctx: Ctx) {
  const userId = await getAuthUserId(ctx), user = userId ? await ctx.db.get(userId) : null;
  if (!user || !(await mustStep(ctx, user, await loginRow(ctx, user._id)))) return;
  if ((ctx as { viaClaude?: boolean }).viaClaude) throw new ConvexError("This asks for the owner's second step (two-step sign-in), so they do it on the site.");
  await requireSecondStep(ctx);
}

/** May this sign-in add or change a way to pass? With one that counts already, only by passing it (or a recovery code) a
 *  moment ago; for the very first, the emailed code will do. So neither a stolen password nor the inbox adds one later. */
export async function mayChange(ctx: Ctx, me: { userId: Id<"users">; root: Id<"authSessions">; here: Id<"authSessions"> }) {
  return !!passedAt(await stepRow(ctx, me), (await hasStrong(ctx, me.userId)) ? STRONG : PROOF);
}
export async function requireChange(ctx: Ctx, me: { userId: Id<"users">; root: Id<"authSessions">; here: Id<"authSessions"> }) {
  if (!(await mayChange(ctx, me))) throw new ConvexError(STEP_NEEDED);
}

/** Every other device asks again (a way to pass was taken off, or replaced). */
export async function closeDoors(ctx: MutationCtx, userId: Id<"users">, except?: Id<"authSessions">) {
  for (const d of await ctx.db.query("stepDoors").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) if (d.sessionId !== except) await ctx.db.delete(d._id);
  for (const s of await ctx.db.query("secondSteps").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) if (s.sessionId !== except) await ctx.db.delete(s._id);
}

/** Codes are kept as a hash keyed with the site's own secret, so a copy of the database alone can't be guessed through. */
export const siteKey = () => { const own = process.env.TWO_STEP_KEY, s = siteKeys()[0]; if (own && own.length < 32) { console.error("TWO_STEP_KEY is too short: it needs 32 characters or more. Two-step sign-in can't be set up until it is."); throw new ConvexError("Two-step sign-in isn't set up on this site yet."); } if (!s) throw new ConvexError("Two-step sign-in isn't set up on this site yet."); return s; };
/** TWO_STEP_KEY is its own secret (Convex settings, 32 characters or more), so replacing the sign-in key can't take everyone's
 *  authenticator and codes with it. Until it's set the sign-in key does, and what was made with that goes on working after. */
export const siteKeys = () => [process.env.TWO_STEP_KEY, process.env.JWT_PRIVATE_KEY].filter((s): s is string => !!s && s.length >= 32);
export const recoveryHash = async (userId: string, code: string, key = siteKey()) => sha256Hex(`wp-recovery:${await sha256Hex(key)}:${userId}:${code}`);
/** Which secret the codes were made with: a short tag, so a replaced one is noticed rather than counted as wrong codes. */
export const keyTag = async (key = siteKey()) => (await sha256Hex(`wp-recovery-key:${key}`)).slice(0, 12);
