// MT5 step 5 (Heston, Dec 23: "lock number of devices per user"; plan approved Dec 23): how many devices a person's plan has
// room for, and who would go over. COUNTING ONLY: nobody is stopped, asked or signed out here, and nothing on a page says so.
// A sign-in that would have been one too many is marked on its own line of the history (signInLog.over), which goes with the
// rest of it after 90 days. The platform admin sees how many people that was (platform.plans), never who.
//
// Limits belong to the owner and the team (D4: never clients or vendors). Someone in two businesses gets the larger of the
// two allowances; in one with no plan, there is no limit.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { isDemoDeployment } from "./demo";
import { isIphoneApp } from "./myApps";
import { placesOf } from "./place";
import { lineOf, quietly } from "./signInLog";
import { termsOf } from "./wpPlans";

type Ctx = QueryCtx | MutationCtx;
export type DeviceKind = "mobile" | "desktop" | "web";
/** D3: the iPhone or iPad app, the Mac (or Windows) app, and a browser, a phone's included. */
export const kindOf = (d: Pick<Doc<"sessionDevices">, "label" | "app">): DeviceKind => (!d.app ? "web" : isIphoneApp(d.label) ? "mobile" : "desktop");

export type Allowance = Record<DeviceKind, number> & { businessId: Id<"businesses"> };
/** What this person may be signed in on at once; null: as many as they like. */
export async function allowanceOf(ctx: Ctx, email: string): Promise<Allowance | null> {
  const plans: Allowance[] = [];
  for (const m of await placesOf(ctx, email)) {
    if (m.role !== "owner" && m.role !== "team") continue;
    const b = await ctx.db.get(m.businessId), t = termsOf(b);
    if (!b) continue;
    if (!t) return null;
    plans.push({ mobile: t.mobile, desktop: t.desktop, web: t.web, businessId: b._id });
  }
  const most = (k: DeviceKind) => Math.max(...plans.map((p) => p[k])), all = (p: Allowance) => p.mobile + p.desktop + p.web;
  return plans.length ? { mobile: most("mobile"), desktop: most("desktop"), web: most("web"), businessId: plans.reduce((a, b) => (all(b) > all(a) ? b : a)).businessId } : null;
}

/** The devices this person is signed in on now, the longest unused first. One device that signed in twice is one, and the
 *  pages an app opens are the app's (security.seenDevice keeps them on its row). */
export async function devicesOf(ctx: Ctx, userId: Id<"users">) {
  const seen = new Map<string, Doc<"sessionDevices">>(), now = Date.now();
  for (const d of await ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) {
    const s = await ctx.db.get(d.sessionId);
    if (!s || s.expirationTime < now) continue;
    const had = seen.get(d.deviceKey);
    if (!had || had.lastSeen < d.lastSeen) seen.set(d.deviceKey, d);
  }
  return [...seen.values()].sort((a, b) => a.lastSeen - b.lastSeen);
}

/** A new device has just been listed: would it have been one too many? With plain access (signInLog.countOne): the person's
 *  plan may be another business's than the one this device is in. */
export const countDevice = (ctx: MutationCtx, sessionId: Id<"authSessions">) => quietly("a device count", async () => {
  const s = await ctx.db.get(sessionId), user = s && (await ctx.db.get(s.userId));
  if (!user || isDemoDeployment()) return;
  const may = await allowanceOf(ctx, user.email ?? "");
  if (!may) return;
  const all = await devicesOf(ctx, user._id), it = all.find((d) => d.sessionId === sessionId), kind = it && kindOf(it);
  if (!kind) return;
  const used = all.filter((d) => kindOf(d) === kind).length, line = used > may[kind] ? await lineOf(ctx, sessionId) : null;
  if (line) await ctx.db.patch(line._id, { over: { businessId: may.businessId, kind, used, allowed: may[kind] } });
});

export const COUNT_DAYS = 14;
/** How many of a business's people would have been asked to sign a device out in the last two weeks, and how often. */
export async function wouldAsk(ctx: Ctx, businessId: Id<"businesses">, now = Date.now()) {
  const rows = await ctx.db.query("signInLog").withIndex("by_over", (q) => q.eq("over.businessId", businessId).gte("at", now - COUNT_DAYS * 86_400_000)).take(1000);
  return { people: new Set(rows.map((r) => r.userId)).size, times: rows.length };
}
