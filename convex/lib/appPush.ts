// App build N2 (Dec 17): phone alerts for the iPhone app, sent straight to Apple (APNs; no Expo push service). Shared by
// the bell (owner and team), task reminders and a client's Inbox (lib/inbox.ts). push.send sends them.
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { liveBusinesses } from "./inbox";
import { defaultBusiness } from "./business";
import { familyLock } from "./sessionLock";
import { sha256Hex } from "./hash";

const APNS_BAD_LIMIT = 3; // the same as appDevices.APNS_BAD_LIMIT (kept here so this file imports no function module)

/** The person has an iPhone with the app signed in to them. */
/** The login's iPhones that can get an alert now: the app's session still signed in as them, not run out, and not handed
 *  over (in the app or any page it opened). push.send uses the same list (Fable re-check L5, M-A). */
export async function liveIosDevices(ctx: QueryCtx | MutationCtx, userId: Id<"users">) {
  const out: Array<{ _id: Id<"appDevices">; token: string }> = [];
  for (const d of await ctx.db.query("appDevices").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) {
    if (d.platform !== "ios" || (d.fails ?? 0) >= APNS_BAD_LIMIT) continue; // Apple called it bad 3 times: skipped till the app registers again
    const s = await ctx.db.get(d.sessionId);
    if (!s || s.userId !== userId || s.expirationTime < Date.now()) continue;
    if (await familyLock(ctx, d.sessionId)) continue;
    out.push({ _id: d._id, token: d.token });
  }
  return out;
}

export async function hasAppPhone(ctx: QueryCtx | MutationCtx, userId: Id<"users">) {
  return (await liveIosDevices(ctx, userId)).length > 0;
}

/** Somewhere a phone alert can go: a phone that turned on the website's alerts, or the iPhone app. */
export async function canPush(ctx: QueryCtx | MutationCtx, userId: Id<"users">) {
  return !!(await ctx.db.query("pushSubs").withIndex("by_user", (q) => q.eq("userId", userId)).first()) || (await hasAppPhone(ctx, userId));
}

/** The app icon's number for the owner or a team member: their unread bell. */
export async function bellBadge(ctx: QueryCtx | MutationCtx, userId: Id<"users">) {
  return (await ctx.db.query("bellItems").withIndex("by_user_at", (q) => q.eq("userId", userId)).order("desc").take(200)).filter((r) => !r.readAt).length;
}

/** The app icon's number for a client: their unread Inbox (a message to them is an Inbox item too). */
export async function inboxBadge(ctx: QueryCtx | MutationCtx, email: string) {
  const live = await liveBusinesses(ctx, email);
  const def = (await defaultBusiness(ctx))?._id ?? null;
  return (await ctx.db.query("inboxItems").withIndex("by_email", (q) => q.eq("email", email)).order("desc").take(300))
    .filter((i) => !i.readAt && live.has(String(i.businessId ?? def))).length;
}

/** A client's own Inbox item (a note, a document, a message to them) as an alert on their iPhone app. The alert opens the
 *  Inbox, never the item's own link: those can hold a signing, invoice or share link's token, and alerts pass through
 *  Apple (Fable review M4). Clients get alerts
 *  only through the app (the website's phone alerts stay the back office's); iOS's own switch for the app turns them off. */
export async function alertClientApp(ctx: MutationCtx, a: { email: string; businessId: Id<"businesses">; title: string; text: string; link?: string; key: string }) {
  const user = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", a.email)).first();
  if (!user || user.role === "guest" || !(await hasAppPhone(ctx, user._id))) return;
  const head = (await ctx.db.get(a.businessId))?.name ?? "WranglerPortal";
  await ctx.scheduler.runAfter(0, internal.push.send, {
    userId: user._id, head, body: a.title.slice(0, 160), url: "/inbox", tag: (await sha256Hex(`thread:${a.key}`)).slice(0, 32), badge: await inboxBadge(ctx, a.email), appOnly: true,
  });
}
