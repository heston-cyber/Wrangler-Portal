// C-058 (Dec 19): the calendars manager. Heston approved the read-back plan (card, Dec 19 12:14 PM CT: "Approved,
// Apple on the server"): https://claude.ai/artifact/Vq6AbVxEmLPqxYjN9yjdaG
//
// The main Google account stays where it is (`calendars`, calendar.ts / calendarSync.ts: shoots, edit dates, Meet, Zoom).
// This adds more accounts beside it, each a `calendarAccounts` row:
// - Google: "Add another Google account" signs in with the same Google sign-in set-up (and the same /calendar/callback;
//   the saved state's kind says it's an added account). Its own tokens, calendar list and sync tokens.
// - Apple (iCloud): the Apple ID and an app-specific password (made at account.apple.com). Checked with Apple first, then
//   kept sealed (lib/secretBox.ts). Nothing ever returns it. Only Apple's own servers are called (lib/caldav.ts).
// Who sees an added account: only the person who added it, unless they switch it to the whole team. Clients never.
// Events: rows in calendarEvents with accountId, calendarId "acct:<accountId>:<calendar>". The 5-minute cron pulls each
// account on its own (one broken account never holds up another); writes go back the same way they do for the main
// account (saved first, marked pending, then written by `push`; a retry can't make two). Apple writes carry the ETag,
// so a change made on the iPhone meanwhile is read first, then the portal's edit is written over it (last write wins).
// v1 limits (said in the app): Zoom meetings go on the main account's events; Meet on Google calendars only; a repeating
// Apple event is shown but changed on the iPhone (the portal shows its occurrences read-only).
import { action, internalAction, internalMutation, internalQuery, mutation, query } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireAll, viewerOf, type Me } from "./lib/access";
import { APP_SCHEME, APP_SCHEMES, codeParams, emailOf, gcal, googleSignIn, hasKeys, pkce, scoped, scopedAction, tokenRequest } from "./calendar";
import { startedHere } from "./lib/business";
import { pausedNow } from "./lib/paused";
import { placesOf } from "./lib/place";
import { calendarsOf, inSteps, isRead, listedOf, meetOf, slim, type Slim } from "./calendarSync";
import { NO_TITLE, addDays, fromGoogle, hasDetails, listItem, newEventId, toGoogle, updatedMs, type Span } from "./lib/gcal";
import { audit } from "./lib/audit";
import { cleanPerms } from "./lib/perms";
import { canSeal, open, seal } from "./lib/secretBox";
import { APPLE_START, AppleChanged, AppleForbidden, AppleRefused, AppleTokenGone, dav, deleteEvent, discover, getEvent, listCalendars, putEvent, readChanges, readWindow, syncTokenOf, type Dav } from "./lib/caldav";
import { buildIcs, eventsOf, type IcsEvent } from "./lib/ics";
import { todayCentral } from "./lib/bookings";
import { calendarHasMeetings, eventDeleted, eventNeverMade, followEvent } from "./lib/meetingLink";

type Ctx = QueryCtx | MutationCtx;
type Acct = Doc<"calendarAccounts">;
type Biz = Id<"businesses">;
const BACK_DAYS = 90, AHEAD_DAYS = 395, PAGES = 40, BATCH = 100;
const PERMS = ["shoots", "production"] as const;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Apple's app-specific passwords look like abcd-efgh-ijkl-mnop. Anything else is refused, so nobody pastes their real
// Apple ID password here by mistake.
const APP_PASSWORD = /^[a-z]{4}-?[a-z]{4}-?[a-z]{4}-?[a-z]{4}$/i;

export const calKey = (accountId: string, raw: string) => `acct:${accountId}:${raw}`;
export function splitKey(k: string): { accountId: string; raw: string } | null {
  const m = /^acct:([^:]+):([\s\S]+)$/.exec(k);
  return m ? { accountId: m[1], raw: m[2] } : null;
}
const randomToken = () => { const b = new Uint8Array(24); crypto.getRandomValues(b); return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(""); };
const msg = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Uncaught (Convex)?Error: /, "").slice(0, 200);

const ONLY_ADDER = "This calendar is shared with you to see. Only the person who connected it can add or change its events.";
/** The accounts this person may see: the team's, and their own. */
export function sees(a: Acct, me: Pick<Me, "userId">) { return a.team || a.addedBy === me.userId; }
async function accountFor(ctx: Ctx, me: Pick<Me, "userId">, id: string): Promise<Acct> {
  const aid = ctx.db.normalizeId("calendarAccounts", id);
  const a = aid ? await ctx.db.get(aid) : null;
  if (!a || !sees(a, me)) throw new ConvexError("That calendar account isn't here any more.");
  return a;
}
/** For calendarSync: the account behind an event row, checked for this person (refuses another person's own account). */
export async function rowAccount(ctx: Ctx, me: Pick<Me, "userId">, r: Doc<"calendarEvents">): Promise<Acct> {
  const a = r.accountId ? await ctx.db.get(r.accountId) : null;
  if (!a || !sees(a, me)) throw new ConvexError("That event isn't here any more.");
  if (a.addedBy !== me.userId) throw new ConvexError(ONLY_ADDER);
  if (a.disconnectedAt) throw new ConvexError(`${a.provider === "apple" ? "Apple" : "That Google account"} is disconnected. Reconnect it in Settings › Calendar.`);
  return a;
}
/** For calendarSync.create: an added account's calendar, checked (it must be on the account and writable). */
export async function calendarFor(ctx: Ctx, me: Pick<Me, "userId">, key: string) {
  const k = splitKey(key);
  if (!k) throw new ConvexError("You can't add events to that calendar.");
  const a = await accountFor(ctx, me, k.accountId);
  if (a.addedBy !== me.userId) throw new ConvexError(ONLY_ADDER);
  if (a.disconnectedAt) throw new ConvexError(`${a.provider === "apple" ? "Apple" : "That Google account"} is disconnected. Reconnect it in Settings › Calendar.`);
  const cal = a.list.find((x) => x.id === k.raw && !x.removed);
  if (!cal || !cal.writable) throw new ConvexError("You can't add events to that calendar.");
  return { account: a, cal };
}
/** Queues the write of an event on an added account. */
export async function queueExtraPush(ctx: { scheduler: MutationCtx["scheduler"] }, eventId: Id<"calendarEvents">) {
  await ctx.scheduler.runAfter(0, internal.calendarAccounts.push, { eventId });
}

// ---------- what the pages and the app read ----------

function shape(a: Acct, me: Pick<Me, "userId">) {
  return {
    id: a._id, provider: a.provider, email: a.email, team: a.team, mine: a.addedBy === me.userId,
    disconnected: !!a.disconnectedAt, lastError: a.lastError ?? null, lastSyncedAt: a.lastSyncedAt ?? null, connectedAt: a.connectedAt,
    // Review M5: a shared account is shown to the team; only the person who added it writes to it.
    calendars: a.list.filter((c) => !c.removed).map((c) => ({ id: calKey(a._id, c.id), name: c.ownName ?? c.name, color: c.color, on: c.on, writable: c.writable && a.addedBy === me.userId, busyOnly: !!c.busyOnly })),
  };
}
/** Every calendar account and its calendars (the calendars manager, the website's Settings › Calendar). */
export const list = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireAll(ctx, PERMS);
    const c = await ctx.db.query("calendars").first();
    const main = c ? {
      provider: "google" as const, email: c.email, mine: !me.team, disconnected: !!c.disconnectedAt, lastError: c.lastError ?? null, lastSyncedAt: c.lastSyncedAt ?? null,
      calendars: listedOf(c).map((x) => ({ id: x.id, name: x.name, color: x.color, on: x.on, writable: x.writable, busyOnly: !!x.busyOnly, picked: x.id === c.calendarId })),
    } : null;
    const rows = (await ctx.db.query("calendarAccounts").collect()).filter((a) => sees(a, me)).sort((a, b) => a.connectedAt - b.connectedAt);
    const accounts = rows.map((a) => shape(a, me));
    // Dec 22 (Heston: "I should be able to remove them"): the removed ones this person can put back: their own accounts',
    // and the owner's on the main account.
    const removed = [
      ...(c && !me.team ? calendarsOf(c).filter((x) => x.removed).map((x) => ({ id: x.id, name: x.name, account: c.email })) : []),
      ...rows.filter((a) => a.addedBy === me.userId).flatMap((a) => a.list.filter((x) => x.removed).map((x) => ({ id: calKey(a._id, x.id), name: x.ownName ?? x.name, account: a.email }))),
    ];
    return { main, accounts, removed, googleReady: hasKeys(), appleReady: canSeal() };
  },
});
/** For calendarSync.range: the added accounts' calendars this person sees, shown or not. */
export async function extraCalendars(ctx: Ctx, me: Pick<Me, "userId">) {
  return (await ctx.db.query("calendarAccounts").collect()).filter((a) => sees(a, me)).map((a) => shape(a, me));
}

