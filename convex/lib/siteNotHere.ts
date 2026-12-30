// C-197 (Heston, Dec 28: "the Claude connector should be able to execute every function on the site"). The public functions
// the connector does NOT run, each with why. tests/connectorWhole.test.ts reads every module: a public function that is in
// neither this list nor ACTIONS fails the build, so a new feature can't be forgotten here again.
const THEIRS = "It's a client's, vendor's, guest's or visitor's own page; the owner has their own side of it";
const DEVICE = "It belongs to one person's own sign-in, session, phone or browser (the owner does those)";
const PLATFORM = "It runs the platform or its demo, not a business";
const EXPORT = "Data exports and their links are the owner's, on the site";
const FILE = "It takes a file straight from the browser; site_upload is the connector's way in";
const PAGE = "A page of the site makes this for itself as it opens or draws (nothing for a person to do)";
const TOOL = (name: string) => `The connector has a tool of its own for this: ${name}`;
const SAME = (name: string) => `The same as ${name}`;

const all = (why: string, module: string, names: string) => names.split(" ").map((n) => [`${module}.${n}`, why] as const);

export const NOT_HERE: Record<string, string> = Object.fromEntries([
  // Somebody else's side of the portal
  ...all(THEIRS, "approvals", "approve"),
  ...all(THEIRS, "briefings", "page opened markRead"),
  ...all(THEIRS, "briefs", "forClientProject page save submit"),
  ...all(THEIRS, "callSheets", "forClient forClientProject opened"),
  ...all(THEIRS, "calls", "page refresh book manage verify resendCode release cancel reschedule"),
  ...all(THEIRS, "canvas", "shared sharedSave opened"),
  ...all(THEIRS, "clientOnboard", "state step tour about company logoUploadUrl setLogo askColleague"),
  ...all(THEIRS, "clients", "account"),
  ...all(THEIRS, "creative", "sharedDoc sharedKit"),
  ...all(THEIRS, "delivery", "downloaded forClient clientAnswer makeLink setLink shared"),
  ...all(THEIRS, "deliveryLinks", "unlock opened comments comment"),
  ...all(THEIRS, "documents", "mine signedCopy"),
  ...all(THEIRS, "emails", "myPrefs setMine"),
  ...all(THEIRS, "fileRequests", "forClientProject page start finishDirect"),
  ...all(THEIRS, "footage", "forClientProject keep decline"),
  ...all(THEIRS, "guests", "intro sendCode home sheet opened"),
  ...all(THEIRS, "inbox", "mine unreadCount markRead markAllRead"),
  ...all(THEIRS, "invoicePay", "page mine markViewed start refresh"),
  ...all(THEIRS, "messages", "mine clientThreadPage leadPage clientSend leadSend leadUploadUrl leadRead"),
  ...all(THEIRS, "mktPackets", "shared"),
  ...all(THEIRS, "notifications", "client setClient"),
  ...all(THEIRS, "portal", "waiting"),
  ...all(THEIRS, "projects", "mine forClient"),
  ...all(THEIRS, "proposals", "page markViewed"),
  ...all(THEIRS, "quotes", "page markViewed"),
  ...all(THEIRS, "shares", "coveringVideo open unlock touch mine"),
  ...all(THEIRS, "shoots", "forClientProject confirm"),
  ...all(THEIRS, "signCopies", "page opened"),
  ...all(THEIRS, "subscriptions", "page mine setupStart setupDone"),
  ...all(THEIRS, "team", "joinPage"),
  ...all(THEIRS, "testimonials", "ask send"),
  ...all(THEIRS, "vendorOnboard", "state step tour profile payMethod"),
  ...all(THEIRS, "vendorPayouts", "mine setupLink refreshMine"),
  ...all(THEIRS, "vendorPictures", "shoots list uploadUrl save rename remove"),
  ...all(THEIRS, "vendorPortal", "businesses counts home bookings booking accept decline briefings briefing markRead reviews invoices invoiceForm invoice saveInvoice deleteInvoice settings notifications setNotification saveDetails w9UploadUrl setW9 callSheet callSheets openCallSheet tickShot"),
  ...all(THEIRS, "vendorSun", "views area"),
  ...all(THEIRS, "work", "forClient clientDone forVendor vendorDone"),

  // One person's sign-in or device
  ...all(DEVICE, "accountDeletion", "preview deleteMine"),
  ...all(DEVICE, "appDevices", "registerDevice unregisterDevice"),
  ...all(DEVICE, "appHandoff", "start endPages"),
  ...all(DEVICE, "auth", "signIn signOut isAuthenticated"),
  ...all(DEVICE, "bell", "subscribe here unsubscribe pushKey"),
  ...all(DEVICE, "handBack", "mine setPin removePasskey unlockWithPin signOutHere"),
  ...all(DEVICE, "myApps", "mine opened"),
  ...all(DEVICE, "push", "ensureKey"),
  ...all(DEVICE, "secondStep", "state checkCode sendCode"),
  ...all(DEVICE, "security", "state seenDevice cancelEmailChange changePassword confirmEmailChange signInLocked signOutDevice startEmailChange"),
  ...all(DEVICE, "setup", "state next step hide"),
  ...all(DEVICE, "setupTrack", "progress skip walked finish macDone"),
  ...all(DEVICE, "signInLog", "mine signOutOthers"),
  ...all(DEVICE, "passkeys", "register registerOptions step stepOptions unlock unlockOptions"),
  ...all(DEVICE, "switcher", "accept decline go leave mine"),
  ...all(DEVICE, "twoStep", "confirmApp enter keptCodes mine newCodes removeApp removeKey startApp stopMine stopReset turnOff"),
  ...all(THEIRS, "pausedPapers", "mine signedCopy"),
  ...all(DEVICE, "clients", "canSignUp"),
  ...all(DEVICE, "signup", "page request start startMine"),
  ...all(DEVICE, "users", "me switchSide"),
  ...all(DEVICE, "macDownload", "state invited newest start emailMe"),
  ...all("Coming back from the other company's own sign-in page", "calendar", "finish"),
  ...all("Coming back from the other company's own sign-in page", "social", "finish"),
  ...all("Coming back from the other company's own sign-in page", "zoom", "finish"),
  ...all("Coming back from the other company's own sign-in page", "budgetBank", "finish"),

  // The platform, its demo and its own tests
  ...all(PLATFORM, "appConfig", "versions"),
  ...all(PLATFORM, "demo", "welcome me startOver askInvite ready notices pretendPaid"),
  ...all(PLATFORM, "demoAdmin", "list create extend end"),
  ...all(PLATFORM, "macDownload", "people lookup setMode invite resend remove"),
  ...all(PLATFORM, "phase0", "saveRun listRuns"),
  ...all(PLATFORM, "platform", "limitsUsed otherInvites me overview invite resend revoke pause unpause trust requests answerRequest signupState setSignup plans setPlan"),
  ...all(PLATFORM, "wpBilling", "asks closeAsk"),
  ...all("What the business pays for Wrangler Portal itself: the owner chooses, changes and pays for its plan on the site", "wpBilling", "mine notice askAgency choose manage refresh"),
  ...all(PLATFORM, "r1results", "report"),
  ...all(PLATFORM, "siteWatch", "report finding run setPaused markDone"),
  ...all(PLATFORM, "twoStep", "adminLook adminReset adminStop"),
  ...all("It takes a Todoist key, typed on the page and never kept; keys never go in a chat", "work", "todoistProjects todoistImport"),
  ...all(PLATFORM, "yourData", "safetyExports finalExportLink"),

  // Exports
  ...all(EXPORT, "yourData", "state cancelExport exportLink"),
  ...all(EXPORT, "reports", "logExport"),
  ...all(EXPORT, "budgetTax", "logExport"),

  // Files from the browser
  ...all(FILE, "brandKit", "uploadUrl"), ...all(FILE, "budget", "attachUrl"), ...all(FILE, "business", "logoUploadUrl"), ...all(FILE, "canvas", "uploadUrl"), ...all(FILE, "channels", "uploadUrl"),
  ...all(FILE, "gear", "uploadUrl"), ...all(FILE, "looks", "uploadUrl"), ...all(FILE, "meetings", "attachUrl"), ...all(FILE, "messages", "uploadUrl"), ...all(FILE, "mktFiles", "uploadUrl"), ...all(FILE, "pictures", "uploadUrl"),
  ...all(FILE, "places", "uploadUrl"), ...all(FILE, "posts", "attachUrl"), ...all(FILE, "vendors", "pictureUploadUrl"), ...all(FILE, "work", "attachUrl"), ...all(FILE, "workNotes", "attachUrl"),
  ...all(FILE, "deliveryMedia", "start finishDirect finishPortal pictureUrl"), ...all(FILE, "uploads", "startUpload uploadFinished uploadFailed"), ...all(FILE, "stills", "upload"),
  ...all(FILE, "notes", "voiceUploadUrl discardVoice"), ...all(FILE, "transcribe", "voiceWords"), ...all(FILE, "proposals", "answerUploadUrl addAnswerFile"),
  ...all(FILE, "builder", "uploadUrl checkImage addFont"), ...all(FILE, "sign", "uploadUrl"),
  ...all("The page makes its PDF in the browser first", "creative", "share"),
  ...all("The page makes its PDF in the browser first", "releases", "prepare"),
  ...all("The page makes its PDF in the browser first", "builder", "toSigning"),
  ...all("The page makes its PDF in the browser first", "briefings", "update"),

  // The page's own housekeeping
  ...all(PAGE, "calendar", "calendars"), ...all(PAGE, "callSheets", "ensureStarters"), ...all(PAGE, "canvas", "dropUnused"), ...all(PAGE, "builder", "ensureStarter"), ...all(PAGE, "releases", "templates"),
  ...all(PAGE, "library", "markOpened setPoster reportFrameCount downloadCheck"), ...all(PAGE, "messages", "read"), ...all(PAGE, "pictures", "have"), ...all(PAGE, "player", "log fileFailed"), ...all(PAGE, "posts", "dropboxThumbs"),
  ...all(PAGE, "mktThreads", "preview"), ...all(PAGE, "shotLists", "forBuild"), ...all(PAGE, "siteWatch", "summary"), ...all(PAGE, "sunPlanner", "area"), ...all(PAGE, "views", "beat"), ...all(PAGE, "waveforms", "forVersion"),
  ...all(PAGE, "register", "sheetKey"), ...all(PAGE, "portalKeys", "listKeys"),

  // Named tools of the connector
  ...all(TOOL("get_notes"), "notes", "forVersion"), ...all(TOOL("add_note"), "notes", "create"), ...all(TOOL("move_note"), "notes", "editRange"), ...all(TOOL("mark_notes"), "notes", "setStatus"), ...all(TOOL("reply_to_note"), "notes", "reply"),
  ...all(TOOL("get_transcript"), "transcripts", "forVersion"),
  ...all(TOOL("next_render_name"), "register", "nextName"), ...all(TOOL("register_video"), "register", "newVideo"), ...all(TOOL("add_to_register"), "register", "addToRegister"), ...all(SAME("library.renameVideo"), "register", "setShortTitle"),
  ...all(TOOL("list_documents"), "sign", "list"), ...all(TOOL("get_document"), "sign", "get ownerSignature"), ...all(TOOL("create_document"), "sign", "create"), ...all(TOOL("update_document"), "sign", "saveLayout"), ...all("A draft's PDF is swapped on its page; here, create_document makes a new one from the new PDF", "sign", "replaceFile"), ...all(TOOL("preview_document"), "sign", "preview"),
  ...all(TOOL("get_audit_trail"), "signDone", "downloadAudit"),
  ...all(TOOL("list_drafts"), "builder", "listBuilds"), ...all(TOOL("get_draft"), "builder", "getBuild"), ...all(TOOL("create_draft"), "builder", "createBuild"), ...all(TOOL("update_draft"), "builder", "saveBuild"),
  ...all(TOOL("list_templates"), "builder", "listTemplates"), ...all(TOOL("save_draft_as_template"), "builder", "saveAsTemplate"), ...all(TOOL("import_pdf"), "builder", "importPdf"),

  // The same thing under another name
  ...all(SAME("crm.saveRates"), "setup", "saveRates"), ...all(SAME("library.createClient and clients.invitePerson"), "setup", "firstClient"), ...all(SAME("prefs.set"), "users", "setTools"),

  // Money and tax
  ...all("Subscriptions are the owner's, on the site", "subscriptions", "changePreview"),
  ...all("Tax ID numbers never leave the site and are never set from here", "taxId", "get set fromStripe"),
]);
