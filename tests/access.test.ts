// Client side C1 (Oct 23): the access matrix. Every public function the site has is called as nobody, as a
// stranger with an account, and as an invited client. All of them must be refused, except the few that are meant
// to answer (listed in OPEN / SIGNED_IN below). The list of functions is read from the generated API, so a new
// function can't slip through without being classified here.
import { convexTest } from "convex-test";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const modules = import.meta.glob("../convex/**/*.ts");

beforeAll(async () => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.DROPBOX_APP_KEY = "test-key";
  process.env.DROPBOX_APP_SECRET = "test-secret";
  process.env.BUNNY_STREAM_LIBRARY_ID = "785477";
  process.env.BUNNY_STREAM_API_KEY = "bunny-test";
  process.env.RESEND_API_KEY = "re_test";
  process.env.SITE_URL = "https://review.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://handsome-hummingbird-11.convex.site";
  // Convex Auth mints a JWT once a code is accepted; a throwaway RSA pair made here, never a real key.
  const { generateKeyPairSync } = await import("node:crypto");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.JWT_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const jwk = pair.publicKey.export({ format: "jwk" });
  process.env.JWKS = JSON.stringify({ keys: [{ use: "sig", alg: "RS256", ...jwk }] });
});
afterEach(() => vi.unstubAllGlobals());