// ---------- adding a Google account ----------

/** `app` (C-082, Dec 21): started in the iPhone app, or the Mac app (Dec 22). Google's answer then goes back to the app, which finishes it signed in
 *  as the person who started it; without it (the website, older builds) it goes to Settings › Calendar as before. */
export const addGoogle = action({
  args: { app: v.optional(APP_SCHEME) },
  handler: async (ctx, { app }): Promise<string> => {
    const me: { userId: string } = await ctx.runQuery(internal.users.assertAllowed, { perm: [...PERMS] });
    if (!hasKeys()) throw new ConvexError("Google Calendar isn't set up for the portal yet (the Google sign-in keys go in Convex).");
    const state = randomToken();
    const { verifier, ask } = await pkce();
    await ctx.runMutation(internal.dropbox.insertState, { state, userId: me.userId, kind: "calendarAdd", verifier, ...(app ? { app } : {}) });
    return googleSignIn({ prompt: "consent select_account", state, ...ask });
  },
});
/** calendar.callback asks: did one of the apps start this sign-in? Its address to go back to, or null (the website). */
export const stateApp = internalQuery({
  args: { state: v.string() },
  handler: async (ctx, { state }) => {
    const app = (await ctx.db.query("oauthStates").withIndex("by_state", (q) => q.eq("state", state)).unique())?.app;
    return app && (APP_SCHEMES as readonly string[]).includes(app) ? app : null;
  },
});
/** calendar.finish asks first: is this sign-in an added account? */
export const stateKind = internalQuery({
  args: { state: v.string() },
  handler: async (ctx, { state }) => (await ctx.db.query("oauthStates").withIndex("by_state", (q) => q.eq("state", state)).unique())?.kind ?? null,
});
export const takeAddState = internalMutation({
  args: { state: v.string(), userId: v.string() },
  handler: async (ctx, { state, userId }) => {
    const row = await ctx.db.query("oauthStates").withIndex("by_state", (q) => q.eq("state", state)).unique();
    if (!row) return false;
    await ctx.db.delete(row._id);
    return row.kind === "calendarAdd" && row.userId === userId && startedHere(ctx, row) && Date.now() - row.createdAt < 15 * 60_000 ? { verifier: row.verifier } : false;
  },
});
/** Called by calendar.finish (already scoped to the signer's business) for an added Google account. */
export const finishGoogle = internalAction({
  args: { code: v.string(), state: v.string(), userId: v.string() },
  handler: async (ctx, { code, state, userId }): Promise<{ email: string }> => {
    scopedAction(ctx);
    const ok = await ctx.runMutation(internal.calendarAccounts.takeAddState, { state, userId });
    if (!ok) throw new ConvexError("That sign-in expired or was started by someone else. Press Add a Google account again.");
    let tok;
    try { tok = await tokenRequest(codeParams(code, ok.verifier)); }
    catch (e) { throw new ConvexError(msg(e)); }
    if (!tok.refresh_token) throw new ConvexError("Google didn't send a refresh token. Remove the portal from that Google account's third-party access, then add it again.");
    const email = (emailOf(tok.id_token) || "").toLowerCase();
    if (!EMAIL.test(email)) throw new ConvexError("Google didn't say which account this is. Try again.");
    const id: Id<"calendarAccounts"> = await ctx.runMutation(internal.calendarAccounts.saveGoogle, { userId, email, refreshToken: tok.refresh_token, accessToken: tok.access_token!, accessExpiresAt: Date.now() + (tok.expires_in ?? 3600) * 1000 });
    await ctx.scheduler.runAfter(0, internal.calendarAccounts.pull, { accountId: id });
    return { email };
  },
});
export const saveGoogle = internalMutation({
  args: { userId: v.string(), email: v.string(), refreshToken: v.string(), accessToken: v.string(), accessExpiresAt: v.number() },
  handler: async (ctx, a) => {
    scoped(ctx);
    const uid = ctx.db.normalizeId("users", a.userId);
    if (!uid) throw new ConvexError("Sign in first.");
    const main = await ctx.db.query("calendars").first();
    if (main && main.email.toLowerCase() === a.email) throw new ConvexError("That's already the main Google account.");
    const same = (await ctx.db.query("calendarAccounts").collect()).find((x) => x.provider === "google" && x.email === a.email && x.addedBy === uid);
    const tokens = { refreshToken: a.refreshToken, accessToken: a.accessToken, accessExpiresAt: a.accessExpiresAt, disconnectedAt: undefined, lastError: undefined };
    if (same) { await ctx.db.patch(same._id, tokens); return same._id; } // reconnecting keeps its list and sync tokens
    await audit(ctx, { kind: "settings", text: "connected a Google calendar account (private to them until they show it to the team)", where: "Settings › Calendar", link: "/settings/calendar" }); // review L10
    return await ctx.db.insert("calendarAccounts", { provider: "google", email: a.email, addedBy: uid, team: false, ...tokens, list: [], connectedAt: Date.now() });
  },
});

// ---------- adding Apple ----------

export const addApple = action({
  args: { appleId: v.string(), appPassword: v.string() },
  handler: async (ctx, a): Promise<{ id: Id<"calendarAccounts">; calendars: number }> => {
    const me: { userId: string; businessId: Biz | null } = await ctx.runQuery(internal.users.assertAllowed, { perm: [...PERMS] });
    const biz = me.businessId; // MT1: the caller's own business, never a default one
    if (!biz) throw new ConvexError("Which business this is for isn't clear.");
    const appleId = a.appleId.trim().toLowerCase();
    const pw = a.appPassword.trim();
    if (!EMAIL.test(appleId) || appleId.length > 200) throw new ConvexError("Type the email of your Apple Account.");
    if (!APP_PASSWORD.test(pw)) throw new ConvexError("Use an app-specific password (it looks like abcd-efgh-ijkl-mnop), not your Apple Account password. Make one at account.apple.com › Sign-In and Security › App-Specific Passwords.");
    if (!canSeal()) throw new ConvexError("The portal can't lock calendar passwords yet. Ask for help.");
    await ctx.runMutation(internal.calendarAccounts.tryLimit, { asBusiness: biz, userId: me.userId });
    const call = dav(appleId, pw);
    let found;
    try {
      const home = await discover(call);
      const cals = await listCalendars(call, home.home);
      found = { home: home.home, cals };
    } catch (e) {
      if (e instanceof AppleRefused) throw new ConvexError("Apple didn't accept that Apple Account and app-specific password. Check both, or make a new app-specific password.");
      throw new ConvexError(`Apple's calendar server didn't answer: ${msg(e)}`);
    }
    const id: Id<"calendarAccounts"> = await ctx.runMutation(internal.calendarAccounts.saveApple, { asBusiness: biz, userId: me.userId, email: appleId, home: found.home, list: found.cals.map((c) => ({ id: c.url, name: c.name, writable: c.writable })) });
    try {
      const sealed = await seal(pw, id);
      await ctx.runMutation(internal.calendarAccounts.setSealed, { asBusiness: biz, accountId: id, sealed });
    } catch (e) {
      await ctx.runMutation(internal.calendarAccounts.dropAccount, { asBusiness: biz, accountId: id });
      throw new ConvexError(`The password couldn't be locked: ${msg(e)}`);
    }
    await ctx.scheduler.runAfter(0, internal.calendarAccounts.pull, { asBusiness: biz, accountId: id });
    return { id, calendars: found.cals.length };
  },
});
/** At most 10 Apple sign-in tries an hour per person (each one asks Apple). */
export const tryLimit = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    scoped(ctx);
    const now = Date.now();
    const rows = (await ctx.db.query("oauthStates").collect()).filter((r) => r.kind === "appleTry" && r.userId === userId && now - r.createdAt < 3600_000);
    if (rows.length >= 10) throw new ConvexError("Too many tries. Wait an hour, then try again.");
    await ctx.db.insert("oauthStates", { state: `apple-try-${randomToken()}`, userId, kind: "appleTry", createdAt: now });
  },
});
export const saveApple = internalMutation({
  args: { userId: v.string(), email: v.string(), home: v.string(), list: v.array(v.object({ id: v.string(), name: v.string(), writable: v.boolean() })) },
  handler: async (ctx, a) => {
    scoped(ctx);
    const uid = ctx.db.normalizeId("users", a.userId);
    if (!uid) throw new ConvexError("Sign in first.");
    const same = (await ctx.db.query("calendarAccounts").collect()).find((x) => x.provider === "apple" && x.email === a.email && x.addedBy === uid);
    if (same) {
      // Reconnecting: the new password replaces the old (sealed again by the caller), the list and sync stay.
      await ctx.db.patch(same._id, { home: a.home, sealed: undefined, disconnectedAt: undefined, lastError: undefined, list: mergeList(same.list, a.list, true, await takenColors(ctx, same._id)) });
      return same._id;
    }
    await audit(ctx, { kind: "settings", text: "connected an Apple calendar account (private to them until they show it to the team)", where: "Settings › Calendar", link: "/settings/calendar" }); // review L10
    return await ctx.db.insert("calendarAccounts", { provider: "apple", email: a.email, addedBy: uid, team: false, home: a.home, list: mergeList([], a.list, true, await takenColors(ctx)), connectedAt: Date.now() });
  },
});
export const setSealed = internalMutation({
  args: { accountId: v.id("calendarAccounts"), sealed: v.string() },
  handler: async (ctx, { accountId, sealed }) => { scoped(ctx); if (await ctx.db.get(accountId)) await ctx.db.patch(accountId, { sealed, disconnectedAt: undefined }); },
});
export const dropAccount = internalMutation({
  args: { accountId: v.id("calendarAccounts") },
  handler: async (ctx, { accountId }) => {
    scoped(ctx);
    if (!(await ctx.db.get(accountId))) return;
    await ctx.db.delete(accountId);
    await ctx.scheduler.runAfter(0, internal.calendarAccounts.purge, { accountId, before: Date.now() + 1 }); // review L7
  },
});

