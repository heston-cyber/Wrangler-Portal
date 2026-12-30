// Phase 8b (Heston, Nov 18, D208/D209): the connector runs the site's own functions as the business owner, so a change
// made by Claude goes through exactly the checks, privacy rules and side effects Heston's own click does. Around every
// such run sits a guard that sees everything the run would send to someone: a scheduled email or message job, an Inbox
// post, a review or portal invite, a calendar invite. Claude's direct changes may send nothing (the run is undone and
// Claude is told what it would have sent); what Heston asks for in the chat goes at once.
// C-197 (Heston, Dec 28): whoever asked, nothing about money leaves through here. An email about a contract, an invoice,
// a quote, a proposal or a payment is refused, and so is anything holding a link to one (lib/moneyGuard.ts). A job this
// file doesn't know is refused too, so a new kind of email can't slip out before someone has said which kind it is.
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { portalPeople } from "../projects";
import { BUSINESS_TABLES } from "./tenancy";
import { MONEY_KEPT_OUT, MONEY_REFUSED, moneyLinkInAny, paperIn } from "./moneyGuard";

// ---------------- what a run sends ----------------

export type Outbound = { what: string; to: string[] };

/** Jobs that reach no one outside the business: the owner's own calendar copy (its invites are checked on the row),
 *  looking up a place's map position, a forecast, a link's own expiry clock, the owner's own bell. */
const QUIET_JOBS = new Set(["calendarSync:push", "calendarSync:pushDates", "calendarSync:purge", "calendarSync:pull", "places:locate", "callSheets:weatherOne", "briefings:expiryTick", "bell:post",
  "delivery:sweep", "deliveryMedia:settle", "deliveryMedia:large", // clearing up after files taken off a delivery; the small pictures of new ones
  "taskReminders:runDue", // the reminder job, a little early: only the team's own reminders, never a client's or vendor's
  "stills:cleanup", // a deleted video's stills and stream files: tidying, sends nothing
  "testimonials:saveToDropbox", // a copy for Heston's own vault
  // C-197: the rest of the site. Clearing up, the owner's own copies of things, and readings that reach nobody.
  "boards:dropEvents", "workNotes:dropGone", "meetings:dropGone", "meetings:leaveAccount", "calendarAccounts:purge", "mktFiles:dropGone", "pictures:emptied", "pictures:unlinked", "sign:deletePreview",
  "dropbox:sync", "dropbox:importFile", "dropbox:repathMore", "dropbox:revokeLink", "dropbox:revokeForVersion", "dropboxOut:makeAll", "dropboxOut:push",
  "reviewFiles:copy", "reviewFiles:startScrub", "reviewFiles:pollScrub", "transcribe:run", "waveform:run", "linkPreview:look", "linkPreview:small", "downloads:purgeShare",
  "uploads:countFrames", "uploads:leftBehind", "uploads:poll", "uploads:refreshHeights", "uploads:stageCheck",
  "calendarSync:sweep", "calendarSync:dropZoomMeeting", "calendarAccounts:pull", "calendarAccounts:push", "calendarAccounts:sweep", "budgetBank:settle",
  "proposals:expiryTick", "calls:readBusy", "wsArchive:archivePending"]);

/** C-197: emails that are about money. Only Heston sends these, whatever starts them: the connector is refused. */
export const MONEY_JOBS = new Set(["invoicePay:sendInvoiceEmail", "invoicePay:sync", "invoiceReminders:sendReminderEmail", "invoiceReminders:sendReceipt", "invoiceReminders:sendFailed",
  "subscriptions:sendCancelled", "subscriptions:sendStartedEmail", "subscriptions:onFailed", "subscriptions:sync", "subscriptions:importInvoice", "taxId:tidyLater", "payments:ensureDomain", "payments:refreshFor",
  "vendorPayments:mailApproved", "vendorPayments:mailDeclined", "vendorPayments:mailPaid", "vendorPayouts:mailOwner", "vendorPayouts:mailSetup", "vendorPayouts:mailVendorPaid", "vendorPayouts:mailVendorReturned",
  "footage:mailOffer", "footage:mailOwner", "footage:mailEnded", "footage:mailLatePaid", "footage:mailUnpaid", "quotes:tellOwner", "proposals:tellOwner",
  "signing:emailInvite", "signing:notifyOwner", "signCopies:email", "signDone:finish"]);
/** The same by the kind an email is logged as (invoicePay.claimEmail), for one sent from inside an action. */
export const MONEY_MAIL = /quote|proposal|invoice|receipt|subscription|pay(ment|out)|paid|footage|sign(ing|ature|ed)|contract/i;

