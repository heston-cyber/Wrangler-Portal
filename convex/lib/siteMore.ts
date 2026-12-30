// C-197 (Heston, Dec 28: "the Claude connector should be able to execute every function on the site"): the parts of the site
// built since the connector was. The same rules as siteActions.ts: what only the team sees is done directly, what reaches a
// client, a vendor or anyone else happens when the owner asked for it in the chat, and money stays the owner's.
import * as boards from "../boards";
import * as budget from "../budget";
import * as budgetBank from "../budgetBank";
import * as budgetImport from "../budgetImport";
import * as budgetTax from "../budgetTax";
import * as calendarAccounts from "../calendarAccounts";
import * as calendarSync from "../calendarSync";
import * as channels from "../channels";
import * as channelTools from "../channelTools";
import * as lists from "../lists";
import * as looks from "../looks";
import * as meetings from "../meetings";
import * as mktFiles from "../mktFiles";
import * as mktFlow from "../mktFlow";
import * as mktIdeas from "../mktIdeas";
import * as mktJournal from "../mktJournal";
import * as mktKits from "../mktKits";
import * as mktPackets from "../mktPackets";
import * as mktPeople from "../mktPeople";
import * as mktThreads from "../mktThreads";
import * as pictureLinks from "../pictureLinks";
import * as pictures from "../pictures";
import * as posts from "../posts";
import * as publish from "../publish";
import * as social from "../social";
import * as sunPlanner from "../sunPlanner";
import * as work from "../work";
import * as workNotes from "../workNotes";
import type { QueryCtx } from "../_generated/server";
import { SITE } from "./site";
import { ask, c, del, get, own, r, theirTask, type Args, type Entry } from "./siteEntry";

/** An event with guests is on their calendars too: they see it change, emailed or not. */
const hasGuests = async (ctx: QueryCtx, a: Args) => {
  const e = await get(ctx, "calendarEvents", a.eventId);
  const now = Array.isArray(e?.guests) ? e!.guests.length : 0, then = Array.isArray(a.guests) ? a.guests.length : 0;
  return now || then ? "This event has guests: they see the change on their own calendars (notify: true emails them too)." : null;
};
/** A project's channel is read by its client, and a client's own by them; a team channel and a teammate's aren't. */
const clientReads = async (ctx: QueryCtx, a: Args) => {
  const ch = await get(ctx, "channels", a.channelId);
  return ch && ch.kind !== "team" ? "The people in this conversation, the client among them where it's theirs, see this at once." : null;
};
/** A packet whose link is on is what its client is looking at. */
const openPacket = async (ctx: QueryCtx, a: Args) => {
  const on = a.on as { table?: string; id?: string } | undefined;
  const p = await get(ctx, "mktPackets", on ? (on.table === "mktPackets" ? on.id : null) : a.packetId);
  return p?.share?.on ? "This packet's link is on: whoever has it sees the change at once." : null;
};
const packetLink = (token: unknown) => (typeof token === "string" ? { url: `${SITE()}/pk/${token}` } : { url: null });
/** A post on the schedule goes up by itself: changing it changes what the public sees. */
const onSchedule = async (ctx: QueryCtx, a: Args) => ((await get(ctx, "posts", a.postId))?.status === "scheduled" ? "This post is on the schedule: it goes up by itself, as it's changed here." : null);
const crewSees = async (ctx: QueryCtx, a: Args) => {
  const v = await get(ctx, "sunViews", a.id);
  return (typeof a.shootId === "string" && a.shootId) || (a.shootId === undefined && v?.shootId) ? "The crew booked on that shoot can open this view." : null;
};
const TAKES_FILE = "(a photo or PDF site_upload stored)";
const PAGE = "Its text is Markdown; keep any {task:…} and (file:…) marks as they are";