/** The list from the provider, merged with what's saved (on/off, colour, own names and sync stay). New calendars:
 *  on for Apple and for a Google account's primary calendar; colours the next free ones. */
function mergeList(old: Acct["list"], items: Array<{ id: string; name: string; writable: boolean; primary?: boolean; busyOnly?: boolean }>, appleOn: boolean, taken: Set<number> = new Set()): Acct["list"] {
  const used = new Set([...taken, ...old.map((x) => x.color)]);
  const next = () => { for (let i = 0; i < 8; i++) if (!used.has(i)) { used.add(i); return i; } return used.size % 8; };
  const list = items.slice(0, 100).map((it): Acct["list"][number] => {
    const o = old.find((x) => x.id === it.id);
    if (o) {
      const { busyOnly: was, ...rest } = o;
      if (!!was !== !!it.busyOnly || !o.answers) delete rest.syncToken; // C-083: what's shared changed: read it all again. C-123: and once for unanswered invites
      return { ...rest, answers: true, name: it.name.slice(0, 120), writable: it.writable, ...(it.busyOnly ? { busyOnly: true } : {}) };
    }
    return { id: it.id, name: it.name.slice(0, 120), color: next(), on: appleOn || !!it.primary, writable: it.writable, answers: true, ...(it.busyOnly ? { busyOnly: true } : {}) };
  });
  // Dec 22: a removed one stays removed even while the provider leaves it off the list (it would come back as a new calendar).
  return [...list, ...old.filter((o) => o.removed && !list.some((x) => x.id === o.id))];
}

/** Colours already on the business's other calendars (the main account's and other added accounts'), so a new
 *  calendar picks one nobody uses yet while one is free. */
async function takenColors(ctx: MutationCtx, except?: Id<"calendarAccounts">): Promise<Set<number>> {
  const taken = new Set<number>();
  for (const c of await ctx.db.query("calendars").collect()) for (const x of c.list ?? []) taken.add(x.color);
  for (const a of await ctx.db.query("calendarAccounts").collect()) if (a._id !== except) for (const x of a.list) taken.add(x.color);
  return taken;
}

// ---------- managing ----------

/** A calendar shown or hidden, its colour (0-7) and its name here. */
export const setCalendar = mutation({
  args: { calendarId: v.string(), on: v.optional(v.boolean()), color: v.optional(v.number()), name: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, PERMS);
    const k = splitKey(a.calendarId);
    if (!k) throw new ConvexError("That calendar isn't here any more.");
    const acct = await accountFor(ctx, me, k.accountId);
    if (!acct.list.some((x) => x.id === k.raw && !x.removed)) throw new ConvexError("That calendar isn't here any more.");
    // Review M5: showing, hiding, colour and name are the same for everyone, so only the person who connected it sets them.
    if (acct.addedBy !== me.userId) throw new ConvexError("Only the person who connected this calendar can change it here.");
    if (a.color !== undefined && (!Number.isInteger(a.color) || a.color < 0 || a.color > 7)) throw new ConvexError("Pick one of the colours.");
    const name = a.name === undefined ? undefined : a.name.trim().replace(/\s+/g, " ").slice(0, 80);
    await ctx.db.patch(acct._id, { list: acct.list.map((x) => x.id !== k.raw ? x : {
      ...x, ...(a.on !== undefined ? { on: a.on } : {}), ...(a.on && !x.on ? { shownAt: Date.now() } : {}), ...(a.color !== undefined ? { color: a.color } : {}),
      ...(name !== undefined ? { ownName: name || undefined } : {}),
      ...(a.on === false ? { parts: undefined, syncToken: undefined, syncedAt: undefined } : {}), // a part of WP that shows it asks for it again (readExtraForPart)
    }) });
    if (a.on === true) await ctx.scheduler.runAfter(0, internal.calendarAccounts.pull, { accountId: acct._id });
    if (a.on === false) await ctx.scheduler.runAfter(0, internal.calendarAccounts.purge, { accountId: acct._id, calendarId: calKey(acct._id, k.raw), before: Date.now() });
    return null;
  },
});
/** calendarSync.readForPart for an added account's calendar. Only for the person who added it: for the rest of the team, a
 *  calendar they hid stays hidden (calendarSync.range). */
export async function readExtraForPart(ctx: MutationCtx, me: Me, calendarId: string, on: boolean): Promise<null> {
  const k = splitKey(calendarId);
  if (!k) throw new ConvexError("That calendar isn't here any more.");
  const acct = await accountFor(ctx, me, k.accountId), x = acct.list.find((y) => y.id === k.raw && !y.removed);
  if (!x) throw new ConvexError("That calendar isn't here any more.");
  if (!on) {
    if (!x.parts || acct.addedBy !== me.userId) return null;
    await ctx.db.patch(acct._id, { list: acct.list.map((y) => (y.id === k.raw ? { ...y, parts: undefined, ...(y.on ? {} : { syncToken: undefined, syncedAt: undefined }) } : y)) });
    if (!x.on) await ctx.scheduler.runAfter(0, internal.calendarAccounts.purge, { accountId: acct._id, calendarId, before: Date.now() });
    return null;
  }
  if (acct.addedBy !== me.userId) { if (x.on) return null; throw new ConvexError("Only the person who connected this calendar can show it."); }
  if (x.parts) return null;
  await ctx.db.patch(acct._id, { list: acct.list.map((y) => (y.id === k.raw ? { ...y, parts: true, ...(y.on ? {} : { shownAt: Date.now() }) } : y)) });
  if (!x.on) await ctx.scheduler.runAfter(0, internal.calendarAccounts.pull, { accountId: acct._id });
  return null;
}
/** Takes one calendar off WP (Dec 22), or puts it back (shown). Nothing changes in Google or Apple: it leaves every list
 *  and view here, its copies of events are deleted and it isn't read again until it's back. The main account's: the
 *  owner, and never the one shoots go on. An added account's: the person who added it. */
