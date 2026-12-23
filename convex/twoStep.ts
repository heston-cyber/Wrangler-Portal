// Two-step sign-in's own functions (lib/twoStep.ts says what it is and who has to). Setting it up and taking it off, the
// authenticator's code or a recovery code at the door, and the ways back in when every method is lost. Passkeys are checked in
// passkeys.ts, the first set-up's emailed code in secondStep.ts.
//
// Most of these are made with the raw builders on purpose: they are about a login, not a business, and are called by a
// sign-in that is nobody yet. Each finds its own login from the sign-in (stepLogin), never from an argument.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation as rawInternalMutation, mutation as rawMutation, query as rawQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { deliverOnce, gotIt } from "./invoiceReminders";
import { requireOwner, requirePlatformAdmin } from "./lib/access";
import { audit } from "./lib/audit";
import { internalAction, internalQuery, mutation } from "./lib/functions";
import { sha256Hex } from "./lib/hash";
import { stepChangedMail, stepResetMail } from "./lib/mails";
import { ROLE_NAMES } from "./lib/perms";
import { placesOf } from "./lib/place";
import { open, seal } from "./lib/secretBox";
import { requireSecondStep, stepLogin, stepPassed } from "./lib/secondStep";
import { waitingIsIn, wrongTry } from "./lib/signInLog";
import { SITE } from "./lib/site";
import { RECOVERY_CODES, cleanRecovery, newRecoveryCode, newTotpKey, otpauth, totpMatch } from "./lib/totp";
import { closeDoors, freshStep, hasStrong, isStaff, loginRow, mustStep, keyTag, recoveryHash, owedStep, requireChange, requiredFrom, siteKey, siteKeys, stepOff, strongKeys } from "./lib/twoStep";
import { TZ } from "./lib/gcal";

const PENDING_MS = 15 * 60_000;      // to scan the square and type the first code
export const TRIES = 5;              // wrong codes before a wait
const WAIT_MS = 15 * 60_000, LONG_WAIT_MS = 2 * 3_600_000, MANY = 25; // after 25 wrong ones in a row, each wait is two hours
export const RESET_WAIT_MS = 24 * 3_600_000;
const when = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const boxFor = (userId: Id<"users">) => `two-step:${userId}`;
/** The authenticator's key out of its box, whichever of the site's secrets locked it. Null: neither did. */
async function unbox(box: string, userId: Id<"users">) {
  for (const k of siteKeys()) { const key = await open(box, boxFor(userId), "step", k); if (key) return key; }
  return null;
}

async function rowFor(ctx: MutationCtx, userId: Id<"users">): Promise<Doc<"twoStep">> {
  const r = await loginRow(ctx, userId);
  return r ?? (await ctx.db.get(await ctx.db.insert("twoStep", { userId, fails: 0, updatedAt: Date.now() })))!;
}
/** Tell the person by email, and put it in the Activity of every business they own or work in. `by`: someone else did it. */
async function tell(ctx: MutationCtx, userId: Id<"users">, did: string, o: { by?: { name: string; role: string }; quiet?: true } = {}) {
  const u = await ctx.db.get(userId), now = Date.now();
  if (!u?.email) return;
  if (!o.quiet) await ctx.scheduler.runAfter(0, internal.twoStep.changedMail, { userId, did, at: now });
  const name = (u.name as string | undefined) || u.email;
  for (const m of await placesOf(ctx, u.email)) if (m.role === "owner" || m.role === "team")
    await audit(ctx, { kind: "signin", text: o.by ? `${did} for ${name}` : did, where: "Settings › Security", businessId: m.businessId, by: o.by ?? { name, role: m.role === "owner" ? "Owner" : ROLE_NAMES[m.teamRole!] } });
}
export const mailData = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => { const u = await ctx.db.get(userId); return u?.email ? { to: u.email, name: (u.name as string | undefined) ?? null } : null; },
});
export const changedMail = internalAction({
  args: { userId: v.id("users"), did: v.string(), at: v.number() },
  handler: async (ctx, a): Promise<void> => {
    const d: { to: string; name: string | null } | null = await ctx.runQuery(internal.twoStep.mailData, { userId: a.userId });
    if (!d) return;
    const brand = await ctx.runQuery(internal.security.brand, {});
    await deliverOnce(ctx, `two-step:${a.userId}:${a.at}`, "two_step", d.to, stepChangedMail(brand, { name: d.name, did: a.did, when: when(a.at), resetLink: `${SITE()}/?reset=${encodeURIComponent(d.to)}` }), brand.replyTo, null);
  },
});

