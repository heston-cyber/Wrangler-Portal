// Wrangler Portal, Phase 0.5d (Oct 28): which tables belong to a business.
// Business-owned tables carry `businessId`. Global tables don't: accounts (a person can belong to several
// businesses), the businesses and memberships themselves (memberships carry their own businessId), rate limits,
// OAuth state, the email send log (dedupe keys) and test/diagnostic logs.
export const BUSINESS_TABLES = [
  "invites", "shares", "shareMembers", "shareActivity", "views", "emailPrefs", "projects", "videos", "counters",
  "sheetKeys", "versions", "voiceUploads", "notes", "replies", "opens", "connectorKeys", "portalKeys", "pendingActions", "dropbox",
  "dropFiles", "transcripts", "waveforms", "clients", "stillFiles",
  "wsDocuments", "wsBuilds", "wsTemplates", "wsClauses", "wsStyles", "wsProfile", "wsFonts", "wsConnectorKeys",
  "wsDropbox", "wsSignings", "wsVersions", "wsRequests", "wsOwnerSignatures", "wsCopies",
  "clientPeople", "inboxItems", "inboxNotes", "clientApprovals", "deliveryFiles", "invoices", "pastInvoices", "plans", "products", "subscriptions", "deals", "estimates", "followUps", "ledgerEntries", "quotes", "proposals", "proposalFiles", "vendors", "vendorBookings", "shotLists", "releases", "packLists", "packLines", "places", "placeLinks", "creativeDocs", "canvases", "canvasPeople", "brandKits", "tasks", "todoLists", "listTemplates", "boards", "boardEvents", "taskComments", "links", "taskTemplates", "deliveries", "deliveryItems", "deliveryAssets", "deliveryLinks", "shotSetups", "shots", "briefings", "vendorInvoices", "shoots", "fileRequests", "fileUploads", "calendars", "briefs", "footageStorage", "testimonials", "callSheets",
  "calendarEvents", // Phase 5b step 5
  "zoomConnections", // C-047 (Dec 19)
  "calendarAccounts", // C-058 (Dec 19)
  "briefingRecipients", // D147 (Nov 4)
  "offerRecipients", // D149 (Nov 4)
  "gear", "gearMaintenance", "gearBookings", // Phase 5d step 3 (Nov 4)
  "callSettings", "calls", // Phase 5d step 1 (Nov 4)
  "msgThreads", "messages", "msgReads", "msgUploads", // Phase 5d step 2 (Nov 4)
  "teamInvites", "projectTeam", // Phase 5e step 1 (Nov 5)
  "auditLog", // Phase 5e step 3
  "bellItems", // Phase 5e step 4
  "dataExports", // Phase 5e step 6
  "colleagueRequests", // Phase 7 step 3 (D112)
  "demoNotices", // D212 (Dec 4): a demo copy's "would have" notices
  "downloads", // Dec 14 (step 9): who downloaded what
  "workNotes", "workNoteBodies", // WP Notes (M1, Dec 22)
  "mktIdeas", "mktKits", "mktArticles", "mktArticleBodies", "mktPackets", "mktContacts", "mktBlasts", "mktBlastSends", "mktFlows", "mktRuns", // Marketing (Dec 22)
  "deliveryUploads", "deliveryComments", // C-096, C-097 (Dec 22)
  "moneyAccounts", "moneyEntries", "moneyCategories", "moneyBudgets", "moneyRules", "moneyImports", "moneyBanks", "moneyTrips", "moneySettings", // Budget (D241, Dec 22)
  "meetings", "meetingBodies", // WP Meetings (M2, Dec 22)
  "posts", "postBodies", // Marketing: Planner (MK2, Dec 22)
  "socialAccounts", "postSends", // Marketing: its own Instagram and YouTube, and posts on their way (MK4, Dec 22)
  "channels", "channelMembers", "channelMessages", "channelReads", "channelPins", // Channels (Dec 22; pins Dec 23)
  "pictureFolders", "pictures", "pictureLinks", // C-153 (Dec 23)
  "recipes", "luts", "looksGone", // C-166 (Dec 23)
  "sunViews", // C-168 (Dec 23)
  "setupTracks", // Dec 23: each person's setup steps in a business
] as readonly string[];

