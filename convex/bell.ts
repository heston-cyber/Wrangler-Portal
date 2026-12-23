// Phase 5e step 4 (Nov 5): the notification centre (the bell beside Search, the See all page, Settings › Notifications'
// bell and phone switches). D146: the bell shows every kind; phone alerts start on for payments, signed contracts,
// accepted quotes and proposals and client messages; the feed is kept 90 days; alerts reach every device a person turns on.
// Who gets an item: the business owner, and each team member whose switches cover its kind (lib/bell.ts BELL_PERM).
import { internalMutation, internalQuery, query, mutation } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { viewerOf, whyNobody } from "./lib/access";
import { demoFlag } from "./lib/demo";
import { assignedOnly, cleanPerms, isTeamRole, type Perm } from "./lib/perms";
import { canPush, hasAppPhone } from "./lib/appPush";
import { familyLock } from "./lib/sessionLock";
import { loginRow, mustStep, owedBy } from "./lib/twoStep";
import { BELL_KINDS, BELL_NAMES, BELL_PERM, PHONE_DEFAULT, type BellKind } from "./lib/bell";

export const KEEP_DAYS = 90;
const kindArg = v.union(...BELL_KINDS.map((k) => v.literal(k)));
type Ctx = QueryCtx | MutationCtx;

/** The owner or a team member (the bell is the back office's). */
async function me(ctx: Ctx) {
  const v = await viewerOf(ctx);
  if ((v.kind === "owner" || v.kind === "team") && v.businessId) return { ...v, businessId: v.businessId };
  throw v.kind === "nobody" ? await whyNobody(ctx, v) : new ConvexError("Not allowed.");
}

/** A person's switches in one business (MT3). Until they change one there, the switches they had before MT3 count. */
export async function prefsOf(ctx: Ctx, userId: Id<"users">, businessId: Id<"businesses">) {
  const rows = await ctx.db.query("alertPrefs").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
  const row = rows.find((r) => r.businessId === businessId) ?? null;
  const from = row ?? rows.find((r) => !r.businessId);
  const bellOff = new Set(from?.bellOff ?? []), phoneOn = new Set(from?.phoneOn ?? PHONE_DEFAULT);
  for (const k of ["channels", "posts"] as const) if (from && !from[k]) for (const on of [bellOff, phoneOn]) if (on.has("messages")) on.add(k); else on.delete(k); // newer than their lists: as Messages is
  return { row, bellOff, phoneOn };
}
async function savePrefs(ctx: MutationCtx, m: { userId: Id<"users">; businessId: Id<"businesses"> }, p: Awaited<ReturnType<typeof prefsOf>>) {
  const set = { bellOff: [...p.bellOff], phoneOn: [...p.phoneOn], channels: true, posts: true };
  if (p.row) await ctx.db.patch(p.row._id, set); else await ctx.db.insert("alertPrefs", { userId: m.userId, businessId: m.businessId, ...set });
}

/** Who a business's items go to: its owners (owner memberships; MT1: nothing else) and team members whose switches cover the kind. */
// D157: an Editor only hears about the projects they're assigned to, so an item reaches them only when it names one of those.
async function recipients(ctx: MutationCtx, businessId: Id<"businesses">, kind: BellKind, projectId?: Id<"projects">): Promise<Id<"users">[]> {
  const out = new Set<string>();
  const ms = (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", businessId)).collect()).filter((m) => !m.revokedAt);
  const userOf = async (email: string, userId?: Id<"users">) => userId ?? (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).first())?._id;
  for (const m of ms.filter((x) => x.role === "owner")) { const u = await userOf(m.email, m.userId); if (u) out.add(u); }
  // Review (Dec 8): a task reminder is one person's (taskReminders.ts puts it in their bell itself). Nothing posted
  // here as "tasks" reaches anyone.
  if (kind === "tasks") return [];
  const need = BELL_PERM[kind];
  if (need) for (const m of ms.filter((x) => x.role === "team" && x.userId && isTeamRole(x.teamRole))) {
    const perms = cleanPerms(m.teamRole as never, m.perms);
    if (need !== "all" && !need.some((p) => perms[p])) continue;
    if (assignedOnly(m.teamRole as never)) {
      const mine = projectId && (await ctx.db.query("projectTeam").withIndex("by_project", (q) => q.eq("projectId", projectId)).collect()).some((r) => r.userId === m.userId);
      if (!mine) continue;
    }
    out.add(m.userId!);
  }
  return [...out] as Id<"users">[];
}

