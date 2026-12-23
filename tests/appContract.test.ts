// App build N2 (Dec 17): the app contract. The iPhone and Mac apps (heston-cyber/wrangler-portal-apps) call these backend
// functions; the apps' list is mobile/src/portal/api.ts there. Phones keep an app version for weeks, so a portal release
// must not rename, remove, hide or change the arguments of one of them. This test fails the build when it does.
// Keep this list and the apps' api.ts in step: the app thread adds a function to both in the same change.
import { describe, expect, test } from "vitest";

/** An argument the app sends: its type, and whether the app always sends it. */
type Arg = { type: "string" | "number" | "boolean" | "any" | "object" | "strings" | "numbers" | "objects" | `id:${string}` | `ids:${string}` | `oneOf:${string}` | `orNull:${string}` | "share"; optional?: boolean };
type Fn = { kind: "query" | "mutation" | "action"; args: Record<string, Arg> };

/** The share link the app is looking through (convex/lib/viewer.ts shareArg; the apps' ShareRef). */
const SHARE: Arg = { type: "share", optional: true };

/** What the app's owner Search sheet reads from library.overview (Dec 19, app thread). */
export const OWNER_SEARCH_FIELDS = {
  projects: ["_id", "name", "jobNumber", "client", "updatedAt", "videoCount"],
  videos: ["_id", "title", "projectId", "updatedAt", "lastOpenedAt"],
};

/** What the app's Light Meter reads from production.shoots (upcoming and past) and gear.list (Dec 22, Production tools thread). */
export const METER_FIELDS = { shoots: ["_id", "project", "date"], gear: ["_id", "name", "kind", "status"] };

/** An event as the app's event sheet sends it (calendarSync create and update). */
const EVENT: Record<string, Arg> = {
  title: { type: "string" }, date: { type: "string" }, endDate: { type: "string" }, start: { type: "string", optional: true }, end: { type: "string", optional: true },
  location: { type: "string", optional: true }, guests: { type: "strings" }, shootId: { type: "string", optional: true }, projectId: { type: "string", optional: true },
  description: { type: "string", optional: true }, repeat: { type: "string", optional: true }, reminders: { type: "numbers", optional: true }, busy: { type: "boolean", optional: true },
  visibility: { type: "oneOf:default,public,private", optional: true }, conference: { type: "oneOf:meet,zoom,none", optional: true },
};

/** What a picture or a folder of them can be linked to (the C-153 contract). */
const PICTURE_ON: Arg = { type: "oneOf:project,shoot,task,canvas,client,lead,place,shotList,creativeDoc,todoList,note,meeting" };

