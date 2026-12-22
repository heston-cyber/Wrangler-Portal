// Wrangler Portal, MT4 (Heston, Dec 22: "looks good"): how a new business gets in by itself.
//   Request an invite  a public form; the request waits on the admin page's Requests tab (platform.ts) for Heston.
//   Create account     a public page behind a switch that is off ("Invite only"). Email, name and password, then a code by
//                      email; the login and its business are made only once the code is typed (auth.ts "new-account").
//   Start a business   the same from the switcher, for someone who already has a login. Behind the same switch.
//
// These are about a person, not a business, so they use plain access and check everything here. What they tell a stranger
// never depends on whether an email has a login, an invite or a request (MT4-D4): the email itself says so.
import { v, ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { action as rawAction, internalAction as rawInternalAction, internalMutation as rawInternalMutation, internalQuery as rawInternalQuery, mutation as rawMutation, query as rawQuery } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { deliverOnce } from "./invoiceReminders";
import { FROM, SUPPORT, sendEmail, sixDigits } from "./lib/email";
import { sha256Hex } from "./lib/hash";
import { makeBusiness } from "./lib/invites";
import { platformBrand } from "./lib/mail";
import { accessRequestMail, haveLoginMail, newAccountCodeMail } from "./lib/mails";
import { isPlatformAdmin } from "./lib/owners";
import { goTo, placesOf } from "./lib/place";
import { LIMITS, bump, bumpDay } from "./lib/rate";
import { sessionBlocked } from "./lib/sessionLock";
import { PRODUCT_SITE, SITE } from "./lib/site";
import { TAKEN, takenName } from "./lib/taken";
import { TERMS } from "./lib/terms";
import { NOT_A_PERSON, isPerson, turnstileKeys } from "./lib/turnstile";

const EMAIL = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']{2,}$/;
const clean = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f<>{}]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const cleanEmail = (raw: string) => {
  const e = raw.trim().toLowerCase();
  if (e.length > 254 || !EMAIL.test(e)) throw new ConvexError("Enter a valid email.");
  return e;
};
/** The form's "What do you do?" (756:1152); anything else is typed. */
export const DOES = ["Freelance filmmaker", "YouTuber", "Editor", "Small agency", "Photographer"];
export const CODE_MINUTES = 10, CODE_TRIES = 5;
const DAY = 86_400_000;
export const TOO_MANY_CODES = "That's a lot of codes in one hour. Use the newest one we sent, or try again later.";
export const INVITE_ONLY = "WranglerPortal is invite only right now. You can request an invite.";
export const BUSY = "A lot of people are signing up right now. Try again in a little while.";
export const WRONG_CODE = "That code didn't match, or it's older than 10 minutes. Ask for a new one.";

const mode = async (ctx: QueryCtx | MutationCtx) => !!(await ctx.db.query("signupMode").withIndex("by_key", (q) => q.eq("key", "signup")).unique())?.open;

/** What the public pages need to know. The same for everyone. */
export const page = rawQuery({
  args: {},
  handler: async (ctx) => ({ open: await mode(ctx), siteKey: turnstileKeys()?.siteKey ?? null, terms: TERMS, from: (/<([^>]+)>/.exec(FROM())?.[1] ?? FROM()).trim(), home: PRODUCT_SITE() }),
});

// ---------- Request an invite ----------

/** The form. The answer is the same whoever asks and however often: "Thanks, we've got it." */
export const request = rawAction({
  args: { name: v.string(), email: v.string(), business: v.string(), does: v.optional(v.string()), website: v.optional(v.string()), about: v.optional(v.string()), from: v.optional(v.literal("demo")), bot: v.string() },
  handler: async (ctx, a): Promise<{ ok: true }> => {
    const email = cleanEmail(a.email), name = clean(a.name, 80), business = clean(a.business, 80);
    if (name.length < 2) throw new ConvexError("Type your name.");
    if (business.length < 2) throw new ConvexError("Type your business's name.");
    if (!(await isPerson(a.bot, "request"))) throw new ConvexError(NOT_A_PERSON);
    const does = clean(a.does ?? "", 60), website = clean(a.website ?? "", 200), about = clean(a.about ?? "", 1000);
    const id = await ctx.runMutation(internal.signup.saveRequest, { email, name, business, ...(does ? { does } : {}), ...(website ? { website } : {}), ...(about ? { about } : {}), from: a.from ?? "site" });
    if (id) await ctx.scheduler.runAfter(0, internal.signup.tellAdmin, { requestId: id });
    return { ok: true };
  },
});

/** One request per email. Asked again: one that waits takes the new words; a declined or invited one stays as it was
 *  answered. Returns the id only when it's new, so Heston gets one email for it. */
