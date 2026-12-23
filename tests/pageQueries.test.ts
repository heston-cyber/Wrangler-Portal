// C5 (Oct 24): what the pages ask the server, asked the same way through the real backend, as everyone who can be
// looking. The mock harness stubbed prefs.mine, so a client opening a shared video hit its owner-only check for the
// first time on a phone. This suite reads the site's useQuery calls from the source, so a new one must be classified
// here (which pages fire it, with what arguments) before the suite passes, and then fires every page's set as a
// guest on a comment link, a guest on a view link, a guest on a passcode link, an invited client, a signed-in client
// with no share (their home), and a stranger on the sign-in page. Nothing a page fires on load may refuse.
import { convexTest } from "convex-test";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";

const modules = import.meta.glob("../convex/**/*.ts");

beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.RESEND_API_KEY = "re_test";
  process.env.SITE_URL = "https://review.wranglerportal.com";
  process.env.BUNNY_STILLS_CDN = "wrangler-review-stills.b-cdn.net";
  process.env.BUNNY_SCRUB_CDN = "vz-scrub.b-cdn.net";
});
afterEach(() => vi.unstubAllGlobals());

// Every useQuery(api.x.y …) in src/, by file.
function queriesInSource(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.tsx?$/.test(name)) continue;
      for (const m of readFileSync(p, "utf8").matchAll(/(?:useQuery\(|\bquery: )api\.([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)/g)) {
        const key = `${m[1]}.${m[2]}`;
        if (!out.has(key)) out.set(key, new Set());
        out.get(key)!.add(p.replace(/^.*\/src\//, "src/"));
      }
    }
  };
  walk(join(__dirname, "..", "src"));
  return out;
}

type Share = { token: string; passcode?: string; guestKey?: string; guestName?: string };
type Ids = { videoId: Id<"videos">; versionId: Id<"versions">; projectId?: Id<"projects"> };
// Which page fires each query, and how. "owner" pages never render for a client or a guest (App.tsx routes them to
// ClientHome or the share page), so their queries aren't fired for them; the access suite covers their refusals.
type Page = "video" | "share" | "clientHome" | "signin" | "owner";
const PAGES: Record<string, { pages: Page[]; args: (ids: Ids, share: Share | null) => Record<string, unknown> | "skip" }> = {
  "users.me": { pages: ["video", "share", "clientHome", "signin"], args: () => ({}) },
  "switcher.mine": { pages: ["clientHome", "signin"], args: () => ({}) }, // MT3: the business switcher, and the gate every signed-in page opens behind
  "shares.open": { pages: ["share"], args: (_i, s) => (s ? { token: s.token, passcode: s.passcode } : "skip") },
  "shares.mine": { pages: ["clientHome"], args: () => ({}) },
  // The portal shell (Phase 1): the business's look for everyone signed in, and the client's Inbox badge.
  "business.brand": { pages: ["clientHome"], args: () => ({}) },
  "inbox.unreadCount": { pages: ["clientHome"], args: () => ({}) },
  "inbox.mine": { pages: ["clientHome"], args: () => ({ limit: 3 }) }, // client Home and Inbox
  "portal.waiting": { pages: ["clientHome"], args: () => ({}) },
  // Phase 2 Part A: the client's projects (Home's card, the Review layer) and one project's page (null for anyone else).
  "projects.mine": { pages: ["clientHome"], args: () => ({}) },
  // Phase 2 Part B step 3: a client's invoices (Home's To pay rows, the Payments menu) and the invoice link's page.
  "invoicePay.mine": { pages: ["clientHome"], args: () => ({}) },
  "invoicePay.page": { pages: ["share"], args: () => ({ token: "not-a-real-token-xx" }) },
  "projects.forClient": { pages: ["clientHome"], args: (i) => ({ projectId: i.projectId ?? "nope" }) },
  "projects.page": { pages: ["owner"], args: () => "skip" }, // the owner's project page
  "documents.mine": { pages: ["clientHome"], args: () => ({}) },
  "library.video": { pages: ["video"], args: (i, s) => ({ videoId: i.videoId, share: s ?? undefined }) },
  "notes.forVersion": { pages: ["video"], args: (i, s) => ({ versionId: i.versionId, share: s ?? undefined }) },
  "waveforms.forVersion": { pages: ["video"], args: (i, s) => ({ versionId: i.versionId, share: s ?? undefined }) },
  "transcripts.forVersion": { pages: ["video"], args: (i, s) => ({ versionId: i.versionId, share: s ?? undefined }) },
  "prefs.mine": { pages: ["video"], args: () => ({}) },
  "shares.coveringVideo": { pages: ["owner"], args: () => "skip" }, // VideoPage skips it unless the owner is looking
  "views.forVideo": { pages: ["owner"], args: () => "skip" }, // the Views chip only renders for the owner
  "downloads.forVideo": { pages: ["owner"], args: () => "skip" }, // step 9: beside the views, in the same chip and panel (owner only)
  "downloads.forProject": { pages: ["owner"], args: () => "skip" }, // step 9: the Downloads card on the owner's delivery pages
  "library.overview": { pages: ["owner"], args: () => "skip" },
  "approvals.forVideo": { pages: ["video"], args: (i, s) => ({ videoId: i.videoId, share: s ?? undefined }) }, // client approval (Phase 1)
  "business.settings": { pages: ["owner"], args: () => "skip" }, // Settings › Business (owner only)
  "payments.settings": { pages: ["owner"], args: () => "skip" }, // Settings › Payments (owner only)
  "invoices.list": { pages: ["owner"], args: () => "skip" }, // Payments › Invoices
  "invoices.overview": { pages: ["owner"], args: () => "skip" }, // Payments › Overview
  "plans.list": { pages: ["owner"], args: () => "skip" }, // Payments › Plans
  "products.list": { pages: ["owner"], args: () => "skip" }, // Payments › Products (Nov 21)
  "products.get": { pages: ["owner"], args: () => "skip" }, // a product
  "products.picker": { pages: ["owner"], args: () => "skip" }, // Add from library on an invoice or quote
  "subscriptions.list": { pages: ["owner"], args: () => "skip" }, // Payments › Subscriptions
  "subscriptions.failRules": { pages: ["owner"], args: () => "skip" }, // Settings › Payments and a client's Settings tab (D64)
  // Phase 3: the CRM, estimates and the job ledger (back office only, T3.5).
  "crm.board": { pages: ["owner"], args: () => "skip" }, // Clients › Pipeline
  "crm.companies": { pages: ["owner"], args: () => "skip" }, // Add lead's company picker
  "crm.company": { pages: ["owner"], args: () => "skip" }, // the company page, an estimate for a company
  "crm.contact": { pages: ["owner"], args: () => "skip" }, // a contact's page
  "crm.deal": { pages: ["owner"], args: () => "skip" }, // a pipeline card's page, an estimate for a card
  "crm.due": { pages: ["owner"], args: () => "skip" }, // owner Home: follow-ups due
  "crm.followUps": { pages: ["owner"], args: () => "skip" }, // Clients › Follow-ups
  "crm.getEstimate": { pages: ["owner"], args: () => "skip" }, // an estimate
  "crm.ledger": { pages: ["owner"], args: () => "skip" }, // a project's Ledger tab
  "crm.rates": { pages: ["owner"], args: () => "skip" }, // Settings › Estimate rates, the estimate page
  "quotes.list": { pages: ["owner"], args: () => "skip" }, // Payments › Quotes
  "quotes.get": { pages: ["owner"], args: () => "skip" }, // a quote
  "quotes.options": { pages: ["owner"], args: () => "skip" }, // New quote's client picker
  "quotes.page": { pages: ["share"], args: () => ({ token: "x".repeat(24) }) }, // /q/<token>, no account (D81)
  "proposals.list": { pages: ["owner"], args: () => "skip" }, // Proposals › All proposals
  "proposals.get": { pages: ["owner"], args: () => "skip" }, // a proposal in the builder
  "proposals.templates": { pages: ["owner"], args: () => "skip" }, // Proposals › Templates, New proposal
  "proposals.questionnaire": { pages: ["owner"], args: () => "skip" }, // the questionnaire, its editor, the waiting page
  "proposals.fileUrls": { pages: ["owner"], args: () => "skip" }, // the questionnaire's uploaded files
  "proposals.forCompany": { pages: ["owner"], args: () => "skip" }, // the company page's Proposals and quotes
  "vendors.list": { pages: ["owner"], args: () => "skip" }, // Vendors › All vendors
  "vendors.get": { pages: ["owner"], args: () => "skip" }, // a vendor page
  "bookings.form": { pages: ["owner"], args: () => "skip" }, // Book a vendor
  "bookings.list": { pages: ["owner"], args: () => "skip" }, // Vendors › Bookings
  "bookings.forProject": { pages: ["owner"], args: () => "skip" }, // a project's Crew card
  "bookings.forVendor": { pages: ["owner"], args: () => "skip" }, // a vendor page's Bookings
  "bookings.get": { pages: ["owner"], args: () => "skip" }, // a booking
  "briefings.templates": { pages: ["owner"], args: () => "skip" }, // Vendors › Briefings' templates, New briefing
  "briefings.list": { pages: ["owner"], args: () => "skip" }, // Vendors › Briefings
  "briefings.forVendor": { pages: ["owner"], args: () => "skip" }, // a vendor page's Briefings
  "briefings.get": { pages: ["owner"], args: () => "skip" }, // a briefing in the builder
  "vendorPortal.businesses": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.counts": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.home": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.bookings": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.booking": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.briefings": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.briefing": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.reviews": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.invoices": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.invoiceForm": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.invoice": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendorPortal.settings": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only; tests/vendorPortal.test.ts fires them)
  "vendors.invoices": { pages: ["owner"], args: () => "skip" }, // a vendor page's Invoices and payments
  "vendorPayments.list": { pages: ["owner"], args: () => "skip" }, // Vendors › Payments
  "notifications.owner": { pages: ["owner"], args: () => ({}) }, // Settings › Notifications (Nov 2)
  "notifications.client": { pages: ["clientHome"], args: () => ({}) }, // client Settings › Notifications (Nov 2)
  "vendorPortal.notifications": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only)
  "vendorPayments.totals1099": { pages: ["owner"], args: () => "skip" }, // Vendors › Payments › 1099
  "vendorPayments.get": { pages: ["owner"], args: () => "skip" }, // a vendor invoice
  "calendar.settings": { pages: ["owner"], args: () => ({}) }, // Settings › Calendar (Phase 4)
  "zoom.settings": { pages: ["owner"], args: () => ({}) }, // Settings › Calendar › Zoom (C-047, Dec 19)
  "calendarAccounts.list": { pages: ["owner"], args: () => ({}) }, // Settings › Calendar › More calendars (C-058, Dec 19)
  "briefs.forProject": { pages: ["owner"], args: () => "skip" }, // project Overview › Requests and brief › Kickoff brief (Phase 4)
  "briefs.settings": { pages: ["owner"], args: () => ({}) }, // Settings › Kickoff brief, its editor and preview
  "briefs.forEstimate": { pages: ["owner"], args: () => "skip" }, // New estimate › from the brief
  "briefs.forClientProject": { pages: ["clientHome"], args: () => ({ projectId: "nope" }) }, // the client's project › Coming up
  "briefs.page": { pages: ["clientHome"], args: () => ({ briefId: "nope" }) }, // /briefs/<id>, the client's kickoff brief
  // Phase 5 (Nov 3): raw footage storage and testimonials
  "production.overview": { pages: ["owner"], args: () => ({}) }, // Production › Overview (Phase 5b)
  "calendarSync.range": { pages: ["owner"], args: () => ({ from: "2026-11-01", to: "2026-12-12" }) }, // Production › Calendar (Phase 5b step 5)
  "calendarSync.linkOptions": { pages: ["owner"], args: () => ({}) }, // New event › Link to a shoot or project
  "overviews.clients": { pages: ["owner"], args: () => ({}) }, // Clients › Overview (Phase 5b step 2)
  "overviews.review": { pages: ["owner"], args: () => ({}) }, // Review › Overview
  "overviews.docs": { pages: ["owner"], args: () => ({}) }, // Docs › Overview
  "overviews.proposals": { pages: ["owner"], args: () => ({}) }, // Proposals › Overview
  "overviews.vendors": { pages: ["owner"], args: () => ({}) }, // Vendors › Overview
  "clientOnboard.state": { pages: ["clientHome"], args: () => ({}) }, // Phase 7 step 3: /welcome and the tour (null for anyone but a client person)
  "clientOnboard.requests": { pages: [], args: () => ({}) }, // Phase 7 step 3: the company page's Asked to add card (clientOnboard.test.ts)
  "vendorOnboard.state": { pages: ["owner"], args: () => "skip" }, // Phase 7 step 4: the vendor side (vendors only; tests/vendorOnboard.test.ts fires it)
  "setup.state": { pages: ["owner"], args: () => ({}) }, // Phase 7 step 2: /setup
  "setupTrack.progress": { pages: ["clientHome"], args: () => ({}) }, // Dec 23: the setup tracker in every shell, and the setup pages (null when there's nothing to show)
  // D212/D218: the demo site's welcome page and demo bar, only on the demo deployment (tested as each demo side in demo.test.ts).
  "demo.welcome": { pages: [], args: () => "skip" },
  "demo.me": { pages: [], args: () => "skip" },
  "demo.ready": { pages: [], args: () => "skip" },
  "demo.notices": { pages: [], args: () => "skip" },
  "platform.me": { pages: ["owner"], args: () => ({}) }, // Phase 7: the account menu's Platform admin row (false for anyone else)
  "platform.overview": { pages: [], args: () => ({}) }, // Phase 7: the platform admin page, Heston only (tested in platform.test.ts)
  "platform.otherInvites": { pages: [], args: () => "skip" }, // Q4: the Invite a business dialog, Heston only (tested in platform.test.ts)
  "siteWatch.summary": { pages: ["owner"], args: () => ({}) }, // Dashboard row and the Settings menu: null for anyone who isn't an admin
  "siteWatch.report": { pages: ["owner"], args: () => "skip" }, "siteWatch.run": { pages: ["owner"], args: () => "skip" }, "siteWatch.finding": { pages: ["owner"], args: () => "skip" }, // Settings › Site watch (admins only; the page asks only after summary says so)
  "home.dashboard": { pages: ["owner"], args: () => ({ tzOffsetMin: 300 }) }, // Dashboard: Today, Coming up, Live edits, Money
  "production.shoots": { pages: ["owner"], args: () => ({}) }, // Production › Shoots
  "messages.unread": { pages: ["owner", "clientHome"], args: () => ({}) }, // the side menu's Messages count (Phase 5d)
  "messages.threads": { pages: ["owner"], args: () => ({}) }, // Messages
  // Phase 5e step 1: Settings › Team (owner only), the project page's Assigned people, and the Join page (no account).
  "team.page": { pages: ["owner"], args: () => ({}) },
  // Phase 5e step 2: Settings › Security, and a client's and vendor's account page (their own account)
  "security.state": { pages: ["owner", "clientHome"], args: () => ({}) },
  "accountDeletion.preview": { pages: ["owner", "clientHome"], args: () => ({}) }, // Dec 16: Account › Delete my account
  "signInLog.mine": { pages: ["owner", "clientHome"], args: () => ({}) }, // MT5 step 1: Settings › Security, and a client's account
  "signInLog.team": { pages: ["owner"], args: () => ({}) },
  "auditLog.list": { pages: ["owner"], args: () => ({}) }, // Phase 5e step 3: Settings › Activity
  "yourData.state": { pages: ["owner"], args: () => ({}) }, // Phase 5e step 6: Settings › Your data
  "platform.limitsUsed": { pages: [], args: () => ({}) }, "platform.plans": { pages: [], args: () => ({}) }, "wpBilling.asks": { pages: [], args: () => ({}) }, "platform.requests": { pages: [], args: () => ({}) }, "platform.signupState": { pages: [], args: () => ({}) }, // MT4: the platform admin only (signup.test.ts)
  "signup.page": { pages: [], args: () => ({}) }, // MT4: Request an invite and Create your account, open to anyone (signup.test.ts)
  "wpBilling.mine": { pages: ["owner"], args: () => ({}) }, "wpBilling.notice": { pages: ["owner"], args: () => ({}) }, // MT5 step 4: Settings › Plan, and the line over every page
  "limits.mine": { pages: ["owner"], args: () => ({}) }, // MT4: null for a business without starting limits
  "pausedPapers.mine": { pages: [], args: () => ({}) }, // MT4: only on a paused business's page (paused.test.ts)
  "macDownload.state": { pages: ["owner", "clientHome"], args: () => ({}) }, // Dec 23: Settings › Downloads, everyone's own answer
  "myApps.mine": { pages: ["owner", "clientHome"], args: () => ({}) }, // Dec 23: the same page: which of WP's apps this login has
  "macDownload.people": { pages: [], args: () => ({}) }, // Dec 22: Admin › Mac download, the platform admin only (macDownload.test.ts)
  "macDownload.lookup": { pages: [], args: () => "skip" }, // the same page's Invite someone dialog
  "yourData.safetyExports": { pages: [], args: () => ({}) }, // MT1: Admin › Deleted businesses, the platform admin only (yourData.test.ts)
  // Phase 5e step 4: the bell (every back-office page), its panel and See all, Settings › Notifications
  "bell.unread": { pages: ["owner"], args: () => ({}) },
  // Phase 5e step 5: Payments › Reports and the Dashboard's Reports widgets
  "reports.page": { pages: ["owner"], args: () => ({ from: "2026-01-01", to: "2026-11-06", tz: "America/Chicago" }) },
  "reports.widgets": { pages: ["owner"], args: () => ({ tz: "America/Chicago" }) },
  "bell.feed": { pages: ["owner"], args: () => ({ limit: 30 }) },
  "bell.prefs": { pages: ["owner"], args: () => ({}) },
  "team.member": { pages: ["owner"], args: () => "skip" },
  "team.projectPeople": { pages: ["owner"], args: () => "skip" },
  "team.joinPage": { pages: ["share", "signin"], args: () => ({ token: "x".repeat(32) }) }, // /team/join/<token>
  "messages.thread": { pages: ["owner"], args: () => "skip" }, // a conversation
  // Channels (Dec 22): Messages for the team, a client and crew, and the side menu's count (crew's calls: channels.test.ts)
  "channels.list": { pages: ["owner", "clientHome"], args: () => ({}) }, "channels.unread": { pages: ["owner", "clientHome"], args: () => ({}) }, "channels.people": { pages: ["owner", "clientHome"], args: () => ({}) },
  "channels.get": { pages: ["owner", "clientHome"], args: () => ({ channelId: "nope", fresh: 1 }) }, "channels.info": { pages: ["owner", "clientHome"], args: () => ({ channelId: "nope" }) }, "channels.files": { pages: ["owner", "clientHome"], args: () => ({ channelId: "nope", fresh: 1 }) },
  "channelTools.top": { pages: ["owner", "clientHome"], args: () => ({ channelId: "nope", fresh: 1 }) }, "channelTools.search": { pages: ["owner", "clientHome"], args: () => ({ channelId: "nope", text: "lunch" }) },
  "messages.startOptions": { pages: ["owner"], args: () => "skip" }, // New message
  "messages.mine": { pages: ["clientHome"], args: () => ({}) }, // the client's Messages
  "messages.clientThreadPage": { pages: ["clientHome"], args: () => "skip" }, // a client's conversation
  "messages.leadPage": { pages: ["share", "signin"], args: () => ({ token: "x".repeat(24) }) }, // /m/<token>, no account
  "calls.page": { pages: ["share", "signin"], args: () => ({ slug: "nope" }) }, // /book/<business>, no account (Phase 5d)
  "calls.manage": { pages: ["share", "signin"], args: () => ({ token: "x".repeat(24) }) }, // /call/<token>, the lead's own call
  "calls.settings": { pages: ["owner"], args: () => ({}) }, // Settings › Booking calls; the lead page's Copy booking link
  "calls.forDeal": { pages: ["owner"], args: () => "skip" }, // the lead page's Upcoming call card
  "help.list": { pages: ["owner", "clientHome"], args: () => ({}) }, // Help (Phase 5d): owner Settings › Help, the client's /help
  "help.guide": { pages: ["owner", "clientHome"], args: () => ({ slug: "signing-in" }) }, // a guide
  "gear.list": { pages: ["owner"], args: () => ({}) }, // Production › Gear (Phase 5d)
  "gear.get": { pages: ["owner"], args: () => "skip" }, // a gear item page
  "gear.exportCsv": { pages: ["owner"], args: () => "skip" }, // Export for insurer (fired on the button)
  "gear.forShoot": { pages: ["owner"], args: () => "skip" }, // a shoot's Gear on this shoot card
  "production.projectsForShoot": { pages: ["owner"], args: () => ({}) }, // New shoot
  // Phase 5b step 3: call sheets. The owner's pages; the client's reader and project card (null / [] for anyone it wasn't
  // sent to); the vendor's reader and Home list (the vendor side; tests/callSheets.test.ts fires them as vendors).
  "callSheets.list": { pages: ["owner"], args: () => ({}) }, // Production › Call sheets
  "callSheets.newOptions": { pages: ["owner"], args: () => ({}) }, // New call sheet
  // Nov 16: shot lists (Pre-pro › Shot lists, New shot list, the editor, the on-set checklist)
  "shotLists.all": { pages: ["owner"], args: () => ({}) },
  "shotLists.newOptions": { pages: ["owner"], args: () => ({}) },
  "shotLists.get": { pages: ["owner"], args: () => "skip" },
  "shotLists.forShoot": { pages: ["owner"], args: () => "skip" },
  "shotLists.forBuild": { pages: ["owner"], args: () => "skip" }, // the builder's Shot list block
  "shotLists.forProject": { pages: ["owner"], args: () => "skip" }, // the project Overview's Shot list card
  // 5i–5k (Nov 17): the Shoot page, releases, packing lists, locations
  "shootPage.get": { pages: ["owner"], args: () => "skip" },
  "releases.forShoot": { pages: ["owner"], args: () => "skip" },
  "releases.get": { pages: ["owner"], args: () => "skip" },
  "handBack.mine": { pages: ["owner"], args: () => ({}) }, // Q2: the hand-over screen's PIN and Face ID setup (owner only)
  "packing.lists": { pages: ["owner"], args: () => ({}) },
  "packing.get": { pages: ["owner"], args: () => "skip" },
  "packing.gearChoices": { pages: ["owner"], args: () => "skip" },
  "packing.forShoot": { pages: ["owner"], args: () => "skip" },
  "places.list": { pages: ["owner"], args: () => ({}) },
  "places.get": { pages: ["owner"], args: () => "skip" },
  "places.forShoot": { pages: ["owner"], args: () => "skip" },
  // 5l (Nov 17): Creative planning (Overview, Docs, Brand kits, Canvas and mood boards) and its no-account links
  "creative.overview": { pages: ["owner"], args: () => ({}) },
  "creative.docs": { pages: ["owner"], args: () => ({}) },
  "creative.doc": { pages: ["owner"], args: () => "skip" },
  "creative.kits": { pages: ["owner"], args: () => ({}) },
  "creative.kit": { pages: ["owner"], args: () => "skip" },
  "canvas.list": { pages: ["owner"], args: () => ({}) },
  "canvas.get": { pages: ["owner"], args: () => "skip" },
  "canvas.shareChoices": { pages: ["owner"], args: () => "skip" },
  "creative.sharedDoc": { pages: ["share"], args: () => ({ token: "x".repeat(24) }) }, // /cd/<token>
  "creative.sharedKit": { pages: ["share"], args: () => ({ token: "x".repeat(24) }) }, // /kit/<token>
  "canvas.shared": { pages: ["share"], args: () => ({ token: "x".repeat(24) }) }, // /cv/<token>
  // 5n Delivery
  "delivery.list": { pages: ["owner"], args: () => ({}) },
  "delivery.get": { pages: ["owner"], args: () => "skip" },
  "delivery.cuts": { pages: ["owner"], args: () => "skip" }, // VideoPage skips it unless the owner's side is looking
  "deliveryLinks.list": { pages: ["owner"], args: () => "skip" }, "deliveryLinks.allComments": { pages: ["owner"], args: () => "skip" },
  "deliveryLinks.comments": { pages: ["owner"], args: () => "skip" }, // only on a link with comments on, for one open file (deliveryPage.test.ts)
  "delivery.settings": { pages: ["owner"], args: () => ({}) },
  "delivery.forClient": { pages: ["client"], args: () => ({}) },
  "delivery.shared": { pages: ["share"], args: () => ({ token: "x".repeat(24) }) }, // /dl/<token>
  // 5m Work
  "work.mine": { pages: ["owner"], args: () => ({}) },
  "work.all": { pages: ["owner"], args: () => ({}) },
  "work.forProject": { pages: ["owner"], args: () => "skip" },
  "work.get": { pages: ["owner"], args: () => "skip" },
  "work.people": { pages: ["owner"], args: () => "skip" },
  "work.lists": { pages: ["owner"], args: () => ({}) },
  "work.templates": { pages: ["owner"], args: () => ({}) },
  // M7 (Dec 19): the desktop To-do lists page's smart tiles and a tile's items.
  "lists.mine": { pages: ["owner"], args: () => ({}) },
  // WP Notes (M1): the Notes page asks its list on load; one note, a search and a client's or project's notes need something open.
  "workNotes.list": { pages: ["owner"], args: () => ({}) },
  "workNotes.search": { pages: ["owner"], args: () => "skip" },
  "workNotes.get": { pages: ["owner"], args: () => "skip" },
  "workNotes.linked": { pages: ["owner"], args: () => "skip" },
  // C-153: the Pictures page asks its folders and its first page on load; the rest need a picture, a folder or a thing open.
  "pictures.folders": { pages: ["owner"], args: () => ({}) },
  "pictures.groups": { pages: ["owner"], args: () => ({}) }, // C-184
  "pictures.library": { pages: ["owner"], args: () => ({ cursor: null }) },
  "pictureLinks.targets": { pages: ["owner"], args: () => ({}) },
  "pictureLinks.of": { pages: ["owner"], args: () => "skip" },
  "pictureLinks.on": { pages: ["owner"], args: () => "skip" },
  "looks.list": { pages: ["owner"], args: () => ({}) }, // C-166: LUTs and recipes
  "sunPlanner.shoot": { pages: ["owner"], args: () => "skip" }, // C-168: Sun Planner, opened from a shoot (tests/sunPlanner.test.ts fires it)
  "sunPlanner.views": { pages: ["owner"], args: () => ({}) },
  "sunPlanner.shoots": { pages: ["owner"], args: () => ({}) }, // the shoots a view can be saved to
  "vendorSun.views": { pages: ["vendor"], args: () => "skip" }, // the crew's views, for one business
  "workNotes.choices": { pages: ["owner"], args: () => "skip" },
  // Marketing (D242): each page asks its list on load; one record, a search and the pickers need something open.
  "mktFiles.homes": { pages: ["owner"], args: () => "skip" },
  "mktIdeas.list": { pages: ["owner"], args: () => ({}) },
  "mktIdeas.search": { pages: ["owner"], args: () => "skip" },
  "mktIdeas.get": { pages: ["owner"], args: () => "skip" },
  "mktKits.list": { pages: ["owner"], args: () => ({}) },
  "mktKits.get": { pages: ["owner"], args: () => "skip" },
  "mktKits.choices": { pages: ["owner"], args: () => "skip" },
  "mktJournal.list": { pages: ["owner"], args: () => ({}) },
  "mktJournal.search": { pages: ["owner"], args: () => "skip" },
  "mktJournal.get": { pages: ["owner"], args: () => "skip" },
  "mktPackets.list": { pages: ["owner"], args: () => ({}) },
  "mktPackets.get": { pages: ["owner"], args: () => "skip" },
  "mktPackets.choices": { pages: ["owner"], args: () => "skip" },
  "mktPackets.shared": { pages: ["share"], args: () => ({ token: "x".repeat(24) }) }, // /pk/<token>
  "mktThreads.list": { pages: ["owner"], args: () => ({}) },
  "mktThreads.get": { pages: ["owner"], args: () => "skip" },
  "mktThreads.preview": { pages: ["owner"], args: () => "skip" },
  "mktPeople.list": { pages: ["owner"], args: () => ({}) },
  "mktPeople.reach": { pages: ["owner"], args: () => ({ tags: [] }) },
  "mktPeople.fromClients": { pages: ["owner"], args: () => "skip" },
  "mktFlow.list": { pages: ["owner"], args: () => ({}) },
  "mktFlow.get": { pages: ["owner"], args: () => "skip" },
  "mktFlow.run": { pages: ["owner"], args: () => "skip" },
  // Budget (D241): each page's own query fires on load; one line, a file's check and the accountant's file need something opened.
  "budget.setup": { pages: ["owner"], args: () => ({}) },
  "budget.projectChoices": { pages: ["owner"], args: () => "skip" },
  "budget.overview": { pages: ["owner"], args: () => ({ from: "2026-01-01", to: "2026-12-31", tz: "America/Chicago" }) },
  "budget.transactions": { pages: ["owner"], args: () => ({ from: "2026-01-01", to: "2026-12-31", tz: "America/Chicago", show: "all", limit: 200 }) },
  "budget.entry": { pages: ["owner"], args: () => "skip" },
  "budget.budgets": { pages: ["owner"], args: () => ({ month: "2026-06", tz: "America/Chicago" }) },
  "budgetBank.banks": { pages: ["owner"], args: () => ({}) },
  "twoStep.mine": { pages: ["owner"], args: () => ({}) },
  "twoStep.adminLook": { pages: ["admin"], args: () => ({ email: "x@example.com" }) },
  "secondStep.state": { pages: ["owner"], args: () => ({}) },
  "budgetImport.preview": { pages: ["owner"], args: () => "skip" },
  "budgetImport.imports": { pages: ["owner"], args: () => ({}) },
  "budgetImport.rules": { pages: ["owner"], args: () => ({}) },
  "budgetTax.taxes": { pages: ["owner"], args: () => ({ year: 2026, tz: "America/Chicago" }) },
  "budgetTax.forAccountant": { pages: ["owner"], args: () => "skip" },
  "budgetTax.recurring": { pages: ["owner"], args: () => ({ tz: "America/Chicago" }) },
  // WP Meetings (M2): the same; an event's own meeting is asked for by the calendar's pop-up, which needs an event open.
  "meetings.list": { pages: ["owner"], args: () => ({}) },
  "meetings.search": { pages: ["owner"], args: () => "skip" },
  "meetings.get": { pages: ["owner"], args: () => "skip" },
  "meetings.linked": { pages: ["owner"], args: () => "skip" },
  "meetings.choices": { pages: ["owner"], args: () => "skip" },
  "meetings.forEvent": { pages: ["owner"], args: () => "skip" },
  "posts.list": { pages: ["owner"], args: () => ({}) }, // Marketing › Planner (MK2)
  "posts.get": { pages: ["owner"], args: () => "skip" },
  "posts.range": { pages: ["owner"], args: () => ({ from: "2026-11-29", to: "2027-01-02" }) }, // Marketing › Calendar (MK3)
  "posts.sources": { pages: ["owner"], args: () => "skip" },
  "posts.reviewVideos": { pages: ["owner"], args: () => "skip" },
  "social.accounts": { pages: ["owner"], args: () => ({}) }, // Settings › Integrations › Social posting (MK4)
  "lists.smart": { pages: ["owner"], args: () => ({ kind: "today" }) },
  "work.forClient": { pages: ["client"], args: () => ({}) }, // the client's Home
  "work.forVendor": { pages: ["vendor"], args: () => "skip" }, // the vendor's Home, for one business
  // Nov 16: How everything connects (Projects by client, Not attached, Attach / Move, a project's Move)
  "homes.projectsBoard": { pages: ["owner"], args: () => ({}) },
  "homes.loose": { pages: ["owner"], args: () => ({}) },
  "homes.clientChoices": { pages: ["owner"], args: () => ({}) },
  "homes.places": { pages: ["owner"], args: () => "skip" }, // the picker, for one kind
  "homes.projectMove": { pages: ["owner"], args: () => "skip" }, // the Move confirmation, for one project
  "callSheets.get": { pages: ["owner"], args: () => "skip" }, // the questions, the editor, Detail
  "callSheets.forClient": { pages: ["clientHome"], args: () => ({ callSheetId: "nope" }) }, // /call-sheets/<id>
  "callSheets.forClientProject": { pages: ["clientHome"], args: () => ({ projectId: "nope" }) }, // the client's project › Coming up
  "vendorPortal.callSheet": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only)
  "vendorPortal.callSheets": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only)
  // Phase 5b step 4: call-sheet guests. The link's page works signed out (anyone with a made-up token gets "missing");
  // the signed-in guest pages fire only for a guest login (tests/callSheetGuests.test.ts fires them as guests).
  "guests.intro": { pages: ["share", "signin"], args: () => ({ token: "x".repeat(24) }) }, // /guest/<token>, signed out
  "guests.home": { pages: ["owner"], args: () => "skip" }, // /guest (guest logins only)
  "guests.sheet": { pages: ["owner"], args: () => "skip" }, // /guest/<token> signed in (guest logins only)
  "footage.settings": { pages: ["owner"], args: () => ({}) }, // Settings › Payments › Footage storage
  "taxId.get": { pages: ["owner"], args: () => ({}) }, // Settings › Payments › Tax ID (Nov 21; the page only asks when the viewer is the owner)
  "footage.forProject": { pages: ["owner"], args: () => "skip" }, // project › Delivery › Raw footage storage
  "footage.forClientProject": { pages: ["clientHome"], args: () => ({ projectId: "nope" }) }, // the client's project › Raw footage
  "testimonials.projectsFor": { pages: ["owner"], args: () => "skip" }, // Post a note › Ask for a testimonial
  "testimonials.list": { pages: ["owner"], args: () => ({}) }, // Clients › Testimonials
  "testimonials.ask": { pages: ["clientHome"], args: () => ({ noteId: "nope" }) }, // /words/<note>, the client's testimonial form
  "fileRequests.forProject": { pages: ["owner"], args: () => "skip" }, // project Overview › Requests and brief (Phase 4)
  "fileRequests.forClientProject": { pages: ["clientHome"], args: () => ({ projectId: "nope" }) }, // the client's project › Coming up
  "fileRequests.page": { pages: ["clientHome"], args: () => ({ requestId: "nope" }) }, // /requests/<id>, the client's file request page
  "shoots.forProject": { pages: ["owner"], args: () => "skip" }, // project Overview › Shoots (Phase 4)
  "shoots.forClientProject": { pages: ["clientHome"], args: () => ({ projectId: "nope" }) }, // the client's project › Coming up
  "shoots.page": { pages: ["clientHome"], args: () => ({ shootId: "nope" }) }, // /shoots/<id>, the client's shoot page
  "vendorPayouts.status": { pages: ["owner"], args: () => "skip" }, // Settings › Payments › Vendor payouts; a vendor invoice (Nov 2)
  "vendorPayouts.forInvoice": { pages: ["owner"], args: () => "skip" }, // a vendor invoice: Pay in portal (Nov 2)
  "vendorPayouts.mine": { pages: ["owner"], args: () => "skip" }, // the vendor side (vendors only): Settings › Direct deposit
  "proposals.page": { pages: ["share"], args: () => ({ token: "x".repeat(24) }) }, // /p/<token>, no account (D73)
  "briefings.page": { pages: ["share"], args: () => ({ token: "x".repeat(24) }) }, // /b/<token>, no account (D147)
  "signCopies.page": { pages: ["share"], args: () => ({ token: "x".repeat(24) }) }, // /c/<token> on the sign host, no account (D160)
  "brandKit.get": { pages: ["owner"], args: () => "skip" }, // Settings › Brand kit, a company's Brand kit tab (Phase 3b)
  "subscriptions.get": { pages: ["owner"], args: () => "skip" }, // a subscription
  "subscriptions.page": { pages: ["share"], args: () => ({ token: "not-a-real-token-xx" }) }, // /sub/<token>, the client's page (with or without an account)
  "subscriptions.mine": { pages: ["clientHome"], args: () => ({}) }, // the client's Payments › Subscriptions
  "plans.get": { pages: ["owner"], args: () => "skip" }, // a plan
  "invoices.forProject": { pages: ["owner"], args: () => "skip" }, // project page › Invoices
  "invoices.finalOptions": { pages: ["owner"], args: () => "skip" }, // project page › Invoices (final from a contract)
  "invoices.get": { pages: ["owner"], args: () => "skip" }, // one invoice
  "invoices.options": { pages: ["owner"], args: () => "skip" }, // New invoice
  "pastInvoices.list": { pages: ["owner"], args: () => "skip" }, // Dec 9: a client's page, invoices recorded from outside the portal
  "activity.feed": { pages: ["owner"], args: () => "skip" },
  "activity.recent": { pages: ["owner"], args: () => "skip" }, // back-office Home
  "home.needs": { pages: ["owner"], args: () => "skip" }, // back-office Home
  "clients.directory": { pages: ["owner"], args: () => "skip" }, // Home and Clients
  // D248 step 5: linking (the project page's linked items, the Link an item picker, a task's other projects)
  "links.forProject": { pages: ["owner"], args: () => "skip" },
  "projectItems.forProject": { pages: ["owner"], args: () => "skip" },
  "links.candidates": { pages: ["owner"], args: () => "skip" },
  "links.of": { pages: ["owner"], args: () => "skip" },
  "clients.menu": { pages: ["owner"], args: () => "skip" }, // D247: the owner side's menu (Clients › client › project) and the Clients page
  "clients.page": { pages: ["owner"], args: () => "skip" }, // client page
  "inbox.forClient": { pages: ["owner"], args: () => "skip" }, // client page › Their Inbox
  "inbox.noteDetail": { pages: ["owner"], args: () => "skip" }, // Post a note, Sent › note
  "inbox.noteRecipients": { pages: ["owner"], args: () => "skip" }, // Post a note
  "inbox.sent": { pages: ["owner"], args: () => "skip" }, // Sent
  "clients.listInvites": { pages: ["owner"], args: () => "skip" },
  "dropbox.status": { pages: ["owner"], args: () => "skip" },
  "dropbox.flagged": { pages: ["owner"], args: () => "skip" },
  "register.sheetKey": { pages: ["owner"], args: () => "skip" },
  "shares.list": { pages: ["owner"], args: () => "skip" },
  "shares.activity": { pages: ["owner"], args: () => "skip" },
  "shares.forTarget": { pages: ["owner"], args: () => "skip" },
  // Wrangler Sign (S1): the Contracts pages only render for the owner; the signing page (S2) uses plain HTTP requests, not queries.
  "sign.list": { pages: ["owner"], args: () => "skip" },
  "wsArchive.status": { pages: ["owner"], args: () => "skip" },
  "portalKeys.listKeys": { pages: ["owner"], args: () => "skip" }, // Phase 8a: Settings › Claude connectors (owner only)
  "confirm.get": { pages: ["owner"], args: () => "skip" }, // Phase 8a: /confirm/<id> (owner only; tested in portalMcp.test.ts)
  "confirm.waiting": { pages: ["owner"], args: () => ({}) }, // Phase 8a: the Dashboard's waiting card ([] for a team member)
  "sign.get": { pages: ["owner"], args: () => "skip" },
  "sign.ownerSignature": { pages: ["owner"], args: () => "skip" },
  "sign.requestsFor": { pages: ["owner"], args: () => "skip" },
  "sign.pendingRequests": { pages: ["owner"], args: () => "skip" },
  // The doc builder (B1–B3): owner-only pages.
  "builder.fileUrls": { pages: ["owner"], args: () => "skip" },
  "builder.getBuild": { pages: ["owner"], args: () => "skip" },
  "builder.getProfile": { pages: ["owner"], args: () => "skip" },
  "builder.getTemplate": { pages: ["owner"], args: () => "skip" },
  "builder.listBuilds": { pages: ["owner"], args: () => "skip" },
  "builder.listClauses": { pages: ["owner"], args: () => "skip" },
  "builder.listFonts": { pages: ["owner"], args: () => "skip" },
  "builder.listStyles": { pages: ["owner"], args: () => "skip" },
  "builder.listTemplates": { pages: ["owner"], args: () => "skip" },
};