// ---------- Settings › Security ----------

/** What they have set up, and what's asked of them. Answers a sign-in that still owes its step too: the page that asks for it
 *  needs to know what to ask for. Never a key or a code. */
export const mine = rawQuery({
  args: {},
  handler: async (ctx) => {
    const me = await stepLogin(ctx), user = (await ctx.db.get(me.userId))!, r = await loginRow(ctx, me.userId), keys = await strongKeys(ctx, me.userId);
    const owing = !!(await owedStep(ctx)); // only a password so far: no device names, and nothing about a reset someone may be waiting for
    if (owing) return { email: me.email, on: !!r?.onAt, must: true, required: null, app: null, passkeys: [], codes: null, waitUntil: r?.waitUntil && r.waitUntil > Date.now() ? r.waitUntil : null, resetDue: null };
    const staff = await isStaff(ctx, user), from = stepOff() ? null : requiredFrom();
    return {
      email: me.email, on: !!r?.onAt, must: await mustStep(ctx, user, r),
      // Who has to and from when, so a notice can say so before it starts (nobody else is told a date).
      required: staff && from !== null ? { from, now: from <= Date.now() } : null,
      app: r?.app ? { at: r.app.at } : null, passkeys: keys.map((k) => ({ id: k.id, device: k.device, at: k.at })),
      codes: r?.codesAt ? { left: r.codes?.length ?? 0, at: r.codesAt, kept: !!r.codesKept } : null,
      waitUntil: r?.waitUntil && r.waitUntil > Date.now() ? r.waitUntil : null,
      resetDue: r?.resetDue ?? null,
    };
  },
});

/** An authenticator app, step 1: a new key, for the app to scan or type. Nothing changes until its first code comes back. */
export const startApp = rawMutation({
  args: {},
  handler: async (ctx) => {
    const me = await stepLogin(ctx);
    await requireChange(ctx, me);
    const key = newTotpKey(), r = await rowFor(ctx, me.userId), now = Date.now();
    await ctx.db.patch(r._id, { pending: { box: await seal(key, boxFor(me.userId), "step", siteKey()), at: now }, updatedAt: now });
    return { key, link: otpauth(key, me.email), until: now + PENDING_MS };
  },
});
/** Step 2: the code the app shows. From now on that app is a way in (one app at a time: this one replaces any before it). */
export const confirmApp = rawMutation({
  args: { code: v.string() },
  handler: async (ctx, { code }): Promise<{ ok: true } | { error: "expired" | "wrong" }> => {
    const me = await stepLogin(ctx);
    await requireChange(ctx, me);
    const r = await loginRow(ctx, me.userId), now = Date.now();
    if (!r?.pending || now - r.pending.at > PENDING_MS) return { error: "expired" };
    const key = await unbox(r.pending.box, me.userId);
    if (!key) return { error: "expired" };
    const at = await totpMatch(key, code, now);
    if (at === null) return { error: "wrong" };
    const had = !!r.app, first = !(await hasStrong(ctx, me.userId, r));
    await ctx.db.patch(r._id, { app: { box: r.pending.box, at: now, last: at }, pending: undefined, fails: 0, waitUntil: undefined, updatedAt: now });
    if (first) await stepPassed(ctx, me, "app"); // a later one needed a pass already, and mustn't make that last longer
    if (had) await closeDoors(ctx, me.userId, me.root); // the old app may be on a phone they no longer have
    await tell(ctx, me.userId, had ? "changed their authenticator app" : "added an authenticator app to sign in");
    return { ok: true };
  },
});

