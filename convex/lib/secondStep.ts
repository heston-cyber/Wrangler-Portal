// A second step (Heston, Dec 22: "MFA, we need to tighten up"): besides being signed in, prove it's you, before something
// sensitive. Each sign-in passes for itself and for a few minutes. The app and the pages it opened count as one sign-in
// (sessionLock.familyOf), and a phone handed over for a release can't pass or use one (sessionDead).
import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { fallbackName } from "./access";
import { placesOf } from "./place";
import { familyOf, sessionDead } from "./sessionLock";
import { stepGiven } from "./signInLog";

type Ctx = QueryCtx | MutationCtx;
export type StepMethod = NonNullable<Doc<"secondSteps">["method"]>;
/** What counts as a second step. An emailed code doesn't: "Forgot my password" uses the same inbox, so the inbox alone would
 *  pass both. It proves who is setting up their first Face ID (PROOF). Heston may choose otherwise: this is the one place. */
export const STRONG: readonly StepMethod[] = ["passkey", "app", "recovery"];
export const PROOF: readonly StepMethod[] = [...STRONG, "email"];
export const STEP_MS = 10 * 60_000;
export const STEP_NEEDED = "Confirm it's you first.";

/** The login and the sign-in this call belongs to. Not who they are in a business (viewerOf): passing a step may be what
 *  lets them in. It only ever reaches their own login's rows. A call-sheet guest has no such login. */
export async function stepLogin(ctx: Ctx): Promise<{ userId: Id<"users">; email: string; name: string; root: Id<"authSessions">; here: Id<"authSessions"> }> {
  const here = await getAuthSessionId(ctx), userId = await getAuthUserId(ctx);
  if (!here || !userId) throw new ConvexError("Sign in first.");
  const u = await ctx.db.get(userId), email = (u?.email ?? "").toLowerCase();
  if (!u || !email || u.role === "guest" || (await sessionDead(ctx))) throw new ConvexError("Not allowed.");
  // Logins from before they had a role are who their memberships say; one with neither has nothing in WP to protect.
  if (!u.role && !(await placesOf(ctx, email)).length) throw new ConvexError("Not allowed.");
  return { userId, email, name: (u.name as string | undefined) || fallbackName(email), root: (await familyOf(ctx, here)).root, here };
}
/** This sign-in's row. A pass made in another of its pages (or the app itself) isn't shown: a page someone opened with a
 *  stolen token would otherwise wait for the real person to confirm, and use that (security review M3). The door is theirs
 *  together; only the ten minutes aren't. */
export const stepRow = async (ctx: Ctx, me: { userId: Id<"users">; root: Id<"authSessions">; here?: Id<"authSessions"> }) => {
  const r = await ctx.db.query("secondSteps").withIndex("by_session", (q) => q.eq("sessionId", me.root)).unique();
  if (r?.userId !== me.userId) return null;
  return r.by && me.here && r.by !== me.here ? { ...r, method: undefined, at: undefined } : r;
};
/** When this sign-in last passed, if that still counts. */
export const passedAt = (r: Doc<"secondSteps"> | null, methods: readonly StepMethod[] = STRONG, withinMs = STEP_MS) =>
  r?.method && r.at && methods.includes(r.method) && Date.now() - r.at < withinMs ? r.at : null;

/** Refuses unless this sign-in passed a second step a moment ago. Call it in the step that does the sensitive thing. */
export async function requireSecondStep(ctx: Ctx, withinMs = STEP_MS, methods: readonly StepMethod[] = STRONG) {
  if (!passedAt(await stepRow(ctx, await stepLogin(ctx)), methods, withinMs)) throw new ConvexError(STEP_NEEDED);
}
/** This sign-in passed. Only for code that has just checked the proof itself. */
export async function stepPassed(ctx: MutationCtx, me: { userId: Id<"users">; root: Id<"authSessions">; here: Id<"authSessions"> }, method: StepMethod) {
  const r = await stepRow(ctx, me), now = Date.now(), done = { method, at: now, by: me.here, codeHash: undefined, codeUntil: undefined, tries: 0, challenge: undefined, updatedAt: now };
  if (r) await ctx.db.patch(r._id, done); else await ctx.db.insert("secondSteps", { userId: me.userId, sessionId: me.root, ...done });
  if (!STRONG.includes(method)) return;
  // One that counts also opens two-step sign-in's door for as long as this sign-in lasts (lib/twoStep.ts), and shows they
  // aren't locked out: a reset someone asked for stops.
  const door = await ctx.db.query("stepDoors").withIndex("by_session", (q) => q.eq("sessionId", me.root)).unique();
  if (door) await ctx.db.patch(door._id, { userId: me.userId, at: now });
  else { await ctx.db.insert("stepDoors", { userId: me.userId, sessionId: me.root, at: now }); await stepGiven(ctx, me.root, method as "app" | "passkey" | "recovery"); }
  const login = await ctx.db.query("twoStep").withIndex("by_user", (q) => q.eq("userId", me.userId)).unique();
  if (login?.resetDue) await ctx.db.patch(login._id, { resetDue: undefined, resetHash: undefined, updatedAt: now });
}