async function setup() {
  const t = convexTest(schema, modules);
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
  const ids = await t.run(async (ctx) => {
    const owner = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
    const client = await ctx.db.insert("users", { email: "john@example.com", name: "John", role: "client" });
    await ctx.db.insert("invites", { email: "john@example.com", createdAt: 0, acceptedAt: 0, userId: client });
    const stranger = await ctx.db.insert("users", { email: "nobody@example.com", name: "Nobody" });
    const sess = async (userId: Id<"users">) => `${userId}|${await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 3_600_000 })}`;
    const now = Date.now();
    const projectId = await ctx.db.insert("projects", { name: "Arizona", jobNumber: "26210", client: "4M LC", createdAt: now });
    const videoId = await ctx.db.insert("videos", { projectId, title: "LC Arizona", createdAt: now, updatedAt: now });
    const versionId = await ctx.db.insert("versions", { videoId, number: 1, status: "ready", bunnyGuid: "guid-1", fileName: "00001_LCArizona_v1.mp4", startTimecode: "01:00:00:00", createdAt: now, frameCount: 480, mp4Heights: [360, 1080, 2160], fpsNum: 24000, fpsDen: 1001 } as never);
    await ctx.db.insert("notes", { versionId, videoId, kind: "frame", inFrame: 10, text: "shared", status: "open", authorName: "Heston", authorId: owner, visibility: "shared", createdAt: now, updatedAt: now } as never);
    await ctx.db.insert("transcripts", { versionId, status: "done", wordCount: 3, attempts: 1, updatedAt: now });
    await ctx.db.insert("waveforms", { versionId, status: "done", rate: 20, seconds: 4, peaks: new Uint8Array([1, 2, 3]).buffer, attempts: 1, updatedAt: now });
    return { projectId, videoId, versionId, ownerSub: await sess(owner), clientSub: await sess(client), strangerSub: await sess(stranger) };
  });
  const me = t.withIdentity({ subject: ids.ownerSub });
  const base = { allVersions: true, downloads: true, emailNewVersions: false };
  const comment = await me.mutation(api.shares.create, { target: { kind: "video", videoId: ids.videoId }, ...base, access: "comment", who: "link" });
  const view = await me.mutation(api.shares.create, { target: { kind: "project", projectId: ids.projectId }, ...base, access: "view", who: "link" });
  const pass = await me.mutation(api.shares.create, { target: { kind: "video", videoId: ids.videoId }, ...base, access: "comment", who: "link", passcode: "coffeecup" });
  const invited = await me.mutation(api.shares.create, { target: { kind: "client", client: "4M LC" }, ...base, access: "comment", who: "invited", emails: ["john@example.com"] });
  const proof = await t.mutation(api.shares.unlock, { token: pass.token, passcode: "coffeecup" });
  return { t, ids, me, comment, view, pass: { token: pass.token, proof: (proof as { proof?: string }).proof! }, invited, client: t.withIdentity({ subject: ids.clientSub }), stranger: t.withIdentity({ subject: ids.strangerSub }) };
}

