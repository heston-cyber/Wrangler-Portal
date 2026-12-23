// MT5 step 1 (Heston, Dec 23: "a place to see all new login activity across all devices"; plan approved Dec 23): the history
// Settings › Security shows: sign-ins, wrong passwords, the second step, password and email changes, sign-outs. One row a
// line, the login's own (never a business's), kept 90 days. It only writes down what happened: nothing here decides who may
// sign in, and a line that can't be written never stops the sign-in it's about.
import { getAuthSessionId } from "@convex-dev/auth/server";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isDemoDeployment } from "./demo";
import { familyOf } from "./sessionLock";

type Ctx = QueryCtx | MutationCtx;
export type SignInLine = Doc<"signInLog">;
export const KEEP_DAYS = 90;
/** Wrong tries share one line a day, however they're spread, so a stranger can't bury the lines that matter. */
const LINE_MS = 24 * 3_600_000;
export const MOST = 1_000; // counting stops here ("1,000 or more")

export const quietly = async (what: string, f: () => Promise<unknown>) => { try { await f(); } catch (e) { console.error(`sign-in history: ${what} not written`, String(e).slice(0, 200)); } };

/** The password (or the emailed code) was right and a session is about to be made, in this same transaction. `owes`: it still
 *  has a second step to give. Reads nothing a stranger's wrong tries write, so they can't make a sign-in wait. */
export const signedIn = (ctx: MutationCtx, userId: Id<"users">, owes: () => Promise<boolean>) => quietly("a sign-in", async () => {
  if (isDemoDeployment()) return; // everyone on a demo link shares its logins
  const u = await ctx.db.get(userId), now = Date.now();
  if (!u || u.role === "guest") return; // a call-sheet guest has no Security page
  await ctx.db.insert("signInLog", { userId, kind: "in", at: now, since: now, ...((await owes()) ? { step: "waiting" as const } : {}) });
});

/** The line a session's sign-in left. The session's id isn't known as the line is written (above), so the first look finds it
 *  by order: the newest one before the session, made in the same moment. */
export async function lineOf(ctx: Ctx, sessionId: Id<"authSessions">): Promise<SignInLine | null> {
  const r = await ctx.db.query("signInLog").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).first();
  if (r) return r;
  const s = await ctx.db.get(sessionId);
  if (!s) return null;
  const near = await ctx.db.query("signInLog").withIndex("by_user_kind", (q) => q.eq("userId", s.userId).eq("kind", "in").lte("_creationTime", s._creationTime)).order("desc").first();
  return near && !near.sessionId && s._creationTime - near._creationTime < 5_000 ? near : null;
}

/** A device said what it is (security.seenDevice), or two minutes went by without (silentClaim). `businessId`: the business it
 *  opened as its owner or on its team, which is all that business's owner is shown (signInLog.team). */
export const named = (ctx: MutationCtx, sessionId: Id<"authSessions">, d: { label?: string; isNew?: boolean; businessId?: Id<"businesses"> | null }) => quietly("a device", async () => {
  const r = await lineOf(ctx, sessionId);
  if (!r) return;
  const patch: Partial<SignInLine> = {};
  if (r.sessionId !== sessionId) patch.sessionId = sessionId;
  if (d.label && d.label !== r.device) patch.device = d.label;
  if (d.isNew && !r.isNew) patch.isNew = true;
  if (r.step === "waiting") patch.step = undefined; // it's in after all: two-step sign-in was turned off while it waited (independent review M1)
  if (d.businessId && !r.opened?.some((o) => o.businessId === d.businessId)) patch.opened = [...(r.opened ?? []), { businessId: d.businessId, at: Date.now() }].slice(-50);
  if (Object.keys(patch).length) await ctx.db.patch(r._id, patch);
});

/** A page someone opened from a browser (not from one of the apps) is a device of its own, with no sign-in line. */
export const pageSignedIn = (ctx: MutationCtx, userId: Id<"users">, sessionId: Id<"authSessions">, at: number) => quietly("a page", async () => {
  if (isDemoDeployment() || (await ctx.db.query("signInLog").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).first())) return;
  await ctx.db.insert("signInLog", { userId, sessionId, kind: "in", at, since: at });
});

/** The sign-in gave its second step (lib/secondStep.ts, as its door opens). Setting one up later, or giving it again before
 *  something sensitive, isn't a sign-in. */