export const saveRequest = rawInternalMutation({
  args: { email: v.string(), name: v.string(), business: v.string(), does: v.optional(v.string()), website: v.optional(v.string()), about: v.optional(v.string()), from: v.union(v.literal("site"), v.literal("demo")) },
  handler: async (ctx, a) => {
    await bump(ctx, "accessRequest", "all");
    const old = await ctx.db.query("accessRequests").withIndex("by_email", (q) => q.eq("email", a.email)).first();
    if (!old) return await ctx.db.insert("accessRequests", { ...a, at: Date.now(), status: "new" });
    if (old.status === "new") await ctx.db.patch(old._id, { name: a.name, business: a.business, does: a.does, website: a.website, about: a.about });
    return null;
  },
});
export const requestRow = rawInternalQuery({ args: { requestId: v.id("accessRequests") }, handler: async (ctx, { requestId }) => await ctx.db.get(requestId) });
/** Email 57, to the platform's own address (D151), like Site watch's. */
export const tellAdmin = rawInternalAction({
  args: { requestId: v.id("accessRequests") },
  handler: async (ctx, { requestId }) => {
    const r = await ctx.runQuery(internal.signup.requestRow, { requestId });
    if (!r) return;
    await deliverOnce(ctx, `access-request:${requestId}`, "access_request", SUPPORT(), accessRequestMail(platformBrand(null), { name: r.name, business: r.business, does: r.does ?? null, email: r.email, website: r.website ?? null, about: r.about ?? null, link: `${SITE()}/admin?tab=requests` }), SUPPORT(), null);
  },
});

// ---------- Create account ----------

/** Step 1: the code goes out, or, for an email that already has a login, a note saying to sign in. The page can't tell. */
export const start = rawAction({
  args: { name: v.string(), email: v.string(), terms: v.optional(v.string()), bot: v.string() },
  handler: async (ctx, a): Promise<{ ok: true }> => {
    const email = cleanEmail(a.email), name = clean(a.name, 60);
    if (name.length < 2) throw new ConvexError("Type your name.");
    if (TERMS && a.terms !== TERMS.version) throw new ConvexError("Agree to the terms to continue.");
    if (!(await isPerson(a.bot, "create"))) throw new ConvexError(NOT_A_PERSON);
    const code = sixDigits();
    const r: { has: boolean } | { error: string } = await ctx.runMutation(internal.signup.begin, { email, name, codeHash: await sha256Hex(`new-account:${email}:${code}`), ...(TERMS ? { terms: TERMS.version } : {}) });
    if ("error" in r) throw new ConvexError(r.error);
    const b = platformBrand(null);
    const m = r.has ? haveLoginMail(b, { email, link: SITE(), resetLink: `${SITE()}/?reset=${encodeURIComponent(email)}` }) : newAccountCodeMail(b, { code, minutes: CODE_MINUTES });
    try { await sendEmail({ from: m.from, to: email, tag: "code", replyTo: SUPPORT(), subject: m.subject, text: m.text, html: m.html, business: null }, ctx); }
    catch (e) { console.error("create account email", String((e as Error).message).slice(0, 120)); throw new ConvexError("The email couldn't be sent. Try again in a minute."); }
    return { ok: true };
  },
});

export const begin = rawInternalMutation({
  args: { email: v.string(), name: v.string(), codeHash: v.string(), terms: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ has: boolean } | { error: string }> => {
    if (!(await mode(ctx))) return { error: INVITE_ONLY };
    // The ceilings count every try, for a new email or not, so what they say gives nothing away. Signing in and resetting a
    // password don't come through here: someone with a login is never held up by a rush of new ones.
    if (!(await room(ctx))) return { error: BUSY };
    if (!(await codeLeft(ctx, a.email))) return { error: TOO_MANY_CODES };
    await countCode(ctx, a.email);
    const users = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", a.email)).collect();
    const has = isPlatformAdmin(a.email) || users.some((u) => u.role !== "guest"); // a call-sheet guest's login has no password: it becomes the account
    const now = Date.now();
    for (const s of await ctx.db.query("signupStarts").withIndex("by_email", (q) => q.eq("email", a.email)).collect()) await ctx.db.delete(s._id);
    if (!has) await ctx.db.insert("signupStarts", { email: a.email, name: a.name, codeHash: a.codeHash, tries: 0, at: now, expiresAt: now + CODE_MINUTES * 60_000, ...(a.terms ? { terms: { version: a.terms, at: now } } : {}) });
    return { has };
  },
});

/** Step 2, from auth.ts's "new-account": the right code, once. Leaves an invite of their own, which making the login takes
 *  up (lib/invites.ts): the business and its owner are made in the same step, the way an invited one is. */
