// C-197 (Heston, Dec 28: "the Claude connector should be able to execute every function on the site"): the parts of the site
// built since the connector was. The same rules as siteActions.ts: what only the team sees is done directly, what reaches a
// client, a vendor or anyone else happens when the owner asked for it in the chat, and money stays the owner's.
import * as boards from "../boards";
import * as calendarAccounts from "../calendarAccounts";
import * as calendarSync from "../calendarSync";
import * as channels from "../channels";
import * as channelTools from "../channelTools";
import * as lists from "../lists";
import * as meetings from "../meetings";
import * as work from "../work";
import * as workNotes from "../workNotes";
import type { QueryCtx } from "../_generated/server";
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
};
