import { sidesOf } from "./lib/roles";
import { acceptBusinessInvite, inviteFor } from "./lib/invites";
import { convexAuth } from "@convex-dev/auth/server";
import { Password } from "@convex-dev/auth/providers/Password";
import { Email } from "@convex-dev/auth/providers/Email";
import { ConvexCredentials } from "@convex-dev/auth/providers/ConvexCredentials";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ConvexError } from "convex/values";
import { brandFrom, platformBrand } from "./lib/mail";
import { resetMail, signInCodeMail } from "./lib/mails";
import { SUPPORT, sendEmail, sixDigits } from "./lib/email";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import { SITE_HOST } from "./lib/site";
import { allowedEmails } from "./lib/owners";
import { isDemoDeployment } from "./lib/demo";
import { ensureDefaultBusiness, ensureMembership, syncClientMemberships, syncTeamMembership, syncVendorMemberships } from "./lib/business";

// Owners: the emails in ALLOWED_EMAILS (comma-separated Convex env var). Everyone else needs an invite (C1, Oct 23).
/** Names a client may not use: the owners' names and email local parts ("heston"), lower-case. Security review, Oct 23. */
export const ownerNames = () => new Set([...allowedEmails().map((e) => e.split("@")[0]), ...(process.env.OWNER_NAMES || "Heston,Heston Hill,Wrangler,Wrangler Productions,Claude").split(",")].map((s) => s.trim().toLowerCase()).filter(Boolean));

export { allowedEmails };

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
      // Sign-in happens before we know which business it's for. Wrangler's own people get the portal's default business
      // (as before); anyone else gets WranglerPortal's name (Phase 7, decision 4).
      const who = await (ctx as ActionCtx | undefined)?.runQuery(internal.platform.codeBrand, { email }).catch(() => "platform" as const) ?? "platform"; // reviews (L7): unknown → the neutral name
      const b = who === "platform" ? platformBrand(null)
        : brandFrom({ name: "Wrangler Productions", legalName: "Hill Creative LLC", ownerName: "Heston Hill" }, { ownerEmail: "heston@wranglerproductions.com", logoUrl: null, isDefault: true });
      const m = kind === "verify" ? signInCodeMail(b, { code: token, minutes: CODE_MINUTES }) : resetMail(b, { code: token, minutes: CODE_MINUTES });
      await sendEmail({ from: m.from, to: email, tag: kind === "verify" ? "code" : "reset", replyTo: SUPPORT(), subject: m.subject, text: m.text, html: m.html }); // D151: replies reach the portal's support
    },
  });
}

const WranglerPassword = Password({
  profile(params) {
    const email = String(params.email ?? "").trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ConvexError("Enter a valid email.");
    const profile: Record<string, string> & { email: string } = { email };
    if (typeof params.name === "string" && params.name.trim()) profile.name = params.name.trim().slice(0, 60);
    return profile;
  },
  validatePasswordRequirements(password: string) {
    if (password.length < 10) throw new ConvexError("Use at least 10 characters.");
  },
  verify: codeByEmail("resend-verify", "verify"),
  reset: codeByEmail("resend-reset", "reset"),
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
export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [WranglerPassword, GuestCode, DemoLink, AppHandoff],
  signIn: { maxFailedAttempsPerHour: SIGN_IN_TRIES },
  callbacks: {
    // Fable review M-C (Dec 17): a sign-in that never says which device it is is still told to the owner or team member,
    // two minutes on (security.silentCheck; SILENT_AFTER_MS there); one that checks in by then is told as usual, by seenDevice.
    async beforeSessionCreation(genericCtx, { userId }) {
      const ctx = genericCtx as unknown as MutationCtx;
      // A failure here would refuse the sign-in (the library's rule): log it and let the sign-in go on (review L6).
      try { await ctx.scheduler.runAfter(120_000, internal.security.silentClaim, { userId: userId as Id<"users">, since: Date.now() }); }
      catch (e) { console.error("silent sign-in check not scheduled", String(e)); }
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
          const owner = check.kind === "owner" || check.kind === "business", invite = check.kind === "client" ? check.invite : null, vendor = check.kind === "vendor" ? check.vendor : null;
          await endSessions(ctx, uid);
          const accounts = await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", uid)).collect();
          await ctx.db.delete(uid); // first, so there's never a second row for this email
          const fresh = await ctx.db.insert("users", { email, role: owner ? "owner" : invite ? "client" : vendor ? "vendor" : "team", ...(cur.name ? { name: cur.name } : {}), emailVerificationTime: Date.now(), lastSignInAt: Date.now() });
          for (const a of accounts) await ctx.db.patch(a._id, { userId: fresh });
          // Anything an invite already tied to the guest row follows to the new one.
          for (const m of await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", uid)).collect()) await ctx.db.patch(m._id, { userId: fresh });
          for (const i of await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()) if (i.userId === uid) await ctx.db.patch(i._id, { userId: fresh });
          uid = fresh;
          if (invite && !invite.acceptedAt) await ctx.db.patch(invite._id, { acceptedAt: Date.now(), userId: uid });
          if (check.kind === "owner") await ensureMembership(ctx, (await ensureDefaultBusiness(ctx)).businessId, email, "owner", uid);
          if (check.kind === "business") await acceptBusinessInvite(ctx, email, uid);
        }
        const patch: Record<string, unknown> = { lastSignInAt: Date.now() };
        if (verified) patch.emailVerificationTime = Date.now();
        if (typeof args.profile.name === "string" && args.profile.name && !(uid && !allowedEmails().includes(email) && ownerNames().has(args.profile.name.trim().toLowerCase()))) patch.name = args.profile.name;
        await ctx.db.patch(uid, patch);
        if (!allowedEmails().includes(email)) {
          const u = await ctx.db.get(uid);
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
      const owner = check.kind === "owner", bizOwner = check.kind === "business";
      const invite = check.kind === "client" ? check.invite : null, vendor = check.kind === "vendor" ? check.vendor : null, team = check.kind === "team" ? check.invite : null;
      // Phase 5b step 4: a call-sheet guest who was invited since keeps one row per email: the password joins their guest
      // login, which becomes the full account once the email is proved (above), never before.
      const guestRow = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).collect()).find((u) => u.role === "guest");
      if (guestRow) return guestRow._id;
      const userId = await ctx.db.insert("users", {
        email, role: owner || bizOwner ? "owner" : invite ? "client" : vendor ? "vendor" : "team",
        name: (typeof args.profile.name === "string" && args.profile.name && !(!owner && ownerNames().has(args.profile.name.trim().toLowerCase())) ? args.profile.name : undefined) || invite?.name || vendor?.name || team?.name || undefined,
        emailVerificationTime: verified ? Date.now() : undefined, lastSignInAt: Date.now(),
      });
      if (invite) await ctx.db.patch(invite._id, { acceptedAt: Date.now(), userId });
      // Step 6: an owner (ALLOWED_EMAILS) belongs to the default business; a client to each business that invited them.
      if (owner) await ensureMembership(ctx, (await ensureDefaultBusiness(ctx)).businessId, email, "owner", userId);
      else if (bizOwner) { if (verified) await acceptBusinessInvite(ctx, email, userId); }
      else if (team) { if (verified) await syncTeamMembership(ctx, email, userId); }
      else { if (vendor) await syncVendorMemberships(ctx, email, userId); if (invite) await syncClientMemberships(ctx, email, userId); }
      return userId;
    },
  },
});