const JOB_NAMES: Record<string, string> = {
  "callSheets:mail": "Call sheet email",
  "shoots:mailData": "Shoot email", "shoots:mailOwner": "Email to the owner about a shoot", "shoots:mail": "Shoot email",
  "bookings:mailOffer": "Booking offer email to the vendor", "bookings:mailCancelled": "Booking cancelled email to the vendor",
  "vendors:mailInvite": "Vendor portal invite email", "vendors:mailEmailChanged": "Email to the vendor about their address",
  "briefings:mail": "Briefing email", "emails:portalInvite": "Portal invite email", "shares:sendInviteEmail": "Review link email",
  "emails:newVersion": "New cut email", "emails:replyToNote": "Reply email",
  "vendorPayments:mailApproved": "Email to the vendor: invoice approved", "vendorPayments:mailDeclined": "Email to the vendor: invoice declined",
  "vendorPayments:mailPaid": "Email to the vendor: invoice paid", "vendorPayouts:mailSetup": "Email asking the vendor to set up direct deposit",
  "invoiceReminders:sendReminderEmail": "Invoice reminder email", "invoicePay:sendInvoiceEmail": "Invoice email", "messages:notify": "Email about the message", "calendar:resync": "Every shoot copied to the newly picked calendar", "footage:mailOffer": "Raw footage offer email",
  "team:inviteMail": "Team invite email", "briefs:mail": "Kickoff brief email", "briefs:mailOwner": "Email to the owner about a brief", "fileRequests:mail": "File request email", "fileRequests:mailOwner": "Email to the owner about files",
  "emails:noteEmails": "Email about the Inbox note", "emails:ownerAlert": "Email to the owner about a note", "slack:newNotes": "Slack message about new notes", "slack:versionReady": "Slack message about a new cut",
  "calls:mail": "Booking call email", "calls:confirm": "Booking call confirmation", "calls:confirmMove": "Booking call moved", "calls:dropEvent": "Booking call taken off the calendar", "calls:expire": "Booking call let go",
  "channelAlerts:hear": "Alert about the message to the people in it", "channelAlerts:ring": "Alert about the message to the people in it", "channelAlerts:mail": "Email about the message",
  "mktThreads:step": "Email blast", "mktThreads:watch": "Email blast", "publishRun:step": "Post to social media", "publish:again": "Post to social media", "publish:tell": "Alert about a post", "push:send": "Phone alert",
  "clientOnboard:mailOwner": "Email to the owner about a client", "testimonials:mailOwner": "Email to the owner about a testimonial", "downloads:notify": "Email to the owner about downloads",
  "vendorPortal:mailOwner": "Email to the owner about a vendor", "vendorPortal:mailAccepted": "Email to the owner about a booking",
};
export const JOB_KNOWN = (name: string) => QUIET_JOBS.has(name) || MONEY_JOBS.has(name) || name in JOB_NAMES || name === "calendar:syncShoot";
/** Something only Heston does: the run is undone and Claude is told so. */
export const ownerOnly = (why: string) => new ConvexError({ ownerOnly: true, why });


/** Tables whose new rows reach someone: their Inbox, an invite, a link with access. */
const REACHING_TABLES: Record<string, string> = {
  inboxItems: "Inbox post", shareMembers: "Review access", shares: "Review link", invites: "Portal invite", teamInvites: "Team invite",
  businessInvites: "Business invite", macDownloadPeople: "Mac download invite", emailLog: "Email", canvasPeople: "Canvas shared with a person", offerRecipients: "Quote or proposal sent",
  briefingRecipients: "Briefing sent", guestPasses: "Call sheet guest login", messages: "Message", deliveryLinks: "Delivery link",
  channelMessages: "Message in a channel", channelMembers: "Added to a channel", mktBlastSends: "Email blast", postSends: "Post to social media", projectTeam: "Added to a project", notes: "Review note",
};

/** Records whose own words go out when they're sent or shared: read for money links before anything leaves. */
const WORDS_TABLES = new Set(["notes", "replies", "inboxNotes", "messages", "briefings", "creativeDocs", "wsBuilds", "callSheets", "fileRequests", "briefs", "canvases", "shoots", "vendorBookings", "tasks", "channelMessages", "posts", "postBodies",
  "deliveryAssets", "deliveryFiles", "shotLists", "shots", "shotSetups", "channels", "channelPins", "deliveryComments", "places", "pictures", "luts", "recipes", "sunViews", "releases", "packLists", "packLines", "mktFlows",
  "mktBlasts", "mktIdeas", "mktKits", "mktArticles", "mktArticleBodies", "mktPackets", "workNotes", "workNoteBodies", "meetings", "meetingBodies", "calendarEvents", "deliveries", "deliveryItems", "brandKits", "versions", "videos", "placeLinks", "links", "listTemplates", "taskTemplates", "todoLists"]);
/** Where a record keeps its words when they aren't on it. */
const BODIES: Array<[string, string, string]> = [["posts", "postBodies", "by_post"], ["mktArticles", "mktArticleBodies", "by_article"], ["workNotes", "workNoteBodies", "by_note"], ["meetings", "meetingBodies", "by_meeting"]];

/** Records that hold no words or files of their own that go out with what names them: who and what they are is all that's
 *  used. Every business table is in one list or the other (tests/moneyGuard.test.ts MG6), so a new one is thought about. */
