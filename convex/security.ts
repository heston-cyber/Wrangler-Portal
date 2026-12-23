// Phase 5e step 2 (Nov 5): Settings › Security for everyone who signs in (owner, team, clients, vendors; not call-sheet
// guests). Design Log › Phase 5e: Settings › Security 818:14727, Change password and Change email dialogs 842:10398 …,
// Sign-in › Too many tries 819:14019, emails 47, 50, 51; D145 (email and password, the code only at sign-up and reset),
// D146 (5 wrong tries), D158 (an email change moves the login and the person's contact rows, never signed documents),
// D159 (the owner may change theirs; MT1: the platform admin's email, PLATFORM_ADMINS, is Heston's to update).
import { action, internalAction, internalMutation, internalQuery, placeArg, query, mutation } from "./lib/functions";
import { endPage, endSessionFamily, familyOf } from "./lib/sessionLock";
import { action as rawAction, internalMutation as rawInternalMutation, mutation as rawMutation } from "./_generated/server";
import { v, ConvexError } from "convex/values";
import { getAuthSessionId, getAuthUserId, invalidateSessions, modifyAccountCredentials, retrieveAccount } from "@convex-dev/auth/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { platformAdminOf, viewerOf } from "./lib/access";
import { placeOf, placesOf } from "./lib/place";
import { sha256Hex } from "./lib/hash";
import { sixDigits } from "./lib/email";
import { bumpDay } from "./lib/rate";
import { SITE } from "./lib/site";
import { TZ } from "./lib/gcal";
import { mailBrandOf } from "./lib/mail";
import { emailChangedMail, newDeviceMail, newEmailCodeMail, passwordChangedMail } from "./lib/mails";
import { deliverOnce } from "./invoiceReminders";
import { isPlatformAdmin } from "./lib/owners";
import { SIGN_IN_TRIES } from "./auth";
import { audit } from "./lib/audit";
import { freshStep, owedBy } from "./lib/twoStep";
import { TOO_LONG, saysNo, tooLong } from "./lib/passwordKey";
import { ROLE_NAMES } from "./lib/perms";
import { SILENT_MAIL_GAP_MS } from "./lib/silent";
import { changed, named, pageSignedIn, quietly, signedOut } from "./lib/signInLog";
import { isIphoneApp, noteOpened } from "./lib/myApps";

type Ctx = QueryCtx | MutationCtx;
const CODE_MIN = 10;
const CODE_TRIES = 5;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const when = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const codeHash = (userId: string, code: string) => sha256Hex(`email-change:${userId}:${code}`);
/** A change whose email job hasn't made its code yet. No hash (64 hex characters) ever equals it. */
const NO_CODE = "pending";

/** The signed-in person (owner, team member, client, vendor or, MT1 review, the platform admin). A call-sheet guest or a
 *  removed team member is refused. */
export async function whoAmI(ctx: Ctx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new ConvexError("Sign in first.");
  const u = await ctx.db.get(userId);
  const email = (u?.email ?? "").toLowerCase();
  if (!u || !email || u.role === "guest") throw new ConvexError("Not allowed.");
  const v = await viewerOf(ctx);
  // MT1 review: the platform admin's login has its devices, password, sign-in alerts and device sign-out like any other.
  // MT4 review: someone whose business is paused still looks after their own login. No business comes with it (businessId is
  // null), so nothing of the paused one is read. The one thing that reaches it is an email change they finish: their own address
  // moves in its records too, with its Activity line, so they're still theirs when it's turned back on.
  const place = v.kind === "nobody" && v.paused ? (await placeOf(ctx, u)).place : null;
  const kind = v.kind !== "nobody" ? v.kind : place ? place.role : (await platformAdminOf(ctx)) ? "admin" as const : null;
  if (!kind) throw new ConvexError("Not allowed.");
  // The business an owner or team member acts for (their Activity line names it).
  const businessId = v.kind === "owner" || v.kind === "team" ? v.businessId : null;
  return { userId, email, name: (u.name as string | undefined) ?? null, kind, user: u, businessId };
}

// ---------- the page ----------