/** Ten new recovery codes, shown this once; any before them stop working. Having them is what turns two-step sign-in on, so
 *  nobody can be asked for a second step without a way back in. */
export const newCodes = rawMutation({
  args: {},
  handler: async (ctx): Promise<{ codes: string[] }> => {
    const me = await stepLogin(ctx);
    if (!(await hasStrong(ctx, me.userId))) throw new ConvexError("Set up an authenticator app or a passkey first.");
    await requireSecondStep(ctx);
    const r = await rowFor(ctx, me.userId), now = Date.now(), codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
    await ctx.db.patch(r._id, { codes: await Promise.all(codes.map((c) => recoveryHash(me.userId, cleanRecovery(c)!))), codesAt: now, codesKey: await keyTag(), codesKept: undefined, onAt: r.onAt ?? now, updatedAt: now });
    await tell(ctx, me.userId, r.onAt ? "made new recovery codes" : "turned on two-step sign-in");
    return { codes };
  },
});
/** "I've kept them." Until then the page goes on asking them to make a set: these may never have been seen (a closed tab). */
export const keptCodes = rawMutation({
  args: {},
  handler: async (ctx) => {
    const r = await loginRow(ctx, (await stepLogin(ctx)).userId);
    await requireSecondStep(ctx, 3_600_000);
    if (r?.codesAt) await ctx.db.patch(r._id, { codesKept: true, updatedAt: Date.now() });
    return null;
  },
});

/** Taking a way off needs a second step a moment ago, and never leaves someone who has to have one with none. Every other
 *  device is asked again. */
async function takeOff(ctx: MutationCtx, me: { userId: Id<"users">; root: Id<"authSessions"> }, left: boolean, did: string) {
  const r = await loginRow(ctx, me.userId), now = Date.now();
  if (!left) {
    const user = (await ctx.db.get(me.userId))!, from = requiredFrom();
    if (from !== null && from <= now && (await isStaff(ctx, user))) throw new ConvexError("You need at least one. Add another first, then take this one off.");
    if (r) await ctx.db.patch(r._id, { onAt: undefined, app: undefined, pending: undefined, codes: undefined, codesAt: undefined, codesKey: undefined, codesKept: undefined, updatedAt: now });
    await waitingIsIn(ctx, me.userId);
  }
  await closeDoors(ctx, me.userId, me.root);
  await tell(ctx, me.userId, left || !r?.onAt ? did : "turned off two-step sign-in");
}
export const removeApp = rawMutation({
  args: {},
  handler: async (ctx) => {
    const me = await stepLogin(ctx);
    await requireSecondStep(ctx);
    const r = await loginRow(ctx, me.userId);
    if (!r?.app) return null;
    await takeOff(ctx, me, (await strongKeys(ctx, me.userId)).length > 0, "took their authenticator app off");
    await ctx.db.patch(r._id, { app: undefined, pending: undefined });
    return null;
  },
});
export const removeKey = rawMutation({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const me = await stepLogin(ctx);
    await requireSecondStep(ctx);
    const h = await ctx.db.query("handBack").withIndex("by_user", (q) => q.eq("userId", me.userId)).first(), key = h?.passkeys.find((k) => k.id === id && k.proved);
    if (!h || !key) return null;
    const others = h.passkeys.some((k) => k.proved && k.id !== id);
    await takeOff(ctx, me, others || !!(await loginRow(ctx, me.userId))?.app, `took a passkey off (${key.device})`);
    await ctx.db.patch(h._id, { passkeys: h.passkeys.filter((k) => k.id !== id), updatedAt: Date.now() });
    return null;
  },
});
/** Off: only for someone who doesn't have to have it. Their passkeys stay (they also hand a phone back, and the bank asks). */
export const turnOff = rawMutation({
  args: {},
  handler: async (ctx) => {
    const me = await stepLogin(ctx);
    await requireSecondStep(ctx);
    if (!(await loginRow(ctx, me.userId))?.onAt) return null;
    await takeOff(ctx, me, false, "turned off two-step sign-in");
    return null;
  },
});

