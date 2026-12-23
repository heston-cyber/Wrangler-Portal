// The shared fixtures of the access matrix (moved here from access.test.ts in Phase 0.5d step 3, so the
// two-business isolation test can run the very same function list and arguments).
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Each file loads once and is handed over at once after that. In vitest 5 every load takes real time, which would put
 *  mt3Steps' business switches (counted in promise steps) all before an action's first step instead of between its steps. */
const once = <V>(load: () => Promise<V>) => { let got: Promise<V> | undefined; return () => (got ??= load()); };
export const modules = Object.fromEntries(Object.entries(import.meta.glob("../convex/**/*.ts")).map(([path, load]) => [path, once(load)]));

export type Ids = { portalKeyId: Id<"portalKeys">; pendingId: Id<"pendingActions">; requestId: Id<"wsRequests">; buildId: Id<"wsBuilds">; templateId: Id<"wsTemplates">; clauseId: Id<"wsClauses">; styleId: Id<"wsStyles">; docId: Id<"wsDocuments">; wsVersionId: Id<"wsVersions">; projectId: Id<"projects">; videoId: Id<"videos">; shareId: Id<"shares">; replyId: Id<"replies">; versionId: Id<"versions">; noteId: Id<"notes">; fileId: Id<"dropFiles">; inviteId: Id<"invites">; keyId: Id<"connectorKeys">; storageId: Id<"_storage">; clientRecId: Id<"clients">; personId: Id<"clientPeople">; inboxItemId: Id<"inboxItems">; inboxNoteId: Id<"inboxNotes">; deliveryFileId: Id<"deliveryFiles">; invoiceId: Id<"invoices">; planId: Id<"plans">; productId: Id<"products">; subscriptionId: Id<"subscriptions">; dealId: Id<"deals">; followUpId: Id<"followUps">; estimateId: Id<"estimates">; entryId: Id<"ledgerEntries">; quoteId: Id<"quotes">; proposalId: Id<"proposals">; offerPersonId: Id<"offerRecipients">; vendorId: Id<"vendors">; bookingId: Id<"vendorBookings">; briefingId: Id<"briefings">; businessId: Id<"businesses">; vendorInvoiceId: Id<"vendorInvoices">; shootId: Id<"shoots">; fileRequestId: Id<"fileRequests">; fileUploadId: Id<"fileUploads">; briefId: Id<"briefs">; testimonialId: Id<"testimonials">; callSheetId: Id<"callSheets">; calendarEventId: Id<"calendarEvents">; gearId: Id<"gear">; callId: Id<"calls">; callToken: string; threadId: Id<"msgThreads">; guestToken: string; guestInvitedSub: string; teamInviteId: Id<"teamInvites">; teamMemberId: Id<"memberships">; bellItemId: Id<"bellItems">; dataExportId: Id<"dataExports">; deletionId: Id<"businessDeletions">; shotListId: Id<"shotLists">; shotSetupId: Id<"shotSetups">; shotId: Id<"shots">; channelId: Id<"channels">; channelPinId: Id<"channelPins">; vendorMemberId: Id<"memberships">; producerSub: string; editorSub: string; bookkeeperSub: string };

/** What's on Sun Planner's map in a saved view (C-168). */
export const SUN_VIEW = {
  lat: 35.4676, lng: -97.5164, up: 0, about: "Matrix corner", middle: { lat: 35.468, lng: -97.515742 }, date: "2030-01-02", minute: 990,
  camera: { x: 2, y: -14, dist: 270, az: 296, tilt: 54 }, layers: { look: "streets" as const, detailed: true, trees: true, seasons: true, path: true, beam: true, hold: true },
};