/** Settings › Security (or a client's and vendor's Account): the password row, the email row, and their signed-in devices. */
export const state = query({
  args: {},
  handler: async (ctx) => {
    const me = await whoAmI(ctx);
    const current = await getAuthSessionId(ctx);
    const fam = current ? await familyOf(ctx, current) : null; // in an app's page, the app's row is this device
    const rows = await ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", me.userId)).collect();
    const now = Date.now();
    type Device = { sessionId: Id<"authSessions">; label: string; lastSeen: number; current: boolean; family?: true; unnamed?: true };
    const devices: Device[] = [];
    // The caller's own family (the app and the pages it opened) is this device: no Sign out on its rows (Fable L-D).
    // From the app or a browser itself, its pages keep their Sign out (the server allows it; Fable re-check M-1).
    const mineFam = new Set<string>(fam?.isPage ? fam.members : []);
    // In a page, the app's row is "This device" only when the page has no row of its own (Fable review L3).
    const pageHasRow = !!current && rows.some((r) => r.sessionId === current);
    const live = async (id: Id<"authSessions">) => { const x = await ctx.db.get(id); return x && x.userId === me.userId && x.expirationTime >= now ? x : null; };
    const parentOf = new Map<string, Id<"authSessions">>();
    // Newest ties first (Fable re-check L-3).
    for (const h of await ctx.db.query("appHandoffs").withIndex("by_user", (q) => q.eq("userId", me.userId)).order("desc").take(2000)) if (h.childSessionId && !parentOf.has(h.childSessionId)) parentOf.set(h.childSessionId, h.parentSessionId);
    for (const r of rows.sort((a, b) => b.lastSeen - a.lastSeen)) {
      if (!(await live(r.sessionId))) continue; // signed out or expired (Fable L-B)
      const rp = parentOf.get(r.sessionId);
      if (rp && !(await live(rp))) continue; // a page whose app or browser has ended no longer answers (Fable re-check L-2)
      const isCurrent = r.sessionId === current || (!!fam?.isPage && !pageHasRow && r.sessionId === fam.root);
      devices.push({ sessionId: r.sessionId, label: r.label, lastSeen: r.lastSeen, current: isCurrent, ...(mineFam.has(r.sessionId) ? { family: true as const } : {}) });
    }
    // Fable review M1 (Dec 17): a sign-in that never said which device it is (a client that skips the check-in) is still
    // listed, so it can be seen and signed out. A page of an app that is listed is that app, not a device of its own.
    // Newest live sign-ins first, expired ones left out before the limit (Fable M-A); the login's page ties read once (L-C).
    const listed = new Set<string>(rows.map((r) => r.sessionId));
    const appRoots = new Set<string>(rows.filter((r) => r.app || r.deviceKey === `app:${r.sessionId}`).map((r) => r.sessionId));
    const LIMIT = 200;
    const sessions = await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", me.userId)).order("desc")
      .filter((q) => q.gte(q.field("expirationTime"), now)).take(LIMIT + 1);
    let more = sessions.length > LIMIT;
    for (const s of sessions.slice(0, LIMIT)) {
      if (listed.has(s._id)) continue;
      const parent = parentOf.get(s._id);
      if (parent) {
        if (appRoots.has(parent)) continue; // part of a listed app
        if (!(await live(parent))) continue; // a page whose app or browser has ended: it no longer answers (Fable L-B)
      }
      // A browser that has only just signed in checks in within moments: don't flash it as unknown.
      if (s._id === current && now - s._creationTime < 60_000) continue;
      devices.push({ sessionId: s._id, label: "A sign-in that didn't say which device", lastSeen: s._creationTime, current: s._id === current, unnamed: true, ...(mineFam.has(s._id) ? { family: true as const } : {}) });
    }
    if (devices.length > LIMIT) { devices.length = LIMIT; more = true; }
    const pending = await ctx.db.query("emailChanges").withIndex("by_user", (q) => q.eq("userId", me.userId)).unique();
    return {
      email: me.email, passwordChangedAt: me.user.passwordChangedAt ?? me.user._creationTime, devices, more,
      pending: pending && pending.until > Date.now() ? { newEmail: pending.newEmail, until: pending.until } : null,
    };
  },
});

// ---------- password ----------

/** Who's changing their password or email. A login with two-step sign-in gives its second step again first (freshStep). */
export const who = internalQuery({ args: {}, handler: async (ctx) => { const m = await whoAmI(ctx); await freshStep(ctx); return { userId: m.userId, email: m.email, name: m.name, kind: m.kind, businessId: m.businessId }; } });

/** Change password: the current one (wrong ones count toward the 5 tries), then a new one of 10+ characters. Other devices are signed out; email 51. */
// (rawAction, MT3: it's about their login, not a business. The sign-in library's own functions take no business either.)
export const changePassword = rawAction({
  args: { current: v.string(), next: v.string() },
  handler: async (ctx, { current, next }): Promise<{ ok: true } | { error: "short" | "wrong" | "locked" | "same" }> => {
    const me: { userId: Id<"users">; email: string; name: string | null; kind: string; businessId: Id<"businesses"> | null } = await ctx.runQuery(internal.security.who, {});
    if (next.length < 10) return { error: "short" };
    if (tooLong(next)) throw new ConvexError(TOO_LONG); // the sign-in page wouldn't take it
    if (next === current) return { error: "same" };
    try { await retrieveAccount(ctx, { provider: "password", account: { id: me.email, secret: current } }); }
    catch (e) { const no = saysNo(e); if (!no) throw e; await quietly("a wrong password", () => ctx.runMutation(internal.signInLog.wrongPassword, { email: me.email })); return { error: no === "TooManyFailedAttempts" ? "locked" : "wrong" }; }
    await modifyAccountCredentials(ctx, { provider: "password", account: { id: me.email, secret: next } });
    const sessionId = await getAuthSessionId(ctx);
    // Fable re-check L2: changed in a page the app opened, that page and the app stay signed in; every other device ends,
    // the app's other pages too (Fable M-B: a page opened by someone else must not survive the change; the app opens a
    // fresh page each time).
    const keep = sessionId ? await ctx.runQuery(internal.security.keepOnChange, { sessionId }) : [];
    await invalidateSessions(ctx, { userId: me.userId, except: keep });
    const at = Date.now();
    await ctx.runMutation(internal.security.passwordChanged, { userId: me.userId, at });
    if (me.businessId) await ctx.runMutation(internal.auditLog.log, { kind: "signin", text: "changed their password", where: "Settings › Security" });
    const brand = await ctx.runQuery(internal.security.brand, {});
    // The password is changed by now: an email that couldn't go out (a failed send is counted in Site watch) isn't the page's error.
    try { await deliverOnce(ctx, `password-changed:${me.userId}:${at}`, "password_changed", me.email, passwordChangedMail(brand, { name: me.name, when: when(at), resetLink: `${SITE()}/?reset=${encodeURIComponent(me.email)}` }), brand.replyTo, null); }
    catch (e) { console.error("password changed email", String((e as Error).message).slice(0, 160)); }
    return { ok: true };
  },
});
export const passwordChanged = internalMutation({
  args: { userId: v.id("users"), at: v.number() },
  handler: async (ctx, { userId, at }) => {
    await ctx.db.patch(userId, { passwordChangedAt: at });
    await changed(ctx, userId, "password");
    for (const r of await ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) if (!(await ctx.db.get(r.sessionId))) await ctx.db.delete(r._id);
  },
});
export const brand = internalQuery({ args: {}, handler: async (ctx) => mailBrandOf(ctx, null) });