/** Puts one event in the bell of everyone it's for, and sends a phone alert where they've switched that kind on. */
export const post = internalMutation({
  args: { businessId: v.optional(v.id("businesses")), kind: kindArg, title: v.string(), link: v.optional(v.string()), key: v.string(), projectId: v.optional(v.id("projects")), only: v.optional(v.id("users")) }, // only: one person, if it's for them at all (MK4)
  handler: async (ctx, a) => {
    const now = Date.now();
    // 5e review H3 (Nov 6): an alert lands only in the business it's about. Without one it's dropped (and noted in the
    // log), never put in any business's bell. MT1 (Dec 21): that includes Site watch, which is the platform's: it reaches
    // the platform admin on its own page and by email (support address), never a business's owner.
    const businessId = a.businessId;
    if (!businessId) { console.warn(`bell: no business for ${a.kind} (${a.key.slice(0, 40)}); not posted`); return 0; }
    const head = `${(await ctx.db.get(businessId))?.name ?? "WranglerPortal"} · ${BELL_NAMES[a.kind].label}`; // 824:21489
    let made = 0;
    for (const userId of await recipients(ctx, businessId, a.kind, a.projectId)) {
      if (a.only && userId !== a.only) continue;
      const p = await prefsOf(ctx, userId, businessId);
      if (p.bellOff.has(a.kind)) continue;
      if (await ctx.db.query("bellItems").withIndex("by_user_key", (q) => q.eq("userId", userId).eq("key", a.key)).first()) continue;
      await ctx.db.insert("bellItems", { businessId, userId, kind: a.kind, title: a.title.slice(0, 160), ...(a.link ? { link: a.link } : {}), key: a.key, at: now });
      made++;
      if (p.phoneOn.has(a.kind) && (await canPush(ctx, userId))) {
        await ctx.scheduler.runAfter(0, internal.push.send, { userId, head, body: a.title.slice(0, 160), url: a.link ?? "/notifications", tag: a.key, business: businessId });
      }
    }
    return made;
  },
});

// ---------- the bell and the See all page ----------

/** The caller's feed, newest first: `limit` rows of the kinds asked for, with the unread count and the counts per kind. */
export const feed = query({
  args: { kinds: v.optional(v.array(kindArg)), limit: v.optional(v.number()) },
  handler: async (ctx, { kinds, limit }) => {
    const m = await me(ctx);
    const n = Math.max(1, Math.min(300, Math.round(limit ?? 30)));
    const all = await ctx.db.query("bellItems").withIndex("by_user_at", (q) => q.eq("userId", m.userId)).order("desc").take(1000);
    const counts: Record<string, number> = { all: all.length };
    for (const r of all) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
    const want = kinds?.length ? new Set<string>(kinds) : null;
    const rows = all.filter((r) => !want || want.has(r.kind)).slice(0, n)
      .map((r) => ({ _id: r._id, kind: r.kind, title: r.title, link: r.link ?? null, at: r.at, unread: !r.readAt }));
    return { rows, counts, unread: all.filter((r) => !r.readAt).length, more: rows.length === n };
  },
});

/** The badge on the bell (9+ above nine). */
export const unread = query({
  args: {},
  handler: async (ctx) => {
    const m = await me(ctx);
    return (await ctx.db.query("bellItems").withIndex("by_user_at", (q) => q.eq("userId", m.userId)).order("desc").take(200)).filter((r) => !r.readAt).length;
  },
});