// Minimal valid arguments for each function, so the access check (not argument validation) is what refuses.
export function argsFor(ids: Ids): Record<string, Record<string, unknown>> {
  return {
    "activity.feed": {},
    "clients.invite": { email: "x@example.com" }, "clients.canSignUp": { email: "x@example.com" }, "clients.revokeInvite": { inviteId: ids.inviteId }, "clients.listInvites": {}, "clients.account": {},
    "dropbox.status": {}, "dropbox.flagged": {}, "dropbox.retryFlagged": { fileId: ids.fileId }, "dropbox.registerFlagged": { fileId: ids.fileId }, "dropbox.authUrl": {}, "dropbox.disconnect": {}, "dropbox.syncNow": {},
    // Dec 9 (two-way Dropbox): try a folder again, answer a move made in Dropbox (the owner only), move a video.
    "dropbox.setTwoWay": { on: false }, "dropbox.makeFolders": {}, "dropbox.retryFolder": { kind: "video", id: ids.videoId }, "dropbox.answerMove": { kind: "video", id: ids.videoId, yes: false }, "library.moveVideo": { videoId: ids.videoId, projectId: ids.projectId },
    "library.projectNames": {}, "library.overview": {}, "library.createClient": { name: "X" }, "library.renameClient": { clientId: ids.clientRecId, name: "Renamed Co" },"library.markOpened": { videoId: ids.videoId },
    "library.renameProject": { projectId: ids.projectId, name: "X" }, "library.setVersionDescription": { versionId: ids.versionId, description: "x" },
    "library.createProject": { name: "X" }, "library.createVideo": { projectId: ids.projectId, title: "X" }, "library.renameVideo": { videoId: ids.videoId, title: "X" },
    "library.video": { videoId: ids.videoId }, "library.downloadCheck": { versionId: ids.versionId }, "library.downloadLink": { versionId: ids.versionId }, "library.setStartTimecode": { versionId: ids.versionId, startTimecode: "01:00:00:00" },
    "library.reportFrameCount": { versionId: ids.versionId, frameCount: 10 }, "library.retryCopy": { versionId: ids.versionId }, "library.deleteVersion": { versionId: ids.versionId }, "library.deleteProject": { projectId: ids.projectId }, "library.setPoster": { versionId: ids.versionId, url: "https://wrangler-review-stills.b-cdn.net/stills/2026/10/a.jpg" }, "views.forVideo": { videoId: ids.videoId }, "views.beat": { versionId: ids.versionId, session: "abcdefgh12345678", watchedSec: 1, posSec: 1, lengthSec: 10 }, "library.deleteVideo": { videoId: ids.videoId }, "library.deleteVideos": { videoIds: [ids.videoId] },
    "library.deleteClient": { client: "X", typed: "X" }, "library.approveFinal": { videoId: ids.videoId, keep: 1 }, "library.clearFinal": { videoId: ids.videoId },
    "notes.forVersion": { versionId: ids.versionId }, "notes.create": { versionId: ids.versionId, kind: "general", text: "x" }, "notes.editText": { noteId: ids.noteId, text: "y" }, "notes.editRange": { noteId: ids.noteId, inFrame: 1 },
    "notes.setStatus": { noteId: ids.noteId, status: "done" }, "notes.setVisibility": { noteId: ids.noteId, visibility: "shared" }, "notes.setReplyHidden": { replyId: ids.replyId, hidden: false }, "notes.remove": { noteId: ids.noteId }, "notes.reply": { noteId: ids.noteId, text: "r" },
    "notes.voiceUploadUrl": {}, "notes.discardVoice": { storageId: ids.storageId },
    "phase0.saveRun": { label: "l", device: "d", browser: "b", source: "s", engine: "e", pass: true, userAgent: "ua", results: {}, misses: [] }, "phase0.listRuns": {},
    "player.log": { versionId: ids.versionId, kind: "error" }, "player.fileFailed": { versionId: ids.versionId },
    "prefs.mine": {}, "prefs.set": { key: "details", value: [] },
    "r1results.report": { k: "wrong", device: "d", rows: "r" },
    "shares.create": { target: { kind: "video", videoId: ids.videoId }, access: "view", who: "link", allVersions: true, downloads: false, emailNewVersions: false },
    "shares.update": { shareId: ids.shareId, access: "comment" }, "shares.setOff": { shareId: ids.shareId, off: true }, "shares.remove": { shareId: ids.shareId },
    "shares.addMember": { shareId: ids.shareId, email: "x@example.com" }, "shares.removeMember": { shareId: ids.shareId, email: "x@example.com" }, "shares.resendInvite": { shareId: ids.shareId, email: "x@example.com" },
    "shares.list": {}, "shares.forTarget": { target: { kind: "video", videoId: ids.videoId } }, "shares.coveringVideo": { videoId: ids.videoId }, "shares.activity": { shareId: ids.shareId },
    "shares.open": { token: "nope" }, "shares.touch": { token: "nope", kind: "opened" }, "shares.unlock": { token: "nope", passcode: "x" }, "shares.mine": {},
    "register.list": {}, "register.nextName": { videoId: ids.videoId }, "register.newVideo": { title: "X", shortTitle: "X", projectName: "P" }, "register.setShortTitle": { videoId: ids.videoId, shortTitle: "X" },
    "register.addToRegister": { videoId: ids.videoId, shortTitle: "X" }, "register.makeSheetKey": {}, "register.sheetKey": {}, "register.removeSheetKey": {},
    "stills.upload": { dataBase64: "AA==", contentType: "image/jpeg" },
    "transcribe.voiceWords": { storageId: ids.storageId, mime: "audio/webm" },
    "transcripts.retry": { versionId: ids.versionId }, "transcripts.forVersion": { versionId: ids.versionId },
    "uploads.startUpload": { videoId: ids.videoId, fileName: "a.mp4", fileSize: 1 }, "uploads.uploadFinished": { versionId: ids.versionId }, "uploads.uploadFailed": { versionId: ids.versionId, error: "x" },
    "users.me": {}, "users.setName": { name: "N" },
    // App build N2 (Dec 17): the iPhone and Mac apps' page hand-off (appHandoff.test.ts).
    "appHandoff.start": {}, "appHandoff.endPages": {},
    "appConfig.versions": {},
    "appDevices.registerDevice": { platform: "ios", token: "a".repeat(64), appVersion: "1.0" }, "appDevices.unregisterDevice": { token: "a".repeat(64) },
    "waveforms.forVersion": { versionId: ids.versionId },
    "sign.list": {}, "sign.get": { documentId: ids.docId }, "sign.ownerSignature": {}, "sign.uploadUrl": {},
    "sign.create": { storageId: ids.storageId, fileName: "a.pdf" }, "sign.replaceFile": { documentId: ids.docId, storageId: ids.storageId, fileName: "a.pdf" },
    "sign.saveLayout": { versionId: ids.wsVersionId, title: "T", signers: [], boxes: [], signingOrder: "any", payment: null },
    "sign.approve": { versionId: ids.wsVersionId }, "sign.revise": { documentId: ids.docId }, "sign.remove": { documentId: ids.docId },
    "sign.adoptSignature": { name: "N", title: "T", method: "typed", signatureStorageId: ids.storageId, initialsStorageId: ids.storageId },
    "sign.preview": { versionId: ids.wsVersionId },
    "sign.send": { versionId: ids.wsVersionId }, "sign.voidDocument": { documentId: ids.docId }, "sign.resend": { documentId: ids.docId, signerKey: "client" },
    "sign.extendExpiry": { documentId: ids.docId, days: 7 },
    "sign.requestsFor": { documentId: ids.docId }, "sign.setHidden": { documentId: ids.docId, hidden: true }, "sign.pendingRequests": {}, "sign.decideRequest": { requestId: ids.requestId, confirm: false },
    "signDone.retry": { documentId: ids.docId, step: "copies" }, "signDone.downloadAudit": { documentId: ids.docId },
    "wsArchive.status": {}, "wsArchive.authUrl": {}, "wsArchive.disconnect": {},
    "builder.getProfile": {}, "builder.saveProfile": { business: { name: "", legalName: "", contact: "", title: "", email: "", phone: "", address: "" } },
    "builder.listBuilds": {}, "builder.getBuild": { buildId: ids.buildId }, "builder.createBuild": {}, "builder.saveBuild": { buildId: ids.buildId, title: "T", blocks: [], fields: {}, signers: [], style: {} },
    "builder.deleteBuild": { buildId: ids.buildId }, "builder.toSigning": { buildId: ids.buildId, storageId: ids.storageId },
    "builder.listTemplates": {}, "builder.getTemplate": { templateId: ids.templateId }, "builder.saveAsTemplate": { name: "N", title: "T", blocks: [], fields: {}, signers: [], style: {} },
    "builder.updateTemplate": { templateId: ids.templateId, name: "N", blocks: [], fields: {}, style: {} }, "builder.duplicateTemplate": { templateId: ids.templateId }, "builder.deleteTemplate": { templateId: ids.templateId }, "builder.ensureStarter": {},
    "builder.listClauses": {}, "builder.saveClause": { title: "C", body: {}, initials: false }, "builder.duplicateClause": { clauseId: ids.clauseId }, "builder.deleteClause": { clauseId: ids.clauseId },
    "builder.listStyles": {}, "builder.saveStyle": { name: "S", style: {} }, "builder.setDefaultStyle": { styleId: ids.styleId }, "builder.deleteStyle": { styleId: ids.styleId },
    "builder.uploadUrl": {}, "builder.fileUrls": { ids: [ids.storageId] }, "builder.checkImage": { storageId: ids.storageId },
    "builder.listFonts": {}, "builder.addFont": { storageId: ids.storageId, family: "F", weight: 400, italic: false, fileName: "f.ttf", source: "upload" }, "builder.deleteFont": { family: "F" }, "builder.ensureGoogleFont": { family: "Lora" }, "builder.importPdf": { storageId: ids.storageId },
    // Phase 1 (Oct 29)
    "inbox.mine": {}, "inbox.unreadCount": {}, "inbox.markRead": { itemId: ids.inboxItemId }, "inbox.markAllRead": {},
    "inbox.forClient": { clientId: ids.clientRecId }, "inbox.noteRecipients": { clientId: ids.clientRecId }, "inbox.notes": {},
    "inbox.saveNote": { clientId: ids.clientRecId, title: "T", text: "x" }, "inbox.sendNote": { noteId: ids.inboxNoteId }, "inbox.noteDetail": { noteId: ids.inboxNoteId }, "inbox.sent": {}, "inbox.discardNote": { noteId: ids.inboxNoteId },
    "clients.people": { clientId: ids.clientRecId }, "clients.addPerson": { clientId: ids.clientRecId, email: "p@example.com", role: "contact" },
    "clients.updatePerson": { personId: ids.personId, role: "signer" }, "clients.removePerson": { personId: ids.personId }, "clients.invitePerson": { personId: ids.personId },
    "clients.page": { clientId: ids.clientRecId }, "clients.directory": {}, "clients.menu": {},
    "documents.mine": {}, "portal.waiting": {}, "emails.myPrefs": {}, "emails.setMine": { on: true }, "notifications.owner": {}, "notifications.setOwner": { key: "client_paid", on: true },
    "notifications.client": {}, "notifications.setClient": { key: "versions", on: true }, "vendorPortal.notifications": {}, "vendorPortal.setNotification": { businessId: ids.businessId, key: "bookings", on: true }, "documents.signedCopy": { documentId: ids.docId },
    "business.settings": {}, "business.updateSettings": { accent: "#112233" }, "business.logoUploadUrl": {}, "business.setLogo": { storageId: null }, "business.brand": {},
    "activity.recent": {}, "home.needs": {},
    "approvals.approve": { versionId: ids.versionId }, "approvals.forVideo": { videoId: ids.videoId },
    // Phase 2 Part A (Oct 29)
    "clients.setSettings": { clientId: ids.clientRecId, rounds: 3 },
    "clients.setBilling": { clientId: ids.clientRecId, phone: "(405) 555-0100" },
    "clients.setAbout": { clientId: ids.clientRecId, blocks: [] },
    "projects.page": { projectId: ids.projectId }, "projects.setStage": { projectId: ids.projectId, stage: "polish", post: false }, "projects.setDone": { projectId: ids.projectId, done: false }, "projects.setNextStep": { projectId: ids.projectId, text: "x" }, "projects.setDescription": { projectId: ids.projectId, text: "x" }, "projects.setNotes": { projectId: ids.projectId, blocks: [] }, "projectItems.forProject": { projectId: ids.projectId },
    "projects.setKeyDates": { projectId: ids.projectId, dates: [] }, "projects.setRounds": { projectId: ids.projectId, rounds: 2 }, "projects.nextRound": { videoId: ids.videoId },
    "projects.addDeliveryFile": { projectId: ids.projectId, file: { kind: "version", versionId: ids.versionId } }, "projects.removeDeliveryFile": { fileId: ids.deliveryFileId },
    "projects.setDelivery": { projectId: ids.projectId, unlocked: false }, "projects.dropboxFiles": { projectId: ids.projectId },
    "projects.mine": {}, "projects.forClient": { projectId: ids.projectId }, "projects.deliveryLink": { fileId: ids.deliveryFileId },
    "payments.settings": {}, "payments.connect": {}, "payments.refresh": {}, "payments.disconnect": {},
    "invoices.list": {}, "invoices.overview": {}, "invoices.finalOptions": { projectId: ids.projectId }, "invoices.draftFinal": { projectId: ids.projectId, documentId: ids.docId }, "invoices.forProject": { projectId: ids.projectId }, "invoices.get": { invoiceId: ids.invoiceId }, "invoices.options": {},
    "pastInvoices.list": { clientId: ids.clientRecId }, "pastInvoices.save": { clientId: ids.clientRecId, title: "Payment 2", issuedOn: "2026-09-14", totalCents: 515000, paidCents: 515000, paidOn: "2026-09-30", method: "check" }, "pastInvoices.remove": { id: "nope" },
    "invoices.saveDraft": { kind: "other", title: "T", billTo: { name: "A", email: "a@b.co" }, lines: [], dueDate: "2030-01-01" }, "invoices.deleteDraft": { invoiceId: ids.invoiceId },
    "subscriptions.start": { clientId: ids.clientRecId, planId: ids.planId, billTo: { name: "A", email: "a@b.co" }, startDate: "2030-01-01", firstInvoice: "now", postInbox: false },
    "subscriptions.list": {}, "subscriptions.get": { subscriptionId: "nope" }, "subscriptions.page": { token: "nope-nope-nope-nope" }, "subscriptions.mine": {},
    "subscriptions.setupStart": { token: "nope-nope-nope-nope" }, "subscriptions.setupDone": { token: "nope-nope-nope-nope", setupIntentId: "seti_x" },
    "subscriptions.changePreview": { subscriptionId: ids.subscriptionId, planId: ids.planId }, "subscriptions.changePlan": { subscriptionId: ids.subscriptionId, planId: ids.planId },
    "subscriptions.pause": { subscriptionId: ids.subscriptionId }, "subscriptions.resume": { subscriptionId: ids.subscriptionId }, "subscriptions.cancel": { subscriptionId: ids.subscriptionId, when: "now" },
    "subscriptions.setFailRule": { rule: "cancel" }, "subscriptions.setClientFailRule": { clientId: ids.clientRecId, rule: "cancel" }, "subscriptions.failRules": {},
    "quotes.list": {}, "quotes.get": { quoteId: "nope" }, "quotes.options": {}, "quotes.save": { who: { name: "M", email: "m@x.example" }, title: "T", lines: [], deposit: { kind: "percent", value: 25 } },
    "quotes.deleteDraft": { quoteId: ids.quoteId }, "quotes.send": { quoteId: ids.quoteId }, "quotes.voidQuote": { quoteId: ids.quoteId }, "quotes.answerMove": { quoteId: ids.quoteId, yes: false },
    "quotes.later": { quoteId: ids.quoteId, what: "seen" }, "quotes.draftFrom": { quoteId: ids.quoteId, contract: true },
    "quotes.page": { token: "x".repeat(24) }, "quotes.markViewed": { token: "x".repeat(24) },
    "quotes.stopLink": { quoteId: ids.quoteId, personId: ids.offerPersonId }, "quotes.newLink": { quoteId: ids.quoteId }, // D149
    "proposals.stopLink": { proposalId: ids.proposalId, personId: ids.offerPersonId }, "proposals.newLink": { proposalId: ids.proposalId }, "proposals.setLinkExpiry": { proposalId: ids.proposalId, days: 7 },
    "proposals.list": {}, "proposals.get": { proposalId: "nope" }, "proposals.create": {}, "proposals.copy": { proposalId: ids.proposalId }, "proposals.deleteDraft": { proposalId: ids.proposalId },
    "proposals.templates": {}, "proposals.newTemplate": {}, "proposals.send": { proposalId: ids.proposalId }, "proposals.withdraw": { proposalId: ids.proposalId },
    "proposals.later": { proposalId: ids.proposalId, what: "seen" }, "proposals.startContract": { proposalId: ids.proposalId },
    "proposals.page": { token: "x".repeat(24) }, "proposals.markViewed": { token: "x".repeat(24) },
    "proposals.questionnaire": {}, "proposals.saveQuestionnaire": { questionnaire: {} }, "proposals.resetQuestionnaire": {}, "proposals.startQuestionnaire": {},
    "proposals.saveAnswers": { proposalId: ids.proposalId, answers: {} }, "proposals.answerUploadUrl": {}, "proposals.addAnswerFile": { proposalId: ids.proposalId, storageId: ids.storageId, name: "f" },
    "proposals.fileUrls": { proposalId: ids.proposalId }, "proposals.finish": { proposalId: ids.proposalId, how: "self" }, "proposals.fillInstead": { proposalId: ids.proposalId },
    "proposals.dismissDrafted": { proposalId: ids.proposalId }, "proposals.forCompany": { clientId: ids.clientRecId },
    "vendors.list": {}, "vendors.get": { vendorId: "nope" }, "vendors.add": { name: "V", email: "v@x.example", roles: [], rates: [], invite: false },
    "vendors.update": { vendorId: ids.vendorId, name: "V", email: "v@x.example", roles: [], rates: [] }, "vendors.archive": { vendorId: ids.vendorId, archived: true },
    "vendors.pictureUploadUrl": { vendorId: ids.vendorId }, "vendors.setPicture": { vendorId: ids.vendorId, storageId: ids.storageId }, "vendors.removePicture": { vendorId: ids.vendorId }, "vendors.setAbout": { vendorId: ids.vendorId, blocks: [] },
    "bookings.form": {}, "bookings.list": {}, "bookings.forProject": { projectId: "nope" }, "bookings.forVendor": { vendorId: "nope" }, "bookings.get": { bookingId: "nope" },
    "bookings.create": { vendorId: ids.vendorId, projectId: ids.projectId, role: "Shooter", start: "2030-01-01", end: "2030-01-02", cents: 100000, unit: "day" }, "bookings.cancel": { bookingId: ids.bookingId },
    "briefings.templates": {}, "briefings.list": {}, "briefings.forVendor": { vendorId: "nope" }, "briefings.get": { briefingId: "nope" }, "briefings.create": { bookingId: ids.bookingId },
    "briefings.deleteDraft": { briefingId: ids.briefingId }, "briefings.copy": { briefingId: ids.briefingId },
    // D147 (Nov 4): briefings sent freely: Send to, Share (email 58 and Copy link), the link switch, and the no-login page
    "briefings.setDetails": { briefingId: ids.briefingId, projectId: null, sendTo: [{ email: "pat@example.com" }] }, "briefings.setLinkOff": { briefingId: ids.briefingId, off: true }, "briefings.setLinkExpiry": { briefingId: ids.briefingId, days: 7 },
    "briefings.share": { briefingId: ids.briefingId, to: [{ email: "pat@example.com" }], copyLink: true },
    "briefings.update": { briefingId: ids.briefingId, storageId: ids.storageId, notify: false },
    "briefings.page": { token: "nope-nope-nope-nope" }, "briefings.opened": { token: "nope-nope-nope-nope" }, "briefings.markRead": { token: "nope-nope-nope-nope" }, "signCopies.page": { token: "nope-nope-nope-nope" }, "signCopies.opened": { token: "nope-nope-nope-nope" },
    "vendors.invite": { vendorId: ids.vendorId },
    "vendorPortal.businesses": {}, "vendorPortal.counts": { businessId: ids.businessId }, "vendorPortal.home": {}, "vendorPortal.bookings": {}, "vendorPortal.booking": { bookingId: "nope" },
    "vendorPortal.accept": { bookingId: ids.bookingId }, "vendorPortal.decline": { bookingId: ids.bookingId, reason: "Too far" }, "vendorPortal.briefings": {},
    "vendorPortal.briefing": { briefingId: "nope" }, "vendorPortal.markRead": { briefingId: ids.briefingId },
    "vendorPortal.reviews": {}, "vendorPortal.invoices": {}, "vendorPortal.invoiceForm": {}, "vendorPortal.invoice": { invoiceId: "nope" },
    "vendorPortal.saveInvoice": { bookingId: ids.bookingId, mode: "hours", hours: [], lines: [], send: false }, "vendorPortal.deleteInvoice": { invoiceId: ids.vendorInvoiceId },
    "vendorPortal.settings": {}, "vendorPortal.saveDetails": { businessId: ids.businessId, name: "V" }, "vendorPortal.w9UploadUrl": { businessId: ids.businessId },
    "vendorPortal.setW9": { businessId: ids.businessId, storageId: ids.storageId, name: "w9.pdf" }, "vendors.invoices": { vendorId: "nope" }, "vendors.w9Link": { vendorId: ids.vendorId },
    "vendorPayments.list": {}, "vendorPayments.totals1099": {}, "vendorPayments.get": { invoiceId: "nope" }, "vendorPayments.approve": { invoiceId: ids.vendorInvoiceId },
    "vendorPayments.decline": { invoiceId: ids.vendorInvoiceId, reason: "No" }, "vendorPayments.markPaid": { invoiceId: ids.vendorInvoiceId, paidOn: "2026-01-02", method: "ACH" },
    "calendar.settings": {}, "calendar.authUrl": {}, "calendar.calendars": {}, "calendar.save": { calendarId: "x", calendarName: "x", inviteVendors: false, inviteClient: false }, "calendar.disconnect": {}, "calendar.finish": { code: "c", state: "s" },
    "zoom.settings": {}, "zoom.authUrl": {}, "zoom.disconnect": {}, "zoom.finish": { code: "c", state: "s" }, // C-047 (Dec 19)
    // C-058 (Dec 19): the calendars manager (added Google and Apple accounts)
    "calendarAccounts.list": {}, "calendarAccounts.addGoogle": {}, "calendarAccounts.addApple": { appleId: "pat@x.example", appPassword: "abcd-efgh-ijkl-mnop" },
    "calendarAccounts.setCalendar": { calendarId: "acct:nope:cal", on: false }, "calendarAccounts.setRemoved": { calendarId: "acct:nope:cal", removed: true }, "calendarAccounts.setShare": { accountId: "nope", team: true }, "calendarAccounts.remove": { accountId: "nope" },
    // C-057 (Dec 19): a project's board (boards.ts)
    "boards.get": { projectId: ids.projectId }, "boards.item": { taskId: ids.taskId }, "boards.people": {}, "boards.activity": { projectId: ids.projectId }, "boards.exportRows": { projectId: ids.projectId },
    "boards.addGroup": { projectId: ids.projectId, name: "G" }, "boards.updateGroup": { projectId: ids.projectId, groupId: "main", name: "G" }, "boards.moveGroup": { projectId: ids.projectId, groupId: "main", before: null },
    "boards.removeGroup": { projectId: ids.projectId, groupId: "nope" }, "boards.addColumn": { projectId: ids.projectId, kind: "text" }, "boards.updateColumn": { projectId: ids.projectId, columnId: "status", name: "S" },
    "boards.moveColumn": { projectId: ids.projectId, columnId: "status", before: null }, "boards.removeColumn": { projectId: ids.projectId, columnId: "nope" },
    "boards.addItem": { projectId: ids.projectId, name: "I" }, "boards.moveItem": { taskId: ids.taskId, before: null }, "boards.setCell": { taskId: ids.taskId, columnId: "date", value: null },
    // C-051..C-056 (Dec 19): the app's to-do lists (on the same rows as work.lists)
    "lists.mine": {}, "lists.get": { listId: ids.todoListId }, "lists.smart": { kind: "all" }, "lists.forTask": { taskId: ids.taskId }, "lists.templates": {},
    "lists.create": { name: "L" }, "lists.update": { listId: ids.todoListId, color: 3 }, "lists.complete": { listId: ids.todoListId }, "lists.restore": { listId: ids.todoListId }, "lists.remove": { listId: "nope" },
    "lists.saveTemplate": { listId: ids.todoListId }, "lists.removeTemplate": { templateId: "nope" },
    "lists.addItem": { listId: ids.todoListId, text: "Gaff" }, "lists.updateItem": { listId: ids.todoListId, itemId: "i1", flagged: true }, "lists.completeItem": { listId: ids.todoListId, itemId: "i1", done: true },
    "lists.reorderItems": { listId: ids.todoListId, itemIds: ["i1"] }, "lists.removeItem": { listId: ids.todoListId, itemId: "nope" }, "lists.autoCategorize": { listId: ids.todoListId },
    "fileRequests.forProject": { projectId: "nope" }, "fileRequests.create": { projectId: ids.projectId, title: "X", due: "2030-01-02", remind: false }, "fileRequests.setStatus": { requestId: ids.fileRequestId, status: "closed" },
    "switcher.mine": {}, "switcher.go": { to: "nope" }, "switcher.accept": { invite: "nope" }, "switcher.decline": { invite: "nope" }, "switcher.leave": { from: "nope" },
    "users.switchSide": { side: "vendor" }, "users.setTools": { tools: {} }, "briefs.settings": {}, "briefs.saveSettings": { questionnaire: { steps: [] } }, "briefs.resetSettings": {}, "briefs.forProject": { projectId: "nope" }, "briefs.send": { projectId: ids.projectId }, "briefs.create": {}, "briefs.sendDraft": { briefId: "nope" }, "fileRequests.sendDraft": { requestId: "nope" },
    "briefs.remind": { briefId: ids.briefId }, "briefs.forEstimate": { briefId: "nope" }, "briefs.forClientProject": { projectId: "nope" }, "briefs.page": { briefId: "nope" },
    "briefs.save": { briefId: ids.briefId, changes: {}, step: 0 }, "briefs.submit": { briefId: ids.briefId, changes: {} },
    "fileRequests.forClientProject": { projectId: "nope" }, "fileRequests.page": { requestId: "nope" }, "fileRequests.start": { requestId: ids.fileRequestId, name: "x.pdf", size: 10 }, "fileRequests.finishDirect": { uploadId: ids.fileUploadId },
    "calls.page": { slug: "matrix" }, "calls.refresh": { slug: "matrix" }, "calls.book": { slug: "matrix", start: 0, name: "N", email: "n@x.example", tz: "America/Chicago" },
    // The private link is the lead's own key (like a quote link): the matrix uses a made-up one; calls.test.ts uses real ones.
    "calls.manage": { token: ids.callToken }, "calls.cancel": { token: "x".repeat(24) }, "calls.reschedule": { token: "x".repeat(24), start: 0 }, // manage is read-only, so it gets the real link (review L7)
    "calls.settings": {}, "calls.saveSettings": { lengthMin: 30, bufferMin: 10, aheadDays: 30, noticeHours: 4, hours: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ on: d < 5, start: "09:00", end: "17:00" })) },
    "calls.forDeal": { dealId: "nope" }, "calls.done": { callId: ids.callId },
    "calls.verify": { token: "x".repeat(24), code: "123456" }, "calls.resendCode": { token: "x".repeat(24) }, "calls.release": { token: "x".repeat(24) }, "calls.setPaused": { paused: false },
    "messages.threads": {}, "messages.thread": { threadId: ids.threadId }, "messages.send": { threadId: ids.threadId, text: "x" }, "messages.unread": {},
    "messages.mine": {}, "messages.clientThreadPage": { threadId: ids.threadId }, "messages.clientSend": { threadId: ids.threadId, text: "x" },
    "messages.leadPage": { token: "x".repeat(24) }, "messages.leadSend": { token: "x".repeat(24), text: "x" }, "messages.leadRead": { token: "x".repeat(24) }, "messages.leadUploadUrl": { token: "x".repeat(24) },
    "messages.uploadUrl": {}, "messages.read": { threadId: ids.threadId }, "messages.startOptions": {}, "messages.start": { projectId: ids.projectId }, "messages.setLeadLink": { threadId: ids.threadId, off: true },
    "help.list": {}, "help.guide": { slug: "signing-in" }, "help.edit": { slug: "signing-in" }, "help.reset": { slug: "signing-in" },
    "gear.list": {}, "gear.get": { gearId: "nope" }, "gear.add": { name: "G", kind: "lens" }, "gear.update": { gearId: ids.gearId, name: "G", kind: "lens" }, "gear.setStatus": { gearId: ids.gearId, status: "in_repair" },
    "gear.uploadUrl": {}, "gear.setPhoto": { gearId: ids.gearId, storageId: ids.storageId }, "gear.removePhoto": { gearId: ids.gearId },
    "gear.logMaintenance": { gearId: ids.gearId, date: "2030-02-01", what: "Serviced" }, "gear.exportCsv": {},
    // 5i–5k (Nov 17): releases, packing lists, places, the Shoot page
    "releases.forShoot": { shootId: ids.shootId }, "releases.templates": {}, "releases.create": { shootId: ids.shootId, templateId: ids.templateId, name: "N", email: "n@x.example", shotIds: [] },
    "releases.prepare": { releaseId: ids.releaseId, storageId: ids.storageId }, "releases.handOver": { releaseId: ids.releaseId, device: "iPhone", checked: true }, "releases.get": { releaseId: ids.releaseId },
    // Q2 (Nov 17): the hand-back, the owner's own (setup) or the handed-over session's own (unlock): nobody else's.
    "handBack.mine": {}, "handBack.setPin": { pin: "1234" }, "handBack.removePasskey": { id: "x" }, "handBack.unlockWithPin": { pin: "1234" }, "handBack.signOutHere": {},
    "passkeys.registerOptions": { origin: "https://app.wranglerportal.com" }, "passkeys.register": { origin: "https://app.wranglerportal.com", response: {}, device: "iPhone" },
    "passkeys.unlockOptions": { origin: "https://app.wranglerportal.com" }, "passkeys.unlock": { origin: "https://app.wranglerportal.com", response: {} },
    // Dec 22: a second step, each login's own (secondStep.test.ts).
    "twoStep.mine": {}, "twoStep.startApp": {}, "twoStep.confirmApp": { code: "000000" }, "twoStep.newCodes": {}, "twoStep.keptCodes": {},"twoStep.enter": { code: "000000" }, "twoStep.removeApp": {}, "twoStep.removeKey": { id: "nope" }, "twoStep.turnOff": {},
    "twoStep.resetMember": { membershipId: ids.teamMemberId }, "twoStep.adminLook": { email: "x@example.com" }, "twoStep.adminReset": { email: "x@example.com" }, "twoStep.adminStop": { email: "x@example.com" }, "twoStep.stopMine": {}, "twoStep.stopReset": { token: "0".repeat(64) },
    "secondStep.state": {}, "secondStep.sendCode": {}, "secondStep.checkCode": { code: "000000" }, "passkeys.stepOptions": { origin: "https://app.wranglerportal.com" }, "passkeys.step": { origin: "https://app.wranglerportal.com", response: {} },
    "releases.markShot": { shotId: ids.shotId, needed: true }, "releases.remove": { releaseId: ids.releaseId },
    "packing.lists": {}, "packing.get": { listId: ids.packListId }, "packing.gearChoices": { listId: ids.packListId }, "packing.create": { name: "Kit 2" }, "packing.rename": { listId: ids.packListId, name: "Kit" },
    "packing.duplicate": { listId: ids.packListId }, "packing.remove": { listId: "nope" }, "packing.addGear": { listId: ids.packListId, gearIds: [ids.gearId] }, "packing.addLine": { listId: ids.packListId, text: "Tape" },
    "packing.editLine": { lineId: ids.packLineId, qty: 2 }, "packing.removeLine": { lineId: "nope" }, "packing.moveLine": { lineId: ids.packLineId, index: 0 }, "packing.forShoot": { shootId: ids.shootId },
    "packing.useOnShoot": { shootId: ids.shootId, listId: ids.packListId }, "packing.tick": { lineId: ids.packLineId, pass: "loaded", done: true, at: 1 }, "packing.flag": { lineId: ids.packLineId, flag: null },
    "places.list": {}, "places.get": { placeId: ids.placeId }, "places.create": { name: "P", address: "" }, "places.update": { placeId: ids.placeId, name: "Lobby", address: "1 Main St" },
    "places.remove": { placeId: "nope" }, "places.uploadUrl": {}, "places.addPhoto": { placeId: ids.placeId, storageId: ids.storageId, name: "p.jpg" }, "places.removePhoto": { placeId: ids.placeId, fileId: ids.storageId },
    "places.coverPhoto": { placeId: ids.placeId, fileId: ids.storageId }, "places.forShoot": { shootId: ids.shootId }, "places.useForShoot": { placeId: ids.placeId, shootId: ids.shootId, asPlace: false }, "places.unlink": { placeId: ids.placeId, shootId: ids.shootId },
    "shootPage.get": { shootId: ids.shootId },
    // 5l (Nov 17): Creative planning
    "creative.overview": {}, "creative.docs": {}, "creative.newDoc": { kind: "blank" }, "creative.doc": { docId: ids.creativeDocId }, "creative.share": { docId: ids.creativeDocId, storageId: ids.storageId },
    "pageText.get": { creativeDocId: ids.creativeDocId }, "pageText.write": { creativeDocId: ids.creativeDocId, markdown: "# Treatment\nA short film." },
    "creative.shareOn": { docId: ids.creativeDocId, on: false }, "creative.removeDoc": { docId: "nope" }, "creative.sharedDoc": { token: "nope-nope-nope-nope" }, "creative.startBriefing": { docId: ids.creativeDocId, starter: "shoot" },
    "creative.kits": {}, "creative.newKit": { name: "K" }, "creative.kit": { kitId: ids.kitId }, "creative.renameKit": { kitId: ids.kitId, name: "Kit" }, "creative.shareKit": { kitId: ids.kitId, on: true }, "creative.removeKit": { kitId: "nope" },
    "creative.sharedKit": { token: "matrixkittoken0123456789" },
    "canvas.list": {}, "canvas.create": { name: "B", kind: "canvas" }, "canvas.get": { canvasId: ids.canvasId }, "canvas.save": { canvasId: ids.canvasId, items: [], rev: 99 }, "canvas.rename": { canvasId: ids.canvasId, name: "Board" },
    "canvas.duplicate": { canvasId: ids.canvasId }, "canvas.remove": { canvasId: "nope" }, "canvas.uploadUrl": { canvasId: ids.canvasId }, "canvas.addFile": { canvasId: ids.canvasId, storageId: ids.storageId, name: "x.png" },
    "canvas.dropUnused": { canvasId: ids.canvasId }, "canvas.shareChoices": { canvasId: ids.canvasId }, "canvas.addPerson": { canvasId: ids.canvasId, email: "crew@x.example", role: "view" },
    "canvas.setRole": { personId: ids.canvasPersonId, role: "edit" }, "canvas.removePerson": { personId: ids.canvasPersonId }, "canvas.setLink": { canvasId: ids.canvasId, on: true }, "canvas.stopSharing": { canvasId: "nope" },
    // 5n Delivery
    "delivery.settings": {}, "delivery.saveSettings": { termYears: 2, priceCents: 15000, offerRenewal: true }, "delivery.list": {}, "delivery.get": { projectId: ids.projectId }, "delivery.ensure": { projectId: ids.projectId },
    "delivery.addAlbum": { deliveryId: ids.deliveryId, title: "Stills" }, "delivery.editItem": { itemId: ids.deliveryItemId, title: "Video" }, "delivery.removeItem": { itemId: ids.deliveryItemId },
    "delivery.addFiles": { itemId: ids.deliveryItemId, files: [] }, "delivery.editAsset": { assetId: ids.deliveryAssetId, shootId: null }, "delivery.removeAsset": { assetId: ids.deliveryAssetId },
    "delivery.publish": { deliveryId: ids.deliveryId, tell: false }, "delivery.setTerm": { deliveryId: ids.deliveryId, termYears: 2 }, "delivery.renewal": { deliveryId: ids.deliveryId, choice: "offer" }, "delivery.renewed": { deliveryId: ids.deliveryId },
    // Step 9 (Dec 14): download tracking.
    "delivery.downloaded": { assetId: ids.deliveryAssetId }, "downloads.forVideo": { videoId: ids.videoId }, "downloads.forProject": { projectId: ids.projectId },
    "delivery.assetUrl": { assetId: ids.deliveryAssetId }, "delivery.forClient": {}, "delivery.clientAnswer": { deliveryId: ids.deliveryId, keep: false }, "delivery.makeLink": { deliveryId: ids.deliveryId, downloads: true },
    "delivery.setLink": { linkId: ids.deliveryLinkId, on: true }, "delivery.shared": { token: "nope-nope-nope-nope" },
    // C-095 to C-099 (Dec 22): moving files, the page's look, the business's own links, comments through them, uploads and pictures
    "delivery.cuts": { videoIds: [ids.videoId] },
    "delivery.addClient": { clientId: ids.clientRecId }, "delivery.dropClient": { clientId: ids.clientRecId }, "delivery.addProject": { name: "X", clientId: ids.clientRecId },
    "delivery.moveAssets": { assetIds: [ids.deliveryAssetId], to: ids.deliveryItemId }, "delivery.setLook": { deliveryId: ids.deliveryId, title: "Launch" },
    "deliveryLinks.list": { deliveryId: ids.deliveryId }, "deliveryLinks.create": { deliveryId: ids.deliveryId }, "deliveryLinks.update": { linkId: ids.deliveryPageLinkId, downloads: false }, "deliveryLinks.remove": { linkId: ids.deliveryPageLinkId },
    "deliveryLinks.allComments": { deliveryId: ids.deliveryId }, "deliveryLinks.reply": { linkId: ids.deliveryPageLinkId, assetId: ids.deliveryAssetId, text: "Thanks" }, "deliveryLinks.removeComment": { commentId: ids.deliveryCommentId },
    "deliveryLinks.unlock": { token: "nope-nope-nope-nope", passcode: "x" }, "deliveryLinks.opened": { token: "nope-nope-nope-nope" }, "deliveryLinks.comments": { token: "nope-nope-nope-nope", assetId: ids.deliveryAssetId },
    "deliveryLinks.comment": { token: "nope-nope-nope-nope", assetId: ids.deliveryAssetId, name: "N", text: "x" },
    "deliveryMedia.start": { itemId: ids.deliveryItemId, name: "a.jpg", size: 10 }, "deliveryMedia.finishDirect": { uploadId: ids.deliveryUploadId }, "deliveryMedia.finishPortal": { uploadId: ids.deliveryUploadId, storageId: ids.storageId },
    "deliveryMedia.pictureUrl": { deliveryId: ids.deliveryId }, "deliveryMedia.setPicture": { deliveryId: ids.deliveryId, storageId: ids.storageId, as: "cover" },
    // 5m Work
    "work.mine": {}, "work.all": {}, "work.forProject": { projectId: ids.projectId }, "work.get": { taskId: ids.taskId }, "work.people": { taskId: ids.taskId },
    "work.create": { title: "T" }, "work.update": { taskId: ids.taskId, title: "Call the venue" }, "work.done": { taskId: ids.taskId, done: false }, "work.place": { taskId: ids.taskId, status: "doing" },
    "work.comment": { taskId: ids.taskId, text: "Hi" }, "work.removeComment": { commentId: ids.taskCommentId }, "work.attachUrl": { taskId: ids.taskId }, "work.attach": { taskId: ids.taskId, storageId: ids.storageId, name: "x.txt" }, "work.detach": { taskId: ids.taskId, fileId: "nope" },
    "work.moveItem": { listId: ids.todoListId, itemId: "i1", toListId: ids.todoListId },
    "links.link": { projectId: ids.projectId, kind: "task", itemId: ids.taskId }, "links.unlink": { projectId: ids.projectId, kind: "task", itemId: ids.taskId },
    "links.forProject": { projectId: ids.projectId }, "links.candidates": { projectId: ids.projectId }, "links.of": { kind: "task", itemId: ids.taskId },
    "work.remove": { taskId: "nope" }, "work.forClient": {}, "work.clientDone": { taskId: ids.taskId, done: false }, "work.forVendor": {}, "work.vendorDone": { taskId: ids.taskId, done: false },
    "work.lists": {}, "work.createList": { name: "L" }, "work.saveList": { listId: ids.todoListId, name: "Packing" }, "work.duplicateList": { listId: ids.todoListId }, "work.removeList": { listId: "nope" },
    "work.itemToTask": { listId: ids.todoListId, itemId: "nope" }, "work.templates": {}, "work.saveTemplate": { name: "Tpl", items: [] }, "work.removeTemplate": { templateId: "nope" },
    "work.useTemplate": { templateId: ids.taskTemplateId, projectId: ids.projectId, roles: [] }, "work.todoistProjects": { token: "x" }, "work.todoistImport": { token: "x", picks: [] },
    // WP Notes (M1, Dec 22): on a TEAM note, so another business (and anyone without the Notes switch) is tried on one that isn't
    // private anyway; private notes are workNotes.test.ts's.
    "workNotes.list": {}, "workNotes.search": { text: "Lighting" }, "workNotes.linked": { projectId: ids.projectId }, "workNotes.get": { noteId: ids.workNoteId }, "workNotes.choices": {},
    "workNotes.create": { title: "N" }, "workNotes.save": { noteId: ids.workNoteId, rev: 1, title: "Lighting", body: "{\"type\":\"doc\",\"content\":[]}" }, "workNotes.update": { noteId: ids.workNoteId, pinned: true },
    "workNotes.makeTask": { noteId: ids.workNoteId, text: "Rent a dome" }, "workNotes.attachUrl": { noteId: ids.workNoteId }, "workNotes.attach": { noteId: ids.workNoteId, storageId: ids.storageId, name: "x.txt", inline: false },
    "workNotes.detach": { noteId: ids.workNoteId, fileId: "nope" }, "workNotes.remove": { noteId: "nope" },
    // Marketing (D242, Dec 22): Ideas, Creative kit, Journal, Packets. The packet's link is on, so "shared" gets the real one.
    "mktFiles.homes": {}, "mktFiles.uploadUrl": { on: { table: "mktIdeas", id: ids.mktIdeaId } }, "mktFiles.attach": { on: { table: "mktIdeas", id: ids.mktIdeaId }, storageId: ids.storageId, name: "x.png" }, "mktFiles.detach": { on: { table: "mktIdeas", id: ids.mktIdeaId }, fileId: "nope" },
    "mktIdeas.list": {}, "mktIdeas.search": { text: "Rooftop" }, "mktIdeas.get": { ideaId: ids.mktIdeaId }, "mktIdeas.create": { title: "I", text: "", link: "", tags: [] },
    "mktIdeas.save": { ideaId: ids.mktIdeaId, rev: 1, title: "Rooftop", text: "Dusk", link: "", tags: [] }, "mktIdeas.mark": { ideaId: ids.mktIdeaId, pinned: true }, "mktIdeas.remove": { ideaId: "nope" },
    "mktKits.list": {}, "mktKits.get": { kitId: ids.mktKitId }, "mktKits.choices": {}, "mktKits.create": { name: "K" }, "mktKits.save": { kitId: ids.mktKitId, rev: 1, name: "Warm film", answers: {}, colors: [], lines: [], links: [] },
    "mktKits.set": { kitId: ids.mktKitId, inUse: true }, "mktKits.remove": { kitId: "nope" },
    "mktJournal.list": {}, "mktJournal.search": { text: "Lobby" }, "mktJournal.get": { articleId: ids.mktArticleId }, "mktJournal.create": { title: "A" }, "mktJournal.save": { articleId: ids.mktArticleId, rev: 1, title: "Lobby light", summary: "", body: "{\"type\":\"doc\",\"content\":[]}" },
    "mktJournal.update": { articleId: ids.mktArticleId, tags: ["x"] }, "mktJournal.remove": { articleId: "nope" },
    "mktPackets.list": {}, "mktPackets.get": { packetId: ids.mktPacketId }, "mktPackets.choices": { packetId: ids.mktPacketId, kind: "video" }, "mktPackets.create": { name: "P" }, "mktPackets.save": { packetId: ids.mktPacketId, rev: 1, name: "Launch", about: "" },
    "mktPackets.setHome": { packetId: ids.mktPacketId, home: { type: "project", id: ids.projectId } }, "mktPackets.addItem": { packetId: ids.mktPacketId, kind: "video", ref: ids.videoId }, "mktPackets.putItem": { packetId: ids.mktPacketId, kind: "words", title: "W", text: "Words" },
    "mktPackets.editItem": { packetId: ids.mktPacketId, itemId: "m1", team: false }, "mktPackets.share": { packetId: ids.mktPacketId, on: true }, "mktPackets.remove": { packetId: "nope" }, "mktPackets.shared": { token: "matrixpacketlink01234567" },
    // Threads: the list of people and the emails. Sending is refused before anything goes (no sending account is set up here).
    "mktPeople.list": {}, "mktPeople.reach": { tags: [] }, "mktPeople.fromClients": {}, "mktPeople.add": { people: [{ email: "new@x.example", name: "New" }], how: "Asked at a shoot", sure: true }, "mktPeople.set": { contactId: ids.mktContactId, name: "Lee" },
    "mktPeople.stop": { contactId: ids.mktContactId }, "mktPeople.remove": { contactId: ids.mktContactId },
    "mktThreads.list": {}, "mktThreads.get": { blastId: ids.mktBlastId }, "mktThreads.preview": { blastId: ids.mktBlastId }, "mktThreads.create": { copyOf: ids.mktBlastId }, "mktThreads.save": { blastId: ids.mktBlastId, rev: 1, subject: "Spring news", preview: "", body: "{\"type\":\"doc\",\"content\":[]}", button: null, tags: [] },
    "mktThreads.remove": { blastId: "nope" }, "mktThreads.send": { blastId: ids.mktBlastId, rev: 1, count: 1 }, "mktThreads.stop": { blastId: ids.mktBlastId }, "mktThreads.carryOn": { blastId: ids.mktBlastId }, "mktThreads.test": { blastId: ids.mktBlastId },
    // Flow: step lists, and one started from an idea (its tasks and its Planner post).
    "mktFlow.list": {}, "mktFlow.get": { flowId: ids.mktFlowId }, "mktFlow.create": { name: "F" }, "mktFlow.save": { flowId: ids.mktFlowId, rev: 1, name: "Video post", steps: [{ id: "s1", title: "Script" }] }, "mktFlow.remove": { flowId: "nope" },
    "mktFlow.start": { flowId: ids.mktFlowId, title: "Rooftop" }, "mktFlow.run": { runId: ids.mktRunId }, "mktFlow.makePost": { runId: ids.mktRunId }, "mktFlow.removeRun": { runId: "nope" },
    // Marketing › Planner (MK2, Dec 22)
    "posts.list": {}, "posts.get": { postId: ids.postId }, "posts.create": { title: "P" }, "posts.saveWords": { postId: ids.postId, rev: 1, caption: "Words" }, "posts.update": { postId: ids.postId, title: "Launch" },
    "posts.setStatus": { postId: ids.postId, status: "drafting" }, "posts.markPosted": { postId: ids.postId, places: [] }, "posts.unmarkPosted": { postId: ids.postId }, "posts.duplicate": { postId: ids.postId }, "posts.remove": { postId: "nope" },
    "posts.setApproval": { skip: false }, "posts.addMedia": { postId: ids.postId, items: [] }, "posts.attachUrl": { postId: ids.postId }, "posts.attach": { postId: ids.postId, storageId: ids.storageId, as: { kind: "media", name: "x.jpg" } },
    "posts.setCover": { postId: ids.postId, cover: null }, "posts.arrangeMedia": { postId: ids.postId, ids: ["m1"] }, "posts.useNewest": { postId: ids.postId, mediaId: "m1" }, "posts.sources": {}, "posts.reviewVideos": { projectId: ids.projectId },
    "posts.range": { from: "2026-12-01", to: "2026-12-31" }, "posts.schedule": { postId: ids.postId, day: "2099-01-05", time: "09:00" }, "posts.dropboxThumbs": { projectId: ids.projectId, paths: [] }, "posts.fileUrl": { postId: ids.postId, mediaId: "m1" },
    // Marketing: connected accounts and posting (MK4, Dec 22)
    "social.accounts": {}, "social.saveKeys": { platform: "instagram", appId: "123456789012345", secret: "0123456789abcdef0123456789abcdef" }, "social.authUrl": { platform: "youtube" }, "social.finish": { platform: "youtube", code: "c", state: "s" }, "social.disconnect": { platform: "youtube", keys: true },
    "publish.tryAgain": { postId: ids.postId, platform: "instagram" }, "publish.notThere": { postId: ids.postId, platform: "instagram" }, "publish.remindLater": { postId: ids.postId }, "publish.saveLink": { postId: ids.postId, mediaId: "m1" },
    // Budget (D241, Dec 22): a line on the project, its account, a rule, an import and a drive.
    "budget.setup": {}, "budget.projectChoices": {}, "budget.overview": { from: "2026-01-01", to: "2026-12-31", tz: "America/Chicago" }, "budget.transactions": { from: "2026-01-01", to: "2026-12-31", tz: "America/Chicago" }, "budget.entry": { id: ids.moneyEntryId, tz: "America/Chicago" },
    "budget.budgets": { month: "2026-03", tz: "America/Chicago" }, "budget.save": { id: ids.moneyEntryId, day: "2026-06-10", cents: -5999, payee: "Adobe" }, "budget.sort": { items: [{ id: ids.moneyEntryId, category: "software" }] }, "budget.remove": { id: "nope" },
    "budget.pair": { id: ids.moneyEntryId, keys: ["inv:nope:x"], tz: "America/Chicago" }, "budget.unpair": { id: ids.moneyEntryId }, "budget.notSame": { id: ids.moneyEntryId, what: "payments", tz: "America/Chicago" }, "budget.merge": { id: ids.moneyEntryId }, "budget.attachUrl": { id: ids.moneyEntryId }, "budget.attach": { id: ids.moneyEntryId, storageId: ids.storageId, name: "r.pdf" }, "budget.detach": { id: ids.moneyEntryId, fileId: "nope" },
    "budget.saveAccount": { id: ids.moneyAccountId, name: "Checking", kind: "checking" }, "budget.removeAccount": { id: "nope" }, "budget.saveCategory": { key: "software", name: "Software" }, "budget.saveSettings": { setAsidePct: 25 }, "budget.saveBudget": { category: "software", month: "2026-06", cents: 10000 },
    "budgetImport.preview": { accountId: ids.moneyAccountId, rows: [{ day: "2026-06-11", cents: -100, text: "TAPE" }] }, "budgetImport.bringIn": { accountId: ids.moneyAccountId, fileName: "june.csv", rows: [{ day: "2026-06-11", cents: -100, text: "TAPE" }], tz: "America/Chicago" },
    "budgetImport.imports": {}, "budgetImport.undo": { id: "nope" }, "budgetImport.rules": {}, "budgetImport.saveRule": { id: ids.moneyRuleId, match: "adobe", category: "software", tz: "America/Chicago" }, "budgetImport.removeRule": { id: "nope" },
    "budgetTax.taxes": { year: 2026, tz: "America/Chicago" }, "budgetTax.saveTrip": { id: ids.moneyTripId, day: "2026-06-12", miles: 12, purpose: "Scout" }, "budgetTax.removeTrip": { id: "nope" }, "budgetTax.forAccountant": { year: 2026, tz: "America/Chicago" }, "budgetTax.logExport": { year: 2026 },
    // B4: a real connection's id, tried by every kind of login, is budgetBank.test.ts's.
    "budgetBank.banks": {}, "budgetBank.connect": { tz: "America/Chicago" }, "budgetBank.finish": { bankId: "nope" }, "budgetBank.check": { id: "nope" }, "budgetBank.choose": { id: "nope", picks: [] },"budgetBank.disconnect": { id: "nope", lines: "keep" },
    "budgetTax.recurring": { tz: "America/Chicago" }, "budgetTax.setBill": { key: "nobody", bill: true },
    // WP Meetings (M2, Dec 22): the same, on a TEAM meeting with no event; private ones and the calendar are meetings.test.ts's.
    "meetings.list": {}, "meetings.search": { text: "Kickoff" }, "meetings.linked": { projectId: ids.projectId }, "meetings.get": { meetingId: ids.meetingId }, "meetings.choices": {},
    "meetings.forEvent": { eventId: ids.calendarEventId }, "meetings.startFrom": { eventId: ids.calendarEventId }, "meetings.addEvent": { meetingId: ids.meetingId, calendar: { invite: false } },
    "meetings.create": { title: "M", date: "2030-01-02", people: [] }, "meetings.save": { meetingId: ids.meetingId, rev: 1, title: "Kickoff", body: "{\"type\":\"doc\",\"content\":[]}" }, "meetings.update": { meetingId: ids.meetingId, addPeople: [{ name: "Jo" }] },
    "meetings.makeTask": { meetingId: ids.meetingId, text: "Rent a dome" }, "meetings.attachUrl": { meetingId: ids.meetingId }, "meetings.attach": { meetingId: ids.meetingId, storageId: ids.storageId, name: "x.txt", inline: false },
    "meetings.detach": { meetingId: ids.meetingId, fileId: "nope" }, "meetings.remove": { meetingId: "nope" },
    "canvas.shared": { token: "matrixcanvaslink01234567" }, "canvas.sharedSave": { token: "matrixcanvaslink01234567", items: [], rev: 0 }, "canvas.opened": { token: "nope-nope-nope-nope-nope" }, // a real person's link only stamps when they opened it (creative.test.ts)
    "gear.forShoot": { shootId: "nope" }, "gear.addToShoot": { shootId: ids.shootId, gearId: ids.gearId }, "gear.removeFromShoot": { shootId: ids.shootId, gearId: ids.gearId },
    "shoots.forProject": { projectId: "nope" }, "shoots.schedule": { projectId: ids.projectId, ...{ date: "2030-01-02", call: "07:00", location: "X", prepare: [], withOwner: true, bookingIds: [], calendar: false } }, "shoots.update": { shootId: ids.shootId, ...{ date: "2030-01-02", call: "07:00", location: "X", prepare: [], withOwner: true, bookingIds: [], calendar: false } }, "shoots.cancel": { shootId: ids.shootId },
    "shoots.forClientProject": { projectId: "nope" }, "shoots.page": { shootId: "nope" }, "shoots.confirm": { shootId: ids.shootId },
    "vendorPayouts.status": {}, "vendorPayouts.balance": {}, "vendorPayouts.forInvoice": { invoiceId: "nope" }, "vendorPayouts.pay": { invoiceId: ids.vendorInvoiceId }, "vendorPayouts.checkNow": { invoiceId: ids.vendorInvoiceId },
    "vendorPayouts.askSetup": { vendorId: ids.vendorId }, "vendorPayouts.nothingWentOut": { invoiceId: ids.vendorInvoiceId }, "vendorPayouts.mine": { businessId: ids.businessId }, "vendorPayouts.setupLink": { businessId: ids.businessId }, "vendorPayouts.refreshMine": { businessId: ids.businessId }, "proposals.setDeck": { proposalId: ids.proposalId, kit: "business" },
    "brandKit.get": {}, "brandKit.save": { colors: [], fonts: {}, links: [], tone: [] }, "brandKit.uploadUrl": {}, "brandKit.addFile": { storageId: ids.storageId, name: "x.pdf" }, "brandKit.removeFile": { fileId: ids.storageId },
    "crm.rates": {}, "crm.saveRates": { rates: {} }, "crm.board": {}, "crm.addDeal": { title: "X" }, "crm.moveDeal": { dealId: ids.dealId, stage: "quoted" }, "crm.closeDeal": { dealId: ids.dealId },
    "crm.deal": { dealId: "nope" }, "crm.companies": {}, "crm.company": { clientId: "nope" }, "crm.contact": { personId: "nope" }, "crm.followUps": {},
    "crm.addFollowUp": { who: "A", about: "B", due: "2030-01-01" }, "crm.doneFollowUp": { followUpId: ids.followUpId }, "crm.getEstimate": { estimateId: "nope" },
    "crm.saveEstimate": { title: "E", scope: "S", input: { unit: "days", amount: 1 } }, "crm.makeContract": { estimateId: ids.estimateId }, "crm.ledger": { projectId: "nope" },
    "crm.logEntry": { projectId: ids.projectId, kind: "hours", hours: 1, date: "2030-01-01" }, "crm.entryAction": { entryId: ids.entryId, action: "confirm" },
    "crm.setLedgerExport": { projectId: ids.projectId, on: true }, "crm.setLedgerExportAll": {}, "crm.due": {}, "crm.linkProject": { dealId: ids.dealId, projectId: ids.projectId },
    "plans.list": {}, "plans.get": { planId: ids.planId }, "plans.save": { name: "P", amountCents: 1000, interval: "month", intervalCount: 1 }, "plans.setArchived": { planId: ids.planId, archived: true },
    "taxId.get": {}, "taxId.set": { ein: "12-3456789" }, "taxId.fromStripe": { use: true }, // Nov 21: the business's EIN, the owner only
    "products.list": {}, "products.picker": {}, "products.get": { productId: ids.productId }, "products.save": { name: "Half-day shoot", amountCents: 120000 }, "products.setArchived": { productId: ids.productId, archived: true }, "products.sync": {}, // Nov 21: the product library
    "invoices.send": { invoiceId: ids.invoiceId }, "invoices.create": { invoiceId: ids.invoiceId }, "invoices.finishSend": { invoiceId: ids.invoiceId },"invoices.emailIt": { invoiceId: ids.invoiceId },"invoices.voidInvoice": { invoiceId: ids.invoiceId }, "invoices.markPaidOutside": { invoiceId: ids.invoiceId, method: "check", paidOn: "2026-12-01" }, "invoices.checkOutside": { invoiceId: ids.invoiceId }, "invoices.editPaidOutside": { invoiceId: ids.invoiceId, method: "check", paidOn: "2026-12-01" },
    "invoicePay.page": { token: "nope-nope-nope-nope" }, "invoicePay.mine": {}, "invoicePay.markViewed": { token: "nope-nope-nope-nope" },
    "invoicePay.start": { token: "nope-nope-nope-nope" }, "invoicePay.refresh": { token: "nope-nope-nope-nope" }, "invoicePay.ownerLink": { invoiceId: ids.invoiceId },
    "invoiceReminders.setReminders": { on: true, beforeDays: 3, afterDays: 1, everyDays: 7, stopAfter: 3 }, "invoiceReminders.sendReminder": { invoiceId: ids.invoiceId },
    // Phase 5 (Nov 3): raw footage storage and testimonials
    "footage.settings": {}, "footage.saveSettings": { on: true, priceCents: 10000, keepDays: 30 }, "footage.forProject": { projectId: "nope" },
    "footage.recordDrive": { projectId: ids.projectId }, "footage.stop": { projectId: ids.projectId }, "footage.markDone": { projectId: ids.projectId },
    "footage.reinstate": { projectId: ids.projectId }, "footage.dismissLatePaid": { projectId: ids.projectId },
    "footage.forClientProject": { projectId: "nope" }, "footage.keep": { projectId: ids.projectId }, "footage.decline": { projectId: ids.projectId },
    "testimonials.projectsFor": { clientId: ids.clientRecId }, "testimonials.ask": { noteId: "nope" }, "testimonials.send": { noteId: ids.inboxNoteId, working: "x", film: "", permission: false },
    "production.overview": {}, "production.shoots": {}, "production.projectsForShoot": {},
    "overviews.clients": {}, "overviews.review": {}, "overviews.docs": {}, "overviews.proposals": {}, "overviews.vendors": {}, "home.dashboard": {}, // Phase 5b step 2
    // D212 (Dec 4): demo mode. Off the demo deployment the visitor's functions answer nothing (welcome: "missing"; me,
    // ready: null) or refuse; the admin's remote control is the platform admin's only.
    "demo.welcome": { token: "abcdefghijklmnopqrstuvwx" }, "demo.me": {}, "demo.ready": {}, "demo.startOver": {}, "demo.askInvite": {}, "demo.notices": { since: 0 }, "demo.pretendPaid": { token: "abcdefghijklmnopqrstuvwx" },
    "demoAdmin.list": {}, "demoAdmin.create": { name: "Sam" }, "demoAdmin.extend": { id: "x" }, "demoAdmin.end": { id: "x" },
    "platform.me": {}, "platform.overview": {}, "platform.invite": { business: "Northline Creative", email: "sam@northline.example" }, // Phase 7 (Nov 18)
    "clientOnboard.state": {}, "clientOnboard.step": { at: 1 }, "clientOnboard.tour": { skipped: true }, "clientOnboard.about": { name: "Pat Client" }, "clientOnboard.company": { billingName: "Pat Client" },
    "clientOnboard.logoUploadUrl": {}, "clientOnboard.setLogo": { storageId: ids.storageId }, "clientOnboard.askColleague": { email: "colleague@company.example" },
    "clientOnboard.requests": { clientId: ids.clientRecId }, "clientOnboard.decide": { requestId: "nope", approve: false },
    // Phase 7 step 4: a vendor's onboarding (vendors only, their own record in the business; vendorOnboard.test.ts)
    "vendorOnboard.state": { businessId: ids.businessId }, "vendorOnboard.step": { businessId: ids.businessId, at: 1 }, "vendorOnboard.tour": { businessId: ids.businessId, skipped: true },
    "vendorOnboard.profile": { businessId: ids.businessId, name: "Vee", roles: [] }, "vendorOnboard.payMethod": { businessId: ids.businessId, method: "ACH" },
    "setup.state": {}, "setup.next": {}, "setup.step": { at: 1 }, "setup.saveRates": { hourly: 150 }, "setup.firstClient": { company: "Fern & Field", name: "Priya Shah", email: "priya@fernandfield.example" }, "setup.hide": { hidden: true },
    // The setup tracker (Dec 23): each person's own steps in the business they're in (setupTrack.test.ts)
    "setupTrack.progress": { businessId: ids.businessId }, "setupTrack.skip": { businessId: ids.businessId, key: "stripe" }, "setupTrack.walked": { businessId: ids.businessId }, "setupTrack.finish": { businessId: ids.businessId }, "setupTrack.macDone": { step: "alerts" },
    // Phase 8a (Nov 18): the one connector's keys and the Confirm page (owner only; waiting answers [] to anyone else)
    "portalKeys.createKey": {}, "portalKeys.listKeys": {}, "portalKeys.revokeKey": { keyId: ids.portalKeyId },
    "confirm.get": { id: ids.pendingId }, "confirm.waiting": {}, "confirm.confirm": { id: ids.pendingId, hash: "h" }, "confirm.cancel": { id: ids.pendingId }, "confirm.runConfirmed": { id: ids.pendingId },
    "platform.resend": { inviteId: "nope" }, "platform.revoke": { inviteId: "nope" }, "platform.otherInvites": { email: "sam@northline.example" }, // Q4 (Nov 18): admin only
    // MT4 (Dec 22): pausing, limits, requests and the sign-up switch are the platform admin's; the forms are anyone's (signup.test.ts)
    "platform.pause": { businessId: ids.businessId, reason: "Not paid", hard: false }, "platform.unpause": { businessId: ids.businessId }, "platform.trust": { businessId: ids.businessId }, "platform.limitsUsed": {},
    "platform.requests": {}, "platform.answerRequest": { requestId: "nope" }, "platform.signupState": {}, "platform.setSignup": { open: true, typed: "OPEN" },
    "signup.page": {}, "signup.request": { name: "Sam", email: "sam@northline.example", business: "Northline Creative", bot: "x" }, "signup.start": { name: "Sam", email: "sam@northline.example", bot: "x" }, "signup.startMine": { business: "Northline Creative" },
    "limits.mine": {}, "pausedPapers.mine": {}, "pausedPapers.signedCopy": { documentId: ids.docId },
    // WP for Mac's download (Dec 22): the person's own answer, and the list, which is the platform admin's only (macDownload.test.ts)
    "macDownload.state": {}, "macDownload.invited": { token: "0".repeat(64) }, "macDownload.newest": {}, "macDownload.start": {}, "macDownload.emailMe": {},
    "macDownload.people": {}, "macDownload.lookup": { email: "sam@northline.example" }, "macDownload.setMode": { mode: "accounts" }, "macDownload.resend": { id: "nope" }, "macDownload.remove": { id: "nope" },
    "macDownload.invite": { email: "sam@northline.example", business: "Northline Creative" },
    "siteWatch.report": {}, "siteWatch.run": { id: "nope" }, "siteWatch.summary": {}, "siteWatch.markDone": { id: "nope" },
    "siteWatch.finding": { id: "nope" }, "siteWatch.setPaused": { paused: true }, // Phase 5c screens (Nov 4)
    "testimonials.list": {}, "testimonials.markRead": { testimonialId: ids.testimonialId }, "testimonials.saveAgain": { testimonialId: ids.testimonialId },
    // Phase 5b step 3: call sheets (the owner's; the client's reader; the vendor's reader in vendorPortal)
    "callSheets.ensureStarters": {}, "callSheets.list": {}, "callSheets.newOptions": {}, "callSheets.get": { callSheetId: ids.callSheetId },
    "callSheets.create": { shootId: ids.shootId, how: "blank" }, "callSheets.make": { callSheetId: ids.callSheetId }, "callSheets.deleteDraft": { callSheetId: ids.callSheetId },
    "callSheets.saveAnswers": { callSheetId: ids.callSheetId, step: 0, answers: { crewCall: "07:00", talentCall: "", wrap: "", locationName: "X", address: "", parking: "", weather: false, schedule: [], notes: "" } },
    "callSheets.toggle": { callSheetId: ids.callSheetId, id: "client:client@example.com", on: false }, "callSheets.addGuest": { callSheetId: ids.callSheetId, name: "G", email: "g@x.example", role: "Talent" },
    "callSheets.removeGuest": { callSheetId: ids.callSheetId, id: "guest:x" }, "callSheets.send": { callSheetId: ids.callSheetId, crew: true, client: true },
    "callSheets.sendUpdate": { callSheetId: ids.callSheetId, changed: "Talent call moved" }, "callSheets.remind": { callSheetId: ids.callSheetId },
    "callSheets.forClient": { callSheetId: ids.callSheetId }, "callSheets.forClientProject": { projectId: ids.projectId }, "callSheets.opened": { callSheetId: ids.callSheetId },
    "vendorPortal.callSheet": { callSheetId: ids.callSheetId }, "vendorPortal.callSheets": { businessId: ids.businessId }, "vendorPortal.openCallSheet": { callSheetId: ids.callSheetId },
    // Phase 5b step 5: Production › Calendar (owner only)
    // C-174 (Dec 23): range also asks for a hidden calendar by name, as a part of WP does; readForPart starts reading one.
    "calendarSync.range": { from: "2030-01-01", to: "2030-01-31", also: ["cal@x"] }, "calendarSync.readForPart": { calendarId: "cal@x" }, "calendarSync.linkOptions": {}, "calendarSync.setShown": { calendarId: "cal@x", on: false },
    "calendarSync.create": { title: "T", date: "2030-01-02", endDate: "2030-01-02", start: "10:00", end: "11:00", guests: [] },
    "calendarSync.update": { eventId: ids.calendarEventId, title: "T", date: "2030-01-02", endDate: "2030-01-02", start: "10:00", end: "11:00", guests: [], notify: false },
    "calendarSync.move": { eventId: ids.calendarEventId, date: "2030-01-03", endDate: "2030-01-03", start: "10:00", end: "11:00", notify: false },
    "calendarSync.undoMove": { eventId: ids.calendarEventId }, "calendarSync.remove": { eventId: ids.calendarEventId },
    "calendarSync.moveShoot": { shootId: ids.shootId, date: "2030-01-03", call: "08:00", notify: false }, "calendarSync.undoShoot": { shootId: ids.shootId },
    "calendarSync.moveDate": { projectId: ids.projectId, label: "Cut 1 due", from: "2030-01-05", to: "2030-01-06" },
    "calendarSync.shootMoveDone": { shootId: ids.shootId }, "calendarSync.askConfirmAgain": { shootId: ids.shootId }, "shoots.askClientConfirm": { shootId: ids.shootId }, "calendarSync.syncNow": {},
    // Phase 5b step 4: call-sheet guests (the owner's End access; the guest's link, code and pages)
    "callSheets.endGuest": { callSheetId: ids.callSheetId, id: "guest:matrix" }, "callSheets.restoreGuest": { callSheetId: ids.callSheetId, id: "guest:matrix" },
    // D148: Refresh forecast (owner only; looks the forecast up again for one of the owner's own sheets).
    "callSheets.refreshWeather": { callSheetId: ids.callSheetId },
    // Nov 16: shot lists (the owner's) and the crew's tick on a call sheet
    "shotLists.all": {}, "shotLists.newOptions": {}, "shotLists.forBuild": { buildId: ids.buildId }, "shotLists.forProject": { projectId: ids.projectId }, "shotLists.get": { listId: ids.shotListId }, "shotLists.forShoot": { shootId: ids.shootId },
    "shotLists.create": { projectId: ids.projectId }, "shotLists.update": { listId: ids.shotListId, title: "Day 9" }, "shotLists.remove": { listId: ids.shotListId },
    "shotLists.addSetup": { listId: ids.shotListId, title: "X" }, "shotLists.editSetup": { setupId: ids.shotSetupId, title: "Y" }, "shotLists.removeSetup": { setupId: ids.shotSetupId },
    "shotLists.moveSetup": { setupId: ids.shotSetupId, index: 0 }, "shotLists.addShots": { setupId: ids.shotSetupId, text: "A shot" },
    "shotLists.editShot": { shotId: ids.shotId, text: "Changed" }, "shotLists.removeShot": { shotId: ids.shotId }, "shotLists.moveShot": { shotId: ids.shotId, setupId: ids.shotSetupId, index: 0 },
    "shotLists.tick": { shotId: ids.shotId, done: true, at: Date.now() }, "shotLists.reset": { listId: ids.shotListId },
    "homes.move": { kind: "shotList", id: ids.shotListId, to: null }, "homes.places": { kind: "shotList" }, "homes.loose": {}, "homes.projectsBoard": {}, "homes.clientChoices": {},
    "homes.projectMove": { projectId: ids.projectId }, "homes.moveProject": { projectId: ids.projectId, clientId: null },
    "vendorPortal.tickShot":{ callSheetId: ids.callSheetId, shotId: ids.shotId, done: true, at: Date.now() },
    "guests.intro": { token: ids.guestToken }, "guests.sendCode": { token: "nope-nope-nope-nope" },
    "guests.home": {}, "guests.sheet": { token: ids.guestToken }, "guests.opened": { token: ids.guestToken },
    // Channels (Dec 23): its top, reactions, search and Activity, on the team channel with one message and a pin
    "channelTools.top": { channelId: ids.channelId }, "channelTools.describe": { channelId: ids.channelId, about: "Gear talk" }, "channelTools.pin": { channelId: ids.channelId, seq: 1 }, "channelTools.unpin": { channelId: ids.channelId, pinId: ids.channelPinId },
    "channelTools.react": { channelId: ids.channelId, seq: 1, emoji: "👍", on: true }, "channelTools.search": { text: "Batteries", channelId: ids.channelId }, "channelTools.activity": {},
    // Phase 5e step 1: the team
    "team.page": {}, "team.member": { membershipId: ids.teamMemberId }, "team.invite": { email: "new@x.example", role: "editor" }, "team.resendInvite": { inviteId: ids.teamInviteId },
    "team.cancelInvite": { inviteId: ids.teamInviteId }, "team.remove": { membershipId: ids.teamMemberId }, "team.setRole": { membershipId: ids.teamMemberId, role: "editor" },
    "team.setPerm": { membershipId: ids.teamMemberId, perm: "docs", on: false }, "team.resetToRole": { membershipId: ids.teamMemberId }, "team.setRolePerm": { role: "editor", perm: "docs", on: false },
    "auditLog.list": {}, // Phase 5e step 3: Settings › Activity (owner only)
    // Phase 5e step 4: the bell (each caller's own; markRead refuses another person's item)
    // Phase 5e step 5: Payments › Reports
    "reports.page": { from: "2026-01-01", to: "2026-03-31", tz: "America/Chicago" }, "reports.widgets": { tz: "America/Chicago" }, "reports.logExport": { from: "2026-01-01", to: "2026-03-31", reports: ["revenue"] },
    // Phase 5e step 6: Settings › Your data (owner only; the safety-net export is the portal admins' only)
    "accountDeletion.preview": {}, "accountDeletion.deleteMine": { typed: "not the word" }, // Dec 16: a wrong word changes nothing
    "yourData.state": {}, "yourData.requestExport": {}, "yourData.cancelExport": { exportId: ids.dataExportId }, "yourData.exportLink": { exportId: ids.dataExportId },
    "yourData.scheduleDeletion": { typedName: "Matrix" }, "yourData.cancelDeletion": {}, "yourData.finalExportLink": { deletionId: ids.deletionId }, "yourData.safetyExports": {}, // MT1: the platform admin's page
    "bell.feed": {}, "bell.unread": {}, "bell.markRead": { itemId: ids.bellItemId }, "bell.markAllRead": {}, "bell.prefs": {}, "bell.setPref": { kind: "notes", bell: false },
    "bell.phoneAllOff": {}, "bell.subscribe": { endpoint: "https://push.example/matrixmatrix", p256dh: "p", auth: "a", label: "Test" }, "bell.unsubscribe": { endpoint: "https://push.example/matrixmatrix" },
    "bell.pushKey": {}, "push.ensureKey": {}, "bell.here": { endpoint: "https://push.example/matrixmatrix" },
    // Phase 5e step 2: Security (one's own account)
    "security.state": {}, "security.changePassword": { current: "x", next: "yyyyyyyyyyyy" }, "security.signInLocked": { email: "x@example.com" },
    "security.startEmailChange": { newEmail: "brand.new@example.com", current: "x" }, "security.confirmEmailChange": { code: "000000" }, "security.cancelEmailChange": {},
    "security.seenDevice": { deviceKey: "matrixdevicekey0000000", label: "Test" }, "security.signOutDevice": { sessionId: ids.ownerSub.split("|")[1] },
    // Dec 23: which of WP's own apps this login has.
    "myApps.mine": {}, "myApps.opened": { version: "1.0.0" },
    // Channels (Dec 22): the team channel of the setup, its message, and the vendor who was added to it.
    "channels.list": { businessId: ids.businessId }, "channels.unread": {}, "channels.get": { channelId: ids.channelId }, "channels.info": { channelId: ids.channelId }, "channels.files": { channelId: ids.channelId }, "channels.people": {},
    "channels.openProject": { projectId: ids.projectId }, "channels.openDirect": { person: ids.teamMemberId }, "channels.createTeam": { name: "Edit room", people: [ids.vendorMemberId] },
    "channels.update": { channelId: ids.channelId, name: "Changed" }, "channels.addPeople": { channelId: ids.channelId, people: [ids.vendorMemberId] }, "channels.removePerson": { channelId: ids.channelId, person: ids.vendorMemberId }, "channels.leave": { channelId: ids.channelId },
    "channels.read": { channelId: ids.channelId }, "channels.setAlerts": { channelId: ids.channelId, alerts: "none" }, "channels.uploadUrl": { channelId: ids.channelId }, "channels.post": { channelId: ids.channelId, text: "Hello", mentions: [ids.vendorMemberId] },
    // C-153 (Dec 23): a team picture in a folder, linked to the shoot, and the crew's side (Vee isn't booked: pictures.test.ts has one who is).
    "pictures.have": { keys: ["matrixpicture01"] }, "pictures.folders": {}, "pictures.groups": {}, "pictures.library": { folderId: ids.pictureFolderId }, "pictures.addFolder": { name: "Scout" }, "pictures.renameFolder": { folderId: ids.pictureFolderId, name: "Lobby 2" },
    "pictures.removeFolder": { folderId: ids.pictureFolderId }, "pictures.uploadUrl": {}, "pictures.save": { storageId: ids.storageId, key: "matrixpicture02", tool: "viewfinder", name: "V", facts: [], at: 1, w: 1, h: 1, folderId: ids.pictureFolderId, to: { kind: "project", id: ids.projectId } },
    "pictures.rename": { id: ids.pictureId, name: "Renamed" }, "pictures.move": { ids: [ids.pictureId], folderId: null }, "pictures.remove": { ids: [ids.pictureId] },
    "pictureLinks.targets": { q: "" }, "pictureLinks.link": { ids: [ids.pictureId], folderId: ids.pictureFolderId, kind: "project", itemId: ids.projectId }, "pictureLinks.unlink": { id: ids.pictureId, kind: "shoot", itemId: ids.shootId },
    "pictureLinks.of": { id: ids.pictureId }, "pictureLinks.on": { kind: "shoot", itemId: ids.shootId },
    "vendorPictures.shoots": { businessId: ids.businessId }, "vendorPictures.list": { shootId: ids.shootId }, "vendorPictures.uploadUrl": { shootId: ids.shootId }, "vendorPictures.save": { shootId: ids.shootId, storageId: ids.storageId, key: "matrixpicture03", tool: "viewfinder", name: "V", facts: [], at: 1, w: 1, h: 1 },
    "vendorPictures.rename": { id: ids.pictureId, name: "Renamed" }, "vendorPictures.remove": { id: ids.pictureId },
    // C-166 (Dec 23): the team's look recipes and LUTs, by the key the phone or the editor gave them.
    "looks.list": {}, "looks.saveRecipe": { id: "matrixrecipe01", name: "Changed", recipe: "{\"ev\":1}", at: 9e15 }, "looks.starRecipe": { id: "matrixrecipe01", on: true }, "looks.removeRecipe": { id: "matrixrecipe01" },
    "looks.uploadUrl": {}, "looks.saveLut": { id: "matrixlut02", name: "L", points: 2, storageId: ids.storageId, at: 1 }, "looks.changeLut": { id: "matrixlut01", name: "Changed", at: 9e15 }, "looks.removeLut": { id: "matrixlut01" },
    // C-168 (Dec 23): a Sun Planner view of the owner's, for the shoot, and the crew's side (Vee isn't booked: sunPlanner.test.ts has one who is).
    "sunPlanner.area": { lat: 35.4676, lng: -97.5164 }, "sunPlanner.find": { text: "1 Main St, Tulsa, OK" }, "sunPlanner.shoot": { shootId: ids.shootId }, "sunPlanner.shoots": {}, "sunPlanner.views": { shootId: ids.shootId },
    "sunPlanner.saveView": { id: ids.sunViewId, name: "Changed", shootId: ids.shootId, ...SUN_VIEW }, "sunPlanner.renameView": { id: ids.sunViewId, name: "Changed" }, "sunPlanner.deleteView": { id: ids.sunViewId },
    "vendorSun.views": { businessId: ids.businessId }, "vendorSun.area": { viewId: ids.sunViewId },
        "team.resetRoles": {}, "team.projectPeople": { projectId: ids.projectId }, "team.assign": { projectId: ids.projectId, userIds: [] }, "team.joinPage": { token: "nope" },
  };
}

