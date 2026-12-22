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
  "meetings", "meetingBodies", // WP Meetings (M2, Dec 22)
] as readonly string[];

export const GLOBAL_TABLES = [
  "businessInvites", // Phase 7 (Nov 18): the platform's own invites
  "demoLinks", "demoAssets", // D212 (Dec 4): the demo deployment's links and shared sample cuts
  "users", "businesses", "memberships", "guestPasses", "rateLimits", "fileTickets", "oauthStates", "emailLog", "stripeEvents", "userPrefs", "playerLogs", "phase0Runs", "r1Results", "siteWatchFindings", "siteWatchRuns", "siteWatchSettings",
  "sessionDevices", "emailChanges", // Phase 5e step 2: a login's own, not a business's
  "silentSignins", // Dec 17: a login's own (Fable review M-C)
  "sessionLocks", "handBack", // Q2 (Nov 17): handing a phone over for a release, and the owner's ways to unlock it
  "alertPrefs", "pushSubs", "pushKeys", // Phase 5e step 4
  "businessDeletions", "deletionFiles", "fileOwners", // Phase 5e step 6: outlive the business they delete
  "accountDeletions", // Dec 16: Delete my account (a login is global)
  "appHandoffs", // App build N2 (Dec 17): a login's own app sessions
  "appDevices", "apnsTokens", // App build N2: a login's own app devices; the portal's Apple push token
] as readonly string[];

// Belong to a business through their parent and are never patched: Wrangler Sign's audit trail is append-only
// (its hash chain covers fixed fields, and an audit entry is never edited after it is written). Its document says
// which business it belongs to.
export const INHERITED_TABLES = ["wsEvents"] as readonly string[];

export const isBusinessTable = (table: string) => BUSINESS_TABLES.includes(table);