// ---------- the sign-in page: Too many tries ----------

/**
 * Too many tries (D146): whether to show "Too many tries" after a failed sign-in. The page calls it once per failed try.
 * 5e review (Nov 6): it no longer reads the account's own counter, which only exists for an email with a login and so
 * told anyone which emails have one. It keeps its own count per email, for any email, with the library's arithmetic
 * (5 tries, one back every 12 minutes), so an email without a login answers exactly as one with a login would.
 * A raw save, with no place: it's about an email, and someone who just signed out of a business in this tab still has that
 * place, which the server would refuse, so the try went uncounted (seen on the preview, Dec 22).
 */
export const signInLocked = rawMutation({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const e = email.trim().toLowerCase();
    if (!EMAIL.test(e) || e.length > 200) return { locked: false as const };
    const key = `signInTries:${await sha256Hex(e)}`;
    const now = Date.now(), perMs = SIGN_IN_TRIES / 3_600_000;
    const row = await ctx.db.query("rateLimits").withIndex("by_key", (q) => q.eq("key", key)).unique();
    // count = tries left (before this one), hour = when the last one was counted (ms).
    const before = row ? Math.min(SIGN_IN_TRIES, row.count + (now - row.hour) * perMs) : SIGN_IN_TRIES;
    const left = Math.max(0, before - 1);
    if (row) await ctx.db.patch(row._id, { count: left, hour: now }); else await ctx.db.insert("rateLimits", { key, count: left, hour: now });
    if (left >= 1) return { locked: false as const };
    return { locked: true as const, minutes: Math.max(1, Math.ceil((1 - left) / perMs / 60_000)) };
  },
});

// ---------- email ----------

/** Change email, step 1: the current password first (5e review M6, Nov 6: a signed-in device left open can't move the
 *  login on its own; wrong ones count toward the same 5 tries as signing in), then a 6-digit code to the new address. */
export const startEmailChange = rawAction({
  args: { newEmail: v.string(), current: v.string() },
  handler: async (ctx, { newEmail, current }): Promise<{ ok: true; until: number } | { error: "wrong" | "locked" }> => {
    const me: { email: string } = await ctx.runQuery(internal.security.who, {});
    try { await retrieveAccount(ctx, { provider: "password", account: { id: me.email, secret: current } }); }
    catch (e) { const no = saysNo(e); if (!no) throw e; await quietly("a wrong password", () => ctx.runMutation(internal.signInLog.wrongPassword, { email: me.email })); return { error: no === "TooManyFailedAttempts" ? "locked" : "wrong" }; }
    return ctx.runMutation(internal.security.startEmailChangeCore, { newEmail });
  },
});
// rawInternalMutation, like confirmEmailChange below: a login isn't any one business's, and a client of two has no single
// business its code email could act for.
export const startEmailChangeCore = rawInternalMutation({
  args: { newEmail: v.string() },
  handler: async (ctx, { newEmail }) => {
    const me = await whoAmI(ctx);
    // The admin's address is the one in PLATFORM_ADMINS: a new one would be a login that isn't the admin.
    if (me.kind === "admin") throw new ConvexError("The platform admin's email is set in PLATFORM_ADMINS. Change it there, then sign up with the new one.");
    const e = newEmail.trim().toLowerCase();
    if (!EMAIL.test(e) || e.length > 200) throw new ConvexError("Enter a valid email.");
    if (e === me.email) throw new ConvexError("That's the email you use now.");
    if (await emailTaken(ctx, e)) throw new ConvexError("That email already has a portal login. Use another one.");
    await bumpDay(ctx, "emailChange", me.userId);
    const now = Date.now();
    const row = await ctx.db.query("emailChanges").withIndex("by_user", (q) => q.eq("userId", me.userId)).unique();
    // Nov 18 (Heston approved the read-back, 17:31): the code is no longer made here. A scheduled job's arguments stay in
    // Convex's job history, so the plain code sat there while it worked. The email job makes it (codeMail), stores only its
    // hash (setCode) and sends it. Until then the change has no code at all, so nothing can match it.
    const fields = { newEmail: e, codeHash: NO_CODE, tries: 0, sentAt: now, until: now + CODE_MIN * 60_000 };
    if (row) await ctx.db.patch(row._id, fields); else await ctx.db.insert("emailChanges", { userId: me.userId, ...fields });
    await ctx.scheduler.runAfter(0, internal.security.codeMail, { userId: me.userId, to: e, at: now });
    return { ok: true as const, until: fields.until };
  },
});

