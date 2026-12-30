import { defineSchema, defineTable } from "convex/server";
import { authTables } from "@convex-dev/auth/server";
import { v } from "convex/values";
import { camera, layers, point } from "./lib/sunShape";

// Frames are always stored as integers counted from the first frame of the version (frame 0).
// Timecode is derived from frames + the version's start timecode, never from seconds.
// D149: an answer to a quote or proposal. Name always; email and company when given (a copied link asks for both).
const responseV = v.object({
  kind: v.union(v.literal("accepted"), v.literal("declined")), name: v.string(), email: v.optional(v.string()), company: v.optional(v.string()),
  reason: v.optional(v.string()), at: v.number(), ip: v.optional(v.string()), userAgent: v.optional(v.string()), via: v.optional(v.union(v.literal("email"), v.literal("link"))),
});

// Notes as lines of text, headings and checklists (a project's notes; since Dec 17 a client's and a vendor's About too).
export const noteBlocksV = v.array(v.object({ id: v.string(), type: v.union(v.literal("text"), v.literal("h"), v.literal("check")), text: v.string(), done: v.optional(v.boolean()) }));

// C-057 (Dec 19): one column of a project board (boards.ts, lib/board.ts).
const boardColumnV = v.object({
  id: v.string(),
  kind: v.union(v.literal("status"), v.literal("people"), v.literal("date"), v.literal("text"), v.literal("number"), v.literal("timeline"),
    v.literal("tags"), v.literal("checkbox"), v.literal("files"), v.literal("dropdown")),
  name: v.string(),
  description: v.optional(v.string()),
  width: v.optional(v.number()),
  hidden: v.optional(v.boolean()),
  bind: v.optional(v.union(v.literal("status"), v.literal("assignee"), v.literal("due"), v.literal("files"))),
  // status and dropdown: the labels (a status column tied to the task's status says which status each label means)
  labels: v.optional(v.array(v.object({ id: v.string(), name: v.string(), color: v.string(),
    means: v.optional(v.union(v.literal("todo"), v.literal("doing"), v.literal("waiting"), v.literal("done"))) }))),
  unit: v.optional(v.string()), // number: a unit shown after it ("$", "hrs")
});

/** Marketing (D242): uploaded files (mktFiles.ts). inline: a picture in an article's words. goneAt: when it was taken out of them. */
const mktFiles = v.optional(v.array(v.object({ id: v.string(), name: v.string(), storageId: v.id("_storage"), size: v.number(), type: v.string(), at: v.number(), inline: v.optional(v.boolean()), goneAt: v.optional(v.number()) })));

