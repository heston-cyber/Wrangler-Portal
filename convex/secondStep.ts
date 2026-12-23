// The second step's own functions (lib/secondStep.ts says what one is). Two ways here: Face ID, Touch ID or the device's
// passcode (a passkey, checked in passkeys.ts), and a 6-digit code to the login's own email, made like the one for an email
// change (security.ts): inside the email's job, so only its hash is ever stored. 10 minutes, 5 tries, 10 codes a day.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation as rawMutation } from "./_generated/server";
import { deliverOnce } from "./invoiceReminders";
import { sixDigits } from "./lib/email";
import { internalAction, internalMutation, internalQuery, placeArg, query, mutation } from "./lib/functions";
import { sha256Hex } from "./lib/hash";
import { secondStepMail } from "./lib/mails";
import { bumpDay } from "./lib/rate";
import { hasStrong, loginRow, mayChange, siteKeys, strongKeys } from "./lib/twoStep";
import { STEP_MS, passedAt, stepLogin, stepPassed, stepRow } from "./lib/secondStep";

const CODE_MIN = 10, CODE_TRIES = 5, GAP_MS = 30_000, CHALLENGE_MS = 5 * 60_000;
const NO_CODE = "pending"; // the email's job hasn't made it yet; no hash equals this
const hashOf = async (rowId: string, code: string) => sha256Hex(`second-step:${await sha256Hex(siteKeys()[0] ?? "")}:${rowId}:${code}`);

/** What the page needs to ask for it: passed a moment ago (and until when that counts), and what they have set up to pass it with. */
export const state = query({
  args: {},
  handler: async (ctx) => {
    const me = await stepLogin(ctx), r = await stepRow(ctx, me);
    const login = await loginRow(ctx, me.userId), at = passedAt(r);
    return { passed: !!at, until: at ? at + STEP_MS : null, proved: await mayChange(ctx, me), passkey: (await strongKeys(ctx, me.userId)).length > 0, app: !!login?.app, codes: !!login?.codes?.length, email: me.email };
  },
});

/** Email the code. (rawMutation: it's about their login, so its email belongs to no business's log. The page sends its place
 *  with every save; here it changes nothing.) */
export const sendCode = rawMutation({
  args: placeArg,
  handler: async (ctx) => {
    const me = await stepLogin(ctx), r = await stepRow(ctx, me), now = Date.now();
    // Only for the very first way to pass: after that the inbox alone must never be enough (lib/twoStep.ts mayChange).
    if (await hasStrong(ctx, me.userId)) throw new ConvexError("Use your authenticator app, a passkey or a recovery code. An emailed code only works before you've set one up.");
    if (r?.sentAt && now - r.sentAt < GAP_MS) throw new ConvexError("A code is on its way. Give it half a minute, then ask again.");
    await bumpDay(ctx, "secondStep", me.userId);
    const fresh = { codeHash: NO_CODE, codeUntil: now + CODE_MIN * 60_000, sentAt: now, tries: 0, updatedAt: now };
    const rowId = r?._id ?? (await ctx.db.insert("secondSteps", { userId: me.userId, sessionId: me.root, ...fresh }));
    if (r) await ctx.db.patch(r._id, fresh);
    await ctx.scheduler.runAfter(0, internal.secondStep.codeMail, { rowId, at: now });
    return { until: fresh.codeUntil };
  },
});
/** The email's job: stores the hash, if this is still the code that was asked for, and says where to send it. */
export const setCode = internalMutation({
  args: { rowId: v.id("secondSteps"), at: v.number(), codeHash: v.string() },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.rowId);
    if (!r || r.sentAt !== a.at || r.codeHash !== NO_CODE || (r.codeUntil ?? 0) <= Date.now()) return null;
    const to = (await ctx.db.get(r.userId))?.email;
    if (!to) return null;
    await ctx.db.patch(r._id, { codeHash: a.codeHash });
    return to;
  },
});
export const codeMail = internalAction({
  args: { rowId: v.id("secondSteps"), at: v.number() },
  handler: async (ctx, { rowId, at }): Promise<void> => {
    const code = sixDigits(), to: string | null = await ctx.runMutation(internal.secondStep.setCode, { rowId, at, codeHash: await hashOf(rowId, code) });
    if (!to) return;
    const brand = await ctx.runQuery(internal.security.brand, {});
    await deliverOnce(ctx, `second-step:${rowId}:${at}`, "code", to, secondStepMail(brand, { code, minutes: CODE_MIN }), brand.replyTo, null);
  },
});
export const checkCode = mutation({ whenReadOnly: true,
  args: { code: v.string() },
  handler: async (ctx, { code }): Promise<{ ok: true } | { error: "expired" | "wrong" | "tooMany" }> => {
    const me = await stepLogin(ctx), r = await stepRow(ctx, me);
    if (!r?.codeHash || (r.codeUntil ?? 0) <= Date.now()) return { error: "expired" };
    if ((await hashOf(r._id, code.replace(/\D/g, ""))) !== r.codeHash) {
      const tries = r.tries + 1;
      await ctx.db.patch(r._id, tries >= CODE_TRIES ? { codeHash: undefined, codeUntil: undefined, tries: 0 } : { tries });
      return { error: tries >= CODE_TRIES ? "tooMany" : "wrong" };
    }
    // A stronger one still standing isn't traded for this.
    if (passedAt(r)) await ctx.db.patch(r._id, { codeHash: undefined, codeUntil: undefined, tries: 0 });
    else await stepPassed(ctx, me, "email");
    return { ok: true };
  },
});