// Every public function in convex/*.ts (read from the source, since the generated `api` is a proxy with no keys).
export function publicFunctions(): Array<{ key: string; ref: any }> {
  const dir = join(__dirname, "..", "convex");
  const out: Array<{ key: string; ref: any }> = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts")).sort()) {
    const mod = file.slice(0, -3);
    if (mod === "auth") continue; // Convex Auth's own signIn/signOut, exercised in the sign-up tests
    const src = readFileSync(join(dir, file), "utf8");
    // Phase 7b reviews (M2, Nov 18): a function made with an aliased wrapper (`import { query as rawQuery }`: platform.otherInvites,
    // clients.canSignUp) was never found, so the tests never called it. Every alias of query/mutation/action counts too.
    const wrappers = ["query", "mutation", "action", "tokenAction", ...[...src.matchAll(/\b(?:query|mutation|action) as (\w+)/g)].map((a) => a[1]), ...[...src.matchAll(/\b(raw(?:Query|Mutation|Action))\b/g)].map((a) => a[1])];
    const made = new RegExp(`^export const (\\w+) = (${[...new Set(wrappers)].join("|")})\\(`, "gm");
    for (const m of src.matchAll(made)) out.push({ key: `${mod}.${m[1]}`, ref: (anyApi as any)[mod][m[1]] });
  }
  return out;
}