export const NO_WORDS = new Set(["invites", "shares", "shareMembers", "shareActivity", "views", "emailPrefs", "projects", "counters", "sheetKeys", "voiceUploads", "opens", "connectorKeys", "portalKeys", "pendingActions", "dropbox", "dropFiles", "transcripts", "waveforms", "clients", "stillFiles",
  // People, logins, alerts and counts; the team's own boards and comments; what clients and vendors sent in.
  "clientPeople", "inboxItems", "clientApprovals", "vendors", "canvasPeople", "boards", "boardEvents", "taskComments", "deliveryLinks", "vendorInvoices", "fileUploads", "calendars", "footageStorage", "testimonials", "zoomConnections", "calendarAccounts", "briefingRecipients",
  "gear", "gearMaintenance", "gearBookings", "callSettings", "calls", "msgThreads", "msgReads", "msgUploads", "teamInvites", "projectTeam", "auditLog", "bellItems", "dataExports", "colleagueRequests", "demoNotices", "downloads", "mktContacts", "mktBlastSends", "mktRuns", "deliveryUploads",
  "socialAccounts", "postSends", "channelMembers", "channelReads", "pictureFolders", "pictureLinks", "looksGone", "setupTracks",
  // Contracts, invoices, quotes and proposals themselves, and what the owner's money is made of: nothing here sends one, so what's in one isn't read.
  "wsDocuments", "wsTemplates", "wsClauses", "wsStyles", "wsProfile", "wsFonts", "wsConnectorKeys", "wsDropbox", "wsSignings", "wsVersions", "wsRequests", "wsOwnerSignatures", "wsCopies",
  "invoices", "pastInvoices", "plans", "products", "subscriptions", "deals", "estimates", "followUps", "ledgerEntries", "quotes", "proposals", "proposalFiles", "offerRecipients",
  "moneyAccounts", "moneyEntries", "moneyCategories", "moneyBudgets", "moneyRules", "moneyImports", "moneyBanks", "moneyTrips", "moneySettings"]);
export const HAS_WORDS = WORDS_TABLES;
/** What hangs off a record and goes out with it (review H2): a delivery's albums and files, a call sheet's shot list, what's
 *  pinned and said in a channel someone is added to. [the record, its children, their index, their field, the record's field] */
const CHILDREN: Array<[string, string, string, string, string?]> = [
  ["deliveries", "deliveryItems", "by_delivery", "deliveryId"], ["deliveries", "deliveryAssets", "by_delivery", "deliveryId"], ["projects", "deliveryFiles", "by_project", "projectId"],
  ["callSheets", "shotLists", "by_shoot", "shootId", "shootId"], ["shotLists", "shotSetups", "by_list", "listId"], ["shotLists", "shots", "by_list", "listId"],
  // Only for someone being let in: a new message isn't stopped by an old one of the owner's.
  ["channels", "channelPins", "by_channel", "channelId"], ["channels", "channelMessages", "by_channel", "channelId"]];
/** Records whose own files are shown with them: one that could be a contract stops it. */
const SHOWS_FILES = new Set(["canvases", "brandKits", "mktPackets", "mktArticles", "mktKits", "deliveryAssets", "deliveryFiles", "posts", "channelMessages", "inboxNotes", "messages"]);

/** What Claude itself is putting into a change: a money link, or a paper it uploaded. (The records it names aren't read:
 *  what the owner wrote there is theirs.) */
export async function moneyHandedIn(ctx: QueryCtx | MutationCtx, x: unknown): Promise<string | null> {
  const link = moneyLinkInAny(x);
  if (link) return link;
  const paper = paperIn(x);
  if (paper) return `a document (${paper}) that could be a contract or an invoice`;
  const files = new Set<string>();
  const walk = (y: unknown, depth = 0): void => {
    if (depth > 12 || y === null || y === undefined) return;
    if (typeof y === "string") { if (IDISH.test(y)) files.add(y); } else if (typeof y === "object") Object.values(y as object).forEach((z) => walk(z, depth + 1));
  };
  walk(x);
  let n = 0;
  for (const id of files) if (++n > 2000) return "more files than can be checked for contracts and invoices"; else if (await isPaper(ctx, id)) return A_PAPER;
  return null;
}
const IDISH = /^[A-Za-z0-9_;]{20,64}$/;
const A_PAPER = "a document (a PDF or office file) that could be a contract or an invoice";
async function isPaper(ctx: QueryCtx | MutationCtx, id: string): Promise<boolean> {
  const file = ctx.db.system.normalizeId("_storage", id);
  const meta = file ? await ctx.db.system.get(file) : null;
  return !!meta && !!paperIn({ storageId: id, type: meta.contentType ?? "" });
}

/** Whether anything here, or in the records it names, holds a money link or a document nobody can read from here.
 *  Called before anything the connector does reaches someone. `opens`: it lets someone in to what's already there. `done`: what this run has
 *  read already and found clean (a delivery of 600 photos is read once, not once for each person told). */