// ---------- for passkeys.ts (its Node actions run these with the caller's sign-in) ----------

/** Only passkeys added by someone who had just proved who they were (handBack.addPasskey). */
export const keys = internalQuery({
  args: {},
  handler: async (ctx) => {
    const me = await stepLogin(ctx), r = await ctx.db.query("handBack").withIndex("by_user", (q) => q.eq("userId", me.userId)).first();
    return (r?.passkeys ?? []).filter((k) => k.proved).map((k) => ({ id: k.id, publicKey: k.publicKey, counter: k.counter, transports: k.transports }));
  },
});
export const saveChallenge = internalMutation({
  args: { value: v.string() },
  handler: async (ctx, { value }) => {
    const me = await stepLogin(ctx), r = await stepRow(ctx, me), now = Date.now(), challenge = { value, at: now };
    if (r) await ctx.db.patch(r._id, { challenge, updatedAt: now }); else await ctx.db.insert("secondSteps", { userId: me.userId, sessionId: me.root, tries: 0, challenge, updatedAt: now });
    return null;
  },
});
/** Used once: it's cleared as it's read. */
export const takeChallenge = internalMutation({
  args: {},
  handler: async (ctx) => {
    const r = await stepRow(ctx, await stepLogin(ctx)), c = r?.challenge;
    if (r) await ctx.db.patch(r._id, { challenge: undefined });
    return c && Date.now() - c.at < CHALLENGE_MS ? c.value : null;
  },
});
export const byPasskey = internalMutation({
  args: { id: v.string(), counter: v.number() },
  handler: async (ctx, a) => {
    const me = await stepLogin(ctx), r = await ctx.db.query("handBack").withIndex("by_user", (q) => q.eq("userId", me.userId)).first();
    if (!r?.passkeys.some((k) => k.id === a.id && k.proved)) throw new ConvexError("Not allowed."); // taken off meanwhile
    await ctx.db.patch(r._id, { passkeys: r.passkeys.map((k) => (k.id === a.id ? { ...k, counter: a.counter } : k)), updatedAt: Date.now() });
    await stepPassed(ctx, me, "passkey");
    return null;
  },
});

/** Daily: rows nobody has touched for a day are no use to anyone. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const old = await ctx.db.query("secondSteps").withIndex("by_updated", (q) => q.lt("updatedAt", Date.now() - 86_400_000)).take(500);
    for (const r of old) await ctx.db.delete(r._id);
    // A sign-in lasts 30 days at most (auth.ts), so an older door belongs to one that has ended.
    for (const d of await ctx.db.query("stepDoors").withIndex("by_at", (q) => q.lt("at", Date.now() - 31 * 86_400_000)).take(500)) await ctx.db.delete(d._id);
    return old.length;
  },
});