export const APP_CONTRACT: Record<string, Fn> = {
  // N1 (apps repo mobile/src/portal/api.ts, checked at portal 496e124)
  "users:me": { kind: "query", args: {} },
  "setup:next": { kind: "query", args: {} }, // first-time setup (Dec 22): the page after the app's own steps
  "business:brand": { kind: "query", args: {} },
  "shares:mine": { kind: "query", args: {} },
  "library:video": { kind: "query", args: { videoId: { type: "id:videos" }, share: SHARE } },
  "approvals:approve": { kind: "mutation", args: { versionId: { type: "id:versions" }, share: SHARE } },
  "approvals:forVideo": { kind: "query", args: { videoId: { type: "id:videos" }, share: SHARE } },
  "security:seenDevice": { kind: "mutation", args: { deviceKey: { type: "string" }, label: { type: "string" }, app: { type: "boolean", optional: true } } },
  "handBack:unlockWithPin": { kind: "mutation", args: { pin: { type: "string" } } },
  "inbox:unreadCount": { kind: "query", args: {} },
  "bell:unread": { kind: "query", args: {} },
  "messages:mine": { kind: "query", args: {} },
  "messages:clientThreadPage": { kind: "query", args: { threadId: { type: "string" }, before: { type: "number", optional: true } } },
  "messages:clientSend": { kind: "mutation", args: { threadId: { type: "id:msgThreads", optional: true }, projectId: { type: "id:projects", optional: true }, text: { type: "string" } } },
  "messages:read": { kind: "mutation", args: { threadId: { type: "id:msgThreads" } } },
  "messages:threads": { kind: "query", args: { q: { type: "string", optional: true } } },
  "messages:thread": { kind: "query", args: { threadId: { type: "string" }, before: { type: "number", optional: true } } },
  "messages:send": { kind: "mutation", args: { threadId: { type: "id:msgThreads" }, text: { type: "string" } } },
  "delivery:forClient": { kind: "query", args: {} },
  "delivery:assetUrl": { kind: "action", args: { assetId: { type: "id:deliveryAssets" }, token: { type: "string", optional: true } } },
  "delivery:downloaded": { kind: "mutation", args: { assetId: { type: "id:deliveryAssets" }, token: { type: "string", optional: true } } },
  "work:mine": { kind: "query", args: {} },
  "work:done": { kind: "mutation", args: { taskId: { type: "string" }, done: { type: "boolean" } } },
  "calendarSync:range": { kind: "query", args: { from: { type: "string" }, to: { type: "string" }, also: { type: "strings", optional: true } } }, // `also`: calendars a part of WP shows that the main calendar hides (C-174)
  "calendarSync:readForPart": { kind: "mutation", args: { calendarId: { type: "string" } } },
  "posts:range": { kind: "query", args: { from: { type: "string" }, to: { type: "string" } } }, // Marketing on the calendar (C-174): id, title, day, time
  "overviews:clients": { kind: "query", args: {} }, // the Clients dashboard: tiles.active, .leads, .followUps, .testimonials and empty
  "notes:forVersion": { kind: "query", args: { versionId: { type: "id:versions" }, share: SHARE } },
  "notes:create": { kind: "mutation", args: { versionId: { type: "id:versions" }, kind: { type: "oneOf:frame,range,general" }, inFrame: { type: "number", optional: true }, outFrame: { type: "number", optional: true }, text: { type: "string" }, share: SHARE,
    // Dec 19 (app thread): drawn notes and the owner's Shared switch.
    drawing: { type: "any", optional: true }, drawFrame: { type: "number", optional: true }, shared: { type: "boolean", optional: true },
    // Dec 19 (app thread): voice notes (the recording's storage id, words and pointers; notes.ts voiceArg).
    voice: { type: "object", optional: true } } }, // its fields: VOICE below
  // Dec 19 (app thread): voice notes: upload, transcribe, throw a draft away.
  "notes:voiceUploadUrl": { kind: "mutation", args: { versionId: { type: "id:versions", optional: true }, share: SHARE } },
  "notes:discardVoice": { kind: "mutation", args: { storageId: { type: "id:_storage" }, versionId: { type: "id:versions", optional: true }, share: SHARE } },
  "transcribe:voiceWords": { kind: "action", args: { storageId: { type: "id:_storage" }, mime: { type: "string" }, versionId: { type: "id:versions", optional: true }, share: SHARE } },
  // Dec 19 (app thread, W2): the account's settings (the phone tab bar's "createTap", and the rest).
  "prefs:mine": { kind: "query", args: {} },
  // Dec 19 (app thread, C-037): the Dashboard widgets' layout is saved with prefs "dashWidgets".
  "prefs:set": { kind: "mutation", args: { key: { type: "string" }, value: { type: "any" } } },
  // Dec 19 calendar round (C-041..C-048, apps 79f083c): the app's event sheet makes, edits and deletes events.
  "calendarSync:create": { kind: "mutation", args: { ...EVENT, calendarId: { type: "string", optional: true } } },
  "calendarSync:update": { kind: "mutation", args: { eventId: { type: "string" }, ...EVENT, notify: { type: "boolean" } } },
  "calendarSync:remove": { kind: "mutation", args: { eventId: { type: "string" } } },
  // C-062 (Dec 19, app thread): the Manage Calendars sheet shows or hides the main Google account's calendars.
  "calendarSync:setShown": { kind: "mutation", args: { calendarId: { type: "string" }, on: { type: "boolean" } } },
  // C-058 (Dec 19): the calendars manager (more Google accounts, Apple calendars). calendarSync:range also returns
  // `extra` (the added accounts' calendars), and create's calendarId may be one of theirs ("acct:...").
  // Dec 19 (C-061, app thread): the Share button on a cut makes and manages review links (shares.ts), owner and team.
  "shares:forTarget": { kind: "query", args: { target: { type: "object" } } }, // its fields: SHARE_TARGET below
  "shares:list": { kind: "query", args: {} },
  // Dec 19 (C-060, app thread): the cut page's "..." menu.
  "library:renameVideo": { kind: "mutation", args: { videoId: { type: "id:videos" }, title: { type: "string" } } },
  "library:moveVideo": { kind: "mutation", args: { videoId: { type: "id:videos" }, projectId: { type: "id:projects" } } },
  "library:deleteVideo": { kind: "mutation", args: { videoId: { type: "id:videos" } } },
  "shares:create": { kind: "mutation", args: { target: { type: "object" }, who: { type: "oneOf:link,invited" }, emails: { type: "strings", optional: true },
    access: { type: "oneOf:view,comment" }, allVersions: { type: "boolean" }, downloads: { type: "boolean" }, emailNewVersions: { type: "boolean" },
    expiresAt: { type: "number", optional: true }, passcode: { type: "string", optional: true }, notifyDownloads: { type: "boolean", optional: true } } },
  "shares:update": { kind: "mutation", args: { shareId: { type: "id:shares" }, access: { type: "oneOf:view,comment", optional: true }, allVersions: { type: "boolean", optional: true },
    downloads: { type: "boolean", optional: true }, emailNewVersions: { type: "boolean", optional: true }, notifyDownloads: { type: "boolean", optional: true },
    expiresAt: { type: "orNull:number", optional: true }, passcode: { type: "orNull:string", optional: true } } },
  "shares:setOff": { kind: "mutation", args: { shareId: { type: "id:shares" }, off: { type: "boolean" } } },
  "shares:remove": { kind: "mutation", args: { shareId: { type: "id:shares" } } },
  // C-057 (Dec 19): a project's board (boards.ts). Updates and files are the task's own (work:comment, work:get,
  // work:attachUrl, work:attach with its Files column).
  "boards:get": { kind: "query", args: { projectId: { type: "string" } } },
  "boards:item": { kind: "query", args: { taskId: { type: "string" } } },
  "boards:people": { kind: "query", args: {} },
  "boards:activity": { kind: "query", args: { projectId: { type: "string" }, taskId: { type: "string", optional: true } } },
  "boards:exportRows": { kind: "query", args: { projectId: { type: "string" } } },
  "boards:addGroup": { kind: "mutation", args: { projectId: { type: "string" }, name: { type: "string", optional: true }, color: { type: "string", optional: true }, top: { type: "boolean", optional: true } } },
  "boards:updateGroup": { kind: "mutation", args: { projectId: { type: "string" }, groupId: { type: "string" }, name: { type: "string", optional: true }, color: { type: "string", optional: true } } },
  "boards:moveGroup": { kind: "mutation", args: { projectId: { type: "string" }, groupId: { type: "string" }, before: { type: "orNull:string", optional: true } } },
  "boards:removeGroup": { kind: "mutation", args: { projectId: { type: "string" }, groupId: { type: "string" }, moveTo: { type: "string", optional: true } } },
  "boards:addColumn": { kind: "mutation", args: { projectId: { type: "string" }, sub: { type: "boolean", optional: true }, kind: { type: "oneOf:status,people,date,text,number,timeline,tags,checkbox,files,dropdown" }, name: { type: "string", optional: true }, after: { type: "string", optional: true } } },
  "boards:updateColumn": { kind: "mutation", args: { projectId: { type: "string" }, sub: { type: "boolean", optional: true }, columnId: { type: "string" }, name: { type: "string", optional: true }, description: { type: "string", optional: true },
    width: { type: "orNull:number", optional: true }, hidden: { type: "boolean", optional: true }, labels: { type: "objects", optional: true }, unit: { type: "string", optional: true } } },
  "boards:moveColumn": { kind: "mutation", args: { projectId: { type: "string" }, sub: { type: "boolean", optional: true }, columnId: { type: "string" }, before: { type: "orNull:string", optional: true } } },
  "boards:removeColumn": { kind: "mutation", args: { projectId: { type: "string" }, sub: { type: "boolean", optional: true }, columnId: { type: "string" } } },
  "boards:addItem": { kind: "mutation", args: { projectId: { type: "string" }, name: { type: "string" }, groupId: { type: "string", optional: true }, parentId: { type: "string", optional: true }, top: { type: "boolean", optional: true } } },
  "boards:moveItem": { kind: "mutation", args: { taskId: { type: "string" }, groupId: { type: "string", optional: true }, before: { type: "orNull:string", optional: true } } },
  "work:get": { kind: "query", args: { taskId: { type: "string" } } },
  "work:update": { kind: "mutation", args: { taskId: { type: "string" }, title: { type: "string", optional: true }, notes: { type: "string", optional: true } } },
  "work:remove": { kind: "mutation", args: { taskId: { type: "string" } } },
  "work:comment": { kind: "mutation", args: { taskId: { type: "string" }, text: { type: "string" } } },
  "work:attachUrl": { kind: "mutation", args: { taskId: { type: "string" } } },
  "work:attach": { kind: "mutation", args: { taskId: { type: "string" }, storageId: { type: "id:_storage" }, name: { type: "string" }, column: { type: "string", optional: true } } },
  "boards:setCell": { kind: "mutation", args: { taskId: { type: "string" }, columnId: { type: "string" }, value: { type: "any" } } },
  // Dec 19 (Manager round C-050..C-056): to-do lists in the app (lists.ts).
  "lists:mine": { kind: "query", args: {} },
  "lists:get": { kind: "query", args: { listId: { type: "string" } } },
  "lists:smart": { kind: "query", args: { kind: { type: "oneOf:today,scheduled,all,flagged,urgent,completed" } } },
  "lists:forTask": { kind: "query", args: { taskId: { type: "string" } } },
  "lists:templates": { kind: "query", args: {} },
  "lists:create": { kind: "mutation", args: { name: { type: "string" }, color: { type: "number", optional: true }, icon: { type: "string", optional: true }, type: { type: "oneOf:standard,groceries,smart", optional: true },
    rules: { type: "object", optional: true }, projectId: { type: "string", optional: true }, taskId: { type: "string", optional: true }, templateId: { type: "string", optional: true } } },
  "lists:update": { kind: "mutation", args: { listId: { type: "string" }, name: { type: "string", optional: true }, color: { type: "number", optional: true }, icon: { type: "orNull:string", optional: true },
    type: { type: "oneOf:standard,groceries,smart", optional: true }, sections: { type: "objects", optional: true }, showCompleted: { type: "boolean", optional: true },
    projectId: { type: "orNull:string", optional: true }, taskId: { type: "orNull:string", optional: true }, order: { type: "number", optional: true } } },
  "lists:complete": { kind: "mutation", args: { listId: { type: "string" } } },
  "lists:restore": { kind: "mutation", args: { listId: { type: "string" } } },
  "lists:remove": { kind: "mutation", args: { listId: { type: "string" } } },
  "lists:saveTemplate": { kind: "mutation", args: { listId: { type: "string" }, name: { type: "string", optional: true } } },
  "lists:removeTemplate": { kind: "mutation", args: { templateId: { type: "string" } } },
  "lists:addItem": { kind: "mutation", args: { listId: { type: "string" }, text: { type: "string" }, note: { type: "orNull:string", optional: true }, due: { type: "orNull:string", optional: true },
    time: { type: "orNull:string", optional: true }, flagged: { type: "boolean", optional: true }, urgent: { type: "boolean", optional: true }, tags: { type: "strings", optional: true },
    section: { type: "orNull:string", optional: true }, after: { type: "string", optional: true } } },
  "lists:updateItem": { kind: "mutation", args: { listId: { type: "string" }, itemId: { type: "string" }, text: { type: "string", optional: true }, note: { type: "orNull:string", optional: true },
    due: { type: "orNull:string", optional: true }, time: { type: "orNull:string", optional: true }, flagged: { type: "boolean", optional: true }, urgent: { type: "boolean", optional: true },
    tags: { type: "strings", optional: true }, section: { type: "orNull:string", optional: true } } },
  "lists:completeItem": { kind: "mutation", args: { listId: { type: "string" }, itemId: { type: "string" }, done: { type: "boolean" } } },
  "lists:reorderItems": { kind: "mutation", args: { listId: { type: "string" }, itemIds: { type: "strings" } } },
  "lists:removeItem": { kind: "mutation", args: { listId: { type: "string" }, itemId: { type: "string" } } },
  "lists:autoCategorize": { kind: "mutation", args: { listId: { type: "string" } } },
  "calendarAccounts:list": { kind: "query", args: {} },
  "calendarAccounts:addGoogle": { kind: "action", args: { app: { type: "oneOf:wranglerportal,wranglerportal-practice,wranglerportal-mac,wranglerportal-mac-preview", optional: true } } }, // C-082 (Dec 21): Google's answer comes back to <app>://calendar-added
  "calendar:finish": { kind: "action", args: { code: { type: "string" }, state: { type: "string" } } }, // C-082: the app finishes it itself
  "calendarAccounts:addApple": { kind: "action", args: { appleId: { type: "string" }, appPassword: { type: "string" } } },
  "calendarAccounts:remove": { kind: "action", args: { accountId: { type: "string" } } },
  "calendarAccounts:setCalendar": { kind: "mutation", args: { calendarId: { type: "string" }, on: { type: "boolean", optional: true }, color: { type: "number", optional: true }, name: { type: "string", optional: true } } },
  "calendarAccounts:setRemoved": { kind: "mutation", args: { calendarId: { type: "string" }, removed: { type: "boolean" } } }, // Dec 22: one calendar off WP, or back; list gives `removed: [{ id, name, account }]` and main.mine
  "calendarAccounts:setShare": { kind: "mutation", args: { accountId: { type: "string" }, team: { type: "boolean" } } },
  // Dec 19 (app thread, Figma check): an owner opening a cut marks it opened (the Search sheet's recent order).
  "library:markOpened": { kind: "mutation", args: { videoId: { type: "id:videos" } } },
  // Dec 19 (app thread): the client player's watch heartbeat (who watched what, and how much).
  "views:beat": { kind: "mutation", args: { versionId: { type: "id:versions" }, session: { type: "string" }, watchedSec: { type: "number" }, posSec: { type: "number" }, lengthSec: { type: "number" }, share: SHARE } },
  // Dec 19 (app thread): the Review screen's download, note status, replies and transcript.
  "library:downloadLink": { kind: "action", args: { versionId: { type: "id:versions" }, share: SHARE } },
  "notes:setStatus": { kind: "mutation", args: { noteId: { type: "id:notes" }, status: { type: "oneOf:open,done" } } },
  "notes:reply": { kind: "mutation", args: { noteId: { type: "id:notes" }, text: { type: "string" }, share: SHARE } },
  "transcripts:forVersion": { kind: "query", args: { versionId: { type: "id:versions" }, share: SHARE } },
  // N2: opening a portal page inside the app (appHandoff.ts); the server ties the page to the app when the code is used.
  "appHandoff:start": { kind: "mutation", args: {} },
  "appHandoff:endPages": { kind: "mutation", args: {} },
  // N2: Delete my account from inside the app (Apple 5.1.1(v)), the same two functions the website calls.
  "accountDeletion:preview": { kind: "query", args: {} },
  "accountDeletion:deleteMine": { kind: "mutation", args: { typed: { type: "string" } } },
  // N2 (Dec 17, app thread): Home, Inbox, Documents, Payments and sign-in screens.
  "portal:waiting": { kind: "query", args: {} },
  "inbox:mine": { kind: "query", args: { limit: { type: "number", optional: true } } },
  "inbox:markRead": { kind: "mutation", args: { itemId: { type: "id:inboxItems" } } },
  "inbox:markAllRead": { kind: "mutation", args: {} },
  "projects:mine": { kind: "query", args: {} },
  "invoicePay:mine": { kind: "query", args: {} },
  "documents:mine": { kind: "query", args: {} },
  // Dec 19 (app thread): the owner's Search sheet. Its fields are checked below (OWNER_SEARCH_FIELDS).
  "library:overview": { kind: "query", args: {} },
  // Dec 22 (Production tools thread): the iPhone's Light Meter offers the shoots and the lenses. Their fields: METER_FIELDS.
  "production:shoots": { kind: "query", args: {} },
  "places:list": { kind: "query", args: {} }, // the iPhone Sun Tracker (Dec 22)
  "gear:list": { kind: "query", args: {} },
  "documents:signedCopy": { kind: "query", args: { documentId: { type: "id:wsDocuments" } } },
  "clients:canSignUp": { kind: "query", args: { email: { type: "string" } } },
  "security:signInLocked": { kind: "mutation", args: { email: { type: "string" } } },
  // N2 item 4: where the app's alerts go (appDevices.ts).
  "appDevices:registerDevice": { kind: "mutation", args: { platform: { type: "oneOf:ios,mac" }, token: { type: "string" }, appVersion: { type: "string" } } },
  "appDevices:unregisterDevice": { kind: "mutation", args: { token: { type: "string" } } },
  // N2 item 7: "Update needed" / "Update ready" (appConfig.ts), asked signed out.
  "appConfig:versions": { kind: "query", args: {} },
  // Dec 22 (channels thread): the iPhone's Messages with channels (channels.ts), on in the app once channels are live here.
  "channels:list": { kind: "query", args: {} },
  "channels:get": { kind: "query", args: { channelId: { type: "string" }, before: { type: "number", optional: true }, at: { type: "number", optional: true }, fresh: { type: "number", optional: true } } },
  "channels:info": { kind: "query", args: { channelId: { type: "string" } } },
  "channels:files": { kind: "query", args: { channelId: { type: "string" }, fresh: { type: "number", optional: true } } },
  "channels:people": { kind: "query", args: { channelId: { type: "string", optional: true } } },
  "channels:openProject": { kind: "mutation", args: { projectId: { type: "id:projects" } } },
  "channels:openDirect": { kind: "mutation", args: { person: { type: "id:memberships", optional: true } } },
  "channels:createTeam": { kind: "mutation", args: { name: { type: "string" }, people: { type: "ids:memberships" } } },
  "channels:update": { kind: "mutation", args: { channelId: { type: "id:channels" }, name: { type: "string", optional: true }, archived: { type: "boolean", optional: true } } },
  "channels:addPeople": { kind: "mutation", args: { channelId: { type: "id:channels" }, people: { type: "ids:memberships" } } },
  "channels:removePerson": { kind: "mutation", args: { channelId: { type: "id:channels" }, person: { type: "id:memberships" } } },
  "channels:leave": { kind: "mutation", args: { channelId: { type: "id:channels" } } },
  "channels:read": { kind: "mutation", args: { channelId: { type: "id:channels" }, seq: { type: "number", optional: true } } },
  "channels:setAlerts": { kind: "mutation", args: { channelId: { type: "id:channels" }, alerts: { type: "oneOf:all,mentions,none,usual" } } },
  "channels:uploadUrl": { kind: "mutation", args: { channelId: { type: "id:channels" } } },
  "channels:post": { kind: "mutation", args: { channelId: { type: "id:channels" }, text: { type: "string" }, files: { type: "objects", optional: true }, link: { type: "object", optional: true }, mentions: { type: "ids:memberships", optional: true } } }, // its files and link: POSTED below
  // C-179 to C-183, C-192 (Dec 23, Messages thread): Messages after Slack, from iPhone build 26: a channel's top, pins, reactions, search, Activity.
  "channelTools:top": { kind: "query", args: { channelId: { type: "string" }, fresh: { type: "number", optional: true } } },
  "channelTools:describe": { kind: "mutation", args: { channelId: { type: "id:channels" }, about: { type: "string" } } },
  "channelTools:pin": { kind: "mutation", args: { channelId: { type: "id:channels" }, seq: { type: "number", optional: true }, file: { type: "number", optional: true }, link: { type: "object", optional: true } } },
  "channelTools:unpin": { kind: "mutation", args: { channelId: { type: "id:channels" }, pinId: { type: "id:channelPins" } } },
  "channelTools:react": { kind: "mutation", args: { channelId: { type: "id:channels" }, seq: { type: "number" }, emoji: { type: "string" }, on: { type: "boolean" } } },
  "channelTools:search": { kind: "query", args: { text: { type: "string" }, channelId: { type: "string", optional: true } } },
  "channelTools:activity": { kind: "query", args: {} },
  // MT3 (Dec 22, iPhone thread a0098fa): the app's own switcher, behind a flag until MT3 is live.
  "switcher:mine": { kind: "query", args: {} },
  "switcher:go": { kind: "mutation", args: { to: { type: "string" } } },
  "switcher:accept": { kind: "mutation", args: { invite: { type: "string" } } },
  "switcher:decline": { kind: "mutation", args: { invite: { type: "string" } } },
  "switcher:leave": { kind: "mutation", args: { from: { type: "string" } } },
  // C-153 (Dec 23, Production tools thread): the phone's captures saved to WP's Pictures, from iPhone build 23.
  "pictures:have": { kind: "query", args: { keys: { type: "strings" } } },
  "pictures:folders": { kind: "query", args: {} },
  "pictures:groups": { kind: "query", args: {} }, // C-184, the Gallery
  "pictures:library": { kind: "query", args: Object.fromEntries([["folderId", "string"], ["clientId", "string"], ["projectId", "string"], ["unfiled", "boolean"], ["loose", "boolean"], ["cursor", "orNull:string"]].map(([k, type]) => [k, { type, optional: true }])) },
  "pictures:addFolder": { kind: "mutation", args: { name: { type: "string" }, key: { type: "string", optional: true } } },
  "pictures:renameFolder": { kind: "mutation", args: { folderId: { type: "string" }, name: { type: "string" } } },
  "pictures:removeFolder": { kind: "mutation", args: { folderId: { type: "string" } } },
  "pictures:uploadUrl": { kind: "mutation", args: {} },
  "pictures:save": { kind: "mutation", args: { storageId: { type: "id:_storage" }, thumbId: { type: "id:_storage", optional: true }, key: { type: "string" }, tool: { type: "oneOf:viewfinder,meter,sun,planner" }, name: { type: "string" }, facts: { type: "strings" },
    at: { type: "number" }, w: { type: "number" }, h: { type: "number" }, folderId: { type: "string", optional: true }, to: { type: "object", optional: true } } },
  "pictures:rename": { kind: "mutation", args: { id: { type: "string" }, name: { type: "string" } } },
  "pictures:move": { kind: "mutation", args: { ids: { type: "strings" }, folderId: { type: "orNull:string" } } },
  "pictures:remove": { kind: "mutation", args: { ids: { type: "strings" } } },
  "pictureLinks:targets": { kind: "query", args: { q: { type: "string", optional: true }, kind: { ...PICTURE_ON, optional: true } } },
  "pictureLinks:link": { kind: "mutation", args: { ids: { type: "strings", optional: true }, folderId: { type: "string", optional: true }, kind: PICTURE_ON, itemId: { type: "string" } } },
  "pictureLinks:unlink": { kind: "mutation", args: { id: { type: "string", optional: true }, folderId: { type: "string", optional: true }, kind: PICTURE_ON, itemId: { type: "string" } } },
  "pictureLinks:of": { kind: "query", args: { id: { type: "string", optional: true }, folderId: { type: "string", optional: true } } },
  // C-166 (Dec 23, Production tools thread): the recipes and LUTs the phone's Viewfinder shares with the website, from build 23.
  "looks:list": { kind: "query", args: {} },
  "looks:saveRecipe": { kind: "mutation", args: { id: { type: "string" }, name: { type: "string", optional: true }, recipe: { type: "string", optional: true }, at: { type: "number", optional: true }, star: { type: "boolean", optional: true } } },
  "looks:starRecipe": { kind: "mutation", args: { id: { type: "string" }, on: { type: "boolean" } } },
  "looks:removeRecipe": { kind: "mutation", args: { id: { type: "string" } } },
  "looks:uploadUrl": { kind: "mutation", args: {} },
  "looks:saveLut": { kind: "mutation", args: { id: { type: "string" }, name: { type: "string" }, made: { type: "orNull:string", optional: true }, points: { type: "number" }, storageId: { type: "id:_storage" }, at: { type: "number", optional: true } } },
  "looks:changeLut": { kind: "mutation", args: { id: { type: "string" }, name: { type: "string", optional: true }, made: { type: "orNull:string", optional: true }, at: { type: "number", optional: true } } },
  "looks:removeLut": { kind: "mutation", args: { id: { type: "string" } } },
  // C-168 (Dec 23): Sun Planner, for the iPhone's step 4 ("WP - Sun Planner contract (C-168)"). The names are settled; no app version calls them yet.
  "sunPlanner:area": { kind: "action", args: { lat: { type: "number" }, lng: { type: "number" } } },
  "sunPlanner:find": { kind: "action", args: { text: { type: "string" } } },
  "sunPlanner:shoots": { kind: "query", args: {} },
  "sunPlanner:shoot": { kind: "query", args: { shootId: { type: "string" } } },
  "sunPlanner:views": { kind: "query", args: { shootId: { type: "string", optional: true } } },
  "sunPlanner:saveView": { kind: "mutation", args: { id: { type: "string", optional: true }, shootId: { type: "orNull:string", optional: true }, name: { type: "string" }, lat: { type: "number" }, lng: { type: "number" }, up: { type: "number" }, about: { type: "string", optional: true }, middle: { type: "object" }, date: { type: "string" }, minute: { type: "number" }, camera: { type: "object" }, layers: { type: "object" } } },
  "sunPlanner:renameView": { kind: "mutation", args: { id: { type: "string" }, name: { type: "string", optional: true }, shootId: { type: "orNull:string", optional: true } } },
  "sunPlanner:deleteView": { kind: "mutation", args: { id: { type: "string" } } },
  "vendorSun:views": { kind: "query", args: { businessId: { type: "id:businesses", optional: true } } },
  "vendorSun:area": { kind: "action", args: { viewId: { type: "string" }, businessId: { type: "id:businesses", optional: true } } },
};

