// MT2 (Dec 22), T2.6: the only reads allowed to cover more than one business's records, each with why. Any other one
// fails the test file whose tests ran it (tests/setup.ts), naming its line. A new list goes through the guard for one
// business, or reads by an index that starts with businessId; add a line here only when neither can work.
import type { WideRead } from "./readWatch";

/** file, some of the line's own text, why. */
export const ALLOWED: ReadonlyArray<readonly [file: string, line: string, why: string]> = [
  // By age or due time, a few hundred at a time: a job takes what's due, whoever's it is, and comes back for the rest.
  ["auditLog.ts", 'q.lt("at", Date.now() - KEEP_DAYS', "clears old entries, 500 at a time"],
  ["bell.ts", 'q.lt("at", Date.now() - KEEP_DAYS', "clears old entries, 500 at a time"],
  ["lists.ts", 'q.gt("completedAt", 0).lt("completedAt", cut)', "archives finished lists, 200 at a time"],
  ["taskReminders.ts", 'q.gt("remindAt", 0).lte("remindAt", now)', "reminders due now, 200 at a time"],
  ["taskReminders.ts", 'q.gt("remindAt", now).lte("remindAt", now + LOOK_AHEAD)', "reminders in the next six minutes, 200 at a time"],
  ["publish.ts", 'q.gt("sendAt", 0).lte("sendAt", now)', "posts whose time has come, 200 at a time"],
  ["publish.ts", 'q.lte("nextAt", now)', "posts being sent, 200 at a time"],
  ["yourData.ts", 'q.gt("expiresAt", 0).lt("expiresAt", now)', "clears expired downloads, 200 at a time"],
  ["transcripts.ts", 'q.eq("status", "running").lte("updatedAt", now - STUCK_AFTER_MS)', "stuck ones, 100 at a time"],
  // A row or a few per business: finding which businesses have the job to do.
  ["calendarAccounts.ts", 'for (const a of await ctx.db.query("calendarAccounts").collect())', "a few connected accounts per business"],
  ["calendarSync.ts", 'query("calendars").collect()).filter((c) => !c.disconnectedAt)', "one connected calendar per business"],
  ["dropbox.ts", 'query("dropbox").collect()).map((d) => d.businessId)', "one connection per business"],
  // One record's own key range.
  ["footage.ts", 'q.gte("key", `final:${projectId}:`)', "one project's notes, by a key that holds its id"],
  ["channelAlerts.ts", 'q.gte("key", stretch).lt("key", upTo(stretch))', "one person's items about one channel, by a key that holds both ids"],
  ["channelAlerts.ts", 'q.gte("key", all).lt("key", upTo(all))', "one person's items about one channel, by a key that holds both ids"],
  // Logins belong to people, not to a business.
  ["accountDeletion.ts", 'query("users").collect()).filter((u) => u._id !== userId)', "every login; to page past about 30,000"],
  ["accountDeletion.ts", 'query("projects").withIndex("by_remind", (q) => q.gt("remindAt", 0))', "one person's own reminders, in whichever business; only projects with one still to come"],
  // Checks and one-off moves, run by hand.
  ["business.ts", 'query("memberships").collect()', "selfTest"],
  ["business.ts", 'for await (const u of ctx.db.query("users"))', "selfTest"],
  ["callSheets.ts", 'query("wsBuilds").collect()).filter((x) => x.kind === "callsheet")', "a finished one-off move"],
  ["callSheets.ts", 'query("wsTemplates").collect()).filter((x) => x.kind === "callsheet")', "a finished one-off move"],
  ["guests.ts", 'for (const cs of await ctx.db.query("callSheets").collect())', "a finished one-off move"],
  ["migrations.ts", "", "one-off moves and their checks"],
  // Always run for one business on the site (the guard narrows them); only tests call them with none.
  ["dropbox.ts", 'q.eq("status", "waiting")', "tests only"],
  ["dropbox.ts", 'q.eq("status", "importing")', "tests only"],
  ["dropbox.ts", 'q.eq("dropboxFolder", pf.folder)', "tests only"],
  ["lib/register.ts", 'q.eq("number", number)', "tests only"],
  ["connector.ts", 'const projects = new Map((await ctx.db.query("projects").collect())', "tests only"],
  ["connector.ts", 'const all = await ctx.db.query("videos").collect()', "tests only"],
  ["dropboxOut.ts", 'query("dropbox").first())?.twoWay', "tests only"],
  ["dropboxOut.ts", 'q.gte("pathLower", r.from).lt("pathLower", r.to)', "tests only"],
  ["lib/dropboxRepath.ts", 'q.gte("dropboxPath", "")', "tests only"],
  ["lib/dropboxRepath.ts", ": await ctx.db.query(t).collect())", "tests only"],
  ["lib/dropboxRepath.ts", 'q.gte("dropboxPath", r.from).lt("dropboxPath", r.to)', "tests only"],
  ["lib/dropboxRepath.ts", 'q.gte("pathLower", r.from).lt("pathLower", r.to)', "tests only"],
];

/** The reads not on the list, as "work.ts:209 tasks (every record): the line". `lineOf` gives a file's line. */
export const notAllowed = (reads: WideRead[], lineOf: (file: string, line: number) => string): string[] => reads.flatMap((r) => {
  const [, file, n] = /^([^:]+):(\d+)/.exec(r.at) ?? [, "?", "0"];
  const text = lineOf(file!, Number(n));
  return ALLOWED.some(([f, has]) => f === file && text.includes(has)) ? [] : [`convex/${r.at} ${r.table} (${r.how}): ${text.trim()}`];
});