export async function moneyIn(ctx: QueryCtx | MutationCtx, x: unknown, opens = false, done?: Set<string>): Promise<string | null> {
  const direct = moneyLinkInAny(x);
  if (direct) return direct;
  const paper = paperIn(x);
  if (paper) return `a document (${paper}) that could be a contract or an invoice`;
  const mine = (ctx as { actFor?: Id<"businesses"> }).actFor; // another business's record is never looked into (the site function refuses it)
  const seen = new Set<string>(), queue: Array<[string, number]> = [];
  const add = (id: string, level: number) => { if (!seen.has(id) && !done?.has(id)) { seen.add(id); queue.push([id, level]); } };
  const collect = (y: unknown, level: number, depth = 0): void => {
    if (depth > 8 || y === null || y === undefined) return;
    if (typeof y === "string") {
      // A brand kit is named "kit:…", "client:…" or "business" (review H2).
      const kit = /^(?:kit|client):([A-Za-z0-9_;]{20,64})$/.exec(y);
      if (kit) add(y.startsWith("client:") ? y : kit[1]!, level);
      else if (y === "business" || IDISH.test(y)) add(y, level);
      return;
    }
    if (Array.isArray(y)) y.forEach((z) => collect(z, level, depth + 1));
    else if (typeof y === "object") Object.values(y).forEach((z) => collect(z, level, depth + 1));
  };
  /** One record's own words, and the files it shows. */
  const own = async (t: string, row: Record<string, unknown>): Promise<string | null> => {
    // A blast keeps the business's look with it (its logo is a portal file's address); a delivery's file, the small pictures made of it.
    const { brand: _look, previewId: _small, largeId: _large, ...rest } = row, d = t === "mktBlasts" || t === "deliveryAssets" ? rest : row;
    const hit = moneyLinkInAny(d);
    if (hit) return hit;
    if (!SHOWS_FILES.has(t)) return null;
    const named = paperIn(d);
    if (named) return `a document (${named}) that could be a contract or an invoice`;
    const ids = new Set<string>();
    const walk = (y: unknown, depth = 0): void => {
      if (depth > 12 || y === null || y === undefined) return;
      if (typeof y === "string") { if (IDISH.test(y)) ids.add(y); } else if (typeof y === "object") Object.values(y as object).forEach((z) => walk(z, depth + 1));
    };
    walk(d);
    for (const id of ids) if (await isPaper(ctx, id)) return A_PAPER;
    return null;
  };
  const rowsOf = async (table: string, index: string, field: string, id: unknown) => await (ctx.db.query(table as never) as unknown as { withIndex: (i: string, f: (q: { eq: (k: string, v: unknown) => unknown }) => unknown) => { take: (n: number) => Promise<Array<Record<string, unknown>>> } }).withIndex(index, (q) => q.eq(field, id)).take(MOST);
  collect(x, 0);
  let looked = 0;
  const half: string[] = [];
  while (queue.length) {
    if (looked++ >= 400) return TOO_MANY; // never waved through unread
    const [id, level] = queue.shift()!;
    if (level > 1) half.push(id); // what it points at isn't followed from here, so it isn't finished with
    if (id === "business" || id.startsWith("client:")) {
      const cid = id === "business" ? mine : ctx.db.normalizeId("clients", id.slice(7));
      const k = cid ? (await ctx.db.get(cid as never)) as Record<string, unknown> | null : null;
      const hit = k && (id === "business" || !mine || k.businessId === mine) ? await own("brandKits", { brandKit: k.brandKit }) : null;
      if (hit) return hit;
      continue;
    }
    if (await isPaper(ctx, id)) return A_PAPER;
    for (const t of BUSINESS_TABLES) {
      const nid = ctx.db.normalizeId(t as never, id);
      if (!nid) continue;
      if (!opens && WHOLE.has(t)) { seen.delete(id); break; }
      const kids = CHILDREN.filter(([of]) => of === t);
      if (!WORDS_TABLES.has(t) && !kids.length) break;
      const d = (await ctx.db.get(nid)) as Record<string, unknown> | null;
      if (!d || (mine && d.businessId !== mine)) break;
      const hit = WORDS_TABLES.has(t) ? await own(t, d) : null;
      if (hit) return hit;
      for (const [of, body, index] of BODIES) if (of === t) {
        const inBody = moneyLinkInAny(await rowsOf(body, index, index.slice(3) + "Id", nid));
        if (inBody) return inBody;
      }
      for (const [, child, index, field, from] of kids) {
        const rows = from && !d[from] ? [] : await rowsOf(child, index, field, from ? d[from] : nid);
        if (rows.length >= MOST) return TOO_MANY;
        for (const row of rows) {
          const inRow = await own(child, row);
          if (inRow) return inRow;
          if (CHILDREN.some(([c]) => c === child)) add(String(row._id), level + 1);
        }
      }
      // Its page's text, and what a packet or a board points at (each with a page of its own).
      if (level < 2) collect([d.buildId, d.noteId, d.docId, ...(Array.isArray(d.items) ? (d.items as Array<Record<string, unknown> | null>).flatMap((i) => [i?.ref, i?.docId]) : [])], level + 1);
      break;
    }
  }
  if (done) for (const id of seen) if (!half.includes(id)) done.add(id);
  return null;
}