// Functions anyone may call, and why.
const OPEN: Record<string, string> = {
  "users.me": "returns the caller's own identity, or null",
  "switcher.mine": "MT3: the caller's own businesses and the invites waiting for their own email; null for anyone signed out, a guest, the admin or a handed-over phone (tested in mt3Switcher.test.ts)",
  "phase0.saveRun":"lab test log: append-only, capped, holds no client data",
  "shares.open": "a share link: answers by the share's own gate (off/expired/passcode/invited), tested in shares.test.ts",
  "shares.touch": "records an open on a share link: same gate; a missing token records nothing",
  "shares.unlock": "the passcode box on a share link: rate-limited; a missing token answers 'missing'",
  "clients.canSignUp": "the sign-up page's pre-check: says only whether an email is invited",
  "prefs.mine": "the owner's display settings: the video page asks whoever is looking; anyone but the owner gets {}",
  // Phase 2 Part B step 3: the invoice link (/i/<token>) from email 08 works without an account, like a share link.
  "invoicePay.page": "an invoice link: answers only for a sent invoice's own long random token (tested in invoicePay.test.ts)",
  "invoicePay.markViewed": "the same link: records the first view of that invoice only; a missing token does nothing",
  "quotes.page": "a quote link (Phase 3b, D81): answers only for a sent quote's own long random token (tested in crm.test.ts)",
  "quotes.markViewed": "the same link: records the first view of that quote only; a missing token does nothing",
  "proposals.page": "a proposal link (Phase 3b, D73): answers only for a sent proposal's own long random token (tested in proposals.test.ts)",
  "proposals.markViewed": "the same link: records the first view of that proposal only; a missing token does nothing",
  "invoicePay.start": "Pay on the same link: returns Stripe's payment secret for that invoice only; a missing token is refused",
  "invoicePay.refresh": "the same link: re-reads that invoice from Stripe; a missing token does nothing",
  "invoicePay.mine": "a client's invoices, found by their own email; anyone else gets []",
  // Phase 2b: the subscription link (/sub/<token>) from email 13 works without an account, like the invoice link.
  "subscriptions.page": "a subscription link: answers only for that subscription's own long random token (tested in subscriptions.test.ts)",
  "subscriptions.setupStart": "the same link: a SetupIntent for that subscription's customer only; a missing token is refused",
  "subscriptions.setupDone": "the same link: checks the SetupIntent is that subscription's own before using it; a missing token is refused",
  "subscriptions.mine": "a client's subscriptions, found by their own email; anyone else gets []",
  // Phase 5d step 2: Messages. A lead's conversation answers only for that thread's own long random token (/m/<token>).
  "messages.leadPage": "a lead's message link: that conversation only (tested in messages.test.ts)",
  "messages.leadSend": "the same link: writes in that conversation only; rate-limited",
  "messages.leadRead": "the same link: marks that conversation read; a missing token does nothing",
  "messages.leadUploadUrl": "the same link: an upload address for a file to attach there; rate-limited",
  "channels.unread": "the caller's own count of channels with something new; 0 for anyone with no place in a business (channels.test.ts)",
  "messages.unread": "the caller's own unread count (owner or client); 0 for anyone else",
  // Phase 5d step 1: booking calls. The page answers by the business's slug (closed unless Google Calendar is connected
  // and the settings are saved); the private link (/call/<token>) only for that call's own long random token. Booking,
  // moving and cancelling are rate-limited. Tested in calls.test.ts.
  "calls.page": "the booking page /book/<slug>: the business's name and open times only, or closed",
  "calls.refresh": "the same page: asks for busy times to be read again; at most once a minute, rate-limited",
  "calls.book": "the same page: books an open time; checked again with Google; rate-limited, with a hidden field for robots",
  "calls.manage": "a call's own private link: that call only",
  "calls.cancel": "the same link: cancels that call only; rate-limited",
  "calls.reschedule": "the same link: moves that call to an open time only; rate-limited",
  "calls.verify": "the same link: the 6-digit code emailed to the lead; five wrong tries and the pick is let go; rate-limited",
  "calls.resendCode": "the same link: a new code to the email given; three an hour, shared with the lead's pick limit",
  "calls.release": "the same link: lets go of that pick while it waits for its code; rate-limited",
  // D147 (Nov 4): a briefing's no-login link (/b/<token>, email 58). Tested in briefingsShare.test.ts.
  "briefings.page": "a briefing link: answers only for a shared briefing's own long random token (a person's own, or the copied link); a turned-off or expired link answers Withdrawn with the business and title only",
  "briefings.opened": "the same link: counts an open of that briefing only; a missing token, a draft or a turned-off link does nothing; rate-limited",
  // 5l (D191, D183): Creative planning's view-only links, signed out. Tested in creative.test.ts.
  "delivery.shared": "a Delivery link (/dl/<token>), a client's or the business's own: answers only for that link's own long random token while it's on and the delivery is published, with only what was shared (published files); one with a password says only that it needs one until it's typed (tested in deliveryPage.test.ts)",
  // C-097, C-098 (Dec 22): the business's own Delivery links. Tested in deliveryPage.test.ts.
  "deliveryLinks.unlock": "the password box on a Delivery link: five wrong tries lock that link for a while; a missing or ended token answers 'missing'",
  "deliveryLinks.opened": "the same link: counts an open of that link only; a missing, locked or turned-off one records nothing",
  "deliveryLinks.comments": "the same link: the comments left through it on one of its files, while comments are on; otherwise refused",
  "deliveryLinks.comment": "the same link: writes a comment on one of its files, while comments are on; rate-limited",
  "creative.sharedDoc":"a creative doc's link (/cd/<token>): answers only for a doc's own long random token while its link is on, with the title and the PDF made at Share (team notes left out)",
  "creative.sharedKit": "a brand kit's link (/kit/<token>): answers only for a kit's own long random token while its link is on, with the kit as it is now",
  "mktPackets.shared": "a packet's link (/pk/<token>): answers only for a packet's own long random token while its link is on, with finished things only (tested in marketing.test.ts)",
  "canvas.shared": "a board's link (/cv/<token>): answers only for a shared person's own long random token, or the board's view-only link while it's on",
  "canvas.sharedSave": "the same link: only a person shared with Can edit may save; it can't add or reach files (only the board's own stay), and an older save is refused",
  "canvas.opened": "the same link: records when a shared person opened it; nothing for a view-only link or a missing token",
  "signCopies.page": "D160: a copied person's view-only link: answers only for a copy row's own long random token; a cancelled, replaced or expired document answers without its file (tested in signCc.test.ts)",
  "signCopies.opened": "the same link: counts an open of that copy only; rate-limited",
  "briefings.markRead": "the same link: records \"I've read it\" for that briefing only (named only on a person's own link); a missing token is refused; rate-limited",
  "clientOnboard.state": "Phase 7 step 3: a client's own onboarding progress (their own person row and company); null for anyone else, tested in clientOnboard.test.ts",
  "setup.state": "Phase 7 step 2: the owner's own business's setup progress; null for anyone else, tested in setup.test.ts",
  "setupTrack.progress": "Dec 23: the caller's own setup steps in the business they're in, and which are done; null for anyone signed out, tested in setupTrack.test.ts",
  "setup.next": "First-time setup (Dec 22): only which of the caller's own setup pages to open next (/setup or /welcome); null for anyone else, tested in setup, clientOnboard and vendorOnboard tests",
  "demo.welcome": "D212: a demo link's welcome (whose link, or ended); off the demo deployment always \"missing\" (demo.test.ts)",
  "demo.me": "D212: the demo bar's side and names for a demo login; null for anyone else (demo.test.ts)",
  "demo.ready": "D212: whether a demo login's copy is ready; null for anyone else (demo.test.ts)",
  "demo.notices": "D212: a demo copy's \"would have\" notices, for its own logins; [] for anyone else (demo.test.ts)",
  "platform.me": "Phase 7: only whether the caller is the platform admin (ALLOWED_EMAILS, Heston); nothing else, tested in platform.test.ts",
  "macDownload.state": "Dec 22: whether WP for Mac is open for downloads, and the caller's own answer; nobody else's email or place on the list (macDownload.test.ts)",
  "myApps.mine": "Dec 23: which of WP's own apps the caller's own login has; null for anyone signed out (myApps.test.ts)",
  "macDownload.invited": "Dec 22: the emailed download link: answers only for that invite's own long random token (its hash is stored), with the invited email and whether it has a login; opens nothing by itself (macDownload.test.ts)",
  "confirm.waiting": "Phase 8a: the owner's waiting connector requests; an empty list for anyone else (the Dashboard asks for everyone), tested in portalMcp.test.ts",
  "siteWatch.summary": "Phase 5c: open and urgent counts for the portal's admins (ALLOWED_EMAILS); null for anyone else, tested in siteWatch.test.ts",
  // Phase 5b step 4 (D127): a call-sheet guest's link (/guest/<token>, email 41), signed out.
  "guests.intro": "a guest's link: answers only for that pass's own long random token, with the sheet's title, day, the guest's first name and a masked email; tested in callSheetGuests.test.ts",
  "guests.sendCode": "the same link's \"Email me a code\": emails a code to the pass's own address only (never shown), rate-limited; a missing token is refused",
  "twoStep.stopReset": "Dec 22: the emailed \"Stop the reset\" link: only for that reset's own long random token (its hash is stored); it can only stop a reset, and says only whether it did (twoStep.test.ts)",
  "security.signInLocked": "the sign-in page's Too many tries (D146): counts the page's failed tries per email (any email, login or not, so it can't tell which have one; 5e review) and says whether to show the notice; tested in security.test.ts S2",
  // Phase 5e step 1: the Join page (/team/join/<token>, email 46).
  "team.joinPage": "a team invite's link: answers only for that invite's own long random token (its hash is stored), with the business, role, inviter and the invited email; tested in team.test.ts",
  // Dec 16: Delete my account. The confirm page's "what will happen" (accountDeletion.test.ts).
  "accountDeletion.preview": "the caller's own login only (kind, email, businesses, what blocks it); null for anyone signed out, a guest, a handed-over phone or a login with no side",
  // MT4 (Dec 22): the two public forms, tested in signup.test.ts, and what a paused or new business's own people see.
  "signup.page": "whether sign-up is open, the bot check's public key, the terms' address and the address our emails come from; the same for everyone",
  "signup.request": "Request an invite: saves a request for the platform admin only, after the bot check; always the same answer; capped per email and for the site",
  "signup.start": "Create account: emails a code, after the bot check; the same answer whether the email has a login or not; refused while sign-up is closed",
  "limits.mine": "a new business's starting limits and what it has used, for its own owner and team; null for anyone else (limits.test.ts)",
  // MT5 step 4 (Dec 23): paying for WP. The rest of wpBilling refuses everyone but the owner (wpBilling.test.ts T5.11).
  "wpBilling.mine": "Settings › Plan: the business's own plan and card (last four), for its owner only; null for anyone else",
  "wpBilling.notice": "what's wrong with paying for WP, for the business's own owner and team; null for anyone else",
  "pausedPapers.mine": "a paused business's client or vendor: the papers they signed and receipts for what they paid, by their own email; null for anyone else and while it isn't paused (paused.test.ts)",
  // App build N2 (Dec 17): the apps ask which versions still work before anyone signs in (appContract.test.ts).
  "appConfig.versions": "the minimum and latest app version numbers only; no data of any business or person",
};
// Functions with their own gate (a key in the arguments): refused with the wrong key, whoever calls.
const KEYED = new Set(["r1results.report"]);
// Phase 5b step 4 (D127): the only functions a call-sheet guest's login may call, and why. Each finds the guest's own pass
// by its token and re-checks the sheet on every call (lib/guests.ts); tested in callSheetGuests.test.ts.
const GUEST: Record<string, string> = {
  "guests.home": "the guest's own call sheets (passes found by their own email), one business at a time: active ones, and ended ones that went to them (title and day only); the switcher's businesses and their unopened counts from their own passes",
  "guests.sheet": "one of the guest's own sheets by its link token: the sent copy while active, else Access ended (title and day only)",
  "guests.opened": "records the guest opening their own sheet, only while it's active",
};
// Functions any signed-in account may call (owner or client), never a stranger.
const SIGNED_IN = new Set(["help.list", "help.guide", "messages.mine", "messages.clientThreadPage", "messages.clientSend", "messages.read", /* messages.uploadUrl: only a client who can open a project (the matrix client can't; messages.test.ts) */ "users.setName", "users.switchSide", "clients.account", "shares.mine",
  // Phase 1: a client's own Inbox, Documents and their businesses' look
  "inbox.mine", "inbox.unreadCount", "inbox.markRead", "inbox.markAllRead", "documents.mine", "business.brand",
  "portal.waiting", "emails.myPrefs", "emails.setMine",
  // Nov 2: a client's Settings › Notifications (their own address only)
  "notifications.client", "notifications.setClient",
  // Phase 4: a client's shoots (only on projects they can open)
  "shoots.forClientProject", "shoots.page", "shoots.confirm",
  "fileRequests.forClientProject", "fileRequests.page", "fileRequests.start", "fileRequests.finishDirect",
  "briefs.forClientProject", "briefs.page", "briefs.save", "briefs.submit",
  // Phase 2 Part A: a client's projects (only those their share invites cover) and the final files' links (only once open)
  "projects.mine", "projects.forClient", "projects.deliveryLink",
  // Phase 5: a client's raw footage offer (only on projects they can open) and the testimonial form (only from a request they got)
  "footage.forClientProject", "footage.keep", "footage.decline", "testimonials.ask", "testimonials.send",
  // Phase 5b step 3: a call sheet sent to them (only one sent to them, on a project they can open; tested in callSheets.test.ts)
  "callSheets.forClient", "callSheets.forClientProject", "callSheets.opened",
  // 5m (D199): tasks for the client, on projects they can open (or their client's), with Done (work.test.ts)
  "work.forClient", "work.clientDone",
  // 5n: their Delivery (published files on projects they can open), a file's link, the renewal answer, their own share links (delivery.test.ts)
  "delivery.forClient", "delivery.assetUrl", "delivery.clientAnswer", "delivery.makeLink", "delivery.setLink",
  // Step 9 (Dec 14): the page saying Download was pressed on a file they can already reach (the same check as its link; downloadTracking.test.ts)
  "delivery.downloaded",
  // Phase 5e step 2: their own password, email and devices (security.test.ts)
  "security.state", "security.changePassword", "security.startEmailChange", "security.confirmEmailChange", "security.cancelEmailChange", "security.seenDevice", "security.signOutDevice", "signInLog.mine", "signInLog.signOutOthers", // MT5: and their own sign-in history (signInLog.test.ts)
  // Dec 22: a second step on their own sign-in (secondStep.test.ts)
  "secondStep.state", "secondStep.sendCode", "secondStep.checkCode", "passkeys.stepOptions", "passkeys.step",
  // Dec 22: two-step sign-in on their own login (twoStep.test.ts)
  "twoStep.mine", "twoStep.startApp", "twoStep.confirmApp", "twoStep.stopMine", "twoStep.newCodes","twoStep.keptCodes","twoStep.enter", "twoStep.removeApp", "twoStep.removeKey", "twoStep.turnOff",
  // Dec 16: Delete my account, their own login only (accountDeletion.test.ts)
  "accountDeletion.deleteMine",
  // Phase 7 step 3: a client's own onboarding answers only a client who is a person of a company of their business (their
  // own row and company; tested in clientOnboard.test.ts). MT1 (Dec 21): the matrix's client is one (a person of Harbor,
  // with a client membership in Harbor's business); before MT1 its records had no business and these refused it.
  "clientOnboard.step", "clientOnboard.tour", "clientOnboard.about", "clientOnboard.company", "clientOnboard.logoUploadUrl", "clientOnboard.setLogo", "clientOnboard.askColleague"]);
