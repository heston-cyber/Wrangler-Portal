// C-197 step 4: the last gaps between the site and the connector: projects, clients, Review's own housekeeping, Delivery's
// links, Dropbox, and the pages behind contracts and proposals. What stays off the connector is in siteNotHere.ts, each
// with its reason, and tests/connectorWhole.test.ts fails when a new public function is in neither.
import * as approvals from "../approvals";
import * as bell from "../bell";
import * as builder from "../builder";
import * as business from "../business";
import * as calendarMod from "../calendar";
import * as clientOnboard from "../clientOnboard";
import * as clients from "../clients";
import * as crm from "../crm";
import * as delivery from "../delivery";
import * as deliveryLinks from "../deliveryLinks";
import * as deliveryMedia from "../deliveryMedia";
import * as dropbox from "../dropbox";
import * as gear from "../gear";
import * as homes from "../homes";
import * as inbox from "../inbox";
import * as invoicePay from "../invoicePay";
import * as invoices from "../invoices";
import * as library from "../library";
import * as limits from "../limits";
import * as links from "../links";
import * as notes from "../notes";
import * as payments from "../payments";
import * as portalKeys from "../portalKeys";
import * as products from "../products";
import * as projectItems from "../projectItems";
import * as projects from "../projects";
import * as proposals from "../proposals";
import * as quotes from "../quotes";
import * as register from "../register";
import * as releases from "../releases";
import * as sign from "../sign";
import * as signDone from "../signDone";
import * as signInLog from "../signInLog";
import * as testimonials from "../testimonials";
import * as transcripts from "../transcripts";
import * as twoStep from "../twoStep";
import * as users from "../users";
import * as vendorPayouts from "../vendorPayouts";
import * as vendors from "../vendors";
import * as views from "../views";
import * as wsArchive from "../wsArchive";
import * as yourData from "../yourData";
import * as zoom from "../zoom";
import type { QueryCtx } from "../_generated/server";
import { SITE } from "./site";
import { ask, c, del, get, own, r, type Args, type Entry } from "./siteEntry";

/** The connector is the owner's, on the owner's side: never through somebody's review link. */
const noShare = (a: Args) => (a.share !== undefined ? "Leave share out: the connector looks as the owner." : null);
/** A note the client can see: changing its words changes what they read. */
const sharedNote = async (ctx: QueryCtx, a: Args) => ((await get(ctx, "notes", a.noteId))?.visibility === "shared" ? "The client can see this note, so they see the change." : null);
const onShow = async (ctx: QueryCtx, a: Args) => ((await get(ctx, "deliveries", a.deliveryId))?.state === "published" ? "This delivery is published: the client, and anyone with a link to it, see the change at once." : null);
/** A delivery link opened up further, as a review link is (shareLoosens): turned on, more to see, or for longer. */
const linkLoosens = async (ctx: QueryCtx, a: Args) => {
  const l = await get(ctx, "deliveryLinks", a.linkId);
  if (!l) return null;
  const more = (["on", "downloads", "comments", "details", "versions"] as const).filter((k) => a[k] === true && !l[k]).map((k) => ({ on: "it works again", downloads: "people can download", comments: "people can comment", details: "it shows each file's details", versions: "it shows older versions" })[k]);
  if (a.passcode !== undefined && l.passcodeHash) more.push("its password changes or goes");
  if (l.expiresAt && (a.expiresAt === null || (typeof a.expiresAt === "number" && a.expiresAt > l.expiresAt))) more.push("it stays open longer");
  if (a.watermark === null && l.watermark) more.push("its watermark goes");
  return more.length ? `This opens the link up: ${more.join("; ")}.` : null;
};
const deliveryLink = (x: unknown) => { const t = (x as { token?: unknown } | null)?.token; return typeof t === "string" ? { url: `${SITE()}/dl/${t}` } : x; };
/** Where something goes when it moves decides who sees it. */
const moveShows = async (ctx: QueryCtx, a: Args) => {
  if (a.kind === "shoot") return "The client sees the shoot days on their projects, and a shoot that changes client lets go of the old one's confirmation.";
  const x = a.kind === "task" ? await get(ctx, "tasks", a.id) : null;
  return x && (x.audience === "client" || x.audience === "vendor" || x.vendorId) ? "This task shows in the client's or a vendor's portal." : null;
};
const BLOCKS = "blocks: [{ id, type: \"text\" | \"h\" | \"check\", text, done }], the whole list";

