// Q2 (Heston, Nov 17, "go with your suggestions"): handing the phone back after a release signed in person asks for the
// owner: Face ID or the phone's passcode (a passkey, passkeys.ts) or their 4-digit PIN. Hand over locks this sign-in
// (lib/sessionLock.ts; viewerOf answers nothing for it, in any tab) until one of them unlocks it. Five wrong PINs sign
// the session out (the owner signs in again with their password). Review H1: the lock stays as a "signed out" mark, and
// a session whose row is gone answers nothing (lib/sessionLock.ts), so the phone can't come back as the owner on its
// still-valid token. Review L5: the PIN's hash is keyed with a server secret that isn't in exports.
import { getAuthSessionId, getAuthUserId } from "@convex-dev/auth/server";
import { internalMutation, internalQuery, query, mutation } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireOwner, viewerOf } from "./lib/access";
import { endSessionFamily, familyOf, lockOf } from "./lib/sessionLock";
import { STEP_NEEDED, stepLogin, stepPassed } from "./lib/secondStep";
import { signedOut } from "./lib/signInLog";
import { freshStep, hasStrong, mayChange } from "./lib/twoStep";
import { audit } from "./lib/audit";
import { randomToken, sha256Hex } from "./lib/hash";

type Ctx = QueryCtx | MutationCtx;
export const PIN_TRIES = 5;
const CHALLENGE_MS = 5 * 60_000;
const pepper = () => process.env.HANDBACK_PEPPER || process.env.JWT_PRIVATE_KEY || "";
const pinHash = async (salt: string, pin: string) => sha256Hex(`wp-handback:${await sha256Hex(pepper())}:${salt}:${pin}`);
/** Second review L2: a tag of the secret the PIN was saved with; a different secret now means the PIN must be set again. */
const pinKey = async () => (await sha256Hex(`wp-handback-key:${pepper()}`)).slice(0, 12);
const pinUsable = async (r: Doc<"handBack"> | null) => !!r?.pinHash && r.pinKey === (await pinKey());
const rowOf = (ctx: Ctx, userId: Id<"users">) => ctx.db.query("handBack").withIndex("by_user", (q) => q.eq("userId", userId)).first();

/** The owner's hand-back setup: is there a PIN, and how many passkeys (never the PIN or keys themselves). */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireOwner(ctx);
    const r = await rowOf(ctx, me.userId);
    return { pin: await pinUsable(r), passkeys: (r?.passkeys ?? []).map((k) => ({ id: k.id, device: k.device, at: k.at })) };
  },
});

/** Set (or change) the 4-digit PIN. */
export const setPin = mutation({ whenReadOnly: true,
  args: { pin: v.string() },
  handler: async (ctx, { pin }) => {
    const me = await requireOwner(ctx);
    await freshStep(ctx); // whoever sets it can later take back a phone handed to them
    if (!/^\d{4}$/.test(pin)) throw new ConvexError("The PIN is 4 digits.");
    const salt = randomToken(16);
    const hash = await pinHash(salt, pin);
    const r = await rowOf(ctx, me.userId);
    const key = await pinKey();
    if (r) await ctx.db.patch(r._id, { pinSalt: salt, pinHash: hash, pinKey: key, updatedAt: Date.now() });
    else await ctx.db.insert("handBack", { userId: me.userId, pinSalt: salt, pinHash: hash, pinKey: key, passkeys: [], updatedAt: Date.now() });
    return null;
  },
});

/** Take a passkey off (a lost phone). */
export const removePasskey = mutation({ whenReadOnly: true,
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const me = await requireOwner(ctx);
    const r = await rowOf(ctx, me.userId);
    if (r?.passkeys.some((k) => k.id === id && k.proved)) throw new ConvexError("That one also confirms it's you. Take it off in Settings › Security."); // twoStep.removeKey asks for a second step first
    if (r) await ctx.db.patch(r._id, { passkeys: r.passkeys.filter((k) => k.id !== id), updatedAt: Date.now() });
    return null;
  },
});

/** Called by releases.handOver: lock this sign-in. A PIN must be set first, so the owner can always get back in. */
export async function lockForRelease(ctx: MutationCtx, userId: Id<"users">, releaseId: Id<"releases">) {
  const here = await getAuthSessionId(ctx);
  if (!here) throw new ConvexError("Sign in first.");
  // Fable re-check M-A/M-B: handed over in a page the app opened, the lock goes on the app's own session, so it covers the
  // app, its alerts and every page, and doesn't fall off when that page ends or the sweep clears ended sessions.
  const sessionId = (await familyOf(ctx, here)).root;
  const r = await rowOf(ctx, userId);
  if (!(await pinUsable(r))) throw new ConvexError("Set your hand-back PIN first.");
  for (const old of await ctx.db.query("sessionLocks").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).collect()) await ctx.db.delete(old._id);
  // Dec 22: a second step passed on this sign-in doesn't wait behind the PIN.
  for (const s of await ctx.db.query("secondSteps").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).collect()) await ctx.db.delete(s._id);
  await ctx.db.insert("sessionLocks", { sessionId, userId, releaseId, tries: 0, at: Date.now() });
}

