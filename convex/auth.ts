import { sidesOf } from "./lib/roles";
import { placesOf } from "./lib/place";
import { acceptBusinessInvite, inviteFor } from "./lib/invites";
import { convexAuth, createAccount, retrieveAccount } from "@convex-dev/auth/server";
import { Password } from "@convex-dev/auth/providers/Password";
import { Email } from "@convex-dev/auth/providers/Email";
import { ConvexCredentials } from "@convex-dev/auth/providers/ConvexCredentials";
import { internal } from "./_generated/api";
import { silentStart } from "./lib/silent";
import { quietly, signedIn } from "./lib/signInLog";
import { loginRow, mustStep } from "./lib/twoStep";
import { clearDay } from "./lib/rate";
import type { Id } from "./_generated/dataModel";
import { ConvexError } from "convex/values";
import { platformBrand, type MailBrand } from "./lib/mail";
import { resetMail, signInCodeMail } from "./lib/mails";
import { SUPPORT, sendEmail, sixDigits } from "./lib/email";
import { action, type ActionCtx, type MutationCtx } from "./_generated/server";
import { SITE_HOST } from "./lib/site";
import { TOO_LONG, passwordCrypto, saysNo, tooLong } from "./lib/passwordKey";
import { isDemoDeployment } from "./lib/demo";
import { syncClientMemberships, syncTeamMembership, syncVendorMemberships } from "./lib/business";
import { TOO_MANY_CODES } from "./signup";

// Who may have an account: someone a business invited (as its owner, a client, a vendor or a team member), and the
// platform's admin (PLATFORM_ADMINS; MT1, Dec 21). Nobody is an owner for being on a list (C1, Oct 23; MT1).
export { ownerNames, reservedName } from "./lib/taken";
import { reservedName } from "./lib/taken";

const CODE_MINUTES = 10;

// A six-digit code by email, for proving an address at sign-up and for password resets.
function codeByEmail(id: string, kind: "verify" | "reset") {
  return Email({
    id,
    maxAge: CODE_MINUTES * 60,
    // Sent through Resend ourselves; Auth.js's own sender isn't used.
    apiKey: "unused",
    async generateVerificationToken() { return sixDigits(); },
    async sendVerificationRequest({ identifier: email, token }, ctx?: unknown) {
      // Sign-in happens before we know which business it's for: someone tied to exactly one business gets its look,
      // anyone else WranglerPortal's (Phase 7, decision 4; MT1: no business is the default one).
      const own: MailBrand | null = await (ctx as ActionCtx | undefined)?.runQuery(internal.platform.codeBrand, { email }).catch(() => null) ?? null; // reviews (L7): unknown → the neutral name
      const b = own ?? platformBrand(null);
      const m = kind === "verify" ? signInCodeMail(b, { code: token, minutes: CODE_MINUTES }) : resetMail(b, { code: token, minutes: CODE_MINUTES });
      await sendEmail({ from: m.from, to: email, tag: kind === "verify" ? "code" : "reset", replyTo: SUPPORT(), subject: m.subject, text: m.text, html: m.html, business: null }); // D151: replies reach the portal's support
    },
  });
}