function callOf(as: ReturnType<typeof convexTest>, key: string) {
  const [mod, fn] = key.split(".");
  const ref = (api as unknown as Record<string, Record<string, unknown>>)[mod]?.[fn];
  if (!ref) throw new Error(`no such function ${key}`);
  return (args: Record<string, unknown>) => as.query(ref as never, args as never);
}

describe("every query the pages fire answers for everyone who can see the page", () => {
  test("every useQuery in src/ is classified here", () => {
    const inSource = queriesInSource(); // read once: it opens every file in src/
    const missing = [...inSource.keys()].sort().filter((k) => !(k in PAGES));
    const stale = Object.keys(PAGES).filter((k) => !inSource.has(k));
    expect({ missing, stale }).toEqual({ missing: [], stale: [] });
  });

  type Case = { name: string; pages: Page[]; as: (s: Awaited<ReturnType<typeof setup>>) => ReturnType<typeof convexTest>; share: (s: Awaited<ReturnType<typeof setup>>) => Share | null };
  const guest = (token: string, passcode?: string): Share => ({ token, passcode, guestKey: "gk-pat", guestName: "Pat" });
  const CASES: Case[] = [
    { name: "a guest on a comment link (video page)", pages: ["share", "video"], as: (s) => s.t, share: (s) => guest(s.comment.token) },
    { name: "a guest on a view-only project link (list, then video page)", pages: ["share", "video"], as: (s) => s.t, share: (s) => guest(s.view.token) },
    { name: "a guest on a passcode link, after the passcode (video page)", pages: ["share", "video"], as: (s) => s.t, share: (s) => guest(s.pass.token, s.pass.proof) },
    { name: "an invited client on their client link (list, then video page)", pages: ["share", "video"], as: (s) => s.client, share: (s) => ({ token: s.invited.token }) },
    { name: "a signed-in client on the site itself (their home)", pages: ["clientHome"], as: (s) => s.client, share: () => null },
    { name: "a stranger who signed up but isn't invited (sign-in / not-allowed page)", pages: ["signin"], as: (s) => s.stranger, share: () => null },
    { name: "someone not signed in on the site itself (sign-in page)", pages: ["signin"], as: (s) => s.t, share: () => null },
  ];

  for (const c of CASES) {
    test(c.name, async () => {
      const s = await setup();
      const as = c.as(s);
      const share = c.share(s);
      const refused: string[] = [];
      for (const [key, spec] of Object.entries(PAGES)) {
        if (!spec.pages.some((p) => c.pages.includes(p))) continue;
        const args = spec.args(s.ids, share);
        if (args === "skip") continue;
        try { await callOf(as, key)(args); }
        catch (e) { refused.push(`${key}: ${(e as Error).message.slice(0, 100)}`); }
      }
      expect(refused).toEqual([]);
    });
  }

  test("the share page's own answer is 'ok' for each of those links", async () => {
    const s = await setup();
    expect((await s.t.query(api.shares.open, { token: s.comment.token })).state).toBe("ok");
    expect((await s.t.query(api.shares.open, { token: s.view.token })).state).toBe("ok");
    expect((await s.t.query(api.shares.open, { token: s.pass.token, passcode: s.pass.proof })).state).toBe("ok");
    expect((await s.t.query(api.shares.open, { token: s.pass.token })).state).toBe("passcode");
    expect((await s.client.query(api.shares.open, { token: s.invited.token })).state).toBe("ok");
    expect((await s.t.query(api.shares.open, { token: s.invited.token })).state).toBe("signin");
    // An account that isn't a client (signed up, never invited) is asked to sign in with the invited email.
    expect((await s.stranger.query(api.shares.open, { token: s.invited.token })).state).toBe("signin");
  });
});