// ---------- the door ----------

/** The authenticator's 6-digit code, or a recovery code. A code works once: the app's is refused for the rest of its half
 *  minute, a recovery code is used up. Wrong ones are counted for the login, not the device; five in a row start a wait
 *  (their passkey still works). Answers instead of throwing, or the count would be undone with the rest. */
export const enter = rawMutation({
  args: { code: v.string() },
  handler: async (ctx, { code }): Promise<{ ok: true; left?: number } | { ok: false; left: number } | { ok: false; until: number } | { ok: false; form: true } | { ok: false; lost: true }> => {
    const me = await stepLogin(ctx), r = await loginRow(ctx, me.userId), now = Date.now();
    const digits = code.replace(/[\s-]/g, ""), recovery = cleanRecovery(code), isApp = /^\d{6}$/.test(digits);
    if (!isApp && !recovery) return { ok: false, form: true };
    if (!r?.app && !r?.codes?.length) return { ok: false, form: true }; // nothing here to check against
    if (r.waitUntil && r.waitUntil > now) return { ok: false, until: r.waitUntil };
    const clear = { fails: 0, waitUntil: undefined, updatedAt: now };
    if (isApp) {
      const key = r.app ? await unbox(r.app.box, me.userId) : null;
      if (r.app && !key) return { ok: false, lost: true }; // the site's secret was replaced: not their mistake, so not counted
      const at = key ? await totpMatch(key, digits, now, r.app!.last) : null;
      if (at !== null) {
        await ctx.db.patch(r._id, { ...clear, app: { at: r.app!.at, last: at, box: siteKeys().length > 1 ? await seal(key!, boxFor(me.userId), "step", siteKey()) : r.app!.box } }); // locked again with TWO_STEP_KEY, if it was from before the site had one
        await stepPassed(ctx, me, "app");
        return { ok: true };
      }
    } else {
      const tags = await Promise.all(siteKeys().map((k) => keyTag(k))), at = r.codesKey ? tags.indexOf(r.codesKey) : tags.length - 1; // no tag: made before there were any, with the sign-in key
      if (r.codes?.length && at < 0) return { ok: false, lost: true };
      const h = await recoveryHash(me.userId, recovery!, siteKeys()[Math.max(0, at)]);
      if (r.codes?.includes(h)) {
        const codes = r.codes.filter((c) => c !== h);
        await ctx.db.patch(r._id, { ...clear, codes });
        await stepPassed(ctx, me, "recovery");
        await tell(ctx, me.userId, `used a recovery code to sign in (${codes.length} left)`);
        return { ok: true, left: codes.length };
      }
    }
    await wrongTry(ctx, me.userId, "stepWrong"); // Settings › Security's history
    const fails = r.fails + 1;
    if (fails % TRIES) { await ctx.db.patch(r._id, { fails, updatedAt: now }); return { ok: false, left: TRIES - (fails % TRIES) }; }
    const until = now + (fails >= MANY ? LONG_WAIT_MS : WAIT_MS);
    await ctx.db.patch(r._id, { fails, waitUntil: until, updatedAt: now });
    await tell(ctx, me.userId, "entered five wrong codes in a row at sign-in");
    return { ok: false, until };
  },
});

// ---------- getting back in ----------

/** Every way to pass comes off, and every device is asked again. Two-step sign-in stays on: their next sign-in sets it up
 *  afresh, starting with a code to their email. */