// D133 (Phase 5): functions a vendor login may call: their own side of the portal (each checks the vendor's own records,
// tested in vendorPortal.test.ts and vendorPayouts.test.ts), their own identity, and nothing of the owner's or a client's.
const VENDOR = new Set(["help.list", "help.guide", "users.switchSide", "accountDeletion.deleteMine",
  "vendorPortal.businesses", "vendorPortal.counts", "vendorPortal.home", "vendorPortal.bookings", "vendorPortal.booking", "vendorPortal.accept", "vendorPortal.decline",
  "vendorPortal.briefings", "vendorPortal.briefing", "vendorPortal.markRead", "vendorPortal.reviews", "vendorPortal.invoices", "vendorPortal.invoiceForm", "vendorPortal.invoice",
  "vendorPortal.saveInvoice", "vendorPortal.deleteInvoice", "vendorPortal.settings", "vendorPortal.notifications", "vendorPortal.setNotification", "vendorPortal.saveDetails",
  "vendorPortal.w9UploadUrl", "vendorPortal.setW9", "vendorPayouts.mine", "vendorPayouts.setupLink", "vendorPayouts.refreshMine",
  // Phase 5b step 3: call sheets sent to them (only while booked on the project; tested in callSheets.test.ts)
  "vendorPortal.callSheet", "vendorPortal.callSheets", "vendorPortal.openCallSheet",
  // Nov 16 (D180): the crew ticks a shot on a call sheet sent to them (shotLists.test.ts)
  "vendorPortal.tickShot",
  // C-153 (Dec 23): their own pictures, on a shoot they're booked on (pictures.test.ts)
  "vendorPictures.shoots", "vendorPictures.list", "vendorPictures.uploadUrl", "vendorPictures.save", "vendorPictures.rename", "vendorPictures.remove",
  // C-168 (Dec 23): the Sun Planner views saved to a shoot they're booked on, and those views' maps (sunPlanner.test.ts)
  "vendorSun.views", "vendorSun.area",
  // 5m (D199): tasks given to them on purpose (For a vendor), with Done (work.test.ts)
  "work.forVendor", "work.vendorDone",
  // Phase 7 step 4: their own onboarding for a business they work for (vendorOnboard.test.ts)
  "vendorOnboard.state", "vendorOnboard.step", "vendorOnboard.tour", "vendorOnboard.profile", "vendorOnboard.payMethod",
  // Dec 22: a second step on their own sign-in (secondStep.test.ts)
  "secondStep.state", "secondStep.sendCode", "secondStep.checkCode", "passkeys.stepOptions", "passkeys.step",
  // Dec 22: two-step sign-in on their own login (twoStep.test.ts)
  "twoStep.mine", "twoStep.startApp", "twoStep.confirmApp", "twoStep.stopMine", "twoStep.newCodes","twoStep.keptCodes","twoStep.enter", "twoStep.removeApp", "twoStep.removeKey", "twoStep.turnOff",
  // Phase 5e step 2: their own password, email and devices (security.test.ts)
  "security.state", "security.changePassword", "security.startEmailChange", "security.confirmEmailChange", "security.cancelEmailChange", "security.seenDevice", "security.signOutDevice", "signInLog.mine", "signInLog.signOutOthers"]);