export const setRemoved = mutation({ whenReadOnly: true,
  args: { calendarId: v.string(), removed: v.boolean() },
  handler: async (ctx, { calendarId, removed }) => {
    const me = await requireAll(ctx, PERMS);
    const change = <T extends { id: string }>(list: T[], id: string) => list.map((x) => (x.id === id ? { ...x, on: !removed, removed: removed || undefined, parts: undefined, syncToken: undefined, syncedAt: undefined, ...(removed ? {} : { shownAt: Date.now() }) } : x));
    // Its copies are deleted, so a change that hasn't reached Google or Apple yet goes first (review M3). One stuck for a day doesn't hold it.
    const waiting = async () => {
      for (const kind of ["create", "update", "delete"] as const) for (const r of await ctx.db.query("calendarEvents").withIndex("by_biz_pending", (q) => q.eq("businessId", scoped(ctx)).eq("pending", kind)).take(500)) {
        if (r.calendarId === calendarId && (r.pendingAt ?? r.createdAt) > Date.now() - 86_400_000) throw new ConvexError("A change to this calendar is still being saved. Try again in a minute.");
      }
    };
    const k = splitKey(calendarId);
    if (k) {
      const a = await accountFor(ctx, me, k.accountId);
      const cal = a.list.find((x) => x.id === k.raw);
      if (!cal) throw new ConvexError("That calendar isn't here any more.");
      if (a.addedBy !== me.userId) throw new ConvexError(`Only the person who connected this calendar can ${removed ? "remove it" : "put it back"}.`);
      if (!!cal.removed === removed) return null;
      if (removed) await waiting();
      await ctx.db.patch(a._id, { list: change(a.list, k.raw) });
      if (removed) await ctx.scheduler.runAfter(0, internal.calendarAccounts.purge, { accountId: a._id, calendarId, before: Date.now() });
      else await ctx.scheduler.runAfter(0, internal.calendarAccounts.pull, { accountId: a._id });
      return null;
    }
    const c = await ctx.db.query("calendars").first();
    const cal = c ? calendarsOf(c).find((x) => x.id === calendarId) : undefined;
    if (!c || !cal) throw new ConvexError("That calendar isn't here any more.");
    if (me.team) throw new ConvexError(`Only the owner can ${removed ? "remove" : "put back"} this calendar.`);
    if (removed && calendarId === c.calendarId) throw new ConvexError("Shoots go on this calendar. Pick another one for shoots in Settings › Calendar, then remove it.");
    if (removed && (await ctx.db.query("callSettings").first())?.calendarId === calendarId) throw new ConvexError("Booking calls checks this calendar for free times. Pick another one in Settings › Booking calls, then remove it.");
    if (!!cal.removed === removed) return null;
    if (removed) await waiting();
    await ctx.db.patch(c._id, { list: change(calendarsOf(c), calendarId).map((x) => (x.id === calendarId ? { ...x, page: undefined } : x)) });
    if (removed) await ctx.scheduler.runAfter(0, internal.calendarSync.purge, { why: "hidden", calendarId, before: Date.now() });
    else await ctx.scheduler.runAfter(0, internal.calendarSync.pull, {});
    await audit(ctx, { kind: "settings", text: `${removed ? "removed" : "put back"} the calendar ${cal.name}`, where: "Settings › Calendar", link: "/settings/calendar" });
    return null;
  },
});
/** Only the person who added an account says whether the team sees it. */
export const setShare = mutation({
  args: { accountId: v.string(), team: v.boolean() },
  handler: async (ctx, { accountId, team }) => {
    const me = await requireAll(ctx, PERMS);
    const a = await accountFor(ctx, me, accountId);
    if (a.addedBy !== me.userId) throw new ConvexError("Only the person who added this account can change who sees it.");
    await ctx.db.patch(a._id, { team });
    if (!team) await ctx.scheduler.runAfter(0, internal.meetings.leaveAccount, { accountId: a._id });
    await audit(ctx, { kind: "settings", text: `${team ? "showed" : "stopped showing"} the calendar account ${a.email} to the team`, where: "Settings › Calendar", link: "/settings/calendar" }); // review L10
    return null;
  },
});
/** Removes an added account: its row (Google tokens or the sealed Apple password) is deleted and its events go (in
 *  batches). Google isn't asked to revoke (see below): the person can remove the portal at myaccount.google.com.
 *  The person who added it, or the owner (a team account someone left behind). */
export const remove = action({ whenReadOnly: true,
  args: { accountId: v.string() },
  handler: async (ctx, { accountId }) => {
    // Review M2: the person who added an account can always remove it, even after losing the calendar switches.
    const me: { userId: Id<"users">; owner: boolean; businessId: Biz | null } = await ctx.runQuery(internal.calendarAccounts.whoAmI, {});
    const biz = me.businessId;
    if (!biz) throw new ConvexError("Which business this is for isn't clear.");
    // Review L6: no Google revoke. It ends the whole grant for that Google account and this app, which would also cut the
    // same Google account connected elsewhere in the portal; the row (and its tokens) is deleted instead.
    await ctx.runMutation(internal.calendarAccounts.beginRemove, { asBusiness: biz, accountId, userId: me.userId, owner: me.owner });
    return null;
  },
});
export const whoAmI = internalQuery({
  args: {},
  handler: async (ctx) => {
    const v = await viewerOf(ctx);
    if (v.kind !== "owner" && v.kind !== "team") throw new ConvexError("Not allowed.");
    // A team member without the calendar switches only gets this far to remove an account they connected earlier.
    if (v.kind === "team" && !PERMS.some((p) => v.team.perms[p])
      && !(await ctx.db.query("calendarAccounts").withIndex("by_user", (q) => q.eq("addedBy", v.userId)).first())) throw new ConvexError("Not allowed.");
    return { userId: v.userId, owner: v.kind === "owner", businessId: (v.businessId ?? null) as Biz | null };
  },
});
export const beginRemove = internalMutation({
  args: { accountId: v.string(), userId: v.id("users"), owner: v.boolean() },
  handler: async (ctx, { accountId, userId, owner }) => {
    scoped(ctx);
    const aid = ctx.db.normalizeId("calendarAccounts", accountId);
    const a = aid ? await ctx.db.get(aid) : null;
    if (!a || !(a.team || a.addedBy === userId)) throw new ConvexError("That calendar account isn't here any more.");
    if (a.addedBy !== userId && !owner) throw new ConvexError("Only the person who added this account (or the owner) can remove it.");
    await ctx.db.delete(a._id);
    await ctx.scheduler.runAfter(0, internal.calendarAccounts.purge, { accountId: a._id, before: Date.now() + 1 });
    await ctx.scheduler.runAfter(0, internal.meetings.leaveAccount, { accountId: a._id });
    await audit(ctx, { kind: "settings", text: a.team ? `removed the calendar account ${a.email}` : "removed a private calendar account", where: "Settings › Calendar", link: "/settings/calendar" });
    return null;
  },
});

/** An added account's (or one of its calendars') copies of events, deleted in batches. */
export const purge = internalMutation({
  args: { accountId: v.id("calendarAccounts"), calendarId: v.optional(v.string()), before: v.number(), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a) => {
    const biz = scoped(ctx);
    const acct = await ctx.db.get(a.accountId), kept = acct?.list.find((x) => calKey(acct._id, x.id) === a.calendarId);
    if (a.calendarId && kept && isRead(kept)) return 0; // shown again meanwhile
    const page = await ctx.db.query("calendarEvents").withIndex("by_biz_pending", (q) => q.eq("businessId", biz)).paginate({ cursor: a.cursor ?? null, numItems: BATCH });
    let n = 0;
    for (const r of page.page) {
      if (r.accountId !== a.accountId || (a.calendarId && r.calendarId !== a.calendarId) || r.createdAt >= a.before) continue;
      await ctx.db.delete(r._id);
      n++;
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.calendarAccounts.purge, { ...a, cursor: page.continueCursor });
    return n;
  },
});

// ---------- sync ----------

/** Review M2: is the person who connected an account still the owner or on the team of this business? */
async function stillHere(ctx: QueryCtx, userId: Id<"users">, biz: Biz) {
  // Second review L-A: the same rules as viewerOf: a live owner membership, or a live team one that still has the
  // switches. MT3: whichever of their businesses they happen to be in right now.
  const u = await ctx.db.get(userId);
  const email = (u?.email ?? "").toLowerCase();
  if (!u || !email) return false;
  const ms = (await placesOf(ctx, email)).filter((m) => m.businessId === biz);
  if (ms.some((m) => m.role === "owner")) return true;
  const team = ms.find((m) => m.role === "team");
  return !!team && PERMS.some((p) => cleanPerms(team.teamRole!, team.perms)[p]);
}
/** Review M2: someone taken off the team: the accounts they connected go, with their events. */
export async function dropAccountsOf(ctx: MutationCtx, userId: Id<"users">) {
  for (const r of await ctx.db.query("calendarAccounts").withIndex("by_user", (q) => q.eq("addedBy", userId)).collect()) {
    await ctx.db.delete(r._id);
    await ctx.scheduler.runAfter(0, internal.calendarAccounts.purge, { accountId: r._id, before: Date.now() + 1 });
  }
}