type FieldType = { type: string; tableName?: string; value?: unknown };
type Field = { fieldType: FieldType; optional: boolean };
type Registered = { isQuery?: boolean; isMutation?: boolean; isAction?: boolean; isPublic?: boolean; exportArgs: () => string };

const modules = import.meta.glob("../convex/**/*.ts");

async function load(name: string): Promise<Registered | undefined> {
  const [file, fn] = name.split(":");
  const mod = modules[`../convex/${file}.ts`];
  if (!mod) return undefined;
  return ((await mod()) as Record<string, Registered>)[fn];
}

/** Does the portal's argument accept what the app sends? */
function accepts(f: FieldType, a: Arg): boolean {
  if (a.type === "share") {
    if (f.type !== "object") return false;
    const v = f.value as Record<string, Field>;
    return v.token?.optional === false && ["passcode", "guestKey", "guestName"].every((k) => v[k]?.optional === true)
      && Object.entries(v).every(([k, x]) => x.optional || k === "token");
  }
  if (a.type.startsWith("id:")) return f.type === "id" && f.tableName === a.type.slice(3);
  if (a.type.startsWith("ids:")) return f.type === "array" && accepts(f.value as FieldType, { type: `id:${a.type.slice(4)}` });
  if (a.type === "strings" || a.type === "numbers") return f.type === "array" && (f.value as FieldType).type === (a.type === "strings" ? "string" : "number");
  if (a.type.startsWith("orNull:")) {
    if (f.type !== "union") return false;
    const kinds = (f.value as FieldType[]).map((m) => m.type);
    return kinds.includes("null") && kinds.includes(a.type.slice(7));
  }
  if (a.type.startsWith("oneOf:")) {
    if (f.type !== "union") return false;
    const lits = (f.value as FieldType[]).map((m) => (m.type === "literal" ? m.value : undefined));
    return a.type.slice(6).split(",").every((x) => lits.includes(x));
  }
  if (a.type === "objects") return f.type === "array" && (f.value as FieldType).type === "object";
  return f.type === a.type;
}

