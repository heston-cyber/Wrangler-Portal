// Delete my account (Heston, Dec 16; read-back approved Dec 16 11:13 PM CT, "Approved, all recommendations").
// The map: every table that points at a login (a users id) or holds a person's email, and what deleting a login does to
// its rows. tests/accountDeletion.test.ts reads the schema and fails when a table with such a field is missing here
// (AD-T1), so a new table can't slip past the deletion.
//
//   delete  the person's own rows go (the login, its sign-in, sessions, settings, and what lets them in anywhere)
//   rename  the row stays with the business; the name on it becomes "Former client" (or vendor, team member) (AD-D2)
//   unlink  the row stays; the link to the login (or the access it gave) is taken off
//   keep    the row stays as it is: a legal, tax or business record, or not about this person at all
export type AccountAction = "delete" | "rename" | "unlink" | "keep";
export const ACCOUNT_MAP: Record<string, { action: AccountAction; why: string }> = {
  // ---- the login itself ----
  users: { action: "delete", why: "the login: name, email, phone cleared at once, the row deleted when the run ends" },
  authSessions: { action: "delete", why: "every session on every device (their refresh tokens too)" },
  authAccounts: { action: "delete", why: "the password sign-in, so signing in again fails (its codes and try counters too)" },
  authVerificationCodes: { action: "delete", why: "sign-in codes of the password account" },
  userPrefs: { action: "delete", why: "saved preferences" },
  sessionDevices: { action: "delete", why: "the signed-in devices list" },
  emailChanges: { action: "delete", why: "an email change waiting for its code" },
  alertPrefs: { action: "delete", why: "bell and phone alert switches" },
  pushSubs: { action: "delete", why: "phone alerts on every device" },
  handBack: { action: "delete", why: "an owner's PIN and passkeys for handing a phone over" },
  sessionLocks: { action: "delete", why: "a handed-over phone's lock" },
  bellItems: { action: "delete", why: "their own bell" },
  opens: { action: "delete", why: "their \"last opened\" list" },
  msgReads: { action: "delete", why: "where they had read up to in each conversation" },
  // ---- what let them in (so coming back needs a new invite) ----
  memberships: { action: "delete", why: "client, vendor and team access in every business" },
  invites: { action: "delete", why: "client invites: a kept one would let the email sign up again without a new invite" },
  teamInvites: { action: "delete", why: "team invites, for the same reason" },
  shareMembers: { action: "delete", why: "their place on shared links" },
  canvasPeople: { action: "delete", why: "their place on shared boards (with its own link)" },
  projectTeam: { action: "delete", why: "their place on project teams" },
  vendors: { action: "unlink", why: "the business's vendor record (W-9, rates, history) stays; its portal invite and joined date go" },
  // ---- what they wrote: kept, with the name replaced (AD-D2) ----
  notes: { action: "rename", why: "review notes they left" },
  replies: { action: "rename", why: "replies they left" },
  messages: { action: "rename", why: "messages they sent (their email on them goes too)" },
  taskComments: { action: "rename", why: "comments on tasks (their email on them goes too)" },
  auditLog: { action: "rename", why: "Activity lines of what they did (a team member's); the line saying they left keeps their name, like the contact record" },
  shots: { action: "rename", why: "\"Shot done by\" on a shot list" },
  fileOwners: { action: "unlink", why: "files they uploaded stay the business's; who uploaded them is dropped" },
  tasks: { action: "unlink", why: "tasks given to them stay, given to nobody; names in a task's history stay" },
  // ---- kept as they are ----
  clientApprovals: { action: "keep", why: "an approval of a cut is the business's record of a decision, like a signature" },
  wsSignings: { action: "keep", why: "signed documents and their certificates are never changed (rule 9)" },
  wsVersions: { action: "keep", why: "signed documents' versions (rule 9)" },
  wsEvents: { action: "keep", why: "the signing audit trail (append-only, hash-chained)" },
  wsCopies: { action: "keep", why: "who a signed document was copied to" },
  wsRequests: { action: "keep", why: "signing requests (rule 9)" },
  invoices: { action: "keep", why: "invoices and payments: tax records" },
  subscriptions: { action: "keep", why: "billing records" },
  clients: { action: "keep", why: "the business's own client record (its billing email)" },
  clientPeople: { action: "keep", why: "the business's contact record for them (CRM)" },
  deals: { action: "keep", why: "CRM" },
  followUps: { action: "keep", why: "CRM" },
  quotes: { action: "keep", why: "a sent quote and its answer (business record)" },
  proposals: { action: "keep", why: "a sent proposal and its answer (business record)" },
  offerRecipients: { action: "keep", why: "who an offer went to and their answer (business record)" },
  briefings: { action: "keep", why: "who a briefing went to (business record)" },
  briefingRecipients: { action: "keep", why: "the same" },
  colleagueRequests: { action: "keep", why: "a client's request to add a colleague (business record)" },
  calendarEvents: { action: "keep", why: "guests on the business's calendar events" },
  shoots: { action: "keep", why: "who confirmed a shoot (business record)" },
  releases: { action: "keep", why: "signed releases (legal record)" },
  calls: { action: "keep", why: "a booked call (the business's diary); the email is the lead's own" },
  msgThreads: { action: "keep", why: "a lead's conversation (leads have no login)" },
  callSheets: { action: "keep", why: "who a call sheet was sent to (business record)" },
  fileUploads: { action: "keep", why: "who uploaded through a file request (business record)" },
  footageStorage: { action: "keep", why: "a client's answer about raw footage (business record)" },
  testimonials: { action: "keep", why: "a testimonial they gave (business record)" },
  inboxItems: { action: "keep", why: "Inbox items addressed to them: no login reads them any more; the business's record of what was sent" },
  emailPrefs: { action: "keep", why: "their email opt-outs: deleting them would switch those emails back on" },
  guestPasses: { action: "keep", why: "call-sheet passes end by themselves (AD-D6: guests later)" },
  shares: { action: "keep", why: "who made a share link (the business's link)" },
  portalKeys: { action: "keep", why: "who made a connector key (the business's key)" },
  connectorKeys: { action: "keep", why: "the same" },
  wsConnectorKeys: { action: "keep", why: "the same" },
  dataExports: { action: "keep", why: "who asked for a business export (owners only; an only owner can't delete their login)" },
  businessDeletions: { action: "keep", why: "a business deletion's own working list" },
  accountDeletions: { action: "keep", why: "this run's own record: its email and login are cleared when it ends" },
  demoLinks: { action: "keep", why: "the demo deployment's sample logins" },
  // ---- an email field that isn't a person's login ----
  dropbox: { action: "keep", why: "the business's Dropbox account" },
  wsDropbox: { action: "keep", why: "the business's Dropbox account" },
  calendars: { action: "keep", why: "the business's Google Calendar account" },
  businesses: { action: "keep", why: "a business's sender name, not a person" },
  businessInvites: { action: "keep", why: "the platform's business invites (owners, who can't delete their login here)" },
};

/** The word that replaces their name (AD-D2). */
export const FORMER = { client: "Former client", vendor: "Former vendor", team: "Former team member", owner: "Former owner" } as const;
export type FormerKind = keyof typeof FORMER;

/** Tables the run walks a page at a time (no index on the person), in order. */
export const SCAN_TABLES = ["notes", "replies", "messages", "taskComments", "msgReads", "opens", "auditLog", "fileOwners", "shots", "canvasPeople"] as const;