/** The email job's step: this change's code hash, only while it's still the change that job was made for (a newer request
 *  or a cancel wins). Returns whether to send. */
export const setCode = internalMutation({
  args: { userId: v.id("users"), to: v.string(), at: v.number(), codeHash: v.string() },
  handler: async (ctx, { userId, to, at, codeHash: hash }) => {
    const row = await ctx.db.query("emailChanges").withIndex("by_user", (q) => q.eq("userId", userId)).unique();
    if (!row || row.sentAt !== at || row.newEmail !== to || row.codeHash !== NO_CODE || row.until <= Date.now()) return false;
    await ctx.db.patch(row._id, { codeHash: hash });
    return true;
  },
});

async function emailTaken(ctx: Ctx, e: string) {
  if (isPlatformAdmin(e)) return true;
  if ((await ctx.db.query("users").withIndex("email", (q) => q.eq("email", e)).collect()).length) return true;
  return (await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", e)).collect()).some((m) => !m.revokedAt);
}

/** Change email, step 2: the code. Five wrong codes and the change is cancelled. On the right one the login moves (D158).
 *  rawMutation, like accountDeletion.deleteMine: it moves the person's records in every business they're in, which the
 *  guard would keep to one (MT1 re-review: a vendor's stayed under the old address, open to whoever held it).
 *  It only ever acts on the caller's own login, found from their sign-in. */
export const confirmEmailChange = rawMutation({
  args: { code: v.string() },
  handler: async (ctx, { code }): Promise<{ ok: true; email: string } | { error: "expired" | "wrong" | "tooMany" | "taken" }> => {
    const me = await whoAmI(ctx);
    await freshStep(ctx);
    const row = await ctx.db.query("emailChanges").withIndex("by_user", (q) => q.eq("userId", me.userId)).unique();
    const now = Date.now();
    if (!row || row.until <= now) { if (row) await ctx.db.delete(row._id); return { error: "expired" }; }
    if ((await codeHash(me.userId, code.replace(/\D/g, ""))) !== row.codeHash) {
      if (row.tries + 1 >= CODE_TRIES) { await ctx.db.delete(row._id); return { error: "tooMany" }; }
      await ctx.db.patch(row._id, { tries: row.tries + 1 });
      return { error: "wrong" };
    }
    await ctx.db.delete(row._id);
    const old = me.email, next = row.newEmail;
    if (await emailTaken(ctx, next)) return { error: "taken" };
    // The login: the user, its password account (the account id is the email) and its memberships, all in this transaction.
    // Dec 17: the old address is remembered with when it stopped being theirs, so deleting the account later finds rows
    // still under it, and only those made while it was theirs.
    const had = (await ctx.db.get(me.userId))?.pastEmails ?? [];
    const pastEmails = [...had, { email: old, from: had.reduce((m, p) => Math.max(m, p.until), 0), until: now }].slice(-10);
    await ctx.db.patch(me.userId, { email: next, pastEmails });
    for (const a of await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", me.userId).eq("provider", "password")).collect()) await ctx.db.patch(a._id, { providerAccountId: next });
    for (const m of await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", old)).collect()) await ctx.db.patch(m._id, { email: next });
    // 5e review M6: every other device is signed out (it signs in again with the new email).
    const here = await getAuthSessionId(ctx);
    const keep = new Set<string>(here ? [here, (await familyOf(ctx, here)).root] : []); // the caller and its app (Fable M-B)
    for (const sess of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", me.userId)).collect()) {
      if (keep.has(sess._id)) continue;
      for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", sess._id)).collect()) await ctx.db.delete(t._id);
      await ctx.db.delete(sess._id);
      for (const d of await ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", sess._id)).collect()) await ctx.db.delete(d._id);
    }
    // The person's rows in each business (trusted code: every business, not only the caller's), and email 50 to the old address.
    await moveContacts(ctx, old, next);
    await changed(ctx, me.userId, "email");
    if (me.businessId) await audit(ctx, { kind: "signin", text: `changed their sign-in email to ${next}`, where: "Settings › Security", businessId: me.businessId });
    // MT3: every other business they own or work in has the change in its own Activity too.
    for (const m of await placesOf(ctx, next)) {
      if ((m.role !== "owner" && m.role !== "team") || m.businessId === me.businessId) continue;
      await audit(ctx, { kind: "signin", text: `changed their sign-in email to ${next}`, where: "Settings › Security", businessId: m.businessId, by: { name: me.name ?? me.email, role: m.role === "owner" ? "Owner" : ROLE_NAMES[m.teamRole!] } });
    }
    await ctx.scheduler.runAfter(0, internal.security.changedMail, { userId: me.userId, old, next, at: now });
    return { ok: true, email: next };
  },
});

/** Cancel a change still waiting for its code. */
export const cancelEmailChange = rawMutation({
  args: placeArg, // (their login, not a business: taken and not used, so it works while theirs is paused)
  handler: async (ctx) => {
    const me = await whoAmI(ctx);
    const row = await ctx.db.query("emailChanges").withIndex("by_user", (q) => q.eq("userId", me.userId)).unique();
    if (row) await ctx.db.delete(row._id);
  },
});

/**
 * D158: the person's contact rows follow the new email in every business: client people, vendor records, share invites,
 * portal and team invites, and their email switches. Signed documents, audit trails, invoices and sent emails keep the
 * address they were made with. Part of confirmEmailChange's own transaction (MT1 re-review): as a job of its own, one that
 * failed, or a second change made before it ran, left the rows under an address the person no longer had.
 */
async function moveContacts(ctx: MutationCtx, old: string, next: string) {
  for (const t of ["clientPeople", "vendors", "shareMembers", "invites", "teamInvites", "emailPrefs", "businessInvites", "macDownloadPeople"] as const)
    for (const r of await ctx.db.query(t).withIndex("by_email", (q) => q.eq("email", old)).collect()) await ctx.db.patch(r._id, { email: next });
}

/** Email 47's code to the new address. The code is made here and lives only in this run and the email (Nov 18): the job's
 *  arguments, the job history and the database never hold it, only its hash. */
export const codeMail = internalAction({
  args: { userId: v.id("users"), to: v.string(), at: v.number() },
  handler: async (ctx, { userId, to, at }): Promise<void> => {
    const code = sixDigits();
    const send: boolean = await ctx.runMutation(internal.security.setCode, { userId, to, at, codeHash: await codeHash(userId, code) });
    // Replaced, cancelled or run out before this job stored its code: nothing is sent. (A replace or cancel that lands
    // between the line above and the send still lets this email go, but its code is already dead: the row it matched
    // is gone or has a newer request, so it answers "wrong" or "expired".)
    if (!send) return;
    const brand = await ctx.runQuery(internal.security.brand, {});
    await deliverOnce(ctx, `email-change-code:${userId}:${at}`, "code", to, newEmailCodeMail(brand, { code, minutes: CODE_MIN }), brand.replyTo, null);
  },
});
export const changedMail = internalAction({
  args: { userId: v.id("users"), old: v.string(), next: v.string(), at: v.number() },
  handler: async (ctx, { userId, old, next, at }): Promise<void> => {
    const brand = await ctx.runQuery(internal.security.brand, {});
    const name = await ctx.runQuery(internal.security.nameOf, { userId });
    await deliverOnce(ctx, `email-changed:${userId}:${at}`, "email_changed", old, emailChangedMail(brand, { name, when: when(at), old, next }), brand.replyTo, null);
  },
});
export const nameOf = internalQuery({ args: { userId: v.id("users") }, handler: async (ctx, { userId }) => ((await ctx.db.get(userId))?.name as string | undefined) ?? null });

// ---------- devices ----------

/** The page tells the server which browser this session is (once per session). A browser not seen before for an owner or a team member sends email 47. */
export const seenDevice = mutation({ whenReadOnly: true,
  // `app`: the iPhone or Mac app checking in from its own session (not a page it opened). Optional: older apps and the
  // website don't send it.
  args: { deviceKey: v.string(), label: v.string(), app: v.optional(v.boolean()) },
  handler: async (ctx, { deviceKey, label, app }) => {
    const me = await whoAmI(ctx);
    const sessionId = await getAuthSessionId(ctx);
    if (!sessionId || !/^[A-Za-z0-9_-]{16,64}$/.test(deviceKey)) return null;
    const lbl = label.replace(/\s+/g, " ").trim().slice(0, 60) || "A browser";
    const now = Date.now();
    const mine = await ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", me.userId)).collect();
    const here = mine.find((r) => r.sessionId === sessionId);
    if (app && isIphoneApp(lbl)) await noteOpened(ctx, me.userId, "iphone", undefined, now); // Settings › Downloads (Dec 23)
    // The login has been seen on a device, for good (re-check M-B: stamped on every check-in, not only a new row's).
    // Its sign-in's silent row is cleared only by the check-in that lists the session (below): a later page load would
    // otherwise clear an older sign-in's row once this one's is gone (re-check N1). A listed session isn't told (L3).
    if (!me.user.seenDeviceAt && mine.length > 0) await ctx.db.patch(me.userId, { seenDeviceAt: now });
    if (here) {
      const patch: { lastSeen?: number; app?: true | undefined; label?: string; deviceKey?: string } = {};
      if (now - here.lastSeen > 60_000) patch.lastSeen = now;
      // A row already made as a browser's is never turned into the app's afterwards (Fable M-B: with a copied device key
      // that hid the pages it opened). The app says so on its first check-in.
      // A page checked in first and named the row after its browser: the app's own name and key take its place, once
      // (Fable review L2: the phone is then known when it signs in again).
      if (app && here.deviceKey === `app:${sessionId}`) Object.assign(patch, { label: lbl, deviceKey, app: true });
      // A browser whose page checked in before it did: it says it isn't the app, so its row is a browser's again and its
      // pages are announced (Fable re-check L-1). The apps always send the flag.
      else if (!app && here.deviceKey === `app:${sessionId}`) Object.assign(patch, { label: lbl, deviceKey, app: undefined });
      if (Object.keys(patch).length) await ctx.db.patch(here._id, patch);
      await named(ctx, sessionId, { label: patch.label, businessId: me.businessId });
      return null;
    }
    // Dec 17 (app thread's Mac test; Fable review): each page the iPhone or Mac app opens is a new web session with a
    // fresh browser. The app and its pages are one device, kept on one row anchored on the app's own session (key
    // "app:<session>", which no browser can send: the key check above refuses ":"). The first page to check in records
    // it, with the one "new sign-in" email and Activity line; later pages only refresh it. A "root" that already has an
    // ordinary browser row isn't really an app, so its pages are announced as devices of their own, as before.
    // Dec 17 (Mac test N7-T3): the app checks itself in when it opens (app: true), with its own key and name, before any
    // page does. That row is the app's too: its pages only refresh it.
    const fam = await familyOf(ctx, sessionId);
    if (fam.isPage) {
      const appKey = `app:${fam.root}`;
      const rootRow = mine.find((r) => r.sessionId === fam.root);
      if (rootRow && (rootRow.deviceKey === appKey || rootRow.app)) { if (now - rootRow.lastSeen > 60_000) await ctx.db.patch(rootRow._id, { lastSeen: now }); await named(ctx, fam.root, { businessId: me.businessId }); return null; }
      if (!rootRow) {
        await clearSilent(ctx, me.userId, sessionId);
        await ctx.db.insert("sessionDevices", { userId: me.userId, sessionId: fam.root, deviceKey: appKey, label: lbl, firstSeen: now, lastSeen: now, app: true });
        const seen = mine.length > 0 || !!me.user.seenDeviceAt;
        if (!me.user.seenDeviceAt) await ctx.db.patch(me.userId, { seenDeviceAt: now });
        await named(ctx, fam.root, { label: lbl, isNew: seen, businessId: me.businessId });
        await ctx.scheduler.runAfter(0, internal.signInLog.countOne, { sessionId: fam.root });
        if (seen && me.businessId) await audit(ctx, { kind: "signin", text: `signed in from a new device (${lbl})`, where: "Settings › Security" });
        if (seen && (me.kind === "owner" || me.kind === "team" || me.kind === "admin")) {
          await ctx.scheduler.runAfter(0, internal.security.deviceMail, { userId: me.userId, to: me.email, name: me.name, device: lbl, at: now });
        }
        return null;
      }
    }
    // A browser that keeps no storage has no key of its own to recognise it by (Fable review L4): never "known".
    const known = !deviceKey.startsWith("nostorage") && mine.some((r) => r.deviceKey === deviceKey);
    // Seen on a device before, for good (review M3): signing the listed devices out doesn't make the next one "first".
    const seenBefore = mine.length > 0 || !!me.user.seenDeviceAt;
    if (!me.user.seenDeviceAt) await ctx.db.patch(me.userId, { seenDeviceAt: now });
    // Rows of signed-out sessions are kept only to recognise a device when it signs in again: the new row now does that
    // for this key, so older ones go, and so do signed-out rows with no key worth keeping (apps thread, Dec 17).
    for (const r of mine) if ((r.deviceKey === deviceKey || r.deviceKey.startsWith("nostorage") || r.deviceKey.startsWith("app:")) && !(await ctx.db.get(r.sessionId))) await ctx.db.delete(r._id);
    await clearSilent(ctx, me.userId, sessionId); // this session said which device it is: not a silent sign-in (M-C)
    await ctx.db.insert("sessionDevices", { userId: me.userId, sessionId, deviceKey, label: lbl, firstSeen: now, lastSeen: now, ...(app && !fam.isPage ? { app: true } : {}) });
    if (fam.isPage) await pageSignedIn(ctx, me.userId, sessionId, now);
    await named(ctx, sessionId, { label: lbl, isNew: !known && seenBefore, businessId: me.businessId });
    await ctx.scheduler.runAfter(0, internal.signInLog.countOne, { sessionId }); // MT5 step 5: only counted
    if (!known && seenBefore && me.businessId) await audit(ctx, { kind: "signin", text: `signed in from a new device (${lbl})`, where: "Settings › Security" });
    if (!known && seenBefore && (me.kind === "owner" || me.kind === "team" || me.kind === "admin")) await ctx.scheduler.runAfter(0, internal.security.deviceMail, { userId: me.userId, to: me.email, name: me.name, device: lbl, at: now });
    return null;
  },
});
// ---------- a sign-in that never says which device it is (Fable review M-C, Dec 17) ----------
// Email 47 and the Activity line come from the browser checking in (seenDevice). A sign-in that skips that is still told.
// Each sign-in writes a row as it happens (silentStart: auth.ts beforeSessionCreation; appHandoff.redeem for pages), and
// its session's first check-in clears it (clearSilent). Two minutes on, silentClaim tells a row that is still there,
// whether its session is still signed in or already ended (re-check M-A). Scheduled as a mutation, so a failed run is
// tried again; one mail a run.
export const SILENT_DEVICE = "One that didn't say which device it is";
/** Whether a login is staff (owns a business or works on a team), decided the way viewerOf decides it (re-check H1: an
 *  owner's membership may carry only the email), and where its Activity line goes. MT3: that line belongs to the business
 *  the sign-in starts in, and only when they are staff there; no other business of theirs hears of it. */
async function staffScope(ctx: MutationCtx, u: Doc<"users">) {
  if (u.role === "guest" || u.role === "admin") return null;
  const { places, place } = await placeOf(ctx, u);
  const isStaff = (m: { role: string } | null) => m?.role === "owner" || m?.role === "team";
  if (!places.some(isStaff)) return null;
  return { line: place && isStaff(place) ? { businessId: place.businessId, role: place.role === "owner" ? "Owner" : ROLE_NAMES[place.teamRole!] } : null };
}
/** The session said which device it is: its sign-in's row is cleared. The row is the newest made before the session
 *  (the sign-in writes it moments earlier, in the same transaction); rows are matched by creation order, not by clock
 *  (re-check L1). Rows older than a few minutes are gone (silentClaim), so an old session finds nothing to clear. */
async function clearSilent(ctx: MutationCtx, userId: Id<"users">, sessionId: Id<"authSessions">) {
  const s = await ctx.db.get(sessionId);
  if (!s) return;
  const r = await ctx.db.query("silentSignins").withIndex("by_user", (q) => q.eq("userId", userId).lte("_creationTime", s._creationTime)).order("desc").first();
  if (r && !r.cleared && !r.told) await ctx.db.patch(r._id, { cleared: true, sessionId });
}
export const silentClaim = internalMutation({
  args: { rowId: v.id("silentSignins") },
  handler: async (ctx, { rowId }): Promise<null> => {
    const r = await ctx.db.get(rowId);
    if (!r) return null;
    // At two-step sign-in's door the page can't say which device it is yet, and a first set-up takes longer than this: look
    // again for up to an hour. One that never gets past it is told then, since that's someone with the right password.
    // Someone asked for a step they've had before is told on after ten minutes.
    if (!r.cleared && !r.told && Date.now() - r._creationTime < 3_600_000) {
      const s = await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", r.userId).gte("_creationTime", r._creationTime)).first();
      const owed = s ? await owedBy(ctx, r.userId, s._id) : null;
      if (owed === "setup" || (owed === "ask" && Date.now() - r._creationTime < 10 * 60_000)) { await ctx.scheduler.runAfter(10 * 60_000, internal.security.silentClaim, { rowId }); return null; }
    }
    if (!r.cleared && !r.told) await tellSilent(ctx, r);
    // Re-check L4/N4: a row lasts only until its own two-minute check.
    await ctx.db.delete(r._id);
    return null;
  },
});
/** Writes the Activity line and (once per mail gap) the email for a sign-in that never said which device it is. */
async function tellSilent(ctx: MutationCtx, r: Doc<"silentSignins">): Promise<boolean> {
  const userId = r.userId;
  const u = await ctx.db.get(userId);
  if (!u || !u.email) return false;
  const scope = await staffScope(ctx, u); // re-check M1: decided as viewerOf decides, not by users.role
  // MT1 review: the platform admin is told too (email only: it has no business's Activity).
  const admin = !scope && u.role === "admin" && isPlatformAdmin(u.email.toLowerCase());
  if (!scope && !admin) return false; // clients, vendors, guests, removed team members: no email 47 either
  const rows = await ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
  if (!u.seenDeviceAt && rows.length === 0) return false; // a first-ever sign-in isn't news (as in seenDevice)
  // Its session: the first one made after the row and before the next sign-in's row (creation order, re-check L1).
  const next = await ctx.db.query("silentSignins").withIndex("by_user", (q) => q.eq("userId", userId).gt("_creationTime", r._creationTime)).first();
  const hi = Math.min(r._creationTime + 5_000, next ? next._creationTime : Infinity);
  const sess = (await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", userId).gte("_creationTime", r._creationTime).lt("_creationTime", hi)).take(1))[0];
  if (sess && rows.some((x) => x.sessionId === sess._id)) return false; // it is listed after all (re-check L3)
  if (sess && r.page) {
    const f = await familyOf(ctx, sess._id);
    if (f.isPage && rows.some((x) => x.sessionId === f.root && (x.app || x.deviceKey === `app:${f.root}`))) return false;
  }
  if (r.page && !sess) return false; // a page that ended is its app's business
  if (r.page && sess) await pageSignedIn(ctx, userId, sess._id, r.since);
  const now = Date.now();
  const ended = !sess || sess.expirationTime < now;
  const email = u.email.toLowerCase();
  const who = (u.name as string | undefined) || (email.split("@")[0] ? email[0].toUpperCase() + email.split("@")[0].slice(1) : "Someone");
  if (scope?.line) await ctx.db.insert("auditLog", { at: r.since, kind: "signin", who, role: scope.line.role, text: ended ? "signed in and out from a device that didn't say which it is" : "signed in from a device that didn't say which it is", where: "Settings › Security", userId, device: SILENT_DEVICE, businessId: scope.line.businessId });
  // Re-check L2/N3: at most one email per ten minutes, counted from the last email sent (a fixed window, so a stream of
  // sign-ins still mails every ten minutes). A live one is always mailed after an "already ended" one. Each sign-in
  // keeps its Activity line.
  const last = u.silentMail;
  if (last && now - last.at < SILENT_MAIL_GAP_MS && (last.ended === false || ended)) return true;
  await ctx.db.patch(userId, { silentMail: { at: now, ended } });
  await ctx.scheduler.runAfter(0, internal.security.silentMail, { userId, to: u.email, name: (u.name as string | undefined) ?? null, at: r.since, ended, key: `silent-signin:${r._id}` });
  return true;
}
export const silentMail = internalAction({
  args: { userId: v.id("users"), to: v.string(), name: v.union(v.string(), v.null()), at: v.number(), ended: v.boolean(), key: v.string() },
  handler: async (ctx, a): Promise<void> => {
    const brand = await ctx.runQuery(internal.security.brand, {});
    await deliverOnce(ctx, a.key, "new_device", a.to, newDeviceMail(brand, { name: a.name, when: when(a.at), device: SILENT_DEVICE, silent: a.ended ? "ended" : "live" }), brand.replyTo, null);
  },
});
export const deviceMail = internalAction({
  args: { userId: v.id("users"), to: v.string(), name: v.union(v.string(), v.null()), device: v.string(), at: v.number() },
  handler: async (ctx, a): Promise<void> => {
    const brand = await ctx.runQuery(internal.security.brand, {});
    await deliverOnce(ctx, `new-device:${a.userId}:${a.at}`, "new_device", a.to, newDeviceMail(brand, { name: a.name, when: when(a.at), device: a.device }), brand.replyTo, null);
  },
});

/** Sign one of your own devices out (not the one you're on: that's Sign out). */
export const signOutDevice = rawMutation({
  args: { sessionId: v.id("authSessions"), ...placeArg }, // (as cancelEmailChange)
  handler: async (ctx, { sessionId }) => {
    const me = await whoAmI(ctx);
    const row = await ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).unique();
    const sess = await ctx.db.get(sessionId);
    // A device on the list, or (Fable review M1) a sign-in of this login that never said which device it is.
    if (row ? row.userId !== me.userId : !sess || sess.userId !== me.userId) throw new ConvexError("That device isn't yours.");
    const mineNow = await getAuthSessionId(ctx);
    const target = await familyOf(ctx, sessionId);
    if (sessionId === mineNow) throw new ConvexError("Use Sign out for this device.");
    // A page this device opened can be signed out on its own (Fable review L3). The rest of this device's family (the app
    // from one of its pages, or another of its pages) is this device: signing it out would end the caller with it.
    const own = mineNow ? await familyOf(ctx, mineNow) : null;
    const myPage = target.isPage && target.root === mineNow;
    if (!myPage && own?.members.includes(sessionId)) throw new ConvexError("Use Sign out for this device.");
    await signedOut(ctx, sessionId, "device");
    if (target.isPage) {
      // A page with a row of its own is a device of its own (another browser's page): end only it, never the session that
      // opened it (Fable review L3).
      if (sess && sess.userId === me.userId) await endPage(ctx, sessionId);
    } else if (sess && sess.userId === me.userId) {
      // App build N2 (Fable review H2): the app's session takes the pages it opened with it.
      await endSessionFamily(ctx, sessionId);
    }
    if (!me.user.seenDeviceAt) await ctx.db.patch(me.userId, { seenDeviceAt: Date.now() }); // re-check M-B
    if (row && (await ctx.db.get(row._id))) await ctx.db.delete(row._id);
    // Review M3: signing another device out is worth a line, so it can't go unseen.
    if (me.businessId) await audit(ctx, { kind: "signin", text: `signed out a device (${row?.label ?? "one that didn't say which it is"})`, where: "Settings › Security", businessId: me.businessId });
    return { ok: true as const };
  },
});

/** What a password or email change keeps signed in: the caller's session and, in a page, the app that opened it. */
export const keepOnChange = internalQuery({
  args: { sessionId: v.id("authSessions") },
  handler: async (ctx, { sessionId }) => [...new Set([sessionId, (await familyOf(ctx, sessionId)).root])],
});
/** The caller's session and the app family it belongs to (the app's own session and the pages it opened). */
export const familyMembers = internalQuery({
  args: { sessionId: v.id("authSessions") },
  handler: async (ctx, { sessionId }) => (await familyOf(ctx, sessionId)).members,
});
