// App build N2 (Dec 17): a portal page opens inside the iPhone or Mac app already signed in, without the app ever giving
// its own long-lived login to the web page. Proved in N1 on a practice copy (apps repo practice/handoff.patch, N1-T4).
//   1. The app (signed in) calls `start`. It gets a one-time code that lasts 60 seconds. Only the code's SHA-256 is kept.
//   2. The app opens <site>/app-handoff#to=/path in its web view and puts the code in window.wranglerApp.handoff for
//      that one load (final-check L1: never in the address, so a link someone sends can't carry a code).
//   3. The page signs in with the "app-handoff" provider (auth.ts), which calls `redeem`: right code, unused, in time,
//      the app's session still signed in and not handed over. redeem itself makes the page's new session and ties it to
//      the app's session in the same step (Fable review M2: tying is never left to the page). The code is spent on the
//      first try whether or not anything else works.
//   4. When the app signs out it calls `endPages` first: every page it opened ends (sessions and refresh tokens).
// The app and its pages are one family (lib/sessionLock.ts): a hand-over lock on any of them locks all of them, and a page
// stops answering once the app's session is gone. What a page can see is the portal's own business: it is an ordinary
// session of the same person.
import { internal } from "./_generated/api";
import { mutation, internalMutation, type MutationCtx } from "./_generated/server";
import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { v, ConvexError } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./lib/hash";
import { bump } from "./lib/rate";
import { endSessionFamily, sessionBlocked, sessionDead } from "./lib/sessionLock";
import { silentStart } from "./lib/silent";

export const CODE_SECONDS = 60;
export const MAX_OPEN_CODES = 5; // unused codes one app session may hold at once
export const MAX_PAGES = 20; // pages one app session keeps; the oldest ends when a new one opens
export const PAGE_DAYS = 7; // a page's session lasts at most this long (the app opens a fresh one each time anyway)
export const HANDOFF_ERROR = "This page couldn't be opened. Go back and open it again.";
const CODE = /^[0-9a-f]{64}$/;

function newCode() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""); // 256 bits
}

async function endSession(ctx: MutationCtx, sessionId: Id<"authSessions">) {
  for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", sessionId)).collect()) await ctx.db.delete(t._id);
  if (await ctx.db.get(sessionId)) await ctx.db.delete(sessionId);
  for (const d of await ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).collect()) await ctx.db.delete(d._id);
}

/** The signed-in caller in the app's own session: a real login (not a call-sheet guest, not one being deleted), not a page
 *  the app opened, not handed over. `owing`: one that still owes its second step may ask too (two-step sign-in). */
export async function appCaller(ctx: MutationCtx, owing = false) {
  const userId = await getAuthUserId(ctx), sessionId = await getAuthSessionId(ctx);
  if (!userId || !sessionId) throw new ConvexError("Sign in first.");
  const user = await ctx.db.get(userId), session = await ctx.db.get(sessionId);
  if (!user || !session || session.userId !== userId) throw new ConvexError("Sign in first.");
  if (!user.email || user.role === "guest" || (await (owing ? sessionDead : sessionBlocked)(ctx))) throw new ConvexError("Not allowed.");
  if (await ctx.db.query("appHandoffs").withIndex("by_child", (q) => q.eq("childSessionId", sessionId)).first()) throw new ConvexError("Not allowed.");
  return { userId, sessionId };
}

/** The app asks for a code to open one portal page. */
export const start = mutation({
  args: {},
  handler: async (ctx): Promise<{ code: string }> => {
    // Owing its second step: the page it opens is where that's passed, for the app and its pages at once (lib/twoStep.ts).
    // Until then that page is nobody too.
    const { userId, sessionId } = await appCaller(ctx, true);
    await bump(ctx, "appHandoff", String(userId));
    const now = Date.now();
    const mine = await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", sessionId)).collect();
    // Tidy as we go: codes never used and past their time, and pages whose session has ended.
    for (const h of mine) {
      if (!h.usedAt && h.expiresAt < now) await ctx.db.delete(h._id);
      else if (h.childSessionId && !(await ctx.db.get(h.childSessionId))) await ctx.db.delete(h._id);
    }
    if (mine.filter((h) => !h.usedAt && h.expiresAt >= now).length >= MAX_OPEN_CODES) throw new ConvexError("Too many pages opening at once. Try again in a minute.");
    const code = newCode();
    await ctx.db.insert("appHandoffs", { codeHash: await sha256Hex(code), userId, parentSessionId: sessionId, createdAt: now, expiresAt: now + CODE_SECONDS * 1000 });
    return { code };
  },
});