export default defineSchema({
  ...authTables,
  // Client side (C1, Oct 23): the auth users table with a role. MT1 (Dec 21): a business's owner is an owner by its owner
  // membership (a business invite); clients, vendors and team are people a business invited; "admin" is the platform
  // admin's own login (PLATFORM_ADMINS). Anyone else can't make an account.
  users: defineTable({
    name: v.optional(v.string()),
    image: v.optional(v.string()),
    email: v.optional(v.string()),
    emailVerificationTime: v.optional(v.number()),
    phone: v.optional(v.string()),
    phoneVerificationTime: v.optional(v.number()),
    isAnonymous: v.optional(v.boolean()),
    role: v.optional(v.union(v.literal("owner"), v.literal("client"), v.literal("vendor"), v.literal("guest"), v.literal("team"), v.literal("admin"))), // MT1 (Dec 21): "admin", the platform admin's own login (PLATFORM_ADMINS): no business, only the admin pages // Phase 5e (Nov 5): "team", a team member (lib/perms.ts) // Phase 3c: vendors (D94). Nov 2: for a client-and-vendor login, the side it's on now (users.switchSide). Phase 5b step 4 (D127): "guest", a call-sheet guest's code-only login: never an owner, client or vendor (lib/access.ts)
    lastSignInAt: v.optional(v.number()),
    // Dec 17 (Fable review): when a device first said which it is. Kept for good, so "a first-ever sign-in isn't news"
    // can't be faked by signing the listed devices out first.
    seenDeviceAt: v.optional(v.number()),
    // Dec 18 (silent sign-in alert, re-check N3): the last such email to this login: when, and whether it said "ended".
    silentMail: v.optional(v.object({ at: v.number(), ended: v.boolean() })),
    tools: v.optional(v.any()),                // Nov 2: an owner's Settings › Tools (menu order, tools off the menu, Dashboard widgets; lib/tools.ts)
    passwordChangedAt: v.optional(v.number()),  // Phase 5e step 2: Settings › Security's "Last changed"
    // Dec 17 (Delete my account review): addresses this login used before an email change, and when each stopped being
    // theirs, so a deletion finds rows still under an old address (and only those made while it was theirs).
    pastEmails: v.optional(v.array(v.object({ email: v.string(), from: v.optional(v.number()), until: v.number() }))),
    lastPlace: v.optional(v.id("memberships")), // MT3 (Dec 22): the business they last switched to: where a new device starts (lib/place.ts)
  }).index("email", ["email"]).index("phone", ["phone"]),
  // Emails allowed to make a client account. Made by the owner (the Share dialog in C2, or Settings › Clients).
  invites: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    email: v.string(),            // lower-case
    name: v.optional(v.string()), // what Heston calls them, shown until they set their own
    createdAt: v.number(),
    revokedAt: v.optional(v.number()),
    acceptedAt: v.optional(v.number()),
    userId: v.optional(v.id("users")),
    declinedAt: v.optional(v.number()), // MT3: they said no; sending it again clears it
    expiresAt: v.optional(v.number()), // Phase 7 (D134, Nov 18): an invite works 14 days, unless accepted; Resend gives 14 more. Older invites have none.
  }).index("by_email", ["email"]).index("by_business", ["businessId"]),

  // Shares (client side C2, Oct 23): a link that lets someone outside see a client, a project or one video.
  // "link" shares open for anyone with the address (optionally behind a passcode); "invited" shares open only for
  // signed-in accounts whose email is on the share (shareMembers) and still invited. Off and expired are refused
  // the moment they happen. What a share covers is computed live (a new video under a shared project is covered).
  shares: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    token: v.string(), // the random part of review.wranglerportal.com/s/<token>
    kind: v.union(v.literal("client"), v.literal("project"), v.literal("video")),
    client: v.optional(v.string()),        // kind "client": the client name as filed on its projects
    clientId: v.optional(v.id("clients")),  // Phase 0.5d step 5: that client's record
    projectId: v.optional(v.id("projects")),
    videoId: v.optional(v.id("videos")),
    access: v.union(v.literal("view"), v.literal("comment")),
    who: v.union(v.literal("link"), v.literal("invited")),
    allVersions: v.boolean(),    // off = only the latest version
    downloads: v.boolean(),      // allow downloading the full-resolution file (C3; D152: the render or the original)
    emailNewVersions: v.boolean(), // email the people on it when a new version lands (C4)
    expiresAt: v.optional(v.number()),
    passcodeHash: v.optional(v.string()), // link shares only; SHA-256 of token + passcode
    createdAt: v.number(),
    createdBy: v.id("users"),
    offAt: v.optional(v.number()),
    lastOpenedAt: v.optional(v.number()),
    openCount: v.optional(v.number()),
    notifyDownloads: v.optional(v.boolean()), // Dec 14: tell the owner when someone downloads through it (unset: on)
    passFails: v.optional(v.number()),       // wrong passcodes in a row (security review, Oct 23)
    passLockedUntil: v.optional(v.number()), // no more tries until then
  }).index("by_token", ["token"]).index("by_video", ["videoId"]).index("by_project", ["projectId"]).index("by_business", ["businessId"]),

  // The emails on an invited share.
  shareMembers: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    shareId: v.id("shares"),
    email: v.string(), // lower-case
    addedAt: v.number(),
    emailedAt: v.optional(v.number()),
  }).index("by_share", ["shareId"]).index("by_email", ["email"]).index("by_business", ["businessId"]),

  // What happened on a share: opened, a video viewed, a note left (C3). `who` is a name or email, or "guest".
  shareActivity: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    shareId: v.id("shares"),
    kind: v.union(v.literal("opened"), v.literal("viewed"), v.literal("note")),
    who: v.string(),
    whoKey: v.optional(v.string()), // who, for telling people apart (guest browser key / user id); never shown
    videoId: v.optional(v.id("videos")),
    noteId: v.optional(v.id("notes")),
    at: v.number(),
  }).index("by_share", ["shareId", "at"]).index("by_at", ["at"]).index("by_business", ["businessId"]).index("by_business_at", ["businessId", "at"]),

  // Dec 14 (step 9): downloads. One row each time someone asks for a file to download: a cut through Review (a
  // review link, an invited client, the owner) or a final file from a project's delivery. The portal hands over a
  // link and can't see whether the download finished, so a row means "started a download". The owner's and the
  // team's own are kept but never counted, listed to clients or announced.
  downloads: defineTable({
    businessId: v.optional(v.id("businesses")),
    what: v.union(v.literal("cut"), v.literal("final")),
    videoId: v.optional(v.id("videos")),      // a cut: its video and version
    versionId: v.optional(v.id("versions")),
    version: v.optional(v.number()),          // the version's number when it was downloaded (the version may go later)
    quality: v.optional(v.union(v.literal("original"), v.literal("1080p"))),
    shareId: v.optional(v.id("shares")),      // through this review link
    projectId: v.optional(v.id("projects")),  // a final file: its project (and a cut's, for the bell)
    fileKey: v.optional(v.string()),          // a final file: which one (its record's id), for telling repeats apart
    name: v.string(),                         // the file's name as it was offered
    viewer: v.union(v.literal("owner"), v.literal("client"), v.literal("guest")),
    counts: v.boolean(),                      // false for the owner side's own (review L1: the lists read only the counted ones)
    who: v.string(),                          // the name shown ("Pat (guest)", "Maya Ortiz · maya@…")
    whoKey: v.string(),                       // for telling people apart; never shown
    at: v.number(),
    notifiedAt: v.optional(v.number()),       // told to the owner (or counted as told: switch off, their own)
  }).index("by_video", ["videoId", "counts", "at"]).index("by_share", ["shareId", "at"]).index("by_project", ["projectId", "what", "counts", "at"]).index("by_business", ["businessId"]),

  // C9 (Oct 26): views. One row per sitting (a page load of a version by one person): how far they got and how much
  // they watched, from the player's heartbeat. The owner's own sittings are kept but never counted.
  views: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    videoId: v.id("videos"),
    versionId: v.id("versions"),
    shareId: v.optional(v.id("shares")),
    session: v.string(),          // random per page load, from the browser
    kind: v.union(v.literal("owner"), v.literal("client"), v.literal("guest")),
    who: v.string(),              // the name shown ("Pat (guest)")
    whoKey: v.string(),           // for telling people apart; never shown
    startedAt: v.number(),
    lastAt: v.number(),
    watchedSec: v.number(),       // seconds of playback seen (rewatching counts again)
    maxSec: v.number(),           // the furthest point reached
    lengthSec: v.number(),        // the version's length as the player saw it
    completed: v.boolean(),       // got within a few seconds of the end
  }).index("by_video", ["videoId", "lastAt"]).index("by_version", ["versionId", "lastAt"]).index("by_share", ["shareId", "lastAt"]).index("by_session", ["versionId", "session"]).index("by_business", ["businessId"]),

  // Emails (client side C4, Oct 23). Each address's "stop these" choices, with the random key its unsubscribe
  // links carry; and a log so each email goes out once (key = what it was about + who got it).
  emailPrefs: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    email: v.string(), // lower-case
    key: v.string(),
    versionsOff: v.optional(v.boolean()),
    repliesOff: v.optional(v.boolean()),
    notesOff: v.optional(v.boolean()), // Phase 1: notes from the business (missing = on unless both others are off)
    off: v.optional(v.array(v.string())), // Nov 2: every other switch this person turned off here (lib/notify.ts keys)
    updatedAt: v.number(),
  }).index("by_email", ["email"]).index("by_key", ["key"]).index("by_business", ["businessId"]),
  emailLog: defineTable({
    key: v.string(),
    kind: v.string(),
    to: v.string(),
    at: v.number(),
    resendId: v.optional(v.string()),
  }).index("by_key", ["key"]).index("by_at", ["at"]),

  // Per-hour counters for what commenters may do (security review, Oct 23).
  rateLimits: defineTable({ key: v.string(), count: v.number(), hour: v.number() }).index("by_key", ["key"]).index("by_hour", ["hour"]),
  // Second 5e review (Nov 10): a short-lived ticket to open one private file (a W-9) through /f/<token>. Made only for
  // someone allowed to see it at that moment; works for 10 minutes. Storage links never expire, so W-9s don't use them.
  fileTickets: defineTable({ token: v.string(), fileId: v.id("_storage"), businessId: v.id("businesses"), name: v.string(), expiresAt: v.number() }).index("by_token", ["token"]).index("by_expiry", ["expiresAt"]),

  projects: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    name: v.string(),
    ledgerExportedAt: v.optional(v.number()),   // Phase 3 (D58): included in the Settings Sheet's "Job ledger" tab
    jobNumber: v.optional(v.string()),
    // D248 step 6 (Dec 14): the project page's line under the title, and its notes (headings, text and checklists).
    // The team's own: never on anything a client, vendor or guest reads.
    description: v.optional(v.string()),
    notes: v.optional(noteBlocksV),
    client: v.optional(v.string()),
    clientId: v.optional(v.id("clients")), // Phase 0.5d step 5: the client's record (kept in step with `client`)
    createdAt: v.number(),
    // C7: the Dropbox folder that made or matched this project (path_lower, e.g. /clients/floor trader/backrooms).
    // A renamed folder renames the project; a deleted folder only clears this.
    dropboxFolder: v.optional(v.string()),
    dropboxId: v.optional(v.string()), // Dec 9: Dropbox's own id for the folder (the same through a rename or a move)
    // Dec 14 (step 7 review M4): where the folder last was, kept when its old path went away before its new one was
    // seen (a rename that arrives in two halves), so the paths stored under it can still follow it.
    dropboxWas: v.optional(v.string()),
    // Dec 9 (Heston): the folder was moved in Dropbox under another client's folder (or out of its client's). Moving a
    // project to another client shows its videos to that client's people, so it waits for a Confirm on the site.
    dropboxMoveAsk: v.optional(v.object({ client: v.union(v.string(), v.null()), clientId: v.optional(v.id("clients")), at: v.number() })),
    dropboxMoveNo: v.optional(v.boolean()), // Dec 14: that move was answered No (cleared when the folder moves again)
    // Phase 2 Part A (Oct 29): the project hub. Stage is the Wrangler Way (Discovery → Delivery); missing = Discovery.
    stage: v.optional(v.union(v.literal("discovery"), v.literal("strategy"), v.literal("production"), v.literal("polish"), v.literal("delivery"))),
    nextStep: v.optional(v.string()),
    keyDates: v.optional(v.array(v.object({ id: v.optional(v.string()), label: v.string(), date: v.string(), time: v.optional(v.string()) }))), // date: YYYY-MM-DD; C-091: time "14:00", Central; id: once it has a reminder
    // C-091 (Dec 22): reminders before a key date's time, each to the team member who set it and nobody else, by bell
    // and email, once (lib/dateReminders.ts). They follow their date when it moves. Never in what a client reads.
    // `off`: its time had already passed, or its date lost its time. remindAt: the earliest one still to send.
    dateReminders: v.optional(v.array(v.object({ id: v.string(), dateId: v.string(), label: v.string(), date: v.string(), before: v.number(), at: v.number(), userId: v.id("users"), sentAt: v.optional(v.number()), off: v.optional(v.boolean()) }))),
    remindAt: v.optional(v.number()),
    rounds: v.optional(v.number()),              // rounds per video on this project (missing: the client's, then the business's)
    deliveryUnlockedAt: v.optional(v.number()),  // final files open to the client from here (Part B: when the final invoice is paid)
    deliveryFirstOpenedAt: v.optional(v.number()), // Phase 5 (D142): set the first time the files open, never cleared (Lock again doesn't reset it)
    deliveryLinkDays: v.optional(v.number()),    // how long download links work after unlock (missing: 7)
    // D248 (Dec 8): finished ("Mark done"). A done project leaves the Clients menu and the Active list; nothing on it changes.
    doneAt: v.optional(v.number()), doneBy: v.optional(v.string()),
    updatedAt: v.optional(v.number()),
  }).index("by_name", ["name"]).index("by_dropbox_folder", ["dropboxFolder"]).index("by_client", ["clientId"]).index("by_dropbox_id", ["dropboxId"]).index("by_remind", ["remindAt"]).index("by_business", ["businessId"]).index("by_business_name", ["businessId", "name"]).index("by_business_dropbox_folder", ["businessId", "dropboxFolder"]),

  // Phase 2 Part A (Oct 29): the final files of a project. Locked until the project's delivery is unlocked; then each
  // opens as a link that expires. A file is either in Dropbox (by path) or a version on the site.
  deliveryFiles: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.id("projects"),
    name: v.string(),
    size: v.optional(v.number()),
    kind: v.union(v.literal("dropbox"), v.literal("version")),
    dropboxPath: v.optional(v.string()),   // path_lower
    versionId: v.optional(v.id("versions")),
    note: v.optional(v.string()),          // "ProRes 422 HQ", "From the site"
    createdAt: v.number(),
  }).index("by_project", ["projectId", "createdAt"]).index("by_dropbox_path", ["dropboxPath"]).index("by_business", ["businessId"]).index("by_business_dropbox_path", ["businessId", "dropboxPath"]), // Dec 14: stored paths follow a moved folder by range

  videos: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    projectId: v.id("projects"),
    title: v.string(),
    // The register (Oct 22): every video made from now on gets a number (never reused) and a short title,
    // which make its file names: 00001_LCArizona_v4. Older videos may have neither.
    number: v.optional(v.number()),
    shortTitle: v.optional(v.string()),
    // Approve final (R2b): the version kept when the others were deleted. A later upload clears it.
    final: v.optional(v.object({ version: v.number(), at: v.number() })),
    // Dec 9 (Heston): a video has its own folder inside its project's folder (Clients/<Client>/<Project>/<Video>/). A
    // video file put directly in it is the video's next version. dropboxFolder: its path_lower; dropboxId: Dropbox's
    // own id for the folder, which stays the same when the folder is renamed or moved.
    dropboxFolder: v.optional(v.string()),
    dropboxId: v.optional(v.string()),
    dropboxWas: v.optional(v.string()), // Dec 14: where the folder last was (see projects.dropboxWas)
    // Its folder was moved in Dropbox into a project of another client: it waits for a Confirm on the site.
    dropboxMoveAsk: v.optional(v.object({ projectId: v.id("projects"), at: v.number() })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_number", ["number"]).index("by_dropbox_folder", ["dropboxFolder"]).index("by_dropbox_id", ["dropboxId"]).index("by_business", ["businessId"]).index("by_business_number", ["businessId", "number"]).index("by_business_dropbox_folder", ["businessId", "dropboxFolder"]),

  // Settings that follow the account to every device (R2b: which details show in the library, Approve final on/off).
  userPrefs: defineTable({ userId: v.id("users"), key: v.string(), value: v.any(), updatedAt: v.number() }).index("by_user_key", ["userId", "key"]),

  // Counters that only go up (the next video number).
  counters: defineTable({ businessId: v.optional(v.id("businesses")), key: v.string(), value: v.number() }).index("by_key", ["key"]).index("by_business", ["businessId"]).index("by_business_key", ["businessId", "key"]),

  // Read-only keys for the Google Sheet copy of the register. Only the hash is kept.
  sheetKeys: defineTable({ businessId: v.optional(v.id("businesses")), hash: v.string(), prefix: v.string(), createdAt: v.number(), lastUsedAt: v.optional(v.number()) }).index("by_hash", ["hash"]).index("by_business", ["businessId"]),

  versions: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    videoId: v.id("videos"),
    number: v.number(), // 1, 2, 3...
    status: v.union(v.literal("uploading"), v.literal("processing"), v.literal("ready"), v.literal("failed")),
    bunnyGuid: v.string(),
    fileName: v.string(),
    fileSize: v.optional(v.number()),
    fpsNum: v.optional(v.number()), // 24000
    fpsDen: v.optional(v.number()), // 1001
    frameCount: v.optional(v.number()),
    frameCountFrom: v.optional(v.union(v.literal("file"), v.literal("player"))), // "file" = counted in the MP4, exact
    width: v.optional(v.number()),
    height: v.optional(v.number()),
    lengthSeconds: v.optional(v.number()),
    startTimecode: v.string(), // "01:00:00:00" unless the render started elsewhere
    mp4Heights: v.optional(v.array(v.number())), // MP4 copies Bunny made, e.g. [240, 360, 720, 1080]
    encodeProgress: v.optional(v.number()),
    pollCount: v.optional(v.number()),
    error: v.optional(v.string()),
    description: v.optional(v.string()), // what changed in this version
    uploaderName: v.optional(v.string()),
    dropboxPath: v.optional(v.string()), // where the original lives, when it came from the Dropbox drop folder
    createdAt: v.number(),
    readyAt: v.optional(v.number()),
    // Oct 21 measurement: each change in what Bunny has made while converting (and for a few minutes after),
    // to see how much sooner the 1080p copy is usable than "ready". s = Bunny status, p = progress %,
    // res = the copies Bunny lists, mp4 = the MP4 copies that actually answer on the CDN.
    stages: v.optional(v.array(v.object({ t: v.number(), s: v.number(), p: v.number(), res: v.string(), mp4: v.array(v.number()) }))),
    // Oct 21: the 1080p file failed to play on some device, so every device opens this version on the stream.
    streamOnly: v.optional(v.boolean()),
    // C8 (Oct 26): the preview picture — first non-black frame with the Wrangler wordmark, made in Heston's browser.
    // Used for link previews, the player's poster and list thumbnails.
    posterUrl: v.optional(v.string()),
    posterAt: v.optional(v.number()),
    // Oct 22 (R2b): space this version uses on Bunny (Bunny's storageSize: the original plus its copies).
    takenOut: v.optional(v.boolean()), // MT4: taken out of the video service again: over a new business's 20 GB (uploads.ts poll)
    storageBytes: v.optional(v.number()),
    storageCheckedAt: v.optional(v.number()),
    // Render-to-review (R3, Oct 22): a review export is stored and played as it is ("file"); anything else is converted
    // by Bunny Stream as before ("stream", or missing). File versions have no bunnyGuid ("").
    source: v.optional(v.union(v.literal("stream"), v.literal("file"))),
    storagePath: v.optional(v.string()), // path in the Bunny Storage zone, e.g. review/<video>/<version>.mp4
    fileUrl: v.optional(v.string()), // the CDN address the player uses
    copyError: v.optional(v.string()),
    // The 360p scrub copy, made by the separate scrub library (BUNNY_SCRUB_*).
    scrubGuid: v.optional(v.string()),
    scrubStatus: v.optional(v.union(v.literal("pending"), v.literal("ready"), v.literal("failed"))),
    scrubPolls: v.optional(v.number()),
    scrubReadyAt: v.optional(v.number()),
    copyMs: v.optional(v.number()), // R3: how long the Dropbox → Bunny Storage copy took
    // Nov 4 (Heston): versions made since the 1080p / 4K quality choice. Older versions (no flag) play exactly as before.
    qualityMenu: v.optional(v.boolean()),
    // Nov 4: the MP4 copies the scrub library has made that answer on its CDN (360 for dragging; 1080 for a render
    // bigger than 1080p, which plays by default). File versions with qualityMenu only.
    scrubHeights: v.optional(v.array(v.number())),
  })
    .index("by_video", ["videoId", "number"])
    .index("by_guid", ["bunnyGuid"])
    .index("by_dropbox_path", ["dropboxPath"]).index("by_business", ["businessId"]).index("by_business_dropbox_path", ["businessId", "dropboxPath"]), // Dec 14: the versions that came from Dropbox, without reading the rest

  // Security review (Oct 27): recordings uploaded for voice notes. Only these storage ids can be attached to a note
  // or thrown away from the page, so a guest can't reach any other stored file (Sign PDFs, signatures).
  voiceUploads: defineTable({ businessId: v.optional(v.id("businesses")), storageId: v.id("_storage"), versionId: v.optional(v.id("versions")), createdAt: v.number() }).index("by_storage", ["storageId"]).index("by_business", ["businessId"]),
  notes: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    versionId: v.id("versions"),
    videoId: v.id("videos"),
    kind: v.union(v.literal("frame"), v.literal("range"), v.literal("general")),
    inFrame: v.optional(v.number()),
    outFrame: v.optional(v.number()), // inclusive last frame of a range
    drawFrame: v.optional(v.number()), // frame the drawing was made on
    text: v.string(),
    drawing: v.optional(v.any()), // { shapes: [...] } in 0-1 coordinates of the picture
    still: v.optional(v.string()), // URL: frame (with drawing if any)
    stillIn: v.optional(v.string()), // URL: first frame of a range
    stillOut: v.optional(v.string()), // URL: last frame of a range
    // Voice notes (Phase 3): the recording (private storage), each word pinned to the frame on screen when it was
    // said, and the pointing words ("this", "here"...) with a still of their frame.
    voice: v.optional(v.object({
      storageId: v.id("_storage"),
      mime: v.string(),
      durationMs: v.number(),
      language: v.optional(v.string()),
      played: v.boolean(), // the video was playing while you talked
      words: v.array(v.object({ t: v.string(), f: v.number(), s: v.number(), e: v.number() })),
      pointers: v.array(v.object({ word: v.string(), i: v.number(), f: v.number(), s: v.number(), still: v.optional(v.string()) })),
    })),
    status: v.union(v.literal("open"), v.literal("done")),
    authorName: v.string(),
    authorId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
    doneAt: v.optional(v.number()),
    notifiedAt: v.optional(v.number()),
    // Client side (C3, Oct 23): who may see the note. Heston's notes are private unless he marks them Shared;
    // notes left through a share are shared. Missing = private (every note from before C3).
    visibility: v.optional(v.union(v.literal("private"), v.literal("shared"))),
    guestKey: v.optional(v.string()),       // a guest's browser id, so they can edit their own notes
    shareId: v.optional(v.id("shares")),    // the share the note came through
    alertedAt: v.optional(v.number()),      // C4: when Heston's email about this client/guest note went out
    authorKind: v.optional(v.union(v.literal("owner"), v.literal("client"), v.literal("guest"))), // set by the server, never the name
  })
    .index("by_version", ["versionId"])
    .index("by_video", ["videoId"]).index("by_business", ["businessId"]),

  replies: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    noteId: v.id("notes"),
    text: v.string(),
    authorName: v.string(),
    authorId: v.optional(v.id("users")),
    createdAt: v.number(),
    // C3: a reply others can't see even when the note is shared (Claude's connector replies, until Heston shows one).
    hidden: v.optional(v.boolean()),
    guestKey: v.optional(v.string()),
    authorKind: v.optional(v.union(v.literal("owner"), v.literal("client"), v.literal("guest"))),
  }).index("by_note", ["noteId"]).index("by_business", ["businessId"]),

  // When each person last opened each video (Home's "Last opened", the sidebar list).
  opens: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    userId: v.id("users"),
    videoId: v.id("videos"),
    openedAt: v.number(),
  })
    .index("by_user", ["userId", "openedAt"])
    .index("by_user_video", ["userId", "videoId"]).index("by_business", ["businessId"]),

  // Keys for the Claude connector. Only a SHA-256 hash is stored; the key itself is shown once.
  // Phase 8a (Nov 18, D207): the one Wrangler Portal connector's keys (wp_…), made by the business owner only.
  portalKeys: defineTable({
    businessId: v.optional(v.id("businesses")), // always set (stamped from the owner who made it)
    hash: v.string(),
    prefix: v.string(),
    label: v.string(),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),   // 8d: when it stops working on its own (none: until revoked)
    madeBy: v.optional(v.id("users")),   // 8d (8b review L8): the owner who made it; it stops if they stop being the owner
  }).index("by_hash", ["hash"]).index("by_business", ["businessId"]),

  // Phase 8a (D208–D209): something Claude asked to send or delete through the connector. It does nothing until the
  // owner, signed in on the site, presses Confirm on its page (/confirm/<id>). Heston's words in chat are kept with it.
  // C-197 (Dec 30): no longer used. The connector does what Heston asks for at once; old rows stay as a record.
  pendingActions: defineTable({
    businessId: v.optional(v.id("businesses")),
    kind: v.string(),            // e.g. "note.send"; the registry in convex/confirm.ts says what each does
    targetId: v.string(),        // the record it acts on
    summary: v.string(),         // what the Confirm page says, e.g. "Send the note “Cut 2 is up” to Harbor Coffee"
    said: v.string(),            // what Claude says Heston told it in chat
    payload: v.optional(v.string()), // the text a kind sets (a version's description); shown in full on the Confirm page
    hash: v.optional(v.string()),    // review H1: what will go out, as it stood when asked; Confirm refuses if it changed
    status: v.union(v.literal("waiting"), v.literal("done"), v.literal("cancelled"), v.literal("failed"), v.literal("replaced"), v.literal("running")), // replaced: Claude asked again with different content; running (8c): confirmed, going out from Heston's Confirm page
    claimedAt: v.optional(v.number()), // 8c: a confirmed Stripe send started (runConfirmed), within 2 minutes of Confirm
    ticket: v.optional(v.string()),    // 8c: the hash of the one-time ticket that records how that start went
    requestedAt: v.number(),
    expiresAt: v.number(),
    doneAt: v.optional(v.number()),
    error: v.optional(v.string()),
  }).index("by_status", ["status", "requestedAt"]).index("by_business", ["businessId"]).index("by_business_status", ["businessId", "status", "requestedAt"]),

  connectorKeys: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    hash: v.string(),
    prefix: v.string(), // first characters, to tell keys apart in Settings
    label: v.string(),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),   // 8d: when it stops working on its own (none: until revoked)
    madeBy: v.optional(v.id("users")),   // 8d (8b review L8): the owner who made it; it stops if they stop being the owner
  }).index("by_hash", ["hash"]).index("by_business", ["businessId"]),

  // The connected Dropbox account (one row). Tokens never leave the backend.
  dropbox: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    accountId: v.string(),
    email: v.optional(v.string()),
    name: v.optional(v.string()),
    refreshToken: v.string(),
    accessToken: v.optional(v.string()),
    accessExpiresAt: v.optional(v.number()),
    cursor: v.optional(v.string()),
    connectedAt: v.number(),
    lastSyncAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    idsAt: v.optional(v.number()), // Dec 9: when Dropbox's own ids were read for the files and folders already known
    // Dec 9: folders that already sat inside a project's folder before folders made videos (Dropbox's ids). They're
    // left alone (no video is made for "renders" or the like) until a render is saved into one.
    plainFolders: v.optional(v.array(v.string())),
    // Dec 9: a folder the portal couldn't make, rename or move in Dropbox, with why (Settings › Dropbox lists them).
    outErrors: v.optional(v.array(v.object({ kind: v.union(v.literal("client"), v.literal("project"), v.literal("video")), id: v.string(), name: v.string(), text: v.string(), at: v.number() }))),
    foldersMadeAt: v.optional(v.number()), // when folders were made for the videos already on the portal
    foldersStartedAt: v.optional(v.number()), // Dec 14: when that run last started (it is started again if it never finished)
    // Dec 9: the owner's switch (Settings › Dropbox). Off (the start): the portal never makes, renames or moves a
    // folder in Dropbox. On: folders follow the portal, and the videos already here get their folders once.
    twoWay: v.optional(v.boolean()),
  }).index("by_business", ["businessId"]),

  // One-time "state" values for the Connect Dropbox sign-in.
  oauthStates: defineTable({
    state: v.string(),
    userId: v.string(),
    kind: v.optional(v.string()),              // Phase 4: "calendar" (Google); Dropbox's have none
    app: v.optional(v.string()),               // C-082 (Dec 21): started in the iPhone app; Google's answer goes back to it
    verifier: v.optional(v.string()),          // Dec 22: the Google sign-in's PKCE secret (never sent to a browser or the app)
    startedFor: v.optional(v.id("businesses")), // MT3 (Dec 22): the business it was started in; it only ever connects to that one
    createdAt: v.number(),
  }).index("by_state", ["state"]),

  // Every file seen in the drop folder, by path. A new revision of the same path is a new render.
  dropFiles: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    pathLower: v.string(),
    pathDisplay: v.string(),
    rev: v.string(),
    size: v.number(),
    // Dec 9: Dropbox's own id for the file (the same when it's renamed or moved, or its folder is) and a hash of what's
    // in it. A file already here that only moved isn't a new render.
    dbxId: v.optional(v.string()),
    contentHash: v.optional(v.string()),
    status: v.union(
      v.literal("waiting"),   // seen; waiting for it to finish uploading and stop changing
      v.literal("importing"), // being handed to Bunny
      v.literal("imported"),  // a version was made
      v.literal("skipped"),   // not a video, or not in <Project>/<Video>/
      v.literal("failed"),
      v.literal("existing"),  // was already there when Dropbox was connected
      v.literal("flagged"),   // R3: its name needs fixing (unknown number, version already there, not a register name)
    ),
    reason: v.optional(v.string()),
    // Dec 14 (step 7 review H1): skipped only because of where it sits (the folder rule), so moving it into a video's
    // folder picks it up. A file set aside for any other reason, or before this, stays set aside wherever it goes.
    folderRule: v.optional(v.boolean()),
    // C7: "Register & import" on a flagged file: the name the site gives it (the Dropbox file isn't renamed).
    registerAs: v.optional(v.object({ number: v.number(), shortTitle: v.string(), version: v.number() })),
    firstSeenAt: v.number(),
    lastChangeAt: v.number(),
    checks: v.number(),
    versionId: v.optional(v.id("versions")),
    shareUrl: v.optional(v.string()),
    linkRevokedAt: v.optional(v.number()),
    importedAt: v.optional(v.number()),
  })
    .index("by_path", ["pathLower"])
    .index("by_dbx_id", ["dbxId"])
    .index("by_status", ["status"])
    .index("by_version", ["versionId"]).index("by_business", ["businessId"]).index("by_business_path", ["businessId", "pathLower"]).index("by_business_status", ["businessId", "status"]),

  // What's said in each version, word by word, pinned to frames. The words themselves live in a JSON file in Convex storage.
  transcripts: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    versionId: v.id("versions"),
    status: v.union(v.literal("pending"), v.literal("running"), v.literal("done"), v.literal("failed")),
    storageId: v.optional(v.id("_storage")),
    language: v.optional(v.string()),
    wordCount: v.optional(v.number()),
    segmentCount: v.optional(v.number()),
    model: v.optional(v.string()),
    error: v.optional(v.string()),
    attempts: v.number(),
    taken: v.optional(v.array(v.number())), // MT4: seconds counted for tries still going (limits.ts takeHours)
    updatedAt: v.number(),
  }).index("by_version", ["versionId"]).index("by_status", ["status", "updatedAt"]).index("by_business", ["businessId"]),

  // Each version's sound as waveform peaks (0–255, `rate` per second), for the timeline. Made from Bunny's smallest MP4.
  waveforms: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    versionId: v.id("versions"),
    status: v.union(v.literal("pending"), v.literal("running"), v.literal("done"), v.literal("none"), v.literal("failed")),
    rate: v.optional(v.number()),
    seconds: v.optional(v.number()),
    peaks: v.optional(v.bytes()),
    error: v.optional(v.string()),
    attempts: v.number(),
    updatedAt: v.number(),
  }).index("by_version", ["versionId"]).index("by_business", ["businessId"]),

  // Clients made with "New client" before they have any projects. A client with projects is named on its projects.
  clients: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    name: v.string(),
    createdAt: v.number(),
    dropboxFolder: v.optional(v.string()), // C7: /clients/<name> when a folder made or matched it
    dropboxId: v.optional(v.string()),     // Dec 9: Dropbox's own id for that folder (the same through a rename or a move)
    dropboxWas: v.optional(v.string()),    // Dec 14: where the folder last was (see projects.dropboxWas)
    // Phase 0.5d step 5: made automatically because a project or share named this client (not shown as a
    // "New client" on its own); every client a project names now has a record, and projects link to it by id.
    fromProjects: v.optional(v.boolean()),
    rounds: v.optional(v.number()),          // Phase 2: rounds per video for this client's projects (missing: the business's)
    watermarkOff: v.optional(v.boolean()),   // Phase 2 (D24): review copies are watermarked unless switched off here
    onDelivery: v.optional(v.number()),      // Dec 22 (Heston): added to Delivery's menu by hand, so it shows there before it has a project
    subFailRule: v.optional(v.union(v.literal("past_due"), v.literal("cancel"))), // Phase 2b (D64): overrides the business's choice
    brandKit: v.optional(v.any()),           // Phase 3b (D71): the company's brand kit (convex/brandKit.ts)
    about: v.optional(noteBlocksV),          // Dec 17 (Heston): the owner's description of the client, like a project's notes (never shown to the client)
    billing: v.optional(v.object({ name: v.optional(v.string()), email: v.optional(v.string()), address: v.optional(v.string()), phone: v.optional(v.string()) })), // Phase 7 step 3: from their onboarding (Your company). Dec 9: the owner edits them too (client page), the address keeps its lines, and a phone
  }).index("by_name", ["name"]).index("by_dropbox_folder", ["dropboxFolder"]).index("by_dropbox_id", ["dropboxId"]).index("by_business", ["businessId"]).index("by_business_name", ["businessId", "name"]).index("by_business_dropbox_folder", ["businessId", "dropboxFolder"]),

  // Playback problems the browser reported (Oct 21), so they can be diagnosed on devices Claude can't reach.
  playerLogs: defineTable({
    versionId: v.id("versions"),
    at: v.number(),
    kind: v.string(), // error, fallback, stall
    code: v.optional(v.number()),
    msg: v.optional(v.string()),
    t: v.optional(v.number()), // seconds into the video
    src: v.optional(v.string()), // file or stream
    ua: v.optional(v.string()),
  }).index("by_at", ["at"]),

  // Phase R1 (Oct 22): results from the review-format test page (lab/r1.html), posted with the test link's key.
  r1Results: defineTable({
    at: v.number(),
    device: v.string(),
    rows: v.string(), // JSON
  }),

  // Stills kept in Convex storage until Bunny Storage is set up.
  stillFiles: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    storageId: v.id("_storage"),
    createdAt: v.number(),
  }).index("by_business", ["businessId"]),

  // ---------- Wrangler Sign (Phase S1, Oct 27) ----------
  // A document is a finished PDF Heston uploads to be signed. Every change after approval makes a new version; old
  // versions are kept, never overwritten. Boxes are where signatures, initials, names, dates and titles go, in
  // fractions of the page as displayed (see convex/lib/wsPdf.ts). Signer "heston" is Heston himself: his boxes are
  // filled with his adopted signature when the document is sent (S2).
  wsDocuments: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    number: v.number(),                 // WS-00001 …, from counters "wsNumber", never reused
    title: v.string(),
    status: v.union(v.literal("draft"), v.literal("approved"), v.literal("sent"), v.literal("completed"), v.literal("voided")),
    currentVersion: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    // S2: sending
    sentAt: v.optional(v.number()),
    sentVersion: v.optional(v.number()),
    expiresAt: v.optional(v.number()),   // links stop working after this
    linksOnly: v.optional(v.boolean()),  // C-197 (Heston, Dec 30): sent with "Make links, don't email": the owner sends each link themselves
    voidedAt: v.optional(v.number()),
    voidReason: v.optional(v.string()),
    completedAt: v.optional(v.number()), // every client signer has signed
    // S3: after everyone signs. Each step records its own result, so one failing doesn't stop the others and each
    // can be retried on its own.
    final: v.optional(v.object({ fileId: v.id("_storage"), sha256: v.string(), bytes: v.number(), fileName: v.string(), at: v.number() })),
    copies: v.optional(v.object({ status: v.union(v.literal("sent"), v.literal("partial"), v.literal("failed")), at: v.number(), sent: v.array(v.string()), failed: v.array(v.string()) })),
    invoice: v.optional(v.object({
      status: v.union(v.literal("created"), v.literal("none"), v.literal("failed")),
      at: v.number(), id: v.optional(v.string()), url: v.optional(v.string()), amountCents: v.optional(v.number()), livemode: v.optional(v.boolean()), error: v.optional(v.string()),
    })),
    archive: v.optional(v.object({
      status: v.union(v.literal("archived"), v.literal("waiting"), v.literal("failed")),
      at: v.number(), pdfPath: v.optional(v.string()), auditPath: v.optional(v.string()), verified: v.optional(v.boolean()), error: v.optional(v.string()),
    })),
    finishError: v.optional(v.string()), // the signed copy couldn't be made (shown to Heston with a Retry)
    hiddenAt: v.optional(v.number()),   // removed from the Docs list (Oct 27); the record is kept
    buildId: v.optional(v.id("wsBuilds")), // B2: made in the builder
    look: v.optional(v.object({ backdrop: v.string(), backdropImageId: v.optional(v.id("_storage")) })), // the signing page's background
  }).index("by_number", ["number"]).index("by_updated", ["updatedAt"]).index("by_final_sha", ["final.sha256"]).index("by_business", ["businessId"]).index("by_business_updated", ["businessId", "updatedAt"]).index("by_business_number", ["businessId", "number"]),
  // B2–B3 (Oct 27): the doc builder. A build is the editable source of a document made from blocks (the blocks, the
  // fill-in fields and the style); "Continue to signing" renders it to a PDF, which becomes the document's version.
  // Blocks, fields and style are JSON shaped by src/builder/model.ts and checked there and in convex/builder.ts.
  wsBuilds: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    title: v.string(),
    blocks: v.any(),
    fields: v.any(),
    style: v.any(),
    signers: v.any(),                       // client signers (name, email, title) for when it's sent
    templateId: v.optional(v.id("wsTemplates")),
    kind: v.optional(v.union(v.literal("proposal"), v.literal("briefing"), v.literal("callsheet"), v.literal("creative"))),  // Phase 3b: a proposal (Proposals); 3c: a briefing (D97); 5b: a call sheet; 5l: a creative doc. Never a contract; kept out of Docs
    documentId: v.optional(v.id("wsDocuments")), // set once it has gone to signing
    renderedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_updated", ["updatedAt"]).index("by_document", ["documentId"]).index("by_business", ["businessId"]).index("by_business_updated", ["businessId", "updatedAt"]),
  wsTemplates: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    name: v.string(),
    description: v.optional(v.string()),
    kind: v.optional(v.union(v.literal("proposal"), v.literal("briefing"), v.literal("callsheet"), v.literal("guide"), v.literal("release"))),  // a proposal, briefing, call-sheet or Help-guide template, kept apart from contract templates; 5i: a release (a contract template, chipped Release)
    guideSlug: v.optional(v.string()),       // Phase 5d step 4: which of Wrangler's Help guides this business has edited
    releaseKind: v.optional(v.union(v.literal("talent"), v.literal("location"), v.literal("minor"))), // 541ac10 review L6: a release template's kind, kept when it's renamed
    blocks: v.any(),
    fields: v.any(),
    style: v.any(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_updated", ["updatedAt"]).index("by_business", ["businessId"]).index("by_business_updated", ["businessId", "updatedAt"]),
  wsClauses: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    title: v.string(),
    body: v.any(),                          // rich text (the builder's text JSON)
    initials: v.boolean(),                  // ask the client to initial it
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_updated", ["updatedAt"]).index("by_business", ["businessId"]).index("by_business_updated", ["businessId", "updatedAt"]),
  // Styles, like craft.do's: named looks (fonts, colours, background colour or image, logo, page layout), one marked
  // default for new docs; a doc or template keeps its own copy, so changing a style later doesn't change sent PDFs.
  wsStyles: defineTable({ businessId: v.optional(v.id("businesses")), name: v.string(), style: v.any(), isDefault: v.boolean(), createdAt: v.number(), updatedAt: v.number() }).index("by_updated", ["updatedAt"]).index("by_business", ["businessId"]).index("by_business_updated", ["businessId", "updatedAt"]),
  wsProfile: defineTable({ businessId: v.optional(v.id("businesses")), business: v.any(), updatedAt: v.number() }).index("by_business", ["businessId"]), // the business details documents start with
  wsFonts: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    family: v.string(),
    weight: v.number(),                     // 400, 700 …
    italic: v.boolean(),
    fileId: v.id("_storage"),
    fileName: v.string(),
    source: v.union(v.literal("upload"), v.literal("local"), v.literal("google")),
    createdAt: v.number(),
  }).index("by_family", ["family"]).index("by_business", ["businessId"]).index("by_business_family", ["businessId", "family"]),
  // S4: keys for Wrangler Sign's own Claude connector (/ws-mcp), separate from Wrangler Review's. Hash only.
  wsConnectorKeys: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    hash: v.string(),
    prefix: v.string(),
    label: v.string(),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),   // 8d: when it stops working on its own (none: until revoked)
    madeBy: v.optional(v.id("users")),   // 8d (8b review L8): the owner who made it; it stops if they stop being the owner
  }).index("by_hash", ["hash"]).index("by_business", ["businessId"]),
  // S3: the archive's own Dropbox app ("Wrangler Sign", App folder), separate from Wrangler Review's.
  wsDropbox: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    accountId: v.string(),
    email: v.optional(v.string()),
    name: v.optional(v.string()),
    refreshToken: v.string(),
    accessToken: v.optional(v.string()),
    accessExpiresAt: v.optional(v.number()),
    connectedAt: v.number(),
    lastError: v.optional(v.string()),
  }).index("by_business", ["businessId"]),
  // S2: one row per client signer of a sent version. The link is sign.wranglerportal.com/<token>; the email code
  // proves the signer controls the address it was sent to; a session (hash only) lets the page act after that.
  wsSignings: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    documentId: v.id("wsDocuments"),
    versionNumber: v.number(),
    signerKey: v.string(),
    name: v.string(),
    email: v.string(),
    title: v.optional(v.string()),
    order: v.number(),
    token: v.string(),
    status: v.union(v.literal("waiting"), v.literal("sent"), v.literal("signed"), v.literal("closed")),
    sentAt: v.optional(v.number()),
    lastEmailAt: v.optional(v.number()),
    openedAt: v.optional(v.number()),
    lastOpenEventAt: v.optional(v.number()),
    codeHash: v.optional(v.string()),
    codeExpiresAt: v.optional(v.number()),
    codeAttempts: v.optional(v.number()),
    codeSends: v.optional(v.array(v.number())),  // recent send times, for the rate limit
    failures: v.optional(v.array(v.number())),   // recent wrong codes
    failTotal: v.optional(v.number()),           // wrong codes over the link's whole life
    lockedUntil: v.optional(v.number()),
    verifiedAt: v.optional(v.number()),
    // 5i (541ac10 review H2): signed in person on the owner's phone: who checked them, on what, where. No email code.
    inPerson: v.optional(v.object({ at: v.number(), by: v.string(), device: v.string(), place: v.optional(v.string()) })),
    sessionHash: v.optional(v.string()),
    sessionExpiresAt: v.optional(v.number()),
    consentAt: v.optional(v.number()),
    consentVersion: v.optional(v.string()),
    viewedPages: v.optional(v.array(v.number())),
    adopted: v.optional(v.object({
      name: v.string(), title: v.optional(v.string()), method: v.union(v.literal("typed"), v.literal("drawn")),
      signatureFileId: v.id("_storage"), initialsFileId: v.id("_storage"), signatureSha256: v.string(), initialsSha256: v.string(), at: v.number(),
    })),
    initialed: v.optional(v.array(v.string())), // box ids
    signedAt: v.optional(v.number()),
    signedDate: v.optional(v.string()),           // the date written into date boxes, Central time
    signIp: v.optional(v.string()),
    signUserAgent: v.optional(v.string()),
  }).index("by_token", ["token"]).index("by_document", ["documentId", "versionNumber"]).index("by_email", ["email"]).index("by_status", ["status"]).index("by_business", ["businessId"]).index("by_business_status", ["businessId", "status"]), // by_email: Phase 1, the client's Documents; by_status: MT2, what waits for a signature
  wsVersions: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    documentId: v.id("wsDocuments"),
    number: v.number(),
    fileId: v.id("_storage"),           // the PDF exactly as uploaded; never modified
    fileName: v.string(),
    fileSha256: v.string(),
    fileBytes: v.number(),
    pages: v.array(v.object({ width: v.number(), height: v.number(), rotate: v.number() })),
    hasTextLayer: v.optional(v.boolean()), // false: probably a scan, markers can't be found
    signers: v.array(v.object({
      key: v.string(),                  // "heston" or a client key ("client", "client2", …), as used in markers
      name: v.string(),
      email: v.string(),
      title: v.optional(v.string()),
      order: v.number(),                // 1, 2, … (used when signingOrder is "sequence")
    })),
    boxes: v.array(v.object({
      id: v.string(),
      signer: v.string(),
      kind: v.union(v.literal("sign"), v.literal("initials"), v.literal("name"), v.literal("date"), v.literal("title")),
      page: v.number(), x: v.number(), y: v.number(), w: v.number(), h: v.number(),
      cover: v.optional(v.object({ page: v.number(), x: v.number(), y: v.number(), w: v.number(), h: v.number() })),
      fromMarker: v.optional(v.boolean()),
    })),
    signingOrder: v.union(v.literal("any"), v.literal("sequence")),
    payment: v.optional(v.object({ amountCents: v.number(), description: v.string() })), // draft invoice on completion (S3)
    approvedAt: v.optional(v.number()),
    lockHash: v.optional(v.string()),   // SHA-256 over the file hash + layout + signers + payment, at approval
    ownerSignedAt: v.optional(v.number()),
    ownerSignatureId: v.optional(v.id("wsOwnerSignatures")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_document", ["documentId", "number"]).index("by_business", ["businessId"]),
  // The audit trail: append-only, one chain per document. hash = SHA-256(prevHash + this event's canonical JSON).
  wsEvents: defineTable({
    documentId: v.id("wsDocuments"),
    seq: v.number(),
    at: v.number(),
    kind: v.string(),
    actor: v.string(),                  // "heston", "claude", "signer:<key>", "system"
    versionNumber: v.optional(v.number()),
    email: v.optional(v.string()),
    ip: v.optional(v.string()),
    userAgent: v.optional(v.string()),
    detail: v.optional(v.string()),
    prevHash: v.string(),
    hash: v.string(),
  }).index("by_document", ["documentId", "seq"]),
  // Security review (Oct 27): what Claude asked to do through the connector (approve, send, cancel). Nothing happens
  // until Heston confirms it on the document page, signed in; a request lasts a day.
  // D160 (Heston, Nov 6): people copied on a contract. They get an email when it's sent with a view-only link
  // (/c/<token> on the sign host: no boxes, nothing to sign), the signed copy at the end, and the cancellation if it's
  // cancelled. Never reminders. Their link is not a signing link: the signing functions only take wsSignings tokens.
  wsCopies: defineTable({
    businessId: v.optional(v.id("businesses")),
    documentId: v.id("wsDocuments"),
    versionNumber: v.number(),
    email: v.string(),                        // lower-case
    name: v.optional(v.string()),
    token: v.string(),
    sentAt: v.number(),
    emailedAt: v.optional(v.number()),
    emailError: v.optional(v.string()),
    openedAt: v.optional(v.number()),
    opens: v.number(),
  }).index("by_document", ["documentId", "versionNumber"]).index("by_token", ["token"]).index("by_business", ["businessId"]),

  wsRequests: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    documentId: v.id("wsDocuments"),
    what: v.union(v.literal("approve"), v.literal("send"), v.literal("cancel")),
    versionNumber: v.number(),
    expiresInDays: v.optional(v.number()),
    cc: v.optional(v.array(v.object({ email: v.string(), name: v.optional(v.string()) }))), // D160: who to copy when it's sent
    reason: v.optional(v.string()),
    said: v.string(),                      // what Claude said Heston told it in chat
    layoutHash: v.optional(v.string()),    // Phase 8a review H3: approve only: the layout Claude asked about (Confirm refuses a changed one)
    status: v.union(v.literal("pending"), v.literal("done"), v.literal("declined"), v.literal("expired"), v.literal("replaced"), v.literal("failed"), v.literal("overtaken")),  // overtaken: Heston did it himself with the page's own buttons
    error: v.optional(v.string()),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
  }).index("by_document", ["documentId", "status"]).index("by_status", ["status", "createdAt"]).index("by_business", ["businessId"]).index("by_business_status", ["businessId", "status", "createdAt"]),
  // Heston's adopted signature. A new adoption replaces the old one (replacedAt); old ones are kept for the record.
  wsOwnerSignatures: defineTable({
    businessId: v.optional(v.id("businesses")), // Phase 0.5d step 2; required from step 3
    name: v.string(),
    title: v.string(),
    method: v.union(v.literal("typed"), v.literal("drawn")),
    signatureFileId: v.id("_storage"),
    initialsFileId: v.id("_storage"),
    signatureSha256: v.string(),
    initialsSha256: v.string(),
    adoptedAt: v.number(),
    replacedAt: v.optional(v.number()),
  }).index("by_adopted", ["adoptedAt"]).index("by_business", ["businessId"]).index("by_business_adopted", ["businessId", "adoptedAt"]),

  // Phase 0 only: results of the frame-accuracy test page (lab/frametest.html).
  phase0Runs: defineTable({
    createdAt: v.string(),
    label: v.string(),
    device: v.string(),
    browser: v.string(),
    source: v.string(),
    engine: v.string(),
    pass: v.boolean(),
    userAgent: v.string(),
    results: v.any(),
    misses: v.any(),
  }),

  // Wrangler Portal, Phase 0.5d step 1 (Oct 28): more than one business. Wrangler Productions was business #1; MT1
  // (Dec 21): it's one business like any other, none is the default. A membership ties a person (by email; their account once they have one) to a business with a
  // role. Step 1 only adds these; nothing reads a business yet except the access helpers, which pass it along.
  // Phase 7 step 1 (D106, D110, D134; Nov 18): Heston invites a business from the platform admin page. The person who
  // accepts (signs up with this email within 14 days) becomes the owner of a new business with this name. Platform-level
  // (no businessId): only the platform admin reads it.
  // D212 (Dec 4): demo links (only ever on the demo deployment, DEMO_MODE; D218). One per person Heston sends it to;
  // each has its own copy of the sample business (businesses.demo). Made, listed, extended and ended from the live
  // /admin › Demos through the demo deployment's /demo-admin endpoint (a shared secret).
  demoLinks: defineTable({
    token: v.string(),                 // the link's secret part (demo data only; Heston copies the link again later)
    tag: v.string(),                   // short, in the copy's made-up email addresses so copies never share a login
    name: v.string(),                  // who it's for ("Sam")
    email: v.optional(v.string()),     // for Heston's list only; never emailed (D214)
    note: v.optional(v.string()),
    createdAt: v.number(),
    endsAt: v.number(),                // 14 days, or later with Add 14 days
    endedAt: v.optional(v.number()),   // End now, or the day it ran out
    businessId: v.optional(v.id("businesses")), // the copy now (Start over makes a new one)
    users: v.optional(v.object({ owner: v.id("users"), client: v.id("users"), vendor: v.id("users") })),
    visits: v.number(),
    sides: v.array(v.string()),        // the sides they tried: owner, client, vendor
    firstOpenedAt: v.optional(v.number()),
    lastOpenedAt: v.optional(v.number()),
    lastVisitAt: v.optional(v.number()), // a visit counts once per 30 minutes
    startOvers: v.optional(v.number()),
    recentStartOvers: v.optional(v.array(v.number())), // review L7: when the last few happened (a few an hour at most)
    askedInviteAt: v.optional(v.number()), // D217
  }).index("by_token", ["token"]).index("by_business", ["businessId"]).index("by_tag", ["tag"]).index("by_open_ends", ["endedAt", "endsAt"]),
  // D216 (Dec 4): the demo deployment's shared sample cuts (Tears of Steel, CC BY), uploaded once by the demo deploy.
  demoAssets: defineTable({
    key: v.string(), storageId: v.id("_storage"), url: v.string(),
    frames: v.number(), fpsNum: v.number(), fpsDen: v.number(), width: v.number(), height: v.number(), bytes: v.number(), createdAt: v.number(),
  }).index("by_key", ["key"]),
  // D212: what a send would have done in a demo copy ("In your own portal, this would email …"). The demo bar shows the
  // newest one to whoever pressed it. A business table: it goes with the copy.
  demoNotices: defineTable({
    businessId: v.optional(v.id("businesses")),
    text: v.string(),                  // "email Invoice INV-0019 to Maya Brooks"
    see: v.optional(v.union(v.literal("client"), v.literal("vendor"))), // "See what Maya sees ›"
    seeName: v.optional(v.string()),
    at: v.number(),
  }).index("by_business_at", ["businessId", "at"]).index("by_business", ["businessId"]),
  businessInvites: defineTable({
    email: v.string(),                 // lower-case: the owner's
    business: v.string(),              // the business's name, as Heston typed it
    note: v.optional(v.string()),      // the note in the email
    createdAt: v.number(),
    sentAt: v.number(),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
    declinedAt: v.optional(v.number()), // MT3: they said no; sending it again clears it
    acceptedAt: v.optional(v.number()),
    businessId: v.optional(v.id("businesses")), // made when accepted
    self: v.optional(v.boolean()),     // MT4: they made it themselves (Create account, or Start a business in the switcher), not Heston
    terms: v.optional(v.object({ version: v.string(), at: v.number() })), // MT4: the terms they agreed to, copied to the business
  }).index("by_email", ["email"]),
  // MT4 step 3 (Heston, Dec 22): people who asked for an invite on the public form (signup.ts). One row per email. Only the
  // platform admin reads them; a declined one is deleted after 90 days.
  accessRequests: defineTable({
    email: v.string(), name: v.string(), business: v.string(), does: v.optional(v.string()), website: v.optional(v.string()), about: v.optional(v.string()),
    from: v.union(v.literal("site"), v.literal("demo")), at: v.number(), status: v.union(v.literal("new"), v.literal("invited"), v.literal("declined")),
    answeredAt: v.optional(v.number()), inviteId: v.optional(v.id("businessInvites")),
  }).index("by_email", ["email"]).index("by_status_answered", ["status", "answeredAt"]),
  // MT4 step 4: someone partway through Create account: the emailed code (its hash), waiting to be typed. No business or
  // login exists until it is. One row per email, gone when used or a day old.
  signupStarts: defineTable({
    email: v.string(), codeHash: v.string(), tries: v.number(), at: v.number(), expiresAt: v.number(),
  }).index("by_email", ["email"]).index("by_at", ["at"]),
  // MT4 step 4: who may make a business: only the invited (no row), or anyone ("open"). The platform admin switches it.
  signupMode: defineTable({ key: v.literal("signup"), open: v.boolean(), at: v.number(), by: v.string() }).index("by_key", ["key"]),
  // WP for Mac's download (Heston, Dec 22): one row, who may have it. No row means nobody.
  macDownload: defineTable({ key: v.literal("mac"), mode: v.union(v.literal("closed"), v.literal("invited"), v.literal("accounts")), updatedAt: v.number() }).index("by_key", ["key"]),
  // The people the platform admin invited to it. A platform list, not a business's: an email address, never whose client it is.
  macDownloadPeople: defineTable({
    email: v.string(),                 // lower-case
    note: v.optional(v.string()),      // the note in the email
    inviteId: v.optional(v.id("businessInvites")), // the business invite that came with it, for someone new to WP
    inviteSentAt: v.optional(v.number()), // that invite's sentAt then: once it's sent again from Businesses, it's no longer this one's to renew or cancel
    createdAt: v.number(),
    sentAt: v.number(),
    expiresAt: v.number(),             // the invite's 14 days; once they've downloaded, access stays until it's removed
    linkHash: v.optional(v.string()),  // sha256 of the emailed link's token (the token is only in the email)
    linkFor: v.optional(v.string()),   // the address it went to: after an email change, the old email's link says nothing of the new one
    revokedAt: v.optional(v.number()),
    firstAt: v.optional(v.number()), lastAt: v.optional(v.number()), lastVersion: v.optional(v.string()), // downloads started
  }).index("by_email", ["email"]).index("by_link", ["linkHash"]),
  // MT4 (Heston, Dec 22): a business the platform admin paused (lib/paused.ts). Open while endedAt is missing; the ended ones
  // stay, so the admin can see when and why. `hard`: its clients and vendors are shut out too, not only its staff.
  businessPauses: defineTable({
    businessId: v.id("businesses"), at: v.number(), by: v.string(), reason: v.string(), hard: v.optional(v.boolean()),
    endedAt: v.optional(v.number()), endedBy: v.optional(v.string()),
  }).index("by_business_ended", ["businessId", "endedAt"]).index("by_ended", ["endedAt"]),
  // MT5 step 4 (Heston, Dec 23): what a business pays for WP: one row each, only once it has a trial, a plan it buys or one
  // the platform admin priced (none: nothing to pay, no limits in time). Stripe holds the money; this is WP's copy, always
  // read back from Stripe (wpBilling.ts). `stage` is lib/wpStage.ts's answer, kept so the guard and open pages see it move.
  // seq, applied: readings of Stripe in the order they were started, so an older answer never replaces a newer one.
  wpBilling: defineTable({
    businessId: v.id("businesses"),
    stage: v.union(v.literal("none"), v.literal("trial"), v.literal("paid"), v.literal("grace"), v.literal("readonly"), v.literal("lapsed")),
    free: v.optional(v.boolean()), ok: v.optional(v.boolean()), failedAt: v.optional(v.number()), endedAt: v.optional(v.number()), trialEndsAt: v.optional(v.number()),
    customerId: v.optional(v.string()), live: v.optional(v.boolean()), // live: the customer is in Stripe's live mode
    sub: v.optional(v.object({ id: v.string(), itemId: v.optional(v.string()), status: v.string(), alive: v.boolean(), kind: v.optional(v.union(v.literal("freelancer"), v.literal("multi"), v.literal("agency"))),
      every: v.union(v.literal("month"), v.literal("year")), cents: v.number(), periodEnd: v.optional(v.number()), cancelAt: v.optional(v.number()), more: v.optional(v.boolean()) })),
    card: v.optional(v.object({ brand: v.string(), last4: v.string() })),
    // The Agency terms the platform admin set, until they're paid for at that price (then they're the business's plan).
    offer: v.optional(v.object({ seats: v.number(), mobile: v.number(), desktop: v.number(), web: v.number(), cents: v.number() })),
    checkoutId: v.optional(v.string()), busyAt: v.optional(v.number()), // the last payment page opened; one is being opened now
    wants: v.optional(v.object({ seats: v.number(), until: v.number() })), // the plan being paid for on a page that's open: no more people than it has meanwhile
    resetAt: v.optional(v.number()), // the platform admin gave it a new start then: what failed or ended before doesn't count
    pm: v.optional(v.string()), tried: v.optional(v.string()), // the customer's own card as last read; the bill and card last tried, so a refused one isn't tried daily
    seq: v.number(), applied: v.number(), syncedAt: v.optional(v.number()), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_customer", ["customerId"]).index("by_stage", ["stage"]),
  // MT5 step 4: an owner asked about the Agency plan (frame 7, "Tell us about your agency"). The platform admin answers it on
  // the Requests tab by setting the plan, or closes it.
  agencyAsks: defineTable({
    businessId: v.id("businesses"), email: v.string(), people: v.number(), about: v.optional(v.string()), at: v.number(),
    status: v.union(v.literal("new"), v.literal("done")), answeredAt: v.optional(v.number()),
  }).index("by_business", ["businessId"]).index("by_status", ["status", "at"]).index("by_email", ["email"]),
  businesses: defineTable({
    slug: v.string(),               // short, unique, lower-case ("wrangler")
    // D212: a demo copy (only on the demo deployment): the link it belongs to. retiredAt: Start over or the link's end
    // replaced it; it's being cleared in the background and nobody can sign in to it.
    demo: v.optional(v.object({ linkId: v.id("demoLinks"), retiredAt: v.optional(v.number()) })),
    name: v.string(),               // "Wrangler Productions"
    marketing: v.optional(v.object({ skipApproval: v.optional(v.boolean()) })), // MK2 (Dec 22): posts don't need the owner's approval; only the owner sets it
    invitedFrom: v.optional(v.id("businessInvites")), // Phase 7: a business made from Heston's invite (beta)
    terms: v.optional(v.object({ version: v.string(), at: v.number() })), // MT4: the terms its owner agreed to when they made it
    sentSeconds: v.optional(v.number()), // MT4: how much a business on the starting limits has had transcribed, all told
    newLimits: v.optional(v.boolean()), // MT4-D5: on a new business's starting limits (lib/newLimits.ts) until the platform admin lifts them
    monthSeconds: v.optional(v.object({ month: v.string(), n: v.number() })), // MT5: transcripts sent this month, on a plan with a limit
    // MT5 step 2 (Heston, Dec 23): WP's own plan it's on (lib/wpPlans.ts); none: no limits. The platform admin sets it, or Stripe's word that it's bought (wpBilling.ts).
    // agreed: an Agency's own numbers (seats, and devices for each person) and its price a month, if there is one yet.
    plan: v.optional(v.object({ kind: v.union(v.literal("freelancer"), v.literal("multi"), v.literal("agency")), at: v.number(),
      agreed: v.optional(v.object({ seats: v.number(), mobile: v.number(), desktop: v.number(), web: v.number(), cents: v.optional(v.number()) })) })),
    setupDoneAt: v.optional(v.number()),               // Phase 7 step 2: when its setup was finished (or skipped through)
    // Phase 7 step 2 (D109): where its owner is in setup, and when each part was done. Wrangler never has it (D114).
    setup: v.optional(v.object({ step: v.number(), business: v.optional(v.number()), email: v.optional(v.number()), pricing: v.optional(v.number()),
      connections: v.optional(v.number()), client: v.optional(v.number()), hidden: v.optional(v.boolean()) })),
    legalName: v.optional(v.string()), // "Wrangler Productions, a DBA of Hill Creative LLC"
    createdAt: v.number(),
    // Phase 1 (Oct 29): Business settings. The portal, its emails and the signing pages wear these.
    ownerName: v.optional(v.string()),     // "Heston Hill": who the emails say sent things
    emailFromName: v.optional(v.string()), // the From name on emails ("Wrangler Productions")
    replyTo: v.optional(v.string()),       // where clients' replies go (defaults to the owner's email)
    address: v.optional(v.string()),       // Oct 30: shown on invoices, receipts and email footers (Stripe requires it on receipts). Dec 9: its lines are kept
    phone: v.optional(v.string()),         // Dec 9 (Heston): printed on invoices, receipts and their PDFs (not on email footers)
    privacyUrl: v.optional(v.string()),    // the privacy policy link, same places
    logoFileId: v.optional(v.id("_storage")), // shown in the portal and on emails
    logoLightFileId: v.optional(v.id("_storage")), // the same logo for light backgrounds (emails, PDFs); Settings › Business, Oct 29
    // Nov 21 (Heston): the business's EIN, printed on its invoices and receipts. Kept in Stripe as the connected account's own
    // tax ID (stripeId, on accountId) so Stripe's invoices carry it too. Only the owner sets it (Settings › Payments); it's
    // printed on invoices, so whoever can open one sees it there. toRemove: old Stripe tax IDs Stripe wouldn't delete yet.
    taxId: v.optional(v.object({ type: v.literal("us_ein"), value: v.string(), stripeId: v.optional(v.string()), accountId: v.optional(v.string()), updatedAt: v.number() })),
    taxIdToRemove: v.optional(v.array(v.object({ id: v.string(), account: v.string() }))),
    // Re-check (Nov 21): one tidy-up at a time (when it started), and whether a subscription still waits to be moved.
    taxIdTidyAt: v.optional(v.number()),
    taxIdTidy: v.optional(v.string()),
    taxIdPending: v.optional(v.boolean()),
    accent: v.optional(v.string()),        // #rrggbb
    background: v.optional(v.string()),    // #rrggbb
    // Old, unused (the module switches went Nov 2; Dec 9: no longer shown or saved). Kept so stored businesses still load.
    modules: v.optional(v.object({ review: v.boolean(), docs: v.boolean(), payments: v.boolean(), projects: v.optional(v.boolean()) })),
    teamRoles: v.optional(v.any()), // Phase 5e: each role's switches (Settings › Team › Roles; lib/perms.ts rolePerms)
    updatedAt: v.optional(v.number()),
    // Phase 2 Part A (Oct 29): revision rounds (each version is a round, D23; default 2, D23b) and the watermark look
    // on review copies (D24: on for every client unless switched off on the client).
    roundsDefault: v.optional(v.number()),
    roundsOff: v.optional(v.boolean()), // revision rounds switched off for the whole business
    watermark: v.optional(v.object({ corner: v.union(v.literal("tl"), v.literal("tr"), v.literal("bl"), v.literal("br"), v.literal("c")), size: v.union(v.literal("small"), v.literal("large")), opacity: v.number(), mark: v.optional(v.union(v.literal("logo"), v.literal("text"), v.literal("both"))), text: v.optional(v.string()) })), // Nov 2: center, and your own text
    // Phase 2 Part B (D45): the business's own Stripe account, connected to the portal's platform account. Money goes
    // straight to it; the portal only mirrors what Stripe holds.
    stripe: v.optional(v.object({
      accountId: v.string(),
      status: v.union(v.literal("pending"), v.literal("needs_info"), v.literal("connected"), v.literal("disconnected")),
      chargesEnabled: v.boolean(), payoutsEnabled: v.boolean(), detailsSubmitted: v.boolean(),
      displayName: v.optional(v.string()), bankLast4: v.optional(v.string()), livemode: v.boolean(),
      due: v.optional(v.array(v.string())), disabledReason: v.optional(v.string()), verifying: v.optional(v.boolean()),
      methods: v.optional(v.array(v.string())),           // what clients can pay with: card, us_bank_account, link
      // Apple Pay, Google Pay and Link in the portal's Pay page need the portal's address registered on the business's
      // own account (direct charges). Done once per address, when the account is connected or on the first Pay.
      domain: v.optional(v.object({ name: v.string(), at: v.number(), ok: v.boolean(), applePay: v.optional(v.string()), error: v.optional(v.string()) })),
      startedAt: v.number(), connectedAt: v.optional(v.number()), disconnectedAt: v.optional(v.number()), checkedAt: v.number(),
    })),
    // Phase 3: Settings › Estimate rates (lib/estimate.ts Rates). Missing: Wrangler's from me-wrangler § 4, others empty.
    estimateRates: v.optional(v.any()),
    // MT1 (Heston, Dec 21, MT1-D2/D3): a business the platform admin protects from deletion, and the features from before
    // WP took more than one business that only this business has until MT6 makes them everyone's (Wrangler's are on):
    // Slack alerts and website leads on the platform's own keys, Stripe draft invoices from signed contracts, vendor
    // payouts, the starter contract and document details, and no "Powered by" line on its emails.
    protected: v.optional(v.boolean()),
    bankLogins: v.optional(v.object({ limit: v.number(), used: v.number() })), // B4: real bank logins it may connect (none: 0). A login is used up for good, even when removed
    legacy: v.optional(v.object({ slack: v.optional(v.boolean()), leads: v.optional(v.boolean()), signStripe: v.optional(v.boolean()), payouts: v.optional(v.boolean()),
      starter: v.optional(v.boolean()), noPoweredBy: v.optional(v.boolean()) })),
    brandKit: v.optional(v.any()),           // Phase 3b (D71): Settings › Brand kit (convex/brandKit.ts)
    quoteSeq: v.optional(v.number()),        // Phase 3b: the last quote number used (D74)
    proposalSeq: v.optional(v.number()),     // Phase 3b: the last proposal number used (D85)
    kickoff: v.optional(v.any()),            // Phase 4 (Nov 2): the business's own kickoff brief questions (lib/kickoff.ts)
    questionnaire: v.optional(v.any()),      // Phase 3b (D70): the business's own proposal questionnaire (lib/questionnaire.ts)
    // Phase 2b (D64): when Stripe's last retry of a subscription payment fails: keep it past due (default) or cancel it.
    subFailRule: v.optional(v.union(v.literal("past_due"), v.literal("cancel"))),
    // Phase 5 (D98): Settings › Payments › Footage storage. Missing: Wrangler on, $100/year, kept 30 days; others off.
    footage: v.optional(v.object({ on: v.boolean(), priceCents: v.number(), keepDays: v.number() })),
    delivery: v.optional(v.object({ termYears: v.number(), priceCents: v.number(), offerRenewal: v.boolean(), reminders: v.optional(v.boolean()) })), // 5n (D196): Settings › Payments › Delivery
    // Phase 2 Part B step 4 (D51): automatic invoice reminders, off until the owner turns them on (that's their OK).
    reminders: v.optional(v.object({
      on: v.boolean(),
      beforeDays: v.number(),   // days before the due date (0 = none before)
      afterDays: v.number(),    // the first overdue reminder, days after the due date (0 = on the day)
      everyDays: v.number(),    // then every n days while overdue
      stopAfter: v.number(),    // at most this many overdue reminders
    })),
  }).index("by_slug", ["slug"]).index("by_stripe_account", ["stripe.accountId"]),

  // Phase 3 (Oct 31): the pipeline. A deal is one card: a lead from the website or added by hand, or the job an estimate
  // is for. Seven fixed stages (D59); events only ever move a card forward, a card dragged by hand stays until a later
  // event moves it further (D60). Back office only.
  deals: defineTable({
    businessId: v.optional(v.id("businesses")),
    title: v.string(),
    clientId: v.optional(v.id("clients")),       // the company (made at the first estimate for a website lead, D56)
    contactEmail: v.optional(v.string()),
    projectId: v.optional(v.id("projects")),
    documentId: v.optional(v.id("wsDocuments")), // the contract drafted from its estimate
    estimateId: v.optional(v.id("estimates")),
    valueCents: v.optional(v.number()),
    stage: v.union(v.literal("lead"), v.literal("quoted"), v.literal("contract_sent"), v.literal("signed"), v.literal("in_production"), v.literal("delivered"), v.literal("paid")),
    source: v.union(v.literal("website"), v.literal("hand"), v.literal("estimate"), v.literal("accepted"), v.literal("call")), // accepted: D149's quiet lead; call: booked a call (5d)
    quiet: v.optional(v.boolean()),               // D149: someone who isn't a client accepted; kept off the Pipeline board until "Move to Quoted?"
    lead: v.optional(v.object({ name: v.string(), email: v.string(), company: v.optional(v.string()), phone: v.optional(v.string()), message: v.optional(v.string()),
      unconfirmed: v.optional(v.boolean()), // Nov 19: the website form's email was already a client person's when it came in (nothing checks it)
      fields: v.array(v.object({ label: v.string(), value: v.string() })), at: v.number() })),
    closedAt: v.optional(v.number()),            // "Not a lead", or taken off the board
    history: v.array(v.object({ kind: v.string(), at: v.number(), by: v.optional(v.string()), detail: v.optional(v.string()) })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_document", ["documentId"]).index("by_client", ["clientId"]).index("by_business", ["businessId"]),

  estimates: defineTable({
    businessId: v.optional(v.id("businesses")),
    dealId: v.optional(v.id("deals")),
    clientId: v.optional(v.id("clients")),
    projectId: v.optional(v.id("projects")),
    title: v.string(),
    scope: v.string(),
    input: v.any(),                              // EstimateInput (lib/estimate.ts) plus the shooting unit
    rates: v.any(),                              // the rates as they were when it was saved
    result: v.any(),                             // Estimate (lib/estimate.ts)
    documentId: v.optional(v.id("wsDocuments")),
    buildId: v.optional(v.id("wsBuilds")),
    contractAt: v.optional(v.number()),         // when Make contract draft last wrote the draft (its numbers are from this save)
    contractClaimAt: v.optional(v.number()),    // a Make contract draft in progress (one at a time)
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_deal", ["dealId"]).index("by_project", ["projectId"]).index("by_business", ["businessId"]),

  followUps: defineTable({
    businessId: v.optional(v.id("businesses")),
    dealId: v.optional(v.id("deals")),
    clientId: v.optional(v.id("clients")),
    who: v.string(),
    email: v.optional(v.string()),
    about: v.string(),
    due: v.string(),                             // yyyy-mm-dd
    note: v.optional(v.string()),
    remind: v.optional(v.union(v.literal("morning_of"), v.literal("day_before"))), // "Remind me" (Add follow-up dialog)
    doneAt: v.optional(v.number()),
    draft: v.optional(v.boolean()),              // made by Claude: does nothing until confirmed (D67)
    createdBy: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_client", ["clientId"]).index("by_deal", ["dealId"]).index("by_business", ["businessId"]),

  // Phase 3b (Oct 31): Quick quotes (Payments › Quotes). A quote has its own number (WRNGLR-Q-0001, D74), lines like an
  // invoice's, a deposit and a valid-until date. Sent, it gets a long random token: the client's page at /q/<token>
  // (no account, D81) where they accept or decline, recorded with name, time, IP and device. Nothing converts or moves
  // on its own (D84): the owner answers each prompt.
  quotes: defineTable({
    businessId: v.optional(v.id("businesses")),
    number: v.string(),
    seq: v.number(),
    status: v.union(v.literal("draft"), v.literal("sent"), v.literal("accepted"), v.literal("declined"), v.literal("void")),
    clientId: v.optional(v.id("clients")),
    dealId: v.optional(v.id("deals")),
    projectId: v.optional(v.id("projects")),
    contact: v.optional(v.object({ name: v.string(), email: v.string(), company: v.optional(v.string()) })), // D149: optional ("No client yet"); whoever accepts once accepted
    title: v.string(),
    lines: v.array(v.object({ id: v.string(), description: v.string(), qty: v.number(), unitCents: v.number(), suggestedCents: v.optional(v.number()), note: v.optional(v.string()), item: v.optional(v.object({ productId: v.id("products"), priceId: v.string(), unitCents: v.number(), description: v.string() })) })),
    discountCents: v.optional(v.number()),
    taxPercent: v.optional(v.number()),
    deposit: v.object({ kind: v.union(v.literal("percent"), v.literal("amount")), value: v.number() }),
    validUntil: v.string(),                       // yyyy-mm-dd
    terms: v.optional(v.string()),
    questions: v.optional(v.any()),               // the quick questions' answers (what's the job, days, level)
    totalCents: v.number(),
    token: v.optional(v.string()),                // the one link of a quote sent before D149
    linkToken: v.optional(v.string()),            // D149: Copy link (anyone with it)
    linkOpens: v.optional(v.number()),
    sentAt: v.optional(v.number()),
    viewedAt: v.optional(v.number()),
    response: v.optional(responseV), // D149: who answered (name, and email and company when given)
    asked: v.optional(v.object({ move: v.optional(v.union(v.literal("yes"), v.literal("no"))), draft: v.optional(v.union(v.literal("done"), v.literal("later"))), seen: v.optional(v.boolean()) })),
    made: v.optional(v.object({ buildId: v.optional(v.id("wsBuilds")), invoiceId: v.optional(v.id("invoices")) })),
    voidedAt: v.optional(v.number()),
    history: v.array(v.object({ kind: v.string(), at: v.number(), by: v.optional(v.string()), detail: v.optional(v.string()) })),
    createdBy: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_token", ["token"]).index("by_client", ["clientId"]).index("by_deal", ["dealId"]).index("by_updated", ["updatedAt"]).index("by_link_token", ["linkToken"]).index("by_project", ["projectId"]).index("by_business", ["businessId"]).index("by_business_updated", ["businessId", "updatedAt"]),

  // Phase 3b · Proposals (D69): a written pitch made in the builder (its wsBuilds row, kind "proposal"), numbered
  // {prefix}-P-0001 (D85). Sending freezes the PDF, the contact and the totals; the client reads it at /p/<token> and
  // accepts or declines (D73, D86), recorded like quotes. Nothing moves or converts on its own (D84).
  proposals: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.optional(v.id("projects")),  // D204 (Nov 16): its home when it sits on a project
    buildId: v.id("wsBuilds"),
    number: v.string(),
    seq: v.number(),
    status: v.union(v.literal("draft"), v.literal("waiting"), v.literal("ready"), v.literal("sent"), v.literal("accepted"), v.literal("declined"), v.literal("void")),
    templateId: v.optional(v.id("wsTemplates")),
    clientId: v.optional(v.id("clients")),
    dealId: v.optional(v.id("deals")),
    contact: v.optional(v.object({ name: v.string(), email: v.string(), company: v.optional(v.string()) })), // frozen when sent
    fromName: v.optional(v.string()),            // who replies go to (the business contact), frozen when sent
    totalCents: v.optional(v.number()),          // frozen when sent
    depositCents: v.optional(v.number()),
    depositPct: v.optional(v.number()),
    lineCount: v.optional(v.number()),
    pdfId: v.optional(v.id("_storage")),         // the PDF as sent
    message: v.optional(v.string()),
    drafted: v.optional(v.literal("claude")),    // Claude wrote the draft through the connector (the review banner)
    source: v.optional(v.union(v.literal("template"), v.literal("blank"), v.literal("questionnaire"), v.literal("copy"))),
    filling: v.optional(v.boolean()),            // the questionnaire is still being answered
    answers: v.optional(v.any()),                // the questionnaire's answers, by question id (and __lines, the priced lines)
    qStep: v.optional(v.number()),               // the step they were on ("Save and finish later")
    deck: v.optional(v.object({ kit: v.union(v.literal("business"), v.literal("client")), note: v.optional(v.string()), askedAt: v.optional(v.number()) })), // D72
    token: v.optional(v.string()),                // the one link of a proposal sent before D149
    linkToken: v.optional(v.string()),            // D149: Copy link (anyone with it)
    linkExpiresAt: v.optional(v.number()),        // Nov 18 (Heston): every link to it (emailed and copied) stops working after this
    linkOpens: v.optional(v.number()),
    sentAt: v.optional(v.number()),
    viewedAt: v.optional(v.number()),
    response: v.optional(responseV), // D149: who answered (name, and email and company when given)
    asked: v.optional(v.object({ move: v.optional(v.union(v.literal("yes"), v.literal("no"))), contract: v.optional(v.union(v.literal("done"), v.literal("later"))), seen: v.optional(v.boolean()) })),
    made: v.optional(v.object({ buildId: v.optional(v.id("wsBuilds")) })),
    voidedAt: v.optional(v.number()),
    history: v.array(v.object({ kind: v.string(), at: v.number(), by: v.optional(v.string()), detail: v.optional(v.string()) })),
    createdBy: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_token", ["token"]).index("by_build", ["buildId"]).index("by_client", ["clientId"]).index("by_deal", ["dealId"]).index("by_updated", ["updatedAt"]).index("by_link_token", ["linkToken"]).index("by_project", ["projectId"]).index("by_business", ["businessId"]).index("by_business_updated", ["businessId", "updatedAt"]),
  // D149 (Nov 4): each person a quote or proposal was emailed to, with their own link: opens, and their accept or
  // decline. One person accepting closes every other link ("Already accepted on {date}", never who).
  offerRecipients: defineTable({
    businessId: v.optional(v.id("businesses")),
    quoteId: v.optional(v.id("quotes")),
    proposalId: v.optional(v.id("proposals")),
    email: v.string(),                             // lower-case
    name: v.optional(v.string()),
    token: v.string(),
    sentAt: v.number(),
    openedAt: v.optional(v.number()),
    opens: v.number(),
    stoppedAt: v.optional(v.number()),             // "Stop this person's link"
    response: v.optional(responseV),
  }).index("by_quote", ["quoteId"]).index("by_proposal", ["proposalId"]).index("by_token", ["token"]).index("by_business", ["businessId"]),

  // Phase 3c · Vendors (D91–D104): the subcontractors a business hires. One row per business per vendor (D94: the same
  // person working for two businesses has two rows, each seen only by its business). W-9 per business (D100); payment
  // details are the method and a note only, never bank numbers (D101).
  vendors: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    email: v.string(),                                   // lower-case; the vendor portal login (step 4)
    roles: v.array(v.string()),                          // Shooter, Editor, Drone pilot…
    rates: v.array(v.object({ role: v.string(), unit: v.union(v.literal("day"), v.literal("hour")), cents: v.number() })),
    basedIn: v.optional(v.string()),
    phone: v.optional(v.string()),
    portfolio: v.optional(v.string()),
    gear: v.optional(v.array(v.string())),
    notes: v.optional(v.string()),
    pictureFileId: v.optional(v.id("_storage")),         // Dec 17 (Heston): their logo or photo, shown in place of their initials
    about: v.optional(noteBlocksV),                      // Dec 17: the owner's description of them, like a project's notes (never shown to the vendor)
    invitedAt: v.optional(v.number()),                   // invited to the vendor portal
    inviteExpiresAt: v.optional(v.number()),             // Phase 7 (D134): the invite works 14 days, unless they joined; older invites have none
    declinedAt: v.optional(v.number()), // MT3: they said no; sending it again clears it
    joinedAt: v.optional(v.number()),                    // signed in to it
    w9: v.optional(v.object({ fileId: v.id("_storage"), name: v.string(), uploadedAt: v.number() })),
    payMethod: v.optional(v.object({ method: v.string(), note: v.optional(v.string()) })),
    businessName: v.optional(v.string()),               // step 4: their own business name, if they have one
    // Pay in portal (Nov 2): their Stripe recipient on the business's own Stripe account (vendorPayouts.ts). Bank
    // details live at Stripe; the portal keeps only the bank's name and last 4 to show.
    payout: v.optional(v.object({ recipientId: v.string(), mode: v.string(), ready: v.boolean(), needsInfo: v.optional(v.boolean()),
      payoutMethodId: v.optional(v.string()), last4: v.optional(v.string()), bankName: v.optional(v.string()), checkedAt: v.number() })),
    address: v.optional(v.string()),                    // step 4: mailing address, for 1099s
    // Phase 7 step 4 (D108, D111, D94): their onboarding for this business: where they are, and when the profile and the
    // tour were done (the W-9 and how they're paid count as done when they're on file).
    onboard: v.optional(v.object({ step: v.number(), profile: v.optional(v.number()), tour: v.optional(v.number()), tourSkipped: v.optional(v.boolean()) })),
    archivedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_email", ["email"]).index("by_business", ["businessId"]),

  // Phase 3c step 3 · briefings (D97, S5 · Phase 3c 730:4522, 731:3904): a shoot or edit brief made in the builder (its
  // wsBuilds row, kind "briefing"), sent to a vendor booked on the project (email 25). The vendor reads the PDF that was
  // sent and presses "I've read it" in their portal (step 4). Never signed.
  // D147 (Nov 3, built Nov 4): a briefing no longer needs a booked vendor. The project is optional; "Send to" holds
  // vendors (booked or not) and typed emails; Share emails each of them their own link (briefingRecipients), and a
  // copied link (linkToken) counts opens without names. linkOff turns every link off (and back on).
  briefings: defineTable({
    businessId: v.optional(v.id("businesses")),
    buildId: v.id("wsBuilds"),
    projectId: v.optional(v.id("projects")),
    bookingId: v.optional(v.id("vendorBookings")),      // who it's for (a booking on this project)
    starter: v.optional(v.union(v.literal("shoot"), v.literal("edit"))),
    status: v.union(v.literal("draft"), v.literal("sent")),
    pdfId: v.optional(v.id("_storage")),                // frozen at send: what the vendor reads
    sentAt: v.optional(v.number()),
    sentTo: v.optional(v.object({ vendorId: v.id("vendors"), name: v.string(), email: v.string() })),
    readAt: v.optional(v.number()),                     // "I've read it" (the vendor side, step 4; briefings sent before D147)
    sendTo: v.optional(v.array(v.object({ vendorId: v.optional(v.id("vendors")), email: v.string(), name: v.optional(v.string()) }))), // the draft's Send to
    linkToken: v.optional(v.string()),                  // Copy link: anyone with it can read; opens counted, not named
    linkOff: v.optional(v.boolean()),                   // Q91 (a)(b): off stops every link, emailed ones too; can be turned back on
    linkExpiresAt: v.optional(v.number()),              // Nov 18 (Heston): every link stops working after this (the vendor portal is unaffected)
    linkOpens: v.optional(v.number()),
    linkReads: v.optional(v.number()),                  // "I've read it" pressed on the copied link (no name)
    // D161 (Heston, Nov 6): a sent briefing can be edited; "Update the link" puts the new PDF behind every link.
    editedAt: v.optional(v.number()),                   // when the live copy was last updated (shown as "Updated …")
    shown: v.optional(v.object({ title: v.string(), dates: v.optional(v.string()), buildAt: v.optional(v.number()) })), // the live copy's title, dates, and the edit it was made from
    history: v.array(v.object({ kind: v.string(), at: v.number(), by: v.optional(v.string()), detail: v.optional(v.string()) })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_build", ["buildId"]).index("by_project", ["projectId"]).index("by_booking", ["bookingId"]).index("by_link_token", ["linkToken"]).index("by_business", ["businessId"]),
  // D147 (Q91 d): each person a briefing was emailed to, with their own link (/b/<token>): who opened it and who read it.
  briefingRecipients: defineTable({
    businessId: v.optional(v.id("businesses")),
    briefingId: v.id("briefings"),
    email: v.string(),                                  // lower-case
    name: v.optional(v.string()),
    vendorId: v.optional(v.id("vendors")),              // picked from the vendor list (also shows in their vendor portal)
    token: v.string(),
    sentAt: v.number(),
    openedAt: v.optional(v.number()),
    opens: v.number(),
    readAt: v.optional(v.number()),
  }).index("by_briefing", ["briefingId"]).index("by_token", ["token"]).index("by_vendor", ["vendorId"]).index("by_business", ["businessId"]),

  // Phase 3c step 2 · bookings (S5 · Phase 3c 732:3051 Book a vendor, 730:2326 Crew card, 730:3942 Vendors › Bookings).
  // A vendor offered work on a project: role, dates, the agreed rate. Offered and accepted bookings show on the
  // project's Crew card and as expected costs in its Ledger; approving the vendor's invoice (step 5) makes it actual.
  vendorBookings: defineTable({
    businessId: v.optional(v.id("businesses")),
    vendorId: v.id("vendors"),
    projectId: v.id("projects"),
    role: v.string(),
    start: v.string(), end: v.string(),                     // YYYY-MM-DD, inclusive
    rate: v.object({ cents: v.number(), unit: v.union(v.literal("day"), v.literal("hour")) }),
    hours: v.optional(v.number()),                          // an hourly booking's expected hours (the expected cost)
    suggestedCents: v.optional(v.number()),                 // what Pricing (or their own rate) suggested, when one did
    location: v.optional(v.string()),
    note: v.optional(v.string()),
    status: v.union(v.literal("offered"), v.literal("accepted"), v.literal("declined"), v.literal("cancelled")),
    declineReason: v.optional(v.string()),
    offeredAt: v.number(),
    answeredAt: v.optional(v.number()),                     // accepted or declined (the vendor side, step 4)
    cancelledAt: v.optional(v.number()),
    shootId: v.optional(v.id("shoots")),                    // hierarchy 3c: booked for this shoot day (on its crew)
    reviewShareId: v.optional(v.id("shares")),              // step 4: a booked editor's Review access (D93, D103)
    createdBy: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_vendor", ["vendorId"]).index("by_project", ["projectId"]).index("by_shoot", ["shootId"]).index("by_business", ["businessId"]),

  // Phase 3c step 4 · a vendor's invoice for a booking (S5 · Phase 3c 734:3527, 734:3958): hours × the agreed rate, or
  // line items. Sent to the owner (email 26 and a Home alert); approved and marked paid by the owner in step 5. Nothing
  // here moves money (D92).
  vendorInvoices: defineTable({
    businessId: v.optional(v.id("businesses")),
    vendorId: v.id("vendors"),
    bookingId: v.id("vendorBookings"),
    projectId: v.id("projects"),
    number: v.string(),                                   // theirs, or one made for them ("INV-0003")
    mode: v.union(v.literal("hours"), v.literal("lines")),
    hours: v.array(v.object({ label: v.string(), qty: v.number() })),  // mode "hours": each day or part, in the booking's unit
    lines: v.array(v.object({ description: v.string(), cents: v.number() })), // mode "lines"
    rate: v.object({ cents: v.number(), unit: v.union(v.literal("day"), v.literal("hour")) }), // the booking's agreed rate when sent
    totalCents: v.number(),
    note: v.optional(v.string()),
    status: v.union(v.literal("draft"), v.literal("sent"), v.literal("approved"), v.literal("paid"), v.literal("declined")),
    sentAt: v.optional(v.number()),
    approvedAt: v.optional(v.number()),
    approvedBy: v.optional(v.string()),
    ledgerEntryId: v.optional(v.id("ledgerEntries")),     // step 5: the actual cost Approve added to the project's Ledger
    declinedAt: v.optional(v.number()),                   // step 5: the owner declined it (with a reason); the vendor can fix and resend
    declineReason: v.optional(v.string()),
    paidAt: v.optional(v.number()),                       // when Mark paid was pressed
    paidOn: v.optional(v.string()),                       // step 5: the day they say they paid (YYYY-MM-DD): the 1099 year
    paidCents: v.optional(v.number()),                    // what they say they paid (the total unless changed)
    paidMethod: v.optional(v.string()),
    paidRef: v.optional(v.string()),                      // "Confirmation 000000" (optional)
    history: v.optional(v.array(v.object({ at: v.number(), text: v.string() }))),
    // Pay in portal (Nov 2): the Stripe payout for this invoice (states in vendorPayouts.ts: starting, unknown,
    // processing, posted, failed, returned, canceled, refused). Posted → paid; failed / returned / canceled → approved.
    payout: v.optional(v.object({ id: v.optional(v.string()), status: v.string(), attempt: v.number(), mode: v.string(), startedAt: v.number(), by: v.optional(v.string()),
      expectedArrival: v.optional(v.string()), receiptUrl: v.optional(v.string()), reason: v.optional(v.string()), checkedAt: v.optional(v.number()),
      // the exact request sent to Stripe (re-sent with the same idempotency key when its answer is lost)
      request: v.optional(v.object({ key: v.string(), cents: v.number(), recipient: v.string(), payoutMethod: v.string(), financialAccount: v.string(), last4: v.optional(v.string()), description: v.string() })) })),
    seenAt: v.optional(v.number()),                       // the owner opened it (the Home alert stays until approved)
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_vendor", ["vendorId"]).index("by_booking", ["bookingId"]).index("by_status", ["status"]).index("by_business", ["businessId"]).index("by_business_status", ["businessId", "status"]),

  // Phase 3b (review fix): the files uploaded for a proposal's questionnaire answers. Only these are served or copied.
  proposalFiles: defineTable({
    businessId: v.optional(v.id("businesses")),
    proposalId: v.id("proposals"),
    storageId: v.id("_storage"),
    name: v.string(), size: v.number(), type: v.string(),
    createdAt: v.number(),
  }).index("by_proposal", ["proposalId"]).index("by_storage", ["storageId"]).index("by_business", ["businessId"]),

  // The job ledger (a project tab): hours and costs logged against the project, compared with its estimate.
  ledgerEntries: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.id("projects"),
    kind: v.union(v.literal("hours"), v.literal("cost")),
    workId: v.optional(v.string()),              // the kind of work (rates) the hours or cost is for
    costId: v.optional(v.string()),              // which subcontractor cost (rates) the hours are paid at
    hours: v.optional(v.number()),               // hours, or days for a kind billed per day
    cents: v.optional(v.number()),
    who: v.optional(v.string()),                 // "Heston", a subcontractor
    note: v.optional(v.string()),
    date: v.string(),
    draft: v.optional(v.boolean()),              // drafted by Claude from notes: counts once confirmed (D67)
    vendorInvoiceId: v.optional(v.id("vendorInvoices")), // Phase 3c step 5: added by approving a vendor's invoice
    createdBy: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_business", ["businessId"]),

  // Phase 2b (Oct 30): plans. A plan is a price the owner reuses for subscriptions; it lives as a product with a price
  // in the business's own Stripe account (direct charges). Changing the price makes a new Stripe price; subscriptions
  // already on the old one keep it (as drawn: "changing a plan's price later doesn't change subscriptions").
  plans: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    description: v.optional(v.string()),
    amountCents: v.number(),
    interval: v.union(v.literal("day"), v.literal("week"), v.literal("month"), v.literal("year")),
    intervalCount: v.number(),
    stripe: v.object({ accountId: v.string(), productId: v.string(), priceId: v.string(), livemode: v.boolean() }),
    archivedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_price", ["stripe.priceId"]).index("by_business", ["businessId"]),

  // Nov 21 (Heston): Payments › Products, the Stripe product library. A one-time product and its price in the business's
  // own Stripe (made here or in Stripe's dashboard, brought in), picked as invoice and quote lines.
  products: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    description: v.optional(v.string()),
    amountCents: v.number(),
    stripe: v.object({ accountId: v.string(), productId: v.string(), priceId: v.string(), livemode: v.boolean() }),
    archivedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_account_product", ["stripe.accountId", "stripe.productId"]).index("by_price", ["stripe.priceId"]).index("by_business", ["businessId"]), // review L4, I3

  // Phase 2b: subscriptions, the portal's copy of each one in the business's Stripe (kept in step by Stripe's events).
  subscriptions: defineTable({
    businessId: v.optional(v.id("businesses")),
    clientId: v.optional(v.id("clients")),
    projectId: v.optional(v.id("projects")),
    planId: v.id("plans"),
    priceId: v.string(),                // the Stripe price as it was when the owner started it
    planName: v.string(),
    planDescription: v.optional(v.string()),
    amountCents: v.number(),
    interval: v.union(v.literal("day"), v.literal("week"), v.literal("month"), v.literal("year")),
    intervalCount: v.number(),
    billTo: v.object({ name: v.string(), email: v.string() }),
    // incomplete: waiting on the first payment; scheduled: starts on a later date
    status: v.union(v.literal("starting"), v.literal("scheduled"), v.literal("incomplete"), v.literal("trialing"), v.literal("active"), v.literal("past_due"),
      v.literal("paused"), v.literal("unpaid"), v.literal("canceled"), v.literal("incomplete_expired")),
    startDate: v.string(),              // yyyy-mm-dd, as the owner picked it
    trialDays: v.optional(v.number()),
    firstInvoice: v.union(v.literal("now"), v.literal("start")),
    payToken: v.string(),               // the client's page for this subscription (/sub/<token>), with or without an account
    stripe: v.optional(v.object({ accountId: v.string(), customerId: v.string(), subscriptionId: v.optional(v.string()), scheduleId: v.optional(v.string()), livemode: v.boolean() })),
    // Nov 21 (Heston: subscription invoices print the EIN too): the business's Stripe tax ID this subscription's
    // invoices carry (invoice_settings.account_tax_ids), so a changed or removed EIN moves them first.
    accountTaxId: v.optional(v.string()),
    // Security review (Nov 21): einOn: the business had an EIN when it started, so it keeps carrying the current one
    // (put back after a change, a removal or a reconnect). startTaxId: the tax ID decided for the first attempt to
    // start it in Stripe (null: none), kept so a retry sends exactly the same request.
    einOn: v.optional(v.boolean()),
    startTaxId: v.optional(v.union(v.string(), v.null())),
    startDecidedAt: v.optional(v.number()),
    startTry: v.optional(v.number()),
    currentPeriodStart: v.optional(v.number()),
    currentPeriodEnd: v.optional(v.number()),
    trialEnd: v.optional(v.number()),
    cancelAtPeriodEnd: v.optional(v.boolean()),
    canceledAt: v.optional(v.number()),
    pause: v.optional(v.object({ at: v.number(), resumesAt: v.optional(v.number()) })),
    method: v.optional(v.string()),     // "Visa •••• 4242"
    lastFailure: v.optional(v.object({ at: v.number(), message: v.string(), invoice: v.optional(v.string()), nextTry: v.optional(v.number()) })),
    history: v.array(v.object({ kind: v.string(), at: v.number(), by: v.optional(v.string()), detail: v.optional(v.string()) })),
    createdBy: v.optional(v.string()),
    syncedAt: v.optional(v.number()),
    claimAt: v.optional(v.number()),    // review fix: one start in Stripe at a time (status "starting" while it's being made)
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_stripe_sub", ["stripe.subscriptionId"]).index("by_pay_token", ["payToken"]).index("by_client", ["clientId"]).index("by_bill_email", ["billTo.email"]).index("by_project", ["projectId"]).index("by_business", ["businessId"]),

  // Phase 2 Part B, step 2: invoices. A draft lives only in the portal; Send (the owner's confirm) makes it in the
  // business's own Stripe account, gives it its number (D52) and finalizes it. From then on Stripe holds the money
  // and the webhook keeps this copy in step: open, processing, paid, partly paid, failed, void, uncollectible.
  invoices: defineTable({
    businessId: v.optional(v.id("businesses")),
    clientId: v.optional(v.id("clients")),
    projectId: v.optional(v.id("projects")),
    kind: v.union(v.literal("deposit"), v.literal("final"), v.literal("other"), v.literal("subscription")),
    subscriptionId: v.optional(v.id("subscriptions")), // Phase 2b: an invoice Stripe made for a subscription (charged automatically)
    title: v.string(),                                   // "Final invoice", "Deposit · WS-00018", "Extra shoot day"
    number: v.optional(v.string()),                      // D52: WRNGLR-0042, given when it's first sent
    // Dec 9 (Heston): address (its lines kept) and phone, from the client's billing details when the draft is made and
    // changeable per invoice. Printed on the portal's page, PDF and receipt; not given to Stripe.
    billTo: v.object({ name: v.string(), email: v.string(), company: v.optional(v.string()), address: v.optional(v.string()), phone: v.optional(v.string()) }),
    lines: v.array(v.object({ id: v.string(), description: v.string(), qty: v.number(), unitCents: v.number(), item: v.optional(v.object({ productId: v.id("products"), priceId: v.string(), unitCents: v.number(), description: v.string() })) })), // item: Nov 21, from the product library
    discountCents: v.optional(v.number()),
    taxPercent: v.optional(v.number()),                 // e.g. 8.25
    dueDate: v.string(),                                // YYYY-MM-DD
    memo: v.optional(v.string()),
    status: v.union(v.literal("draft"), v.literal("sending"), v.literal("open"), v.literal("paid"), v.literal("void"), v.literal("uncollectible")),
    // What Stripe says about the money, kept from the webhook (cents).
    totalCents: v.number(), amountPaidCents: v.number(), amountRemainingCents: v.number(),
    processing: v.optional(v.boolean()),                // a bank payment is on its way
    lastFailure: v.optional(v.object({ at: v.number(), message: v.string(), key: v.optional(v.string()) })), // key: "<payment intent>:<charge>"
    // Step 3: the client's link to their invoice page (/i/<token>, in the invoice email) and the payments Stripe has
    // on the invoice (method shown as "Visa •••• 4242" or "Bank •••• 6789"; never full numbers).
    fromContract: v.optional(v.string()),                // "contract:<document>:v<n>": the deposit drafted when a contract was signed
    storageId: v.optional(v.id("footageStorage")),       // Phase 5: a year of raw footage storage (D33), first year or a renewal (D140)
    deliveryId: v.optional(v.id("deliveries")),          // Nov 17 (Q6): another year of a project's Delivery, drafted when the client chose Keep it
    payToken: v.optional(v.string()),
    // Nov 21 (Heston, D-g/D-h): made in Stripe without emailing ("Create without emailing"): payable from its copied
    // link, but off the client's portal and Inbox and out of the reminders until Heston presses Email it.
    quiet: v.optional(v.boolean()),
    ein: v.optional(v.string()), // Nov 21: the business's EIN as it was when the invoice was made (printed on it, as Stripe keeps it)
    issuedAt: v.optional(v.number()), // review M3: when it was finalized in Stripe (its issue date, and Reports' "Invoiced"); sentAt is when it was emailed
    // Review fixes (Oct 30): a send in progress keeps what it has made in Stripe so far, so a failed send cleans up
    // and a retry neither duplicates nor gets stuck; syncedAt spaces out reads from Stripe.
    sendAttempt: v.optional(v.number()),
    // mode (Nov 21, review P-b): how the send that's under way was started, so Finish sending carries on the same way.
    pending: v.optional(v.object({ customerId: v.optional(v.string()), draftId: v.optional(v.string()), taxRateId: v.optional(v.string()), mode: v.optional(v.union(v.literal("email"), v.literal("quiet"))) })),
    syncedAt: v.optional(v.number()),
    // Step 4: reminders sent (by hand or automatically), so the next one is worked out from what already went.
    reminders: v.optional(v.array(v.object({ at: v.number(), kind: v.union(v.literal("before"), v.literal("overdue")), auto: v.boolean() }))),
    payments: v.optional(v.array(v.object({ id: v.string(), at: v.number(), method: v.string(), cents: v.number(), status: v.union(v.literal("paid"), v.literal("processing"), v.literal("failed")), refundedCents: v.optional(v.number()) }))),
    refundedCents: v.optional(v.number()),
    // Dec 9 (Heston, approved 13:56): paid outside Stripe (a check, cash, a bank transfer). Stripe marks the invoice paid
    // without taking anything (paid_out_of_band); what was paid that way is kept here, since Stripe's payments list
    // doesn't carry it. pending: asked of Stripe and not confirmed yet. paidOn: the day the owner says it was paid.
    paidOutside: v.optional(v.object({
      method: v.union(v.literal("check"), v.literal("cash"), v.literal("bank"), v.literal("other")),
      paidOn: v.string(), cents: v.number(), note: v.optional(v.string()), by: v.string(), at: v.number(), pending: v.optional(v.boolean()),
    })),
    disputed: v.optional(v.object({ at: v.number(), status: v.string(), cents: v.optional(v.number()), reason: v.optional(v.string()), id: v.optional(v.string()) })),
    stripe: v.optional(v.object({
      accountId: v.string(), invoiceId: v.string(), customerId: v.string(),
      number: v.optional(v.string()), hostedUrl: v.optional(v.string()), pdfUrl: v.optional(v.string()), livemode: v.boolean(),
    })),
    sendError: v.optional(v.string()),
    history: v.array(v.object({ kind: v.string(), at: v.number(), by: v.optional(v.string()), detail: v.optional(v.string()) })),
    createdBy: v.optional(v.string()),
    sentAt: v.optional(v.number()), viewedAt: v.optional(v.number()), paidAt: v.optional(v.number()), voidedAt: v.optional(v.number()),
    createdAt: v.number(), updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_client", ["clientId"]).index("by_stripe", ["stripe.invoiceId"]).index("by_account", ["stripe.accountId"]).index("by_updated", ["updatedAt"]).index("by_pay_token", ["payToken"]).index("by_bill_email", ["billTo.email"]).index("by_business", ["businessId"]).index("by_business_updated", ["businessId", "updatedAt"]),

  // Dec 9 (Heston): an invoice the portal never made (an older Stripe account, a check before the portal), recorded so a
  // client's Billed and Paid are complete. A record only: never in Stripe, never sent, never shown to the client.
  pastInvoices: defineTable({
    businessId: v.optional(v.id("businesses")),
    clientId: v.id("clients"), projectId: v.optional(v.id("projects")),
    number: v.optional(v.string()), title: v.string(),
    issuedOn: v.string(),                                // YYYY-MM-DD
    totalCents: v.number(), paidCents: v.number(),
    paidOn: v.optional(v.string()),                      // YYYY-MM-DD, when anything was paid
    method: v.optional(v.union(v.literal("check"), v.literal("cash"), v.literal("bank"), v.literal("card"), v.literal("other"))),
    note: v.optional(v.string()),
    createdBy: v.string(), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_client", ["clientId"]).index("by_project", ["projectId"]).index("by_business", ["businessId"]),

  // Phase 2 Part B: every Stripe webhook event, once (a repeat delivery changes nothing).
  // Phase 5c (Nov 3): Site watch. Global (the portal's own health, not a business's records): one row per problem,
  // seen by the platform admin only (MT1: PLATFORM_ADMINS). Holds counts and error text with email addresses masked.
  siteWatchFindings: defineTable({
    key: v.string(),                       // e.g. "email:footage_offer", "job:footage.mailOffer", "stored:versions.failed"
    area: v.string(),                      // email · job · stored · tests · page
    title: v.string(),
    detail: v.optional(v.string()),
    count: v.number(),                     // events seen, or rows in the problem state now
    hits: v.optional(v.number()),          // businesses affected
    firstAt: v.number(), lastAt: v.number(),
    status: v.union(v.literal("found"), v.literal("fix_ready"), v.literal("fixed"), v.literal("needs_you"), v.literal("cleared")),
    urgent: v.optional(v.boolean()),
    branch: v.optional(v.string()),        // the fix's branch (watch/...), never main
    commit: v.optional(v.string()),        // the fix's exact commit: Heston's "go" refers to it (review H1)
    quietAt: v.optional(v.number()),       // a fix waiting for Heston whose problem went quiet: stays open (review M3)
    doneAt: v.optional(v.number()),        // Heston marked it done; reopens only if it gets worse or fails again (L1)
    doneCount: v.optional(v.number()),
    note: v.optional(v.string()),
    byItself: v.optional(v.boolean()),     // MT2: told by the job (lib/eachBusiness.ts), not found in Convex's list of failed jobs
    alertedAt: v.optional(v.number()),     // D151: when its urgent email went to the support address (once per opening)
    updatedAt: v.number(),
  }).index("by_key", ["key"]).index("by_status", ["status"]),
  siteWatchRuns: defineTable({
    at: v.number(),
    by: v.union(v.literal("app"), v.literal("agent")),
    found: v.number(), cleared: v.number(),
    summary: v.optional(v.string()),
    // Q47 (Heston, Nov 3): what was open at this run, so a history row opens that day's list. Cleared after 30 days.
    open: v.optional(v.array(v.object({ key: v.string(), area: v.string(), title: v.string(), status: v.string(), urgent: v.boolean(), count: v.number() }))),
  }).index("by_at", ["at"]),
  // Phase 5c screens (Nov 4): the "Run the checks" switch on Settings › Site watch. One row, global. Off = the daily
  // look doesn't run (findings stay as they are).
  siteWatchSettings: defineTable({ paused: v.boolean(), updatedAt: v.number() }),

  stripeEvents: defineTable({
    eventId: v.string(), type: v.string(), account: v.optional(v.string()), livemode: v.boolean(), receivedAt: v.number(),
  }).index("by_event", ["eventId"]),

  // Phase 1 (Oct 29): the people at a client. Each one has a role, and portal access comes from their invite
  // (invites table): invited on a date, active once they made an account, or not invited.
  clientPeople: defineTable({
    businessId: v.optional(v.id("businesses")),
    clientId: v.id("clients"),
    email: v.string(),                 // lower-case
    name: v.optional(v.string()),
    role: v.union(v.literal("signer"), v.literal("contact")), // "Signs documents" / "Contact"
    createdAt: v.number(),
    removedAt: v.optional(v.number()),
    // Phase 7 step 3 (D107, D111, D114): their own onboarding: About you, and where they are.
    title: v.optional(v.string()), phone: v.optional(v.string()),
    onboard: v.optional(v.object({ step: v.number(), about: v.optional(v.number()), company: v.optional(v.number()), prefs: v.optional(v.number()), tour: v.optional(v.number()), tourSkipped: v.optional(v.boolean()) })),
  }).index("by_client", ["clientId"]).index("by_email", ["email"]).index("by_business", ["businessId"]),
  // Phase 7 step 3 (D112): someone a client asks to add from their company. Nothing reaches them until the owner approves
  // (email 39 tells the owner); approving adds them to the company and sends their portal invite.
  colleagueRequests: defineTable({
    businessId: v.optional(v.id("businesses")),
    clientId: v.id("clients"),
    email: v.string(),                 // lower-case
    name: v.optional(v.string()),
    by: v.string(),                    // the client who asked (their email)
    byName: v.optional(v.string()),
    at: v.number(),
    status: v.union(v.literal("pending"), v.literal("approved"), v.literal("declined")),
    decidedAt: v.optional(v.number()),
  }).index("by_client", ["clientId"]).index("by_business", ["businessId"]),

  // Phase 1 (Oct 29): the Inbox. One row per person per event, so each person's read status is their own.
  // Every module posts through lib/inbox.ts; `key` makes each event post once per person, however often it runs.
  // Client approval (Phase 1): a signed-in client approved a version through a share. Deletes nothing; separate from
  // the owner's Approve final (videos.final).
  clientApprovals: defineTable({
    businessId: v.optional(v.id("businesses")),
    videoId: v.id("videos"),
    versionId: v.id("versions"),
    versionNumber: v.number(),
    userId: v.id("users"),
    name: v.string(),
    email: v.string(),
    shareId: v.id("shares"),
    at: v.number(),
  }).index("by_video", ["videoId", "at"]).index("by_version_user", ["versionId", "userId"]).index("by_at", ["at"]).index("by_business", ["businessId"]).index("by_business_at", ["businessId", "at"]),
  // Phase 4 (Nov 2): Settings › Calendar. One Google Calendar connection per business (D32); tokens stay here.
  calendars: defineTable({
    businessId: v.optional(v.id("businesses")),
    email: v.string(),
    refreshToken: v.string(),
    accessToken: v.optional(v.string()),
    accessExpiresAt: v.optional(v.number()),
    calendarId: v.optional(v.string()),
    calendarName: v.optional(v.string()),
    inviteVendors: v.boolean(),
    inviteClient: v.boolean(),
    lastError: v.optional(v.string()),
    connectedAt: v.number(),
    // Phase 5b step 5 (Nov 3, D143): Production › Calendar. Every Google Calendar on the account, with whether it's
    // shown (only the picked one at first) and its incremental-sync token; the picked one is always pulled (shoots and
    // edit dates live there). disconnectedAt: Google stopped letting the portal in (Reconnect Google).
    list: v.optional(v.array(v.object({
      id: v.string(), name: v.string(), color: v.number(), on: v.boolean(), writable: v.boolean(), primary: v.boolean(),
      busyOnly: v.optional(v.boolean()),      // C-083 (Dec 21): shared as busy times only (Google sends no titles or details)
      answers: v.optional(v.boolean()),       // C-123 (Dec 22): read since the portal began noting unanswered invites (until then: read once more in full)
      removed: v.optional(v.boolean()),       // Dec 22: taken off WP's lists (nothing changes in Google). Always hidden; can be put back
      teamHid: v.optional(v.boolean()),       // Dec 23: a teammate hid it, so the team may show it again (calendarSync.mayShow). Without it, a hidden one is the owner's to show
      parts: v.optional(v.boolean()),         // C-174 (Dec 23): a part of WP (Tasks, Marketing, Shoots) shows it, so it's read though the main calendar may hide it
      shownAt: v.optional(v.number()),        // Dec 22: when it was last shown or put back: a read begun before that doesn't count as up to date
      syncToken: v.optional(v.string()), syncedAt: v.optional(v.number()),
      // Review fix M6: a read cut short at the page cap carries on from here with the next pull (same query, same run).
      page: v.optional(v.object({ token: v.string(), run: v.number(), timeMin: v.optional(v.string()), timeMax: v.optional(v.string()) })),
    }))),
    lastSyncedAt: v.optional(v.number()),
    pullingSince: v.optional(v.number()),
    pullRun: v.optional(v.string()),          // review fix M4: whose lock it is (only that pull releases it)
    disconnectedAt: v.optional(v.number()),
  }).index("by_business", ["businessId"]),

  // C-047 (Dec 19): the business's Zoom account (Settings › Calendar), for Zoom meetings on events. One row a business.
  // Zoom hands out a new refresh token with every refresh: refreshingUntil lets only one job refresh at a time.
  zoomConnections: defineTable({
    businessId: v.optional(v.id("businesses")),
    email: v.string(),
    refreshToken: v.string(),
    accessToken: v.optional(v.string()),
    accessExpiresAt: v.optional(v.number()),
    refreshingUntil: v.optional(v.number()),
    refreshLease: v.optional(v.string()),     // review M1: whose refresh it is (only that job saves)
    lastError: v.optional(v.string()),
    connectedAt: v.number(),
    disconnectedAt: v.optional(v.number()),
  }).index("by_business", ["businessId"]),

  // C-058 (Dec 19, Heston approved the calendars manager plan, "Apple on the server"): more calendar accounts beside the
  // main Google account (the `calendars` row, which keeps shoots, edit dates, Meet and Zoom). Each row is one account:
  // another Google account (its own sign-in tokens) or Apple iCloud (Apple ID + app-specific password, kept sealed:
  // lib/secretBox.ts; never returned by any query). team: everyone on the team sees its events; otherwise only the
  // person who added it. list: its calendars (on, colour, name, writable, where each one's sync has got to).
  calendarAccounts: defineTable({
    businessId: v.optional(v.id("businesses")),
    provider: v.union(v.literal("google"), v.literal("apple")),
    email: v.string(),
    addedBy: v.id("users"),
    team: v.boolean(),
    refreshToken: v.optional(v.string()),     // google
    accessToken: v.optional(v.string()),
    accessExpiresAt: v.optional(v.number()),
    sealed: v.optional(v.string()),           // apple: the app-specific password, sealed (bound to this row's id)
    home: v.optional(v.string()),             // apple: the calendar home on Apple's server
    list: v.array(v.object({
      id: v.string(), name: v.string(), color: v.number(), on: v.boolean(), writable: v.boolean(),   // color: 0-7, as the main account's
      ownName: v.optional(v.string()),        // the name the person gave it here (shown instead of Apple's or Google's)
      syncToken: v.optional(v.string()), syncedAt: v.optional(v.number()),
      busyOnly: v.optional(v.boolean()),      // C-083 (Dec 21): as the main account's
      answers: v.optional(v.boolean()),       // C-123 (Dec 22): as the main account's
      removed: v.optional(v.boolean()),       // Dec 22: as the main account's
      parts: v.optional(v.boolean()),         // C-174 (Dec 23): as the main account's
      shownAt: v.optional(v.number()),        // Dec 22: as the main account's
    })),
    lastSyncedAt: v.optional(v.number()),
    pullingSince: v.optional(v.number()),
    pullRun: v.optional(v.string()),
    lastError: v.optional(v.string()),
    connectedAt: v.number(),
    disconnectedAt: v.optional(v.number()),
  }).index("by_biz", ["businessId"]).index("by_user", ["addedBy"]),

  // Phase 5b step 5 (Nov 3, D143): Google Calendar events kept in step with the portal. kind "google": an event on a
  // shown Google Calendar (made in Google or in the portal); kind "date": a project's edit date the portal wrote to
  // Google as an all-day event (portal → Google only). Shoots aren't rows here: they stay on `shoots` (calendarEvent).
  // Times are the business's wall clock (America/Chicago); end/endDate are inclusive of the last day.
  calendarEvents: defineTable({
    businessId: v.optional(v.id("businesses")),
    kind: v.union(v.literal("google"), v.literal("date")),
    calendarId: v.string(),
    googleId: v.string(),
    title: v.string(),
    location: v.optional(v.string()),
    date: v.string(),                         // YYYY-MM-DD, first day
    endDate: v.string(),                      // YYYY-MM-DD, last day (inclusive)
    start: v.optional(v.string()),            // HH:MM; absent: all day
    end: v.optional(v.string()),              // HH:MM
    guests: v.array(v.object({ email: v.string(), name: v.optional(v.string()) })),
    recurring: v.optional(v.boolean()),       // one occurrence of a repeating event (edited as that occurrence only)
    readOnly: v.optional(v.boolean()),        // someone else's invite, or a calendar the account can only read
    unanswered: v.optional(v.boolean()),      // C-123 (Dec 22): an invite this account hasn't answered yet (a dashed outline on the calendar)
    htmlLink: v.optional(v.string()),
    gUpdated: v.number(),                     // Google's `updated` for the version this row matches (echo check)
    pending: v.optional(v.union(v.literal("create"), v.literal("update"), v.literal("delete"))),
    pendingAt: v.optional(v.number()),
    pushError: v.optional(v.string()),
    sendUpdates: v.optional(v.union(v.literal("all"), v.literal("none"))),
    guestsDirty: v.optional(v.boolean()),     // the guest list changed: send it with the next write
    prev: v.optional(v.object({ date: v.string(), endDate: v.string(), start: v.optional(v.string()), end: v.optional(v.string()), at: v.number(), notify: v.boolean() })),
    // Review fix M2: what Google had when the portal's edit (still waiting to go) started, so a later Google change only
    // wins over it when it changed the same things.
    base: v.optional(v.object({ title: v.string(), location: v.optional(v.string()), date: v.string(), endDate: v.string(), start: v.optional(v.string()), end: v.optional(v.string()), guests: v.array(v.string()) })),
    shootId: v.optional(v.id("shoots")),      // "Link to a shoot or project"
    projectId: v.optional(v.id("projects")),  // the link, or (kind "date") the project the date belongs to
    dateKey: v.optional(v.string()),          // kind "date": which of the project's dates
    sig: v.optional(v.string()),              // kind "date": what was written ("" after a change in Google: write it again)
    seen: v.optional(v.number()),             // the full sync that last saw it
    // C-047 (Dec 19): video conferencing. conf: what the portal asked for (Google Meet, or a Zoom meeting); confDirty: it
    // changed, send it with the next write. meet: the Meet link Google made (also read from events made in Google).
    // zoom: the Zoom meeting made for it (deleted with the event, moved with it).
    conf: v.optional(v.union(v.literal("meet"), v.literal("zoom"))),
    confDirty: v.optional(v.boolean()),
    meet: v.optional(v.string()),
    zoom: v.optional(v.object({ id: v.string(), url: v.string() })),
    zoomMaking: v.optional(v.number()),       // review L7: a push is making its Zoom meeting (others wait)
    // The event sheet's other settings (Dec 19 calendar round): Google's description, repeat rule (the series: rows
    // Google sends back are its occurrences), reminder minutes, shown as free, visibility; extrasDirty: send them.
    description: v.optional(v.string()),
    rrule: v.optional(v.string()),
    reminders: v.optional(v.array(v.number())),
    free: v.optional(v.boolean()),
    visibility: v.optional(v.union(v.literal("public"), v.literal("private"))),
    extrasDirty: v.optional(v.boolean()),
    // C-058 (Dec 19): an event on another connected account (calendarAccounts: a second Google account, or Apple).
    // Its calendarId is "acct:<accountId>:<the calendar's own id>", so it never meets the main account's rows.
    // Apple: href (where the event lives on Apple's server) and etag (the version the portal last read or wrote).
    accountId: v.optional(v.id("calendarAccounts")),
    href: v.optional(v.string()),
    etag: v.optional(v.string()),
    syncedAt: v.number(),
    createdAt: v.number(),
  }) // review fix M7: every index starts with the business
    .index("by_biz_google", ["businessId", "calendarId", "googleId"]).index("by_biz_date", ["businessId", "date"])
    .index("by_biz_kind", ["businessId", "kind", "projectId"]).index("by_biz_pending", ["businessId", "pending"]).index("by_business", ["businessId"]),

  // Phase 4 (Nov 2): shoots on a project (frames S5 · Phase 4). The client confirms one in their portal; moving its date,
  // call time or place clears the confirmation and asks again (email 30). Times are the business's local wall clock.
  shoots: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.optional(v.id("projects")),   // D205 (Nov 16): a shoot day can be on its own (a quick b-roll day)
    date: v.string(),                         // YYYY-MM-DD
    call: v.string(),                         // HH:MM, 24-hour
    wrap: v.optional(v.string()),             // HH:MM
    location: v.string(),
    parking: v.optional(v.string()),
    prepare: v.array(v.string()),             // "what to prepare", one line each
    crew: v.array(v.object({ name: v.string(), role: v.string(), vendorId: v.optional(v.id("vendors")), bookingId: v.optional(v.id("vendorBookings")), owner: v.optional(v.boolean()) })),
    status: v.union(v.literal("scheduled"), v.literal("cancelled")),
    confirmed: v.optional(v.object({ name: v.string(), email: v.string(), at: v.number() })),
    moved: v.optional(v.object({ date: v.string(), call: v.string(), location: v.string(), at: v.number() })), // what it was before the last move
    calendar: v.optional(v.boolean()),        // "Add to {calendar}" was ticked (the event itself arrives with Settings › Calendar)
    calendarEvent: v.optional(v.object({ id: v.string(), calendarId: v.string(), updated: v.optional(v.number()), at: v.optional(v.number()) })), // Phase 5b step 5: Google's `updated` for the version the portal wrote or took
    // Phase 5b step 5 (D143): moved in Google Calendar. The shoot moved with it; nobody was emailed; the owner gets a
    // Dashboard note (until Done, or Ask to confirm again).
    // kept (review fix H2): the other way round: a change made in Google was written over by the portal's newer one;
    // `was` is then what Google had.
    googleMove: v.optional(v.object({ at: v.number(), was: v.object({ date: v.string(), call: v.string(), wrap: v.optional(v.string()), location: v.string() }), doneAt: v.optional(v.number()), told: v.optional(v.boolean()), kept: v.optional(v.boolean()) })),
    // Review fix H2: when the portal last changed what's on the calendar event (date, call, wrap, place, crew, what to
    // prepare, the calendar tick). A client confirming doesn't change it, so it never beats a newer change made in Google.
    calAt: v.optional(v.number()),
    // Nov 16 (Heston, Q1 of the hierarchy re-review): moved to another client. Their people stay off the calendar event,
    // and nobody there is told, until the owner presses Ask {client} to confirm (shoots.askClientConfirm).
    clientHold: v.optional(v.object({ at: v.number(), from: v.optional(v.string()) })),
    calError: v.optional(v.string()),         // the last write to Google Calendar failed (cleared by the next good one)
    // Phase 5b step 5: a move made by dragging it on the calendar, for Undo (about 8 seconds).
    dragUndo: v.optional(v.object({ at: v.number(), was: v.any() })),
    history: v.array(v.object({ at: v.number(), text: v.string() })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId", "date"]).index("by_date", ["date"]).index("by_business", ["businessId"]).index("by_business_date", ["businessId", "date"]),

  // Shot lists (Nov 16, D179–D182; frames "5h / …", Handoff ready: Shot lists). One list per shoot day: made on the
  // project in pre-pro, linked to one of its shoots once that day is scheduled (one list per shoot). A list holds
  // setups (M-01 …, a time window, a title, a note) and gap lines ("Call at Aloft lobby"), and each setup holds shots.
  shotLists: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.optional(v.id("projects")),  // D204 (Nov 16): a list can be made on its own and attached later
    shootId: v.optional(v.id("shoots")),      // the shoot day it's for; none until that day is scheduled and linked
    title: v.optional(v.string()),            // e.g. "Day 1"; the shoot's date names it when empty
    resetAt: v.optional(v.number()),          // the last Reset: a tick made (on a phone, offline) before it doesn't come back
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_shoot", ["shootId"]).index("by_business", ["businessId"]),
  shotSetups: defineTable({
    businessId: v.optional(v.id("businesses")),
    listId: v.id("shotLists"),
    order: v.number(),
    gap: v.optional(v.boolean()),             // a gap line: time and text only, no shots
    code: v.optional(v.string()),             // "M-01"
    start: v.optional(v.string()),            // HH:MM, 24-hour
    end: v.optional(v.string()),
    title: v.string(),
    note: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_list", ["listId", "order"]).index("by_business", ["businessId"]),
  shots: defineTable({
    businessId: v.optional(v.id("businesses")),
    listId: v.id("shotLists"),
    setupId: v.id("shotSetups"),
    order: v.number(),
    number: v.number(),                       // #1, #45 … (numbers can skip; unique in the list)
    text: v.string(),
    note: v.optional(v.string()),
    done: v.optional(v.object({ name: v.string(), initials: v.string(), userId: v.optional(v.id("users")), vendorId: v.optional(v.id("vendors")) })),
    tickAt: v.optional(v.number()),           // when the last tick or untick was made (on the phone); an older one loses (D182)
    releaseNeeded: v.optional(v.boolean()),   // 5i: true "Release needed", false "Doesn't need a release", missing: not marked
    createdAt: v.number(),
  }).index("by_list", ["listId"]).index("by_setup", ["setupId", "order"]).index("by_business", ["businessId"]),
  // 5i (D193, D203): a release signed in person on set. The document itself is a Sign document (wsDocuments) made from
  // a release template; this row ties it to its shoot day (or project) and the shots it covers.
  releases: defineTable({
    businessId: v.optional(v.id("businesses")),
    shootId: v.optional(v.id("shoots")),
    projectId: v.optional(v.id("projects")),
    kind: v.union(v.literal("talent"), v.literal("location"), v.literal("minor")),
    name: v.string(),                          // who signs (the guardian, for a minor)
    email: v.string(),
    minorName: v.optional(v.string()),
    shotIds: v.array(v.id("shots")),
    buildId: v.id("wsBuilds"),
    documentId: v.optional(v.id("wsDocuments")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_shoot", ["shootId"]).index("by_project", ["projectId"]).index("by_document", ["documentId"]).index("by_business", ["businessId"]),

  // Phase 5d step 1 (Nov 4, D119/D144): booking calls. One settings row per business (Settings › Booking calls), with the
  // busy times last read from the calendar it checks (read again when a lead opens the page, at most once a minute).
  callSettings: defineTable({
    businessId: v.optional(v.id("businesses")),
    lengthMin: v.number(), bufferMin: v.number(), aheadDays: v.number(), noticeHours: v.number(),
    hours: v.array(v.object({ on: v.boolean(), start: v.string(), end: v.string() })), // Monday first; the business's wall clock
    calendarId: v.optional(v.string()),          // the calendar checked for busy times (default: the one shoots go on)
    paused: v.optional(v.boolean()),             // Heston (Nov 4, 21:57): the owner switched the booking page off
    busy: v.optional(v.object({ at: v.number(), s: v.number(), e: v.number(), spans: v.array(v.object({ s: v.number(), e: v.number() })), error: v.optional(v.string()) })),
    readingAt: v.optional(v.number()),           // a read of the calendar is on its way
    updatedAt: v.number(),
  }).index("by_business", ["businessId"]),
  // A booked call. "holding": just picked; the calendar is read again for that time before it's booked (or "taken").
  // The lead manages it from a private link (token) in email 43. notice: the owner's Dashboard row until Done.
  calls: defineTable({
    businessId: v.optional(v.id("businesses")),
    dealId: v.optional(v.id("deals")),
    name: v.string(), email: v.string(), note: v.optional(v.string()),
    start: v.number(), end: v.number(),
    tz: v.string(),                              // the lead's time zone, for their emails
    // "verifying" (Heston, Nov 4, 21:57): the time is held while the lead types the 6-digit code emailed to them; nothing
    // else happens (no card, no calendar event, no other email) until it's right. "lapsed": the code never came back.
    status: v.union(v.literal("verifying"), v.literal("holding"), v.literal("booked"), v.literal("taken"), v.literal("cancelled"), v.literal("lapsed")),
    token: v.string(),
    code: v.optional(v.object({ hash: v.string(), tries: v.number(), resends: v.optional(v.number()), sent: v.number(), until: v.number() })),
    noHold: v.optional(v.boolean()),             // review M1: past five picks waiting for a code, a new one doesn't hold its time
    heldAt: v.optional(v.number()),               // when the code was right and the time was held for Google's check
    moving: v.optional(v.object({ start: v.number(), end: v.number(), at: v.number() })), // a new time, being checked
    moveTaken: v.optional(v.number()),           // the last new time picked was taken meanwhile (shown once)
    moveFailed: v.optional(v.number()),          // review M3: the move couldn't be made on the calendar; the call stayed put
    was: v.optional(v.object({ start: v.number(), end: v.number() })), // before the last move
    event: v.optional(v.object({ id: v.string(), calendarId: v.string() })),
    meet: v.optional(v.string()),
    calError: v.optional(v.string()),
    notice: v.optional(v.object({ kind: v.union(v.literal("booked"), v.literal("moved"), v.literal("cancelled")), at: v.number(), doneAt: v.optional(v.number()) })),
    cancelledBy: v.optional(v.union(v.literal("lead"), v.literal("owner"))),
    history: v.array(v.object({ at: v.number(), text: v.string() })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_token", ["token"]).index("by_start", ["start"]).index("by_deal", ["dealId", "start"]).index("by_email", ["email", "start"]).index("by_business", ["businessId"]).index("by_business_start", ["businessId", "start"]),

  // Phase 5d step 2 (Nov 4, D121, D144/58): Messages. One thread per project (the business and the client's people who
  // can open the project) and one per lead (deal). A lead has no login: they read and reply from a private link (token).
  // Booked vendors are never in a thread. A booked call is a line in its lead's thread (side "system").
  msgThreads: defineTable({
    businessId: v.optional(v.id("businesses")),
    kind: v.union(v.literal("project"), v.literal("lead")),
    projectId: v.optional(v.id("projects")),
    dealId: v.optional(v.id("deals")),
    token: v.optional(v.string()),               // a lead's private link
    leadName: v.optional(v.string()), leadEmail: v.optional(v.string()),
    lastAt: v.number(), lastText: v.string(), lastSide: v.optional(v.string()), lastName: v.optional(v.string()),
    inAt: v.optional(v.number()),                // review L1: the latest message from the client's people or the lead
    outAt: v.optional(v.number()),               // and from the business (call lines are neither)
    linkOff: v.optional(v.boolean()),            // review M3: the owner turned the lead's link off
    createdAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_deal", ["dealId"]).index("by_token", ["token"]).index("by_last", ["lastAt"]).index("by_business", ["businessId"]).index("by_business_last", ["businessId", "lastAt"]),
  messages: defineTable({
    businessId: v.optional(v.id("businesses")),
    threadId: v.id("msgThreads"),
    side: v.union(v.literal("owner"), v.literal("client"), v.literal("lead"), v.literal("system")),
    name: v.string(),
    email: v.optional(v.string()),
    text: v.string(),
    files: v.array(v.object({ storageId: v.id("_storage"), name: v.string(), size: v.number(), type: v.string() })),
    call: v.optional(v.object({ callId: v.id("calls"), what: v.union(v.literal("booked"), v.literal("moved"), v.literal("cancelled")), start: v.number(), end: v.number(), meet: v.optional(v.boolean()) })),
    createdAt: v.number(),
  }).index("by_thread", ["threadId", "createdAt"]).index("by_business", ["businessId"]),
  // Review H1: a file attached to a message is claimed here once: only a fresh upload nobody has claimed can be attached.
  msgUploads: defineTable({
    businessId: v.optional(v.id("businesses")),
    storageId: v.id("_storage"),
    by: v.string(),                              // "user:<id>" or "lead:<thread id>"
    at: v.number(),
  }).index("by_storage", ["storageId"]).index("by_business", ["businessId"]),
  // Who read a thread up to when: "owner" for the business, or the client's / lead's email.
  msgReads: defineTable({
    businessId: v.optional(v.id("businesses")),
    threadId: v.id("msgThreads"),
    who: v.string(), name: v.string(), readAt: v.number(),
  }).index("by_thread", ["threadId"]).index("by_who", ["who", "threadId"]).index("by_business", ["businessId"]),

  // Phase 5d step 3 (Nov 4): gear (Q57). Owner-only. The full serial is stored; screens show the last 4.
  gear: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    kind: v.union(v.literal("camera"), v.literal("lens"), v.literal("audio"), v.literal("lighting"), v.literal("grip"), v.literal("drone"), v.literal("computer"), v.literal("other")),
    serial: v.optional(v.string()),
    boughtOn: v.optional(v.string()),            // YYYY-MM-DD
    priceCents: v.optional(v.number()),
    insuredCents: v.optional(v.number()),
    photoId: v.optional(v.id("_storage")),
    notes: v.optional(v.string()),
    status: v.union(v.literal("in_service"), v.literal("in_repair"), v.literal("retired")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_status", ["status", "name"]).index("by_business", ["businessId"]).index("by_business_status", ["businessId", "status", "name"]),
  gearMaintenance: defineTable({
    businessId: v.optional(v.id("businesses")),
    gearId: v.id("gear"),
    date: v.string(),                            // YYYY-MM-DD
    what: v.string(),
    costCents: v.optional(v.number()),
    nextDue: v.optional(v.string()),             // YYYY-MM-DD
    createdAt: v.number(),
  }).index("by_gear", ["gearId", "date"]).index("by_business", ["businessId"]),
  // Gear on a shoot. A same-day clash is named on the shoot page and never blocks.
  gearBookings: defineTable({
    businessId: v.optional(v.id("businesses")),
    gearId: v.id("gear"),
    shootId: v.id("shoots"),
    createdAt: v.number(),
  }).index("by_shoot", ["shootId"]).index("by_gear", ["gearId"]).index("by_business", ["businessId"]),

  // 5l (D187–D191, Nov 17): Creative planning. A creative doc is a builder page (wsBuilds kind "creative": never signed)
  // with a home (D204: a client, project, shoot day or lead, or none). Shared as a view-only link (D191): the PDF made
  // at Share (or Update the link), team notes left out.
  creativeDocs: defineTable({
    businessId: v.optional(v.id("businesses")),
    buildId: v.id("wsBuilds"),
    kind: v.union(v.literal("treatment"), v.literal("script"), v.literal("interview"), v.literal("brief"), v.literal("blank")),
    clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")), shootId: v.optional(v.id("shoots")), dealId: v.optional(v.id("deals")),
    share: v.optional(v.object({ token: v.string(), fileId: v.id("_storage"), on: v.boolean(), at: v.number() })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_build", ["buildId"]).index("by_project", ["projectId"]).index("by_share", ["share.token"]).index("by_business", ["businessId"]),
  // 5l (D183–D185): a canvas or mood board: a fixed-size board of items (notes, boxes, strokes, photos, files, links,
  // tables, frames, text), saved live as one list (no live cursors). Only the business sees it until it's shared with
  // people of its project (client people, crew) as Can view or Can edit, or by a view-only link.
  canvases: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    kind: v.union(v.literal("canvas"), v.literal("mood")),
    items: v.any(),                              // CanvasItem[] (lib/canvas.ts)
    rev: v.number(),                             // bumped on each save, so an older save can't overwrite a newer one
    clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")), shootId: v.optional(v.id("shoots")), dealId: v.optional(v.id("deals")),
    // D183: one view-only link that can be turned off; people it's shared with are canvasPeople rows.
    link: v.optional(v.object({ token: v.string(), on: v.boolean() })),
    files: v.array(v.id("_storage")),            // uploads it holds (so they're its business's and deleted with it)
    editedBy: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_link", ["link.token"]).index("by_business", ["businessId"]),
  // 5n Delivery (D195, D196): one per project; a Video folder and Photo albums (items) of files (assets) that are the
  // project's own (its Dropbox folder, or its cuts). Published by hand; kept until a day; client share links.
  deliveries: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.id("projects"),
    state: v.union(v.literal("draft"), v.literal("published"), v.literal("ended")),
    changed: v.boolean(),                        // published, with changes not published yet
    publishedAt: v.optional(v.number()),
    keptUntil: v.optional(v.string()),           // YYYY-MM-DD
    termYears: v.optional(v.number()), priceCents: v.optional(v.number()), // this delivery's own (else Settings)
    renewal: v.optional(v.object({ status: v.union(v.literal("offered"), v.literal("kept"), v.literal("declined"), v.literal("free"), v.literal("ending"), v.literal("renewed")), at: v.number(), by: v.optional(v.string()) })),
    reminded: v.optional(v.array(v.number())),   // 30, 7: reminders sent for this keptUntil
    renewalInvoiceId: v.optional(v.id("invoices")), // Q6: the drafted invoice another year waits on (paid: a year added)
    renewalsPaid: v.optional(v.array(v.id("invoices"))), // review M1: renewal invoices already credited (each adds a year once)
    endedAt: v.optional(v.number()),
    // C-095 and C-097 (Dec 22): how its page looks (everyone who opens it sees the same). Changed at once, not by Publish.
    look: v.optional(v.object({
      title: v.optional(v.string()), description: v.optional(v.string()),
      coverFileId: v.optional(v.id("_storage")), coverAssetId: v.optional(v.id("deliveryAssets")), noCover: v.optional(v.boolean()), logoFileId: v.optional(v.id("_storage")),
      layout: v.optional(v.union(v.literal("fit"), v.literal("fill"))), display: v.optional(v.union(v.literal("grid"), v.literal("list"))), size: v.optional(v.union(v.literal("s"), v.literal("m"), v.literal("l"))),
    })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_business", ["businessId"]),
  // C-096 (Dec 22): every item is a folder that holds any kind of file and other folders ("videos" and "album" are the
  // two kinds from before; both work the same now).
  deliveryItems: defineTable({
    businessId: v.optional(v.id("businesses")),
    deliveryId: v.id("deliveries"),
    kind: v.union(v.literal("videos"), v.literal("album"), v.literal("folder")),
    parentId: v.optional(v.id("deliveryItems")), // the folder it's in; none: the top of the page
    title: v.string(),
    shootId: v.optional(v.id("shoots")),         // an album's shoot-day tag
    coverId: v.optional(v.id("deliveryAssets")),
    order: v.number(),
    published: v.boolean(),
    createdAt: v.number(),
  }).index("by_delivery", ["deliveryId"]).index("by_business", ["businessId"]),
  deliveryAssets: defineTable({
    businessId: v.optional(v.id("businesses")),
    deliveryId: v.id("deliveries"),
    itemId: v.id("deliveryItems"),
    name: v.string(),
    size: v.optional(v.number()),
    source: v.union(v.literal("dropbox"), v.literal("version"), v.literal("file")), // file: kept in the portal (no Dropbox connected)
    fileId: v.optional(v.id("_storage")),
    previewId: v.optional(v.id("_storage")), largeId: v.optional(v.id("_storage")), // a small and a screen-size picture of it
    previewTried: v.optional(v.number()),        // looked at in Dropbox (its id kept; a picture made when it could be)
    dbxId: v.optional(v.string()),               // Dropbox's own id: finds the file after it's moved or renamed there
    dropboxPath: v.optional(v.string()),
    versionId: v.optional(v.id("versions")),
    shootId: v.optional(v.id("shoots")),         // a video's shoot-day tag
    order: v.number(),
    published: v.boolean(),
    createdAt: v.number(),
  }).index("by_delivery", ["deliveryId"]).index("by_item", ["itemId"]).index("by_dropbox_path", ["dropboxPath"]).index("by_business", ["businessId"]).index("by_business_dropbox_path", ["businessId", "dropboxPath"]) // Dec 14: as deliveryFiles
    .index("by_version", ["versionId"]), // Dec 22: is this cut in Delivery?
  deliveryLinks: defineTable({
    businessId: v.optional(v.id("businesses")),
    deliveryId: v.id("deliveries"),
    itemId: v.optional(v.id("deliveryItems")),   // one folder with everything inside it; none: everything
    token: v.string(),
    downloads: v.boolean(),
    on: v.boolean(),
    by: v.string(),                              // the client who made it (lower-case email); "business": the owner's side
    // C-097 (Dec 22), on the business's own links: what people can do, when it ends, its password and its watermark.
    name: v.optional(v.string()),
    comments: v.optional(v.boolean()), details: v.optional(v.boolean()), versions: v.optional(v.boolean()),
    expiresAt: v.optional(v.number()),
    passcodeHash: v.optional(v.string()), passFails: v.optional(v.number()), passLockedUntil: v.optional(v.number()),
    watermark: v.optional(v.object({ text: v.string(), position: v.union(v.literal("tile"), v.literal("center"), v.literal("tl"), v.literal("tr"), v.literal("bl"), v.literal("br")), size: v.number() })),
    opens: v.optional(v.number()), openedAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_delivery", ["deliveryId"]).index("by_token", ["token"]).index("by_business", ["businessId"]),
  // C-096 (Dec 22): a file on its way into a delivery (as fileUploads, for the owner's side).
  deliveryUploads: defineTable({
    businessId: v.optional(v.id("businesses")),
    deliveryId: v.id("deliveries"), itemId: v.id("deliveryItems"),
    name: v.string(), size: v.number(),
    path: v.string(),                            // in Dropbox; "" while it has none, and for a file kept in the portal
    mode: v.union(v.literal("direct"), v.literal("chunks"), v.literal("portal")),
    token: v.optional(v.string()), sessionId: v.optional(v.string()), offset: v.number(),
    status: v.union(v.literal("uploading"), v.literal("done"), v.literal("failed")),
    assetId: v.optional(v.id("deliveryAssets")),
    email: v.optional(v.string()),               // who started it: a piece is taken only while they still run deliveries
    expiresAt: v.number(), createdAt: v.number(),
  }).index("by_token", ["token"]).index("by_delivery", ["deliveryId"]).index("by_business", ["businessId"]),
  // C-097 (Dec 22): comments people with a link leave on a file, and the business's answers. Each link's are its own.
  deliveryComments: defineTable({
    businessId: v.optional(v.id("businesses")),
    deliveryId: v.id("deliveries"), linkId: v.id("deliveryLinks"), assetId: v.id("deliveryAssets"),
    side: v.union(v.literal("business"), v.literal("guest")),
    name: v.string(), text: v.string(), at: v.number(),
  }).index("by_delivery", ["deliveryId"]).index("by_link_asset", ["linkId", "assetId"]).index("by_asset", ["assetId"]).index("by_business", ["businessId"]),
  // 5m Work (D197–D200): tasks. On a client, project, shoot day or lead, or on nothing (D204). audience: who sees it
  // (the team; the client's people, in their portal with Done; or one vendor, in theirs). Subtasks have a parentId.
  tasks: defineTable({
    businessId: v.optional(v.id("businesses")),
    title: v.string(),
    notes: v.optional(v.string()),
    status: v.union(v.literal("todo"), v.literal("doing"), v.literal("waiting"), v.literal("done")),
    // D248 (Dec 8): None / Low / Medium / High. "normal" is how Medium was stored before D248; it reads as Medium
    // (lib/tasks.ts prioOf) and nothing stored was rewritten.
    priority: v.union(v.literal("high"), v.literal("medium"), v.literal("normal"), v.literal("low"), v.literal("none")),
    due: v.optional(v.string()),                 // YYYY-MM-DD: the Date (when it's worked on)
    dueTime: v.optional(v.string()),             // C-091: "14:00", Central, only with a Date
    deadline: v.optional(v.string()),            // D248: YYYY-MM-DD, when it must be finished (separate from the Date)
    labels: v.optional(v.array(v.string())),     // D248
    // D248: reminders, each a Central day and time. They go to the assignee only, by bell and email, once (sentAt).
    // remindAt is the earliest one not sent yet, for the reminder job's index.
    // C-091: `before`: so many minutes before the Date's time; day, time and at follow it when it moves. `off`: that
    // moment had already passed, or the Date lost its time, so nothing is sent. `zone`: the time zone of whoever set it
    // when it isn't Central, for the time in the email (day and time are Central either way).
    reminders: v.optional(v.array(v.object({ id: v.string(), day: v.string(), time: v.string(), at: v.number(), sentAt: v.optional(v.number()), before: v.optional(v.number()), off: v.optional(v.boolean()), zone: v.optional(v.string()) }))),
    remindAt: v.optional(v.number()),
    // D248: files on the task (this business's own uploads, lib/fileOwners).
    attachments: v.optional(v.array(v.object({ id: v.string(), name: v.string(), storageId: v.id("_storage"), size: v.number(), type: v.string(), by: v.string(), byEmail: v.optional(v.string()), at: v.number(),
      column: v.optional(v.string()) }))), // C-057: the board's Files column it was added to (none: the main Files column)
    // C-057 (Dec 19): on its project's board, the group it sits in (missing: the board's first) and its values in the
    // board's own columns (boards.ts; the columns tied to the task's own fields, Person, Status, Date, keep theirs there).
    groupId: v.optional(v.string()),
    cells: v.optional(v.record(v.string(), v.any())),
    commentCount: v.optional(v.number()), // C-057: its comments (Updates), kept by work.comment / removeComment; missing: count them
    // D248 review: the task a repeat made when this one was done. Done, undone and done again never makes a second one.
    nextId: v.optional(v.id("tasks")),
    clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")), shootId: v.optional(v.id("shoots")), dealId: v.optional(v.id("deals")),
    assignee: v.optional(v.object({ email: v.string(), name: v.optional(v.string()) })),
    assigneeEmail: v.optional(v.string()),       // lower-case, for My tasks
    audience: v.union(v.literal("team"), v.literal("client"), v.literal("vendor")),
    vendorId: v.optional(v.id("vendors")),
    parentId: v.optional(v.id("tasks")),
    checklist: v.optional(v.array(v.object({ id: v.string(), text: v.string(), done: v.boolean() }))),
    repeat: v.optional(v.object({ every: v.union(v.literal("day"), v.literal("week"), v.literal("month")), after: v.boolean() })),
    doneAt: v.optional(v.number()), doneBy: v.optional(v.string()),
    order: v.number(),
    createdBy: v.optional(v.string()),
    fromTemplate: v.optional(v.string()),
    noteId: v.optional(v.id("workNotes")),      // WP Notes: the note this was made from; shown only to someone who may open it
    meetingId: v.optional(v.id("meetings")),    // WP Meetings: the same, for a meeting
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_note", ["noteId"]).index("by_meeting", ["meetingId"]).index("by_parent", ["parentId"]).index("by_assignee", ["assigneeEmail"]).index("by_order", ["order"]).index("by_audience", ["audience"]).index("by_vendor", ["vendorId"]).index("by_project", ["projectId"]).index("by_remind", ["remindAt"]).index("by_shoot", ["shootId"]).index("by_business", ["businessId"]).index("by_business_due", ["businessId", "due"]).index("by_business_deadline", ["businessId", "deadline"]).index("by_business_order", ["businessId", "order"]).index("by_business_audience", ["businessId", "audience"]),
  // D248 step 5 (Dec 8): a thing ALSO showing on another project (links.ts). It still lives in its one home; a link
  // never moves it. The team's own view: nothing a client, vendor or guest reads touches this table.
  links: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.id("projects"),
    kind: v.string(),                             // links.ts LINK_KINDS
    itemId: v.string(),
    by: v.string(),
    createdAt: v.number(),
  }).index("by_project", ["projectId", "kind", "itemId"]).index("by_item", ["kind", "itemId"]).index("by_business", ["businessId"]),
  // C-153 (Dec 23): the team's pictures: stills from the phone's Scout tools and ones added on the site, in folders,
  // each shown on other things by links (lib/pictures.ts). The team's own: nothing a client or guest reads touches these;
  // a crew vendor only reaches their own (vendorPictures.ts).
  pictureFolders: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    byId: v.optional(v.id("users")), key: v.optional(v.string()), // the phone's own folder, so saving it twice makes one
    count: v.number(),                           // pictures in it, kept as they come and go
    createdAt: v.number(),
  }).index("by_business", ["businessId"]),
  pictures: defineTable({
    businessId: v.optional(v.id("businesses")),
    folderId: v.optional(v.id("pictureFolders")),
    vendorId: v.optional(v.id("vendors")),       // added by a crew vendor
    byId: v.optional(v.id("users")),             // missing: they deleted their account
    by: v.string(),
    key: v.string(),                             // the phone's own id for it, so saving it twice makes one
    tool: v.union(v.literal("viewfinder"), v.literal("meter"), v.literal("sun"), v.literal("planner"), v.literal("upload")), // planner: Sun Planner and its shadow map (C-184)
    name: v.string(),
    facts: v.array(v.string()),                  // the lines under it (lens, light, place), up to 8
    at: v.number(),                              // when it was taken
    storageId: v.id("_storage"), thumbId: v.optional(v.id("_storage")),
    size: v.number(), w: v.number(), h: v.number(),
    createdAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_business_at", ["businessId", "at"]).index("by_home", ["businessId", "folderId", "at"]).index("by_key", ["businessId", "byId", "key"]),
  pictureLinks: defineTable({
    businessId: v.optional(v.id("businesses")),
    pictureId: v.optional(v.id("pictures")), folderId: v.optional(v.id("pictureFolders")), // one of the two
    kind: v.string(),                            // lib/pictures.ts TARGET_KINDS
    itemId: v.string(),
    createdAt: v.number(),
  }).index("by_item", ["kind", "itemId"]).index("by_picture", ["pictureId", "kind", "itemId"]).index("by_folder", ["folderId", "kind", "itemId"]).index("by_business", ["businessId"]),
  // C-166 (Dec 23): the recipes and .cube LUTs the phone's Viewfinder and the site's editor share (looks.ts). `recipe` is
  // the phone's own JSON (its mobile/src/tools/recipe.ts, copied in src/lib/look), kept as it was sent; `key` is the id the
  // phone or the editor gave it, which is also how a recipe names its LUTs. The team's own, as pictures are.
  recipes: defineTable({
    businessId: v.optional(v.id("businesses")),
    key: v.string(), name: v.string(), recipe: v.string(),
    starBy: v.array(v.id("users")),              // who marked it a favorite
    byId: v.optional(v.id("users")), by: v.string(), // missing: they deleted their account
    lastById: v.optional(v.id("users")), lastBy: v.optional(v.string()), // who changed it last, when that isn't who made it
    at: v.number(),                              // when it was last changed: the later change wins
    createdAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_key", ["businessId", "key"]),
  // What was deleted, kept a year: a phone that was offline can't bring it back by sending its old copy.
  looksGone: defineTable({ businessId: v.optional(v.id("businesses")), key: v.string(), at: v.number() }).index("by_business", ["businessId"]).index("by_key", ["businessId", "key"]),
  luts: defineTable({
    businessId: v.optional(v.id("businesses")),
    key: v.string(), name: v.string(),
    made: v.optional(v.string()),                // the log it was made for (src/lib/look/looks.ts TARGETS)
    points: v.number(),                          // a side, as the file says
    storageId: v.id("_storage"), size: v.number(),
    byId: v.optional(v.id("users")), by: v.string(),
    lastById: v.optional(v.id("users")), lastBy: v.optional(v.string()),
    at: v.number(), createdAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_key", ["businessId", "key"]),
  // C-168 (Dec 23): Sun Planner's saved views (sunPlanner.ts; the crew's side, vendorSun.ts). What was on the map: the spot, the
  // area it's on (`middle`), the day and the time there, the camera and the layers. Crew booked on `shootId` can open it.
  sunViews: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(), shootId: v.optional(v.id("shoots")),
    lat: v.number(), lng: v.number(), up: v.number(), about: v.optional(v.string()), // the spot, its height over the area's ground, and what it's called
    middle: point, zone: v.string(), date: v.string(), minute: v.number(), camera, layers,
    byId: v.optional(v.id("users")), by: v.string(), // missing: they deleted their account
    lastById: v.optional(v.id("users")), lastBy: v.optional(v.string()), // who changed it last, when that isn't who saved it
    at: v.number(), createdAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_shoot", ["shootId"]),
  // C-057 (Dec 19, Heston's project board recordings): a project's board. Groups (sections with a colour), the items'
  // columns and the sub-items' own columns (each a kind: status, people, date, text, number, timeline, tags, checkbox,
  // files, dropdown). A column may be tied to the task's own field (bind): Person = who it's given to, Status = the
  // task's status (each label says which status it means), Date = its date, Files = its files. The team's own: nothing
  // a client, vendor or guest reads touches these tables.
  boards: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.id("projects"),
    groups: v.array(v.object({ id: v.string(), name: v.string(), color: v.string() })),
    columns: v.array(boardColumnV),
    subColumns: v.array(boardColumnV),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_business", ["businessId"]),
  // C-057: the board's Activity log (who changed what, newest first). by: the person's name; byEmail for the account map.
  boardEvents: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.id("projects"),
    taskId: v.optional(v.id("tasks")),
    by: v.string(),
    byEmail: v.optional(v.string()),
    text: v.string(),
    at: v.number(),
  }).index("by_project_at", ["projectId", "at"]).index("by_task", ["taskId", "at"]).index("by_business", ["businessId"]),
  // D248 (Dec 8): comments on a task, the team's own (never shown to a client or vendor).
  taskComments: defineTable({
    businessId: v.optional(v.id("businesses")),
    taskId: v.id("tasks"),
    by: v.object({ email: v.string(), name: v.optional(v.string()) }),
    text: v.string(),
    createdAt: v.number(),
  }).index("by_task", ["taskId"]).index("by_business", ["businessId"]),
  // 5m round 2: To-do lists (no dates or owners; an item can turn into a task) and task templates (When counts from the
  // shoot day or the delivery day; Who is a role, picked when the template is used).
  // WP Notes (M1, Dec 22): the Notes page in Manager (workNotes.ts). `notes` is Review's table. A private note is its
  // author's alone (matched by login, never by email); every index that lists notes says whose it wants.
  workNotes: defineTable({
    businessId: v.optional(v.id("businesses")),
    authorId: v.optional(v.id("users")),         // missing: the author deleted their account (their private notes went with it)
    authorName: v.string(),
    title: v.string(),
    snippet: v.string(),                         // the start of the words, for the list
    private: v.boolean(),
    pinned: v.optional(v.boolean()),
    folder: v.optional(v.string()),
    tags: v.optional(v.array(v.string())),
    clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")),
    // inline: a picture in the words. goneAt: when it was taken out of them (its file goes a day later).
    files: v.optional(v.array(v.object({ id: v.string(), name: v.string(), storageId: v.id("_storage"), size: v.number(), type: v.string(), by: v.string(), byId: v.optional(v.id("users")), at: v.number(), inline: v.optional(v.boolean()), goneAt: v.optional(v.number()) }))),
    rev: v.number(),                             // goes up on every save, so an older copy never overwrites a newer one
    editedBy: v.optional(v.string()), editedById: v.optional(v.id("users")), // who last saved it, when that wasn't its author
    createdAt: v.number(), updatedAt: v.number(),
  }).index("by_team", ["businessId", "private", "updatedAt"]).index("by_author", ["businessId", "private", "authorId", "updatedAt"])
    // A client's or project's notes, last changed first: the team's, and one person's own.
    .index("by_client", ["clientId", "private", "updatedAt"]).index("by_client_author", ["clientId", "private", "authorId", "updatedAt"])
    .index("by_project", ["projectId", "private", "updatedAt"]).index("by_project_author", ["projectId", "private", "authorId", "updatedAt"])
    .index("by_business", ["businessId"]),
  // Its words: the editor's JSON (cleaned, lib/noteBody.ts) and a plain copy (with the name) for search. authorId and
  // private are the note's own, kept here so the search itself can ask for only what the reader may see.
  workNoteBodies: defineTable({
    businessId: v.optional(v.id("businesses")),
    noteId: v.id("workNotes"), authorId: v.optional(v.id("users")), private: v.boolean(),
    body: v.string(), text: v.string(),
  }).index("by_note", ["noteId"]).index("by_business", ["businessId"]).searchIndex("words", { searchField: "text", filterFields: ["businessId", "private", "authorId"] }),
  // Marketing (D242; Heston, Dec 22: "Go with your recommendations"): Ideas, Creative kit, Journal, Packets. Planner and
  // Calendar keep their own. No row names a person: who uploaded a file is in fileOwners, as everywhere.
  // An idea worth keeping: words, a link it came from, pictures. words: everything search reads, in one field.
  mktIdeas: defineTable({
    businessId: v.optional(v.id("businesses")), title: v.string(), text: v.string(), link: v.optional(v.string()), tags: v.optional(v.array(v.string())), files: mktFiles, clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")),
    pinned: v.optional(v.boolean()), archived: v.boolean(), words: v.string(), rev: v.number(), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_shown", ["businessId", "archived", "updatedAt"])
    .searchIndex("words", { searchField: "words", filterFields: ["businessId"] }),
  // A style direction built from reference media and saved ideas (Dec 5: not a Brand kit, which can sit under it).
  mktKits: defineTable({
    businessId: v.optional(v.id("businesses")), name: v.string(), inUse: v.optional(v.boolean()), clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")),
    answers: v.object({ audience: v.optional(v.string()), feel: v.optional(v.string()), look: v.optional(v.string()), voice: v.optional(v.string()), always: v.optional(v.string()), never: v.optional(v.string()) }),
    colors: v.array(v.object({ hex: v.string(), name: v.optional(v.string()) })), lines: v.array(v.string()), links: v.array(v.object({ url: v.string(), label: v.string() })), ideaIds: v.array(v.id("mktIdeas")),
    // The brand it sits on: the business's own ("business"), a client's, or a kit from Creative planning.
    brand: v.optional(v.object({ kind: v.union(v.literal("business"), v.literal("client"), v.literal("kit")), id: v.optional(v.string()) })),
    files: mktFiles, rev: v.number(), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_business", ["businessId"]),
  mktArticles: defineTable({
    businessId: v.optional(v.id("businesses")), title: v.string(), summary: v.string(), snippet: v.string(), status: v.union(v.literal("draft"), v.literal("ready"), v.literal("published")),
    publishedUrl: v.optional(v.string()), publishedOn: v.optional(v.string()), // YYYY-MM-DD
    coverId: v.optional(v.string()), tags: v.optional(v.array(v.string())), ideaId: v.optional(v.id("mktIdeas")), clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")), files: mktFiles, rev: v.number(), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_changed", ["businessId", "updatedAt"]),
  // Its words (the editor's JSON, cleaned by lib/noteBody.ts) and a plain copy for search, so a list never reads them.
  mktArticleBodies: defineTable({
    businessId: v.optional(v.id("businesses")), articleId: v.id("mktArticles"), body: v.string(), text: v.string(),
  }).index("by_article", ["articleId"]).index("by_business", ["businessId"]).searchIndex("words", { searchField: "text", filterFields: ["businessId"] }),
  // Finished brand work for a client or project, in one place to reuse. An item points at the thing itself, so it's
  // always the current one; only links, files and words live here.
  mktPackets: defineTable({
    businessId: v.optional(v.id("businesses")), name: v.string(), about: v.string(), clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")),
    items: v.array(v.object({
      id: v.string(), kind: v.union(v.literal("brandKit"), v.literal("video"), v.literal("delivery"), v.literal("doc"), v.literal("style"), v.literal("article"), v.literal("link"), v.literal("file"), v.literal("words")),
      ref: v.optional(v.string()), title: v.optional(v.string()), text: v.optional(v.string()), url: v.optional(v.string()),
      team: v.optional(v.boolean()), // only the team sees it: never on the client's link
    })),
    files: mktFiles, share: v.optional(v.object({ token: v.string(), on: v.boolean() })), rev: v.number(), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_share", ["share.token"]),
  // Threads (email blasts). Only people who asked to hear from the business are here. status: only they can go from off
  // back to on. A removed person keeps their row (without name or tags), so an old unsubscribe link still works and
  // adding them again can't undo their choice. key: the secret in their unsubscribe link.
  mktContacts: defineTable({
    businessId: v.optional(v.id("businesses")), email: v.string(), name: v.optional(v.string()), tags: v.optional(v.array(v.string())),
    status: v.union(v.literal("on"), v.literal("off"), v.literal("bounced"), v.literal("complained")),
    how: v.string(), consentAt: v.number(), key: v.string(), offAt: v.optional(v.number()), removedAt: v.optional(v.number()), createdAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_email", ["businessId", "email"]).index("by_key", ["key"]),
  mktBlasts: defineTable({
    businessId: v.optional(v.id("businesses")), subject: v.string(), preview: v.string(), body: v.string(), snippet: v.string(), button: v.optional(v.object({ label: v.string(), url: v.string() })),
    tags: v.optional(v.array(v.string())), // who it's for: everyone, or people with any of these
    status: v.union(v.literal("draft"), v.literal("sending"), v.literal("stopped"), v.literal("sent")),
    note: v.optional(v.string()), halted: v.optional(v.boolean()), // why it stopped; halted: too many bounces, so it can't carry on
    counts: v.object({ total: v.number(), sent: v.number(), failed: v.number(), bounced: v.number(), complained: v.number(), off: v.number() }),
    // The group of 100 on its way: its number, when it was first tried, how often, and whether it goes one by one.
    // open: a try that hasn't been answered; lost: an earlier one never was, so some of it may have gone.
    batch: v.number(), beat: v.number(), pending: v.optional(v.object({ n: v.number(), at: v.number(), tries: v.number(), single: v.optional(v.boolean()), open: v.optional(v.boolean()), lost: v.optional(v.boolean()) })),
    // Set at Send: how many groups, its own part of the service's keys, how the business looked, the day it counted
    // towards, and when the next group goes. leaveOut: a copy of these skips whoever already got one, or (everyone) doesn't.
    groups: v.optional(v.number()), once: v.optional(v.string()), brand: v.optional(v.string()), day: v.optional(v.number()), limited: v.optional(v.boolean()), nextAt: v.optional(v.number()), leaveOut: v.optional(v.array(v.id("mktBlasts"))), everyone: v.optional(v.boolean()),
    files: mktFiles, rev: v.number(), startedAt: v.optional(v.number()), finishedAt: v.optional(v.number()), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_changed", ["businessId", "updatedAt"]).index("by_status", ["businessId", "status"]),
  // Flow: a list of steps to use again and again (days: how long before the post's day a step is due), and each time
  // one was started: the tasks it made and the Planner post it ends in. The tasks and the post live on their own.
  mktFlows: defineTable({
    businessId: v.optional(v.id("businesses")), name: v.string(), steps: v.array(v.object({ id: v.string(), title: v.string(), note: v.optional(v.string()), days: v.optional(v.number()) })), rev: v.number(), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_business", ["businessId"]),
  mktRuns: defineTable({
    businessId: v.optional(v.id("businesses")), flowId: v.id("mktFlows"), flowName: v.string(), title: v.string(), ideaId: v.optional(v.id("mktIdeas")), clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")),
    steps: v.array(v.object({ id: v.string(), title: v.string(), taskId: v.id("tasks") })), postId: v.id("posts"), day: v.optional(v.string()), createdAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_idea", ["ideaId"]),
  // One row per person a blast goes to.
  mktBlastSends: defineTable({
    businessId: v.optional(v.id("businesses")), blastId: v.id("mktBlasts"), contactId: v.id("mktContacts"), email: v.string(), batch: v.number(),
    state: v.union(v.literal("queued"), v.literal("sent"), v.literal("failed"), v.literal("skipped"), v.literal("bounced"), v.literal("complained")), resendId: v.optional(v.string()), error: v.optional(v.string()), at: v.number(),
  }).index("by_business", ["businessId"]).index("by_blast", ["blastId", "batch"]),
  // Budget (D241; plan approved Dec 22). Money is whole cents: more than zero came in, less than zero went out. Invoice
  // and vendor payments are never copied here: they're read from their own records (lib/budgetRead.ts).
  moneyAccounts: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(), kind: v.union(v.literal("checking"), v.literal("savings"), v.literal("card"), v.literal("cash"), v.literal("other")),
    last4: v.optional(v.string()),               // the only part of an account number ever kept
    closed: v.optional(v.boolean()),             // out of the menus; its lines stay
    createdAt: v.number(),
  }).index("by_business", ["businessId"]),
  moneyEntries: defineTable({
    businessId: v.optional(v.id("businesses")),
    accountId: v.optional(v.id("moneyAccounts")),
    day: v.string(), cents: v.number(),
    payee: v.string(),
    bankText: v.optional(v.string()),            // the bank's own words, as they came
    category: v.optional(v.string()),            // a key in lib/money.ts, or one of moneyCategories. None: not sorted, so not counted
    projectId: v.optional(v.id("projects")),
    tagged: v.optional(v.literal("yes")),        // set with projectId: finds a business's project costs without the rest
    note: v.optional(v.string()),
    files: v.optional(v.array(v.object({ id: v.string(), name: v.string(), storageId: v.id("_storage"), size: v.number(), type: v.string(), at: v.number() }))),
    source: v.union(v.literal("hand"), v.literal("file"), v.literal("bank")),
    importId: v.optional(v.id("moneyImports")), importKey: v.optional(v.string()), // which file, and which line of it (a second import skips it)
    pair: v.optional(v.object({ keys: v.array(v.string()), feeCents: v.number() })), // the payments WP already counts that this line is
    apart: v.optional(v.array(v.string())),      // what a person said this line isn't: payments, other lines, "ledger"
    twin: v.optional(v.id("moneyEntries")),      // may be the same money as this other line: WP asks
    absorbed: v.optional(v.array(v.id("moneyEntries"))), // lines a person said were this one, kept out of sight; back if this one's import is undone
    bankKey: v.optional(v.string()),             // the bank connection's own name for this line: "bnk:<moneyBanks id>:<Plaid's id>"
    bankGone: v.optional(v.boolean()),           // gone because the bank took it back, not because a person did: back if the bank sends it again
    bankDay: v.optional(v.string()),             // a typed line the bank's filled in: the bank's day, which the next import knows it by
    wasLoose: v.optional(v.boolean()),           // a typed line on no account until the bank's filled it in (undoing the import puts that back)
    taxYear: v.optional(v.number()),             // an income tax payment: the year it's for
    gone: v.optional(v.boolean()),               // an imported line taken out: kept so the next import doesn't bring it back
    createdBy: v.string(), createdAt: v.number(), updatedAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_business_day", ["businessId", "day"]).index("by_account", ["accountId", "day"]).index("by_import", ["importId"])
    .index("by_project", ["projectId"]).index("by_tagged", ["tagged"]).index("by_business_tagged", ["businessId", "tagged"]).index("by_business_tax", ["businessId", "taxYear"]).index("by_business_bank", ["businessId", "bankKey"]),
  moneyCategories: defineTable({                 // a business's changes to the list: a built-in one's name, line or hiding, and its own
    businessId: v.optional(v.id("businesses")),
    key: v.string(), name: v.optional(v.string()), group: v.optional(v.union(v.literal("income"), v.literal("expense"), v.literal("neutral"))),
    line: v.optional(v.union(v.string(), v.null())), pct: v.optional(v.number()), hidden: v.optional(v.boolean()),
    car: v.optional(v.boolean()),                // part of what the car costs: not written off beside miles
  }).index("by_business", ["businessId"]),
  moneyBudgets: defineTable({                    // an amount a month from a month on, until the next one (0: no budget from then)
    businessId: v.optional(v.id("businesses")),
    category: v.string(), from: v.string(), cents: v.number(),
  }).index("by_business", ["businessId"]),
  moneyRules: defineTable({                      // "always file Adobe under Software"
    businessId: v.optional(v.id("businesses")),
    match: v.string(), category: v.string(), payee: v.optional(v.string()), createdAt: v.number(),
  }).index("by_business", ["businessId"]),
  moneyImports: defineTable({
    businessId: v.optional(v.id("businesses")),
    accountId: v.id("moneyAccounts"), fileName: v.string(), from: v.string(), to: v.string(),
    added: v.number(), filled: v.number(), skipped: v.number(),
    bankId: v.optional(v.id("moneyBanks")),      // everything a connected bank sent for this account, while it's connected
    createdBy: v.string(), createdAt: v.number(),
  }).index("by_business", ["businessId"]),
  moneyBanks: defineTable({                      // B4: a bank connected through Plaid (budgetBank.ts)
    businessId: v.optional(v.id("businesses")),
    env: v.union(v.literal("sandbox"), v.literal("production")), // sandbox: Plaid's made-up banks
    status: v.union(v.literal("linking"), v.literal("ok"), v.literal("login"), v.literal("gone")), // linking: the person is on Plaid's page
    name: v.string(), institution: v.optional(v.string()),
    linkToken: v.optional(v.string()), linkAt: v.optional(v.number()), claimedAt: v.optional(v.number()), // while on Plaid's page
    itemId: v.optional(v.string()), sealed: v.optional(v.string()), // Plaid's access key, locked to this row (lib/secretBox.ts). No function returns it to a page
    cursor: v.optional(v.string()),              // how far WP has read
    accounts: v.array(v.object({ id: v.string(), name: v.string(), last4: v.optional(v.string()), accountId: v.id("moneyAccounts"), importId: v.id("moneyImports"), cents: v.optional(v.number()) })), // cents: the balance (a card's: what's owed)
    waiting: v.optional(v.array(v.object({ id: v.string(), name: v.string(), kind: v.union(v.literal("checking"), v.literal("savings"), v.literal("card"), v.literal("other")), last4: v.optional(v.string()), cents: v.optional(v.number()) }))), // could be an account WP has: nothing is read until the owner says
    foreign: v.optional(v.number()),             // lines left out because they aren't US dollars
    history: v.optional(v.boolean()),            // the older transactions are all in
    tz: v.string(), run: v.optional(v.string()), runAt: v.optional(v.number()), runFrom: v.optional(v.number()), lastSyncedAt: v.optional(v.number()), lastError: v.optional(v.string()),
    createdBy: v.string(), createdAt: v.number(), connectedAt: v.optional(v.number()),
  }).index("by_business", ["businessId"]),
  moneyTrips: defineTable({                      // business miles, in tenths of a mile
    businessId: v.optional(v.id("businesses")),
    day: v.string(), miles10: v.number(), purpose: v.string(), from: v.optional(v.string()), to: v.optional(v.string()),
    projectId: v.optional(v.id("projects")), createdBy: v.string(), createdAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_business_day", ["businessId", "day"]),
  moneySettings: defineTable({                   // one per business
    businessId: v.optional(v.id("businesses")),
    setAsidePct: v.optional(v.number()), car: v.optional(v.union(v.literal("miles"), v.literal("actual"))),
    notBills: v.optional(v.array(v.string())),   // payees the owner said aren't recurring bills
    bankAgreed: v.optional(v.array(v.object({ at: v.number(), by: v.string(), email: v.string(), userId: v.id("users"), version: v.string() }))), // each yes to lib/bankAgree.ts, newest last
  }).index("by_business", ["businessId"]),
  // WP Meetings (M2, Dec 22): the Meetings page in Manager (meetings.ts). Each keeps its own title, time and people; `event`
  // ties it to a calendar event by the calendar's and Google's (or Apple's) ids, since the portal's copies of events come
  // and go (lib/meetingLink.ts). Private is as in workNotes: its author's alone.
  meetings: defineTable({
    businessId: v.optional(v.id("businesses")),
    authorId: v.optional(v.id("users")),         // missing: the author deleted their account (their private meetings went with it)
    authorName: v.string(),
    title: v.string(),
    snippet: v.string(),
    private: v.boolean(),
    date: v.string(), endDate: v.string(), start: v.optional(v.string()), end: v.optional(v.string()), // as a calendar event's (Central)
    people: v.array(v.object({ name: v.string(), email: v.optional(v.string()) })),
    clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")),
    event: v.optional(v.object({ calendarId: v.string(), googleId: v.string(), removedAt: v.optional(v.number()) })), // removedAt: it was really deleted
    files: v.optional(v.array(v.object({ id: v.string(), name: v.string(), storageId: v.id("_storage"), size: v.number(), type: v.string(), by: v.string(), byId: v.optional(v.id("users")), at: v.number(), inline: v.optional(v.boolean()), goneAt: v.optional(v.number()) }))),
    rev: v.number(),
    editedBy: v.optional(v.string()), editedById: v.optional(v.id("users")),
    createdAt: v.number(), updatedAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_event", ["businessId", "event.calendarId", "event.googleId"])
    .index("by_team", ["businessId", "private", "date"]).index("by_author", ["businessId", "private", "authorId", "date"])
    .index("by_client", ["clientId", "private", "date"]).index("by_client_author", ["clientId", "private", "authorId", "date"])
    .index("by_project", ["projectId", "private", "date"]).index("by_project_author", ["projectId", "private", "authorId", "date"]),
  meetingBodies: defineTable({
    businessId: v.optional(v.id("businesses")),
    meetingId: v.id("meetings"), authorId: v.optional(v.id("users")), private: v.boolean(),
    body: v.string(), text: v.string(),
  }).index("by_business", ["businessId"]).index("by_meeting", ["meetingId"]).searchIndex("words", { searchField: "text", filterFields: ["businessId", "private", "authorId"] }),
  // Marketing › Planner (MK2, Dec 22; posts.ts, rules in lib/posts.ts). The facts a list or board shows; the words are in
  // postBodies, so a board of posts never reads them. Names only, never a login: a post is the business's own record.
  posts: defineTable({
    businessId: v.optional(v.id("businesses")),
    title: v.string(),                           // the business's own name for it; never posted
    status: v.union(v.literal("idea"), v.literal("drafting"), v.literal("review"), v.literal("approved"), v.literal("scheduled"), v.literal("posted")),
    clientId: v.optional(v.id("clients")),       // who it's for
    // review: a version in Review. dropbox: a file in a project's own Dropbox folder. upload: a file kept here.
    // thumbId: a small picture of it (made in the browser); a Review cut shows its own. path: inside the project's
    // folder, so it still fits after the folder is renamed or moved.
    media: v.array(v.object({ id: v.string(), source: v.union(v.literal("review"), v.literal("dropbox"), v.literal("upload")), kind: v.union(v.literal("photo"), v.literal("video")), name: v.string(),
      versionId: v.optional(v.id("versions")), projectId: v.optional(v.id("projects")), path: v.optional(v.string()), storageId: v.optional(v.id("_storage")), thumbId: v.optional(v.id("_storage")),
      size: v.optional(v.number()), seconds: v.optional(v.number()) })),
    cover: v.optional(v.object({ mediaId: v.string(), at: v.number(), storageId: v.optional(v.id("_storage")) })), // the frame, in seconds
    places: v.array(v.object({ platform: v.union(v.literal("instagram"), v.literal("tiktok"), v.literal("youtube")), format: v.string() })),
    day: v.optional(v.string()), time: v.optional(v.string()), // YYYY-MM-DD and HH:MM, Central
    at: v.optional(v.number()),                  // the same as a moment, when both are set
    checks: v.object({ done: v.number(), of: v.number() }), // the checklist's count, for the card
    problem: v.optional(v.string()),             // the first thing that stops it, for the card
    hasNotes: v.optional(v.boolean()),
    createdBy: v.string(), approvedBy: v.optional(v.string()), approvedAt: v.optional(v.number()),
    approvedByOwner: v.optional(v.boolean()),    // false or missing: someone on the team, while approval was off
    stamp: v.optional(v.number()),               // goes up with every change to what's posted (words, media, cover, places)
    sentStamp: v.optional(v.number()),           // the stamp when it was sent for review: a higher one now means it changed since
    // auto: WP posted it itself (MK4); otherwise `by` is the person who said it's up.
    results: v.optional(v.array(v.object({ platform: v.union(v.literal("instagram"), v.literal("tiktok"), v.literal("youtube")), at: v.number(), url: v.optional(v.string()), by: v.string(), auto: v.optional(v.boolean()) }))),
    // MK4 (Dec 22): what happened when its time came, for each place it isn't on yet. sending: WP is posting it now (the
    // post is locked). failed: the platform didn't take it. reminder: it's a person's to post, and why. unsure: it may
    // have gone up all the same, so look before trying again.
    sends: v.optional(v.array(v.object({ platform: v.union(v.literal("instagram"), v.literal("tiktok"), v.literal("youtube")), state: v.union(v.literal("sending"), v.literal("failed"), v.literal("reminder")), text: v.optional(v.string()), at: v.number(), unsure: v.optional(v.boolean()) }))),
    sendAt: v.optional(v.number()),              // scheduled and not picked up yet: when to (cleared when publish.ts takes it)
    // WP was cut off after it told these to publish: the post may be up there. It's never sent there by itself again
    // until someone has looked and said it isn't (publish.ts), whatever its day and time become.
    maybeUp: v.optional(v.array(v.union(v.literal("instagram"), v.literal("youtube")))),
    postedAt: v.optional(v.number()),
    from: v.optional(v.id("posts")),             // a duplicate: the first post it was copied from (they share uploaded files)
    rev: v.number(),                             // goes up when the words are saved, so an older copy never overwrites a newer one
    createdAt: v.number(), updatedAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_business_status", ["businessId", "status", "updatedAt"]).index("by_business_posted", ["businessId", "status", "postedAt"]).index("by_business_day", ["businessId", "status", "day"]).index("by_from", ["from"]).index("by_send", ["sendAt"]),
  postBodies: defineTable({
    businessId: v.optional(v.id("businesses")),
    postId: v.id("posts"),
    caption: v.string(), split: v.optional(v.boolean()), // split: "Edit per platform"
    captions: v.optional(v.object({ instagram: v.optional(v.string()), tiktok: v.optional(v.string()), youtube: v.optional(v.string()) })),
    notes: v.optional(v.string()),               // for the team; never posted
    youtube: v.optional(v.object({ title: v.optional(v.string()), visibility: v.optional(v.union(v.literal("public"), v.literal("unlisted"), v.literal("private"))), playlist: v.optional(v.string()), kids: v.optional(v.boolean()) })),
    log: v.array(v.object({ at: v.number(), by: v.string(), text: v.string() })), // its Activity, newest last, the latest 100
  }).index("by_post", ["postId"]).index("by_business", ["businessId"]),
  // Marketing (MK4, Dec 22; social.ts): a business's own Instagram and YouTube: the keys of its own developer app, and the
  // account signed in with them. The secret and the sign-ins are sealed (lib/secretBox.ts "social", bound to the row) and
  // no query gives them to a page.
  socialAccounts: defineTable({
    businessId: v.optional(v.id("businesses")),
    platform: v.union(v.literal("instagram"), v.literal("youtube")),
    appId: v.string(), appSecret: v.optional(v.string()), keysAt: v.number(), // Meta's app ID / Google's client ID
    accountId: v.optional(v.string()), scopedId: v.optional(v.string()), // scopedId: Instagram's id for the account inside this app
    accountName: v.optional(v.string()), accountKind: v.optional(v.string()),
    accessToken: v.optional(v.string()), accessExpiresAt: v.optional(v.number()), refreshToken: v.optional(v.string()),
    connectedAt: v.optional(v.number()), connectedBy: v.optional(v.string()), refreshedAt: v.optional(v.number()),
    trouble: v.optional(v.object({ at: v.number(), text: v.string() })), // it stopped working: "Needs attention"
  }).index("by_business", ["businessId"]).index("by_business_platform", ["businessId", "platform"]),
  // One post on its way to one platform (publish.ts). Deleted when it's done; the outcome is on the post.
  postSends: defineTable({
    businessId: v.optional(v.id("businesses")),
    postId: v.id("posts"), platform: v.union(v.literal("instagram"), v.literal("youtube")), format: v.string(),
    step: v.string(),                            // where it's up to: files, make, wait, publish; start, upload, finish
    run: v.number(), leaseUntil: v.optional(v.number()), // the run holding it: a late answer from an older one is dropped
    nextAt: v.number(), tries: v.number(), startedAt: v.number(), accountId: v.string(), // accountId: the account it started with
    files: v.optional(v.array(v.object({ mediaId: v.string(), storageId: v.id("_storage") }))), // copies made for the platform to fetch
    children: v.optional(v.array(v.string())), container: v.optional(v.string()), askedAt: v.optional(v.number()), // Instagram: askedAt: told to publish
    session: v.optional(v.string()), total: v.optional(v.number()), offset: v.optional(v.number()), videoId: v.optional(v.string()), // YouTube: the upload's address (sealed) and how far it got
    checks: v.optional(v.number()), redone: v.optional(v.number()), cuts: v.optional(v.number()), // cuts: runs in a row that never said how they ended
  }).index("by_business", ["businessId"]).index("by_post", ["postId"]).index("by_next", ["nextAt"]),
  todoLists: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    // due: D248 "Add a date" (YYYY-MM-DD). C-051..C-053 (Dec 19, the Manager round): a time, a note, flag, urgent, tags,
    // a section (groceries and New section), and when it was done (the Completed smart list).
    items: v.array(v.object({ id: v.string(), text: v.string(), done: v.boolean(), due: v.optional(v.string()),
      time: v.optional(v.string()), note: v.optional(v.string()), flagged: v.optional(v.boolean()), urgent: v.optional(v.boolean()),
      tags: v.optional(v.array(v.string())), section: v.optional(v.string()), doneAt: v.optional(v.number()) })),
    clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")), shootId: v.optional(v.id("shoots")), dealId: v.optional(v.id("deals")),
    // C-056: a list inside a task (a checklist for that task).
    taskId: v.optional(v.id("tasks")),
    // C-052: its look and kind. color 0-11 (the list's own pick), icon a name from the portal's icon set or one emoji.
    color: v.optional(v.number()), icon: v.optional(v.string()),
    type: v.optional(v.union(v.literal("standard"), v.literal("groceries"), v.literal("smart"))),
    rules: v.optional(v.object({ due: v.optional(v.union(v.literal("today"), v.literal("scheduled"), v.literal("overdue"))), flagged: v.optional(v.boolean()), urgent: v.optional(v.boolean()), tags: v.optional(v.array(v.string())) })),
    sections: v.optional(v.array(v.object({ id: v.string(), name: v.string() }))),
    showCompleted: v.optional(v.boolean()),
    order: v.optional(v.number()),
    // C-051: checked off as a whole: archived (Completed) and deleted for good 30 days later unless restored.
    completedAt: v.optional(v.number()),
    createdBy: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_task", ["taskId"]).index("by_completed", ["completedAt"]).index("by_business", ["businessId"]),
  // C-052: list templates ("New List" › Templates; "Save as template" in a list's menu).
  listTemplates: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    color: v.optional(v.number()), icon: v.optional(v.string()),
    type: v.union(v.literal("standard"), v.literal("groceries"), v.literal("smart")),
    rules: v.optional(v.object({ due: v.optional(v.union(v.literal("today"), v.literal("scheduled"), v.literal("overdue"))), flagged: v.optional(v.boolean()), urgent: v.optional(v.boolean()), tags: v.optional(v.array(v.string())) })),
    sections: v.optional(v.array(v.object({ id: v.string(), name: v.string() }))),
    items: v.array(v.object({ text: v.string(), note: v.optional(v.string()), section: v.optional(v.string()) })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business", ["businessId"]),
  taskTemplates: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    items: v.array(v.object({ id: v.string(), title: v.string(), from: v.union(v.literal("shoot"), v.literal("delivery")), days: v.number(), role: v.string(), audience: v.union(v.literal("team"), v.literal("client"), v.literal("vendor")), priority: v.union(v.literal("high"), v.literal("medium"), v.literal("normal"), v.literal("low"), v.literal("none")) })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_business", ["businessId"]),
  // D183 (Q137 d): a canvas shared with one person, Can view or Can edit, each with their own link (the owner copies it;
  // nothing is emailed). Removing the row ends their access.
  canvasPeople: defineTable({
    businessId: v.optional(v.id("businesses")),
    canvasId: v.id("canvases"),
    email: v.string(),
    name: v.optional(v.string()),
    role: v.union(v.literal("view"), v.literal("edit")),
    token: v.string(),
    openedAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_canvas", ["canvasId"]).index("by_token", ["token"]).index("by_email", ["email"]).index("by_business", ["businessId"]),
  // 5l round 3 (D71, D90): brand kits as creative work: any number, on their own or attached to a client, lead or
  // project; `brandKit` has the same shape as a business's or company's kit (convex/brandKit.ts).
  brandKits: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    brandKit: v.optional(v.any()),
    clientId: v.optional(v.id("clients")), projectId: v.optional(v.id("projects")), dealId: v.optional(v.id("deals")),
    copiedFrom: v.optional(v.object({ name: v.string(), at: v.number() })),
    share: v.optional(v.object({ token: v.string(), on: v.boolean() })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_client", ["clientId"]).index("by_project", ["projectId"]).index("by_share", ["share.token"]).index("by_business", ["businessId"]),

  // 5j (D194, Nov 16): packing lists. A saved list (no shootId) is a kit you reuse; a shoot gets its own copy, which is
  // what's ticked at load-in and wrap. Lines from Gear keep the item (serial, clash with other shoots that day);
  // loose lines are just text.
  packLists: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    shootId: v.optional(v.id("shoots")),
    fromListId: v.optional(v.id("packLists")),  // the saved list a shoot's copy started from
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_shoot", ["shootId"]).index("by_business", ["businessId"]),
  packLines: defineTable({
    businessId: v.optional(v.id("businesses")),
    listId: v.id("packLists"),
    order: v.number(),
    gearId: v.optional(v.id("gear")),
    text: v.string(),                            // the gear's name when it's from Gear (kept if the item goes)
    qty: v.number(),
    loaded: v.optional(v.object({ name: v.string(), at: v.number() })),
    back: v.optional(v.object({ name: v.string(), at: v.number() })),
    tickAt: v.optional(v.number()),              // the last tick's time (an older offline tick loses, as for shot lists)
    backAt: v.optional(v.number()),              // 541ac10 review L9: the wrap pass's own last tick (tickAt is load-in's)
    flag: v.optional(v.union(v.literal("lost"), v.literal("repair"))), // at wrap: Mark as lost / In repair
    gearWas: v.optional(v.string()),             // review L8: the Gear item's status before the flag (put back when cleared)
  }).index("by_list", ["listId", "order"]).index("by_business", ["businessId"]),

  // 5k (D192, Nov 16): location scouting. A place in the bank, with its details, photos and where it is (for the map
  // and the sun). It can be attached to a client or project, and used for shoots (placeLinks).
  places: defineTable({
    businessId: v.optional(v.id("businesses")),
    name: v.string(),
    address: v.string(),
    lat: v.optional(v.number()),
    lng: v.optional(v.number()),
    parking: v.optional(v.string()),             // parking and load-in
    power: v.optional(v.string()),
    permits: v.optional(v.string()),
    contacts: v.optional(v.string()),
    notes: v.optional(v.string()),
    tags: v.array(v.string()),
    photos: v.array(v.object({ fileId: v.id("_storage"), name: v.string() })),
    clientId: v.optional(v.id("clients")),
    projectId: v.optional(v.id("projects")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_client", ["clientId"]).index("by_project", ["projectId"]).index("by_business", ["businessId"]),
  placeLinks: defineTable({
    businessId: v.optional(v.id("businesses")),
    placeId: v.id("places"),
    shootId: v.id("shoots"),
    createdAt: v.number(),
  }).index("by_shoot", ["shootId"]).index("by_place", ["placeId"]).index("by_business", ["businessId"]),

  // Phase 5b step 3 (Nov 3): call sheets (D126, S5 · Phase 5b 765:2852 …). One per shoot. The page is a builder document
  // (its wsBuilds row, kind "callsheet"); until the quick questionnaire is finished there's no build yet, only answers.
  // `sent` is the copy everyone on it reads: frozen at Send, replaced by each Send an update. Each person on it has
  // their own sent / opened times; crew are vendors booked on the project, client people are the client's portal people,
  // guests (D127) are stored here and get their login in step 4.
  callSheets: defineTable({
    businessId: v.optional(v.id("businesses")),
    shootId: v.id("shoots"),
    projectId: v.optional(v.id("projects")), // D205: none for a shoot on its own
    buildId: v.optional(v.id("wsBuilds")),
    templateId: v.optional(v.id("wsTemplates")),
    how: v.union(v.literal("questions"), v.literal("template"), v.literal("blank")),
    status: v.union(v.literal("draft"), v.literal("sent")),
    answers: v.optional(v.any()),                       // the questionnaire (lib/callSheet.ts Answers), until it's made
    step: v.optional(v.number()),
    recipients: v.array(v.object({
      id: v.string(),                                   // crew:<bookingId> · client:<email> · guest:<random>
      kind: v.union(v.literal("crew"), v.literal("client"), v.literal("guest")),
      name: v.string(), email: v.string(), role: v.optional(v.string()),
      vendorId: v.optional(v.id("vendors")), bookingId: v.optional(v.id("vendorBookings")),
      on: v.boolean(),                                  // ticked: gets it
      sentAt: v.optional(v.number()),                   // email 40 went (or was queued) to them
      round: v.optional(v.number()),                    // the last update (42) they were sent
      openedAt: v.optional(v.number()), lastOpenedAt: v.optional(v.number()),
      remindedAt: v.optional(v.number()), reminders: v.optional(v.number()),
      endedAt: v.optional(v.number()),                  // Phase 5b step 4: a guest whose access the owner ended by hand
      grant: v.optional(v.number()),                    // review L3: how many times a guest's access was restored (a new email 41 each time)
      addedAt: v.number(),
    })),
    // review L6: heading ("Launch · Harbor Coffee") and date as they were when it was sent, for readers and Remind.
    sent: v.optional(v.object({ title: v.string(), page: v.any(), fields: v.any(), style: v.any(), at: v.number(), round: v.number(), heading: v.optional(v.string()), date: v.optional(v.string()) })),
    sentAt: v.optional(v.number()),
    updates: v.optional(v.number()),                    // how many updates have gone out
    // D148 (Nov 4): the Weather block's forecast (lib/callSheet.ts SheetWeather), for one address and shoot day, and the
    // geocode of that address (kept so the address goes to the Census geocoder once; lat/lon left out = not found).
    weather: v.optional(v.object({ address: v.string(), date: v.string(), state: v.union(v.literal("forecast"), v.literal("early"), v.literal("none")), line: v.string(), at: v.number(), dayBefore: v.optional(v.boolean()) })),
    weatherTriedAt: v.optional(v.number()),   // review L11: the last lookup asked for (Refresh pressed or tried), even one that failed
    geo: v.optional(v.object({ address: v.string(), lat: v.optional(v.number()), lon: v.optional(v.number()), at: v.number() })),
    history: v.array(v.object({ at: v.number(), kind: v.string(), by: v.optional(v.string()), detail: v.optional(v.string()) })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_shoot", ["shootId"]).index("by_project", ["projectId"]).index("by_build", ["buildId"]).index("by_status", ["status"]).index("by_business", ["businessId"]).index("by_business_status", ["businessId", "status"]),

  // Phase 4 (Nov 2): file requests. The client uploads straight into the business's Dropbox, under
  // Apps/Wrangler Review/File requests/<Client>/<Project>/<Request> (Heston, Nov 2), which the render watcher ignores.
  fileRequests: defineTable({
    businessId: v.optional(v.id("businesses")),
    // Hierarchy 3c (D204): made on its own as a draft, attached to a project or a client, sent once attached.
    projectId: v.optional(v.id("projects")),
    clientId: v.optional(v.id("clients")),   // only when it's on a client with no project
    title: v.string(),
    details: v.optional(v.string()),
    due: v.string(),                          // YYYY-MM-DD
    folder: v.string(),                       // "" while a draft (set at Send). In the app folder, as shown: "/File requests/Harbor Coffee/26127 Launch/Logo and brand guide"
    remind: v.boolean(),                      // email 32 the day before, if nothing's uploaded
    remindedAt: v.optional(v.number()),
    status: v.union(v.literal("draft"), v.literal("open"), v.literal("closed"), v.literal("cancelled")),
    files: v.array(v.object({ name: v.string(), size: v.number(), path: v.string(), at: v.number(), by: v.string() })),
    lastUploadAt: v.optional(v.number()),
    ownerMailedAt: v.optional(v.number()),      // the owner's last "files arrived" email covered files up to here
    history: v.array(v.object({ at: v.number(), text: v.string() })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_status_due", ["status", "due"]).index("by_client", ["clientId"]).index("by_business", ["businessId"]).index("by_business_status_due", ["businessId", "status", "due"]),

  // One file on its way into a request's folder: straight to Dropbox (up to 150 MB, a one-time link) or in pieces
  // through the portal (/upload/chunk, with this row's random token). Rows are kept as the upload log.
  fileUploads: defineTable({
    businessId: v.optional(v.id("businesses")),
    requestId: v.id("fileRequests"),
    email: v.string(),
    name: v.string(),
    size: v.number(),
    path: v.string(),                         // where it's going (Dropbox may add " (1)" to the name)
    mode: v.union(v.literal("direct"), v.literal("chunks")),
    token: v.optional(v.string()),            // chunks: the upload's own key for /upload/chunk
    sessionId: v.optional(v.string()),        // chunks: Dropbox's upload session
    offset: v.number(),
    status: v.union(v.literal("uploading"), v.literal("done"), v.literal("failed")),
    expiresAt: v.number(),
    createdAt: v.number(),
  }).index("by_token", ["token"]).index("by_request", ["requestId"]).index("by_business", ["businessId"]),

  // Phase 4 (Nov 2): the kickoff brief, one per project (option B). The questions are copied in when it's sent, so
  // editing Settings › Kickoff brief later doesn't change a brief already out. Every portal person on the project
  // answers the same one; answers save as they're typed.
  briefs: defineTable({
    businessId: v.optional(v.id("businesses")),
    // Hierarchy 3c (D204): made on its own as a draft, attached to a project or a client, sent once attached.
    projectId: v.optional(v.id("projects")),
    clientId: v.optional(v.id("clients")),   // only when it's on a client with no project
    questions: v.any(),                       // the Questionnaire as sent (lib/questionnaire.ts)
    answers: v.any(),                         // { [questionId]: value }
    step: v.number(),                         // where they left off
    status: v.union(v.literal("draft"), v.literal("sent"), v.literal("submitted")),
    sentAt: v.optional(v.number()),
    remindedAt: v.optional(v.number()),
    startedAt: v.optional(v.number()),        // first answer saved
    submittedAt: v.optional(v.number()),      // the first time it was sent back
    submittedBy: v.optional(v.string()),      // email
    updatedBy: v.optional(v.string()),
    submits: v.number(),
    history: v.array(v.object({ at: v.number(), text: v.string() })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_client", ["clientId"]).index("by_business", ["businessId"]),

  // Phase 5 (Nov 3): raw footage after delivery (D33, D98, D140). One per project, made when its final files first open.
  // The portal never deletes files: it only keeps the offer, the invoices and the dates, and reminds the owner.
  footageStorage: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.id("projects"),
    clientId: v.optional(v.id("clients")),
    priceCents: v.number(),                    // the yearly price when it was offered
    offeredAt: v.number(),
    keepUntil: v.string(),                     // YYYY-MM-DD (Central): kept until this day unless they keep it (D98)
    status: v.union(
      v.literal("offered"),   // no answer yet
      v.literal("declined"),  // No thanks (Keep it still works until keepUntil)
      v.literal("kept"),      // Keep it pressed: the first year's invoice is drafted / sent, not paid yet
      v.literal("paid"),      // a year paid: kept until paidUntil
      v.literal("drive"),     // the owner copied it to the client's own drive (D98)
      v.literal("ended"),     // the keep day (or the paid year) passed: the owner was reminded to delete or offload it
      v.literal("stopped"),   // the owner stopped storing it
    ),
    answeredBy: v.optional(v.object({ email: v.string(), name: v.string(), at: v.number() })),
    invoiceId: v.optional(v.id("invoices")),   // the year being paid now (first year, or the renewal)
    paidUntil: v.optional(v.string()),         // YYYY-MM-DD: the paid year runs to here
    renewalFor: v.optional(v.string()),        // the paidUntil a renewal draft was made for (D140): once per year
    endedAt: v.optional(v.number()),           // the owner was told (email 36), once
    doneAt: v.optional(v.number()),            // the owner marked it deleted or moved (clears the Dashboard alert)
    // Review fixes (Nov 3): a storage invoice paid after it ended or was stopped changes nothing by itself: the owner
    // is told and decides (reinstate a year, or refund it); and Keep it pressed but never paid alerts the owner, once.
    latePaid: v.optional(v.object({ invoiceId: v.id("invoices"), at: v.number(), was: v.string() })),
    unpaidAt: v.optional(v.number()),
    // Nov 4 (Q93, Q94): the owner's answer to a late payment, kept for the card's banner. "kept": a year from the day it
    // was paid (until). "refund": marked to refund in Stripe; the box closes once Stripe reports a refund on that invoice
    // (invoices.refundedCents, from the charge.refunded webhook). The portal never refunds anything itself.
    lateChoice: v.optional(v.object({
      kind: v.union(v.literal("kept"), v.literal("refund")), invoiceId: v.id("invoices"), paidAt: v.number(), at: v.number(), by: v.string(),
      until: v.optional(v.string()), was: v.optional(v.string()), wasUntil: v.optional(v.string()),
      // Review L6: the owner closed the "Marked to refund" box by hand (a refund Stripe never reports, e.g. paid from
      // the customer's credit balance, so no charge to refund).
      closedAt: v.optional(v.number()), closedBy: v.optional(v.string()),
    })),
    history: v.array(v.object({ at: v.number(), text: v.string() })),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_status", ["status"]).index("by_invoice", ["invoiceId"]).index("by_business", ["businessId"]).index("by_business_status", ["businessId", "status"]),

  // Phase 5 (Nov 3): a client's answers to "Ask for a testimonial" (D34, D139, D141). One per person per ask; saved as
  // a Markdown note in Dropbox (Apps/Wrangler Review/Testimonials/) for Heston's vault. Nothing is published.
  testimonials: defineTable({
    businessId: v.optional(v.id("businesses")),
    noteId: v.id("inboxNotes"),
    projectId: v.id("projects"),
    clientId: v.optional(v.id("clients")),
    email: v.string(),
    name: v.string(),
    company: v.optional(v.string()),
    working: v.string(),                       // "What was it like working with us?"
    film: v.string(),                          // "What did the film do for you?"
    permission: v.boolean(),                   // "You can use my words and name on your website."
    readAt: v.optional(v.number()),
    dropboxPath: v.optional(v.string()),       // where the note was saved
    savedAt: v.optional(v.number()),
    saveError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_note_email", ["noteId", "email"]).index("by_created", ["createdAt"]).index("by_business", ["businessId"]).index("by_business_created", ["businessId", "createdAt"]),

  inboxItems: defineTable({
    businessId: v.optional(v.id("businesses")),
    clientId: v.optional(v.id("clients")),
    email: v.string(),                 // the recipient, lower-case (a person with a live invite in this business)
    kind: v.union(v.literal("cut_ready"), v.literal("reply"), v.literal("to_sign"), v.literal("signed"), v.literal("cancelled"), v.literal("note"), v.literal("stage"), v.literal("final_files"), v.literal("invoice"), v.literal("payment"), v.literal("subscription"), v.literal("shoot"), v.literal("files"), v.literal("brief"), v.literal("message")),
    title: v.string(),
    text: v.string(),                  // a short line, shown under the title
    link: v.optional(v.string()),      // a path in the portal or a signing link
    linkLabel: v.optional(v.string()), // a note's link button ("Watch Harbor Coffee 30s v2")
    source: v.object({ module: v.union(v.literal("review"), v.literal("sign"), v.literal("inbox"), v.literal("projects"), v.literal("payments"), v.literal("schedule"), v.literal("messages")), id: v.string() }),
    key: v.string(),
    noteId: v.optional(v.id("inboxNotes")),
    createdAt: v.number(),
    readAt: v.optional(v.number()),
    emailedAt: v.optional(v.number()),
  }).index("by_email", ["email", "createdAt"]).index("by_key", ["key"]).index("by_client", ["clientId", "createdAt"]).index("by_note", ["noteId"]).index("by_business", ["businessId"]),

  // Phase 1 (Oct 29): notes the owner posts to a client's Inbox. A draft (the owner's, or one Claude wrote through
  // the connector) does nothing until the owner sends it on the site. The Sent list reads this table.
  inboxNotes: defineTable({
    businessId: v.optional(v.id("businesses")),
    clientId: v.id("clients"),
    title: v.string(),
    text: v.string(),
    link: v.optional(v.string()),
    status: v.union(v.literal("draft"), v.literal("sent"), v.literal("discarded")),
    draftedBy: v.union(v.literal("owner"), v.literal("claude")),
    said: v.optional(v.string()),      // for a Claude draft: what Claude said Heston asked for
    to: v.optional(v.array(v.string())), // picked people (emails); missing = everyone at the client with portal access
    emailThem: v.optional(v.boolean()),  // "Also email them" (on by default; the emails arrive with the one-email switch)
    linkLabel: v.optional(v.string()),
    testimonialProjectId: v.optional(v.id("projects")), // Phase 5 (D139): "Ask for a testimonial": the note links to the form for this project
    createdAt: v.number(),
    updatedAt: v.number(),
    sentAt: v.optional(v.number()),
    recipients: v.optional(v.number()),
  }).index("by_status", ["status", "createdAt"]).index("by_client", ["clientId", "createdAt"]).index("by_business", ["businessId"]).index("by_business_status", ["businessId", "status", "createdAt"]),

  // Phase 5b step 4 (D127): a call-sheet guest's pass: one per guest per sheet. Global (like memberships), so a guest's
  // sheets can be found by email before any business is known; it holds ids and the link token only, never sheet content.
  // The call sheet's recipient row stays the truth (on, sent, ended); every guest function re-checks it and the sheet.
  guestPasses: defineTable({
    businessId: v.id("businesses"),
    callSheetId: v.id("callSheets"),
    personId: v.string(),                     // the recipient's id on the sheet: guest:<random>
    email: v.string(),                        // lower-case
    token: v.string(),                        // the link in email 41: /guest/<token>
    createdAt: v.number(),
    codeHash: v.optional(v.string()),         // the 6-digit sign-in code, hashed with the pass id; one at a time
    codeExpiresAt: v.optional(v.number()),
    codeTries: v.optional(v.number()),        // wrong tries on this code (5 and it's gone)
    codeSentAt: v.optional(v.number()),
    wrongDay: v.optional(v.string()),         // review L5: wrong codes today (Central), 15 locks the pass…
    wrongCount: v.optional(v.number()),
    lockedAt: v.optional(v.number()),         // …until the owner sends it to them again (Send an update or Remind)
    sentAt: v.optional(v.number()),           // review L2: the sheet went to them (Q88: kept when access ends); a hint for /guest's
    date: v.optional(v.string()),             //   business list only, never for access (lib/guests.ts sheetState decides that)
    openedAt: v.optional(v.number()),         // Q88: the guest opened it (the switcher's "N new"); a hint like sentAt
    // Review L12: they can't open it until it's sent to them again (access ended by hand, unticked, or restored and not
    // sent yet) or ever (the shoot was cancelled). Set and cleared with the sheet; a hint for "N new" only.
    offAt: v.optional(v.number()),
    // Review L13: the heading and day as last sent to this guest, for their Ended row (never a later update's).
    heading: v.optional(v.object({ title: v.string(), date: v.string() })),
  }).index("by_token", ["token"]).index("by_email", ["email"]).index("by_sheet", ["callSheetId"]).index("by_business", ["businessId"]),

  memberships: defineTable({
    businessId: v.id("businesses"),
    email: v.string(),              // lower-case
    userId: v.optional(v.id("users")),
    role: v.union(v.literal("owner"), v.literal("client"), v.literal("vendor"), v.literal("team")), // vendor: Phase 3c, one per business they work for (D94); team: Phase 5e
    createdAt: v.number(),
    revokedAt: v.optional(v.number()),
    // Phase 5e (Nov 5): a team member's role and switches (lib/perms.ts). Made only by team.ts when their invite is accepted.
    teamRole: v.optional(v.union(v.literal("producer"), v.literal("editor"), v.literal("bookkeeper"))),
    perms: v.optional(v.any()),
    invitedBy: v.optional(v.string()),
    tools: v.optional(v.any()), // MT3: an owner's Settings › Tools for this business (users.tools counts until they change it here)
  }).index("by_email", ["email"]).index("by_business_email", ["businessId", "email"]).index("by_user", ["userId"]),

  // MT3 (Heston, Dec 22): one login, many businesses. Which of their places (a membership) a signed-in device is in. Kept on
  // the session, not in the browser, so every call from that device agrees; the app's pages follow the app (its session).
  // Only people with more than one place ever have a row (lib/place.ts).
  sessionPlaces: defineTable({
    sessionId: v.id("authSessions"),
    userId: v.id("users"),
    membershipId: v.id("memberships"),
    at: v.number(),
  }).index("by_session", ["sessionId"]).index("by_user", ["userId"]),

  // Phase 5e (Nov 5): an invite to join a business's team (Settings › Team, email 46). The link carries a long random
  // token; only its hash is kept. Lasts 14 days (D146). Accepting makes a team membership (team.ts, auth.ts).
  teamInvites: defineTable({
    businessId: v.optional(v.id("businesses")),
    email: v.string(),              // lower-case
    name: v.optional(v.string()),
    teamRole: v.union(v.literal("producer"), v.literal("editor"), v.literal("bookkeeper")),
    tokenHash: v.string(),
    invitedBy: v.string(),          // the owner's name, for the email and the Join page
    createdAt: v.number(),
    sentAt: v.number(),
    expiresAt: v.number(),
    revokedAt: v.optional(v.number()),
    declinedAt: v.optional(v.number()), // MT3: they said no; sending it again clears it
    acceptedAt: v.optional(v.number()),
    userId: v.optional(v.id("users")),
  }).index("by_email", ["email"]).index("by_token", ["tokenHash"]).index("by_business", ["businessId"]),

  // Phase 5e step 4 (Nov 5): the notification centre. One row per person (the owner, and team members whose switches cover
  // the kind), kept 90 days (D146). Made from the owner emails (lib/bell.ts EMAIL_TO_BELL).
  // Phase 5e step 6 (Nov 6): Settings › Your data. An export of a business's records (D116): made in the background,
  // downloadable by the owner for 7 days, then its file is removed (the row stays, for "Last export").
  dataExports: defineTable({
    businessId: v.optional(v.id("businesses")),
    status: v.union(v.literal("making"), v.literal("ready"), v.literal("failed"), v.literal("cancelled"), v.literal("expired")),
    requestedAt: v.number(),
    requestedBy: v.id("users"),
    fileId: v.optional(v.id("_storage")),
    bytes: v.optional(v.number()),
    readyAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    error: v.optional(v.string()),
  }).index("by_requested", ["requestedAt"]).index("by_expires", ["expiresAt"]).index("by_business", ["businessId"]).index("by_business_requested", ["businessId", "requestedAt"]),
  // Delete the business (D116, D146): a 60-day wait, then everyone is signed out, links stop and the records are
  // deleted (Dropbox untouched). Global: it outlives the business. The final export is the platform owner's safety net
  // (rule 7), kept 30 days and shown only to the portal's admins.
  businessDeletions: defineTable({
    businessId: v.id("businesses"),
    name: v.string(),
    ownerEmail: v.string(),
    requestedBy: v.string(),
    requestedAt: v.number(),
    deleteAt: v.number(),
    status: v.union(v.literal("scheduled"), v.literal("cancelled"), v.literal("running"), v.literal("done"), v.literal("failed")),
    jobs: v.optional(v.array(v.id("_scheduled_functions"))),   // the day-60 run and the 7-day reminder (cancelled with it)
    cancelledAt: v.optional(v.number()),
    startedAt: v.optional(v.number()),
    doneAt: v.optional(v.number()),
    error: v.optional(v.string()),
    finalExportId: v.optional(v.id("_storage")),
    finalBytes: v.optional(v.number()),
    purgeAt: v.optional(v.number()),
    deleted: v.optional(v.record(v.string(), v.number())),   // how many rows went, per table
    // Review fix (Nov 6): the run goes in short steps and saves where it got to, so a stopped run starts again there.
    step: v.optional(v.union(v.literal("export"), v.literal("lockout"), v.literal("signout"), v.literal("tables"), v.literal("finish"), v.literal("done"))),
    tableIndex: v.optional(v.number()),
    pass: v.optional(v.number()),                  // the tables are gone through twice: the second catches rows added while it ran
    cursor: v.optional(v.union(v.string(), v.null())),
    users: v.optional(v.array(v.id("users"))),   // the logins that were in the business (signed out, and deleted if they belong nowhere else)
    emails: v.optional(v.array(v.string())),
    heartbeat: v.optional(v.number()),
    attempts: v.optional(v.number()),
    stripe: v.optional(v.object({ customerId: v.string(), live: v.boolean() })), // MT5: its plan at Stripe, until Stripe says that's ended
  }).index("by_business", ["businessId"]).index("by_purge", ["purgeAt"]).index("by_status", ["status"]),

  // Review fix (Nov 6): which business each stored file belongs to (lib/fileOwners.ts).
  fileOwners: defineTable({
    storageId: v.id("_storage"),
    businessId: v.id("businesses"),
    userId: v.optional(v.id("users")),
    purpose: v.string(),
    at: v.number(),
  }).index("by_storage", ["storageId"]).index("by_business", ["businessId"]),

  // Option B (Heston, Nov 6): the files a deleted business's portal kept stay 30 days with its safety-net export.
  deletionFiles: defineTable({
    deletionId: v.id("businessDeletions"),
    fileId: v.id("_storage"),
    purgeAt: v.number(),
  }).index("by_purge", ["purgeAt"]).index("by_deletion", ["deletionId"]),

  bellItems: defineTable({
    businessId: v.optional(v.id("businesses")),
    userId: v.id("users"),
    kind: v.string(),          // lib/bell.ts BellKind
    title: v.string(),
    link: v.optional(v.string()),
    key: v.string(),           // one item per event per person
    at: v.number(),
    readAt: v.optional(v.number()),
  }).index("by_user_at", ["userId", "at"]).index("by_user_key", ["userId", "key"]).index("by_at", ["at"]).index("by_business", ["businessId"]),
  // A person's bell and phone switches (Settings › Notifications): kinds off in the bell, and kinds on for the phone
  // (unset: lib/bell.ts PHONE_DEFAULT).
  alertPrefs: defineTable({
    userId: v.id("users"),
    businessId: v.optional(v.id("businesses")), // MT3: one set per business; the row without one is from before, and counts until they change a switch there
    bellOff: v.array(v.string()),
    phoneOn: v.optional(v.array(v.string())),
    channels: v.optional(v.boolean()), // their lists were saved since Channels had its switches; until then those follow Messages
    posts: v.optional(v.boolean()), // the same, for Marketing posts (MK4)
  }).index("by_user", ["userId"]),
  // A phone (or browser) that turned alerts on: its Web Push address and keys (D146: every device a person turns on).
  pushSubs: defineTable({
    userId: v.id("users"),
    endpoint: v.string(),
    p256dh: v.string(),
    auth: v.string(),
    label: v.string(),
    createdAt: v.number(),
    fails: v.optional(v.number()),
    sessionId: v.optional(v.id("authSessions")), // the sign-in it was turned on in, or last seen in (bell.here)
  }).index("by_user", ["userId"]).index("by_endpoint", ["endpoint"]),
  // The portal's own Web Push key pair (VAPID), made on the server the first time it's needed; never in chat or the repo.
  pushKeys: defineTable({ publicKey: v.string(), privateKey: v.string(), createdAt: v.number() }),

  // Phase 5e step 3 (Nov 5): Settings › Activity, the owner's log of who changed what (D146: new-device sign-ins, anything
  // sent, signatures, marked paid, voids and deletions, settings, team changes, exports). Kept 1 year (crons.ts).
  auditLog: defineTable({
    businessId: v.optional(v.id("businesses")),
    at: v.number(),
    kind: v.union(v.literal("sent"), v.literal("signed"), v.literal("paid"), v.literal("deleted"), v.literal("settings"), v.literal("signin"), v.literal("team"), v.literal("export"), v.literal("moved"), v.literal("claude")),
    who: v.string(),            // "Heston Hill", "Maya Brooks", "Stripe"
    role: v.string(),           // "Owner", "Producer", "Client", "System"
    userId: v.optional(v.id("users")),
    text: v.string(),           // after the name: "sent proposal WRNGLR-P-0007"
    where: v.optional(v.string()), // "Harbor Coffee › Proposals"
    link: v.optional(v.string()),  // the page that opens it
    device: v.optional(v.string()), // "Mac · Chrome"
  }).index("by_business_at", ["businessId", "at"]).index("by_at", ["at"]).index("by_business", ["businessId"]),

  // Phase 5e step 2 (Nov 5): Settings › Security. A signed-in browser (one per session): its label ("Mac · Chrome"), and a
  // random key the browser keeps, so a sign-in from a browser not seen before sends email 47 (owner and team).
  // Dec 17 (Fable review M-C; Heston "onward"): one row per sign-in, written as it happens. Its session's first check-in
  // clears it; two minutes on, one still not cleared is told to the owner or team member (Activity line and email 47).
  // A row lasts until its own two-minute check, which removes it.
  silentSignins: defineTable({
    userId: v.id("users"), since: v.number(), page: v.optional(v.boolean()),
    // Set by the first check-in of that sign-in's session (it said which device it is), or once it was told.
    cleared: v.optional(v.boolean()), told: v.optional(v.number()), sessionId: v.optional(v.id("authSessions")),
  }).index("by_user", ["userId"]),
  // MT5 step 1 (Dec 23): Settings › Security's history of sign-ins (lib/signInLog.ts), a login's own, kept 90 days.
  signInLog: defineTable({
    userId: v.id("users"),
    kind: v.union(v.literal("in"), v.literal("wrong"), v.literal("stepWrong"), v.literal("password"), v.literal("email"), v.literal("out")),
    at: v.number(), since: v.number(), // the last and the first of a line's tries (the same for everything else)
    count: v.optional(v.number()),     // wrong tries on this line, or devices signed out at once
    sessionId: v.optional(v.id("authSessions")),
    device: v.optional(v.string()),    // "Mac · Chrome". None: it never said
    isNew: v.optional(v.boolean()),
    step: v.optional(v.union(v.literal("waiting"), v.literal("app"), v.literal("passkey"), v.literal("recovery"))), // its second step, if it owed one
    by: v.optional(v.union(v.literal("you"), v.literal("device"), v.literal("others"), v.literal("pins"), v.literal("reset"))),
    opened: v.optional(v.array(v.object({ businessId: v.id("businesses"), at: v.number() }))), // the businesses it opened as staff, and when
    over: v.optional(v.object({ businessId: v.id("businesses"), kind: v.union(v.literal("mobile"), v.literal("desktop"), v.literal("web")), used: v.number(), allowed: v.number() })), // MT5 step 5: one device more than their plan has room for (lib/deviceLimit.ts; counted, never stopped)
  }).index("by_over", ["over.businessId", "at"]).index("by_user", ["userId", "at"]).index("by_user_kind", ["userId", "kind"]).index("by_session", ["sessionId"]).index("by_at", ["at"]),
  sessionDevices: defineTable({
    userId: v.id("users"),
    sessionId: v.id("authSessions"),
    deviceKey: v.string(),
    label: v.string(),
    firstSeen: v.number(),
    lastSeen: v.number(),
    // Dec 17 (Mac test N7-T3): the iPhone or Mac app's own row. The pages it opens are this device, never new ones.
    app: v.optional(v.boolean()),
  }).index("by_user", ["userId"]).index("by_session", ["sessionId"]),
  // Q2 (Heston, Nov 17): handing a phone over for a release locks that sign-in (this browser's session) until the owner
  // hands it back with Face ID or the phone's passcode (a passkey) or their 4-digit PIN. While locked, nothing of the
  // business answers on that session, in any tab. 5 wrong PINs sign the session out.
  sessionLocks: defineTable({
    sessionId: v.id("authSessions"),
    userId: v.id("users"),
    releaseId: v.id("releases"),
    tries: v.number(),
    challenge: v.optional(v.object({ value: v.string(), at: v.number() })), // a passkey unlock waiting for its answer
    signedOut: v.optional(v.boolean()), // review H1: five wrong PINs ended this session; kept so it never answers again
    signedOutAt: v.optional(v.number()), // second review L1: the sweep counts from here
    at: v.number(),
  }).index("by_session", ["sessionId"]).index("by_user", ["userId"]),
  // The owner's own ways to unlock (a login's, not a business's): a PIN (salted hash) and passkeys on their devices.
  handBack: defineTable({
    userId: v.id("users"),
    pinSalt: v.optional(v.string()),
    pinHash: v.optional(v.string()),
    pinKey: v.optional(v.string()),      // second review L2: which server secret the hash was made with (a short tag)
    passkeys: v.array(v.object({ id: v.string(), publicKey: v.string(), counter: v.number(), transports: v.optional(v.array(v.string())), device: v.string(), at: v.number(), proved: v.optional(v.boolean()) })), // proved: added right after proving who they were, so it counts as a second step (lib/secondStep.ts)
    challenge: v.optional(v.object({ value: v.string(), at: v.number(), step: v.optional(v.boolean()) })), // adding a passkey, waiting for its answer (step: it's to be a second step)
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),
  // Dec 22: a second step this sign-in passed, or is in the middle of (secondStep.ts). One row per sign-in, gone a day later.
  secondSteps: defineTable({
    userId: v.id("users"), sessionId: v.id("authSessions"), // the app's own session, when a page was opened by one
    method: v.optional(v.union(v.literal("passkey"), v.literal("app"), v.literal("recovery"), v.literal("email"))), at: v.optional(v.number()), by: v.optional(v.id("authSessions")), // the last one passed, and in which page or app: the others of that sign-in can't use it
    codeHash: v.optional(v.string()), codeUntil: v.optional(v.number()), sentAt: v.optional(v.number()), tries: v.number(),
    challenge: v.optional(v.object({ value: v.string(), at: v.number() })), // a passkey waiting for its answer
    updatedAt: v.number(),
  }).index("by_session", ["sessionId"]).index("by_user", ["userId"]).index("by_updated", ["updatedAt"]),
  // Two-step sign-in (MF, Dec 22; twoStep.ts): one row per login that set something up. Passkeys are handBack's.
  twoStep: defineTable({
    userId: v.id("users"),
    onAt: v.optional(v.number()),               // they turned it on: every sign-in of theirs is asked
    app: v.optional(v.object({ box: v.string(), at: v.number(), last: v.number() })), // the authenticator's key, locked (lib/secretBox.ts); last: the newest 30-second window used, never taken twice
    pending: v.optional(v.object({ box: v.string(), at: v.number() })),               // one being set up, not proved yet
    codes: v.optional(v.array(v.string())), codesAt: v.optional(v.number()), codesKey: v.optional(v.string()), codesKept: v.optional(v.boolean()), // recovery codes left, as hashes; which secret made them (a tag); they said they kept them
    fails: v.number(), waitUntil: v.optional(v.number()),                             // wrong codes in a row, and the wait after five
    resetDue: v.optional(v.number()), resetHash: v.optional(v.string()), // the admin's reset, a day away; resetHash: the emailed link that stops it
    updatedAt: v.number(),
  }).index("by_user", ["userId"]).index("by_reset", ["resetHash"]),
  // The sign-ins that passed their second step (lib/twoStep.ts owedStep). The app's own session, for the pages it opened.
  stepDoors: defineTable({ userId: v.id("users"), sessionId: v.id("authSessions"), at: v.number() })
    .index("by_session", ["sessionId"]).index("by_user", ["userId"]).index("by_at", ["at"]),
  // A change of sign-in email waiting for its 6-digit code (sent to the new address; 10 minutes; 5 tries).
  emailChanges: defineTable({
    userId: v.id("users"),
    newEmail: v.string(),
    codeHash: v.string(),
    tries: v.number(),
    sentAt: v.number(),
    until: v.number(),
  }).index("by_user", ["userId"]),

  // Delete my account (Dec 16, read-back approved): one row per deletion. While it runs it holds the login and email it
  // is clearing; when it ends only the date, the kind of login and which businesses are left (lib/accountMap.ts).
  // App build N2 (Dec 17): one-time codes that open a portal page inside the iPhone or Mac app already signed in
  // (appHandoff.ts). Only the code's SHA-256 is kept; a spent code ties the web session it started to the app's session.
  appHandoffs: defineTable({
    codeHash: v.string(), userId: v.id("users"), parentSessionId: v.id("authSessions"), childSessionId: v.optional(v.id("authSessions")),
    createdAt: v.number(), expiresAt: v.number(), usedAt: v.optional(v.number()),
  }).index("by_code", ["codeHash"]).index("by_parent", ["parentSessionId"]).index("by_child", ["childSessionId"]).index("by_user", ["userId"]),
  // App build N2 (Dec 17): the apps' devices (appDevices.ts). An iPhone's APNs token gets that login's phone alerts.
  appDevices: defineTable({
    userId: v.id("users"), sessionId: v.id("authSessions"), platform: v.union(v.literal("ios"), v.literal("mac")), token: v.string(), appVersion: v.string(),
    lastSeenAt: v.number(), fails: v.optional(v.number()),
  }).index("by_user", ["userId"]).index("by_token", ["token"]).index("by_session", ["sessionId"]),
  // Dec 23 (Heston: Settings › Downloads keeps track of what you have downloaded): one row per login and app (lib/myApps.ts).
  myApps: defineTable({
    userId: v.id("users"), app: v.union(v.literal("mac"), v.literal("iphone")),
    downloadedAt: v.optional(v.number()), version: v.optional(v.string()), // the last download started (the Mac app)
    openedAt: v.optional(v.number()), openedVersion: v.optional(v.string()), // last seen open, signed in
    alertsAt: v.optional(v.number()), loginAt: v.optional(v.number()), // the Mac app: alerts turned on, WP opens at login (setupTrack.ts)
  }).index("by_user", ["userId"]),
  // Dec 23 (Heston: the setup tracker): one person's setup in one business. What's done is read from the business's own
  // records (setupTrack.ts); here is only what they skipped, when it was all done, and
  // the sign-ins it already opened by itself in (the last ten). `as`: owner, team, client, or the vendor record's id, so a
  // client who becomes a vendor there starts that list fresh.
  setupTracks: defineTable({
    businessId: v.optional(v.id("businesses")), // always set
    userId: v.id("users"), as: v.string(), skipped: v.array(v.string()),
    finishedAt: v.optional(v.number()), walked: v.optional(v.array(v.id("authSessions"))),
  }).index("by_business", ["businessId"]).index("by_user", ["userId", "businessId", "as"]),
  // Apple's push sign-in token, kept for its hour (Apple refuses a new one more often than every 20 minutes).
  apnsTokens: defineTable({ keyId: v.string(), jwt: v.string(), issuedAt: v.number() }).index("by_key", ["keyId"]),
  accountDeletions: defineTable({
    at: v.number(),
    kind: v.union(v.literal("client"), v.literal("vendor"), v.literal("team"), v.literal("owner")),
    businesses: v.array(v.id("businesses")),
    status: v.union(v.literal("running"), v.literal("done"), v.literal("failed")),
    step: v.union(v.literal("scan"), v.literal("bell"), v.literal("finish"), v.literal("done")),
    tableIndex: v.number(),
    cursor: v.union(v.string(), v.null()),
    heartbeat: v.number(),
    attempts: v.number(),
    userId: v.optional(v.id("users")),      // kept when it ends (an opaque id): replay re-applies it after a restore (docs/BACKUPS.md)
    email: v.optional(v.string()),          // cleared once the confirmation email has gone (6 hours at most; 30 days for a stopped run)
    // Dec 17 review fixes: the businesses the login was ever in (ended memberships too; rows found by email are touched only
    // there), its kind in each, its addresses and until when each was theirs, its name (for the business's own side of a
    // conversation), the booked editors' Review links it had, and the run token (a step of an older run stops).
    scope: v.optional(v.array(v.id("businesses"))),
    roles: v.optional(v.array(v.object({ b: v.id("businesses"), kind: v.union(v.literal("client"), v.literal("vendor"), v.literal("team"), v.literal("owner")) }))),
    emails: v.optional(v.array(v.object({ email: v.string(), from: v.optional(v.number()), until: v.number(), held: v.optional(v.boolean()) }))),
    guestKeys: v.optional(v.array(v.string())),  // browsers that used a booked editor's link of theirs
    name: v.optional(v.string()),
    shares: v.optional(v.array(v.id("shares"))),
    run: v.optional(v.string()),
    counts: v.optional(v.record(v.string(), v.number())),
    doneAt: v.optional(v.number()),
    error: v.optional(v.string()),
  }).index("by_status", ["status"]),

  // Phase 5e (Nov 5): who is assigned to a project (Project page › Assigned people). Team members only (D146).
  projectTeam: defineTable({
    businessId: v.optional(v.id("businesses")),
    projectId: v.id("projects"),
    userId: v.id("users"),
    createdAt: v.number(),
  }).index("by_project", ["projectId"]).index("by_user", ["userId"]).index("by_business", ["businessId"]),

  // Channels (Heston, Dec 20 and Dec 22; channels.ts). A person here is one membership (one business, one role), never a
  // bare login or email: someone removed and invited back is a new member and starts with nothing.
  //   project  the business, the client's people who can open the project, and booked crew who were added
  //   team     the owners and the people added; never a client
  //   direct   two people of the team or crew
  //   client   one client person and the business
  channels: defineTable({
    businessId: v.optional(v.id("businesses")),
    kind: v.union(v.literal("project"), v.literal("team"), v.literal("direct"), v.literal("client")),
    projectId: v.optional(v.id("projects")),
    clientMemberId: v.optional(v.id("memberships")),        // client: whose it is
    pair: v.optional(v.string()),                           // direct: the two members' ids, sorted, so there is only one
    name: v.optional(v.string()),                           // team
    makerId: v.optional(v.id("memberships")),               // team: who made it (and so may change it, as an owner may)
    archivedAt: v.optional(v.number()),                     // team; a project's channel is archived while the project is done
    clientFromSeq: v.optional(v.number()),                  // project: its client's people read on from here (set when it moves to another client)
    clientFromAt: v.optional(v.number()),                   // the same moment as a time: a link pinned before it isn't shown to them
    about: v.optional(v.string()),                          // project, team: what it's for, in the words of whoever runs it; everyone in it sees it
    aboutAt: v.optional(v.number()),                        // when that was written: a new client's people don't see one written for the last client
    pinnedAt: v.optional(v.number()),                       // the last address pinned: written here so that pinning and someone joining can't pass each other
    seq: v.number(),                                        // its last message's number; what's unread is counted from it
    lastAt: v.number(), lastText: v.string(), lastName: v.optional(v.string()), lastBy: v.optional(v.id("memberships")), // who wrote it: the list says "You"
    createdAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_business_kind_last", ["businessId", "kind", "lastAt"]).index("by_business_pair", ["businessId", "pair"])
    .index("by_project", ["projectId"]).index("by_client_member", ["clientMemberId"]),
  // Who was added: a team channel's people, a direct message's two, a project channel's crew. The only rows that let
  // anyone in; owners, the project's team and the client's people are worked out on every call instead.
  channelMembers: defineTable({
    businessId: v.optional(v.id("businesses")),
    channelId: v.id("channels"),
    memberId: v.id("memberships"), userId: v.optional(v.id("users")),
    fromSeq: v.number(),                                    // crew on a project channel read from here on, not what came before
    addedAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_channel", ["channelId", "memberId"]).index("by_business_member", ["businessId", "memberId"]),
  channelMessages: defineTable({
    businessId: v.optional(v.id("businesses")),
    channelId: v.id("channels"),
    seq: v.number(),
    memberId: v.id("memberships"), userId: v.optional(v.id("users")), // userId missing: they deleted their account
    role: v.union(v.literal("owner"), v.literal("team"), v.literal("client"), v.literal("vendor")), // as they were when they wrote it
    name: v.string(),
    text: v.string(),
    files: v.array(v.object({ storageId: v.id("_storage"), name: v.string(), size: v.number(), type: v.string(),
      thumb: v.optional(v.id("_storage")), held: v.optional(v.id("_storage")), w: v.optional(v.number()), h: v.optional(v.number()), secs: v.optional(v.number()) })), // a picture's or video's small picture, made by the sender's device (C-181); held: not looked at yet, so not shown
    link: v.optional(v.object({ label: v.string(), path: v.string() })), // a page of the portal; it opens only for who may open that page
    previews: v.optional(v.array(v.object({ url: v.string(), site: v.string(), title: v.string(), text: v.optional(v.string()), image: v.optional(v.id("_storage")) }))), // what a web address in it leads to (linkPreview.ts)
    reactions: v.optional(v.array(v.object({ emoji: v.string(), by: v.array(v.id("memberships")) }))), // C-192: in the order they were first used
    mentions: v.optional(v.array(v.id("memberships"))),
    shared: v.boolean(),                                    // carries a file or a link (the channel's Files list)
    createdAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_channel", ["channelId", "seq"]).index("by_channel_shared", ["channelId", "shared", "seq"])
    .searchIndex("words", { searchField: "text", filterFields: ["businessId", "channelId"] }),
  // C-182: what's pinned to the top of a channel: a message, one of its files, or a web address. A message's pin is only a
  // pointer, so it shows to exactly who can read that message; an address shows to who was here when it was pinned.
  channelPins: defineTable({
    businessId: v.optional(v.id("businesses")),
    channelId: v.id("channels"),
    seq: v.optional(v.number()), file: v.optional(v.number()), // the message, and which of its files
    link: v.optional(v.object({ label: v.string(), url: v.string() })),
    memberId: v.id("memberships"),                          // who pinned it
    createdAt: v.number(),
  }).index("by_business", ["businessId"]).index("by_channel", ["channelId", "createdAt"]),
  // One person's place in one channel: what they've read, their last mention, which alerts they want. Lets nobody in.
  channelReads: defineTable({
    businessId: v.optional(v.id("businesses")),
    channelId: v.id("channels"),
    memberId: v.id("memberships"), userId: v.optional(v.id("users")),
    readSeq: v.number(), readAt: v.number(),
    mentionSeq: v.optional(v.number()),
    alerts: v.optional(v.union(v.literal("all"), v.literal("mentions"), v.literal("none"))), // missing: the usual (channelAlerts.ts hears)
  }).index("by_business", ["businessId"]).index("by_channel", ["channelId", "memberId"]),
});