export const due = internalQuery({
  args: {},
  handler: async (ctx) => {
    const out: Array<{ biz: Biz; accountId: Id<"calendarAccounts"> }> = [];
    const off = await pausedNow(ctx); // MT4
    for (const a of await ctx.db.query("calendarAccounts").collect()) {
      const biz = a.businessId;
      if (!biz || a.disconnectedAt || off.has(biz)) continue;
      if (a.provider === "apple" && !a.sealed) continue; // review L8: still being connected
      if (!(await stillHere(ctx, a.addedBy, biz))) continue; // review M2: they left the team
      out.push({ biz, accountId: a._id });
    }
    return out;
  },
});
export const pullAll = internalAction({
  args: {},
  handler: async (ctx) => {
    const rows: Array<{ biz: Biz; accountId: Id<"calendarAccounts"> }> = await ctx.runQuery(internal.calendarAccounts.due, {});
    for (const r of rows) await ctx.scheduler.runAfter(0, internal.calendarAccounts.pull, { asBusiness: r.biz, accountId: r.accountId });
    return rows.length;
  },
});
/** Run once from the Convex dashboard on a new deployment: does this runtime seal and open, and reach Apple with
 *  PROPFIND (no sign-in: Apple answers 401)? Returns no secrets. */
export const selfTest = internalAction({
  args: {},
  handler: async () => {
    const out: Record<string, unknown> = { canSeal: canSeal() };
    try { const box = await seal("check", "row"); out.sealOpen = (await open(box, "row")) === "check" && (await open(box, "other")) === null; } catch (e) { out.sealOpen = `error: ${msg(e)}`; }
    try {
      const r = await fetch(APPLE_START, { method: "PROPFIND", redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { depth: "0" } });
      out.applePropfind = r.status;
    } catch (e) { out.applePropfind = `error: ${msg(e)}`; }
    return out;
  },
});
export const getAccount = internalQuery({
  args: { accountId: v.id("calendarAccounts") },
  handler: async (ctx, { accountId }) => { scoped(ctx); return await ctx.db.get(accountId); },
});
export const lock = internalMutation({
  args: { accountId: v.id("calendarAccounts") },
  handler: async (ctx, { accountId }) => {
    scoped(ctx);
    const a = await ctx.db.get(accountId);
    if (!a || a.disconnectedAt) return null;
    if (a.pullingSince && Date.now() - a.pullingSince < 10 * 60_000) return null;
    const run = randomToken();
    await ctx.db.patch(a._id, { pullingSince: Date.now(), pullRun: run });
    return run;
  },
});
export const unlock = internalMutation({
  args: { accountId: v.id("calendarAccounts"), run: v.string(), ok: v.boolean(), error: v.optional(v.string()) },
  handler: async (ctx, { accountId, run, ok, error }) => {
    scoped(ctx);
    const a = await ctx.db.get(accountId);
    if (!a || a.pullRun !== run) return;
    await ctx.db.patch(a._id, { pullingSince: undefined, pullRun: undefined, ...(ok ? { lastSyncedAt: Date.now(), lastError: undefined } : {}), ...(error ? { lastError: error.slice(0, 300) } : {}) });
  },
});
export const markGone = internalMutation({
  args: { accountId: v.id("calendarAccounts") },
  handler: async (ctx, { accountId }) => { scoped(ctx); const a = await ctx.db.get(accountId); if (a && !a.disconnectedAt) await ctx.db.patch(a._id, { disconnectedAt: Date.now(), accessToken: undefined, accessExpiresAt: undefined, refreshToken: undefined, sealed: undefined }); },
});
export const saveAccess = internalMutation({
  args: { accountId: v.id("calendarAccounts"), accessToken: v.string(), accessExpiresAt: v.number() },
  handler: async (ctx, a) => { scoped(ctx); if (await ctx.db.get(a.accountId)) await ctx.db.patch(a.accountId, { accessToken: a.accessToken, accessExpiresAt: a.accessExpiresAt }); },
});
export const setList = internalMutation({
  args: { accountId: v.id("calendarAccounts"), items: v.array(v.object({ id: v.string(), name: v.string(), writable: v.boolean(), primary: v.optional(v.boolean()), busyOnly: v.optional(v.boolean()) })) },
  handler: async (ctx, { accountId, items }) => {
    scoped(ctx);
    const a = await ctx.db.get(accountId);
    if (!a) return [];
    const list = mergeList(a.list, items, a.provider === "apple", await takenColors(ctx, a._id));
    await ctx.db.patch(a._id, { list });
    // A calendar gone from the account: its events go too.
    for (const old of a.list) if (!list.some((x) => x.id === old.id)) await ctx.scheduler.runAfter(0, internal.calendarAccounts.purge, { accountId, calendarId: calKey(accountId, old.id), before: Date.now() + 1 });
    return list.filter(isRead).map((x) => ({ id: x.id, writable: x.writable, syncToken: x.syncToken ?? null }));
  },
});
export const saveToken = internalMutation({
  args: { accountId: v.id("calendarAccounts"), calendarId: v.string(), syncToken: v.optional(v.string()), began: v.optional(v.number()) },
  handler: async (ctx, { accountId, calendarId, syncToken, began }) => {
    scoped(ctx);
    const a = await ctx.db.get(accountId);
    // Dec 22 (review M2): hidden, removed or shown again since this read began: the next pull reads it in full.
    const x = a?.list.find((y) => y.id === calendarId);
    if (!x || !isRead(x) || (began !== undefined && (x.shownAt ?? 0) >= began)) return;
    if (a) await ctx.db.patch(a._id, { list: a.list.map((x) => (x.id === calendarId ? { ...x, syncToken, syncedAt: syncToken ? Date.now() : x.syncedAt } : x)) });
  },
});

/** One account's pull: its waiting writes first, then each shown calendar (changes only, or in full the first time). */
export const pull = internalAction({
  args: { accountId: v.id("calendarAccounts") },
  handler: async (ctx, { accountId }): Promise<string> => {
    scopedAction(ctx);
    const run: string | null = await ctx.runMutation(internal.calendarAccounts.lock, { accountId });
    if (!run) return "busy";
    let result = "ok", error: string | undefined;
    try {
      const stuck: Array<Id<"calendarEvents">> = await ctx.runQuery(internal.calendarAccounts.stuck, { accountId });
      for (const eventId of stuck) await ctx.runAction(internal.calendarAccounts.push, { eventId });
      const a: Acct | null = await ctx.runQuery(internal.calendarAccounts.getAccount, { accountId });
      if (!a) return (result = "gone");
      if (a.provider === "google") await pullGoogle(ctx, a);
      else await pullApple(ctx, a);
      return result;
    } catch (e) {
      if (e instanceof Gone) return (result = "disconnected");
      result = "failed";
      error = `Didn't sync: ${msg(e)}`;
      return result;
    } finally {
      await ctx.runMutation(internal.calendarAccounts.unlock, { accountId, run, ok: result === "ok", error });
    }
  },
});
class Gone extends Error {}
type Runner = { runQuery: any; runMutation: any };