/** What the page says for a wrong password, an email with no login, or too many tries (the same words for each). */
export const NO_MATCH = "That email and password don't match.";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LibraryPassword = Password({
  profile(params) {
    const email = String(params.email ?? "").trim().toLowerCase();
    if (!EMAIL.test(email)) throw new ConvexError("Enter a valid email.");
    const profile: Record<string, string> & { email: string } = { email };
    if (typeof params.name === "string" && params.name.trim()) profile.name = params.name.trim().slice(0, 60);
    return profile;
  },
  validatePasswordRequirements(password: string) {
    if (password.length < 10) throw new ConvexError("Use at least 10 characters.");
  },
  verify: codeByEmail("resend-verify", "verify"),
  reset: codeByEmail("resend-reset", "reset"),
  crypto: passwordCrypto, // lib/passwordKey.ts says why
});
// Dec 22: a "no" is said in words the page gets. Every other failure reaches it as "Server Error": ours, not a wrong password.
const library = (LibraryPassword as unknown as { options: Parameters<typeof ConvexCredentials>[0] }).options;
const WranglerPassword = ConvexCredentials({
  ...library,
  authorize: async (params, ctx) => {
    if (tooLong(params.password) || tooLong(params.newPassword)) throw new ConvexError(TOO_LONG);
    // MT4 step 2: at most 5 codes an hour to one address (signup.ts takeCode). This is the only door to a code: the library
    // also sends one when a "…-verification" comes without its code, which no page of ours does.
    if (/-verification$/.test(String(params.flow)) && typeof params.code !== "string") throw new Error("Could not verify code");
    const email = String(params.email ?? "").trim().toLowerCase(), run = ctx as unknown as ActionCtx;
    const take = async () => { if (!(await run.runMutation(internal.signup.takeCode, { email }))) throw new ConvexError(TOO_MANY_CODES); };
    if (params.flow === "reset" || params.flow === "signUp") await take();
    try {
      // A sign-in: the password first, so a wrong one says only that. Then, only if its email was never confirmed, a code.
      // (The library's own steps for a sign-in; done here so the account just read decides, not one read a moment before.)
      if (params.flow === "signIn" && typeof params.password === "string" && EMAIL.test(email)) {
        const { account, user } = await retrieveAccount(ctx as never, { provider: "password", account: { id: email, secret: params.password } });
        if ((account as { emailVerified?: string }).emailVerified) return { userId: user._id as Id<"users"> };
        await take();
      }
      const done = await library.authorize(params, ctx);
      if (params.flow === "reset-verification" && done) await quietly("a reset", () => run.runMutation(internal.signInLog.passwordReset, { userId: done.userId as Id<"users"> }));
      return done;
    }
    catch (e) {
      // The sign-up form checks the password of an email that has a login, too: a wrong one is a wrong one.
      if (params.flow === "signUp" && /already exists|TooManyFailedAttempts/.test(String((e as Error)?.message))) await quietly("a wrong password", () => run.runMutation(internal.signInLog.wrongPassword, { email }));
      const no = params.flow === "signIn" ? saysNo(e) : null;
      if (!no) throw e;
      // The library checks no password for an email with no login, or one that's resting: do the same work, so the answer
      // comes no sooner (and a slow server says the same thing for both).
      if (no !== "InvalidSecret") await passwordCrypto.hashSecret(String(params.password ?? "") || "x");
      await quietly("a wrong password", () => run.runMutation(internal.signInLog.wrongPassword, { email })); // the same work whether the email has a login or not
      throw new ConvexError(NO_MATCH);
    }
  },
});

// Phase 5b step 4 (D127): a call-sheet guest's light sign-in: the link's token and the 6-digit code emailed by
// guests.sendCode. guests.redeem checks both (and that the email has no login of its own, and the sheet is active) and
// returns the guest login; nothing here can reach an owner, client or vendor account.
const GuestCode = ConvexCredentials({
  id: "guest",
  authorize: async (credentials, ctx) => {
    const token = typeof credentials.token === "string" ? credentials.token : "";
    const code = typeof credentials.code === "string" ? credentials.code.replace(/\D/g, "") : "";
    const r: { userId: Id<"users"> } | { error: string } = await ctx.runMutation(internal.guests.redeem, { token, code });
    if ("error" in r) throw new ConvexError(r.error);
    return { userId: r.userId };
  },
});

// MT4 step 4 (Heston, Dec 22): Create account, step 2: the emailed code, with the name and password typed before it. Only
// signup.redeem says yes, and only while the platform admin has sign-up open. The login is made with its email already
// proved, and its business with it (createOrUpdateUser below, through the invite redeem leaves).
const NewAccount = ConvexCredentials({
  id: "new-account",
  authorize: async (credentials, ctx) => {
    const email = String(credentials.email ?? "").trim().toLowerCase(), password = String(credentials.password ?? "");
    if (password.length < 10) throw new ConvexError("Use at least 10 characters.");
    if (tooLong(password)) throw new ConvexError(TOO_LONG);
    const r: { name: string } | { error: string } = await ctx.runMutation(internal.signup.redeem, { email, code: String(credentials.code ?? "").replace(/\D/g, "").slice(0, 6), name: String(credentials.name ?? ""), ...(typeof credentials.terms === "string" ? { terms: credentials.terms } : {}) });
    if ("error" in r) throw new ConvexError(r.error);
    const { user } = await createAccount(ctx as never, { provider: "password", account: { id: email, secret: password }, profile: { email, name: r.name, emailVerified: true } as never });
    return { userId: user._id as Id<"users"> };
  },
});