export const MORE: Record<string, Entry> = {
  // ---- calendar ----
  "calendarSync.range": r("calendar", calendarSync.range, "Everything on the calendar between two days: events, shoots, edit dates and tasks"),
  "calendarSync.linkOptions": r("calendar", calendarSync.linkOptions, "The projects and shoots an event can be linked to"),
  "calendarSync.create": c("calendar", calendarSync.create, "Add an event (with guests it's an ask: Google emails them an invite). start and end are 24-hour times; leave both out for all day"),
  "calendarSync.update": c("calendar", calendarSync.update, "Edit an event. Pass it whole: its title, days, times, place and guests as they should be (one with guests is an ask)", { outside: hasGuests }),
  "calendarSync.move": c("calendar", calendarSync.move, "Move an event to another day or time (one with guests is an ask)", { outside: hasGuests }),
  "calendarSync.undoMove": c("calendar", calendarSync.undoMove, "Undo the last move of an event", { outside: hasGuests }),
  "calendarSync.remove": del("calendar", calendarSync.remove, "Delete an event from its calendar", "Its guests are emailed that it's cancelled."),
  "calendarSync.moveShoot": ask("calendar", calendarSync.moveShoot, "Move a shoot to another day or time from the calendar", "Its client and crew are asked to confirm the new time (Inbox and email); notify: true has Google email its guests too."),
  "calendarSync.undoShoot": ask("calendar", calendarSync.undoShoot, "Undo a shoot's move, right after it", "The note about the move is taken back before it's emailed."),
  "calendarSync.askConfirmAgain": ask("calendar", calendarSync.askConfirmAgain, "Ask the client to confirm a shoot that moved in Google Calendar", "It goes to the client's Inbox and email."),
  "calendarSync.shootMoveDone": c("calendar", calendarSync.shootMoveDone, "Clear the notice that a shoot moved in Google Calendar (everyone's been told)"),
  "calendarSync.moveDate": c("calendar", calendarSync.moveDate, "Move one of a project's key dates to another day"),
  "calendarSync.setShown": c("calendar", calendarSync.setShown, "Show or hide a calendar on the main calendar"),
  "calendarSync.readForPart": c("calendar", calendarSync.readForPart, "Read a hidden calendar so Tasks, Marketing or Shoots can show it"),
  "calendarSync.syncNow": c("calendar", calendarSync.syncNow, "Read Google Calendar again now"),
  "calendarAccounts.list": r("calendar", calendarAccounts.list, "Every connected calendar account and its calendars"),
  "calendarAccounts.setCalendar": c("calendar", calendarAccounts.setCalendar, "Show or hide a calendar, or change its colour or name here"),
  "calendarAccounts.setRemoved": c("calendar", calendarAccounts.setRemoved, "Take one calendar off the portal, or put it back (nothing changes in Google or Apple)"),
  "calendarAccounts.setShare": c("calendar", calendarAccounts.setShare, "Choose whether the team sees a calendar account the owner added"),
  "calendarAccounts.remove": del("calendar", calendarAccounts.remove, "Disconnect an added calendar account", "Its events leave the portal; nothing is deleted in Google or Apple. Connecting it again needs the owner."),
  "calendarAccounts.addGoogle": own("calendar", calendarAccounts.addGoogle, "Connect a Google account (it needs their sign-in)", "/settings/calendar"),
  "calendarAccounts.addApple": own("calendar", calendarAccounts.addApple, "Connect an Apple calendar (it needs their app password)", "/settings/calendar"),

  // ---- messages ----
  "channels.list": r("messages", channels.list, "Every conversation: project channels, team channels and direct messages"),
  "channels.unread": r("messages", channels.unread, "How many conversations have something new"),
  "channels.get": r("messages", channels.get, "One conversation's messages (before: a message's number, for the ones before it)"),
  "channels.info": r("messages", channels.info, "Who's in a conversation, and its settings"),
  "channels.files": r("messages", channels.files, "The files and links in a conversation"),
  "channels.people": r("messages", channels.people, "Who a message can be started with, or who can be added to a channel"),
  "channelTools.top": r("messages", channelTools.top, "A channel's description and what's pinned"),
  "channelTools.search": r("messages", channelTools.search, "Search messages, in one conversation or all"),
  "channelTools.activity": r("messages", channelTools.activity, "Messages that name the owner, and reactions to theirs"),
  "channels.openProject": c("messages", channels.openProject, "Open a project's channel (made the first time; nobody is told until something is posted)"),
  "channels.openDirect": c("messages", channels.openDirect, "Open a direct message with someone (they're told only when something is posted)", { quiet: ["Added to a channel"] }),
  "channels.createTeam": c("messages", channels.createTeam, "Make a team channel (adding people to it is an ask)", {
    quiet: ["Added to a channel"], askWhen: (a) => (Array.isArray(a.people) && a.people.length ? "The people added see the channel at once." : null),
  }),
  "channels.addPeople": ask("messages", channels.addPeople, "Add people to a channel", "They see the channel, and what the site lets them read of it, at once."),
  "channels.removePerson": ask("messages", channels.removePerson, "Take someone out of a channel", "They can't read it any more."),
  "channels.update": ask("messages", channels.update, "Rename a team channel, archive it or bring it back", "Everyone in it sees the change."),
  "channels.leave": c("messages", channels.leave, "Take the owner out of a conversation they were added to"),
  "channels.read": c("messages", channels.read, "Mark a conversation read as the owner (others can see how far they've read)"),
  "channels.setAlerts": c("messages", channels.setAlerts, "Choose which of a conversation's messages alert the owner"),
  "channels.post": ask("messages", channels.post, `Post a message in a conversation, as the owner. files ${TAKES_FILE}: photos only`, "Everyone in the conversation gets it under the owner's name, with an alert or an email."),
  "channelTools.react": ask("messages", channelTools.react, "Add or take back an emoji on a message, as the owner", "Everyone in the conversation sees it under the owner's name."),
  "channelTools.describe": c("messages", channelTools.describe, "Write a channel's description (a project's channel is an ask: its client reads it)", { outside: clientReads }),
  "channelTools.pin": c("messages", channelTools.pin, "Pin a message, a file or a web address (in a conversation a client reads it's an ask)", { outside: clientReads }),
  "channelTools.unpin": c("messages", channelTools.unpin, "Take a pin off (in a conversation a client reads it's an ask)", { outside: clientReads }),

  // ---- notes ----
  "workNotes.list": r("notes", workNotes.list, "Every note: the team's, and the owner's own private ones"),
  "workNotes.search": r("notes", workNotes.search, "Search notes by their names and words"),
  "workNotes.linked": r("notes", workNotes.linked, "The notes on a client or a project"),
  "workNotes.get": { ...r("notes", workNotes.get, `One note with its text, files and tasks. ${PAGE}`), page: ["body"] },
  "workNotes.choices": r("notes", workNotes.choices, "The clients and projects a note can be linked to"),
  "workNotes.create": c("notes", workNotes.create, "Write a note (it starts private to the owner). body is Markdown", { page: ["body"] }),
  "workNotes.save": c("notes", workNotes.save, `Save a note's name and whole text. Read it first and pass the rev you read; a conflict means it changed meanwhile, so read it again. ${PAGE}`, { page: ["body"] }),
  "workNotes.update": c("notes", workNotes.update, "Pin a note, file it in a folder, tag it, link it to a client or project, or share it with the team (private: false)"),
  "workNotes.makeTask": c("notes", workNotes.makeTask, "Make a line of a note into a task. Then add {task:ID} to that checkbox line and save, so the note shows it"),
  "workNotes.attach": c("notes", workNotes.attach, `Add a file to a note ${TAKES_FILE}. inline: true for a picture in its text, placed with ![words](file:ID) using the id this returns`),
  "workNotes.detach": del("notes", workNotes.detach, "Take a file off a note (the file is deleted)"),
  "workNotes.remove": del("notes", workNotes.remove, "Delete a note and its files (tasks made from it stay)"),

  // ---- meetings ----
  "meetings.list": r("meetings", meetings.list, "Meetings coming up, and past ones"),
  "meetings.search": r("meetings", meetings.search, "Search meetings by their titles and notes"),
  "meetings.linked": r("meetings", meetings.linked, "The meetings on a client or a project"),
  "meetings.get": { ...r("meetings", meetings.get, `One meeting with its notes, people, files, tasks and event. ${PAGE}`), page: ["body"] },
  "meetings.forEvent": r("meetings", meetings.forEvent, "The meeting that goes with a calendar event"),
  "meetings.choices": r("meetings", meetings.choices, "The clients, projects and calendars a meeting can use"),
  "meetings.create": c("meetings", meetings.create, "Make a meeting, with its notes (Markdown) and, with calendar, its event. The team sees it unless private: true; calendar.invite: true emails its people, so that's an ask", { page: ["body"] }),
  "meetings.startFrom": c("meetings", meetings.startFrom, "Start meeting notes from a calendar event"),
  "meetings.addEvent": c("meetings", meetings.addEvent, "Put a meeting on a calendar (calendar.invite: true emails its people, so that's an ask)"),
  "meetings.save": c("meetings", meetings.save, `Save a meeting's title and whole notes. Read it first and pass the rev you read; a conflict means it changed meanwhile, so read it again. ${PAGE}`, { page: ["body"] }),
  "meetings.update": c("meetings", meetings.update, "Change a meeting's time, people, client or project, or who sees it"),
  "meetings.makeTask": c("meetings", meetings.makeTask, "Make an action item into a task. Then add {task:ID} to that checkbox line and save, so the notes show it"),
  "meetings.attach": c("meetings", meetings.attach, `Add a file to a meeting ${TAKES_FILE}. inline: true for a picture in its notes, placed with ![words](file:ID)`),
  "meetings.detach": del("meetings", meetings.detach, "Take a file off a meeting (the file is deleted)"),
  "meetings.remove": del("meetings", meetings.remove, "Delete a meeting and its notes (its calendar event and tasks stay)"),

  // ---- to-do lists ----
  "lists.mine": r("work", lists.mine, "Every to-do list, the smart lists' counts, and the archive"),
  "lists.get": r("work", lists.get, "One list with its items"),
  "lists.smart": r("work", lists.smart, "The items due today, scheduled, flagged, urgent, all or completed, across every list"),
  "lists.forTask": r("work", lists.forTask, "The lists inside a task"),
  "lists.templates": r("work", lists.templates, "Saved list templates"),
  "lists.create": c("work", lists.create, "Make a list (in a project or a task, or from a template)"),
  "lists.update": c("work", lists.update, "Change a list's name, look, sections, rules or where it lives"),
  "lists.complete": c("work", lists.complete, "Check a whole list off: it goes to the archive, and is deleted for good 30 days later unless it's restored"),
  "lists.restore": c("work", lists.restore, "Bring a list back from the archive"),
  "lists.saveTemplate": c("work", lists.saveTemplate, "Save a list as a template"),
  "lists.addItem": c("work", lists.addItem, "Add an item to a list"),
  "lists.updateItem": c("work", lists.updateItem, "Change an item: its words, notes, date, flag or section"),
  "lists.completeItem": c("work", lists.completeItem, "Check an item off, or back on"),
  "lists.reorderItems": c("work", lists.reorderItems, "Put a list's items in a new order"),
  "lists.autoCategorize": c("work", lists.autoCategorize, "Sort a grocery list into aisles"),
  "work.moveItem": c("work", work.moveItem, "Move an item to another list"),
  "lists.remove": del("work", lists.remove, "Delete a list now, for good"),
  "lists.removeItem": del("work", lists.removeItem, "Delete an item from a list"),
  "lists.removeTemplate": del("work", lists.removeTemplate, "Delete a list template"),

  // ---- a task's comments and files (the team's own) ----
  "work.comment": c("work", work.comment, "Comment on a task (the team sees it, as the owner's)"),
  "work.attach": c("work", work.attach, `Add a file to a task ${TAKES_FILE}`),
  "work.removeComment": del("work", work.removeComment, "Delete a comment on a task"),
  "work.detach": del("work", work.detach, "Take a file off a task (the file is deleted)"),

  // ---- project boards ----
  "boards.get": r("work", boards.get, "A project's board: its groups, columns and items"),
  "boards.item": r("work", boards.item, "One item on a board, with its columns"),
  "boards.people": r("work", boards.people, "Who a person column can name"),
  "boards.activity": r("work", boards.activity, "What changed on a board, or on one item"),
  "boards.exportRows": r("work", boards.exportRows, "A board as rows, for a spreadsheet"),
  "boards.addGroup": c("work", boards.addGroup, "Add a group to a board"),
  "boards.updateGroup": c("work", boards.updateGroup, "Rename or recolour a group"),
  "boards.moveGroup": c("work", boards.moveGroup, "Move a group in front of another"),
  "boards.addColumn": c("work", boards.addColumn, "Add a column to a board"),
  "boards.updateColumn": c("work", boards.updateColumn, "Rename, describe, size, hide or relabel a column"),
  "boards.moveColumn": c("work", boards.moveColumn, "Move a column in front of another"),
  "boards.addItem": c("work", boards.addItem, "Add an item (a task) or a sub-item to a board"),
  "boards.moveItem": c("work", boards.moveItem, "Move an item to another group or place"),
  "boards.setCell": c("work", boards.setCell, "Change one cell of an item (one on a task the client or a vendor sees is an ask)", { outside: theirTask }),
  "boards.removeGroup": del("work", boards.removeGroup, "Delete a group (its items move to the group in moveTo)"),
  "boards.removeColumn": del("work", boards.removeColumn, "Delete a column and what was in it"),

  // ---- marketing: ideas, flows, kits, the Journal ----
  "mktFiles.homes": r("marketing", mktFiles.homes, "The clients and projects marketing work can be for"),
  "mktIdeas.list": r("marketing", mktIdeas.list, "Saved ideas, or the archive"),
  "mktIdeas.search": r("marketing", mktIdeas.search, "Search ideas"),
  "mktIdeas.get": r("marketing", mktIdeas.get, "One idea"),
  "mktIdeas.create": c("marketing", mktIdeas.create, "Save an idea"),
  "mktIdeas.save": c("marketing", mktIdeas.save, "Change an idea (pass it whole, with the rev you read)"),
  "mktIdeas.mark": c("marketing", mktIdeas.mark, "Pin an idea, or archive it"),
  "mktIdeas.remove": del("marketing", mktIdeas.remove, "Delete an idea and its pictures"),
  "mktFlow.list": r("marketing", mktFlow.list, "Flows (reusable step lists) and what was started from them"),
  "mktFlow.get": r("marketing", mktFlow.get, "One flow with its steps"),
  "mktFlow.run": r("marketing", mktFlow.run, "One started flow with its tasks and post"),
  "mktFlow.create": c("marketing", mktFlow.create, "Make a flow"),
  "mktFlow.save": c("marketing", mktFlow.save, "Change a flow's name and steps (pass the rev you read)"),
  "mktFlow.start": c("marketing", mktFlow.start, "Start a flow: a task for each step and a post in the Planner"),
  "mktFlow.makePost": c("marketing", mktFlow.makePost, "Make a started flow's post again after it was deleted"),
  "mktFlow.remove": del("marketing", mktFlow.remove, "Delete a flow (what was started from it stays)"),
  "mktFlow.removeRun": del("marketing", mktFlow.removeRun, "Take a started flow off the page (its tasks and post stay)"),
  "mktKits.list": r("marketing", mktKits.list, "Creative kits"),
  "mktKits.get": r("marketing", mktKits.get, "One creative kit"),
  "mktKits.choices": r("marketing", mktKits.choices, "The brand kits and ideas a creative kit can use"),
  "mktKits.create": c("marketing", mktKits.create, "Make a creative kit"),
  "mktKits.save": c("marketing", mktKits.save, "Change a creative kit's answers, colours, lines and links (pass the rev you read)"),
  "mktKits.set": c("marketing", mktKits.set, "Pick the kit in use, who it's for, the brand under it or its ideas"),
  "mktKits.remove": del("marketing", mktKits.remove, "Delete a creative kit"),
  "mktJournal.list": r("marketing", mktJournal.list, "The Journal's articles"),
  "mktJournal.search": r("marketing", mktJournal.search, "Search articles"),
  "mktJournal.get": { ...r("marketing", mktJournal.get, `One article with its text. ${PAGE}`), page: ["body"] },
  "mktJournal.create": c("marketing", mktJournal.create, "Write an article (body is Markdown), or start one from an idea", { page: ["body"] }),
  "mktJournal.save": c("marketing", mktJournal.save, `Save an article's title, summary and whole text, with the rev you read. ${PAGE}`, { page: ["body"] }),
  "mktJournal.update": c("marketing", mktJournal.update, "Set an article's status, tags, cover, home, or where it was published (nothing is published from here)"),
  "mktJournal.remove": del("marketing", mktJournal.remove, "Delete an article and its pictures"),
  "mktFiles.attach": c("marketing", mktFiles.attach, `Add a file to an idea, a kit, an article, a packet or an email blast ${TAKES_FILE}. inline: true for a picture in its text, placed with ![words](file:ID)`, { outside: openPacket }),
  "mktFiles.detach": del("marketing", mktFiles.detach, "Take a file off marketing work (the file is deleted)"),

  // ---- marketing: packets ----
  "mktPackets.list": r("marketing", mktPackets.list, "Packets: finished brand work for a client or project"),
  "mktPackets.get": { ...r("marketing", mktPackets.get, "One packet with its items, and its link when that's on"), adds: (x) => { const s = x.share as { token?: string } | null; return s?.token ? packetLink(s.token) : {}; } },
  "mktPackets.choices": r("marketing", mktPackets.choices, "What can be added to a packet, one kind at a time"),
  "mktPackets.create": c("marketing", mktPackets.create, "Make a packet"),
  "mktPackets.save": c("marketing", mktPackets.save, "Change a packet's name and description (one whose link is on is an ask)", { outside: openPacket }),
  "mktPackets.setHome": c("marketing", mktPackets.setHome, "Choose the client or project a packet is for (moving it to someone else turns its link off)", { outside: openPacket }),
  "mktPackets.addItem": c("marketing", mktPackets.addItem, "Add something already in the portal to a packet (one whose link is on is an ask)", { outside: openPacket }),
  "mktPackets.putItem": c("marketing", mktPackets.putItem, "Add or change a link or words in a packet (one whose link is on is an ask)", { outside: openPacket }),
  "mktPackets.editItem": c("marketing", mktPackets.editItem, "Move an item, keep it to the team, or take it out (one whose link is on is an ask)", { outside: openPacket }),
  "mktPackets.share": c("marketing", mktPackets.share, "Turn a packet's view-only link off, or on (on is an ask; it returns the address)", {
    askWhen: (a) => (a.on === true ? "Whoever has the link sees everything in the packet that isn't kept to the team." : null), gives: packetLink,
  }),
  "mktPackets.remove": del("marketing", mktPackets.remove, "Delete a packet (its link stops working)"),

  // ---- marketing: the Planner ----
  "posts.list": r("marketing", posts.list, "The Planner's posts"),
  "posts.range": r("marketing", posts.range, "The posts set for a stretch of days"),
  "posts.get": r("marketing", posts.get, "One post with everything on it"),
  "posts.sources": r("marketing", posts.sources, "The projects a post's photos and videos can come from"),
  "posts.reviewVideos": r("marketing", posts.reviewVideos, "Finished cuts in Review a post can use"),
  "posts.fileUrl": r("marketing", posts.fileUrl, "A link that shows a post's Dropbox file for four hours"),
  "publish.saveLink": r("marketing", publish.saveLink, "A link to download a post's file"),
  "social.accounts": r("marketing", social.accounts, "Which Instagram and YouTube accounts are signed in"),
  "posts.create": c("marketing", posts.create, "Make a post (an idea or a draft)"),
  "posts.saveWords": c("marketing", posts.saveWords, "Write a post's captions, notes and YouTube details (pass the rev you read; one on the schedule is an ask)", { outside: onSchedule }),
  "posts.update": c("marketing", posts.update, "Change a post's name, client, where it goes or when (one on the schedule is an ask)", { outside: onSchedule }),
  "posts.addMedia": c("marketing", posts.addMedia, "Add cuts from Review or files from a project's Dropbox folder to a post", { outside: onSchedule }),
  "posts.attach": c("marketing", posts.attach, `Add a photo to a post ${TAKES_FILE}`, { outside: onSchedule }),
  "posts.setCover": c("marketing", posts.setCover, "Pick a post's cover frame, or take it off", { outside: onSchedule }),
  "posts.arrangeMedia": c("marketing", posts.arrangeMedia, "Reorder a post's photos and videos, or take some off", { outside: onSchedule }),
  "posts.useNewest": c("marketing", posts.useNewest, "Use the newest cut of a post's video", { outside: onSchedule }),
  "posts.duplicate": c("marketing", posts.duplicate, "Copy a post"),
  "posts.setStatus": c("marketing", posts.setStatus, "Move a post along (approving or scheduling it is an ask; pass seen, the stamp from posts.get)", {
    outside: onSchedule, askWhen: (a) => (a.status === "scheduled" ? "It goes up by itself at its time." : a.status === "approved" ? "That's the owner's approval of the post." : null),
  }),
  "posts.schedule": ask("marketing", posts.schedule, "Put an approved post on the schedule", "It goes up by itself on that day and time, on every place it's set to go."),
  "posts.markPosted": c("marketing", posts.markPosted, "Say a post went up (someone posted it themselves)"),
  "posts.unmarkPosted": c("marketing", posts.unmarkPosted, "Take a posted mark off"),
  "posts.setApproval": ask("marketing", posts.setApproval, "Choose whether the team's posts need the owner's approval", "With approval off, a teammate can schedule a post on their own."),
  "posts.remove": del("marketing", posts.remove, "Delete a post (what's already online stays up)"),
  "publish.tryAgain": ask("marketing", publish.tryAgain, "Send a post to Instagram or YouTube again now", "It goes up at once."),
  "publish.notThere": ask("marketing", publish.notThere, "Say a post isn't on that platform after all", "It may be posted there by itself at its time."),
  "publish.remindLater": ask("marketing", publish.remindLater, "Remind the owner in an hour to post something themselves", "The owner gets a bell and phone alert."),
  "social.saveKeys": own("marketing", social.saveKeys, "Save Instagram's or YouTube's app keys", "/settings/social"),
  "social.authUrl": own("marketing", social.authUrl, "Sign in to Instagram or YouTube", "/settings/social"),
  "social.disconnect": own("marketing", social.disconnect, "Sign an Instagram or YouTube account out", "/settings/social"),

  // ---- marketing: email blasts ----
  "mktPeople.list": r("marketing", mktPeople.list, "The email list"),
  "mktPeople.reach": r("marketing", mktPeople.reach, "How many people an email for these tags would reach"),
  "mktPeople.fromClients": r("marketing", mktPeople.fromClients, "People on client records (being a client isn't a yes to emails)"),
  "mktPeople.add": ask("marketing", mktPeople.add, "Add people to the email list", "Only people who asked for these emails: how is how they asked, in the owner's words, and is kept with each. Never guess it."),
  "mktPeople.set": c("marketing", mktPeople.set, "Change a person's name or tags on the email list"),
  "mktPeople.stop": ask("marketing", mktPeople.stop, "Unsubscribe someone who asked to be taken off", "Only they can sign up again."),
  "mktPeople.remove": del("marketing", mktPeople.remove, "Take someone off the email list"),
  "mktThreads.list": r("marketing", mktThreads.list, "Email blasts, drafts first"),
  "mktThreads.get": { ...r("marketing", mktThreads.get, `One email blast: its words, who it's for and how it went. ${PAGE}`), page: ["body"] },
  "mktThreads.create": c("marketing", mktThreads.create, "Write an email blast (body is Markdown), or start one from an article or a copy", { page: ["body"] }),
  "mktThreads.save": c("marketing", mktThreads.save, `Save an email blast whole: subject, preview line, text, button and tags, with the rev you read. ${PAGE}`, { page: ["body"] }),
  "mktThreads.test": c("marketing", mktThreads.test, "Send a test of an email blast to the owner's own address"),
  "mktThreads.send": ask("marketing", mktThreads.send, "Send an email blast to its list", "It goes to everyone it's for. count is how many people mktPeople.reach says; tell the owner that number first.", {
    shows: async (ctx, a) => { const x = await get(ctx, "mktBlasts", a.blastId); return x ? [{ label: "Subject", value: String(x.subject) }, { label: "Goes to", value: `${Number(a.count).toLocaleString("en-US")} people${Array.isArray(x.tags) && x.tags.length ? ` tagged ${x.tags.join(", ")}` : ""}` }] : []; },
  }),
  "mktThreads.stop": c("marketing", mktThreads.stop, "Stop an email blast that's going out"),
  "mktThreads.carryOn": ask("marketing", mktThreads.carryOn, "Carry on sending a stopped email blast", "It goes to everyone who hasn't had it yet."),
  "mktThreads.remove": del("marketing", mktThreads.remove, "Delete an email blast"),

  // ---- budget ----
  "budget.setup": r("budget", budget.setup, "Budget's accounts, categories and settings"),
  "budget.projectChoices": r("budget", budget.projectChoices, "The projects a line can be tagged with"),
  "budget.overview": r("budget", budget.overview, "Money in, money out and what's left, for a stretch of days"),
  "budget.transactions": r("budget", budget.transactions, "The lines, filtered by day, account, category, words, or the ones to sort"),
  "budget.entry": r("budget", budget.entry, "One line, with its receipts and the payments it may match"),
  "budget.budgets": r("budget", budget.budgets, "Each category's budget for a month and what's used"),
  "budget.save": c("budget", budget.save, "Add a line, or change one (a bank's line keeps its day, amount and account)"),
  "budget.sort": c("budget", budget.sort, "Sort up to 100 lines into categories"),
  "budget.pair": c("budget", budget.pair, "Match a bank line to payments already counted, so the money counts once"),
  "budget.unpair": c("budget", budget.unpair, "Undo a match"),
  "budget.notSame": c("budget", budget.notSame, "Say a line isn't the same money as what the portal suggests"),
  "budget.merge": c("budget", budget.merge, "Keep one of two lines that are the same money"),
  "budget.attach": c("budget", budget.attach, `Add a receipt to a line ${TAKES_FILE}`),
  "budget.saveAccount": c("budget", budget.saveAccount, "Add or rename a Budget account, or close it", { refuse: (a) => (a.last4 !== undefined ? "The last digits of an account are bank details: the owner adds those on the site." : null) }),
  "budget.saveCategory": c("budget", budget.saveCategory, "Add, rename, move or hide a category"),
  "budget.saveSettings": c("budget", budget.saveSettings, "Set how much of profit is set aside for taxes, and how the car is counted"),
  "budget.saveBudget": c("budget", budget.saveBudget, "Set a category's budget from a month on"),
  "budget.remove": del("budget", budget.remove, "Delete a line and its receipts"),
  "budget.detach": del("budget", budget.detach, "Delete a receipt"),
  "budget.removeAccount": del("budget", budget.removeAccount, "Delete an empty Budget account"),
  "budgetImport.imports": r("budget", budgetImport.imports, "Bank files brought in"),
  "budgetImport.preview": r("budget", budgetImport.preview, "What bringing in a bank file's lines would do"),
  "budgetImport.rules": r("budget", budgetImport.rules, "Rules that sort lines by themselves"),
  "budgetImport.bringIn": c("budget", budgetImport.bringIn, "Bring in a bank file's lines (when it answers more, call it again with the same lines and its importId)"),
  "budgetImport.saveRule": c("budget", budgetImport.saveRule, "Add or change a sorting rule (it sorts the lines already here too)"),
  "budgetImport.undo": del("budget", budgetImport.undo, "Undo a bank file: its lines go (call it again while it answers more)"),
  "budgetImport.removeRule": del("budget", budgetImport.removeRule, "Delete a sorting rule"),
  "budgetTax.taxes": r("budget", budgetTax.taxes, "A year's profit by tax line, mileage and what to set aside"),
  "budgetTax.recurring": r("budget", budgetTax.recurring, "Bills and subscriptions found in the spending"),
  "budgetTax.saveTrip": c("budget", budgetTax.saveTrip, "Log a drive, or change one"),
  "budgetTax.setBill": c("budget", budgetTax.setBill, "Say a payee is or isn't a recurring bill"),
  "budgetTax.removeTrip": del("budget", budgetTax.removeTrip, "Delete a drive"),
  "budgetTax.forAccountant": own("budget", budgetTax.forAccountant, "Download the accountant's file (an export)", "/budget/taxes"),
  "budgetBank.banks": r("budget", budgetBank.banks, "Connected banks and when each was last read"),
  "budgetBank.connect": own("budget", budgetBank.connect, "Connect a bank", "/budget"),
  "budgetBank.choose": own("budget", budgetBank.choose, "Say which account a connected bank's lines belong to", "/budget"),
  "budgetBank.check": own("budget", budgetBank.check, "Read a connected bank again now", "/budget"),
  "budgetBank.disconnect": own("budget", budgetBank.disconnect, "Disconnect a bank", "/budget"),

  // ---- the Gallery, LUTs and recipes, the Sun Planner ----
  "pictures.library": r("looks", pictures.library, "The Gallery's pictures, newest first"),
  "pictures.folders": r("looks", pictures.folders, "The Gallery's folders"),
  "pictures.groups": r("looks", pictures.groups, "The clients and projects with pictures"),
  "pictures.save": c("looks", pictures.save, "Add a picture to the Gallery (one site_upload made). key: any new id of 8 to 60 letters and digits; at: now, in milliseconds; w and h in pixels"),
  "pictures.addFolder": c("looks", pictures.addFolder, "Make a Gallery folder"),
  "pictures.renameFolder": c("looks", pictures.renameFolder, "Rename a Gallery folder"),
  "pictures.rename": c("looks", pictures.rename, "Rename a picture"),
  "pictures.move": c("looks", pictures.move, "Move pictures into a folder, or out of one"),
  "pictures.removeFolder": del("looks", pictures.removeFolder, "Delete a Gallery folder (its pictures stay)"),
  "pictures.remove": del("looks", pictures.remove, "Delete pictures for good"),
  "pictureLinks.targets": r("looks", pictureLinks.targets, "What a picture or folder can be put on"),
  "pictureLinks.of": r("looks", pictureLinks.of, "Where a picture or folder shows"),
  "pictureLinks.on": r("looks", pictureLinks.on, "The pictures on a shoot, a project, a task and so on"),
  "pictureLinks.link": c("looks", pictureLinks.link, "Put pictures or a folder on something (the team sees them there)"),
  "pictureLinks.unlink": c("looks", pictureLinks.unlink, "Take pictures or a folder off something (they stay in the Gallery)"),
  "looks.list": r("looks", looks.list, "The LUTs and recipes"),
  "looks.saveRecipe": c("looks", looks.saveRecipe, "Make a recipe, or change one (recipe is its settings as JSON, as looks.list shows them)"),
  "looks.starRecipe": c("looks", looks.starRecipe, "Star a recipe, or take the star off"),
  "looks.saveLut": c("looks", looks.saveLut, "Add a .cube LUT (one site_upload made). id: any new id of 8 to 40 letters and digits; points: its LUT_3D_SIZE"),
  "looks.changeLut": c("looks", looks.changeLut, "Rename a LUT, or set the log it's made for"),
  "looks.removeRecipe": del("looks", looks.removeRecipe, "Delete a recipe"),
  "looks.removeLut": del("looks", looks.removeLut, "Delete a LUT (recipes that use it stay, without it)"),
  "sunPlanner.find": r("looks", sunPlanner.find, "A US street address as a point on the map"),
  "sunPlanner.shoot": r("looks", sunPlanner.shoot, "A shoot's day, hours and places, for the Sun Planner"),
  "sunPlanner.shoots": r("looks", sunPlanner.shoots, "The shoots a sun view can be saved to"),
  "sunPlanner.views": r("looks", sunPlanner.views, "Saved sun views, or one shoot's"),
  "sunPlanner.saveView": c("looks", sunPlanner.saveView, "Save a sun view: a spot, a day and a time (minute is minutes after midnight there; middle is the same point as lat and lng, up 0 on the ground; copy camera and layers from a view already saved, or use camera x 0, y 0, dist 300, az 200, tilt 45). One for a shoot is an ask", { outside: crewSees }),
  "sunPlanner.renameView": c("looks", sunPlanner.renameView, "Rename a sun view, or put it on a shoot (that's an ask)", { outside: crewSees }),
  "sunPlanner.deleteView": del("looks", sunPlanner.deleteView, "Delete a sun view"),
};
