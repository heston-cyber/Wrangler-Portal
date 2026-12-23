// MT5 step 1 (Heston, Dec 23): Settings › Security › Sign-in activity: what the page reads, and Sign out everywhere else.
// What writes the lines is lib/signInLog.ts. Everyone sees their own login's; an owner also sees when their team signed in to
// their business, and nothing else about those logins (their wrong passwords, their other businesses).
import { getAuthSessionId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation as rawInternalMutation, mutation as rawMutation, type MutationCtx } from "./_generated/server";
import { requireOwner } from "./lib/access";
import { audit } from "./lib/audit";
import { isDemoDeployment } from "./lib/demo";
import { countDevice } from "./lib/deviceLimit";
import { businessInScope } from "./lib/business";
import { asBusinessArg, placeArg, query } from "./lib/functions";
import { ROLE_NAMES } from "./lib/perms";
import { owedBy } from "./lib/twoStep";
import { stepLogin } from "./lib/secondStep";
import { familyOf } from "./lib/sessionLock";
import { KEEP_DAYS, MOST, changed, othersOut, sessionOf, signedOut, wrongTry, type SignInLine } from "./lib/signInLog";
import { whoAmI } from "./security";

const DAY = 86_400_000, PAGE = 20, MAX = 300;
const pageOf = (limit?: number) => Math.max(1, Math.min(MAX, Math.round(limit ?? PAGE)));
/** A sign-in's own device names itself moments later: until then the line doesn't say "didn't say". */
const NAMING_MS = 120_000;
const line = (r: SignInLine) => ({
  _id: r._id, kind: r.kind, at: r.at, since: r.since, count: r.count ?? (r.by === "others" ? null : 1), many: (r.count ?? 1) >= MOST,
  device: r.device ?? null, isNew: !!r.isNew, step: r.step ?? null, by: r.by ?? null,
});

/** The caller's own history, newest first. `team`: they own the business they're in, so the page offers its team's too. */
export const mine = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    const me = await whoAmI(ctx), n = pageOf(limit), here = await getAuthSessionId(ctx), now = Date.now();
    const root = here ? (await familyOf(ctx, here)).root : null;
    const rows = await ctx.db.query("signInLog").withIndex("by_user", (q) => q.eq("userId", me.userId).gte("at", now - KEEP_DAYS * DAY)).order("desc").take(n + 1);
    // "They didn't get in" is only ever said of a sign-in that still owes its second step, or has ended (independent review M1:
    // two-step sign-in turned off, for one login or for everyone, lets one that was waiting in).
    const isIn = new Set<string>();
    for (const r of rows) if (r.step === "waiting") { const s = await sessionOf(ctx, r); if (s && !(await owedBy(ctx, me.userId, s._id))) isIn.add(r._id); }
    return {
      team: me.kind === "owner" && !!me.businessId, more: rows.length > n && n < MAX,
      rows: rows.slice(0, n).map((r) => ({ ...line(isIn.has(r._id) ? { ...r, step: undefined } : r), current: r.kind === "in" && !!r.sessionId && (r.sessionId === here || r.sessionId === root), naming: r.kind === "in" && !r.device && now - r.at < NAMING_MS })),
    };
  },
});

/** The team's sign-ins to this business: who, when they opened it, and on what. Only its owner. */
export const team = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) => {
    await requireOwner(ctx);
    const biz = businessInScope(ctx), n = pageOf(limit), from = Date.now() - KEEP_DAYS * DAY;
    if (!biz) return { rows: [], more: false, people: 0 };
    const members = (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", biz)).collect()).filter((m) => m.role === "team" && !m.revokedAt && m.userId);
    const all: Array<{ _id: Id<"signInLog">; at: number; who: string; role: string; device: string | null; isNew: boolean }> = [];
    const each = Math.max(20, Math.min(MAX, Math.floor(6_000 / Math.max(1, members.length)))); // what one page may read
    for (const m of members) {
      const u = await ctx.db.get(m.userId!);
      if (!u) continue;
      const who = (u.name as string | undefined) || m.email, role = m.teamRole ? ROLE_NAMES[m.teamRole] : "Team";
      // A sign-in lasts 30 days, so one that opened this business lately may have started a little before the 90.
      for (const r of await ctx.db.query("signInLog").withIndex("by_user_kind", (q) => q.eq("userId", u._id).eq("kind", "in")).order("desc").take(each)) {
        const o = r.opened?.find((x) => x.businessId === biz);
        // Before they were on this team is their own business.
        if (o && o.at >= from && o.at >= m._creationTime) all.push({ _id: r._id, at: o.at, who, role, device: r.device ?? null, isNew: !!r.isNew });
      }
    }
    all.sort((a, b) => b.at - a.at);
    return { rows: all.slice(0, n), more: all.length > n && n < MAX, people: members.length };
  },
});

/** Every other device of this login is signed out: all but the one this comes from (in a page one of the apps opened, that
 *  page and the app). As a password change does, but the password stays. `more`: too many to count in one go. */