// D212 (Dec 4): a demo link's sign-in, only on the demo deployment (DEMO_MODE): the link's token and a side (owner,
// client or vendor) give that side's login of the link's own copy of the sample business. No password: the copy is
// made up, and nothing in it can reach a real business or anyone outside (demo.ts). Refused everywhere else.
const DemoLink = ConvexCredentials({
  id: "demo",
  authorize: async (credentials, ctx) => {
    if (!isDemoDeployment()) throw new ConvexError("This link doesn't go anywhere.");
    const token = typeof credentials.token === "string" ? credentials.token : "";
    const side = credentials.side === "client" || credentials.side === "vendor" ? credentials.side : "owner";
    const c: { linkId: Id<"demoLinks">; hasCopy: boolean } | { error: string } = await ctx.runQuery(internal.demo.checkLink, { token });
    if ("error" in c) throw new ConvexError(c.error);
    if (!c.hasCopy) await ctx.runAction(internal.demo.makeCopy, { linkId: c.linkId });
    const r: { userId: Id<"users"> } | { error: string } = await ctx.runMutation(internal.demo.signInAs, { token, side });
    if ("error" in r) throw new ConvexError(r.error);
    return { userId: r.userId };
  },
});

// App build N2 (Dec 17): a portal page opened inside the iPhone or Mac app, signed in with the app's one-time code
// (appHandoff.ts: 60 seconds, spent on first use, the app's own session still signed in). redeem makes the page's own
// session, tied to the app's, for the same login; nothing here can reach another login.
const AppHandoff = ConvexCredentials({
  id: "app-handoff",
  authorize: async (credentials, ctx) => {
    const r: { userId: Id<"users">; sessionId: Id<"authSessions"> } | { error: string } = await ctx.runMutation(internal.appHandoff.redeem, { code: typeof credentials.code === "string" ? credentials.code : "" });
    if ("error" in r) throw new ConvexError(r.error);
    return { userId: r.userId, sessionId: r.sessionId }; // the page's session, already tied to the app's (Fable review M2)
  },
});

/** Every session of a login (a guest login becoming a full account starts again from its password). */
async function endSessions(ctx: MutationCtx, userId: Id<"users">) {
  for (const sess of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", userId)).collect()) {
    for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", sess._id)).collect()) await ctx.db.delete(t._id);
    await ctx.db.delete(sess._id);
  }
}