// Phase 5e step 1: what each team role may call with its suggested switches (lib/perms.ts SUGGESTED). A function names
// the switch that opens it (requireMe(ctx, "review"), requireAll for the whole business, requireFor for particular
// records); one that names none stays the owner's: the signing steps (approve, send, void, Heston's signature), deletes
// of projects, videos and clients, Approve final, Stripe, Dropbox, Google Calendar and Claude connections and keys, the
// Team, Activity and Dashboard feeds. The matrix Editor is assigned to no project. Behaviour is tested in team.test.ts.
const REVIEW = "Review: works on a video, its versions, notes, uploads and register numbers as the owner does (an Editor only on assigned projects)";
const SHARES = "Review: the owner's share links for clients (not an Editor)";
const PROJECTS = "Projects: the project page, its stage, dates, rounds, delivery, file requests and kickoff brief (not an Editor, except assigned projects in Review)";
const SHOOTS = "Shoots and call sheets: shoots, call sheets and the calendar's shoots and events (not an Editor)";
const PRODUCTION = "Production and Gear: gear, vendors, crew bookings and briefings, without vendor payments (not an Editor)";
const CLIENTS = "Clients and leads: clients and their people, portal invites, Inbox notes, messages, booked calls, testimonials (not an Editor; the pipeline also needs project value)";
const DOCS = "Docs: drafts, templates, clauses and documents up to approval, and proposals with their prices (approve, send, void and Heston's signature stay the owner's)";
const PAYMENTS = "Payments: invoices, reminders, quotes, plans, subscriptions and footage storage (not an Editor)";
const VENDORPAY = "Vendor payments: vendor invoices and payouts (not an Editor)";
const SETTINGS = "Settings: booking-call settings (when Settings is on for the role)";
const BUDGETS = "Clients and leads with See what a project is worth: the pipeline, estimates and the job ledger (a Producer by default, Heston Nov 5)";
const BELL = "the notification bell and Settings › Notifications: their own feed, switches and phones; items reach them only for kinds their switches cover (an Editor only for assigned projects), tested in bell.test.ts";
const REPORTS = "Payments › Reports and the Dashboard's Reports widgets (the Reports switch: the Bookkeeper by default), tested in reports.test.ts";
const REPORT_FNS = ["reports.page", "reports.widgets", "reports.logExport"];
const BELL_FNS = ["bell.feed", "bell.unread", "bell.markRead", "bell.markAllRead", "bell.prefs", "bell.setPref", "bell.phoneAllOff", "bell.subscribe", "bell.unsubscribe", "bell.pushKey", "push.ensureKey"];
const ACCOUNT = "Settings › Account and Security: their own name, password, email and devices";
const ACCOUNT_DELETE = "Account › Delete my account: their own login only, never anyone else's (accountDeletion.test.ts)";
// Dec 17 (Fable review M1): any signed-in login, even one with no access left anywhere, may delete itself (Apple 5.1.1(v)).
// The matrix's stranger is such a login; with the wrong word nothing happens (AD-T8), and it only ever acts on itself (AD-T7).
const STRANGER = new Set(["accountDeletion.deleteMine"]);
const BRAND = "their business's look (name, logo, colours), like every signed-in account";
const TEAM: Record<"producer" | "editor" | "bookkeeper", Record<string, string>> = {
  producer: {
    "approvals.approve": REVIEW,
    "approvals.forVideo": REVIEW,
    "bookings.form": PRODUCTION,
    "bookings.list": PRODUCTION,
    "bookings.forProject": PRODUCTION,
    "bookings.forVendor": PRODUCTION,
    "bookings.get": PRODUCTION,
    "bookings.create": PRODUCTION,
    "bookings.cancel": PRODUCTION,
    "briefings.templates": PRODUCTION,
    "briefings.list": PRODUCTION,
    "briefings.forVendor": PRODUCTION,
    "briefings.get": PRODUCTION,
    "briefings.create": PRODUCTION,
    "briefings.setDetails": PRODUCTION,
    "briefings.deleteDraft": PRODUCTION,
    "briefings.copy": PRODUCTION,
    "briefings.setLinkOff": PRODUCTION,
    "briefings.setLinkExpiry": PRODUCTION, // Nov 18
    "briefings.share": PRODUCTION,
    "briefings.update": PRODUCTION, // D161: update a sent briefing's link
    "pageText.get": PROJECTS, // 8d: a creative doc's text (a briefing's needs Docs, as in the builder)
    "pageText.write": PROJECTS,
    "briefs.settings": PROJECTS,
    "briefs.saveSettings": PROJECTS,
    "briefs.resetSettings": PROJECTS,
    "briefs.forProject": PROJECTS,
    // C-057 (Dec 19): a project's board, the same switch as Tasks (its items are the project's tasks)
    "boards.get": PROJECTS, "boards.item": PROJECTS, "boards.people": PROJECTS, "boards.activity": PROJECTS, "boards.exportRows": PROJECTS,
    "boards.addGroup": PROJECTS, "boards.updateGroup": PROJECTS, "boards.moveGroup": PROJECTS, "boards.removeGroup": PROJECTS,
    "boards.addColumn": PROJECTS, "boards.updateColumn": PROJECTS, "boards.moveColumn": PROJECTS, "boards.removeColumn": PROJECTS,
    "boards.addItem": PROJECTS, "boards.moveItem": PROJECTS, "boards.setCell": PROJECTS,
    // C-051..C-056 (Dec 19): the app's to-do lists, the same rows and switch as the website's To-do lists (work.lists)
    "lists.mine": PROJECTS, "lists.get": PROJECTS, "lists.smart": PROJECTS, "lists.forTask": PROJECTS, "lists.templates": PROJECTS,
    "lists.create": PROJECTS, "lists.update": PROJECTS, "lists.complete": PROJECTS, "lists.restore": PROJECTS, "lists.remove": PROJECTS,
    "lists.saveTemplate": PROJECTS, "lists.removeTemplate": PROJECTS, "lists.addItem": PROJECTS, "lists.updateItem": PROJECTS,
    "lists.completeItem": PROJECTS, "lists.reorderItems": PROJECTS, "lists.removeItem": PROJECTS, "lists.autoCategorize": PROJECTS,
    "briefs.send": PROJECTS,
    "briefs.create": PROJECTS,
    "briefs.sendDraft": PROJECTS,
    "briefs.remind": PROJECTS,
    "briefs.forEstimate": PROJECTS,
    "builder.getProfile": DOCS,
    "builder.listBuilds": DOCS,
    "builder.getBuild": DOCS,
    "builder.createBuild": DOCS,
    "builder.saveBuild": DOCS,
    "builder.deleteBuild": DOCS,
    "builder.listTemplates": DOCS,
    "builder.getTemplate": DOCS,
    "builder.saveAsTemplate": DOCS,
    "builder.updateTemplate": DOCS,
    "builder.duplicateTemplate": DOCS,
    "builder.deleteTemplate": DOCS,
    "builder.ensureStarter": DOCS,
    "builder.listClauses": DOCS,
    "builder.saveClause": DOCS,
    "builder.duplicateClause": DOCS,
    "builder.deleteClause": DOCS,
    "builder.listStyles": DOCS,
    "builder.saveStyle": DOCS,
    "builder.setDefaultStyle": DOCS,
    "builder.deleteStyle": DOCS,
    "builder.uploadUrl": DOCS,
    "builder.fileUrls": DOCS,
    "builder.checkImage": DOCS,
    "builder.listFonts": DOCS,
    "builder.addFont": DOCS,
    "builder.deleteFont": DOCS,
    "builder.ensureGoogleFont": DOCS,
    "builder.importPdf": DOCS,
    "business.brand": BRAND,
    "calendarSync.range": SHOOTS,
    // C-058 (Dec 19): the calendars manager. Same people as the calendar page; each sees only the team's accounts and
    // their own (calendarAccounts.test.ts).
    "calendarAccounts.list": SHOOTS,
    "calendarAccounts.addGoogle": SHOOTS,
    "calendarAccounts.addApple": SHOOTS,
    "calendarAccounts.setCalendar": SHOOTS,
    "calendarAccounts.setRemoved": SHOOTS, // Dec 22: the main account's: its owner; an added one's: its adder (calendarAccounts.test.ts RC)
    "calendarAccounts.setShare": SHOOTS,
    "calendarAccounts.remove": SHOOTS,
    "calendarSync.linkOptions": SHOOTS,
    "calendarSync.setShown": SHOOTS,
    "calendarSync.readForPart": SHOOTS, // C-174: a calendar someone else hid stays hidden (calendarSync.test.ts, calendarAccounts.test.ts)
    "calendarSync.create": SHOOTS,
    "calendarSync.update": SHOOTS,
    "calendarSync.move": SHOOTS,
    "calendarSync.undoMove": SHOOTS,
    "calendarSync.remove": SHOOTS,
    "calendarSync.moveShoot": SHOOTS,
    "calendarSync.undoShoot": SHOOTS,
    "calendarSync.moveDate": SHOOTS,
    "calendarSync.shootMoveDone": SHOOTS,
    "calendarSync.askConfirmAgain": SHOOTS,
    "shoots.askClientConfirm": SHOOTS,
    "calendarSync.syncNow": SHOOTS,
    "callSheets.ensureStarters": SHOOTS,
    "callSheets.list": SHOOTS,
    "callSheets.newOptions": SHOOTS,
    "callSheets.get": SHOOTS,
    "callSheets.create": SHOOTS,
    "callSheets.saveAnswers": SHOOTS,
    "callSheets.make": SHOOTS,
    "callSheets.toggle": SHOOTS,
    "callSheets.addGuest": SHOOTS,
    "callSheets.removeGuest": SHOOTS,
    "callSheets.endGuest": SHOOTS,
    "callSheets.restoreGuest": SHOOTS,
    "callSheets.deleteDraft": SHOOTS,
    "callSheets.send": SHOOTS,
    "callSheets.sendUpdate": SHOOTS,
    "callSheets.remind": SHOOTS,
    "callSheets.refreshWeather": SHOOTS,
    "calls.forDeal": CLIENTS,
    "calls.done": CLIENTS,
    "clients.invite": CLIENTS,
    "clients.revokeInvite": CLIENTS,
    "clients.listInvites": CLIENTS,
    "clients.people": CLIENTS,
    "clients.addPerson": CLIENTS,
    "clients.updatePerson": CLIENTS,
    "clients.removePerson": CLIENTS,
    "clients.invitePerson": CLIENTS,
    "clientOnboard.requests": CLIENTS, "clientOnboard.decide": CLIENTS, // Phase 7 step 3 (D112)
    "clients.page": CLIENTS,
    "clients.setSettings": CLIENTS, "clients.setBilling": CLIENTS,
    "clients.setAbout": CLIENTS, // Dec 17: the client page's About (the team's own notes, never shown to the client)
    "clients.directory": CLIENTS,
    "clients.menu": CLIENTS, // D247: the side menu's Clients tree (the projects in it also need Projects; clientsMenu.test.ts)
    "crm.rates": BUDGETS,
    "crm.saveRates": BUDGETS,
    "crm.board": BUDGETS,
    "crm.addDeal": BUDGETS,
    "crm.moveDeal": BUDGETS,
    "crm.linkProject": BUDGETS,
    "crm.closeDeal": BUDGETS,
    "crm.deal": BUDGETS,
    "crm.companies": BUDGETS,
    "crm.company": BUDGETS,
    "crm.contact": BUDGETS,
    "crm.followUps": BUDGETS,
    "crm.addFollowUp": BUDGETS,
    "crm.doneFollowUp": BUDGETS,
    "crm.getEstimate": BUDGETS,
    "crm.saveEstimate": BUDGETS,
    "crm.makeContract": BUDGETS,
    "crm.ledger": BUDGETS,
    "crm.logEntry": BUDGETS,
    "crm.entryAction": BUDGETS,
    "crm.setLedgerExport": BUDGETS,
    "crm.setLedgerExportAll": BUDGETS,
    "crm.due": BUDGETS,
    "fileRequests.forProject": PROJECTS,
    "fileRequests.create": PROJECTS,
    "fileRequests.sendDraft": PROJECTS,
    "fileRequests.setStatus": PROJECTS,
    "gear.list": PRODUCTION,
    "gear.get": PRODUCTION,
    "gear.add": PRODUCTION,
    "gear.update": PRODUCTION,
    "gear.setStatus": PRODUCTION,
    "gear.uploadUrl": PRODUCTION,
    "gear.setPhoto": PRODUCTION,
    "gear.removePhoto": PRODUCTION,
    "gear.logMaintenance": PRODUCTION,
    "gear.exportCsv": PRODUCTION,
    "gear.forShoot": PRODUCTION,
    // 5i–5k (Nov 17): releases need Shoots and Docs (tests/releases.test.ts); packing lists Production; places and the
    // Shoot page Shoots.
    // 541ac10 review H1: making the document (approval) and handing it over stay the owner's, like Approve and Send.
    ...Object.fromEntries(["forShoot", "templates", "create", "get", "remove"].map((f) => [`releases.${f}`, DOCS])),
    // 5l (Nov 17): Creative planning is Projects' (starting a briefing from a doc also needs Production; the builder Docs).
    ...Object.fromEntries(["overview", "docs", "newDoc", "doc", "share", "shareOn", "removeDoc", "startBriefing", "kits", "newKit", "kit", "renameKit", "shareKit", "removeKit"].map((f) => [`creative.${f}`, PROJECTS])),
    ...Object.fromEntries(["list", "create", "get", "save", "rename", "duplicate", "remove", "uploadUrl", "addFile", "dropUnused", "shareChoices", "addPerson", "setRole", "removePerson", "setLink", "stopSharing"].map((f) => [`canvas.${f}`, PROJECTS])),
    "releases.markShot": SHOOTS,
    ...Object.fromEntries(["lists", "get", "gearChoices", "create", "rename", "duplicate", "remove", "addGear", "addLine", "editLine", "removeLine", "moveLine", "forShoot", "useOnShoot", "tick", "flag"].map((f) => [`packing.${f}`, PRODUCTION])),
    ...Object.fromEntries(["list", "get", "create", "update", "remove", "uploadUrl", "addPhoto", "removePhoto", "coverPhoto", "forShoot", "useForShoot", "unlink"].map((f) => [`places.${f}`, SHOOTS])),
    "shootPage.get": SHOOTS,
    // C-153 (Dec 23): the team's pictures and what they're linked to; each thing's own switch is asked too (pictures.test.ts).
    ...Object.fromEntries(["have", "folders", "library", "addFolder", "renameFolder", "removeFolder", "uploadUrl", "save", "rename", "move", "remove"].map((f) => [`pictures.${f}`, SHOOTS])),
    ...Object.fromEntries(["targets", "link", "unlink", "of", "on"].map((f) => [`pictureLinks.${f}`, SHOOTS])),
    "gear.addToShoot": PRODUCTION,
    "gear.removeFromShoot": PRODUCTION,
    "inbox.forClient": CLIENTS,
    "inbox.noteRecipients": CLIENTS,
    "inbox.notes": CLIENTS,
    "inbox.sent": CLIENTS,
    "inbox.noteDetail": CLIENTS,
    "inbox.saveNote": CLIENTS,
    "inbox.sendNote": CLIENTS,
    "inbox.discardNote": CLIENTS,
    "library.projectNames": REVIEW,
    "library.overview": REVIEW,
    "library.createClient": CLIENTS,
    "library.renameClient": CLIENTS, // Nov 19: Clients › the company › Rename
    "library.markOpened": REVIEW,
    "library.renameProject": PROJECTS,
    "library.setVersionDescription": REVIEW,
    "library.createProject": PROJECTS,
    "library.createVideo": REVIEW,
    "library.renameVideo": REVIEW,
    "library.moveVideo": REVIEW, // Dec 9: within a client; into another client's project also takes Projects (dropboxOut.test.ts R5)
    "library.video": REVIEW,
    "library.setPoster": REVIEW,
    "library.setStartTimecode": REVIEW,
    "library.reportFrameCount": REVIEW,
    "library.retryCopy": REVIEW,
    "library.downloadCheck": REVIEW,
    "library.downloadLink": REVIEW,
    "messages.threads": CLIENTS,
    "messages.thread": CLIENTS,
    "messages.send": CLIENTS,
    "messages.startOptions": CLIENTS,
    "messages.start": CLIENTS,
    "messages.setLeadLink": CLIENTS,
    "notes.forVersion": REVIEW,
    "notes.create": REVIEW,
    "notes.editText": REVIEW,
    "notes.editRange": REVIEW,
    "notes.setStatus": REVIEW,
    "notes.setVisibility": REVIEW,
    "notes.setReplyHidden": REVIEW,
    "notes.remove": REVIEW,
    "notes.reply": REVIEW,
    "notes.voiceUploadUrl": REVIEW,
    "notes.discardVoice": REVIEW,
    "overviews.clients": CLIENTS,
    "overviews.review": REVIEW,
    "overviews.docs": DOCS,
    "overviews.proposals": DOCS,
    "overviews.vendors": PRODUCTION,
    "player.log": REVIEW,
    "player.fileFailed": REVIEW,
    // D248 step 5: linking needs Projects (and each kind its own switch: tests/links.test.ts L3). The matrix links a task.
    "links.link": PROJECTS,
    "links.unlink": PROJECTS,
    "links.forProject": PROJECTS,
    "links.candidates": PROJECTS,
    "links.of": PROJECTS,
    "production.overview": PRODUCTION,
    "production.shoots": PRODUCTION,
    "production.projectsForShoot": PRODUCTION,
    "projects.page": PROJECTS,
    "downloads.forProject": PROJECTS, // step 9: who downloaded a project's final files
    "projects.setStage": PROJECTS,
    "projects.setDone": PROJECTS,
    "projects.setNextStep": PROJECTS,
    "projects.setDescription": PROJECTS, // D248 step 6: the project page's description and notes (the team's own)
    "projects.setNotes": PROJECTS,
    "projectItems.forProject": PROJECTS, // D248 step 6: what lives on a project, each kind for its own switch
    "projects.setKeyDates": PROJECTS,
    "projects.setRounds": PROJECTS,
    "projects.nextRound": PROJECTS,
    "projects.addDeliveryFile": PROJECTS,
    "projects.removeDeliveryFile": PROJECTS,
    "projects.setDelivery": PROJECTS,
    "projects.dropboxFiles": PROJECTS,
    "proposals.list": DOCS,
    "proposals.get": DOCS,
    "proposals.create": DOCS,
    "proposals.copy": DOCS,
    "proposals.deleteDraft": DOCS,
    "proposals.templates": DOCS,
    "proposals.newTemplate": DOCS,
    "proposals.send": DOCS,
    "proposals.stopLink": DOCS,
    "proposals.newLink": DOCS,
    "proposals.withdraw": DOCS,
    "proposals.setLinkExpiry": DOCS, // Nov 18
    "proposals.later": DOCS,
    "proposals.startContract": DOCS,
    "proposals.questionnaire": DOCS,
    "proposals.saveQuestionnaire": DOCS,
    "proposals.resetQuestionnaire": DOCS,
    "proposals.startQuestionnaire": DOCS,
    "proposals.saveAnswers": DOCS,
    "proposals.answerUploadUrl": DOCS,
    "proposals.addAnswerFile": DOCS,
    "proposals.fileUrls": DOCS,
    "proposals.finish": DOCS,
    "proposals.fillInstead": DOCS,
    "proposals.dismissDrafted": DOCS,
    "proposals.setDeck": DOCS,
    "proposals.forCompany": DOCS,
    "register.list": REVIEW,
    "register.nextName": REVIEW,
    "register.newVideo": REVIEW,
    "register.setShortTitle": REVIEW,
    "register.addToRegister": REVIEW,
    "security.state": ACCOUNT,
    "accountDeletion.deleteMine": ACCOUNT_DELETE,
    "security.changePassword": ACCOUNT,
    "security.startEmailChange": ACCOUNT,
    "security.confirmEmailChange": ACCOUNT,
    "security.cancelEmailChange": ACCOUNT,
    "security.seenDevice": ACCOUNT,
    "security.signOutDevice": ACCOUNT, "signInLog.mine": ACCOUNT, "signInLog.signOutOthers": ACCOUNT, "secondStep.state": ACCOUNT, "secondStep.sendCode": ACCOUNT, "secondStep.checkCode": ACCOUNT, "passkeys.stepOptions": ACCOUNT, "passkeys.step": ACCOUNT, "twoStep.mine": ACCOUNT, "twoStep.startApp": ACCOUNT, "twoStep.confirmApp": ACCOUNT, "twoStep.stopMine": ACCOUNT, "twoStep.newCodes": ACCOUNT,"twoStep.keptCodes": ACCOUNT,"twoStep.enter": ACCOUNT, "twoStep.removeApp": ACCOUNT, "twoStep.removeKey": ACCOUNT, "twoStep.turnOff": ACCOUNT,
    "shares.create": SHARES,
    "shares.update": SHARES,
    "shares.setOff": SHARES,
    "shares.remove": SHARES,
    "shares.addMember": SHARES,
    "shares.resendInvite": SHARES,
    "shares.removeMember": SHARES,
    "shares.list": SHARES,
    "shares.forTarget": SHARES,
    "shares.coveringVideo": SHARES,
    "shares.activity": SHARES,
    "shoots.forProject": SHOOTS,
    "shoots.schedule": SHOOTS,
    "shoots.update": SHOOTS,
    "shoots.cancel": SHOOTS,
    ...Object.fromEntries(["all", "newOptions", "forProject", "get", "forShoot", "create", "update", "remove", "addSetup", "editSetup", "removeSetup", "moveSetup", "addShots", "editShot", "removeShot", "moveShot", "tick", "reset", "forBuild"].map((f) => [`shotLists.${f}`, SHOOTS])),
    // Nov 16 (D204): Attach/Move. A thing's own switch decides (the matrix moves a shot list: Shoots); a project's move,
    // what it carries and "Not attached" need Projects.
    "homes.move": SHOOTS, "homes.places": SHOOTS, /* homes.moveProject: the matrix project carries a quote, so a Producer (no Payments) is refused (review M2, homes.test.ts) */ "homes.projectMove": PROJECTS, "homes.loose": PROJECTS, "homes.projectsBoard": PROJECTS, "homes.clientChoices": PROJECTS,
    "sign.list": DOCS,
    "sign.get": DOCS,
    "sign.uploadUrl": DOCS,
    "sign.create": DOCS,
    "sign.saveLayout": DOCS,
    "sign.revise": DOCS,
    "sign.replaceFile": DOCS,
    "sign.setHidden": DOCS,
    "sign.preview": DOCS,
    "sign.requestsFor": DOCS,
    "sign.pendingRequests": DOCS,
    "signDone.retry": DOCS,
    "signDone.downloadAudit": DOCS,
    "team.projectPeople": PROJECTS,
    "testimonials.projectsFor": CLIENTS,
    "testimonials.list": CLIENTS,
    "testimonials.markRead": CLIENTS,
    "testimonials.saveAgain": CLIENTS,
    "transcripts.retry": REVIEW,
    "transcripts.forVersion": REVIEW,
    "uploads.startUpload": REVIEW,
    "uploads.uploadFinished": REVIEW,
    "uploads.uploadFailed": REVIEW,
    "users.setName": ACCOUNT,
    "vendors.invoices": PRODUCTION,
    "vendors.list": PRODUCTION,
    // "vendors.w9Link" (second 5e review): Production and Vendor payments both, so no default team role; the owner and a member given both.
    "vendors.get": PRODUCTION, // 5e review H2: the W-9 file, how they're paid and the totals need Vendor payments too (tests/review5e.test.ts)
    "vendors.add": PRODUCTION,
    "vendors.update": PRODUCTION,
    "vendors.archive": PRODUCTION,
    "vendors.invite": PRODUCTION,
    // Dec 17: a vendor's picture and About (the team's own; profiles.test.ts)
    "vendors.pictureUploadUrl": PRODUCTION, "vendors.setPicture": PRODUCTION, "vendors.removePicture": PRODUCTION, "vendors.setAbout": PRODUCTION,
    "views.beat": REVIEW,
    "views.forVideo": REVIEW,
    "downloads.forVideo": REVIEW, // step 9 (Dec 14): who downloaded a video's cuts, as its views
    "waveforms.forVersion": REVIEW,
  },
  editor: {
    "business.brand": BRAND,
    "library.projectNames": REVIEW,
    "library.overview": REVIEW,
    "notes.voiceUploadUrl": REVIEW,
    "notes.discardVoice": REVIEW,
    "security.state": ACCOUNT,
    "accountDeletion.deleteMine": ACCOUNT_DELETE,
    "security.changePassword": ACCOUNT,
    "security.startEmailChange": ACCOUNT,
    "security.confirmEmailChange": ACCOUNT,
    "security.cancelEmailChange": ACCOUNT,
    "security.seenDevice": ACCOUNT,
    "security.signOutDevice": ACCOUNT, "signInLog.mine": ACCOUNT, "signInLog.signOutOthers": ACCOUNT, "secondStep.state": ACCOUNT, "secondStep.sendCode": ACCOUNT, "secondStep.checkCode": ACCOUNT, "passkeys.stepOptions": ACCOUNT, "passkeys.step": ACCOUNT, "twoStep.mine": ACCOUNT, "twoStep.startApp": ACCOUNT, "twoStep.confirmApp": ACCOUNT, "twoStep.stopMine": ACCOUNT, "twoStep.newCodes": ACCOUNT,"twoStep.keptCodes": ACCOUNT,"twoStep.enter": ACCOUNT, "twoStep.removeApp": ACCOUNT, "twoStep.removeKey": ACCOUNT, "twoStep.turnOff": ACCOUNT,
    "users.setName": ACCOUNT,
  },
  bookkeeper: {
    "business.brand": BRAND,
    "footage.settings": PAYMENTS,
    "footage.saveSettings": PAYMENTS,
    "footage.forProject": PAYMENTS,
    "footage.recordDrive": PAYMENTS,
    "footage.stop": PAYMENTS,
    "footage.markDone": PAYMENTS,
    "footage.reinstate": PAYMENTS,
    "footage.dismissLatePaid": PAYMENTS,
    "invoicePay.ownerLink": PAYMENTS,
    "invoiceReminders.setReminders": PAYMENTS,
    "invoiceReminders.sendReminder": PAYMENTS,
    "invoices.list": PAYMENTS,
    "invoices.overview": PAYMENTS,
    "invoices.forProject": PAYMENTS,
    "invoices.get": PAYMENTS,
    "invoices.options": PAYMENTS, "pastInvoices.list": PAYMENTS, "pastInvoices.save": PAYMENTS, "pastInvoices.remove": PAYMENTS,
    "invoices.saveDraft": PAYMENTS,
    "invoices.deleteDraft": PAYMENTS,
    "invoices.send": PAYMENTS,
    "invoices.create": PAYMENTS,
    "invoices.finishSend": PAYMENTS,
    "invoices.emailIt": PAYMENTS,
    "invoices.finalOptions": PAYMENTS,
    "invoices.draftFinal": PAYMENTS,
    "invoices.voidInvoice": PAYMENTS, "invoices.markPaidOutside": PAYMENTS, "invoices.checkOutside": PAYMENTS, "invoices.editPaidOutside": PAYMENTS,
    "payments.settings": PAYMENTS,
    "plans.list": PAYMENTS,
    "plans.get": PAYMENTS,
    "plans.save": PAYMENTS,
    "plans.setArchived": PAYMENTS,
    // Nov 21: Payments › Products, the Stripe product library (the Payments switch, like Plans)
    "products.list": PAYMENTS, "products.picker": PAYMENTS, "products.get": PAYMENTS, "products.save": PAYMENTS, "products.setArchived": PAYMENTS, "products.sync": PAYMENTS,
    "quotes.list": PAYMENTS,
    "quotes.get": PAYMENTS,
    "quotes.options": PAYMENTS,
    "quotes.save": PAYMENTS,
    "quotes.deleteDraft": PAYMENTS,
    "quotes.send": PAYMENTS,
    "quotes.stopLink": PAYMENTS,
    "quotes.newLink": PAYMENTS,
    "quotes.voidQuote": PAYMENTS,
    "quotes.answerMove": PAYMENTS,
    "quotes.later": PAYMENTS,
    "quotes.draftFrom": PAYMENTS,
    "security.state": ACCOUNT,
    "accountDeletion.deleteMine": ACCOUNT_DELETE,
    "security.changePassword": ACCOUNT,
    "security.startEmailChange": ACCOUNT,
    "security.confirmEmailChange": ACCOUNT,
    "security.cancelEmailChange": ACCOUNT,
    "security.seenDevice": ACCOUNT,
    "security.signOutDevice": ACCOUNT, "signInLog.mine": ACCOUNT, "signInLog.signOutOthers": ACCOUNT, "secondStep.state": ACCOUNT, "secondStep.sendCode": ACCOUNT, "secondStep.checkCode": ACCOUNT, "passkeys.stepOptions": ACCOUNT, "passkeys.step": ACCOUNT, "twoStep.mine": ACCOUNT, "twoStep.startApp": ACCOUNT, "twoStep.confirmApp": ACCOUNT, "twoStep.stopMine": ACCOUNT, "twoStep.newCodes": ACCOUNT,"twoStep.keptCodes": ACCOUNT,"twoStep.enter": ACCOUNT, "twoStep.removeApp": ACCOUNT, "twoStep.removeKey": ACCOUNT, "twoStep.turnOff": ACCOUNT,
    "subscriptions.start": PAYMENTS,
    "subscriptions.list": PAYMENTS,
    "subscriptions.get": PAYMENTS,
    "subscriptions.changePreview": PAYMENTS,
    "subscriptions.changePlan": PAYMENTS,
    "subscriptions.pause": PAYMENTS,
    "subscriptions.resume": PAYMENTS,
    "subscriptions.cancel": PAYMENTS,
    "subscriptions.setFailRule": PAYMENTS,
    "subscriptions.setClientFailRule": PAYMENTS,
    "subscriptions.failRules": PAYMENTS,
    "users.setName": ACCOUNT,
    "vendorPayments.list": VENDORPAY,
    "vendorPayments.totals1099": VENDORPAY,
    "vendorPayments.get": VENDORPAY,
    "vendorPayments.approve": VENDORPAY,
    "vendorPayments.decline": VENDORPAY,
    "vendorPayments.markPaid": VENDORPAY,
    "vendorPayouts.status": VENDORPAY,
    "vendorPayouts.balance": VENDORPAY,
    "vendorPayouts.forInvoice": VENDORPAY,
    "vendorPayouts.pay": VENDORPAY,
    "vendorPayouts.checkNow": VENDORPAY,
    "vendorPayouts.nothingWentOut": VENDORPAY,
    "vendorPayouts.askSetup": VENDORPAY,
  },
};
// Phase 5e step 4: every team role has its own bell.
for (const r of ["producer", "editor", "bookkeeper"] as const) for (const f of [...BELL_FNS, "bell.here"]) TEAM[r][f] = BELL; // here: this browser's own alerts, only when they're already theirs (twoStep.test.ts)
// Channels, phase 3: the few emails that go to a team member by name (channelAlerts.test.ts CH3.10; one of the owner's is refused).
for (const r of ["producer", "editor", "bookkeeper"] as const) TEAM[r]["notifications.owner"] = "their own emails' switches only (channelAlerts.test.ts CH3.10)";
// 5m Work: My tasks is everyone's own (tasks given to them); the rest of Work is Projects' (work.test.ts).
const WORK_OWN = "Work › My tasks: the tasks given to them (open, change the status, notes and checklist of their own; quick add for themselves), tested in work.test.ts";
for (const r of ["producer", "editor", "bookkeeper"] as const) TEAM[r]["work.mine"] = WORK_OWN;
for (const f of ["all", "forProject", "get", "people", "create", "update", "done", "place", "remove", "comment", "removeComment", "attachUrl", "attach", "detach", "lists", "createList", "saveList", "duplicateList", "removeList", "itemToTask", "moveItem", "templates", "saveTemplate", "removeTemplate", "useTemplate", "todoistProjects", "todoistImport"]) TEAM.producer[`work.${f}`] = PROJECTS;
// 5n Delivery: Projects'; its term and price (Settings › Payments) and Renewed are Payments' (delivery.test.ts).
for (const f of ["list", "get", "ensure", "addAlbum", "editItem", "removeItem", "addFiles", "editAsset", "removeAsset", "publish", "assetUrl", "downloaded"]) TEAM.producer[`delivery.${f}`] = PROJECTS;
// C-095 to C-099 (Dec 22): the page's look, moving files, the business's links and the comments on them, uploads and pictures.
for (const f of ["delivery.moveAssets", "delivery.setLook", "deliveryLinks.list", "deliveryLinks.create", "deliveryLinks.update", "deliveryLinks.remove", "deliveryLinks.allComments", "deliveryLinks.reply", "deliveryLinks.removeComment",
  "deliveryMedia.start", "deliveryMedia.finishDirect", "deliveryMedia.finishPortal", "deliveryMedia.pictureUrl", "deliveryMedia.setPicture"]) TEAM.producer[f] = PROJECTS;