export const markRead = mutation({ whenReadOnly: true,
  args: { itemId: v.id("bellItems") },
  handler: async (ctx, { itemId }) => {
    const m = await me(ctx);
    const r = await ctx.db.get(itemId);
    if (!r || r.userId !== m.userId) throw new ConvexError("That notification isn't yours.");
    if (!r.readAt) await ctx.db.patch(itemId, { readAt: Date.now() });
  },
});

export const markAllRead = mutation({ whenReadOnly: true,
  args: {},
  handler: async (ctx) => {
    const m = await me(ctx);
    const now = Date.now();
    for (const r of await ctx.db.query("bellItems").withIndex("by_user_at", (q) => q.eq("userId", m.userId)).collect()) if (!r.readAt) await ctx.db.patch(r._id, { readAt: now });
  },
});

// ---------- Settings › Notifications: the bell and phone switches, and this person's phones ----------

export const prefs = query({
  args: {},
  handler: async (ctx) => {
    const m = await me(ctx);
    const p = await prefsOf(ctx, m.userId, m.businessId);
    const subs = await ctx.db.query("pushSubs").withIndex("by_user", (q) => q.eq("userId", m.userId)).collect();
    // A team member only sees the kinds their switches cover.
    const kinds = BELL_KINDS.filter((k) => m.kind !== "team" || BELL_PERM[k] === "all" || ((BELL_PERM[k] ?? []) as Perm[]).some((x) => m.team.perms[x]));
    return {
      kinds: kinds.map((k) => ({ kind: k, bell: !p.bellOff.has(k), phone: p.phoneOn.has(k) })),
      devices: subs.map((s) => ({ endpoint: s.endpoint, label: s.label, createdAt: s.createdAt })),
      app: await hasAppPhone(ctx, m.userId), // App build N2: the iPhone app gets these alerts too
    };
  },
});

export const setPref = mutation({ whenReadOnly: true,
  args: { kind: kindArg, bell: v.optional(v.boolean()), phone: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const m = await me(ctx);
    const p = await prefsOf(ctx, m.userId, m.businessId);
    if (a.bell !== undefined) { if (a.bell) p.bellOff.delete(a.kind); else p.bellOff.add(a.kind); }
    if (a.phone !== undefined) { if (a.phone) p.phoneOn.add(a.kind); else p.phoneOn.delete(a.kind); }
    await savePrefs(ctx, m, p);
  },
});

/** "Turn all off": every phone switch off (the bell keeps showing them). */
export const phoneAllOff = mutation({ whenReadOnly: true,
  args: {},
  handler: async (ctx) => {
    const m = await me(ctx);
    const p = await prefsOf(ctx, m.userId, m.businessId);
    p.phoneOn.clear();
    await savePrefs(ctx, m, p);
  },
});

const ENDPOINT = /^https:\/\/[^\s]{10,500}$/;
/** This phone turned alerts on: keep its Web Push address (one row per address; a new person on the same phone takes it over). */
export const subscribe = mutation({ whenReadOnly: true,
  args: { endpoint: v.string(), p256dh: v.string(), auth: v.string(), label: v.string() },
  handler: async (ctx, a) => {
    if (demoFlag()) throw new ConvexError("Phone alerts are off in the demo. In your own portal, they go to the phones you turn on."); // review M3
    const m = await me(ctx);
    if (!ENDPOINT.test(a.endpoint) || a.p256dh.length > 200 || a.auth.length > 100) throw new ConvexError("That phone's alert address isn't valid.");
    const label = a.label.replace(/\s+/g, " ").trim().slice(0, 60) || "A phone";
    for (const s of await ctx.db.query("pushSubs").withIndex("by_endpoint", (q) => q.eq("endpoint", a.endpoint)).collect()) await ctx.db.delete(s._id);
    const mine = await ctx.db.query("pushSubs").withIndex("by_user", (q) => q.eq("userId", m.userId)).collect();
    if (mine.length >= 10) await ctx.db.delete(mine.sort((x, y) => x.createdAt - y.createdAt)[0]._id);
    await ctx.db.insert("pushSubs", { userId: m.userId, endpoint: a.endpoint, p256dh: a.p256dh, auth: a.auth, label, createdAt: Date.now(), ...((await getAuthSessionId(ctx)) ? { sessionId: (await getAuthSessionId(ctx))! } : {}) });
  },
});
/** This browser's alerts belong to this sign-in now (it signed in again since). Only its own person's; nothing to do for others. */
export const here = mutation({ whenReadOnly: true,
  args: { endpoint: v.string() },
  handler: async (ctx, { endpoint }) => {
    const m = await me(ctx), sessionId = await getAuthSessionId(ctx);
    if (sessionId) for (const s of await ctx.db.query("pushSubs").withIndex("by_endpoint", (q) => q.eq("endpoint", endpoint)).collect()) if (s.userId === m.userId && s.sessionId !== sessionId) await ctx.db.patch(s._id, { sessionId });
    return null;
  },
});

