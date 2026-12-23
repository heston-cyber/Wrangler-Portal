// App build N2 (Dec 17): the iPhone and Mac apps tell the portal where their alerts go. An iPhone registers its APNs
// device token; push.send sends to it. A token belongs to one login: a shared phone signed in as someone else moves to
// the newest login that registers it. The app unregisters on sign-out.
import { mutation, internalMutation, internalQuery } from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { v, ConvexError } from "convex/values";
import { bump } from "./lib/rate";
import { asBusinessArg, mutationAlways } from "./lib/functions";
import { appCaller } from "./appHandoff";
import type { Id } from "./_generated/dataModel";
import { appBadge, liveIosDevices } from "./lib/appPush";
import { placesOf } from "./lib/place";

export const APNS_BAD_LIMIT = 3; // "bad token" answers in a row before a device is skipped (until the app registers again)
export const MAX_DEVICES = 10; // per login; the longest unseen goes
const TOKEN = /^[0-9a-f]{64,200}$/; // an APNs device token, as hex
const VERSION = /^\d{1,4}(\.\d{1,4}){0,3}$/;

/** The app is signed in on this device: alerts for this login go to it. Only from the app's own session (not a page it
 *  opened, not a handed-over phone); the device stops getting alerts when that session ends (Fable review M3, L6). */
export const registerDevice = mutationAlways({
  args: { platform: v.union(v.literal("ios"), v.literal("mac")), token: v.string(), appVersion: v.string() },
  handler: async (ctx, a): Promise<null> => {
    const { userId, sessionId } = await appCaller(ctx);
    const token = a.token.trim().toLowerCase();
    if (!TOKEN.test(token) || !VERSION.test(a.appVersion)) throw new ConvexError("That device couldn't be added.");
    await bump(ctx, "appDevice", String(userId));
    const now = Date.now();
    // One row per token: a phone now signed in as this login stops alerting whoever had it before.
    for (const d of await ctx.db.query("appDevices").withIndex("by_token", (q) => q.eq("token", token)).collect()) await ctx.db.delete(d._id);
    await ctx.db.insert("appDevices", { userId, sessionId, platform: a.platform, token, appVersion: a.appVersion, lastSeenAt: now });
    const mine = (await ctx.db.query("appDevices").withIndex("by_user", (q) => q.eq("userId", userId)).collect()).sort((x, y) => y.lastSeenAt - x.lastSeenAt);
    for (const d of mine.slice(MAX_DEVICES)) await ctx.db.delete(d._id);
    return null;
  },
});

/** The app is signing out on this device: no more alerts here. Only the login's own device. */
export const unregisterDevice = mutationAlways({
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
// These hold a login's devices and Apple's token, no business's records, so they run plain. push.send runs for a business
// and passes it along (asBusiness), so each names that argument, or Convex would refuse the call and no alert would go out.
export const iosOf = internalQuery({
  args: { ...asBusinessArg, userId: v.id("users") },
  handler: async (ctx, { userId }) => await liveIosDevices(ctx, userId),
});
/** MT3: what an alert needs to know about its person: the app icon's number over all their businesses, and whether they're
 *  in several (then it says which one to open). Counts only; nothing of one business is shown in another. */
export const alertFor = internalQuery({
  args: { ...asBusinessArg, userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get(userId);
    const places = user ? await placesOf(ctx, user.email ?? "") : [];
    return { badge: user ? await appBadge(ctx, user, places) : 0, several: places.length > 1 };
  },
});
/** The same question for an email, by its address (lib/email.ts sendEmail). */
export const inSeveral = internalQuery({
  args: { ...asBusinessArg, email: v.string() },
  handler: async (ctx, { email }) => (await placesOf(ctx, email)).length > 1,
});
/** Apple's answer for one device. Only Apple saying the token is no good removes it; a refused key, a time-out or Apple
 *  being busy is the portal's or Apple's trouble, not the phone's, and never removes devices (Fable review L3). */
export const result = internalMutation({
  args: { ...asBusinessArg, deviceId: v.id("appDevices"), gone: v.boolean(), bad: v.optional(v.boolean()), ok: v.boolean() },
  handler: async (ctx, { deviceId, gone, bad, ok }) => {
    const d = await ctx.db.get(deviceId);
    if (!d) return;
    if (gone) await ctx.db.delete(deviceId);
    else if (bad) await ctx.db.patch(deviceId, { fails: (d.fails ?? 0) + 1 });
    else if (ok && d.fails) await ctx.db.patch(deviceId, { fails: 0 });
  },
});
/** Apple's sign-in token for sending (an hour's life; Apple refuses a new one more than every 20 minutes, so it's kept). */
export const apnsToken = internalQuery({ args: { ...asBusinessArg, keyId: v.string() }, handler: async (ctx, { keyId }) => (await ctx.db.query("apnsTokens").withIndex("by_key", (q) => q.eq("keyId", keyId)).first()) });
export const saveApnsToken = internalMutation({
  args: { ...asBusinessArg, keyId: v.string(), jwt: v.string(), issuedAt: v.number() },
  handler: async (ctx, { keyId, jwt, issuedAt }) => {
    for (const r of await ctx.db.query("apnsTokens").collect()) await ctx.db.delete(r._id);
    await ctx.db.insert("apnsTokens", { keyId, jwt, issuedAt });
  },
});
