// App build N2 (Dec 17): a portal page opens inside the iPhone or Mac app already signed in, without the app ever giving
// its own long-lived login to the web page. Proved in N1 on a practice copy (apps repo practice/handoff.patch, N1-T4).
//   1. The app (signed in) calls `start`. It gets a one-time code that lasts 60 seconds. Only the code's SHA-256 is kept.
//   2. The app opens <site>/app-handoff#code=…&to=/path in its web view. The code is after the "#", so it is never sent
//      to a web server or written to a log, and the page takes it out of the address bar at once.
//   3. The page signs in with the "app-handoff" provider (auth.ts), which calls `redeem`: right code, unused, in time,
//      the app's session still signed in and not handed over. That starts a NEW web session for the same person. The
//      code is spent on the first try whether or not anything else works.
//   4. The page calls `attach`, which ties that new web session to the app's session. Not tied: the page signs out.
//   5. When the app signs out it calls `endPages` first: every web session it opened ends (sessions and refresh tokens).
// What the page can then see is the portal's own business: the web session is an ordinary session of the same person.
import { mutation, internalMutation, type MutationCtx } from "./_generated/server";
import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { v, ConvexError } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./lib/hash";
import { bump } from "./lib/rate";

export const CODE_SECONDS = 60;
export const MAX_OPEN_CODES = 5; // unused codes one app session may hold at once
export const MAX_PAGES = 20; // web sessions one app session keeps; the oldest ends when a new one is tied
/** A web session started by a code is made right after the code is spent (the same sign-in call): within this window. */
export const CHILD_WINDOW_MS = 15_000;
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
}

const locked = async (ctx: MutationCtx, sessionId: Id<"authSessions">) =>
  !!(await ctx.db.query("sessionLocks").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).first());

/** The signed-in caller with a live session: a real login (not a call-sheet guest, not one being deleted), not handed over. */
async function caller(ctx: MutationCtx) {
  const userId = await getAuthUserId(ctx), sessionId = await getAuthSessionId(ctx);
  if (!userId || !sessionId) throw new ConvexError("Sign in first.");
  const user = await ctx.db.get(userId), session = await ctx.db.get(sessionId);
  if (!user || !session || session.userId !== userId) throw new ConvexError("Sign in first.");
  if (!user.email || user.role === "guest" || (await locked(ctx, sessionId))) throw new ConvexError("Not allowed.");
  return { userId, sessionId };
}

/** The app asks for a code to open one portal page. */
export const start = mutation({
  args: {},
  handler: async (ctx): Promise<{ code: string }> => {
    const { userId, sessionId } = await caller(ctx);
    // A web session can't open more pages: only the app's own session (one that no code started) may ask.
    if (await ctx.db.query("appHandoffs").withIndex("by_child", (q) => q.eq("childSessionId", sessionId)).first()) throw new ConvexError("Not allowed.");
    await bump(ctx, "appHandoff", String(userId));
    const now = Date.now();
    const mine = await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", sessionId)).collect();
    // Tidy as we go: unused codes past their time, and tied pages whose web session has ended.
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

/** The "app-handoff" sign-in provider's check (auth.ts). One generic answer for every failure. */
export const redeem = internalMutation({
  args: { code: v.string() },
  handler: async (ctx, { code }): Promise<{ userId: Id<"users"> } | { error: string }> => {
    const no = { error: HANDOFF_ERROR };
    if (!CODE.test(code)) return no;
    const codeHash = await sha256Hex(code);
    const h = await ctx.db.query("appHandoffs").withIndex("by_code", (q) => q.eq("codeHash", codeHash)).unique();
    if (!h || h.usedAt || h.expiresAt < Date.now()) return no;
    await ctx.db.patch(h._id, { usedAt: Date.now() }); // spent, whatever happens next
    // The app session that asked must still be signed in and not handed over, and the person must still be a real login.
    const parent = await ctx.db.get(h.parentSessionId), user = await ctx.db.get(h.userId);
    if (!parent || parent.userId !== h.userId || (await locked(ctx, h.parentSessionId))) return no;
    if (!user || !user.email || user.role === "guest") return no;
    return { userId: h.userId };
  },
});

/** The page, now signed in, ties its new web session to the app session that opened it. False: not tied, so the page
 *  must not stay signed in (the app could never end it). */
export const attach = mutation({
  args: { code: v.string() },
  handler: async (ctx, { code }): Promise<boolean> => {
    const { userId, sessionId } = await caller(ctx);
    if (!CODE.test(code)) return false;
    const codeHash = await sha256Hex(code);
    const h = await ctx.db.query("appHandoffs").withIndex("by_code", (q) => q.eq("codeHash", codeHash)).unique();
    // Only the session the code itself just started: same person, code spent in the last minute, never the app's own.
    if (!h || h.userId !== userId || !h.usedAt || Date.now() - h.usedAt > CODE_SECONDS * 1000 || sessionId === h.parentSessionId) return false;
    if (h.childSessionId) return h.childSessionId === sessionId;
    const s = await ctx.db.get(sessionId);
    // An older (or much later) session in the same web view is not the one the code started.
    if (!s || s._creationTime < h.usedAt || s._creationTime > h.usedAt + CHILD_WINDOW_MS) return false;
    // A session already tied to another code is that code's.
    if (await ctx.db.query("appHandoffs").withIndex("by_child", (q) => q.eq("childSessionId", sessionId)).first()) return false;
    await ctx.db.patch(h._id, { childSessionId: sessionId });
    // An app opens many pages over time: keep the newest MAX_PAGES, end the rest.
    const tied = (await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", h.parentSessionId)).collect())
      .filter((r) => r.childSessionId).sort((a, b) => (b.usedAt ?? 0) - (a.usedAt ?? 0));
    for (const r of tied.slice(MAX_PAGES)) { await endSession(ctx, r.childSessionId!); await ctx.db.delete(r._id); }
    return true;
  },
});

/** The app is signing out: end every web session it opened, and forget its codes. */
export const endPages = mutation({
  args: {},
  handler: async (ctx): Promise<null> => {
    const userId = await getAuthUserId(ctx), sessionId = await getAuthSessionId(ctx);
    if (!userId || !sessionId) throw new ConvexError("Sign in first.");
    const user = await ctx.db.get(userId);
    if (!user || user.role === "guest") throw new ConvexError("Not allowed.");
    // Works on a handed-over phone too: signing out should always be able to end its pages.
    for (const h of await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", sessionId)).collect()) {
      if (h.childSessionId) await endSession(ctx, h.childSessionId);
      else if (h.usedAt) {
        // Spent but never tied (the page was closed between signing in and tying): end the session the code started,
        // found by its person and its time. Ending one more of this person's sessions than needed only signs them out.
        for (const s of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", h.userId)).collect())
          if (s._id !== sessionId && s._creationTime >= h.usedAt && s._creationTime <= h.usedAt + CHILD_WINDOW_MS) await endSession(ctx, s._id);
      }
      await ctx.db.delete(h._id);
    }
    return null;
  },
});