export const REST: Record<string, Entry> = {
  // ---- projects ----
  "projects.setDone": c("projects", projects.setDone, "Mark a project done, or open it again"),
  "projects.setDescription": c("projects", projects.setDescription, "Set the line under a project's title (the team's own)"),
  "projects.setNotes": c("projects", projects.setNotes, `Write a project page's notes (the team's own; ${BLOCKS})`),
  "projects.dropboxFiles": r("projects", projects.dropboxFiles, "The files in a project's Dropbox folder"),
  "projects.deliveryLink": r("projects", projects.deliveryLink, "A download link for one final file (noted as the owner's download)"),
  "projectItems.forProject": r("projects", projectItems.forProject, "Everything filed on a project, by kind"),
  "homes.places": r("projects", homes.places, "Where a kind of thing can be filed: clients, projects, shoots, leads"),
  "homes.projectMove": r("projects", homes.projectMove, "What moving a project to another client would take along or leave"),
  "homes.move": c("projects", homes.move, "File a thing under a client, project, shoot or lead, or take it off (a shoot, or a task the client sees, is an ask). A document already sent stays where it is", { outside: moveShows }),
  "links.forProject": r("projects", links.forProject, "What's linked to a project from elsewhere"),
  "links.candidates": r("projects", links.candidates, "What could be linked to a project"),
  "links.of": r("projects", links.of, "The projects a thing is linked to"),
  "links.link": c("projects", links.link, "Link a thing to a project (it stays where it lives; the team's view only)"),
  "links.unlink": c("projects", links.unlink, "Take a link to a project away"),

  // ---- Review ----
  "library.video": { ...r("projects", library.video, "One video with its versions"), refuse: noShare },
  "library.renameVideo": c("projects", library.renameVideo, "Rename a video, or its short title (used in file names)"),
  "library.setStartTimecode": c("projects", library.setStartTimecode, "Set a version's start timecode (HH:MM:SS:FF)"),
  "library.retryCopy": c("projects", library.retryCopy, "Copy a render from Dropbox again after it failed"),
  "library.downloadLink": { ...r("projects", library.downloadLink, "A download link for a version (noted as the owner's download)"), refuse: noShare },
  "library.clearFinal": c("projects", library.clearFinal, "Take a video's Final badge off"),
  "library.approveFinal": del("projects", library.approveFinal, "Approve one version as final: every OTHER version is deleted for good", "keep is the version's number. The other versions go with their notes, drawings and transcripts. The files in Dropbox stay."),
  "library.deleteVersion": del("projects", library.deleteVersion, "Delete one version of a video, with its notes", "Check delivery.cuts first: a delivery may show it."),
  "library.deleteVideo": del("projects", library.deleteVideo, "Delete a video with every version", "Check delivery.cuts first: a delivery may show it."),
  "library.deleteVideos": del("projects", library.deleteVideos, "Delete several videos with every version", "Check delivery.cuts first: a delivery may show them."),
  "transcripts.retry": c("projects", transcripts.retry, "Transcribe a version again"),
  "views.forVideo": r("projects", views.forVideo, "Who watched a video, when, and how much of it"),
  "approvals.forVideo": { ...r("projects", approvals.forVideo, "Who approved which version of a video"), refuse: noShare },
  "register.list": r("projects", register.list, "The video register: every number, short title and version"),
  "notes.editText": c("projects", notes.editText, "Change the words of a review note (one the client can see is an ask)", { outside: sharedNote, refuse: noShare }),
  "notes.setVisibility": c("projects", notes.setVisibility, "Keep a review note private, or share it with the client (sharing is an ask)", { askWhen: (a) => (a.visibility === "shared" ? "Everyone on the video's review links sees the note." : null) }),
  "notes.setReplyHidden": c("projects", notes.setReplyHidden, "Hide a reply from the client, or show it (showing is an ask)", { askWhen: (a) => (a.hidden === false ? "The client sees the reply, and is emailed it once." : null) }),
  "notes.remove": { ...del("projects", notes.remove, "Delete a review note with its replies"), refuse: noShare },

  // ---- clients ----
  "clients.menu": r("clients", clients.menu, "Every client with its projects, by name"),
  "clients.setAbout": c("clients", clients.setAbout, `Write a client's About (the team's own, never shown to the client; ${BLOCKS})`),
  "library.createClient": c("clients", library.createClient, "Add a client"),
  "library.deleteClient": del("clients", library.deleteClient, "Delete a client with every project and video filed under it", "client and typed are both the client's exact name. Everything under it leaves the portal for good; files in Dropbox stay."),
  "clientOnboard.requests": r("clients", clientOnboard.requests, "People a client asked to add"),
  "clientOnboard.decide": ask("clients", clientOnboard.decide, "Answer a client's request to add someone", "Approved, they join the company and get their portal invite by email."),
  "inbox.forClient": r("clients", inbox.forClient, "A client's Inbox as its people see it, and who has read what"),
  "inbox.noteRecipients": r("clients", inbox.noteRecipients, "Who an Inbox note to a client can go to"),
  "inbox.notes": r("clients", inbox.notes, "Notes to clients, drafts first"),
  "inbox.sent": r("clients", inbox.sent, "Everything sent to clients' Inboxes, and how many read it"),
  "inbox.noteDetail": r("clients", inbox.noteDetail, "One sent note and who has read it"),
  "inbox.saveNote": c("clients", inbox.saveNote, "Write or change a draft Inbox note (nothing is sent; inbox.sendNote sends it)"),
  "inbox.discardNote": del("clients", inbox.discardNote, "Throw away a draft Inbox note"),
  "testimonials.projectsFor": r("clients", testimonials.projectsFor, "A client's projects, for asking for a testimonial (inbox.saveNote with testimonialProjectId)"),

  // ---- crew and gear ----
  "vendors.invoices": r("money", vendors.invoices, "One vendor's invoices"),
  "vendors.setAbout": c("crew", vendors.setAbout, `Write a vendor's About (never shown to the vendor; ${BLOCKS})`),
  "vendors.setPicture": c("crew", vendors.setPicture, "Set a vendor's picture (one site_upload made)"),
  "vendors.removePicture": del("crew", vendors.removePicture, "Delete a vendor's picture"),
  "vendors.w9Link": own("crew", vendors.w9Link, "Open a vendor's W-9", "/vendors"),
  "gear.removePhoto": del("production", gear.removePhoto, "Delete a gear photo"),
  "releases.handOver": own("production", releases.handOver, "Hand over a release to be signed in person", "/production"),

  // ---- delivery ----
  "delivery.assetUrl": { ...r("delivery", delivery.assetUrl, "A link to look at or download one delivered file (use: \"view\" or \"download\")"), refuse: (a) => (a.token !== undefined || a.proof !== undefined ? "Leave token and proof out: the connector looks as the owner." : null) },
  "deliveryMedia.setPicture": c("delivery", deliveryMedia.setPicture, "Set a delivery's cover or logo, or a file's picture (one site_upload made)", { outside: onShow }),
  "deliveryLinks.update": c("delivery", deliveryLinks.update, "Change a delivery link (tightening is direct; opening it up is an ask)", { outside: linkLoosens }),
  "deliveryLinks.create": ask("delivery", deliveryLinks.create, "Make a link to a delivery or one folder, and get its address", "Anyone with the link can see and download what's published there.", { gives: deliveryLink }),
  "deliveryLinks.reply": ask("delivery", deliveryLinks.reply, "Answer a comment on a delivered file", "Whoever opens the link sees it, in the business's name."),
  "deliveryLinks.removeComment": del("delivery", deliveryLinks.removeComment, "Delete a comment on a delivered file"),
  "deliveryLinks.remove": del("delivery", deliveryLinks.remove, "Delete a delivery link and the comments left through it"),

  // ---- money ----
  "invoicePay.ownerLink": { ...c("money", invoicePay.ownerLink, "Get a sent invoice's pay link, for an email the owner will send"), gives: (x) => ({ url: x }) },
  "quotes.draftFrom": c("money", quotes.draftFrom, "Draft a contract, an invoice (deposit or full), or both from a quote (nothing is sent)"),
  "crm.makeContract": c("sales", crm.makeContract, "Draft a contract from an estimate (nothing is sent)"),
  "proposals.startContract": c("sales", proposals.startContract, "Draft a contract from a proposal (nothing is sent)"),
  "proposals.fileUrls": r("sales", proposals.fileUrls, "The files a client added to a proposal's questionnaire"),
  "crm.setLedgerExport": c("sales", crm.setLedgerExport, "Include a project's job ledger in the Google Sheet, or leave it out"),
  "crm.setLedgerExportAll": c("sales", crm.setLedgerExportAll, "Include every job's ledger in the Google Sheet"),
  "products.list": r("money", products.list, "The products clients are billed for"),
  "products.picker": r("money", products.picker, "The active products, for an invoice's or quote's lines"),
  "products.get": r("money", products.get, "One product"),
  "products.save": own("money", products.save, "Make a product or change its price", "/payments/products"),
  "products.setArchived": own("money", products.setArchived, "Archive a product, or bring it back", "/payments/products"),
  "products.sync": own("money", products.sync, "Bring products in from Stripe", "/payments/products"),
  "invoices.checkOutside": own("money", invoices.checkOutside, "Check an invoice's payment with Stripe", "/payments/invoices"),
  "payments.refresh": own("money", payments.refresh, "Check the Stripe account again", "/settings/payments"),
  "vendorPayouts.balance": own("money", vendorPayouts.balance, "See the Stripe balance", "/vendors/payments"),
  "vendorPayouts.checkNow": own("money", vendorPayouts.checkNow, "Check a vendor payment with Stripe", "/vendors/payments"),
  "vendorPayouts.nothingWentOut": own("money", vendorPayouts.nothingWentOut, "Say a vendor payment never went out", "/vendors/payments"),

  // ---- contracts and the builder (the contracts themselves have tools of their own: list_documents, create_draft…) ----
  "builder.getProfile": r("docs", builder.getProfile, "The business's details as contracts show them"),
  "builder.saveProfile": c("docs", builder.saveProfile, "Change the business's details for new contracts"),
  "builder.updateTemplate": c("docs", builder.updateTemplate, "Save a template whole: blocks, fields and style, as builder.getTemplate gives them"),
  "builder.getTemplate": r("docs", builder.getTemplate, "One template with its blocks, fields and style"),
  "builder.duplicateTemplate": c("docs", builder.duplicateTemplate, "Copy a template"),
  "builder.deleteTemplate": del("docs", builder.deleteTemplate, "Delete a template"),
  "builder.deleteBuild": del("docs", builder.deleteBuild, "Delete a draft that hasn't gone to signing"),
  "builder.listClauses": r("docs", builder.listClauses, "Saved clauses"),
  "builder.saveClause": c("docs", builder.saveClause, "Add or change a saved clause (body as builder.listClauses gives it)"),
  "builder.duplicateClause": c("docs", builder.duplicateClause, "Copy a clause"),
  "builder.deleteClause": del("docs", builder.deleteClause, "Delete a clause"),
  "builder.listStyles": r("docs", builder.listStyles, "Saved looks for documents"),
  "builder.saveStyle": c("docs", builder.saveStyle, "Add or change a look (style as builder.listStyles gives it)"),
  "builder.setDefaultStyle": c("docs", builder.setDefaultStyle, "Pick the look new documents start with"),
  "builder.deleteStyle": del("docs", builder.deleteStyle, "Delete a look"),
  "builder.listFonts": r("docs", builder.listFonts, "The fonts documents can use"),
  "builder.ensureGoogleFont": c("docs", builder.ensureGoogleFont, "Add a Google font for documents"),
  "builder.deleteFont": del("docs", builder.deleteFont, "Delete an added font"),
  "builder.fileUrls": r("docs", builder.fileUrls, "Links to the logo or pictures a look uses"),
  "sign.revise": c("docs", sign.revise, "Start a new version of an approved or cancelled document (the owner approves it again)"),
  "sign.setHidden": c("docs", sign.setHidden, "Take a document off the Contracts list, or put it back (its record is kept)"),
  "sign.remove": del("docs", sign.remove, "Delete a document that was never sent"),
  "sign.approve": own("docs", sign.approve, "Approve a contract", "/sign"),
  "sign.send": own("docs", sign.send, "Sign and send a contract, or make its links without emailing", "/sign"),
  "sign.resend": own("docs", sign.resend, "Send a signer a reminder", "/sign"),
  "sign.voidDocument": own("docs", sign.voidDocument, "Cancel a contract that's out for signature", "/sign"),
  "sign.extendExpiry": own("docs", sign.extendExpiry, "Give signers more time", "/sign"),
  "sign.adoptSignature": own("docs", sign.adoptSignature, "Set the owner's signature", "/sign/signature"),
  "signDone.retry": own("docs", signDone.retry, "Run a signed contract's last steps again (its copies are emailed)", "/sign"),

  // ---- settings ----
  "business.setLogo": c("settings", business.setLogo, "Set the business's logo (one site_upload made, under 1 MB; which: \"light\" is the one for emails and PDFs), or take it off with null"),
  "users.setName": c("settings", users.setName, "Change the owner's name as notes and messages show it"),
  "bell.phoneAllOff": c("settings", bell.phoneAllOff, "Turn every phone alert off (the bell keeps showing them)"),
  "limits.mine": r("settings", limits.mine, "A new business's daily limits, and what's used"),
  "signInLog.team": r("settings", signInLog.team, "When the team signed in, and on what"),
  "dropbox.status": r("settings", dropbox.status, "Dropbox: connected or not, recent files, folders out of step, moves waiting for an answer"),
  "dropbox.flagged": r("settings", dropbox.flagged, "Renders whose names need fixing"),
  "dropbox.setTwoWay": c("settings", dropbox.setTwoWay, "Let Dropbox folders follow the portal, or not"),
  "dropbox.makeFolders": c("settings", dropbox.makeFolders, "Make a Dropbox folder for every video without one"),
  "dropbox.retryFolder": c("settings", dropbox.retryFolder, "Try a Dropbox folder that's out of step again"),
  "dropbox.answerMove": c("settings", dropbox.answerMove, "Answer a move someone made in Dropbox (yes, which moves it on the portal too, is an ask)", { askWhen: (a) => (a.yes === true ? "It moves on the portal too: the new client's people can see it, and the old client's links to it stop working." : null) }),
  "dropbox.retryFlagged": ask("settings", dropbox.retryFlagged, "Try a flagged render again", "Once it's in, anyone the video is shared with is told a new cut is up."),
  "dropbox.registerFlagged": ask("settings", dropbox.registerFlagged, "Register a flagged render as a new video, or as a video's next version, and bring it in", "Once it's in, anyone the video or its project is shared with is told a new cut is up."),
  "dropbox.syncNow": c("settings", dropbox.syncNow, "Look in Dropbox for new renders now"),
  "dropbox.authUrl": own("settings", dropbox.authUrl, "Connect Dropbox", "/settings/dropbox"),
  "dropbox.disconnect": own("settings", dropbox.disconnect, "Disconnect Dropbox", "/settings/dropbox"),
  "wsArchive.status": r("settings", wsArchive.status, "Whether signed contracts are being archived to Dropbox"),
  "wsArchive.authUrl": own("settings", wsArchive.authUrl, "Connect the contracts archive", "/settings/dropbox"),
  "wsArchive.disconnect": own("settings", wsArchive.disconnect, "Disconnect the contracts archive", "/settings/dropbox"),
  "calendar.authUrl": own("settings", calendarMod.authUrl, "Connect Google Calendar", "/settings/calendar"),
  "calendar.disconnect": own("settings", calendarMod.disconnect, "Disconnect Google Calendar", "/settings/calendar"),
  "zoom.settings": r("settings", zoom.settings, "Whether Zoom is connected"),
  "zoom.authUrl": own("settings", zoom.authUrl, "Connect Zoom", "/settings/calendar"),
  "zoom.disconnect": own("settings", zoom.disconnect, "Disconnect Zoom", "/settings/calendar"),
  "register.makeSheetKey": own("settings", register.makeSheetKey, "Make the Google Sheet's key", "/settings/sheet"),
  "register.removeSheetKey": own("settings", register.removeSheetKey, "Remove the Google Sheet's key", "/settings/sheet"),
  "portalKeys.createKey": own("settings", portalKeys.createKey, "Make a connector key", "/settings/connectors"),
  "portalKeys.revokeKey": own("settings", portalKeys.revokeKey, "Turn a connector key off", "/settings/connectors"),
  "twoStep.resetMember": own("settings", twoStep.resetMember, "Reset a teammate's two-step sign-in", "/settings/team"),
  "yourData.requestExport": own("settings", yourData.requestExport, "Export the business's data", "/settings/your-data"),
  "yourData.scheduleDeletion": own("settings", yourData.scheduleDeletion, "Delete the business", "/settings/your-data"),
  "yourData.cancelDeletion": own("settings", yourData.cancelDeletion, "Stop the business's deletion", "/settings/your-data"),
};