export const GLOBAL_TABLES = [
  "businessInvites", // Phase 7 (Nov 18): the platform's own invites
  "accessRequests", "signupStarts", "signupMode", // MT4 (Dec 22): people asking for an invite or making an account: no business yet
  "businessPauses", // MT4 (Dec 22): which businesses the platform admin has paused
  "wpBilling", "agencyAsks", // MT5 (Dec 23): what each business pays for WP, and who asked about the Agency plan
  "macDownload", "macDownloadPeople", // Dec 22: who may download WP for Mac, set by the platform admin
  "demoLinks", "demoAssets", // D212 (Dec 4): the demo deployment's links and shared sample cuts
  "users", "businesses", "memberships", "guestPasses", "rateLimits", "fileTickets", "oauthStates", "emailLog", "stripeEvents", "userPrefs", "playerLogs", "phase0Runs", "r1Results", "siteWatchFindings", "siteWatchRuns", "siteWatchSettings",
  "sessionDevices", "emailChanges", "secondSteps", "twoStep", "stepDoors", // Phase 5e step 2: a login's own, not a business's
  "signInLog", // MT5 step 1 (Dec 23): a login's own history of sign-ins
  "silentSignins", // Dec 17: a login's own (Fable review M-C)
  "sessionPlaces", // MT3 (Dec 22): which business each signed-in device is in
  "sessionLocks", "handBack", // Q2 (Nov 17): handing a phone over for a release, and the owner's ways to unlock it
  "alertPrefs", "pushSubs", "pushKeys", // Phase 5e step 4
  "businessDeletions", "deletionFiles", "fileOwners", // Phase 5e step 6: outlive the business they delete
  "accountDeletions", // Dec 16: Delete my account (a login is global)
  "appHandoffs", // App build N2 (Dec 17): a login's own app sessions
  "myApps", // Dec 23: which of WP's own apps a login has downloaded or opened
  "appDevices", "apnsTokens", // App build N2: a login's own app devices; the portal's Apple push token
] as readonly string[];

// Belong to a business through their parent and are never patched: Wrangler Sign's audit trail is append-only
// (its hash chain covers fixed fields, and an audit entry is never edited after it is written). Its document says
// which business it belongs to.
export const INHERITED_TABLES = ["wsEvents"] as readonly string[];

export const isBusinessTable = (table: string) => BUSINESS_TABLES.includes(table);

// MT2 (Dec 22): how a read finds one business's records without reading everyone's (lib/narrow.ts uses both).
// Every business table has an index on businessId alone: "by_business", or the older name here.
const BUSINESS_INDEX: Record<string, string> = { calendarAccounts: "by_biz" };
export const businessIndexOf = (table: string) => BUSINESS_INDEX[table] ?? "by_business";

// An index that isn't tied to one record or person (a date, a status, a number) spans every business. Its twin is the
// same fields after businessId. A new index of that kind on a business table needs a twin here and in schema.ts:
// tests/mt2Reads.test.ts fails when one is missing, and tests/setup.ts names the line of any read that spans every business.
export const BUSINESS_TWINS: Record<string, Record<string, string>> = {
  auditLog: { by_at: "by_business_at" },
  callSheets: { by_status: "by_business_status" },
  calls: { by_start: "by_business_start" },
  clientApprovals: { by_at: "by_business_at" },
  clients: { by_name: "by_business_name", by_dropbox_folder: "by_business_dropbox_folder" },
  counters: { by_key: "by_business_key" },
  dataExports: { by_requested: "by_business_requested" },
  deliveryAssets: { by_dropbox_path: "by_business_dropbox_path" },
  deliveryFiles: { by_dropbox_path: "by_business_dropbox_path" },
  dropFiles: { by_path: "by_business_path", by_status: "by_business_status" },
  fileRequests: { by_status_due: "by_business_status_due" },
  footageStorage: { by_status: "by_business_status" },
  gear: { by_status: "by_business_status" },
  inboxNotes: { by_status: "by_business_status" },
  invoices: { by_updated: "by_business_updated" },
  moneyEntries: { by_tagged: "by_business_tagged" },
  msgThreads: { by_last: "by_business_last" },
  pendingActions: { by_status: "by_business_status" },
  projects: { by_name: "by_business_name", by_dropbox_folder: "by_business_dropbox_folder" },
  proposals: { by_updated: "by_business_updated" },
  quotes: { by_updated: "by_business_updated" },
  shareActivity: { by_at: "by_business_at" },
  shoots: { by_date: "by_business_date" },
  tasks: { by_order: "by_business_order", by_audience: "by_business_audience" },
  testimonials: { by_created: "by_business_created" },
  vendorInvoices: { by_status: "by_business_status" },
  versions: { by_dropbox_path: "by_business_dropbox_path" },
  videos: { by_number: "by_business_number", by_dropbox_folder: "by_business_dropbox_folder" },
  wsBuilds: { by_updated: "by_business_updated" },
  wsClauses: { by_updated: "by_business_updated" },
  wsDocuments: { by_updated: "by_business_updated", by_number: "by_business_number" },
  wsFonts: { by_family: "by_business_family" },
  wsOwnerSignatures: { by_adopted: "by_business_adopted" },
  wsRequests: { by_status: "by_business_status" },
  wsStyles: { by_updated: "by_business_updated" },
  wsTemplates: { by_updated: "by_business_updated" },
  wsSignings: { by_status: "by_business_status" },
};