/** Dec 19 (app thread): what the app puts in notes:create's voice (mobile voice notes): field, type, always sent. */
const VOICE: Record<string, [string, boolean]> = {
  storageId: ["id", true], mime: ["string", true], durationMs: ["number", true], language: ["string", false], played: ["boolean", true],
  words: ["array", true], pointers: ["array", true],
};

/** Dec 23 (Messages thread): what goes in a channel message's files and link, and in a pinned link: field, type, always sent. */
const POSTED: Array<[string, string, Record<string, [string, boolean]>]> = [
  ["channels:post", "files", { storageId: ["id", true], name: ["string", true], thumb: ["id", false], w: ["number", false], h: ["number", false], secs: ["number", false] }],
  ["channels:post", "link", { label: ["string", true], path: ["string", true] }],
  ["channelTools:pin", "link", { url: ["string", true], label: ["string", false] }],
];

/** C-061: what the app's Share sheet reads from each shares.forTarget row (publicShare). */
export const SHARE_ROW_FIELDS = ["_id", "url", "who", "access", "allVersions", "downloads", "expiresAt", "hasPasscode", "createdAt", "state", "lastOpenedAt", "openCount", "people"];

/** C-061: the target the app sends to shares:create and shares:forTarget: field, type, always sent. */
const SHARE_TARGET: Record<string, [string, boolean]> = { kind: ["union", true], client: ["string", false], projectId: ["id", false], videoId: ["id", false] };

