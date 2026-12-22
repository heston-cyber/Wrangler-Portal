// App build N2 (Dec 17): phone alerts for the iPhone app, sent straight to Apple (APNs; no Expo push service). Shared by
// the bell (owner and team), task reminders and a client's Inbox (lib/inbox.ts). push.send sends them.
import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { placesOf, type Place } from "./place";
import { familyLock } from "./sessionLock";
import { owedBy } from "./twoStep";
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
    if (await owedBy(ctx, userId, d.sessionId)) continue; // back at the door (a reset, a lost phone): it shows nothing, so it hears nothing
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

/** The app icon's number: everything unread in every business on this login (MT3), whichever one the phone is in: the bell
 *  where they're an owner or on the team, the Inbox where they're a client. Reads across businesses, so only
 *  appDevices.alertFor (plain access) calls it, when the alert goes out. */
export async function appBadge(ctx: QueryCtx, user: { _id: Id<"users">; email?: string }, places: Place[]) {
  const back = new Set<string>(), client = new Set<string>();
  for (const m of places) if (m.role === "client") client.add(m.businessId); else if (m.role !== "vendor") back.add(m.businessId);
  const unread = (rows: Array<{ readAt?: number; businessId?: Id<"businesses"> }>, of: Set<string>) => rows.filter((r) => !r.readAt && !!r.businessId && of.has(r.businessId)).length;
  let n = 0;
  if (back.size) n += unread(await ctx.db.query("bellItems").withIndex("by_user_at", (q) => q.eq("userId", user._id)).order("desc").take(300), back);
  if (client.size) n += unread(await ctx.db.query("inboxItems").withIndex("by_email", (q) => q.eq("email", (user.email ?? "").toLowerCase())).order("desc").take(300), client);
  return n;
}

/** A client's own Inbox item (a note, a document, a message to them) as an alert on their iPhone app. The alert opens the
 *  Inbox, never the item's own link: those can hold a signing, invoice or share link's token, and alerts pass through
 *  Apple (Fable review M4). Clients get alerts
 *  only through the app (the website's phone alerts stay the back office's); iOS's own switch for the app turns them off. */
export async function alertClientApp(ctx: MutationCtx, a: { email: string; businessId: Id<"businesses">; title: string; text: string; link?: string; key: string }) {
  const user = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", a.email)).first();
  if (!user || user.role === "guest" || !(await hasAppPhone(ctx, user._id))) return;
  // MT3: only once they've joined that business. An invite still waiting for their answer puts nothing on their phone.
  if (!(await placesOf(ctx, a.email)).some((m) => m.role === "client" && m.businessId === a.businessId)) return;
  const head = (await ctx.db.get(a.businessId))?.name ?? "WranglerPortal";
  await ctx.scheduler.runAfter(0, internal.push.send, {
    userId: user._id, head, body: a.title.slice(0, 160), url: "/inbox", tag: (await sha256Hex(`thread:${a.key}`)).slice(0, 32), business: a.businessId, appOnly: true,
  });
}