/** The "app-handoff" sign-in provider's check (auth.ts): makes the page's session, tied to the app's. One generic answer
 *  for every failure. */
export const redeem = internalMutation({
  args: { code: v.string() },
  handler: async (ctx, { code }): Promise<{ userId: Id<"users">; sessionId: Id<"authSessions"> } | { error: string }> => {
    const no = { error: HANDOFF_ERROR };
    if (!CODE.test(code)) return no;
    const codeHash = await sha256Hex(code);
    const h = await ctx.db.query("appHandoffs").withIndex("by_code", (q) => q.eq("codeHash", codeHash)).unique();
    if (!h || h.usedAt || h.expiresAt < Date.now()) return no;
    const now = Date.now();
    await ctx.db.patch(h._id, { usedAt: now }); // spent, whatever happens next
    // The app session that asked must still be signed in and not handed over (nor any page of it), and the person must
    // still be a real login.
    const parent = await ctx.db.get(h.parentSessionId), user = await ctx.db.get(h.userId);
    if (!parent || parent.userId !== h.userId || parent.expirationTime < now) return no;
    const family = [h.parentSessionId, ...(await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", h.parentSessionId)).collect()).map((r) => r.childSessionId).filter((x): x is Id<"authSessions"> => !!x)];
    for (const s of family) if (await ctx.db.query("sessionLocks").withIndex("by_session", (q) => q.eq("sessionId", s)).first()) return no;
    if (!user || !user.email || user.role === "guest") return no;
    // The page's own session, never longer than the app's.
    // This session is made here, not by the sign-in library: note the sign-in here (lib/silent.ts; Fable review M-C).
    await silentStart(ctx, h.userId, true);
    const sessionId = await ctx.db.insert("authSessions", { userId: h.userId, expirationTime: Math.min(parent.expirationTime, now + PAGE_DAYS * 86_400_000) });
    await ctx.db.patch(h._id, { childSessionId: sessionId });
    // An app opens many pages over time: keep the newest MAX_PAGES, end the rest.
    const tied = (await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", h.parentSessionId)).collect())
      .filter((r) => r.childSessionId).sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0));
    for (const r of tied.slice(MAX_PAGES)) { await endSession(ctx, r.childSessionId!); await ctx.db.delete(r._id); }
    return { userId: h.userId, sessionId };
  },
});

/** The app is signing out: end every page it opened, and forget its codes. */
export const endPages = mutation({
  args: {},
  handler: async (ctx): Promise<null> => {
    const userId = await getAuthUserId(ctx), sessionId = await getAuthSessionId(ctx);
    if (!userId || !sessionId) throw new ConvexError("Sign in first.");
    const user = await ctx.db.get(userId);
    if (!user || user.role === "guest") throw new ConvexError("Not allowed.");
    // Works on a handed-over phone too: signing out should always be able to end its pages. A hand-over lock on one of
    // them would go with it: end the whole family instead, as signing out does (Fable re-check L-4).
    const ties = await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", sessionId)).collect();
    for (const h of ties) if (h.childSessionId && (await ctx.db.query("sessionLocks").withIndex("by_session", (q) => q.eq("sessionId", h.childSessionId!)).first())) { await endSessionFamily(ctx, sessionId); return null; }
    for (const h of await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", sessionId)).collect()) {
      if (h.childSessionId) await endSession(ctx, h.childSessionId);
      await ctx.db.delete(h._id);
    }
    return null;
  },
});