export const unsubscribe = mutation({ whenReadOnly: true,
  args: { endpoint: v.string() },
  handler: async (ctx, { endpoint }) => {
    const m = await me(ctx);
    for (const s of await ctx.db.query("pushSubs").withIndex("by_endpoint", (q) => q.eq("endpoint", endpoint)).collect()) if (s.userId === m.userId) await ctx.db.delete(s._id);
  },
});

/** The public half of the portal's Web Push key (null until the first phone asks; push.ensureKey makes it). */
export const pushKey = query({ args: {}, handler: async (ctx) => { await me(ctx); return (await ctx.db.query("pushKeys").first())?.publicKey ?? null; } });

// ---------- for push.ts (Node) and the daily purge ----------

/** push.ensureKey's check: the caller is the owner or a team member. */
export const canAlert = internalQuery({ args: {}, handler: async (ctx) => { const v = await viewerOf(ctx); return v.kind === "owner" || v.kind === "team"; } });
export const keyPair = internalQuery({ args: {}, handler: async (ctx) => { const k = await ctx.db.query("pushKeys").first(); return k ? { publicKey: k.publicKey, privateKey: k.privateKey } : null; } });
export const saveKeyPair = internalMutation({
  args: { publicKey: v.string(), privateKey: v.string() },
  handler: async (ctx, a) => { if (await ctx.db.query("pushKeys").first()) return; await ctx.db.insert("pushKeys", { ...a, createdAt: Date.now() }); },
});
export const subsOf = internalQuery({ args: { userId: v.id("users") }, handler: async (ctx, { userId }) => {
  const u = await ctx.db.get(userId), held = !!u && (await mustStep(ctx, u, await loginRow(ctx, userId))), out = [];
  for (const s of await ctx.db.query("pushSubs").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) {
    // A browser that's signed out, handed over or (for a login held to two-step sign-in) back at the door hears nothing, as
    // the iPhone app (lib/appPush.ts). One from before this was kept is heard until it opens the site again.
    if (s.sessionId) {
      const on = await ctx.db.get(s.sessionId);
      if (!on || on.userId !== userId || on.expirationTime < Date.now() || (await familyLock(ctx, s.sessionId)) || (held && (await owedBy(ctx, userId, s.sessionId)))) continue;
    }
    out.push({ _id: s._id, endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth });
  }
  return out;
} });
export const pushResult = internalMutation({
  args: { subId: v.id("pushSubs"), gone: v.boolean(), ok: v.boolean() },
  handler: async (ctx, { subId, gone, ok }) => {
    const s = await ctx.db.get(subId);
    if (!s) return;
    if (gone || (!ok && (s.fails ?? 0) >= 4)) await ctx.db.delete(subId);
    else await ctx.db.patch(subId, { fails: ok ? 0 : (s.fails ?? 0) + 1 });
  },
});
export const purge = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db.query("bellItems").withIndex("by_at", (q) => q.lt("at", Date.now() - KEEP_DAYS * 86_400_000)).take(500);
    for (const r of old) await ctx.db.delete(r._id);
    return old.length;
  },
});
export type BellItem = Doc<"bellItems">;