export const signOutOthers = rawMutation({
  args: { ...placeArg },
  handler: async (ctx): Promise<{ count: number; more: boolean }> => {
    const me = await whoAmI(ctx), { here, root } = await stepLogin(ctx);
    if (isDemoDeployment()) return { count: 0, more: false }; // everyone on a demo link shares its logins
    const { count, more } = await endOthers(ctx, me.userId, [here, root], Date.now());
    if (count || more) {
      await othersOut(ctx, me.userId, more ? undefined : count);
      if (me.businessId) await audit(ctx, { kind: "signin", text: "signed out every other device", where: "Settings › Security", businessId: me.businessId });
    }
    if (!me.user.seenDeviceAt) await ctx.db.patch(me.userId, { seenDeviceAt: Date.now() });
    return { count, more };
  },
});
const BATCH = 500, TOKENS = 2_000;
/** Ends the login's sessions made before `before`, but `keep`. The session rows go here, which is what shuts every device
 *  out at once (sessionLock.sessionDead); what hangs off them (a much-used one has thousands of refresh tokens) goes in jobs
 *  of its own, or one login's could be more than a save may read (independent review M2). Expired ones go too: their token
 *  can answer for up to an hour more. Counts what the list calls a device: a page goes with what opened it, unless another
 *  browser opened it. */
async function endOthers(ctx: MutationCtx, userId: Id<"users">, keep: Array<Id<"authSessions">>, before: number) {
  const kept = new Set<string>(keep), now = Date.now();
  const list = (await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", userId).lte("_creationTime", before)).order("desc").take(BATCH + keep.length + 1)).filter((s) => !kept.has(s._id));
  const end = list.slice(0, BATCH), more = list.length > BATCH;
  let count = 0;
  for (const s of end) {
    const page = await ctx.db.query("appHandoffs").withIndex("by_child", (q) => q.eq("childSessionId", s._id)).first();
    if (s.expirationTime > now && (!page || (await ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", s._id)).first()))) count++;
    await ctx.db.delete(s._id);
  }
  if (end.length) await ctx.scheduler.runAfter(0, internal.signInLog.clearEnded, { sessions: end.map((s) => s._id) });
  if (more) await ctx.scheduler.runAfter(0, internal.signInLog.moreOthers, { userId, keep, before });
  return { count, more };
}
export const moreOthers = rawInternalMutation({
  args: { userId: v.id("users"), keep: v.array(v.id("authSessions")), before: v.number() },
  handler: async (ctx, a): Promise<null> => { await endOthers(ctx, a.userId, a.keep, a.before); return null; },
});
/** What an ended session leaves (sessionLock.endSessionFamily's list), one session after another, so many tokens at a time. */
export const clearEnded = rawInternalMutation({
  args: { sessions: v.array(v.id("authSessions")) },
  handler: async (ctx, { sessions }): Promise<null> => {
    let left = TOKENS, i = 0;
    for (; i < sessions.length && i < 100 && left > 0; i++) {
      const m = sessions[i]!, tokens = await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", m)).take(left);
      for (const t of tokens) await ctx.db.delete(t._id);
      left -= tokens.length;
      if (left <= 0) break; // this one may have more
      for (const t of ["sessionDevices", "appDevices", "stepDoors"] as const) for (const d of await ctx.db.query(t).withIndex("by_session", (q) => q.eq("sessionId", m)).collect()) await ctx.db.delete(d._id);
      for (const h of await ctx.db.query("appHandoffs").withIndex("by_parent", (q) => q.eq("parentSessionId", m)).collect()) await ctx.db.delete(h._id);
      for (const h of await ctx.db.query("appHandoffs").withIndex("by_child", (q) => q.eq("childSessionId", m)).collect()) await ctx.db.delete(h._id);
    }
    if (i < sessions.length) await ctx.scheduler.runAfter(0, internal.signInLog.clearEnded, { sessions: sessions.slice(i) });
    return null;
  },
});

// ---------- what an action can't write itself ----------

/** A sign-in's wrong password. Takes as long for an email with no login (whose email is kept nowhere): both look it up and
 *  leave one job behind. */
export const wrongPassword = rawInternalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }): Promise<null> => {
    const a = await ctx.db.query("authAccounts").withIndex("providerAndAccountId", (q) => q.eq("provider", "password").eq("providerAccountId", email)).unique();
    await ctx.scheduler.runAfter(0, internal.signInLog.wrongNoted, { userId: a?.userId ?? null });
    return null;
  },
});
export const wrongNoted = rawInternalMutation({
  args: { userId: v.union(v.id("users"), v.null()) },
  handler: async (ctx, { userId }): Promise<null> => { if (userId) await wrongTry(ctx, userId, "wrong"); return null; },
});
export const wrongPasskey = rawInternalMutation({
  args: {},
  handler: async (ctx): Promise<null> => { await wrongTry(ctx, (await stepLogin(ctx)).userId, "stepWrong"); return null; },
});
export const passwordReset = rawInternalMutation({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }): Promise<null> => { await changed(ctx, userId, "password", true); return null; },
});
/** Sign out (auth.ts): this session is about to go. */
export const leaving = rawInternalMutation({
  args: {},
  handler: async (ctx): Promise<null> => { const s = await getAuthSessionId(ctx); if (s) await signedOut(ctx, s, "you"); return null; },
});

/** Daily: lines older than 90 days go. */
export const purge = rawInternalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const old: Doc<"signInLog">[] = await ctx.db.query("signInLog").withIndex("by_at", (q) => q.lt("at", Date.now() - KEEP_DAYS * DAY)).take(1000);
    for (const r of old) await ctx.db.delete(r._id);
    if (old.length === 1000) await ctx.scheduler.runAfter(0, internal.signInLog.purge, {});
    return old.length;
  },
});

/** MT5 step 5: a device was just listed; would the person's plan have had room for it? It only counts (lib/deviceLimit.ts). */
export const countOne = rawInternalMutation({
  args: { ...asBusinessArg, sessionId: v.id("authSessions") }, // (the scheduler adds the business it was called in; unused)
  handler: async (ctx, { sessionId }): Promise<null> => { await countDevice(ctx, sessionId); return null; },
});