/** Hand back with the PIN. Wrong: tries left; the fifth wrong one signs this session out. */
export const unlockWithPin = mutation({ whenReadOnly: true,
  args: { pin: v.string() },
  handler: async (ctx, { pin }): Promise<{ ok: true } | { ok: false; left: number } | { ok: false; signedOut: true } | { ok: false; reset: true }> => {
    const lock = await liveLock(ctx);
    const r = await rowOf(ctx, lock.userId);
    // The server's secret changed since the PIN was saved: it can't be checked, so no try is spent (Face ID, or sign out).
    if (!(await pinUsable(r))) return { ok: false, reset: true };
    if (r?.pinHash && r.pinSalt && /^\d{4}$/.test(pin) && (await pinHash(r.pinSalt, pin)) === r.pinHash) {
      await ctx.db.delete(lock._id);
      return { ok: true };
    }
    const tries = lock.tries + 1;
    if (tries >= PIN_TRIES) { await signOutLocked(ctx, lock); return { ok: false, signedOut: true }; }
    await ctx.db.patch(lock._id, { tries });
    return { ok: false, left: PIN_TRIES - tries };
  },
});

/** The caller's own lock, still handed over (not one already signed out). */
async function liveLock(ctx: Ctx) {
  const lock = await lockOf(ctx);
  if (!lock || lock.signedOut || lock.userId !== (await getAuthUserId(ctx))) throw new ConvexError("Not allowed.");
  return lock;
}

/** Too many wrong tries: this session (only) is signed out; its lock stays, marked, until the token can't be used. */
async function signOutLocked(ctx: MutationCtx, lock: Doc<"sessionLocks">) {
  await ctx.db.patch(lock._id, { signedOut: true, signedOutAt: Date.now(), tries: PIN_TRIES, challenge: undefined });
  // App build N2 (Fable review H2): a phone's app and every page it opened sign out together.
  await signedOut(ctx, lock.sessionId, "pins");
  await endSessionFamily(ctx, lock.sessionId);
}

// ---------- for passkeys.ts (its Node actions run these with the caller's sign-in) ----------

/** Who may add a passkey: the owner (it hands a phone back), and any login that just proved who they are (Dec 22: it's their
 *  second step, lib/secondStep.ts). `step`: it's being set up to be one, so without that proof it isn't added at all, rather
 *  than added as one that only hands a phone back. */
async function mayAdd(ctx: Ctx, step?: boolean) {
  const me = await stepLogin(ctx), proved = await mayChange(ctx, me);
  if (step && !proved) throw new ConvexError(STEP_NEEDED);
  if (!proved) { await requireOwner(ctx); await freshStep(ctx); } // it hands a phone back, as the PIN does (setPin)
  return { ...me, proved };
}
/** Adding a passkey: the person (unlocked), their name for the device prompt, and the keys this device mustn't add again. One
 *  that only hands the phone back isn't among those when this one will count: the device swaps it for the new one, which
 *  does both. */