export const stepGiven = (ctx: MutationCtx, sessionId: Id<"authSessions">, step: "app" | "passkey" | "recovery") => quietly("a second step", async () => {
  const r = await lineOf(ctx, sessionId);
  if (r?.step === "waiting") await ctx.db.patch(r._id, { step, sessionId });
});

/** Two-step sign-in was turned off: a sign-in still waiting for its second step is in now, whether or not it ever says which
 *  device it is, so its line can't go on saying it isn't (independent review M1). */
export const waitingIsIn = (ctx: MutationCtx, userId: Id<"users">) => quietly("who got in", async () => {
  for (const r of await ctx.db.query("signInLog").withIndex("by_user_kind", (q) => q.eq("userId", userId).eq("kind", "in")).order("desc").take(200))
    if (r.step === "waiting" && (await sessionOf(ctx, r))) await ctx.db.patch(r._id, { step: undefined });
});
/** The session a sign-in's line belongs to, while it lasts (lineOf, the other way round). */
export async function sessionOf(ctx: Ctx, r: SignInLine) {
  const s = r.sessionId ? await ctx.db.get(r.sessionId)
    : await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", r.userId).gte("_creationTime", r._creationTime).lt("_creationTime", r._creationTime + 5_000)).first();
  return s && s.expirationTime > Date.now() ? s : null;
}

/** A wrong password, or a wrong second step. */
export const wrongTry = (ctx: MutationCtx, userId: Id<"users">, kind: "wrong" | "stepWrong") => quietly("a wrong try", async () => {
  if (isDemoDeployment()) return;
  const now = Date.now();
  const r = await ctx.db.query("signInLog").withIndex("by_user_kind", (q) => q.eq("userId", userId).eq("kind", kind)).order("desc").first();
  if (r && now - r.since < LINE_MS) { if ((r.count ?? 1) < MOST) await ctx.db.patch(r._id, { count: (r.count ?? 1) + 1, at: now }); return; }
  const u = await ctx.db.get(userId);
  if (u && u.role !== "guest") await ctx.db.insert("signInLog", { userId, kind, at: now, since: now, count: 1 });
});

/** The password or the email changed (every other device was signed out with it). `reset`: with an emailed code. */
export const changed = (ctx: MutationCtx, userId: Id<"users">, kind: "password" | "email", reset?: boolean) => quietly("a change", async () => {
  if (isDemoDeployment()) return;
  const now = Date.now(), device = await callerDevice(ctx);
  await ctx.db.insert("signInLog", { userId, kind, at: now, since: now, ...(reset ? { by: "reset" as const } : device ? { device } : {}) });
});

/** A device was signed out. `you`: on it. `device`: from another one. `pins`: a phone handed over, after too many wrong PINs.
 *  Called before the session goes. A page one of the apps opened isn't a device. */
export const signedOut = (ctx: MutationCtx, sessionId: Id<"authSessions">, by: "you" | "device" | "pins") => quietly("a sign-out", async () => {
  if (isDemoDeployment()) return;
  const s = await ctx.db.get(sessionId), now = Date.now();
  if (!s) return;
  const u = await ctx.db.get(s.userId), r = await lineOf(ctx, sessionId);
  if (!u || u.role === "guest" || (!r && (await familyOf(ctx, sessionId)).isPage)) return;
  const device = r?.device ?? (await deviceOf(ctx, sessionId));
  await ctx.db.insert("signInLog", { userId: s.userId, kind: "out", by, at: now, since: now, ...(device ? { device } : {}) });
});
/** Sign out everywhere else: one line for all of them. No count when there were too many for one go. */
export const othersOut = (ctx: MutationCtx, userId: Id<"users">, count?: number) => quietly("a sign-out", async () => {
  const now = Date.now();
  await ctx.db.insert("signInLog", { userId, kind: "out", by: "others", at: now, since: now, ...(count ? { count } : {}) });
});

const deviceOf = async (ctx: Ctx, sessionId: Id<"authSessions">) => (await ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).first())?.label;
/** The device this call came from: a page one of the apps opened goes by the app's name. */
async function callerDevice(ctx: MutationCtx) {
  const here = await getAuthSessionId(ctx);
  return here ? (await deviceOf(ctx, here)) ?? (await deviceOf(ctx, (await familyOf(ctx, here)).root)) : undefined;
}
