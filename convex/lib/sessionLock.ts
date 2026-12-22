// Q2 (Heston, Nov 17): a sign-in handed over for a release in person stays locked until the owner hands it back.
// Review H1 (Nov 17): a sign-in is checked against its session row too, so a session signed out on the server (five
// wrong PINs, Sign out this device, a password change) stops answering at once, not when its token runs out.
// App build N2 (Dec 17, Fable review H1/H2): the iPhone and Mac apps open portal pages as sessions of their own, tied to
// the app's session (appHandoffs). The app and its pages are one family: a lock on any of them locks all of them, and
// a page stops answering once the app's session is signed out, ended or expired.
import { getAuthSessionId } from "@convex-dev/auth/server";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";
import { owedStep } from "./twoStep";

type Ctx = QueryCtx | MutationCtx;

/** The app session a page belongs to (the page itself when it isn't one), and every page tied to it. */
export async function familyOf(ctx: Ctx, sessionId: Id<"authSessions">) {
  const tie = await ctx.db.query("appHandoffs").withIndex("by_child", (q) => q.eq("childSessionId", sessionId)).first();
  const root = tie ? tie.parentSessionId : sessionId;
  const pages = (await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", root)).collect())
    .map((h) => h.childSessionId).filter((x): x is Id<"authSessions"> => !!x);
  return { root, isPage: !!tie, members: [root, ...pages.filter((p) => p !== root)] };
}

export async function familyLock(ctx: Ctx, sessionId: Id<"authSessions">) {
  const own = await ctx.db.query("sessionLocks").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).first();
  if (own) return own;
  for (const m of (await familyOf(ctx, sessionId)).members) {
    if (m === sessionId) continue;
    const l = await ctx.db.query("sessionLocks").withIndex("by_session", (q) => q.eq("sessionId", m)).first();
    if (l) return l;
  }
  return null;
}

/** This caller's session lock, if their phone is handed over or was signed out after it (read straight from the session,
 *  or from the app session and pages it is one family with). */
export async function lockOf(ctx: Ctx) {
  const sessionId = await getAuthSessionId(ctx);
  if (!sessionId) return null;
  return await familyLock(ctx, sessionId);
}

/** True when this sign-in can't act: its session row is gone, the phone is handed over (or was signed out), or it is a
 *  page the app opened and the app's own session is gone, expired or handed over. */
export async function sessionDead(ctx: Ctx): Promise<boolean> {
  const sessionId = await getAuthSessionId(ctx);
  if (!sessionId) return false; // no session in the token: getAuthUserId decides (signed out)
  const s = await ctx.db.get(sessionId);
  if (!s) return true; // ended on the server (expiry is the token's own business, and refresh's)
  const f = await familyOf(ctx, sessionId);
  if (f.isPage) {
    const app = await ctx.db.get(f.root);
    if (!app || app.userId !== s.userId || app.expirationTime < Date.now()) return true;
  }
  return !!(await familyLock(ctx, sessionId));
}

/** The same, or it still owes its second step (two-step sign-in, lib/twoStep.ts): either way it is nobody. What everything
 *  that asks who is calling checks; only what passes the step, and what tells the page to ask for it, looks at sessionDead. */
export const sessionBlocked = async (ctx: Ctx): Promise<boolean> => (await sessionDead(ctx)) || !!(await owedStep(ctx));

/** End a session and, when it is the app's or one of its pages, the whole family: sessions, refresh tokens, the
 *  devices list's rows, the app's codes and its phone's alerts. */
export async function endSessionFamily(ctx: MutationCtx, sessionId: Id<"authSessions">) {
  const f = await familyOf(ctx, sessionId);
  for (const m of f.members) {
    for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", m)).collect()) await ctx.db.delete(t._id);
    if (await ctx.db.get(m)) await ctx.db.delete(m);
    for (const d of await ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", m)).collect()) await ctx.db.delete(d._id);
    for (const d of await ctx.db.query("appDevices").withIndex("by_session", (q) => q.eq("sessionId", m)).collect()) await ctx.db.delete(d._id);
    for (const d of await ctx.db.query("stepDoors").withIndex("by_session", (q) => q.eq("sessionId", m)).collect()) await ctx.db.delete(d._id);
  }
  for (const h of await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", f.root)).collect()) await ctx.db.delete(h._id);
}

/** End one page the app (or a browser) opened, and only it: its session, refresh tokens, devices-list row and its tie to
 *  the session that opened it (Fable review L3, Dec 17). That session and its other pages carry on. */
export async function endPage(ctx: MutationCtx, pageId: Id<"authSessions">) {
  // A hand-over lock on the page itself would go with its tie and free the rest of the family: end them all instead
  // (Fable L-A; today locks sit on the app's own session).
  if (await ctx.db.query("sessionLocks").withIndex("by_session", (q) => q.eq("sessionId", pageId)).first()) return await endSessionFamily(ctx, pageId);
  for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", pageId)).collect()) await ctx.db.delete(t._id);
  if (await ctx.db.get(pageId)) await ctx.db.delete(pageId);
  for (const d of await ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", pageId)).collect()) await ctx.db.delete(d._id);
  for (const h of await ctx.db.query("appHandoffs").withIndex("by_child", (q) => q.eq("childSessionId", pageId)).collect()) await ctx.db.delete(h._id);
}
