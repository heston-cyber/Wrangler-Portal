// Background jobs. The Dropbox webhook makes imports near-instant; this minute-by-minute check is the backstop
// (and the only trigger until the webhook address is added in the Dropbox app).
import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";
import { isDemoDeployment } from "./lib/demo";

const crons = cronJobs();
// D218 (Dec 4): the demo deployment (DEMO_MODE) runs none of the live jobs (nothing there may reach Dropbox, Bunny,
// Stripe, email or anyone else); it only ends demo links that ran out.
if (isDemoDeployment()) {
  // Review L6: hourly, so an ended link's open sessions lose the copy within the hour (the bar covers it at once).
  crons.interval("demo links past their 14 days", { hours: 1 }, internal.demo.expire, {});
} else {
  crons.interval("dropbox drop folder", { minutes: 1 }, internal.dropbox.sync, {});
  // Bunny storage per version, for the "Storage" detail and Approve final (R2b).
  crons.interval("bunny storage sizes", { hours: 12 }, internal.uploads.refreshStorage, {});
  // Phase 2 Part B step 4 (D51): automatic invoice reminders, for businesses that turned them on.
  crons.interval("invoice reminders", { hours: 1 }, internal.invoiceReminders.runDue, {});
  // Q2 review L3 (Nov 17): handed-over sign-ins whose session ended are cleared once their token can no longer be used.
  crons.interval("hand-back sweep", { hours: 6 }, internal.handBack.sweep, {});
  crons.interval("second step sweep", { hours: 24 }, internal.secondStep.sweep, {});
  // Phase 2b (D62): the upcoming-charge email, 7 days before each subscription charge.
  crons.interval("subscription upcoming charges", { hours: 1 }, internal.subscriptions.runUpcoming, {});
  // Pay in portal (Nov 2): vendor payouts still on their way (or recently posted, in case the bank returns one).
  // Phase 4: email 32, the day before files are due (nothing uploaded yet).
  crons.interval("file request reminders", { hours: 1 }, internal.fileRequests.remindDue, {});
  // Phase 5 (Nov 3): raw footage keep days (email 36) and storage renewals (D140). Never deletes anything.
  crons.interval("raw footage keep days", { hours: 1 }, internal.footage.runDue, {});
  // 5n (D196): Delivery reminders 30 and 7 days before Kept until; ended deliveries leave Delivery (nothing is deleted).
  crons.daily("delivery terms", { hourUTC: 15, minuteUTC: 17 }, internal.delivery.runDue, {});
  crons.interval("vendor payouts", { minutes: 15 }, internal.vendorPayouts.poll, {});
  // D248 (Dec 8): task reminders, to the person the task is given to (bell and email), when their time comes.
  // In the live branch only (D218): the demo deployment emails nobody.
  crons.interval("task reminders", { minutes: 5 }, internal.taskReminders.runDue, {});
  // MK4 (Dec 22): Marketing posts whose time has come, and any run that was cut off. Live branch only: the demo posts nothing.
  crons.interval("marketing posts", { minutes: 1 }, internal.publish.runDue, {});
  crons.daily("instagram and youtube sign-ins", { hourUTC: 13, minuteUTC: 37 }, internal.social.keepUp, {});
  // C-051: completed to-do lists are deleted for good 30 days after they were checked off.
  crons.daily("archived to-do lists", { hourUTC: 9, minuteUTC: 20 }, internal.lists.sweepArchived, {});
  // Dec 16 (site watch): a transcript job that was killed (out of memory or time) is tried again, then marked failed.
  crons.interval("transcripts that stopped", { minutes: 15 }, internal.transcripts.sweepStuck, {});
  // Phase 5c (Nov 3, D128): Site watch's own daily look (8 am Central in winter). The agent runs its own schedule too.
  crons.daily("site watch", { hourUTC: 14, minuteUTC: 7 }, internal.siteWatch.check, {});
  // Phase 5b step 5 (Nov 3, D143): Production › Calendar, two-way with Google Calendar (incremental pull; edit dates written).
  crons.interval("google calendar sync", { minutes: 5 }, internal.calendarSync.pullAll, {});
  crons.interval("connected banks", { hours: 6 }, internal.budgetBank.pullAll, {}); // Budget B4
  crons.interval("added calendar accounts sync", { minutes: 5 }, internal.calendarAccounts.pullAll, {}); // C-058
  // D148 (Nov 4): call sheets' Weather blocks: the forecast fills within a week of the shoot and refreshes the day before
  // (about 5 PM Central; NWS and the Census geocoder, no key).
  crons.daily("call sheet weather", { hourUTC: 23, minuteUTC: 13 }, internal.callSheets.weatherAll, {});
  // Review L5 (Nov 4): booking picks never confirmed with their code are deleted a week after they were let go.
  crons.daily("activity older than a year", { hourUTC: 9, minuteUTC: 47 }, internal.auditLog.purge, {}); // Phase 5e step 3
  crons.daily("sign-in history older than 90 days", { hourUTC: 9, minuteUTC: 51 }, internal.signInLog.purge, {}); // MT5 step 1
  crons.daily("bell older than 90 days", { hourUTC: 9, minuteUTC: 53 }, internal.bell.purge, {}); // Phase 5e step 4 (D146)
  crons.hourly("account deletions that stopped", { minuteUTC: 23 }, internal.accountDeletion.sweep, {}); // Dec 16: Delete my account
  crons.daily("expired exports and kept final exports", { hourUTC: 9, minuteUTC: 57 }, internal.yourData.purge, {}); // Phase 5e step 6
  crons.daily("old invite requests and unfinished sign-ups", { hourUTC: 9, minuteUTC: 49 }, internal.signup.purge, {}); // MT4
  crons.hourly("plans: trials, failed cards and pauses", { minuteUTC: 11 }, internal.wpBilling.tick, {}); // MT5 step 4
  crons.daily("lapsed call picks", { hourUTC: 9, minuteUTC: 41 }, internal.calls.purgeLapsed, {});
}
export default crons;