// Dec 22: adding clients and projects from Delivery's menu needs the Projects and Clients switches both (deliveryPage.test.ts).
for (const f of ["addClient", "dropClient", "addProject"]) TEAM.producer[`delivery.${f}`] = PROJECTS;
// Which cuts are in Delivery, for Review's own pages: an Editor only for the projects they're assigned to (deliveryPage.test.ts).
for (const r of ["producer", "editor"] as const) TEAM[r]["delivery.cuts"] = REVIEW;
for (const f of ["settings", "saveSettings", "renewed"]) TEAM.bookkeeper[`delivery.${f}`] = PAYMENTS;
// Phase 5e step 5: Reports, for the Bookkeeper (the Reports switch).
for (const f of REPORT_FNS) TEAM.bookkeeper[f] = REPORTS;
// App build N2 (Dec 17): the iPhone and Mac apps open portal pages signed in as the same login, for any real login (owner,
// team, client, vendor, even one with no access left: its pages then say so). A code only ever signs in its own login, its
// page is tied to its own app session by the server (never by the page), and endPages only ends the caller's own pages; a call-sheet guest is refused.
// Tested in appHandoff.test.ts.
const APP = "the app's page hand-off: their own login and their own app session only (appHandoff.test.ts)";
// The apps' devices (appDevices.test.ts): a login adds and removes only its own device's alerts.
for (const f of ["appHandoff.start", "appHandoff.endPages", "appDevices.registerDevice", "appDevices.unregisterDevice"]) {
  SIGNED_IN.add(f); VENDOR.add(f); STRANGER.add(f);
  for (const r of ["producer", "editor", "bookkeeper"] as const) TEAM[r][f] = APP;
}