/** What people outside can see as it stands, or as soon as something is shared: whatever is written here is read as it's
 *  written, whichever action does it and wherever the words came from (second review, Dec 30: a pay link kept in a
 *  questionnaire's answer or a lead's name, then copied by another action into a client's kit or an email). */
export const ON_SHOW = new Set(["businesses", "clients", "clientPeople", "projects", "vendors", "msgThreads", "brandKits", "canvases", "mktPackets", "mktArticles", "mktArticleBodies", "deliveries", "deliveryItems", "deliveryAssets", "deliveryFiles",
  "shotLists", "shots", "shotSetups", "channels", "channelPins", "videos", "creativeDocs", "posts", "postBodies", "places", "fileRequests", "callSheets", "callSettings"]);
/** The new words and files in what's being written (what was there before is the owner's) that hold a money link or a paper. */
async function newMoney(ctx: MutationCtx, value: unknown, was: unknown): Promise<string | null> {
  const old = new Set<string>();
  const strings = (y: unknown, each: (s: string) => void, depth = 0): void => {
    if (depth > 40 || y === null || y === undefined) return;
    if (typeof y === "string") each(y); else if (typeof y === "object") Object.values(y as object).forEach((z) => strings(z, each, depth + 1));
  };
  strings(was, (x) => old.add(x));
  const fresh = (y: unknown, depth = 0): unknown => (typeof y === "string" ? (old.has(y) ? "" : y) : depth > 40 || !y || typeof y !== "object" ? y : Array.isArray(y) ? y.map((z) => fresh(z, depth + 1)) : Object.fromEntries(Object.entries(y).map(([k, z]) => [k, fresh(z, depth + 1)])));
  return await moneyHandedIn(ctx, fresh(value));
}
/** Read only when someone is being shown what's already in them (`opens`): everything else that names one is about itself. */
const WHOLE = new Set(["channels", "projects"]);
const MOST = 2000;
const TOO_MANY = "more records than can be checked for contracts and pay links";

const EMAIL = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

/** The most people one line lists; past it the line says how many more, so it still can't be confirmed unseen. */
const MAX_PEOPLE = 2000;
const ADDRESS_KEYS = /^(email|emails|to|cc|bcc|guests|recipients|attendees|address)$/i;

/** The people a job's arguments or a row name: "Name <email>" where both are there, else the address. Review H1:
 *  every value under an address field counts, whatever its shape (the site accepts looser addresses than a strict
 *  pattern would), and loose text that looks like an address counts too. */
export function peopleIn(x: unknown, out = new Set<string>(), depth = 0, underAddress = false): Set<string> {
  if (depth > 8 || x === null || x === undefined) return out;
  const add = (v: string) => { if (out.size < MAX_PEOPLE) out.add(v); else out.add("(and more)"); };
  if (typeof x === "string") {
    const t = x.trim();
    if (t && (underAddress ? t.includes("@") : /^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(t))) add(t.toLowerCase());
    return out;
  }
  if (Array.isArray(x)) { for (const y of x) peopleIn(y, out, depth + 1, underAddress); return out; }
  if (typeof x === "object") {
    const o = x as Record<string, unknown>;
    if (typeof o.email === "string" && o.email.trim()) {
      const e = o.email.trim().toLowerCase();
      add(typeof o.name === "string" && o.name.trim() ? `${o.name.trim().slice(0, 60)} <${e}>` : e);
    }
    for (const [k, y] of Object.entries(o)) if (k !== "email") peopleIn(y, out, depth + 1, ADDRESS_KEYS.test(k));
  }
  return out;
}

/** One line per kind of thing sent, its people sorted (so two runs compare equal when they reach the same people). */
export function summarize(list: Outbound[]): Outbound[] {
  const by = new Map<string, Set<string>>();
  for (const o of list) { const s = by.get(o.what) ?? new Set<string>(); for (const t of o.to) s.add(t); by.set(o.what, s); }
  return [...by.entries()].map(([what, s]) => ({ what, to: [...s].sort() })).sort((a, b) => a.what.localeCompare(b.what));
}

/**
 * A context whose scheduler and database note everything that would reach someone. The run itself goes ahead as usual;
 * the caller decides afterwards (undo by throwing, or compare with what was asked).
 */
/** Records a job names only by id that hold the people it goes to (a booking's vendor, a vendor, a client's person). */
const PEOPLE_TABLES = ["vendors", "vendorBookings", "vendorInvoices", "invoices", "clientPeople", "users", "memberships", "invites", "teamInvites", "canvasPeople", "guestPasses"] as const;