// --- Google ---
async function googleToken(ctx: Runner, a: Acct, fresh = false): Promise<string> {
  if (!fresh && a.accessToken && (a.accessExpiresAt ?? 0) > Date.now() + 120_000) return a.accessToken;
  if (!a.refreshToken) throw new Gone("no token");
  let tok;
  try { tok = await tokenRequest({ grant_type: "refresh_token", refresh_token: a.refreshToken }); }
  catch (e) {
    if (/invalid_grant|unauthorized_client|revoked|expired/i.test(msg(e))) { await ctx.runMutation(internal.calendarAccounts.markGone, { accountId: a._id }); throw new Gone("refused"); }
    throw e;
  }
  await ctx.runMutation(internal.calendarAccounts.saveAccess, { accountId: a._id, accessToken: tok.access_token!, accessExpiresAt: Date.now() + (tok.expires_in ?? 3600) * 1000 });
  return tok.access_token!;
}
async function googleCall(ctx: Runner, a: Acct) {
  let token = await googleToken(ctx, a);
  let refreshed = false;
  return async (method: string, path: string, body?: unknown) => {
    let r = await gcal(token, method, path, body);
    if (r.status === 401 && !refreshed) { refreshed = true; token = await googleToken(ctx, a, true); r = await gcal(token, method, path, body); }
    if (r.status === 401) { await ctx.runMutation(internal.calendarAccounts.markGone, { accountId: a._id }); throw new Gone("401"); }
    return r;
  };
}
async function pullGoogle(ctx: Runner, a: Acct) {
  const began = Date.now();
  const call = await googleCall(ctx, a);
  const lr = await call("GET", "/users/me/calendarList?maxResults=250");
  if (lr.status !== 200) throw new Error(`calendar list ${lr.status}`);
  const items = (lr.json?.items ?? []).map(listItem);
  const toPull: Array<{ id: string; writable: boolean; syncToken: string | null }> = await ctx.runMutation(internal.calendarAccounts.setList, { accountId: a._id, items });
  for (const cal of toPull) {
    let tok = cal.syncToken;
    for (let attempt = 0; attempt < 2; attempt++) {
      const full = !tok;
      const run = Date.now();
      let page: string | undefined;
      let restart = false, done = false;
      for (let n = 0; n < PAGES; n++) {
        const q = new URLSearchParams({ singleEvents: "true", maxResults: "250" });
        if (full) { q.set("timeMin", new Date(Date.now() - BACK_DAYS * 86_400_000).toISOString()); q.set("timeMax", new Date(Date.now() + AHEAD_DAYS * 86_400_000).toISOString()); } else q.set("syncToken", tok!);
        if (page) q.set("pageToken", page);
        const r = await call("GET", `/calendars/${encodeURIComponent(cal.id)}/events?${q}`);
        if (r.status === 410) { tok = null; restart = true; break; }
        if (r.status === 404) { done = true; break; }
        if (r.status !== 200) throw new Error(`events ${r.status}`);
        const slims: Slim[] = (r.json?.items ?? []).map(slim);
        await inSteps(slims, (some) =>
          ctx.runMutation(internal.calendarAccounts.apply, { accountId: a._id, calendar: cal.id, run: full ? run : undefined, items: some.filter((s) => s.status !== "cancelled").map((s) => fromSlim(s, cal.writable)).filter((x): x is Item => !!x), removedKeys: some.filter((s) => s.status === "cancelled").map((s) => s.id) }));
        page = r.json?.nextPageToken;
        if (page) continue;
        if (full) await ctx.runMutation(internal.calendarAccounts.sweep, { accountId: a._id, calendar: cal.id, run });
        await ctx.runMutation(internal.calendarAccounts.saveToken, { accountId: a._id, calendarId: cal.id, syncToken: r.json?.nextSyncToken, began });
        done = true;
        break;
      }
      if (done || !restart) break;
    }
  }
}
const ITEM = v.object({
  key: v.string(), title: v.string(), location: v.optional(v.string()), description: v.optional(v.string()),
  date: v.string(), endDate: v.string(), start: v.optional(v.string()), end: v.optional(v.string()),
  guests: v.array(v.object({ email: v.string(), name: v.optional(v.string()) })),
  recurring: v.optional(v.boolean()), readOnly: v.optional(v.boolean()), free: v.optional(v.boolean()),
  visibility: v.optional(v.union(v.literal("public"), v.literal("private"))), reminders: v.optional(v.array(v.number())),
  meet: v.optional(v.string()), htmlLink: v.optional(v.string()), updated: v.number(), href: v.optional(v.string()), etag: v.optional(v.string()), unanswered: v.optional(v.boolean()),
});
type Item = typeof ITEM.type;
function fromSlim(s: Slim, writable: boolean): Item | null {
  const span = fromGoogle(s.start, s.end);
  if (!span) return null;
  const portal = !!(s.priv?.portalShoot || s.priv?.portalDate); // the main account's shoots or edit dates, seen here too: shown, never changed from this account
  return {
    key: s.id, title: s.summary?.trim() || NO_TITLE, ...(s.location?.trim() ? { location: s.location.trim() } : {}), ...(s.description ? { description: s.description } : {}),
    ...span, guests: (s.attendees ?? []).filter((g) => !g.self).map((g) => ({ email: g.email, ...(g.name ? { name: g.name } : {}) })),
    ...(s.recurring ? { recurring: true } : {}), ...(portal || !writable || (s.mine === false && !s.canEdit) ? { readOnly: true } : {}),
    ...(s.free ? { free: true } : {}), ...(s.visibility === "public" || s.visibility === "private" ? { visibility: s.visibility } : {}),
    ...(s.reminders ? { reminders: s.reminders } : {}), ...(s.meet ? { meet: s.meet } : {}), ...(s.htmlLink ? { htmlLink: s.htmlLink } : {}), ...(s.unanswered ? { unanswered: true } : {}), updated: updatedMs(s.updated),
  };
}

// --- Apple ---
async function appleCall(ctx: Runner, a: Acct): Promise<Dav> {
  const pw = a.sealed ? await open(a.sealed, a._id) : null;
  if (!pw) { await ctx.runMutation(internal.calendarAccounts.markGone, { accountId: a._id }); throw new Gone("sealed"); }
  const call = dav(a.email, pw);
  return async (...args) => {
    try { return await call(...args); }
    catch (e) { if (e instanceof AppleRefused) { await ctx.runMutation(internal.calendarAccounts.markGone, { accountId: a._id }); throw new Gone("refused"); } throw e; }
  };
}
const windowDays = () => ({ from: addDays(todayCentral(), -BACK_DAYS), to: addDays(todayCentral(), AHEAD_DAYS) });
function appleItems(objs: Array<{ href: string; etag: string | null; ics: string }>, writable: boolean, me: string): { items: Item[]; hrefs: string[] } {
  const { from, to } = windowDays();
  const items: Item[] = [];
  const hrefs: string[] = [];
  for (const o of objs) {
    if (items.length >= 5000) break; // second review M-A: at most 5,000 events from one read of one calendar
    hrefs.push(o.href);
    let evs: IcsEvent[] = [];
    try { evs = eventsOf(o.ics, from, to); } catch { continue; } // an object the portal can't read is left out
    for (const e of evs) items.push({
      key: e.key, title: e.title, ...(e.location ? { location: e.location } : {}), ...(e.description || e.zoomUrl ? { description: e.description ?? "" } : {}),
      ...e.span, guests: e.guests, // v1: an invitation (it has guests) stays read-only too, since rewriting it here would drop its organizer and guests.
      ...(e.recurring ? { recurring: true, readOnly: true } : !writable || e.invited || e.guests.length ? { readOnly: true } : {}),
      ...(e.free ? { free: true } : {}), ...(e.visibility ? { visibility: e.visibility } : {}), ...(e.reminders ? { reminders: e.reminders } : {}),
      ...(e.waiting?.includes(me.toLowerCase()) ? { unanswered: true } : {}),
      updated: e.updated, href: o.href, ...(o.etag ? { etag: o.etag } : {}),
    });
  }
  return { items, hrefs };
}
async function pullApple(ctx: Runner, a: Acct) {
  const began = Date.now();
  const call = await appleCall(ctx, a);
  const cals = await listCalendars(call, a.home!);
  const toPull: Array<{ id: string; writable: boolean; syncToken: string | null }> = await ctx.runMutation(internal.calendarAccounts.setList, { accountId: a._id, items: cals.map((c) => ({ id: c.url, name: c.name, writable: c.writable })) });
  for (const cal of toPull) {
    const fresh = cals.find((c) => c.url === cal.id);
    if (cal.syncToken && fresh?.syncToken && fresh.syncToken === cal.syncToken) continue; // nothing changed
    if (cal.syncToken) {
      try {
        const ch = await readChanges(call, cal.id, cal.syncToken);
        const { items, hrefs } = appleItems(ch.changed, cal.writable, a.email);
        const gone = [...hrefs, ...ch.removed];
        for (let cursor: string | null = null, more = gone.length > 0; more;) { // the review (M1): a page of rows at a time
          const r: { cursor: string; done: boolean } = await ctx.runMutation(internal.calendarAccounts.dropHrefs, { accountId: a._id, calendar: cal.id, hrefs: gone, removed: ch.removed, keepKeys: items.map((x) => x.key), cursor });
          cursor = r.cursor; more = !r.done;
        }
        await inSteps(items, (some) => ctx.runMutation(internal.calendarAccounts.apply, { accountId: a._id, calendar: cal.id, items: some }));
        await ctx.runMutation(internal.calendarAccounts.saveToken, { accountId: a._id, calendarId: cal.id, syncToken: ch.token, began });
        continue;
      } catch (e) { if (!(e instanceof AppleTokenGone)) throw e; }
    }
    const run = Date.now();
    const { items } = appleItems(await readWindow(call, cal.id, Date.now() - BACK_DAYS * 86_400_000, Date.now() + AHEAD_DAYS * 86_400_000), cal.writable, a.email);
    // What it no longer has goes with the sweep below.
    await inSteps(items, (some) => ctx.runMutation(internal.calendarAccounts.apply, { accountId: a._id, calendar: cal.id, run, items: some }));
    await ctx.runMutation(internal.calendarAccounts.sweep, { accountId: a._id, calendar: cal.id, run });
    await ctx.runMutation(internal.calendarAccounts.saveToken, { accountId: a._id, calendarId: cal.id, syncToken: fresh?.syncToken ?? (await syncTokenOf(call, cal.id)) ?? undefined, began });
  }
}