export async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const owner = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
    const stranger = await ctx.db.insert("users", { email: "nobody@example.com", name: "Nobody" });
    const client = await ctx.db.insert("users", { email: "client@example.com", name: "Client", role: "client" });
    const sess = async (userId: Id<"users">) => `${userId}|${await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 3_600_000 })}`;
    const projectId = await ctx.db.insert("projects", { name: "P", createdAt: 0, keyDates: [{ label: "Cut 1 due", date: "2030-01-05" }] });
    const videoId = await ctx.db.insert("videos", { projectId, title: "V", createdAt: 0, updatedAt: 0 });
    const versionId = await ctx.db.insert("versions", { videoId, number: 1, status: "ready", bunnyGuid: "g", fileName: "a.mp4", startTimecode: "01:00:00:00", createdAt: 0 } as never);
    const noteId = await ctx.db.insert("notes", { versionId, videoId, kind: "general", text: "n", status: "open", authorName: "Heston", createdAt: 0, updatedAt: 0 } as never);
    const replyId = await ctx.db.insert("replies", { noteId, text: "r", authorName: "Claude", createdAt: 0, hidden: true });
    const fileId = await ctx.db.insert("dropFiles", { pathLower: "/x.mp4", pathDisplay: "/x.mp4", rev: "r", size: 1, status: "flagged", firstSeenAt: 0, lastChangeAt: 0, checks: 0 } as never);
    const inviteId = await ctx.db.insert("invites", { email: "client@example.com", createdAt: 0, acceptedAt: 0, userId: client });
    const keyId = await ctx.db.insert("connectorKeys", { hash: "h", prefix: "wr_x", label: "k", createdAt: 0 } as never);
    const shareId = await ctx.db.insert("shares", { token: "tok", kind: "video", videoId, access: "view", who: "link", allVersions: true, downloads: false, emailNewVersions: false, createdAt: 0, createdBy: owner });
    const storageId = await ctx.storage.store(new Blob(["x"]));
    const docId = await ctx.db.insert("wsDocuments", { number: 1, title: "D", status: "draft", currentVersion: 1, createdAt: 0, updatedAt: 0 });
    const wsKeyId = await ctx.db.insert("wsConnectorKeys", { hash: "x", prefix: "ws_x", label: "t", createdAt: 0 });
    // Phase 8a (review: real records, so another business's owner is tried on them in isolation.test.ts)
    const portalKeyId = await ctx.db.insert("portalKeys", { hash: "p", prefix: "wp_x", label: "k", createdAt: 0 } as never);
    const pendingId = await ctx.db.insert("pendingActions", { kind: "note.send", targetId: "x", summary: "Send", said: "yes", hash: "h", status: "waiting", requestedAt: 0, expiresAt: 9e15 } as never);
    const wsVersionId = await ctx.db.insert("wsVersions", { documentId: docId, number: 1, fileId: storageId, fileName: "a.pdf", fileSha256: "0", fileBytes: 1, pages: [{ width: 612, height: 792, rotate: 0 }], signers: [], boxes: [], signingOrder: "any", createdAt: 0, updatedAt: 0 });
    const clientRecId = await ctx.db.insert("clients", { name: "Harbor", createdAt: 0 });
    const personId = await ctx.db.insert("clientPeople", { clientId: clientRecId, email: "client@example.com", role: "signer", createdAt: 0 });
    const inboxItemId = await ctx.db.insert("inboxItems", { clientId: clientRecId, email: "client@example.com", kind: "note", title: "Hello", text: "x", source: { module: "inbox", id: "n" }, key: "note:n:client@example.com", createdAt: 0 });
    const inboxNoteId = await ctx.db.insert("inboxNotes", { clientId: clientRecId, title: "Hello", text: "x", status: "draft", draftedBy: "owner", createdAt: 0, updatedAt: 0 });
    const requestId = await ctx.db.insert("wsRequests", { documentId: docId, what: "approve", versionNumber: 1, said: "x", status: "pending", createdAt: Date.now() });
    const buildId = await ctx.db.insert("wsBuilds", { title: "B", blocks: [], fields: {}, style: {}, signers: [], createdAt: 0, updatedAt: 0 });
    const templateId = await ctx.db.insert("wsTemplates", { name: "T", blocks: [], fields: {}, style: {}, createdAt: 0, updatedAt: 0 });
    const clauseId = await ctx.db.insert("wsClauses", { title: "C", body: {}, initials: false, createdAt: 0, updatedAt: 0 });
    const styleId = await ctx.db.insert("wsStyles", { name: "S", style: {}, isDefault: false, createdAt: 0, updatedAt: 0 });
    const deliveryFileId = await ctx.db.insert("deliveryFiles", { projectId, name: "F.mov", kind: "dropbox", dropboxPath: "/f.mov", createdAt: 0 });
    const invoiceId = await ctx.db.insert("invoices", { projectId, kind: "other", title: "T", billTo: { name: "A", email: "a@b.co" }, lines: [], dueDate: "2030-01-01", status: "draft", totalCents: 0, amountPaidCents: 0, amountRemainingCents: 0, history: [], createdAt: 0, updatedAt: 0 });
    const planId = await ctx.db.insert("plans", { name: "P", amountCents: 1000, interval: "month", intervalCount: 1, stripe: { accountId: "acct_x", productId: "prod_x", priceId: "price_x", livemode: false }, createdAt: 0, updatedAt: 0 });
    const productId = await ctx.db.insert("products", { name: "Half-day shoot", amountCents: 120000, stripe: { accountId: "acct_x", productId: "prod_i", priceId: "price_i", livemode: false }, createdAt: 0, updatedAt: 0 }); // Nov 21
    const subscriptionId = await ctx.db.insert("subscriptions", { planId, priceId: "price_x", planName: "P", amountCents: 1000, interval: "month", intervalCount: 1, billTo: { name: "A", email: "a@b.co" }, status: "incomplete", startDate: "2030-01-01", firstInvoice: "now", payToken: "subtokensubtoken01", stripe: { accountId: "acct_x", customerId: "cus_x", subscriptionId: "sub_x", livemode: false }, history: [], createdAt: 0, updatedAt: 0 });
    const dealId = await ctx.db.insert("deals", { title: "D", stage: "lead", source: "hand", history: [], createdAt: 0, updatedAt: 0 });
    const followUpId = await ctx.db.insert("followUps", { who: "A", about: "B", due: "2030-01-01", createdAt: 0 });
    const estimateId = await ctx.db.insert("estimates", { title: "E", scope: "", input: {}, rates: {}, result: { lines: [] }, createdAt: 0, updatedAt: 0 });
    const entryId = await ctx.db.insert("ledgerEntries", { projectId, kind: "hours", hours: 1, date: "2030-01-01", createdAt: 0 });
    const quoteId = await ctx.db.insert("quotes", { number: "X-Q-0001", seq: 1, status: "draft", contact: { name: "A", email: "a@b.co" }, title: "T", lines: [], deposit: { kind: "percent", value: 25 }, validUntil: "2030-01-01", totalCents: 0, history: [], createdAt: 0, updatedAt: 0 });
    const proposalId = await ctx.db.insert("proposals", { buildId, number: "X-P-0001", seq: 1, status: "draft", history: [], createdAt: 0, updatedAt: 0 });
    const offerPersonId = await ctx.db.insert("offerRecipients", { quoteId, email: "p@x.example", token: "matrixmatrixmatrixmatrix", sentAt: 0, opens: 0 }); // D149
    const vendorId = await ctx.db.insert("vendors", { name: "V", email: "v@x.example", roles: [], rates: [], createdAt: 0, updatedAt: 0 });
    const bookingId = await ctx.db.insert("vendorBookings", { vendorId, projectId, role: "Shooter", start: "2030-01-01", end: "2030-01-02", rate: { cents: 100000, unit: "day" }, status: "offered", offeredAt: 0, createdAt: 0, updatedAt: 0 });
    const businessId = (await ctx.db.query("businesses").first())?._id ?? await ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 }); // MT3: the one the records above end up in, so its vendor meets each function's own check, not just the wall between businesses
    const briefingId = await ctx.db.insert("briefings", { buildId, projectId, bookingId, status: "draft", history: [], createdAt: 0, updatedAt: 0 });
    const vendorInvoiceId = await ctx.db.insert("vendorInvoices", { vendorId, bookingId, projectId, number: "INV-0001", mode: "hours", hours: [], lines: [], rate: { cents: 1, unit: "day" }, totalCents: 0, status: "draft", createdAt: 0, updatedAt: 0 });
    const shootId = await ctx.db.insert("shoots", { projectId, date: "2030-01-02", call: "07:00", location: "X", prepare: [], crew: [], status: "scheduled", history: [], createdAt: 0, updatedAt: 0 });
    const gearId = await ctx.db.insert("gear", { name: "Matrix camera", kind: "camera", serial: "SN-1234567", status: "in_service", insuredCents: 100000, createdAt: 0, updatedAt: 0 });
    await ctx.db.insert("gearMaintenance", { gearId, date: "2030-01-01", what: "Cleaned", nextDue: "2030-06-01", createdAt: 0 });
    await ctx.db.insert("gearBookings", { gearId, shootId, createdAt: 0 });
    // Nov 16: a shot list linked to the shoot, with a setup and a shot.
    const shotListId = await ctx.db.insert("shotLists", { projectId, shootId, createdAt: 0, updatedAt: 0 });
    const shotSetupId = await ctx.db.insert("shotSetups", { listId: shotListId, order: 1, code: "M-01", title: "Lobby", createdAt: 0 });
    const shotId = await ctx.db.insert("shots", { listId: shotListId, setupId: shotSetupId, order: 1, number: 1, text: "Exterior", createdAt: 0 });
    // 5i–5k (Nov 17): a release on the shoot, a packing list with a line, a place.
    const releaseId = await ctx.db.insert("releases", { shootId, projectId, kind: "talent", name: "Riley", email: "riley@x.example", shotIds: [shotId], buildId, createdAt: 0, updatedAt: 0 });
    const packListId = await ctx.db.insert("packLists", { name: "Kit", createdAt: 0, updatedAt: 0 });
    const packLineId = await ctx.db.insert("packLines", { listId: packListId, order: 1, gearId, text: "Camera", qty: 1 });
    const placeId = await ctx.db.insert("places", { name: "Lobby", address: "1 Main St", tags: [], photos: [], createdAt: 0, updatedAt: 0 });
    // 5l (Nov 17): a creative doc (shared by link), a brand kit, a canvas shared with one person.
    const creativeBuild = await ctx.db.insert("wsBuilds", { title: "Treatment", kind: "creative", blocks: { type: "doc", content: [] }, fields: {}, signers: [], style: {}, createdAt: 0, updatedAt: 0 } as never);
    const creativeDocId = await ctx.db.insert("creativeDocs", { buildId: creativeBuild, kind: "treatment", projectId, createdAt: 0, updatedAt: 0 });
    const kitId = await ctx.db.insert("brandKits", { name: "Kit", brandKit: { colors: [], fonts: {}, files: [], links: [], tone: [] }, projectId, share: { token: "matrixkittoken0123456789", on: true }, createdAt: 0, updatedAt: 0 });
    const canvasId = await ctx.db.insert("canvases", { name: "Board", kind: "canvas", items: [], rev: 0, projectId, files: [], link: { token: "matrixcanvaslink01234567", on: true }, createdAt: 0, updatedAt: 0 });
    const canvasPersonId = await ctx.db.insert("canvasPeople", { canvasId, email: "client@example.com", role: "edit", token: "matrixcanvasperson012345", createdAt: 0 });
    // 5m: a task on the project (for the team), a to-do list, a task template.
    // 5n: a draft delivery on the project with its Video folder, one file and a client link.
    const deliveryId = await ctx.db.insert("deliveries", { projectId, state: "draft", changed: false, createdAt: 0, updatedAt: 0 });
    const deliveryItemId = await ctx.db.insert("deliveryItems", { deliveryId, kind: "videos", title: "Video", order: 0, published: false, createdAt: 0 });
    const deliveryAssetId = await ctx.db.insert("deliveryAssets", { deliveryId, itemId: deliveryItemId, name: "Final.mp4", source: "dropbox", dropboxPath: "/x/final.mp4", order: 1, published: false, createdAt: 0 });
    const deliveryLinkId = await ctx.db.insert("deliveryLinks", { deliveryId, token: "matrixdeliverylink012345", downloads: true, on: true, by: "client@example.com", createdAt: 0 });
    // C-097 (Dec 22): the business's own link with a comment, and an upload on its way.
    const deliveryPageLinkId = await ctx.db.insert("deliveryLinks", { deliveryId, token: "matrixdeliverypage012345", downloads: true, comments: true, on: true, by: "business", createdAt: 0 });
    const deliveryCommentId = await ctx.db.insert("deliveryComments", { deliveryId, linkId: deliveryPageLinkId, assetId: deliveryAssetId, side: "guest", name: "Pat", text: "Nice", at: 0 });
    const deliveryUploadId = await ctx.db.insert("deliveryUploads", { deliveryId, itemId: deliveryItemId, name: "b.jpg", size: 1, path: "", mode: "portal", offset: 0, status: "uploading", expiresAt: Date.now() + 86_400_000, createdAt: 0 });
    const taskId = await ctx.db.insert("tasks", { title: "Call the venue", status: "todo", priority: "normal", projectId, audience: "team", order: 1, createdAt: 0, updatedAt: 0 });
    const taskCommentId = await ctx.db.insert("taskComments", { taskId, by: { email: "crew@studio.example" }, text: "Booked.", createdAt: 0 });
    const todoListId = await ctx.db.insert("todoLists", { name: "Packing", items: [{ id: "i1", text: "Tape", done: false }], projectId, createdAt: 0, updatedAt: 0 });
    const taskTemplateId = await ctx.db.insert("taskTemplates", { name: "Tpl", items: [{ id: "t1", title: "Book crew", from: "shoot", days: -7, role: "Owner", audience: "team", priority: "normal" }], createdAt: 0, updatedAt: 0 });
    // WP Notes (M1): a team note on the project, by the owner.
    const workNoteId = await ctx.db.insert("workNotes", { authorId: owner, authorName: "Heston", title: "Lighting", snippet: "Lighting plan", private: false, projectId, clientId: clientRecId, rev: 1, createdAt: 0, updatedAt: 0 });
    await ctx.db.insert("workNoteBodies", { noteId: workNoteId, authorId: owner, private: false, body: "{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}", text: "Lighting plan" });
    // Marketing (D242): an idea, a creative kit, an article and a packet with its link on, all for the project.
    const mktIdeaId = await ctx.db.insert("mktIdeas", { title: "Rooftop", text: "Dusk", archived: false, words: "Rooftop\nDusk", projectId, rev: 1, createdAt: 0, updatedAt: 0 });
    const mktKitId = await ctx.db.insert("mktKits", { name: "Warm film", answers: {}, colors: [], lines: [], links: [], ideaIds: [mktIdeaId], projectId, rev: 1, createdAt: 0, updatedAt: 0 });
    const mktArticleId = await ctx.db.insert("mktArticles", { title: "Lobby light", summary: "", snippet: "", status: "draft", projectId, rev: 1, createdAt: 0, updatedAt: 0 });
    await ctx.db.insert("mktArticleBodies", { articleId: mktArticleId, body: "{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}", text: "Lobby light" });
    const mktPacketId = await ctx.db.insert("mktPackets", { name: "Launch", about: "", projectId, items: [{ id: "m1", kind: "words", title: "Voice", text: "Plain and warm" }], share: { token: "matrixpacketlink01234567", on: true }, rev: 1, createdAt: 0, updatedAt: 0 });
    const mktContactId = await ctx.db.insert("mktContacts", { email: "reader@x.example", name: "Reader", status: "on", how: "Asked at a shoot", consentAt: 0, key: "matrixblastkey0123456789", createdAt: 0 });
    const mktBlastId = await ctx.db.insert("mktBlasts", { subject: "Spring news", preview: "", body: "{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}", snippet: "", status: "draft", counts: { total: 0, sent: 0, failed: 0, bounced: 0, complained: 0, off: 0 }, batch: 0, beat: 0, rev: 1, createdAt: 0, updatedAt: 0 });
    // Marketing (MK2): a post for the client, with a cut from Review.
    const postId = await ctx.db.insert("posts", { title: "Launch", status: "idea", day: "2026-12-10", clientId: clientRecId, media: [{ id: "m1", source: "review", kind: "video", name: "V", versionId, projectId }], places: [], checks: { done: 1, of: 4 }, createdBy: "Heston", rev: 1, createdAt: 0, updatedAt: 0 });
    await ctx.db.insert("postBodies", { postId, caption: "Launch day", log: [] });
    // Marketing (D242): a step list, and one started from the idea with its task and its post.
    const mktFlowId = await ctx.db.insert("mktFlows", { name: "Video post", steps: [{ id: "s1", title: "Script", days: 5 }], rev: 1, createdAt: 0, updatedAt: 0 });
    const mktRunId = await ctx.db.insert("mktRuns", { flowId: mktFlowId, flowName: "Video post", title: "Rooftop", ideaId: mktIdeaId, projectId, steps: [{ id: "s1", title: "Script", taskId }], postId, createdAt: 0 });
    // Budget (D241): one of each of its records.
    const moneyAccountId = await ctx.db.insert("moneyAccounts", { name: "Checking", kind: "checking", last4: "4321", createdAt: 0 });
    const moneyImportId = await ctx.db.insert("moneyImports", { accountId: moneyAccountId, fileName: "may.csv", from: "2026-05-01", to: "2026-05-31", added: 1, filled: 0, skipped: 0, createdBy: "Heston", createdAt: 0 });
    const moneyEntryId = await ctx.db.insert("moneyEntries", { accountId: moneyAccountId, day: "2026-06-10", cents: -5999, payee: "Adobe", category: "software", projectId, tagged: "yes", source: "hand", createdBy: "Heston", createdAt: 0, updatedAt: 0 });
    const moneyRuleId = await ctx.db.insert("moneyRules", { match: "adobe", category: "software", createdAt: 0 });
    const moneyTripId = await ctx.db.insert("moneyTrips", { day: "2026-06-12", miles10: 120, purpose: "Scout", projectId, createdBy: "Heston", createdAt: 0 });
    await ctx.db.insert("moneyCategories", { key: "meals", name: "Meals" });
    await ctx.db.insert("moneyBudgets", { category: "meals", from: "2026-01", cents: 20000 });
    await ctx.db.insert("moneySettings", { setAsidePct: 25 });
    // WP Meetings (M2): a team meeting on the project, by the owner.
    const meetingId = await ctx.db.insert("meetings", { authorId: owner, authorName: "Heston", title: "Kickoff", snippet: "Kickoff plan", private: false, date: "2030-01-02", endDate: "2030-01-02", start: "09:00", end: "10:00", people: [{ name: "Gail", email: "g@x.example" }], projectId, clientId: clientRecId, rev: 1, createdAt: 0, updatedAt: 0 });
    await ctx.db.insert("meetingBodies", { meetingId, authorId: owner, private: false, body: "{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}", text: "Kickoff plan" });
    // Marketing (MK4): a connected YouTube, and the post above on its way there.
    await ctx.db.insert("socialAccounts", { platform: "youtube", appId: "matrix.apps.googleusercontent.com", appSecret: "v1.sealed.box", keysAt: 1, accountId: "UCmatrix", accountName: "Launch channel", accessToken: "v1.sealed.access", refreshToken: "v1.sealed.refresh", accessExpiresAt: 4_000_000_000_000, connectedAt: 1, connectedBy: "Heston" });
    await ctx.db.insert("postSends", { postId, platform: "youtube", format: "video", step: "upload", run: 0, nextAt: 4_000_000_000_000, tries: 0, startedAt: 1, accountId: "UCmatrix" });
    // Phase 5d step 1: booking calls: the settings and one booked call (its private link's token).
    await ctx.db.insert("callSettings", { lengthMin: 30, bufferMin: 10, aheadDays: 30, noticeHours: 4, hours: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ on: d < 5, start: "09:00", end: "17:00" })), updatedAt: 0 });
    const callToken = "matrixcalltoken0123456789";
    const callId = await ctx.db.insert("calls", { name: "Lead", email: "lead@x.example", start: Date.now() + 5 * 86_400_000, end: Date.now() + 5 * 86_400_000 + 1_800_000, tz: "America/Chicago", status: "booked", token: callToken, notice: { kind: "booked", at: 0 }, history: [], createdAt: 0, updatedAt: 0 });
    // Phase 5d step 2: a project's message thread with a message and a read, and a lead's thread.
    const threadId = await ctx.db.insert("msgThreads", { kind: "project", projectId, lastAt: 1, lastText: "Hi", lastSide: "client", lastName: "Client", createdAt: 0 });
    await ctx.db.insert("messages", { threadId, side: "client", name: "Client", email: "client@example.com", text: "Hi", files: [], createdAt: 1 });
    await ctx.db.insert("msgReads", { threadId, who: "client@example.com", name: "Client", readAt: 1 });
    await ctx.db.insert("msgThreads", { kind: "lead", token: "matrixleadthreadtoken0123", leadName: "Lead", leadEmail: "lead@x.example", lastAt: 1, lastText: "", createdAt: 0 });
    const fileRequestId = await ctx.db.insert("fileRequests", { projectId, title: "X", due: "2030-01-02", folder: "/File requests/X/P/X", remind: false, status: "open", files: [], history: [], createdAt: 0, updatedAt: 0 });
    const fileUploadId = await ctx.db.insert("fileUploads", { requestId: fileRequestId, email: "client@example.com", name: "x.pdf", size: 10, path: "/File requests/X/P/X/x.pdf", mode: "direct", offset: 0, status: "uploading", expiresAt: Date.now() + 3_600_000, createdAt: 0 });
    const briefId = await ctx.db.insert("briefs", { projectId, questions: { steps: [] }, answers: {}, step: 0, status: "sent", sentAt: 0, submits: 0, history: [], createdAt: 0, updatedAt: 0 });
    // Phase 5: a testimonial, and a raw footage offer on the project.
    const testimonialId = await ctx.db.insert("testimonials", { noteId: inboxNoteId, projectId, email: "client@example.com", name: "Client", working: "w", film: "f", permission: false, createdAt: 0, updatedAt: 0 });
    await ctx.db.insert("footageStorage", { projectId, priceCents: 10000, offeredAt: 0, keepUntil: "2030-01-01", status: "offered", history: [], createdAt: 0, updatedAt: 0 });
    // D133 (Phase 5): a vendor login with its own vendor record in this business (not booked on anything), the matrix's
    // fourth caller. It proves a vendor is refused everything outside the vendor side; vendor-against-vendor checks are in
    // vendorPortal.test.ts.
    const vendorUser = await ctx.db.insert("users", { email: "vee@x.example", name: "Vee", role: "vendor" });
    const vendorMemberId = await ctx.db.insert("memberships", { businessId, email: "vee@x.example", userId: vendorUser, role: "vendor", createdAt: 0 });
    await ctx.db.insert("vendors", { businessId, name: "Vee", email: "vee@x.example", roles: [], rates: [], createdAt: 0, updatedAt: 0 });
    // Phase 5b step 3: a call sheet for the shoot, sent to the invited client (who isn't on the project's shares, so the
    // client reader still answers null for them: the matrix proves nobody else gets it; callSheets.test.ts proves who does).
    const csBuild = await ctx.db.insert("wsBuilds", { title: "CS", blocks: { type: "doc", content: [] }, fields: {}, style: {}, signers: [], kind: "callsheet", createdAt: 0, updatedAt: 0 });
    const callSheetId = await ctx.db.insert("callSheets", { shootId, projectId, buildId: csBuild, how: "blank", status: "sent", sentAt: 0, updates: 0,
      recipients: [{ id: "client:client@example.com", kind: "client", name: "Client", email: "client@example.com", on: true, sentAt: 0, addedAt: 0 }, { id: `crew:${bookingId}`, kind: "crew", name: "V", email: "v@x.example", vendorId, bookingId, on: true, sentAt: 0, addedAt: 0 },
        { id: "guest:matrix", kind: "guest", name: "Gail", email: "gail@x.example", role: "Talent", on: true, sentAt: 0, addedAt: 0 },
        { id: "guest:invited", kind: "guest", name: "Ivy", email: "ivy@x.example", role: "Talent", on: true, sentAt: 1, addedAt: 0 }],
      // Nov 16 (review L2): a Shot list block, so the reader paths run readerShots in the matrix too.
      sent: { title: "CS", page: { type: "doc", content: [{ type: "shotlist", attrs: { listId: null, crewTick: true, snap: null } }] }, fields: {}, style: {}, at: 0, round: 0 }, history: [], createdAt: 0, updatedAt: 0 });
    // Phase 5b step 5: a Google Calendar connection with one event, and the shoot moved in Google (its Dashboard note).
    await ctx.db.insert("calendars", { businessId, email: "heston@gmail.example", refreshToken: "rt", calendarId: "cal@x", calendarName: "Wrangler", inviteVendors: true, inviteClient: false, connectedAt: 0,
      list: [{ id: "cal@x", name: "Wrangler", color: 0, on: true, writable: true, primary: true }] });
    const calendarEventId = await ctx.db.insert("calendarEvents", { businessId, kind: "google", calendarId: "cal@x", googleId: "pevabc123", title: "Team call", date: "2030-01-02", endDate: "2030-01-02", start: "10:00", end: "11:00",
      guests: [{ email: "g@x.example" }], gUpdated: 1, syncedAt: 0, createdAt: 0, prev: { date: "2030-01-01", endDate: "2030-01-01", start: "10:00", end: "11:00", at: Date.now(), notify: false } });
    await ctx.db.patch(shootId, { googleMove: { at: 0, was: { date: "2030-01-01", call: "07:00", location: "X" } }, dragUndo: { at: Date.now(), was: { date: "2030-01-01", call: "07:00", wrap: null, moved: null, confirmed: null, notify: false } } });
    // Phase 5b step 4 (D127): a call-sheet guest, signed in, on that sheet: the matrix's fifth caller. It proves a guest login
    // is refused everything but its own three guest functions; callSheetGuests.test.ts proves what those answer.
    const guestToken = "matrixguesttoken0123456789";
    await ctx.db.insert("guestPasses", { businessId, callSheetId, personId: "guest:matrix", email: "gail@x.example", token: guestToken, createdAt: 0 });
    const guestUser = await ctx.db.insert("users", { email: "gail@x.example", name: "Gail", role: "guest" });
    // Review test gap: a guest whose email also has a client invite (not yet accepted: no membership, no password). The
    // invite gives the guest login no client powers; it stays a guest until the email signs up and is proved.
    await ctx.db.insert("guestPasses", { businessId, callSheetId, personId: "guest:invited", email: "ivy@x.example", token: "matrixinvitedtoken01234567", createdAt: 0, sentAt: 1 });
    const invitedGuest = await ctx.db.insert("users", { email: "ivy@x.example", name: "Ivy", role: "guest" });
    await ctx.db.insert("invites", { email: "ivy@x.example", createdAt: 0 });
    // Phase 5e step 1: the team. A pending invite, and one team member of each role (the role's suggested switches; the
    // Editor assigned to no project). The access test calls every function as each of them.
    const { SUGGESTED } = await import("../convex/lib/perms");
    // The default business (untagged records are its records), made here if the setup has none, so the team sees what the owner sees.
    const teamBiz = (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "wrangler")).unique())?._id
      ?? await ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 });
    const teamInviteId = await ctx.db.insert("teamInvites", { businessId: teamBiz, email: "jules@x.example", teamRole: "editor", tokenHash: "h", invitedBy: "Heston", createdAt: 0, sentAt: 0, expiresAt: Date.now() + 86_400_000 });
    const teamUser = async (email: string, teamRole: "producer" | "editor" | "bookkeeper") => {
      const u = await ctx.db.insert("users", { email, name: teamRole, role: "team", emailVerificationTime: 0 });
      const m = await ctx.db.insert("memberships", { businessId: teamBiz, email, userId: u, role: "team", teamRole, perms: { ...SUGGESTED[teamRole] }, createdAt: 0 });
      return { sub: await sess(u), m };
    };
    const producer = await teamUser("team-producer@x.example", "producer");
    const editor = await teamUser("team-editor@x.example", "editor");
    const bookkeeper = await teamUser("team-bookkeeper@x.example", "bookkeeper");
    // Channels (Dec 22): a team channel the producer made, with the vendor in it and one message; and the project's channel.
    const channelId = await ctx.db.insert("channels", { businessId: teamBiz, kind: "team", name: "Gear", makerId: producer.m, seq: 1, lastAt: 1, lastText: "Batteries", lastName: "producer", createdAt: 0 });
    for (const memberId of [producer.m, vendorMemberId]) await ctx.db.insert("channelMembers", { businessId: teamBiz, channelId, memberId, fromSeq: 0, addedAt: 0 });
    await ctx.db.insert("channelMessages", { businessId: teamBiz, channelId, seq: 1, memberId: producer.m, role: "team", name: "producer", text: "Batteries", files: [], shared: false, createdAt: 1 });
    await ctx.db.insert("channelReads", { businessId: teamBiz, channelId, memberId: producer.m, readSeq: 1, readAt: 1 });
    const channelPinId = await ctx.db.insert("channelPins", { businessId: teamBiz, channelId, link: { label: "Gear list", url: "https://gear.example.org/" }, memberId: producer.m, createdAt: 1 });
    await ctx.db.insert("channels", { businessId: teamBiz, kind: "project", projectId, seq: 0, lastAt: 0, lastText: "", createdAt: 0 });
    const bellItemId = await ctx.db.insert("bellItems", { businessId: teamBiz, userId: owner, kind: "notes", title: "Matrix", key: "matrix", at: 0 });
    // Phase 5e step 6: an export ready to download, and a finished deletion whose safety-net export the admins keep
    const dataExportId = await ctx.db.insert("dataExports", { businessId: teamBiz, status: "ready", requestedAt: 0, requestedBy: owner, fileId: storageId, bytes: 1, readyAt: 0, expiresAt: Date.now() + 86_400_000 });
    const deletionId = await ctx.db.insert("businessDeletions", { businessId: teamBiz, name: "Gone Films", ownerEmail: "gone@x.example", requestedBy: "Gone", requestedAt: 0, deleteAt: 0, status: "done", finalExportId: storageId, finalBytes: 1, purgeAt: Date.now() + 86_400_000 });
    // C-153 (Dec 23): one of the owner's pictures, in a folder; both on the shoot.
    const pictureFolderId = await ctx.db.insert("pictureFolders", { businessId: teamBiz, name: "Lobby", byId: owner, count: 1, createdAt: 0 });
    const pictureId = await ctx.db.insert("pictures", { businessId: teamBiz, folderId: pictureFolderId, byId: owner, by: "Heston", key: "matrixpicture01", tool: "viewfinder", name: "Lobby wide", facts: ["35 mm"], at: 1, storageId: await ctx.storage.store(new Blob(["p"])), size: 1, w: 1, h: 1, createdAt: 0 });
    for (const what of [{ pictureId }, { folderId: pictureFolderId }]) await ctx.db.insert("pictureLinks", { businessId: teamBiz, ...what, kind: "shoot", itemId: shootId, createdAt: 0 });
    // C-166 (Dec 23): a recipe and a LUT of the owner's.
    await ctx.db.insert("recipes", { businessId: teamBiz, key: "matrixrecipe01", name: "Warm", recipe: "{\"ev\":0}", starBy: [], byId: owner, by: "Heston", at: 1, createdAt: 0 });
    await ctx.db.insert("luts", { businessId: teamBiz, key: "matrixlut01", name: "Print", points: 2, storageId: await ctx.storage.store(new Blob(["l"])), size: 1, byId: owner, by: "Heston", at: 1, createdAt: 0 });
    // C-168 (Dec 23): a Sun Planner view of the owner's, saved to the shoot.
    const sunViewId = await ctx.db.insert("sunViews", { businessId: teamBiz, name: "Matrix sun", shootId, ...SUN_VIEW, zone: "America/Chicago", byId: owner, by: "Heston", at: 1, createdAt: 0 });
    const mktIds = { sunViewId, pictureId,pictureFolderId, postId, mktFlowId, mktRunId, mktContactId, mktBlastId, mktIdeaId, mktKitId, mktArticleId, mktPacketId };
    return { ...mktIds, channelId, channelPinId, vendorMemberId, moneyAccountId, moneyImportId, moneyEntryId, moneyRuleId, moneyTripId, workNoteId, meetingId, shotListId, shotSetupId, shotId, releaseId, packListId, packLineId, placeId, creativeDocId, kitId, canvasId, canvasPersonId, taskId, taskCommentId, todoListId, taskTemplateId, deliveryId, deliveryItemId, deliveryAssetId, deliveryLinkId, deliveryPageLinkId, deliveryCommentId, deliveryUploadId, teamInviteId, bellItemId, dataExportId, deletionId, teamMemberId: producer.m, producerSub: producer.sub, editorSub: editor.sub, bookkeeperSub: bookkeeper.sub, threadId, callId, callToken, gearId, offerPersonId, calendarEventId, guestToken, guestInvitedSub: await sess(invitedGuest), guestSub: await sess(guestUser), callSheetId, testimonialId, vendorSub: await sess(vendorUser), briefId, fileRequestId, fileUploadId, shootId, vendorInvoiceId, businessId, briefingId, bookingId, vendorId, proposalId, quoteId, dealId, followUpId, estimateId, entryId, subscriptionId, planId, productId, invoiceId, deliveryFileId, clientRecId, personId, inboxItemId, inboxNoteId, requestId, buildId, templateId, clauseId, styleId, docId, wsVersionId, wsKeyId, portalKeyId, pendingId, projectId, videoId, versionId, noteId, fileId, inviteId, keyId, storageId, shareId, replyId, ownerSub: await sess(owner), strangerSub: await sess(stranger), clientSub: await sess(client) };
  });
  return { t, ids };
}

// Call a function of any kind the way the page would.
export async function call(t: ReturnType<typeof convexTest>, ref: any, args: Record<string, unknown>, kind: string) {
  const path = `${ref[Symbol.for("functionName")] ?? ""}`;
  void path;
  // convex-test picks the runner by the registered function's kind; try each.
  try { return await (t as any).query(ref, args); } catch (e) { if (!/not a query|is a (mutation|action)/i.test(String(e))) throw e; }
  try { return await (t as any).mutation(ref, args); } catch (e) { if (!/not a mutation|is an? (query|action)/i.test(String(e))) throw e; }
  return await (t as any).action(ref, args);
  void kind;
}