/** Who a shoot's Google event invites (as calendar.eventFor works it out). */
async function shootInvitees(ctx: MutationCtx, shootId: string): Promise<string[]> {
  const sid = ctx.db.normalizeId("shoots", shootId);
  const s = sid ? await ctx.db.get(sid) : null;
  if (!s) return [];
  // Re-review Med-3: this business's own calendar connection, never the first in the deployment.
  const biz = s.businessId ?? null;
  const c = biz ? await ctx.db.query("calendars").withIndex("by_business", (q) => q.eq("businessId", biz)).first() : null;
  const p = s.projectId ? await ctx.db.get(s.projectId) : null;
  // Re-review L6: a shoot coming off the calendar (cancelled, unticked) emails its guests a cancellation too.
  if (!c?.calendarId || !p || (!s.calendar && !s.calendarEvent)) return [];
  const out = new Set<string>();
  if (c.inviteVendors) for (const m of s.crew) if (m.vendorId) { const vd = await ctx.db.get(m.vendorId); if (vd?.email) out.add(vd.email.toLowerCase()); }
  if (c.inviteClient && !s.clientHold) for (const x of await portalPeople(ctx, p)) out.add(x.email.toLowerCase());
  return [...out];
}

export function recording<C extends MutationCtx>(ctx: C, seen: Outbound[], done = new Set<string>()): C {
  const note = (what: string, payload: unknown) => seen.push({ what, to: [...peopleIn(payload)] });
  // C-197: what goes out is read for money links first; one that holds any is refused, and the whole run is undone.
  const check = async (payload: unknown, opens = false) => { const hit = await moneyIn(ctx, payload, opens, done); if (hit) throw ownerOnly(MONEY_REFUSED(hit)); };
  const read = new Set<string>();
  const idsIn = (x: unknown, out: string[] = [], depth = 0): string[] => {
    if (depth > 4 || out.length > 20) return out;
    if (typeof x === "string") out.push(x);
    else if (Array.isArray(x)) x.forEach((y) => idsIn(y, out, depth + 1));
    else if (x && typeof x === "object") Object.values(x).forEach((y) => idsIn(y, out, depth + 1));
    return out;
  };
  const job = async (f: unknown, a: unknown) => {
    let name = "";
    try { name = getFunctionName(f as never); } catch { name = "a job"; }
    if (QUIET_JOBS.has(name)) return;
    if (MONEY_JOBS.has(name)) throw ownerOnly(`This would send ${JOB_NAMES[name] ? `the ${JOB_NAMES[name].toLowerCase()}` : "something about a contract or a payment"}. Only the owner sends contracts, invoices, quotes, proposals and anything to do with paying.`);
    if (!JOB_KNOWN(name)) throw ownerOnly("The connector doesn't know what this would send, so it isn't done here.");
    // Review M5: a shoot's calendar sync with invites works out its guests later; work them out now, as it will.
    if (name === "calendar:syncShoot") {
      const sa = a as { shootId?: string; sendUpdates?: string };
      if (sa?.sendUpdates !== "all" || !sa.shootId) return;
      const to = await shootInvitees(ctx, sa.shootId);
      if (to.length) { await check({ shootId: sa.shootId }); seen.push({ what: "Calendar invite from Google", to }); }
      return;
    }
    await check(a);
    const people = peopleIn(a);
    for (const id of idsIn(a)) for (const t of PEOPLE_TABLES) {
      if (!ctx.db.normalizeId(t, id)) continue;
      const d = (await ctx.db.get(id as never)) as Record<string, unknown> | null;
      if (d) peopleIn(d, people);
      if (d && typeof d.vendorId === "string") peopleIn(await ctx.db.get(d.vendorId as never), people);
      break;
    }
    seen.push({ what: JOB_NAMES[name] ?? `Sends something (${name})`, to: [...people] });
  };
  const scheduler = new Proxy(ctx.scheduler, {
    get(t, prop, r) {
      if (prop === "runAfter") return async (d: number, f: never, a?: unknown) => { await job(f, a); return t.runAfter(d, f, a as never); };
      if (prop === "runAt") return async (d: number | Date, f: never, a?: unknown) => { await job(f, a); return t.runAt(d, f, a as never); };
      const v = Reflect.get(t, prop, r);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  const calendarInvite = async (doc: Record<string, unknown>, was?: Record<string, unknown> | null) => {
    const guests = [was?.guests, doc.guests].flatMap((g) => (Array.isArray(g) ? g : [])); // one taken off is told too
    if (doc.sendUpdates !== "all" || !guests.length) return;
    await check(doc); // Google emails its title, place and notes to the guests
    note("Calendar invite or update from Google", guests);
  };
  const shown = async (table: string, value: unknown, was: Record<string, unknown> | null) => {
    if (!ON_SHOW.has(table) && !(table === "wsTemplates" && ((value as { kind?: string }).kind ?? was?.kind) === "guide")) return; // a help guide is what clients and vendors read
    const hit = await newMoney(ctx, value, was);
    if (hit) throw ownerOnly(MONEY_KEPT_OUT(hit));
  };
  const db = ctx.db;
  const gdb = new Proxy(db, {
    get(t, prop, r) {
      if (prop === "insert") return async (table: string, doc: Record<string, unknown>) => {
        await shown(table, doc, null);
        // A call-sheet guest's pass is made when they're added and reaches them only once the sheet is sent to them.
        // A message row names its sender, not who it reaches (messages.send's own page lists them, 8d review M1).
        if (table === "offerRecipients" && Number(doc.sentAt) > Date.now() - 60_000) throw ownerOnly("This would send a quote or a proposal. Only the owner sends those.");
        if (table === "emailLog" && MONEY_MAIL.test(String(doc.kind ?? ""))) throw ownerOnly("This would send an email about a contract or a payment. Only the owner sends those.");
        if (REACHING_TABLES[table] && table !== "guestPasses") {
          // An email blast is one letter to many people: the letter is read once, not once for each of them.
          const letter = table === "mktBlastSends" ? String(doc.blastId) : null;
          if (!letter || !read.has(letter)) await check(letter ? { blastId: letter } : doc, table === "channelMembers");
          if (letter) read.add(letter);
        }
        if (REACHING_TABLES[table] && !(table === "guestPasses" && !doc.sentAt)) note(REACHING_TABLES[table], table === "messages" ? {} : doc);
        if (table === "calendarEvents") await calendarInvite(doc);
        return t.insert(table as never, doc as never);
      };
      if (prop === "patch" || prop === "replace") return async (a0: unknown, a1: unknown, a2?: unknown) => {
        const [table, id, value] = a2 === undefined ? [null, a0, a1] : [a0 as string, a1, a2];
        const isCal = table === "calendarEvents" || (!table && t.normalizeId("calendarEvents", id as string));
        if (isCal) {
          const cur = (await t.get(id as never)) as Record<string, unknown> | null;
          await calendarInvite({ ...(cur ?? {}), ...(value as Record<string, unknown>) }, cur);
        }
        const on = table ?? [...ON_SHOW, "wsTemplates"].find((x) => t.normalizeId(x as never, id as string));
        if (on && (ON_SHOW.has(on) || on === "wsTemplates")) await shown(on, value, (await t.get(id as never)) as Record<string, unknown> | null);
        if (typeof id === "string") done.delete(id);
        const fn = (t as unknown as Record<string, (...x: unknown[]) => unknown>)[prop as string];
        return a2 === undefined ? fn.call(t, id, value) : fn.call(t, table, id, value);
      };
      const v = Reflect.get(t, prop, r);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return { ...ctx, scheduler, db: gdb } as C;
}

// ---------------- acting as the business owner ----------------

/**
 * The owner of this business, as a signed-in caller would be: the one who made the key (C-197 review: with two owners,
 * one's key must never open the other's private notes and messages), or for a key with no maker (the self-test's) the
 * earliest live owner. Checked afterwards with the site's own viewerOf and scope (siteRun.ts).
 */
export async function ownerUserOf(ctx: QueryCtx | MutationCtx, biz: Id<"businesses">, by?: Id<"users">): Promise<Id<"users">> {
  const ms = (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", biz)).collect()).filter((m) => m.role === "owner" && !m.revokedAt).sort((a, b) => a.createdAt - b.createdAt);
  const emails = ms.map((m) => m.email.toLowerCase());
  if (by) {
    const u = await ctx.db.get(by), e = u?.email?.toLowerCase();
    if (!u || !e || !emails.includes(e) || u.role === "guest" || u.role === "admin") throw new ConvexError("The owner who made this key doesn't own this business now.");
    return u._id;
  }
  for (const e of emails) {
    const u = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", e)).first();
    if (u && u.role !== "guest" && u.role !== "admin") return u._id;
  }
  throw new ConvexError("This business's owner hasn't signed in to the site yet, so the connector can't act for them.");
}

/** A context signed in as that login, as this business's owner (MT3: they may own others), marked as Claude's (Activity lines say "Claude"). No session: nothing per-device. */
export function asUser<C extends QueryCtx | MutationCtx>(ctx: C, userId: Id<"users">, actFor: Id<"businesses">): C {
  const identity = { subject: userId as string, issuer: "wrangler-portal-connector", tokenIdentifier: `wrangler-portal-connector|${userId}` };
  // Review L7: a nested run would lose this sign-in and the guard, so none is allowed.
  const no = async () => { throw new ConvexError("That can't be done through the connector."); };
  return { ...ctx, auth: { ...ctx.auth, getUserIdentity: async () => identity }, actFor, viaClaude: true, runQuery: no, runMutation: no, runAction: no } as C;
}

// ---------------- arguments, checked as Convex would ----------------

type VJson = { type: string; value?: unknown; tableName?: string; keys?: VJson; values?: { fieldType: VJson; optional: boolean } };

/** The reason these arguments don't fit the function's validator, or null. (Convex checks this before a call; a run
 *  through the handler doesn't, so it's done here.) */
export function argsProblem(v: VJson, x: unknown, at = "args", isId?: (table: string, id: string) => boolean): string | null {
  const bad = (want: string) => `${at} should be ${want}`;
  switch (v.type) {
    case "any": return null;
    case "null": return x === null ? null : bad("null");
    case "number": return typeof x === "number" && Number.isFinite(x) ? null : bad("a number");
    case "bigint": return typeof x === "bigint" ? null : bad("a whole number");
    case "boolean": return typeof x === "boolean" ? null : bad("true or false");
    case "string": return typeof x === "string" ? null : bad("text");
    case "bytes": return bad("bytes (not available here)");
    case "literal": return x === v.value ? null : bad(JSON.stringify(v.value));
    case "id": return typeof x === "string" && (!isId || isId(v.tableName!, x)) ? null : bad(`an id from ${v.tableName}`);
    case "array": {
      if (!Array.isArray(x)) return bad("a list");
      if (x.length > 2000) return `${at} is too long`;
      for (let i = 0; i < x.length; i++) { const p = argsProblem(v.value as VJson, x[i], `${at}[${i}]`, isId); if (p) return p; }
      return null;
    }
    case "object": {
      if (!x || typeof x !== "object" || Array.isArray(x)) return bad("an object");
      const fields = v.value as Record<string, { fieldType: VJson; optional: boolean }>;
      for (const k of Object.keys(x)) if (!Object.prototype.hasOwnProperty.call(fields, k)) return `${at}.${k} isn't one of: ${Object.keys(fields).join(", ") || "(none)"}`;
      for (const [k, f] of Object.entries(fields)) {
        const y = (x as Record<string, unknown>)[k];
        if (y === undefined) { if (!f.optional) return `${at}.${k} is needed`; continue; }
        const p = argsProblem(f.fieldType, y, `${at}.${k}`, isId);
        if (p) return p;
      }
      return null;
    }
    case "record": {
      if (!x || typeof x !== "object" || Array.isArray(x)) return bad("an object");
      for (const [k, y] of Object.entries(x)) {
        const kp = v.keys ? argsProblem(v.keys, k, `${at} key ${k}`, isId) : null;
        if (kp) return kp;
        const p = argsProblem(v.values!.fieldType, y, `${at}.${k}`, isId);
        if (p) return p;
      }
      return null;
    }
    case "union": {
      const opts = v.value as VJson[];
      for (const o of opts) if (!argsProblem(o, x, at, isId)) return null;
      return `${at} doesn't fit any of its allowed shapes`;
    }
    default: return `${at} can't be checked`;
  }
}

/** Plain JSON Schema for Claude, from the validator. */
export function toSchema(v: VJson): Record<string, unknown> {
  switch (v.type) {
    case "any": return {};
    case "null": return { type: "null" };
    case "number": return { type: "number" };
    case "bigint": return { type: "integer" };
    case "boolean": return { type: "boolean" };
    case "string": return { type: "string" };
    case "literal": return { const: v.value };
    case "id": return { type: "string", description: `an id from ${v.tableName}` };
    case "array": return { type: "array", items: toSchema(v.value as VJson) };
    case "record": return { type: "object", additionalProperties: toSchema(v.values!.fieldType) };
    case "union": {
      const opts = v.value as VJson[];
      if (opts.every((o) => o.type === "literal")) return { enum: opts.map((o) => o.value) };
      return { anyOf: opts.map(toSchema) };
    }
    case "object": {
      const fields = v.value as Record<string, { fieldType: VJson; optional: boolean }>;
      return { type: "object", properties: Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, toSchema(f.fieldType)])), required: Object.entries(fields).filter(([, f]) => !f.optional).map(([k]) => k), additionalProperties: false };
    }
    default: return {};
  }
}

// ---------------- what leaves through the connector ----------------

/** W-9s, tax ID numbers, bank details, passwords, keys and secret hashes never leave: only whether one is on file. */
// Review L2: link tokens (a person's own canvas link, a doc's share token) and how a vendor is paid stay out too; the
// pages' own links (url, link) still come through, for an email Heston sends himself.
const SECRET_KEY = /token|passcode|privatekey|guestkey|hash$|paymethod|address1099|w9address|taxaddress|w-?9|taxid|tax_id|^tin$|^ein$|bank|routing|iban|swift|accountnumber|account_number|last4|password|secret|apikey|api_key|codehash|keyhash|pinhash|^hash$|refreshtoken|accesstoken|stripeaccount|payout/i;

/** Re-review L-g / second re-review L6: an SSN field by its words (ssn, vendor_ssn, vendorSsn, vendorSSN,
 *  socialSecurityNumber), never "businessName". */
const words = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2").split(/[\s_\-0-9]+/).map((w) => w.toLowerCase()).filter(Boolean);
const isSsn = (k: string) => { const w = words(k); return w.includes("ssn") || (w.includes("social") && w.includes("security")); };

export function scrub(x: unknown, hide: string[] = [], depth = 0): unknown {
  if (depth > 30) return "(too deep)";
  if (Array.isArray(x)) return x.map((y) => scrub(y, hide, depth + 1));
  if (x && typeof x === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, y] of Object.entries(x as Record<string, unknown>)) {
      if ((SECRET_KEY.test(k) && !(k === "banks" && Array.isArray(y))) || isSsn(k) || hide.includes(k)) out[k] = y === null || y === undefined || y === false || y === "" ? "(none)" : "(on file)";
      else out[k] = scrub(y, hide, depth + 1);
    }
    return out;
  }
  if (typeof x === "bigint") return Number(x);
  return x;
}