const byKey = (ctx: Ctx, biz: Biz, calendarId: string, key: string) =>
  ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz).eq("calendarId", calendarId).eq("googleId", key)).first();

/** Apple: an object read again (or removed) replaces all its rows (a series' occurrences may have changed). One page of the
 *  calendar's rows at a time; the caller goes on until it's done, then writes the new ones. */
export const dropHrefs = internalMutation({
  args: { accountId: v.id("calendarAccounts"), calendar: v.string(), hrefs: v.array(v.string()), removed: v.optional(v.array(v.string())), keepKeys: v.array(v.string()), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const biz = scoped(ctx);
    const acct = await ctx.db.get(a.accountId);
    if (!acct || acct.disconnectedAt || !acct.list.some((x) => x.id === a.calendar && isRead(x))) return { cursor: "", done: true };
    const gone = new Set(a.hrefs), keys = new Set(a.keepKeys), removed = new Set(a.removed);
    const page = await ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz).eq("calendarId", calKey(acct._id, a.calendar))).paginate({ cursor: a.cursor, numItems: BATCH });
    for (const r of page.page) if (r.href && gone.has(r.href) && !keys.has(r.googleId) && !r.pending) { // a portal edit on its way stays
      // WP Meetings (M2): only an object Apple says it removed was deleted. One that merely changed can also have moved out of the days the portal reads.
      if (removed.has(r.href)) await eventDeleted(ctx, biz, r);
      await ctx.db.delete(r._id);
    }
    return { cursor: page.continueCursor, done: page.isDone };
  },
});

/** One page of what an account's calendar has. The portal's own edit still on its way wins over an older change. */
export const apply = internalMutation({
  args: { accountId: v.id("calendarAccounts"), calendar: v.string(), items: v.array(ITEM), run: v.optional(v.number()), removedKeys: v.optional(v.array(v.string())) },
  handler: async (ctx, a) => {
    const biz = scoped(ctx);
    const acct = await ctx.db.get(a.accountId);
    if (!acct || acct.disconnectedAt || !acct.list.some((x) => x.id === a.calendar && isRead(x))) return;
    const calendarId = calKey(acct._id, a.calendar);
    const busyOnly = !!acct.list.find((x) => x.id === a.calendar)?.busyOnly;
    const now = Date.now();
    const meetings = await calendarHasMeetings(ctx, biz, calendarId); // WP Meetings (M2): they move with their events
    for (const key of a.removedKeys ?? []) {
      const r = await byKey(ctx, biz, calendarId, key);
      if (!r || r.pending === "create" || (r.pending && (r.pendingAt ?? 0) > now - 60_000)) continue;
      if (meetings) await eventDeleted(ctx, biz, r);
      await ctx.db.delete(r._id);
    }
    for (const it of a.items) {
      const row = await byKey(ctx, biz, calendarId, it.key);
      const seen = a.run ? { seen: a.run } : {};
      const fields = {
        title: it.title, location: it.location, description: it.description, date: it.date, endDate: it.endDate, start: it.start, end: it.end, guests: it.guests,
        recurring: it.recurring, readOnly: it.readOnly, free: it.free, visibility: it.visibility, reminders: it.reminders, meet: it.meet, htmlLink: it.htmlLink, unanswered: it.unanswered,
        href: it.href, etag: it.etag, gUpdated: it.updated, syncedAt: now, ...seen,
      };
      if (row) {
        if (row.pending) { if (a.run) await ctx.db.patch(row._id, seen); continue; } // the portal's edit goes first
        const named = row.title === NO_TITLE && it.title !== NO_TITLE; // C-083: the title is shared now
        const cut = busyOnly && hasDetails(row) && !hasDetails(it); // the calendar went back to busy times only: the old details go
        if (!named && !cut && (it.etag ? it.etag === row.etag : it.updated && it.updated <= row.gUpdated)) {
          const answer = !!row.unanswered !== !!it.unanswered ? { unanswered: it.unanswered } : {}; // C-123
          if (Object.keys({ ...seen, ...answer }).length) await ctx.db.patch(row._id, { ...seen, ...answer });
          continue;
        }
        await ctx.db.patch(row._id, { ...fields, pushError: undefined });
      } else await ctx.db.insert("calendarEvents", { kind: "google", accountId: acct._id, calendarId, googleId: it.key, ...stripUndef(fields), createdAt: now });
      if (meetings) await followEvent(ctx, biz, { calendarId, googleId: it.key, date: it.date, endDate: it.endDate, start: it.start, end: it.end });
    }
  },
});
const stripUndef = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined)) as T;
/** After a full read: what the calendar no longer has goes (not events made here and still on their way). */
export const sweep = internalMutation({
  args: { accountId: v.id("calendarAccounts"), calendar: v.string(), run: v.number(), cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a) => {
    const biz = scoped(ctx);
    const calendarId = calKey(a.accountId, a.calendar);
    const page = await ctx.db.query("calendarEvents").withIndex("by_biz_google", (q) => q.eq("businessId", biz).eq("calendarId", calendarId)).paginate({ cursor: a.cursor ?? null, numItems: BATCH });
    for (const r of page.page) if (!r.pending && (r.seen ?? 0) < a.run && r.createdAt < a.run) await ctx.db.delete(r._id);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.calendarAccounts.sweep, { ...a, cursor: page.continueCursor });
  },
});
export const stuck = internalQuery({
  args: { accountId: v.id("calendarAccounts") },
  handler: async (ctx, { accountId }) => {
    const biz = scoped(ctx);
    const out: Array<Id<"calendarEvents">> = [];
    for (const kind of ["create", "update", "delete"] as const) {
      for (const r of await ctx.db.query("calendarEvents").withIndex("by_biz_pending", (q) => q.eq("businessId", biz).eq("pending", kind)).take(200)) {
        if (r.accountId === accountId && (r.pushError || (r.pendingAt ?? 0) < Date.now() - 30_000)) out.push(r._id);
      }
    }
    return out.slice(0, 50);
  },
});

// ---------- push ----------

export const rowFor = internalQuery({ args: { eventId: v.id("calendarEvents") }, handler: async (ctx, { eventId }) => { scoped(ctx); return await ctx.db.get(eventId); } });