describe("app contract", () => {
  test("shares' target still takes what the app's Share button sends", async () => {
    for (const name of ["shares:create", "shares:forTarget"]) {
      const spec = JSON.parse((await load(name))!.exportArgs()) as { value: Record<string, Field> };
      const t = spec.value.target.fieldType;
      expect(t.type).toBe("object");
      const fields = t.value as Record<string, Field>;
      for (const [k, [type, always]] of Object.entries(SHARE_TARGET)) {
        expect(fields[k]?.fieldType.type, `${name} target.${k}`).toBe(type);
        if (!always) expect(fields[k].optional, `${name} target.${k} became required`).toBe(true);
      }
      expect(accepts(fields.kind.fieldType, { type: "oneOf:client,project,video" })).toBe(true);
      for (const [k, x] of Object.entries(fields)) if (!x.optional) expect(SHARE_TARGET[k]?.[1], `${name} target now requires "${k}"`).toBe(true);
    }
  });


  test("a channel's messages and pins still take what the app puts in them", async () => {
    for (const [name, arg, sent] of POSTED) {
      const spec = JSON.parse((await load(name))!.exportArgs()) as { value: Record<string, Field> };
      const t = spec.value[arg].fieldType, fields = (t.type === "array" ? (t.value as FieldType) : t).value as Record<string, Field>;
      for (const [k, [type, always]] of Object.entries(sent)) {
        expect(fields[k]?.fieldType.type, `${name} ${arg}.${k}`).toBe(type);
        if (!always) expect(fields[k].optional, `${name} ${arg}.${k} became required`).toBe(true);
      }
      for (const [k, x] of Object.entries(fields)) if (!x.optional) expect(sent[k]?.[1], `${name} ${arg} now requires "${k}"`).toBe(true);
    }
  });

  for (const [name, want] of Object.entries(APP_CONTRACT)) {
    test(`${name} is there for the apps, as they call it`, async () => {
      const f = await load(name);
      expect(f, `${name} was removed or renamed: the apps call it`).toBeTruthy();
      expect(f!.isPublic, `${name} is no longer public`).toBe(true);
      expect(want.kind === "query" ? f!.isQuery : want.kind === "mutation" ? f!.isMutation : f!.isAction, `${name} is no longer a ${want.kind}`).toBe(true);
      const spec = JSON.parse(f!.exportArgs()) as { type: string; value?: Record<string, Field> };
      if (spec.type === "any") return; // takes anything
      expect(spec.type).toBe("object");
      const fields = spec.value ?? {};
      for (const [arg, a] of Object.entries(want.args)) {
        expect(fields[arg], `${name} no longer takes "${arg}"`).toBeTruthy();
        expect(accepts(fields[arg].fieldType, a), `${name}'s "${arg}" changed type`).toBe(true);
        if (a.optional) expect(fields[arg].optional, `${name}'s "${arg}" became required`).toBe(true);
      }
      // A new required argument would break every app already on a phone.
      for (const [arg, x] of Object.entries(fields)) if (!x.optional) expect(want.args[arg] && !want.args[arg].optional, `${name} now requires "${arg}", which the apps don't send`).toBe(true);
    });
  }

  test("library.overview still returns the fields the app's Search sheet reads", async () => {
    const { world } = await import("./payHarness");
    const w = await world();
    await w.t.run(async (ctx) => { await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Cut", createdAt: 0, updatedAt: 0 } as never); });
    const { anyApi } = await import("convex/server");
    const r = await w.heston.query(anyApi.library.overview, {}) as { projects: Record<string, unknown>[]; videos: Record<string, unknown>[] };
    expect(r.projects.length).toBeGreaterThan(0);
    expect(r.videos.length).toBeGreaterThan(0);
    for (const p of r.projects) for (const k of OWNER_SEARCH_FIELDS.projects) expect(p, `library.overview projects lost "${k}"`).toHaveProperty(k);
    for (const v of r.videos) for (const k of OWNER_SEARCH_FIELDS.videos) expect(v, `library.overview videos lost "${k}"`).toHaveProperty(k);
  });

  test("production.shoots and gear.list still return the fields the app's Light Meter reads", async () => {
    const { world } = await import("./payHarness");
    const w = await world();
    await w.t.run(async (ctx) => {
      for (const date of ["2020-01-01", "2099-01-01"]) await ctx.db.insert("shoots", { businessId: w.A, projectId: w.p, date, call: "08:00", location: "Studio", prepare: [], crew: [], status: "scheduled", history: [], createdAt: 0, updatedAt: 0 } as never);
      await ctx.db.insert("gear", { businessId: w.A, name: "50mm", kind: "lens", status: "in_service", createdAt: 0, updatedAt: 0 } as never);
    });
    const { anyApi } = await import("convex/server");
    const r = await w.heston.query(anyApi.production.shoots, {}) as { upcoming: Record<string, unknown>[]; past: Record<string, unknown>[] };
    const g = await w.heston.query(anyApi.gear.list, {}) as { items: Record<string, unknown>[] };
    expect([r.upcoming.length, r.past.length, g.items.length]).toEqual([1, 1, 1]);
    for (const s of [...r.upcoming, ...r.past]) for (const k of METER_FIELDS.shoots) expect(s, `production.shoots lost "${k}"`).toHaveProperty(k);
    for (const i of g.items) for (const k of METER_FIELDS.gear) expect(i, `gear.list lost "${k}"`).toHaveProperty(k);
  });

  test("shares.forTarget rows still carry what the app's Share sheet reads", async () => {
    const { world } = await import("./payHarness");
    const w = await world();
    const videoId = await w.t.run(async (ctx) => await ctx.db.insert("videos", { businessId: w.A, projectId: w.p, title: "Cut", createdAt: 0, updatedAt: 0 } as never));
    const { anyApi } = await import("convex/server");
    const target = { kind: "video", videoId };
    await w.heston.mutation(anyApi.shares.create, { target, who: "link", access: "view", allVersions: false, downloads: false, emailNewVersions: false, passcode: "harbor-cut-7" });
    const rows = await w.heston.query(anyApi.shares.forTarget, { target }) as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    for (const k of SHARE_ROW_FIELDS) expect(rows[0], `shares.forTarget rows lost "${k}"`).toHaveProperty(k);
    expect(rows[0].hasPasscode).toBe(true);
    expect(rows[0].state).toBe("on");
    expect(JSON.stringify(rows[0])).not.toContain("harbor-cut-7"); // the passcode itself never comes back
    expect(Array.isArray(rows[0].people)).toBe(true);
  });

  test("appConfig.versions: 1.0.0 until set; a bad value is ignored", async () => {
    const f = (await load("appConfig:versions")) as unknown as { _handler: (ctx: unknown, a: unknown) => Promise<unknown> };
    expect(await f._handler({}, {})).toEqual({ ios: { minimum: "1.0.0", latest: "1.0.0" }, mac: { minimum: "1.0.0", latest: "1.0.0" } });
    process.env.APP_IOS_MIN = "1.2"; process.env.APP_IOS_LATEST = "<b>";
    expect(await f._handler({}, {})).toMatchObject({ ios: { minimum: "1.2", latest: "1.0.0" } });
    delete process.env.APP_IOS_MIN; delete process.env.APP_IOS_LATEST;
  });

  test("Apple's link file: left out until the Team ID is set; the app's paths and passkeys once it is", async () => {
    const { appleLinkFile } = await import("../scripts/appleLinks");
    expect(appleLinkFile(undefined)).toBeNull();
    expect(appleLinkFile("not-a-team")).toBeNull();
    const f = JSON.parse(appleLinkFile("ABCDE12345")!);
    expect(f.webcredentials.apps).toEqual(["ABCDE12345.com.hillcreative.portal"]);
    expect(f.applinks.details[0].appIDs).toEqual(["ABCDE12345.com.hillcreative.portal"]);
    expect(f.applinks.details[0].components.map((c: Record<string, string>) => c["/"])).toContain("/review/*");
  });

  test("Apple's link file names Hill Creative's app (Team ID ZR34ZYGB83, Dec 18) with the share and review links", async () => {
    const { APPLE_TEAM_ID, appleLinkFile } = await import("../scripts/appleLinks");
    const f = JSON.parse(appleLinkFile(APPLE_TEAM_ID)!);
    expect(f.applinks.details[0].appIDs).toEqual(["ZR34ZYGB83.com.hillcreative.portal"]);
    expect(f.webcredentials.apps).toEqual(["ZR34ZYGB83.com.hillcreative.portal"]);
    const paths = f.applinks.details[0].components.map((c: Record<string, string>) => c["/"]);
    for (const p of ["/s/*", "/review/*", "/inbox", "/sign/*"]) expect(paths).toContain(p);
    // The page an app opens for itself is never a link back into the app.
    expect(paths.some((p: string) => p.startsWith("/app-handoff"))).toBe(false);
  });

  test("the saves for Pictures, recipes and LUTs, and Sun Planner still take the business they're for", async () => {
    const saves = Object.entries(APP_CONTRACT).filter(([n, f]) => /^(pictures|pictureLinks|looks|sunPlanner):/.test(n) && f.kind === "mutation").map(([n]) => n);
    expect(saves).toHaveLength(20); // 8 + 2 + 7 + 3
    for (const n of saves) {
      const place = (JSON.parse((await load(n))!.exportArgs()) as { value: Record<string, Field> }).value.place;
      expect([place?.optional, place?.fieldType.type], `${n} no longer takes "place"`).toEqual([true, "string"]);
    }
  });

  test("pictures.save's `to` still takes what a picture is saved for", async () => {
    const to = (JSON.parse((await load("pictures:save"))!.exportArgs()) as { value: Record<string, Field> }).value.to.fieldType.value as Record<string, Field>;
    expect(Object.keys(to).filter((k) => !to[k].optional).sort()).toEqual(["id", "kind"]);
    expect([accepts(to.kind.fieldType, PICTURE_ON), to.id.fieldType.type]).toEqual([true, "string"]);
  });

  test("the test itself notices a break", async () => {
    expect(await load("appHandoff:nothingHere")).toBeUndefined();
    const f = (await load("notes:create"))!;
    const fields = (JSON.parse(f.exportArgs()) as { value: Record<string, Field> }).value;
    expect(accepts(fields.kind.fieldType, { type: "oneOf:frame,range,general,shout" })).toBe(false);
    expect(accepts(fields.versionId.fieldType, { type: "id:videos" })).toBe(false);
  });
});

describe("app contract: voice notes", () => {
  test("notes:create's voice takes what the app sends, and asks nothing more", async () => {
    const f = (await load("notes:create"))!;
    const voice = (JSON.parse(f.exportArgs()).value as Record<string, Field>).voice;
    expect(voice?.optional).toBe(true);
    expect(voice.fieldType.type).toBe("object");
    const fields = voice.fieldType.value as Record<string, Field>;
    for (const [k, [type, always]] of Object.entries(VOICE)) {
      expect(fields[k]?.fieldType.type, `voice.${k}`).toBe(type);
      if (!always) expect(fields[k].optional, `voice.${k} must stay optional`).toBe(true);
    }
    for (const [k, x] of Object.entries(fields)) expect(x.optional || k in VOICE, `voice.${k} is new and required: the app doesn't send it`).toBe(true);
    const word = (fields.words.fieldType.value as FieldType).value as Record<string, Field>;
    expect(Object.keys(word).sort()).toEqual(["e", "f", "s", "t"]);
    const ptr = (fields.pointers.fieldType.value as FieldType).value as Record<string, Field>;
    expect(Object.keys(ptr).sort()).toEqual(["f", "i", "s", "still", "word"]);
  });
});