async function clearLogin(ctx: MutationCtx, userId: Id<"users">) {
  const r = await loginRow(ctx, userId), now = Date.now();
  if (r) await ctx.db.patch(r._id, { app: undefined, pending: undefined, codes: undefined, codesAt: undefined, codesKey: undefined, codesKept: undefined, fails: 0, waitUntil: undefined, resetDue: undefined, resetHash: undefined, updatedAt: now });
  for (const h of await ctx.db.query("handBack").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.patch(h._id, { passkeys: h.passkeys.filter((k) => !k.proved), updatedAt: now });
  // A browser's alerts have no door of their own, and it may be the lost phone: they're turned on again when it's back in.
  for (const s of await ctx.db.query("pushSubs").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(s._id);
  await closeDoors(ctx, userId);
}

/** The owner, for someone on their team who lost everything. Only when this business is the only place they have: a login that
 *  opens somewhere else too isn't one owner's to reset (the admin's, below); the answer doesn't say that's why. */
export const resetMember = mutation({ whenReadOnly: true,
  args: { membershipId: v.id("memberships") },
  handler: async (ctx, { membershipId }) => {
    const me = await requireOwner(ctx);
    await freshStep(ctx);
    const m = await ctx.db.get(membershipId), mineBiz = (await placesOf(ctx, me.email)).filter((p) => p.role === "owner").map((p) => p.businessId as string);
    const here = (ctx as { scope?: { owner?: string | null } }).scope?.owner;
    if (!m || m.revokedAt || m.role !== "team" || !m.userId || m.businessId !== here || !mineBiz.includes(m.businessId)) throw new ConvexError("That person isn't on your team.");
    const u = await ctx.db.get(m.userId);
    if (!u?.email || (await placesOf(ctx, u.email)).some((p) => p._id !== m._id) || u.role === "admin") throw new ConvexError("This login can't be reset from here. Write to WP support, and we'll check it's them and reset it.");
    if (!(await hasStrong(ctx, u._id)) && !(await loginRow(ctx, u._id))) throw new ConvexError("They haven't set up two-step sign-in, so there's nothing to reset.");
    await clearLogin(ctx as unknown as MutationCtx, u._id);
    await tell(ctx as unknown as MutationCtx, u._id, "reset two-step sign-in", { by: { name: me.name, role: "Owner" } });
    return null;
  },
});

/** The admin page: one login's two-step sign-in, by its exact email. */
export const adminLook = rawQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    await requirePlatformAdmin(ctx);
    const u = await userBy(ctx, email);
    if (!u) return null;
    const r = await loginRow(ctx, u._id), places = await placesOf(ctx, u.email!);
    return { email: u.email!, name: (u.name as string | undefined) ?? null, owns: places.some((p) => p.role === "owner"), places: places.length, on: !!r?.onAt, app: !!r?.app, passkeys: (await strongKeys(ctx, u._id)).length, codes: r?.codes?.length ?? 0, resetDue: r?.resetDue ?? null };
  },
});
const userBy = async (ctx: QueryCtx | MutationCtx, email: string) => {
  const u = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email.trim().toLowerCase())).first();
  return u && u.role !== "guest" && u.role !== "admin" ? u : null; // the admin's own login: emergencyReset only
};
/** Reset it, a day from now. The person is emailed at once with a link that stops it, and signing in with a second step stops
 *  it too: someone who talked the admin into it has a day to be noticed. */