// MT3 (Dec 22): the switcher works for any real login, on its own places and its own invites only (each looked up by the
// caller's own email): "nope" gets a plain refusal, and so does another person's place or invite (mt3Switcher.test.ts).
const SWITCH = "the business switcher: their own login's businesses and invites only (mt3Switcher.test.ts)";
for (const f of ["go", "accept", "decline", "leave"]) {
  SIGNED_IN.add(`switcher.${f}`); VENDOR.add(`switcher.${f}`); STRANGER.add(`switcher.${f}`);
  for (const r of ["producer", "editor", "bookkeeper"] as const) TEAM[r][`switcher.${f}`] = SWITCH;
}

// Channels (Dec 22): anyone with a place in a business may call these, and each looks at the channel itself: one they can't
// open is nothing (a page) or "isn't here any more" (a change), the same as one that doesn't exist (channels.test.ts).
// Making a team channel, and changing one's name or people, is never a client's, crew's or an Editor's.
const CHANNELS = "Channels: only the ones they can open (channels.test.ts)";
for (const f of ["list", "get", "info", "files", "people", "openProject", "openDirect", "leave", "read", "setAlerts", "uploadUrl", "post"]) {
  SIGNED_IN.add(`channels.${f}`); VENDOR.add(`channels.${f}`);
  for (const r of ["producer", "editor", "bookkeeper"] as const) TEAM[r][`channels.${f}`] = CHANNELS;
}
for (const f of ["createTeam", "update", "addPeople", "removePerson"]) for (const r of ["producer", "bookkeeper"] as const) TEAM[r][`channels.${f}`] = CHANNELS;
// Dec 23 (C-181 to C-183, C-192): the same rule, asked the same way; who may change a channel's top is in channelTools.test.ts.
const CHANNEL_TOOLS = "Channels: only the ones they can open, and only from where they start (channelTools.test.ts)";
for (const f of ["top", "describe", "pin", "unpin", "react", "search", "activity"]) {
  SIGNED_IN.add(`channelTools.${f}`);
  if (!/^(describe|pin|unpin)$/.test(f)) VENDOR.add(`channelTools.${f}`); // crew don't change a channel's top
  for (const r of ["producer", "editor", "bookkeeper"] as const) TEAM[r][`channelTools.${f}`] = CHANNEL_TOOLS;
}