export const redeem = rawInternalMutation({
  args: { email: v.string(), code: v.string() },
  handler: async (ctx, a): Promise<{ name: string } | { error: string }> => {
    if (!(await mode(ctx))) return { error: INVITE_ONLY };
    const now = Date.now();
    const s = await ctx.db.query("signupStarts").withIndex("by_email", (q) => q.eq("email", a.email)).first();
    if (!s || s.expiresAt < now || s.tries >= CODE_TRIES) return { error: WRONG_CODE };
    if ((await sha256Hex(`new-account:${a.email}:${a.code}`)) !== s.codeHash) { await ctx.db.patch(s._id, { tries: s.tries + 1 }); return { error: WRONG_CODE }; }
    await ctx.db.delete(s._id);
    const open = (await ctx.db.query("businessInvites").withIndex("by_email", (q) => q.eq("email", a.email)).collect()).find((i) => !i.acceptedAt && !i.revokedAt && !i.declinedAt && i.expiresAt > now);
    if (open) await ctx.db.patch(open._id, { ...(s.terms ? { terms: s.terms } : {}) }); // Heston invited them too: that one is taken up, with its name
    else await ctx.db.insert("businessInvites", { email: a.email, business: takenName(s.name.split(" ")[0]) ? "My business" : `${s.name.split(" ")[0]}'s business`, self: true, createdAt: now, sentAt: now, expiresAt: now + CODE_MINUTES * 60_000, ...(s.terms ? { terms: s.terms } : {}) });
    return { name: s.name };
  },
});

// ---------- Start a business (the switcher) ----------

/** For someone signed in: another business of their own. This device moves to it, and its setup opens. */
export const startMine = rawMutation({
  args: { business: v.string(), terms: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const userId = await getAuthUserId(ctx), user = userId ? await ctx.db.get(userId) : null;
    if (!user?.email || (await sessionBlocked(ctx))) throw new ConvexError("Sign in first.");
    const email = user.email.toLowerCase();
    if (user.role === "guest" || user.role === "admin" || isPlatformAdmin(email) || !user.emailVerificationTime) throw new ConvexError("Not allowed.");
    if (!(await mode(ctx))) throw new ConvexError(INVITE_ONLY);
    if (TERMS && a.terms !== TERMS.version) throw new ConvexError("Agree to the terms to continue.");
    const business = clean(a.business, 80);
    if (business.length < 2) throw new ConvexError("Type the business's name.");
    if (takenName(business)) throw new ConvexError(TAKEN);
    await bumpDay(ctx, "newBusiness", user._id);
    const now = Date.now();
    const inviteId = await ctx.db.insert("businessInvites", { email, business, self: true, createdAt: now, sentAt: now, expiresAt: now + 60_000, ...(TERMS ? { terms: { version: TERMS.version, at: now } } : {}) });
    const businessId = await makeBusiness(ctx, (await ctx.db.get(inviteId))!, email, user, now);
    const places = await placesOf(ctx, email), next = places.find((m) => m.businessId === businessId && m.role === "owner")!;
    await goTo(ctx, user, places, next);
    return { here: next._id };
  },
});

// ---------- how many codes, how many new people ----------

const hourNow = () => Math.floor(Date.now() / 3_600_000);
const codeKey = (email: string) => `codes:${email}:${hourNow()}`;
/** MT4 step 2: 5 emailed codes an hour to one address, whichever page asks: signing in, resetting, creating an account. */
export async function codeLeft(ctx: QueryCtx | MutationCtx, email: string) {
  return ((await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", codeKey(email))).unique())?.count ?? 0) < LIMITS.codes;
}
const countCode = (ctx: MutationCtx, email: string) => bump(ctx, "codes", email);
/** The site-wide ceiling for new accounts: 60 an hour and 300 a day. */
async function room(ctx: MutationCtx) {
  try { await bump(ctx, "signupAll", "site"); await bumpDay(ctx, "signupAllDay", "site"); return true; } catch { return false; }
}
/** For auth.ts, before it makes a code that would replace the last one: is there one left for this address? A sign-in only
 *  gets a code while its email isn't confirmed yet, so nobody with a confirmed login is ever told no here. */
export const mayCode = rawInternalQuery({
  args: { email: v.string(), signingIn: v.boolean() },
  handler: async (ctx, { email, signingIn }) => {
    if (await codeLeft(ctx, email)) return true;
    if (!signingIn) return false;
    return !!(await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).first())?.emailVerificationTime;
  },
});
export const codeSent = rawInternalMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => { if (!(await codeLeft(ctx, email))) return false; await countCode(ctx, email); return true; },
});

/** Every day: declined requests older than 90 days, and sign-ups nobody finished. */
export const purge = rawInternalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const old = await ctx.db.query("accessRequests").withIndex("by_status_answered", (q) => q.eq("status", "declined").gt("answeredAt", 0).lt("answeredAt", now - 90 * DAY)).take(500);
    const left = await ctx.db.query("signupStarts").withIndex("by_at", (q) => q.lt("at", now - DAY)).take(500);
    for (const r of [...old, ...left]) await ctx.db.delete(r._id);
    return old.length + left.length;
  },
});