export const forRegister = internalQuery({
  args: { step: v.optional(v.boolean()) },
  handler: async (ctx, { step }) => {
    const me = await mayAdd(ctx, step);
    const r = await rowOf(ctx, me.userId);
    return { userId: me.userId, email: me.email, name: me.name, have: (r?.passkeys ?? []).filter((k) => !me.proved || k.proved).map((k) => ({ id: k.id, transports: k.transports })) };
  },
});
export const saveChallenge = internalMutation({
  args: { value: v.string(), step: v.optional(v.boolean()) },
  handler: async (ctx, { value, step }) => {
    const me = await mayAdd(ctx, step), challenge = { value, at: Date.now(), ...(step ? { step } : {}) };
    const r = await rowOf(ctx, me.userId);
    if (r) await ctx.db.patch(r._id, { challenge, updatedAt: Date.now() });
    else await ctx.db.insert("handBack", { userId: me.userId, passkeys: [], challenge, updatedAt: Date.now() });
    return null;
  },
});
/** The waiting challenge, used once (it's cleared as it's read). */
export const takeChallenge = internalMutation({
  args: {},
  handler: async (ctx) => {
    const c = (await rowOf(ctx, (await stepLogin(ctx)).userId))?.challenge;
    const me = await mayAdd(ctx, c?.step); // step: says so when the proof ran out while the device was asking
    const r = await rowOf(ctx, me.userId);
    if (r) await ctx.db.patch(r._id, { challenge: undefined });
    return c && Date.now() - c.at < CHALLENGE_MS ? c.value : null;
  },
});
export const addPasskey = internalMutation({
  args: { id: v.string(), publicKey: v.string(), counter: v.number(), transports: v.optional(v.array(v.string())), device: v.string() },
  handler: async (ctx, a) => {
    const me = await mayAdd(ctx);
    const r = await rowOf(ctx, me.userId);
    // Dec 22: added right after an emailed code (or a passkey that counts), it counts as a second step from now on, and this
    // was one if it's their first. A later one isn't: it needed a pass already, and mustn't make that last longer. Any other
    // only hands a phone back, as before: whoever is at an open computer could have added it, so it can't take the place of
    // one already here either.
    if (r?.passkeys.some((k) => k.id === a.id)) throw new ConvexError("That passkey is set up already.");
    const first = !(await hasStrong(ctx, me.userId));
    const key = { ...(me.proved ? { proved: true } : {}), id: a.id, publicKey: a.publicKey, counter: a.counter, ...(a.transports ? { transports: a.transports.slice(0, 8) } : {}), device: a.device.slice(0, 40), at: Date.now() };
    if (!r) await ctx.db.insert("handBack", { userId: me.userId, passkeys: [key], updatedAt: Date.now() });
    else { if (r.passkeys.length >= 10) throw new ConvexError("Up to 10 passkeys."); await ctx.db.patch(r._id, { passkeys: [...r.passkeys, key], updatedAt: Date.now() }); }
    if (me.proved) {
      if (first) await stepPassed(ctx, me, "passkey");
      await ctx.scheduler.runAfter(0, internal.twoStep.changedMail, { userId: me.userId, did: `added a passkey (${key.device})`, at: key.at });
      const v = await viewerOf(ctx);
      if (v.kind === "owner" || v.kind === "team") await audit(ctx, { kind: "signin", text: `set up Face ID or a passkey on their ${key.device}`, where: "Settings › Security" });
    }
    return null;
  },
});

/** Unlocking with a passkey: the locked session's keys and a fresh challenge kept on the lock. */
export const lockKeys = internalQuery({
  args: {},
  handler: async (ctx) => {
    const lock = await liveLock(ctx);
    const r = await rowOf(ctx, lock.userId);
    return (r?.passkeys ?? []).map((k) => ({ id: k.id, publicKey: k.publicKey, counter: k.counter, transports: k.transports }));
  },
});
export const lockChallenge = internalMutation({
  args: { value: v.string() },
  handler: async (ctx, { value }) => {
    const lock = await liveLock(ctx);
    await ctx.db.patch(lock._id, { challenge: { value, at: Date.now() } });
    return null;
  },
});
export const takeLockChallenge = internalMutation({
  args: {},
  handler: async (ctx) => {
    const lock = await liveLock(ctx);
    const c = lock.challenge;
    await ctx.db.patch(lock._id, { challenge: undefined });
    return c && Date.now() - c.at < CHALLENGE_MS ? c.value : null;
  },
});
/** A passkey checked out: unlock, and keep its signature counter. */
export const unlockedByPasskey = internalMutation({
  args: { id: v.string(), counter: v.number() },
  handler: async (ctx, a) => {
    const lock = await liveLock(ctx);
    const r = await rowOf(ctx, lock.userId);
    if (!r?.passkeys.some((k) => k.id === a.id)) throw new ConvexError("Not allowed.");
    await ctx.db.patch(r._id, { passkeys: r.passkeys.map((k) => (k.id === a.id ? { ...k, counter: a.counter } : k)), updatedAt: Date.now() });
    await ctx.db.delete(lock._id);
    return null;
  },
});

/** Sign this handed-over phone out instead of unlocking it (the owner signs in again with their password). Nothing of
 *  the business is shown or changed, so the signer gains nothing by it. */
export const signOutHere = mutation({ whenReadOnly: true,
  args: {},
  handler: async (ctx) => { await signOutLocked(ctx, await liveLock(ctx)); return null; },
});

/** Review L3: every 6 hours, marks and locks whose session has ended and whose token can no longer be used are cleared. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = Date.now() - 3 * 3_600_000; // tokens live an hour; a margin
    let n = 0;
    for (const l of await ctx.db.query("sessionLocks").collect()) if ((l.signedOutAt ?? l.at) < old && !(await ctx.db.get(l.sessionId))) { await ctx.db.delete(l._id); n++; }
    return n;
  },
});