export const adminReset = rawMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }): Promise<{ due: number }> => {
    await requirePlatformAdmin(ctx);
    await freshStep(ctx);
    const u = await userBy(ctx, email);
    if (!u) throw new ConvexError("No login has that email.");
    if (!(await hasStrong(ctx, u._id))) throw new ConvexError("They have no second step set up, so there's nothing to reset.");
    const r = await rowFor(ctx, u._id), now = Date.now();
    if (r.resetDue) return { due: r.resetDue };
    const due = now + RESET_WAIT_MS;
    await ctx.db.patch(r._id, { resetDue: due, resetHash: undefined, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.twoStep.resetMail, { userId: u._id, due });
    await ctx.scheduler.runAt(due, internal.twoStep.runReset, { userId: u._id, due });
    await tell(ctx, u._id, "asked for a reset of two-step sign-in", { by: { name: "WP support", role: "WP" }, quiet: true });
    return { due };
  },
});
async function stop(ctx: MutationCtx, r: Doc<"twoStep">, by?: { name: string; role: string }) {
  await ctx.db.patch(r._id, { resetDue: undefined, resetHash: undefined, updatedAt: Date.now() });
  await tell(ctx, r.userId, "stopped the reset of two-step sign-in", by ? { by } : {});
}
export const adminStop = rawMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    await requirePlatformAdmin(ctx);
    const u = await userBy(ctx, email), r = u ? await loginRow(ctx, u._id) : null;
    if (r?.resetDue) await stop(ctx, r, { name: "WP support", role: "WP" });
    return null;
  },
});
/** "This wasn't me", on a device that's still in: someone with their inbox could have deleted the email about it. */
export const stopMine = rawMutation({
  args: {},
  handler: async (ctx) => {
    const me = await stepLogin(ctx), r = await loginRow(ctx, me.userId);
    if (await owedStep(ctx)) throw new ConvexError("Not allowed.");
    if (r?.resetDue) await stop(ctx, r);
    return null;
  },
});
/** The emailed link: "This wasn't me". No sign-in (they may be locked out); it can only ever stop a reset. */
export const stopReset = rawMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }): Promise<{ stopped: boolean }> => {
    if (!/^[a-f0-9]{64}$/.test(token)) return { stopped: false };
    const h = await sha256Hex(`two-step-reset:${token}`), r = await ctx.db.query("twoStep").withIndex("by_reset", (q) => q.eq("resetHash", h)).unique();
    if (!r?.resetDue) return { stopped: false };
    await stop(ctx, r);
    return { stopped: true };
  },
});
/** The link is made in the email's own job, so only its hash is ever stored. If the email can't go, neither does the reset. */
export const resetMail = internalAction({
  args: { userId: v.id("users"), due: v.number() },
  handler: async (ctx, a): Promise<void> => {
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
    const d: { to: string; name: string | null } | null = await ctx.runMutation(internal.twoStep.setReset, { ...a, hash: await sha256Hex(`two-step-reset:${token}`) });
    if (!d) return;
    try {
      const brand = await ctx.runQuery(internal.security.brand, {});
      const went = await deliverOnce(ctx, `two-step-reset:${a.userId}:${a.due}`, "two_step", d.to, stepResetMail(brand, { name: d.name, when: when(a.due), link: `${SITE()}/?keep=${token}` }), brand.replyTo, null);
      if (went === "held" || went === "off" || !gotIt(went)) await ctx.runMutation(internal.twoStep.setReset, { ...a, hash: null });
    } catch (e) { await ctx.runMutation(internal.twoStep.setReset, { ...a, hash: null }); throw e; }
  },
});
export const setReset = rawInternalMutation({
  args: { userId: v.id("users"), due: v.number(), hash: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const r = await loginRow(ctx, a.userId), u = await ctx.db.get(a.userId);
    if (!r || r.resetDue !== a.due || !u?.email) return null;
    await ctx.db.patch(r._id, a.hash ? { resetHash: a.hash } : { resetDue: undefined, resetHash: undefined });
    return { to: u.email, name: (u.name as string | undefined) ?? null };
  },
});
export const runReset = rawInternalMutation({
  args: { userId: v.id("users"), due: v.number() },
  handler: async (ctx, a) => {
    const r = await loginRow(ctx, a.userId);
    if (!r || r.resetDue !== a.due || Date.now() < a.due) return null; // stopped
    if (!r.resetHash) { await ctx.db.patch(r._id, { resetDue: undefined, updatedAt: Date.now() }); return null; } // its email never went, so neither does it; the admin can ask again
    await clearLogin(ctx, a.userId);
    await tell(ctx, a.userId, "reset two-step sign-in", { by: { name: "WP support", role: "WP" } });
    return null;
  },
});
/** The last way in, for whoever runs the site: the Convex dashboard › Functions › twoStep › emergencyReset. At once, any
 *  login, the admin's too. Being able to run it is already being able to read the whole database. */
export const emergencyReset = rawInternalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const u = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email.trim().toLowerCase())).first();
    if (!u) return "No login has that email.";
    await clearLogin(ctx, u._id);
    await tell(ctx, u._id, "reset two-step sign-in", { by: { name: "WP", role: "WP" } });
    return "Done. Their next sign-in sets it up again.";
  },
});
