// App build N2 (Dec 17): the iPhone and Mac apps tell the portal where their alerts go. An iPhone registers its APNs
// device token; push.send sends to it. A token belongs to one login: a shared phone signed in as someone else moves to
// the newest login that registers it. The app unregisters on sign-out.
import { mutation, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { v, ConvexError } from "convex/values";
import { bump } from "./lib/rate";

export const MAX_DEVICES = 10; // per login; the longest unseen goes
const TOKEN = /^[0-9a-f]{64,200}$/; // an APNs device token, as hex
const VERSION = /^\d{1,4}(\.\d{1,4}){0,3}$/;

async function caller(ctx: MutationCtx) {
  const userId = await getAuthUserId(ctx), sessionId = await getAuthSessionId(ctx);
  if (!userId || !sessionId) throw new ConvexError("Sign in first.");
  const user = await ctx.db.get(userId), session = await ctx.db.get(sessionId);
  if (!user || !session || session.userId !== userId) throw new ConvexError("Sign in first.");
  if (!user.email || user.role === "guest") throw new ConvexError("Not allowed.");
  if (await ctx.db.query("sessionLocks").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).first()) throw new ConvexError("Not allowed.");
  return userId;
}

/** The app is signed in on this device: alerts for this login go to it. */
export const registerDevice = mutation({
  args: { platform: v.union(v.literal("ios"), v.literal("mac")), token: v.string(), appVersion: v.string() },
  handler: async (ctx, a): Promise<null> => {
    const userId = await caller(ctx);
    const token = a.token.trim().toLowerCase();
    if (!TOKEN.test(token) || !VERSION.test(a.appVersion)) throw new ConvexError("That device couldn't be added.");
    await bump(ctx, "appDevice", String(userId));
    const now = Date.now();
    // One row per token: a phone now signed in as this login stops alerting whoever had it before.
    for (const d of await ctx.db.query("appDevices").withIndex("by_token", (q) => q.eq("token", token)).collect()) await ctx.db.delete(d._id);
    await ctx.db.insert("appDevices", { userId, platform: a.platform, token, appVersion: a.appVersion, lastSeenAt: now });
    const mine = (await ctx.db.query("appDevices").withIndex("by_user", (q) => q.eq("userId", userId)).collect()).sort((x, y) => y.lastSeenAt - x.lastSeenAt);
    for (const d of mine.slice(MAX_DEVICES)) await ctx.db.delete(d._id);
    return null;
  },
});

/** The app is signing out on this device: no more alerts here. Only the login's own device. */
export const unregisterDevice = mutation({
  args: { token: v.string() },
  handler: async (ctx, a): Promise<null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new ConvexError("Sign in first.");
    const user = await ctx.db.get(userId);
    if (!user || user.role === "guest") throw new ConvexError("Not allowed.");
    // Works on a handed-over phone too: signing out should always be able to stop its alerts.
    for (const d of await ctx.db.query("appDevices").withIndex("by_token", (q) => q.eq("token", a.token.trim().toLowerCase())).collect())
      if (d.userId === userId) await ctx.db.delete(d._id);
    return null;
  },
});

// ---------- for push.send ----------
export const iosOf = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => (await ctx.db.query("appDevices").withIndex("by_user", (q) => q.eq("userId", userId)).collect())
    .filter((d) => d.platform === "ios").map((d) => ({ _id: d._id, token: d.token })),
});
export const result = internalMutation({
  args: { deviceId: v.id("appDevices"), gone: v.boolean(), ok: v.boolean() },
  handler: async (ctx, { deviceId, gone, ok }) => {
    const d = await ctx.db.get(deviceId);
    if (!d) return;
    if (gone || (!ok && (d.fails ?? 0) >= 4)) await ctx.db.delete(deviceId);
    else await ctx.db.patch(deviceId, { fails: ok ? 0 : (d.fails ?? 0) + 1 });
  },
});
/** Apple's sign-in token for sending (an hour's life; Apple refuses a new one more than every 20 minutes, so it's kept). */
export const apnsToken = internalQuery({ args: { keyId: v.string() }, handler: async (ctx, { keyId }) => (await ctx.db.query("apnsTokens").withIndex("by_key", (q) => q.eq("keyId", keyId)).first()) });
export const saveApnsToken = internalMutation({
  args: { keyId: v.string(), jwt: v.string(), issuedAt: v.number() },
  handler: async (ctx, a) => {
    for (const r of await ctx.db.query("apnsTokens").collect()) await ctx.db.delete(r._id);
    await ctx.db.insert("apnsTokens", a);
  },
});