// Dec 22: WP for Mac's download. Anyone with a login may ask for it, on any side; the answer is the platform admin's setting
// and list, and it's no in this matrix (nothing is open). Tested in macDownload.test.ts.
const MAC = "WP for Mac: their own login only, and only when the platform admin's setting and list say so (macDownload.test.ts)";
for (const f of ["newest", "start", "emailMe"]) {
  SIGNED_IN.add(`macDownload.${f}`); VENDOR.add(`macDownload.${f}`);
  for (const r of ["producer", "editor", "bookkeeper"] as const) TEAM[r][`macDownload.${f}`] = MAC;
}

// Dec 23: Settings › Downloads keeps track of WP's own apps, per login; the Mac app says it's open (myApps.test.ts).
SIGNED_IN.add("myApps.opened"); VENDOR.add("myApps.opened");
// Dec 23: the setup tracker: a person's own steps in the business they're in, never anyone else's (setupTrack.test.ts).
for (const f of ["setupTrack.skip", "setupTrack.walked", "setupTrack.finish", "setupTrack.macDone"]) {
  // The matrix's client and vendor are from before setup existed, so they have no steps to skip (ST3, ST4: one who has).
  if (f !== "setupTrack.skip") { SIGNED_IN.add(f); VENDOR.add(f); }
  for (const r of ["producer", "editor", "bookkeeper"] as const) TEAM[r][f] = "their own setup steps only (setupTrack.test.ts)";
}
for (const r of ["producer", "editor", "bookkeeper"] as const) TEAM[r]["myApps.opened"] = "their own login's row only (myApps.test.ts)";

// C-166 (Dec 23): the look recipes and LUTs are the owner's and the Producer's (the Shoots switch), never an Editor's.
for (const f of ["list", "saveRecipe", "starRecipe", "removeRecipe", "uploadUrl", "saveLut", "changeLut", "removeLut"]) TEAM.producer[`looks.${f}`] = "Shoots: the team's look recipes and LUTs; deleting only their own (lookLibrary.test.ts L5)";

// C-184 (Dec 23): the Gallery's clients and projects: the same people as its folders.
TEAM.producer["pictures.groups"] = "Shoots: only clients and projects they may see (pictures.test.ts G3)";
// C-168 (Dec 23): Sun Planner is the owner's and the Producer's (the Shoots switch); booked crew open a shoot's views (vendorSun).
for (const f of ["area", "find", "shoot", "shoots", "views", "saveView", "renameView", "deleteView"]) TEAM.producer[`sunPlanner.${f}`] = "Shoots: the sun on a place, and its saved views; deleting only their own (sunPlanner.test.ts)";

// MT4 (Dec 22): signup.startMine (another business of their own) is refused here: the matrix's logins never confirmed their
// email, and sign-up is closed. Someone who did, while it's open, is tested in signup.test.ts.

import { argsFor as matrixArgs, call, publicFunctions, setup } from "./matrix";
/** MT5 (Dec 23): these take nothing but the caller. They're called with no arguments wherever the matrix is. */
const argsFor = (ids: Parameters<typeof matrixArgs>[0]): ReturnType<typeof matrixArgs> => ({ ...matrixArgs(ids), "signInLog.mine": {}, "signInLog.team": {}, "signInLog.signOutOthers": {}, "platform.plans": {}, "platform.setPlan": { businessId: ids.businessId, plan: { kind: "multi" } },
  "wpBilling.mine": {}, "wpBilling.notice": {}, "wpBilling.askAgency": { people: 5 }, "wpBilling.choose": { kind: "multi", every: "month" }, "wpBilling.manage": { what: "card" }, "wpBilling.refresh": {}, "wpBilling.asks": {}, "wpBilling.closeAsk": { askId: "x" } });