// D146 (Phase 5e step 2): wrong passwords and wrong codes are limited per account: 5 tries, then one more every 12 minutes
// (the library's own limit refills at 5 an hour); a right one clears it. The page shows "Too many tries" (security.signInLocked).
export const SIGN_IN_TRIES = 5;
/** Phase 7 (D134): the sign-up page shows "Invite expired" for this. */
export const EXPIRED_INVITE = "This invite has expired. Ask whoever invited you to send it again.";
export const { auth, signIn, store, isAuthenticated } = convexAuth({
  providers: [WranglerPassword, GuestCode, NewAccount, DemoLink, AppHandoff],
  signIn: { maxFailedAttempsPerHour: SIGN_IN_TRIES },
  callbacks: {
    // Fable review M-C (Dec 17): every sign-in is noted, so one that never says which device it is is still told
    // (lib/silent.ts).
    async beforeSessionCreation(genericCtx, { userId }) {
      const ctx = genericCtx as unknown as MutationCtx, id = userId as Id<"users">;
      await silentStart(ctx, id);
      await signedIn(ctx, id, async () => { const u = await ctx.db.get(id); return !!u && (await mustStep(ctx, u, await loginRow(ctx, id))); });
    },
    // Who may have an account: owners (the allow list) and invited clients. Decided here, on the server, for every
    // sign-up; the page can't get around it.
    async createOrUpdateUser(genericCtx, args) {
      const ctx = genericCtx as unknown as MutationCtx;
      const email = String(args.profile.email ?? "").toLowerCase();
      const verified = args.type === "verification" || args.profile.emailVerified === true;
      if (args.existingUserId) {
        let uid: Id<"users"> = args.existingUserId as Id<"users">;
        // 5e review (Nov 6): a right emailed code (a reset, or proving the email) ends "Too many tries" for the account, so
        // the new password signs in at once (the library only resets the password; its try counter kept the sign-in resting
        // up to an hour). "verification" is called only once the code has been checked; asking for a code is "email" and
        // changes nothing (tested: S6).
        if (args.type === "verification") {
          await clearDay(ctx, "secondStep", uid); // someone with only the old password may have used up the day's set-up codes
          for (const a of await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", uid).eq("provider", "password")).collect())
            for (const r of await ctx.db.query("authRateLimits").withIndex("identifier", (q) => q.eq("identifier", a._id)).collect()) await ctx.db.delete(r._id);
        }
        // Phase 5b step 4: a guest login that set a password (they were invited since). Until the email is proved it
        // stays a guest login, untouched; once proved, the account its invite says replaces it.
        // Review L4: as a NEW users row. The guest row and its sessions are deleted, and the password account is moved to
        // the new row (Convex Auth repoints it to the id returned here), so a guest token that's still unexpired names a
        // user that no longer exists: it is nobody everywhere, not the new account.
        const cur = await ctx.db.get(uid);
        if (cur?.role === "guest") {
          if (!verified) return uid;
          const check = await inviteFor(ctx, email); // Phase 7 (D134): invites last 14 days; business invites too
          if (!check.kind) throw new ConvexError(check.expired ? EXPIRED_INVITE : "This email hasn't been invited to WranglerPortal.");
          const admin = check.kind === "admin", owner = check.kind === "business" || check.kind === "owner", invite = check.kind === "client" ? check.invite : null, vendor = check.kind === "vendor" ? check.vendor : null;
          await endSessions(ctx, uid);
          const accounts = await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", uid)).collect();
          await ctx.db.delete(uid); // first, so there's never a second row for this email
          const fresh = await ctx.db.insert("users", { email, role: admin ? "admin" : owner ? "owner" : invite ? "client" : vendor ? "vendor" : "team", ...(cur.name ? { name: cur.name } : {}), emailVerificationTime: Date.now(), lastSignInAt: Date.now() });
          for (const a of accounts) await ctx.db.patch(a._id, { userId: fresh });
          // Anything an invite already tied to the guest row follows to the new one.
          for (const m of await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", uid)).collect()) await ctx.db.patch(m._id, { userId: fresh });
          for (const i of await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()) if (i.userId === uid) await ctx.db.patch(i._id, { userId: fresh });
          uid = fresh;
          if (invite && !invite.acceptedAt) await ctx.db.patch(invite._id, { acceptedAt: Date.now(), userId: uid });
          if (check.kind === "business") await acceptBusinessInvite(ctx, email, uid);
        }
        const patch: Record<string, unknown> = { lastSignInAt: Date.now() };
        if (verified) patch.emailVerificationTime = Date.now();
        // MT1: nobody takes one of the reserved names through the sign-up form (a name already on a login stays as it is).
        if (typeof args.profile.name === "string" && args.profile.name && !reservedName(args.profile.name)) patch.name = args.profile.name;
        await ctx.db.patch(uid, patch);
        {
          const u = await ctx.db.get(uid);
          // MT1: the platform admin's login joins no business (lib/access.ts platformAdminOf).
          if (u?.role === "admin") return uid;
          // MT3 (D3): a login that already has a business is asked before another is added (lib/joining.ts): nothing joins by
          // itself at a sign-in. The first time the email is confirmed, everything it was invited to joins, as before.
          const first = cur?.role === "guest" || !cur?.emailVerificationTime;
          if (!first && (await placesOf(ctx, email)).length) return uid;
          // Phase 5e: a team login joins its business once its email is proved (the code at sign-up), never before.
          if (u?.role === "team") { if (verified || u.emailVerificationTime) await syncTeamMembership(ctx, email, uid); return uid; }
          // Phase 7: an invited business's owner gets the business once the email is confirmed (made only once).
          if (u?.role === "owner") { if (verified || u.emailVerificationTime) await acceptBusinessInvite(ctx, email, uid); return uid; }
          // Nov 2: one login can be a client and a vendor; both kinds of membership stay in step.
          { // (an owner returned above)
            await syncVendorMemberships(ctx, email, uid); await syncClientMemberships(ctx, email, uid);
            // On a side with nothing left (every business took them off it) but work on the other: land on the other.
            const sides = await sidesOf(ctx, email);
            if (sides.length && !sides.includes(u?.role === "vendor" ? "vendor" : "client")) await ctx.db.patch(uid, { role: sides[0] });
          }
        }
        return uid;
      }
      // Phase 7 (D134): invites last 14 days; a business invite (Heston's) makes its owner. A vendor a business invited
      // to the vendor portal (Phase 3c step 4) and a team invite (Phase 5e) work as before; one login can be a client and
      // a vendor (Nov 2) and starts on the client side when there's a client invite too.
      const check = await inviteFor(ctx, email);
      if (!check.kind) throw new ConvexError(check.expired ? EXPIRED_INVITE : "This email hasn't been invited to WranglerPortal.");
      const admin = check.kind === "admin", bizOwner = check.kind === "business" || check.kind === "owner"; // MT1: "owner" = an owner membership
      const invite = check.kind === "client" ? check.invite : null, vendor = check.kind === "vendor" ? check.vendor : null, team = check.kind === "team" ? check.invite : null;
      // Phase 5b step 4: a call-sheet guest who was invited since keeps one row per email: the password joins their guest
      // login, which becomes the full account once the email is proved (above), never before.
      const guestRow = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).collect()).find((u) => u.role === "guest");
      if (guestRow && !verified) return guestRow._id;
      if (guestRow) { // MT4: Create account proves the email before the login is made: the guest login ends here (it only opens call sheets)
        await endSessions(ctx, guestRow._id);
        await ctx.db.delete(guestRow._id);
      }
      const was = guestRow?._id;
      const userId = await ctx.db.insert("users", {
        email, role: admin ? "admin" : bizOwner ? "owner" : invite ? "client" : vendor ? "vendor" : "team",
        name: (typeof args.profile.name === "string" && args.profile.name && !reservedName(args.profile.name) ? args.profile.name : undefined) || [invite?.name, vendor?.name, team?.name].find((n) => n && !reservedName(n)) || undefined,
        emailVerificationTime: verified ? Date.now() : undefined, lastSignInAt: Date.now(),
      });
      if (was) { // what was already tied to the guest login follows to this one, as above
        for (const m of await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", was)).collect()) await ctx.db.patch(m._id, { userId });
        for (const i of await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()) if (i.userId === was) await ctx.db.patch(i._id, { userId });
      }
      if (invite) await ctx.db.patch(invite._id, { acceptedAt: Date.now(), userId });
      // Step 6: a client belongs to each business that invited them; MT1: the platform admin to none.
      if (admin) { /* no business */ }
      else if (bizOwner) { if (verified) await acceptBusinessInvite(ctx, email, userId); }
      else if (team) { if (verified) await syncTeamMembership(ctx, email, userId); }
      else { if (vendor) await syncVendorMemberships(ctx, email, userId); if (invite) await syncClientMemberships(ctx, email, userId); }
      return userId;
    },
  },
});

/** Sign out: the library's own (its action does only this), after a line in Settings › Security's history. */
export const signOut = action({
  args: {},
  handler: async (ctx): Promise<void> => {
    await quietly("a sign-out", () => ctx.runMutation(internal.signInLog.leaving, {}));
    await ctx.runMutation(internal.auth.store, { args: { type: "signOut" } });
  },
});