/** Writes an event made, changed or deleted here to its added account. */
export const push = internalAction({
  args: { eventId: v.id("calendarEvents") },
  handler: async (ctx, { eventId }): Promise<string> => {
    scopedAction(ctx);
    const r: Doc<"calendarEvents"> | null = await ctx.runQuery(internal.calendarAccounts.rowFor, { eventId });
    if (!r || !r.pending || !r.accountId) return "nothing";
    const a: Acct | null = await ctx.runQuery(internal.calendarAccounts.getAccount, { accountId: r.accountId });
    const k = splitKey(r.calendarId);
    if (!a || !k || a.disconnectedAt) { await ctx.runMutation(internal.calendarAccounts.pushFailed, { eventId, pendingAt: r.pendingAt ?? 0, error: "That calendar account is disconnected." }); return "disconnected"; }
    try {
      if (a.provider === "google") return await pushGoogle(ctx, a, k.raw, r);
      return await pushApple(ctx, a, k.raw, r);
    } catch (e) {
      await ctx.runMutation(internal.calendarAccounts.pushFailed, { eventId, pendingAt: r.pendingAt ?? 0, error: e instanceof Gone ? "That calendar account is disconnected. Reconnect it in Settings › Calendar." : msg(e) });
      return "failed";
    }
  },
});
async function pushGoogle(ctx: Runner, a: Acct, cal: string, r: Doc<"calendarEvents">): Promise<string> {
  const call = await googleCall(ctx, a);
  const confSend = !!r.confDirty && (r.conf === "meet" || !!r.meet);
  const path = (id?: string) => `/calendars/${encodeURIComponent(cal)}/events${id ? `/${encodeURIComponent(id)}` : ""}?sendUpdates=${r.sendUpdates ?? "none"}${confSend ? "&conferenceDataVersion=1" : ""}`;
  if (r.pending === "delete") {
    const d = await call("DELETE", path(r.googleId));
    if (d.status >= 300 && d.status !== 404 && d.status !== 410) throw new Error(`${d.status}: ${d.json?.error?.message ?? ""}`);
    await ctx.runMutation(internal.calendarAccounts.gone, { eventId: r._id });
    return "deleted";
  }
  const body: Record<string, unknown> = { summary: r.title, location: r.location ?? "", ...toGoogle(r), status: "confirmed" };
  if (r.guestsDirty || r.pending === "create") body.attendees = r.guests.map((g) => ({ email: g.email }));
  if (r.pending === "create" || r.extrasDirty) {
    body.description = r.description ?? "";
    body.reminders = r.reminders ? { useDefault: false, overrides: r.reminders.map((minutes) => ({ method: "popup", minutes })) } : { useDefault: true };
    body.transparency = r.free ? "transparent" : "opaque";
    body.visibility = r.visibility ?? "default";
    if (!r.recurring && (r.rrule || r.pending !== "create")) body.recurrence = r.rrule ? [`RRULE:${r.rrule}`] : [];
  }
  if (confSend) body.conferenceData = r.conf === "meet" ? { createRequest: { requestId: `meet-${r.googleId}-${r.pendingAt ?? 0}`.slice(0, 60), conferenceSolutionKey: { type: "hangoutsMeet" } } } : null;
  let w = r.pending === "create" ? await call("POST", path(), { ...body, id: r.googleId }) : await call("PATCH", path(r.googleId), body);
  if (w.status === 409) w = await call("PATCH", path(r.googleId), body);
  if (r.pending !== "create" && (w.status === 404 || w.status === 410)) { await ctx.runMutation(internal.calendarAccounts.gone, { eventId: r._id }); return "gone"; }
  if (w.status >= 300 || !w.json?.id) throw new Error(`${w.status}: ${w.json?.error?.message ?? w.text.slice(0, 120)}`);
  await ctx.runMutation(internal.calendarAccounts.pushed, { eventId: r._id, pendingAt: r.pendingAt ?? 0, updated: updatedMs(w.json.updated) || Date.now(), htmlLink: typeof w.json.htmlLink === "string" ? w.json.htmlLink : undefined, meet: meetOf(w.json) ?? (r.conf === "meet" ? undefined : ""), confSent: r.conf ?? "none", series: !!r.rrule && r.pending === "create" });
  return "written";
}
async function pushApple(ctx: Runner, a: Acct, cal: string, r: Doc<"calendarEvents">): Promise<string> {
  const call = await appleCall(ctx, a);
  const href = r.href ?? new URL(`${encodeURIComponent(r.googleId)}.ics`, cal.endsWith("/") ? cal : `${cal}/`).toString();
  if (r.pending === "delete") {
    try { await deleteEvent(call, href, r.etag ?? null); }
    catch (e) { if (!(e instanceof AppleChanged)) throw e; const now = await getEvent(call, href); if (now) await deleteEvent(call, href, now.etag); }
    await ctx.runMutation(internal.calendarAccounts.gone, { eventId: r._id });
    return "deleted";
  }
  if (r.recurring) throw new Error("A repeating Apple event is changed on your iPhone or Mac.");
  const ics = buildIcs({ uid: r.googleId, title: r.title, location: r.location, description: r.description, span: r as Span, free: r.free, visibility: r.visibility, reminders: r.reminders, rrule: r.rrule });
  let etag: string | null;
  try { etag = await putEvent(call, href, ics, r.pending === "create" ? null : r.etag ?? null); }
  catch (e) {
    if (e instanceof AppleForbidden) { await ctx.runMutation(internal.calendarAccounts.refused, { eventId: r._id, pendingAt: r.pendingAt ?? 0 }); return "refused"; }
    if (!(e instanceof AppleChanged)) throw e;
    // Changed on Apple's side since the portal read it (or a retried create is already there): last write wins.
    const now = await getEvent(call, href);
    if (!now && r.pending !== "create") { await ctx.runMutation(internal.calendarAccounts.gone, { eventId: r._id }); return "gone"; }
    etag = await putEvent(call, href, ics, now?.etag ?? null);
  }
  await ctx.runMutation(internal.calendarAccounts.pushed, { eventId: r._id, pendingAt: r.pendingAt ?? 0, updated: Date.now(), href, etag: etag ?? undefined, series: !!r.rrule && r.pending === "create" });
  return "written";
}
export const pushed = internalMutation({
  args: { eventId: v.id("calendarEvents"), pendingAt: v.number(), updated: v.number(), htmlLink: v.optional(v.string()), meet: v.optional(v.string()), confSent: v.optional(v.string()), href: v.optional(v.string()), etag: v.optional(v.string()), series: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    scoped(ctx);
    const r = await ctx.db.get(a.eventId);
    if (!r) return;
    const same = (r.pendingAt ?? 0) === a.pendingAt;
    if (same && a.series && r.accountId) {
      // A new repeating event: its occurrences come back with the next read; this row (the series) makes way for them.
      await ctx.db.delete(r._id);
      await ctx.scheduler.runAfter(0, internal.calendarAccounts.pull, { accountId: r.accountId });
      return;
    }
    await ctx.db.patch(r._id, {
      gUpdated: Math.max(r.gUpdated, a.updated), syncedAt: Date.now(), pushError: undefined,
      ...(a.meet !== undefined ? { meet: a.meet || undefined } : {}), ...(a.confSent !== undefined && (r.conf ?? "none") === a.confSent ? { confDirty: undefined } : {}),
      ...(a.htmlLink ? { htmlLink: a.htmlLink } : {}), ...(a.href ? { href: a.href } : {}), ...(a.etag ? { etag: a.etag } : { ...(a.href ? { etag: undefined } : {}) }),
      ...(same ? { pending: undefined, pendingAt: undefined, guestsDirty: undefined, extrasDirty: undefined, base: undefined } : r.pending === "create" ? { pending: "update" as const } : {}),
    });
  },
});
/** Second review L-F: Apple keeps this calendar read-only. The calendar shows as view only, the portal's change is
 *  dropped (a new event goes; a change waits for Apple's copy on the next read), and it isn't retried. */
export const refused = internalMutation({
  args: { eventId: v.id("calendarEvents"), pendingAt: v.number() },
  handler: async (ctx, a) => {
    const biz = scoped(ctx);
    const r = await ctx.db.get(a.eventId);
    if (!r || !r.accountId || (r.pendingAt ?? 0) !== a.pendingAt) return;
    const acct = await ctx.db.get(r.accountId);
    const k = splitKey(r.calendarId);
    if (acct && k) await ctx.db.patch(acct._id, { list: acct.list.map((x) => x.id === k.raw ? { ...x, writable: false, syncToken: undefined } : x) });
    if (r.pending === "create") { await eventNeverMade(ctx, biz, r); await ctx.db.delete(r._id); return; }
    await ctx.db.patch(r._id, { pending: undefined, pendingAt: undefined, etag: undefined, gUpdated: 0, guestsDirty: undefined, extrasDirty: undefined, base: undefined, pushError: "Apple keeps this calendar view only, so the change wasn't saved there." });
    await ctx.scheduler.runAfter(0, internal.calendarAccounts.pull, { accountId: acct!._id });
  },
});
export const pushFailed = internalMutation({
  args: { eventId: v.id("calendarEvents"), pendingAt: v.number(), error: v.string() },
  handler: async (ctx, a) => { scoped(ctx); const r = await ctx.db.get(a.eventId); if (r && (r.pendingAt ?? 0) === a.pendingAt) await ctx.db.patch(r._id, { pushError: a.error.slice(0, 200) }); },
});
export const gone = internalMutation({ args: { eventId: v.id("calendarEvents") }, handler: async (ctx, { eventId }) => { const biz = scoped(ctx); const r = await ctx.db.get(eventId); if (!r) return; await eventDeleted(ctx, biz, r); await ctx.db.delete(eventId); } });