const denied = (e: unknown) => /Sign in first|Not allowed/.test(String((e as Error).message ?? e));

describe("access matrix", () => {
  test("every public function is classified", async () => {
    const { ids } = await setup();
    const table = argsFor(ids);
    const missing = publicFunctions().map((f) => f.key).filter((k) => !(k in table));
    expect(missing).toEqual([]);
  });

  for (const who of ["nobody", "stranger", "client", "vendor", "guest", "guestInvited", "producer", "editor", "bookkeeper"] as const) {
    test(`${who}: every function refuses, except the ones meant to answer`, async () => {
      const { t, ids } = await setup();
      vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 })); // nothing external may be reached
      const subs: Record<string, string> = { stranger: ids.strangerSub, vendor: ids.vendorSub, guest: ids.guestSub, guestInvited: ids.guestInvitedSub, client: ids.clientSub, producer: ids.producerSub, editor: ids.editorSub, bookkeeper: ids.bookkeeperSub };
      const as = who === "nobody" ? t : t.withIdentity({ subject: subs[who] });
      const table = argsFor(ids);
      const results: Record<string, string> = {};
      for (const f of publicFunctions()) {
        const allowed = f.key in OPEN || (who === "client" && SIGNED_IN.has(f.key)) || (who === "vendor" && VENDOR.has(f.key)) || ((who === "guest" || who === "guestInvited") && f.key in GUEST)
          || ((who === "producer" || who === "editor" || who === "bookkeeper") && f.key in TEAM[who])
          || (who === "stranger" && STRANGER.has(f.key));
        if (KEYED.has(f.key)) { await expect(call(as, f.ref, table[f.key], "")).rejects.toThrow(/Not allowed/); results[f.key] = "denied (own key)"; continue; }
        try {
          await call(as, f.ref, table[f.key], "");
          results[f.key] = allowed ? "answered (expected)" : "ANSWERED";
        } catch (e) {
          if (denied(e)) results[f.key] = allowed ? `DENIED: ${(e as Error).message}` : "denied";
          // A login in no business reaches no record at all, so some functions say it isn't there before asking who's asking (Dec 22).
          else if (who === "stranger" && !allowed && /^(That (file isn't available|note no longer exists|version no longer exists|task isn't here any more)\.)$/.test(String((e as { data?: unknown }).data ?? (e as Error).message))) results[f.key] = "denied (not there)";
          else results[f.key] = allowed ? "answered (expected, other error)" : `OTHER: ${String((e as Error).message).slice(0, 80)}`;
        }
      }
      const bad = Object.entries(results).filter(([, r]) => /^(ANSWERED|DENIED|OTHER)/.test(r));
      expect(bad).toEqual([]);
      // r1results.report with a wrong key is refused by its own check, with a different message.
      expect(results["users.me"]).toMatch(/answered/);
      // Dec 8 (D248): each of these calls every public function (several hundred, more every phase), and the first one
      // also loads every module, so it had grown to the default five seconds on the CI runner. The limit follows the work.
    }, 30_000);
  }

  test("the owner is not refused", async () => {
    const { t, ids } = await setup();
    const me = t.withIdentity({ subject: ids.ownerSub });
    expect(await me.query(api.library.overview, {})).toBeTruthy();
    expect((await me.query(api.users.me, {}))?.role).toBe("owner");
    expect(await me.query(api.clients.listInvites, {})).toHaveLength(2); // the client's, and the invited guest's (step 4 review)
  });

  test("a client sees their own identity and account, and nothing else", async () => {
    const { t, ids } = await setup();
    const c = t.withIdentity({ subject: ids.clientSub });
    expect((await c.query(api.users.me, {}))).toMatchObject({ role: "client", allowed: false });
    expect(await c.query(api.clients.account, {})).toMatchObject({ kind: "client", email: "client@example.com" });
    await c.mutation(api.users.setName, { name: "Casey" });
    expect((await c.query(api.clients.account, {})).name).toBe("Casey");
    await expect(c.query(api.library.overview, {})).rejects.toThrow(/Not allowed/);
    // The video page asks for the owner's display settings whoever is looking: a client (or a guest) gets {} back.
    expect(await c.query(api.prefs.mine, {})).toEqual({});
    expect(await t.query(api.prefs.mine, {})).toEqual({});
    await expect(c.mutation(api.prefs.set, { key: "details", value: [] })).rejects.toThrow(/Not allowed/);
  });
});

describe("who may make an account", () => {
  const signUp = (t: ReturnType<typeof convexTest>, email: string) =>
    t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email, password: "longenoughpassword" } });

  test("an owner email and an invited email can; anyone else is refused; a code email goes out through Resend", async () => {
    const { t, ids } = await setup();
    const sent: string[] = [];
    const mails: Array<{ to: string; subject: string; text: string; from: string; html: string }> = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.resend.com/emails") { const b = JSON.parse(String(init?.body)); sent.push(b.to[0]); mails.push({ to: b.to[0], subject: b.subject, text: b.text, from: b.from, html: b.html }); return new Response(JSON.stringify({ id: "em_1" }), { status: 200 }); }
      return new Response("{}", { status: 500 });
    });
    const lastCode = () => /\b(\d{6})\b/.exec(mails[mails.length - 1].text)![1];
    await expect(signUp(t, "intruder@example.com")).rejects.toThrow(/hasn't been invited/);
    await t.withIdentity({ subject: ids.ownerSub }).mutation(api.clients.invite, { email: "New.Client@Example.com", name: "New Client" });
    const r = await signUp(t, "new.client@example.com") as { tokens?: unknown; started?: boolean };
    expect(r.tokens ?? null).toBeNull(); // no session yet: a code is needed first
    expect(sent).toEqual(["new.client@example.com"]);
    const user = await t.run(async (ctx) => (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "new.client@example.com")).unique()));
    expect(user).toMatchObject({ role: "client", name: "New Client" });
    const inv = await t.run(async (ctx) => (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", "new.client@example.com")).unique()));
    expect(inv?.acceptedAt).toBeTypeOf("number");
    expect(mails[0]).toMatchObject({ from: "Wrangler Productions <review@wranglerportal.com>" });
    expect(mails[0].html).toContain('<meta name="color-scheme" content="light dark">');
    expect(mails[0].subject).toMatch(/^\d{6} is your WranglerPortal code$/);
    // A wrong code is refused; the emailed one signs them in.
    await expect(t.action(api.auth.signIn, { provider: "password", params: { flow: "email-verification", email: "new.client@example.com", code: "000000" } })).rejects.toThrow();
    const done = await t.action(api.auth.signIn, { provider: "password", params: { flow: "email-verification", email: "new.client@example.com", code: lastCode() } }) as { tokens?: unknown };
    expect(done.tokens).toBeTruthy();
    // Password reset: a code by email, then a new password that signs in; the old one no longer does.
    await t.action(api.auth.signIn, { provider: "password", params: { flow: "reset", email: "new.client@example.com" } });
    expect(mails[mails.length - 1].subject).toBe("Reset your WranglerPortal password");
    const reset = await t.action(api.auth.signIn, { provider: "password", params: { flow: "reset-verification", email: "new.client@example.com", code: lastCode(), newPassword: "anotherlongpassword" } }) as { tokens?: unknown };
    expect(reset.tokens).toBeTruthy();
    await expect(t.action(api.auth.signIn, { provider: "password", params: { flow: "signIn", email: "new.client@example.com", password: "longenoughpassword" } })).rejects.toThrow();
    const back = await t.action(api.auth.signIn, { provider: "password", params: { flow: "signIn", email: "new.client@example.com", password: "anotherlongpassword" } }) as { tokens?: unknown };
    expect(back.tokens).toBeTruthy();
    // A revoked invite can't be used.
    await t.withIdentity({ subject: ids.ownerSub }).mutation(api.clients.revokeInvite, { inviteId: ids.inviteId });
    await t.run(async (ctx) => { for (const u of await ctx.db.query("users").collect()) if (u.email === "client@example.com") await ctx.db.delete(u._id); });
    await expect(signUp(t, "client@example.com")).rejects.toThrow(/hasn't been invited/);
    // An owner's email is fine, and the owner can't be "invited".
    const o = await signUp(t, "heston@wranglerproductions.com").catch((e: Error) => e);
    expect(o instanceof Error ? o.message : "ok").not.toMatch(/hasn't been invited/);
    await expect(t.withIdentity({ subject: ids.ownerSub }).mutation(api.clients.invite, { email: "heston@wranglerproductions.com" })).rejects.toThrow(/owner/);
  }, 30_000);
});
