// Phase 5d step 1 (Nov 4, D119, D144, Q54–Q56, Q86): booking calls with leads. Frames S5 · Phase 5d: Settings ›
// Booking calls (801:8966), the lead's page (801:10421 pick a time, 801:10512 your details, 801:10611 booked,
// 801:10666 no times open), Manage your call (802:10221) and its Cancel dialog, the lead page's Upcoming call card,
// emails 43 and 52–56.
//   - The page is app.wranglerportal.com/book/<business slug>. No login. It's open only while Google Calendar is
//     connected and Settings › Booking calls has been saved.
//   - Open times come from the hours offered (the business's wall clock), less what's busy on the calendar ticked under
//     "Calendar checked" (read from Google when the page opens, at most once a minute) and the calls already booked.
//   - A pick is held, then that time is read from Google once more before it's booked: two leads can't both get it,
//     and a meeting added in Google a minute ago still counts. The Google event has a Meet link and invites the lead.
//   - The lead moves or cancels from a private link (email 43). The owner gets emails 52–54 (switch "Booked calls" in
//     Notifications) and a Needs you row on the Dashboard until Done. A lead who books twice keeps one card.
//   - Signed in as another business's owner, the page shows nothing of this one (the database guard), like other links.
import { focusBusiness, visit, visitPublic, internalAction, internalMutation, internalQuery, mutation, query, type Scope } from "./lib/functions";
import { audit } from "./lib/audit";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import { eachBusiness } from "./lib/eachBusiness";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireMe, requireAll } from "./lib/access";
import { bump, bumpDay } from "./lib/rate";
import { randomToken, sha256Hex } from "./lib/hash";
import { SITE } from "./lib/site";
import { TZ, mayShow, momentOf } from "./lib/gcal";
import { DEFAULT_PREFS, busyFrom, checkPrefs, openSlots, window, type CallPrefs, type Span } from "./lib/callSlots";
import { Disconnected, google, hasKeys, scopedAction } from "./calendar";
import { businessContact } from "./lib/business";
import { mailBrandOf } from "./lib/mail";
import { callBookedMail, callCancelledMail, callCodeMail, callMovedMail, ownerCallMail } from "./lib/mails";
import { deliverOnce } from "./invoiceReminders";
import { callLine } from "./messages";

type Ctx = QueryCtx | MutationCtx;
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
const READ_EVERY = 60_000;          // the calendar is read again at most once a minute
const FRESH_FOR = 10 * 60_000;      // a booking needs busy times read in the last 10 minutes
const MAX_UPCOMING = 3;             // per email address
const HOLD_FOR = 5 * 60_000;        // review L1: a held time or a move still unchecked after this is let go
const CODE_FOR = 10 * 60_000;       // Heston (Nov 4, 21:57): the emailed code works for 10 minutes; the time is held till then
const CODE_TRIES = 5;               // wrong codes before the pick is let go (a new code doesn't reset them: review L2)
const CODE_MAX = 30 * 60_000;       // review L1: a pick waits for its code 30 minutes at most, new codes included
const RESENDS = 3;                  // new codes per pick
const WAITING_HOLD = 5;             // review M1: picks waiting for a code that hold their time, per business
const PURGE_AFTER = 7 * 86_400_000; // review L5: a pick that was never confirmed is deleted after a week
const CODE = /^\d{6}$/;
/** A 6-digit code, every digit equally likely. */
function newCode() {
  const b = new Uint32Array(1);
  for (;;) { crypto.getRandomValues(b); if (b[0] < 4_294_000_000) return String(b[0] % 1_000_000).padStart(6, "0"); }
}
const codeHash = async (callId: string, code: string) => sha256Hex(`call-code:${callId}:${code}`);
const LIVE = (c: Doc<"calls">) => c.status === "booked" || c.status === "holding" || c.status === "verifying";
/** A pick waiting for its code holds its time while the code still works (and it's one of the first five waiting). */
const holds = (c: Doc<"calls">, now: number) => c.status !== "verifying" || (!c.noHold && !!c.code && c.code.until > now);
/** Review M2: the Google event's id is fixed up front (lower-case hex is valid for Google), so it can always be removed. */
export const callEventId = (callId: string) => `call${Array.from(new TextEncoder().encode(callId), (b) => b.toString(16).padStart(2, "0")).join("")}`.slice(0, 1000);
const tidy = (s: string | undefined, max: number) => (s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim().slice(0, max);
const validZone = (tz: string) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };

const prefsOf = (row: Doc<"callSettings"> | null): CallPrefs => (row ? { lengthMin: row.lengthMin, bufferMin: row.bufferMin, aheadDays: row.aheadDays, noticeHours: row.noticeHours, hours: row.hours } : DEFAULT_PREFS);
const settingsRow = (ctx: Ctx) => ctx.db.query("callSettings").first();
const connection = (ctx: Ctx) => ctx.db.query("calendars").first();
/** Open for booking: Google set up, connected, a calendar to write to, and the settings saved. */
async function openState(ctx: Ctx) {
  const row = await settingsRow(ctx);
  const conn = await connection(ctx);
  // Heston (Nov 4, 21:57): the owner can switch the page off; calls already booked can still be moved or cancelled.
  const ready = !!row && hasKeys() && !!conn && !conn.disconnectedAt && !!conn.calendarId; // booked calls can still move
  return { row, conn, ready, open: ready && !row?.paused, checkId: row?.calendarId ?? conn?.calendarId ?? null };
}

async function bizBySlug(ctx: Ctx, slug: string) {
  const s = slug.trim().toLowerCase();
  if (!SLUG.test(s)) return null;
  return await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", s)).unique();
}
/** Calls that hold a time: booked or held, and any new time being checked. `except`: a call being moved. */
async function takenSpans(ctx: Ctx, now: number, except?: Id<"calls">): Promise<Span[]> {
  const out: Span[] = [];
  for (const c of await ctx.db.query("calls").withIndex("by_start", (q) => q.gte("start", now - 86_400_000)).collect()) {
    if (c._id === except) continue;
    if (LIVE(c) && holds(c, now)) out.push({ s: c.start, e: c.end }); // a time waiting for its code is held too
    if (c.moving) out.push({ s: c.moving.start, e: c.moving.end });
  }
  return out;
}

async function brandBits(ctx: Ctx, biz: Doc<"businesses">) {
  return { name: biz.name, legalName: biz.legalName ?? null, owner: null as string | null, logoUrl: biz.logoFileId ? await ctx.storage.getUrl(biz.logoFileId) : null };
}

// ---------- the lead's page (no login) ----------

/** /book/<slug>: the business, the call, and the open times (moments; the page shows them in the lead's zone).
 *  With `token` (moving a booked call), that call's own time doesn't block. */
export const page = query({
  args: { slug: v.string(), token: v.optional(v.string()) },
  handler: async (ctx, { slug, token }) => {
    const biz = await bizBySlug(ctx, slug);
    if (!biz) return null;
    await visitPublic(ctx, biz._id);
    const { row, open, ready } = await openState(ctx);
    const business = await brandBits(ctx, biz);
    const mine = token && TOKEN.test(token) ? await ctx.db.query("calls").withIndex("by_token", (q) => q.eq("token", token)).unique() : null;
    // Switched off, the page is closed, except to a lead moving a call already booked (review L4).
    if (!row || !(open || (ready && mine?.status === "booked"))) return { state: "closed" as const, business };
    const now = Date.now();
    const busy = row.busy && row.busy.at > now - FRESH_FOR ? row.busy.spans : null;
    const slots = busy ? openSlots(prefsOf(row), now, busy, await takenSpans(ctx, now, mine?._id), 600, row.busy!.e) : [];
    return {
      state: "open" as const, business, lengthMin: row.lengthMin,
      reading: !busy || (!!row.readingAt && row.readingAt > now - 30_000), readAt: row.busy?.at ?? null, error: !busy && !!row.busy?.error, slots,
    };
  },
});

/** The page asks for busy times to be read again (when it opens, and Check again). At most once a minute. */
export const refresh = mutation({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const biz = await bizBySlug(ctx, slug);
    if (!biz) return null;
    await visitPublic(ctx, biz._id);
    const { row, ready } = await openState(ctx);
    if (!ready || !row) return null; // a booked call can still be moved while the page is off
    const now = Date.now();
    if (row.busy && row.busy.at > now - READ_EVERY) return "fresh";
    if (row.readingAt && row.readingAt > now - 30_000) return "reading";
    await bump(ctx, "callRead", String(biz._id));
    await ctx.db.patch(row._id, { readingAt: now });
    await ctx.scheduler.runAfter(0, internal.calls.readBusy, {});
    return "reading";
  },
});

async function dealFor(ctx: MutationCtx, name: string, email: string, note: string, when: string) {
  const now = Date.now();
  const all = await ctx.db.query("deals").collect();
  const deal = all.find((d) => !d.closedAt && ((d.contactEmail ?? "").toLowerCase() === email || (d.lead?.email ?? "").toLowerCase() === email));
  if (deal) {
    await ctx.db.patch(deal._id, { history: [...deal.history, { kind: "call", at: now, detail: `Booked a call: ${when}` }], updatedAt: now });
    return deal._id;
  }
  return await ctx.db.insert("deals", {
    title: name.slice(0, 160), stage: "lead", source: "call", contactEmail: email,
    lead: { name, email, ...(note ? { message: note } : {}), fields: [], at: now },
    history: [{ kind: "call", at: now, detail: `Booked a call: ${when}` }], createdAt: now, updatedAt: now,
  });
}
const centralWhen = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Pick a time. Heston (Nov 4, 21:57): it's held for 10 minutes while the lead types the 6-digit code emailed to them
 *  (verify); nothing else is made until then. The page follows the call by its token. */
export const book = mutation({
  args: { slug: v.string(), start: v.number(), name: v.string(), email: v.string(), note: v.optional(v.string()), tz: v.string(), website: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const biz = await bizBySlug(ctx, a.slug);
    if (!biz) throw new ConvexError("This booking page isn't open.");
    await visitPublic(ctx, biz._id);
    // The hidden field only a robot fills in: it looks booked, and nothing is made.
    if (tidy(a.website, 200)) return { token: null, error: null };
    const { row, open } = await openState(ctx);
    if (!open || !row) throw new ConvexError("This booking page isn't open.");
    const name = tidy(a.name, 120), email = a.email.trim().toLowerCase(), note = tidy(a.note, 2000);
    if (!name) throw new ConvexError("Add your name.");
    if (email.length > 254 || !EMAIL.test(email)) throw new ConvexError("Check your email address.");
    const tz = validZone(a.tz) ? a.tz : TZ;
    await bump(ctx, "callBook", `${biz._id}:${email}`);
    const now = Date.now();
    // Not thrown: a throw would undo the read of the calendar this asks for.
    if (!row.busy || row.busy.at < now - FRESH_FOR) {
      await ctx.scheduler.runAfter(0, internal.calls.readBusy, {});
      return { token: null, error: "The open times have changed. Pick a time again." };
    }
    const mineAll = await ctx.db.query("calls").withIndex("by_email", (q) => q.eq("email", email)).collect();
    // Review L3: only calls actually booked count; a pick still waiting for its code is replaced by this one.
    if (mineAll.filter((c) => (c.status === "booked" || c.status === "holding") && c.start >= now).length >= MAX_UPCOMING) throw new ConvexError("You already have calls booked. Move one of those instead.");
    // Review M1, L2: picks and code emails have their own limits (per business, per address, per day); the business's
    // booking limits are counted when a call is really made (verify).
    await bump(ctx, "callPickBiz", String(biz._id));
    await bumpDay(ctx, "callPickDay", String(biz._id));
    await bumpDay(ctx, "callCodeDay", `${biz._id}:${email}`);
    await bumpDay(ctx, "callCodeAddr", email);
    for (const c of mineAll) if (c.status === "verifying") await lapse(ctx, c, "Let go: the lead picked another time", now);
    if (!openSlots(prefsOf(row), now, row.busy.spans, await takenSpans(ctx, now), 600, row.busy.e).includes(a.start)) return { token: null, error: "That time was just taken. Pick another." };
    const waiting = (await ctx.db.query("calls").withIndex("by_start", (q) => q.gte("start", now)).collect()).filter((c) => c.status === "verifying" && holds(c, now)).length;
    const end = a.start + row.lengthMin * 60_000;
    const token = randomToken(18);
    const callId = await ctx.db.insert("calls", { name, email, ...(note ? { note } : {}), start: a.start, end, tz, status: "verifying", ...(waiting >= WAITING_HOLD ? { noHold: true } : {}), token, history: [{ at: now, text: "Picked on the booking page" }], createdAt: now, updatedAt: now });
    await sendCode(ctx, callId, now, now);
    return { token, error: null };
  },
});

/** A new code for a pick waiting on one: saved as a hash, emailed, and let go after 10 minutes (never more than 30
 *  minutes after the pick). Wrong tries carry over to the new code. */
async function sendCode(ctx: MutationCtx, callId: Id<"calls">, pickedAt: number, now: number, keep?: { tries: number; resends: number }) {
  const code = newCode();
  const until = Math.min(now + CODE_FOR, pickedAt + CODE_MAX);
  await ctx.db.patch(callId, { code: { hash: await codeHash(callId, code), tries: keep?.tries ?? 0, resends: keep?.resends ?? 0, sent: now, until } });
  await ctx.scheduler.runAfter(0, internal.calls.codeMail, { callId, code, at: now });
  await ctx.scheduler.runAfter(until - now, internal.calls.expire, { callId });
}
/** Review L5: a pick that's let go keeps no note or name, and is deleted after a week. */
async function lapse(ctx: MutationCtx, c: Doc<"calls">, text: string, now: number) {
  await ctx.db.patch(c._id, { status: "lapsed", code: undefined, note: undefined, name: "", history: [...c.history, { at: now, text }], updatedAt: now });
}

async function callByToken(ctx: Ctx, token: string) {
  if (!TOKEN.test(token)) return null;
  const c = await visit(ctx, (db) => db.query("calls").withIndex("by_token", (q) => q.eq("token", token)).unique());
  if (!c) return null;
  focusBusiness(ctx, c.businessId);
  return c;
}

/** /call/<token>: the lead's own call (email 43's Reschedule or cancel). */
export const manage = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const c = await callByToken(ctx, token);
    if (!c) return null;
    const biz = c.businessId ? await ctx.db.get(c.businessId) : null;
    if (!biz) return null;
    const now = Date.now();
    return {
      status: c.status, name: c.name, email: c.email, start: c.start, end: c.end, tz: c.tz, meet: c.meet ?? null, slug: biz.slug,
      business: { ...(await brandBits(ctx, biz)), owner: biz.ownerName ?? null }, moving: !!c.moving, moveFailed: c.moveFailed ?? null, moveTaken: c.moveTaken ?? null, past: c.end <= now,
      canChange: (c.status === "booked") && c.start > now && !c.moving,
      code: c.status === "verifying" && c.code ? { until: c.code.until, triesLeft: CODE_TRIES - c.code.tries, sentAt: c.code.sent } : null,
    };
  },
});

/** The lead types the code from their email. Right: the time is held and checked with Google, then booked (the card is
 *  made now). Wrong five times, or too late: the pick is let go. Answers come back as `error`, not thrown, so a wrong
 *  try is still counted. */
export const verify = mutation({
  args: { token: v.string(), code: v.string() },
  handler: async (ctx, a) => {
    const c = await callByToken(ctx, a.token);
    if (!c) throw new ConvexError("This link doesn't work.");
    await bump(ctx, "callVerify", a.token);
    if (c.status !== "verifying" || !c.code) return { error: c.status === "lapsed" ? "This pick has run out. Pick a time again." : null };
    const now = Date.now();
    if (now >= c.code.until) {
      await lapse(ctx, c, "Not booked: the code ran out", now);
      return { error: "That code has run out. Pick a time again." };
    }
    const code = a.code.replace(/\s/g, "");
    if (!CODE.test(code) || (await codeHash(c._id, code)) !== c.code.hash) {
      await bumpDay(ctx, "callWrongDay", `${c.businessId}:${c.email}`); // review L2: wrong codes per address per day
      const tries = c.code.tries + 1;
      if (tries >= CODE_TRIES) {
        await lapse(ctx, c, "Not booked: wrong code too many times", now);
        return { error: "That code was wrong too many times. Pick a time again." };
      }
      await ctx.db.patch(c._id, { code: { ...c.code, tries }, updatedAt: now });
      return { error: `That code isn't right. ${CODE_TRIES - tries} ${CODE_TRIES - tries === 1 ? "try" : "tries"} left.` };
    }
    // Review L1, L4: the time is checked again: the page still on, the notice still kept, nobody else on it.
    const { row, open } = await openState(ctx);
    if (!open || !row) { await lapse(ctx, c, "Not booked: the booking page was switched off", now); return { error: "Booking isn't open right now. Nothing was booked." }; }
    // The notice is judged from when the time was picked (the code takes a minute or two); the pick waits 30 minutes at most.
    if (c.start <= now || !openSlots(prefsOf(row), c.createdAt, row.busy?.spans ?? [], await takenSpans(ctx, now, c._id), 600).includes(c.start)) {
      await lapse(ctx, c, "Not booked: the time was no longer open", now);
      return { error: "That time isn't open any more. Pick another." };
    }
    await bump(ctx, "callBookBiz", String(c.businessId)); // review M1: the business's limits count calls really made
    await bumpDay(ctx, "callBookDay", String(c.businessId));
    const dealId = await dealFor(ctx, c.name, c.email, c.note ?? "", centralWhen(c.start));
    await ctx.db.patch(c._id, { status: "holding", dealId, code: undefined, heldAt: now, history: [...c.history, { at: now, text: "Email confirmed with the code" }], updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.calls.confirm, { callId: c._id });
    await ctx.scheduler.runAfter(HOLD_FOR, internal.calls.expire, { callId: c._id }); // review L1: a hold that never resolves
    return { error: null };
  },
});

/** Send code again: a new code (the old one stops working), up to 10 more minutes but never past 30 from the pick.
 *  Three per pick; wrong tries carry over. */
export const resendCode = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const c = await callByToken(ctx, token);
    if (!c) throw new ConvexError("This link doesn't work.");
    const now = Date.now();
    if (c.status !== "verifying" || !c.code || now >= c.code.until) throw new ConvexError("This pick has run out. Pick a time again.");
    if ((c.code.resends ?? 0) >= RESENDS) throw new ConvexError("No more codes for this pick. Pick a time again.");
    if (now - c.code.sent < 30_000) throw new ConvexError("A code was just sent. Check your inbox, and your spam folder.");
    await bump(ctx, "callCode", token);
    await bump(ctx, "callBook", `${c.businessId}:${c.email}`); // shares the lead's hourly limit on picks
    await bumpDay(ctx, "callCodeDay", `${c.businessId}:${c.email}`);
    await bumpDay(ctx, "callCodeAddr", c.email);
    await sendCode(ctx, c._id, c.createdAt, now, { tries: c.code.tries, resends: (c.code.resends ?? 0) + 1 });
  },
});

/** Pick a different time: the pick waiting for its code lets its time go (review L3). */
export const release = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const c = await callByToken(ctx, token);
    if (!c) throw new ConvexError("This link doesn't work.");
    await bump(ctx, "callChange", token);
    if (c.status === "verifying") await lapse(ctx, c, "Let go: the lead picked another time", Date.now());
  },
});

/** The lead cancels (Cancel the call?). Off both calendars; emails 55 and 53. */
export const cancel = mutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const c = await callByToken(ctx, token);
    if (!c) throw new ConvexError("This link doesn't work.");
    await bump(ctx, "callChange", token);
    if (c.status === "cancelled") return;
    if (c.status === "holding") throw new ConvexError("Your call is still being booked. Try again in a moment.");
    if (c.status !== "booked") throw new ConvexError("This call isn't booked.");
    if (c.start <= Date.now()) throw new ConvexError("This call has already started.");
    const now = Date.now();
    await ctx.db.patch(c._id, { status: "cancelled", cancelledBy: "lead", moving: undefined, notice: { kind: "cancelled", at: now }, history: [...c.history, { at: now, text: "Cancelled by the lead" }], updatedAt: now });
    if (c.dealId) { const d = await ctx.db.get(c.dealId); if (d) await ctx.db.patch(d._id, { history: [...d.history, { kind: "call", at: now, detail: `Cancelled their call: ${centralWhen(c.start)}` }], updatedAt: now }); }
    await callLine(ctx, { ...c, status: "cancelled" }, "cancelled"); // Phase 5d step 2: a line in the lead's thread
    await ctx.scheduler.runAfter(0, internal.calls.dropEvent, { callId: c._id });
    await ctx.scheduler.runAfter(0, internal.calls.mail, { callId: c._id, what: "cancelled", at: now });
  },
});

/** The lead picks a new time. Checked with Google like a new booking; emails 56 and 54 once it's moved. */
export const reschedule = mutation({
  args: { token: v.string(), start: v.number(), tz: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const c = await callByToken(ctx, a.token);
    if (!c) throw new ConvexError("This link doesn't work.");
    await bump(ctx, "callChange", a.token);
    await bump(ctx, "callChangeBiz", String(c.businessId ?? "default"));
    if (c.status !== "booked") throw new ConvexError("This call isn't booked.");
    if (c.moving) throw new ConvexError("A new time is already being checked.");
    const now = Date.now();
    if (c.start <= now) throw new ConvexError("This call has already started.");
    const { row, ready } = await openState(ctx);
    if (!ready || !row) throw new ConvexError("Calls can't be moved here right now. Reply to the email instead."); // the switch doesn't stop moves (review L4)
    if (!row.busy || row.busy.at < now - FRESH_FOR) {
      await ctx.scheduler.runAfter(0, internal.calls.readBusy, {});
      return { error: "The open times have changed. Pick a time again." };
    }
    if (!openSlots(prefsOf(row), now, row.busy.spans, await takenSpans(ctx, now, c._id), 600, row.busy.e).includes(a.start)) return { error: "That time was just taken. Pick another." };
    const tz = a.tz && validZone(a.tz) ? a.tz : c.tz;
    await ctx.db.patch(c._id, { moving: { start: a.start, end: a.start + (c.end - c.start), at: now }, moveTaken: undefined, moveFailed: undefined, tz, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.calls.confirmMove, { callId: c._id });
    await ctx.scheduler.runAfter(HOLD_FOR, internal.calls.expire, { callId: c._id });
    return { error: null };
  },
});

// ---------- Google (run for one business, without anyone's sign-in) ----------

export const readInputs = internalQuery({
  args: { callId: v.optional(v.id("calls")) },
  handler: async (ctx, { callId }) => {
    const { row, conn, checkId } = await openState(ctx);
    const call = callId ? await ctx.db.get(callId) : null;
    return { prefs: prefsOf(row), hasRow: !!row, checkId, writeId: conn?.calendarId ?? null, call, business: (await businessContact(ctx, call?.businessId ?? row?.businessId ?? null)).name };
  },
});
export const saveBusy = internalMutation({
  args: { at: v.number(), s: v.number(), e: v.number(), spans: v.array(v.object({ s: v.number(), e: v.number() })), error: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const row = await settingsRow(ctx);
    if (!row) return;
    if (a.error) { await ctx.db.patch(row._id, { readingAt: undefined, busy: { ...(row.busy ?? { at: 0, s: a.s, e: a.e, spans: [] }), error: a.error.slice(0, 200) } }); return; }
    await ctx.db.patch(row._id, { readingAt: undefined, busy: { at: a.at, s: a.s, e: a.e, spans: a.spans.slice(0, 3000) } });
  },
});

type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any; text: string }>;
async function busyBetween(call: Call, calendarId: string, s: number, e: number): Promise<Array<Span & { id?: string }>> {
  const out: Array<Span & { id?: string }> = [];
  let page: string | undefined;
  for (let i = 0; i < 5; i++) {
    const q = new URLSearchParams({ timeMin: new Date(s).toISOString(), timeMax: new Date(e).toISOString(), singleEvents: "true", maxResults: "2500", showDeleted: "false", ...(page ? { pageToken: page } : {}) });
    const r = await call("GET", `/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
    if (r.status !== 200) throw new Error(`${r.status}: ${r.json?.error?.message ?? r.text.slice(0, 120)}`);
    const items = (r.json?.items ?? []) as Array<{ id?: string } & Parameters<typeof busyFrom>[0][number]>;
    for (const it of items) for (const sp of busyFrom([it], momentOf)) out.push({ ...sp, id: it.id });
    page = r.json?.nextPageToken;
    if (!page) break;
  }
  return out;
}

/** Reads what's busy on the checked calendar for the whole bookable window. */
export const readBusy = internalAction({
  args: {},
  handler: async (ctx): Promise<string> => {
    scopedAction(ctx);
    const d = await ctx.runQuery(internal.calls.readInputs, {});
    if (!d.hasRow || !d.checkId) return "off";
    const now = Date.now();
    const w = window(d.prefs, now);
    try {
      const call = await google(ctx);
      const spans = (await busyBetween(call, d.checkId, w.s, w.e)).map(({ s, e }) => ({ s, e }));
      await ctx.runMutation(internal.calls.saveBusy, { at: now, s: w.s, e: w.e, spans });
      return "ok";
    } catch (e) {
      await ctx.runMutation(internal.calls.saveBusy, { at: now, s: w.s, e: w.e, spans: [], error: e instanceof Disconnected ? "Google Calendar isn't connected." : String((e as Error).message) });
      return "failed";
    }
  },
});

const overlaps = (a: Span, b: Span) => a.s < b.e && b.s < a.e;

/** A held time: read Google once more for it; then book it (event with a Meet link, the lead invited) or say taken. */
export const confirm = internalAction({
  args: { callId: v.id("calls") },
  handler: async (ctx, { callId }): Promise<string> => {
    scopedAction(ctx);
    const d = await ctx.runQuery(internal.calls.readInputs, { callId });
    const c = d.call;
    if (!c || c.status !== "holding") return "skipped";
    const guard = { s: c.start - d.prefs.bufferMin * 60_000, e: c.end + d.prefs.bufferMin * 60_000 };
    let call: Call;
    try { call = await google(ctx); } catch (e) {
      await ctx.runMutation(internal.calls.booked, { callId, error: e instanceof Disconnected ? "Google Calendar isn't connected." : String((e as Error).message) });
      return "booked without calendar";
    }
    try {
      if (d.checkId && (await busyBetween(call, d.checkId, guard.s, guard.e)).some((b) => overlaps(guard, b))) {
        await ctx.runMutation(internal.calls.taken, { callId });
        return "taken";
      }
    } catch { /* couldn't read: the time was free a few minutes ago, so it's booked */ }
    if (!d.writeId) { await ctx.runMutation(internal.calls.booked, { callId, error: "No calendar picked in Settings › Calendar." }); return "booked without calendar"; }
    // Review H1: Google sends this invite from the owner's account to an address nobody has checked, so nothing the lead
    // typed goes in it (their name and note stay in the portal and email 52).
    const body = {
      id: callEventId(callId),
      summary: `Call with ${d.business}`,
      description: `Booked on the ${d.business} booking page. The lead's details are in Wrangler Portal.`,
      start: { dateTime: new Date(c.start).toISOString(), timeZone: TZ }, end: { dateTime: new Date(c.end).toISOString(), timeZone: TZ },
      attendees: [{ email: c.email, displayName: c.name }],
      conferenceData: { createRequest: { requestId: `call-${callId}`, conferenceSolutionKey: { type: "hangoutsMeet" } } },
      guestsCanModify: false, guestsCanInviteOthers: false,
    };
    try {
      let r = await call("POST", `/calendars/${encodeURIComponent(d.writeId)}/events?conferenceDataVersion=1&sendUpdates=all`, body);
      if (r.status === 409) r = await call("GET", `/calendars/${encodeURIComponent(d.writeId)}/events/${encodeURIComponent(body.id)}`); // a retry: it was made already
      if (r.status >= 300 || !r.json?.id) throw new Error(`${r.status}: ${r.json?.error?.message ?? r.text.slice(0, 120)}`);
      const meet = (r.json.hangoutLink as string | undefined) ?? ((r.json.conferenceData?.entryPoints ?? []) as Array<{ entryPointType?: string; uri?: string }>).find((x) => x.entryPointType === "video")?.uri;
      await ctx.runMutation(internal.calls.booked, { callId, event: { id: String(r.json.id), calendarId: d.writeId }, ...(meet ? { meet } : {}) });
      return "booked";
    } catch (e) {
      await ctx.runMutation(internal.calls.booked, { callId, error: e instanceof Disconnected ? "Google Calendar isn't connected." : String((e as Error).message) });
      return "booked without calendar";
    }
  },
});

export const booked = internalMutation({
  args: { callId: v.id("calls"), event: v.optional(v.object({ id: v.string(), calendarId: v.string() })), meet: v.optional(v.string()), error: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const c = await ctx.db.get(a.callId);
    if (!c) return;
    if (c.status !== "holding") { // let go meanwhile (review L1, M2): the event made for it comes off again
      if (a.event) { await ctx.db.patch(c._id, { event: a.event }); await ctx.scheduler.runAfter(0, internal.calls.dropEvent, { callId: c._id, force: true }); }
      return;
    }
    const now = Date.now();
    await ctx.db.patch(c._id, {
      status: "booked", ...(a.event ? { event: a.event } : {}), ...(a.meet ? { meet: a.meet } : {}), ...(a.error ? { calError: a.error.slice(0, 200) } : {}),
      notice: { kind: "booked", at: now }, history: [...c.history, { at: now, text: a.error ? "Booked (it didn't reach your calendar)" : "Booked" }], updatedAt: now,
    });
    await callLine(ctx, { ...c, ...(a.meet ? { meet: a.meet } : {}) }, "booked");
    await ctx.scheduler.runAfter(0, internal.calls.mail, { callId: c._id, what: "booked", at: now });
  },
});
export const taken = internalMutation({
  args: { callId: v.id("calls") },
  handler: async (ctx, { callId }) => {
    const c = await ctx.db.get(callId);
    if (!c || c.status !== "holding") return;
    const now = Date.now();
    await ctx.db.patch(c._id, { status: "taken", history: [...c.history, { at: now, text: "The time was taken on the calendar meanwhile" }], updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.calls.readBusy, {});
  },
});

/** A new time for a booked call: read Google for it (its own event doesn't count), then move the event. */
export const confirmMove = internalAction({
  args: { callId: v.id("calls") },
  handler: async (ctx, { callId }): Promise<string> => {
    scopedAction(ctx);
    const d = await ctx.runQuery(internal.calls.readInputs, { callId });
    const c = d.call;
    if (!c || c.status !== "booked" || !c.moving) return "skipped";
    const to = c.moving;
    const guard = { s: to.start - d.prefs.bufferMin * 60_000, e: to.end + d.prefs.bufferMin * 60_000 };
    try {
      const call = await google(ctx);
      if (d.checkId && (await busyBetween(call, d.checkId, guard.s, guard.e)).some((b) => b.id !== c.event?.id && overlaps(guard, b))) {
        await ctx.runMutation(internal.calls.moved, { callId, taken: true });
        return "taken";
      }
      if (c.event) {
        const r = await call("PATCH", `/calendars/${encodeURIComponent(c.event.calendarId)}/events/${encodeURIComponent(c.event.id)}?sendUpdates=all`, { start: { dateTime: new Date(to.start).toISOString(), timeZone: TZ }, end: { dateTime: new Date(to.end).toISOString(), timeZone: TZ } });
        if (r.status >= 300) throw new Error(`${r.status}: ${r.json?.error?.message ?? r.text.slice(0, 120)}`);
      }
      await ctx.runMutation(internal.calls.moved, { callId });
      return "moved";
    } catch {
      // Review M3: the portal and the calendar must agree: the call stays where it was, and the lead is told to try again.
      await ctx.runMutation(internal.calls.moved, { callId, failed: true });
      return "not moved";
    }
  },
});
export const moved = internalMutation({
  args: { callId: v.id("calls"), taken: v.optional(v.boolean()), failed: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const c = await ctx.db.get(a.callId);
    if (!c || c.status !== "booked" || !c.moving) return;
    const now = Date.now();
    if (a.failed) { await ctx.db.patch(c._id, { moving: undefined, moveFailed: now, updatedAt: now }); return; }
    if (a.taken) {
      await ctx.db.patch(c._id, { moving: undefined, moveTaken: now, updatedAt: now });
      await ctx.scheduler.runAfter(0, internal.calls.readBusy, {});
      return;
    }
    await ctx.db.patch(c._id, {
      was: { start: c.start, end: c.end }, start: c.moving.start, end: c.moving.end, moving: undefined, calError: undefined,
      notice: { kind: "moved", at: now }, history: [...c.history, { at: now, text: `Moved by the lead (was ${centralWhen(c.start)})` }], updatedAt: now,
    });
    if (c.dealId) { const d = await ctx.db.get(c.dealId); if (d) await ctx.db.patch(d._id, { history: [...d.history, { kind: "call", at: now, detail: `Moved their call: ${centralWhen(c.moving.start)}` }], updatedAt: now }); }
    await callLine(ctx, { ...c, start: c.moving.start, end: c.moving.end }, "moved");
    await ctx.scheduler.runAfter(0, internal.calls.mail, { callId: c._id, what: "moved", at: now });
  },
});

/** A cancelled call comes off the calendar (Google tells the lead too). */
export const dropEvent = internalAction({
  args: { callId: v.id("calls"), force: v.optional(v.boolean()) },
  handler: async (ctx, { callId, force }): Promise<string> => {
    scopedAction(ctx);
    const d = await ctx.runQuery(internal.calls.readInputs, { callId });
    if (!d.call || (!force && d.call.status !== "cancelled")) return "nothing";
    const ev = d.call.event ?? (d.writeId ? { id: callEventId(callId), calendarId: d.writeId } : null);
    if (!ev) return "nothing";
    try {
      const call = await google(ctx);
      const r = await call("DELETE", `/calendars/${encodeURIComponent(ev.calendarId)}/events/${encodeURIComponent(ev.id)}?sendUpdates=all`);
      if (r.status >= 300 && r.status !== 404 && r.status !== 410) throw new Error(`${r.status}`);
      return "removed";
    } catch (e) {
      await ctx.runMutation(internal.calls.calFailed, { callId, error: `It didn't come off your calendar: ${String((e as Error).message).slice(0, 120)}` }); // review L5
      return "failed";
    }
  },
});
export const calFailed = internalMutation({
  args: { callId: v.id("calls"), error: v.string() },
  handler: async (ctx, { callId, error }) => { const c = await ctx.db.get(callId); if (c) await ctx.db.patch(c._id, { calError: error.slice(0, 200) }); },
});
/** Review L1: a hold or a move nobody resolved (a job that died) is let go after five minutes. */
export const expire = internalMutation({
  args: { callId: v.id("calls") },
  handler: async (ctx, { callId }) => {
    const c = await ctx.db.get(callId);
    if (!c) return;
    const now = Date.now();
    if (c.status === "verifying" && (!c.code || now >= c.code.until - 1000)) await lapse(ctx, c, "Not booked: the code wasn't entered", now);
    else if (c.status === "holding" && now - (c.heldAt ?? c.createdAt) >= HOLD_FOR - 1000) await ctx.db.patch(c._id, { status: "taken", history: [...c.history, { at: now, text: "Not booked: the calendar couldn't be checked" }], updatedAt: now });
    else if (c.moving && now - c.moving.at >= HOLD_FOR - 1000) await ctx.db.patch(c._id, { moving: undefined, moveFailed: now, updatedAt: now });
  },
});

/** Review L5: once a day, picks never confirmed are deleted a week after they were let go (each in its own business). */
export const lapsedDue = internalQuery({
  args: {},
  handler: async (ctx): Promise<Array<{ id: Id<"calls">; biz: Id<"businesses"> | null }>> => (await ctx.db.query("calls").collect()).filter((c) => c.status === "lapsed" && c.updatedAt < Date.now() - PURGE_AFTER).slice(0, 500).map((c) => ({ id: c._id, biz: c.businessId ?? null })),
});
export const purge = internalMutation({
  args: { callId: v.id("calls") },
  handler: async (ctx, { callId }) => { const c = await ctx.db.get(callId); if (c?.status === "lapsed" && c.updatedAt < Date.now() - PURGE_AFTER) await ctx.db.delete(c._id); },
});
export const purgeLapsed = internalAction({
  args: {},
  handler: async (ctx): Promise<number> => {
    let n = 0;
    await eachBusiness(ctx, "calls.purgeLapsed", ctx.asBusiness, async (asBusiness) => {
      for (const x of await ctx.runQuery(internal.calls.lapsedDue, { asBusiness })) try { await ctx.runMutation(internal.calls.purge, { callId: x.id, ...(x.biz ? { asBusiness: x.biz } : {}) }); n++; } catch (e) { console.error("call purge", String((e as Error).message).slice(0, 120)); }
    });
    return n;
  },
});

// ---------- emails 43, 52–56 ----------

/** The code email. Sent only while the pick still waits for it. */
export const codeMail = internalAction({
  args: { callId: v.id("calls"), code: v.string(), at: v.number() },
  handler: async (ctx, { callId, code, at }): Promise<void> => {
    const d = await ctx.runQuery(internal.calls.mailData, { callId });
    if (!d || d.c.status !== "verifying" || d.c.code?.sent !== at) return;
    const when = callWhenShort(d.c.start, d.c.tz);
    await deliverOnce(ctx, `call:code:${callId}:${at}`, "call_code", d.c.email, callCodeMail(d.brand, { code, minutes: CODE_FOR / 60_000, when }), d.brand.replyTo, d.businessId);
  },
});
const callWhenShort = (ms: number, tz: string) => {
  const z = validZone(tz) ? tz : TZ;
  return `${new Date(ms).toLocaleString("en-US", { timeZone: z, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ${new Intl.DateTimeFormat("en-US", { timeZone: z, timeZoneName: "short" }).formatToParts(ms).find((x) => x.type === "timeZoneName")?.value ?? ""}`.trim();
};

export const mailData = internalQuery({
  args: { callId: v.id("calls") },
  handler: async (ctx, { callId }) => {
    const c = await ctx.db.get(callId);
    if (!c) return null;
    const contact = await businessContact(ctx, c.businessId ?? null);
    const biz = c.businessId ? await ctx.db.get(c.businessId) : null;
    return { c, brand: await mailBrandOf(ctx, c.businessId ?? null), ownerEmail: contact.ownerEmail, slug: biz?.slug ?? "", businessId: c.businessId ?? null };
  },
});
export const mail = internalAction({
  args: { callId: v.id("calls"), what: v.union(v.literal("booked"), v.literal("moved"), v.literal("cancelled")), at: v.number() },
  handler: async (ctx, { callId, what, at }): Promise<void> => {
    const d = await ctx.runQuery(internal.calls.mailData, { callId });
    if (!d) return;
    const { c, brand } = d;
    const manage = `${SITE()}/call/${c.token}`;
    const lead = what === "booked" ? callBookedMail(brand, { name: c.name, start: c.start, end: c.end, tz: c.tz, meet: c.meet ?? null, invite: !!c.event, link: manage })
      : what === "moved" ? callMovedMail(brand, { name: c.name, start: c.start, end: c.end, wasStart: c.was?.start ?? c.start, wasEnd: c.was?.end ?? c.end, tz: c.tz, meet: c.meet ?? null, link: manage })
      : callCancelledMail(brand, { name: c.name, start: c.start, end: c.end, tz: c.tz, bookLink: `${SITE()}/book/${d.slug}` });
    await deliverOnce(ctx, `call:${what}:lead:${callId}:${at}`, `call_${what}_lead`, c.email, lead, brand.replyTo, d.businessId);
    const owner = ownerCallMail(brand, { kind: what, who: c.name, email: c.email, start: c.start, end: c.end, ...(what === "moved" && c.was ? { wasStart: c.was.start, wasEnd: c.was.end } : {}), note: what === "booked" ? c.note ?? null : null, onCalendar: !!c.event && !c.calError, link: `${SITE()}/clients/deals/${c.dealId ?? ""}` });
    await deliverOnce(ctx, `call:${what}:owner:${callId}:${at}`, `call_${what}_owner`, d.ownerEmail, owner, c.email, d.businessId);
  },
});

// ---------- the owner ----------

/** Settings › Booking calls. */
export const settings = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireAll(ctx, "settings");
    const { row, conn, open, checkId } = await openState(ctx);
    const mine = (ctx as { scope?: Scope | null }).scope?.owner ?? null;
    const slug = (mine ? await ctx.db.get(mine) : null)?.slug ?? "";
    // A calendar the owner hid isn't listed for a teammate; when it's the one checked, they see only that there is one.
    const list = (conn?.list ?? []).filter((c) => !c.removed && mayShow(me, conn!, c)).map((c) => ({ id: c.id, name: c.name, primary: c.primary }));
    const hidden = !!me.team && checkId !== conn?.calendarId && !list.some((c) => c.id === checkId);
    return {
      prefs: prefsOf(row), saved: !!row, open, paused: !!row?.paused, link: `${SITE()}/book/${slug}`,
      calendar: conn && !conn.disconnectedAt && hasKeys() ? { email: conn.email, checkId: hidden ? null : checkId, checkName: hidden ? "A calendar only the owner sees" : list.find((c) => c.id === checkId)?.name ?? conn.calendarName ?? checkId, writeName: conn.calendarName ?? null, list } : null,
      readError: row?.busy?.error ?? null,
    };
  },
});

export const saveSettings = mutation({
  args: { lengthMin: v.number(), bufferMin: v.number(), aheadDays: v.number(), noticeHours: v.number(), hours: v.array(v.object({ on: v.boolean(), start: v.string(), end: v.string() })), calendarId: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "settings");
    await audit(ctx, { kind: "settings", text: "changed the booking-call settings", where: "Settings › Booking calls", link: "/settings/calls" });
    let p: CallPrefs;
    try { p = checkPrefs(a); } catch (e) { throw new ConvexError((e as Error).message); }
    const conn = await connection(ctx);
    if (!conn || conn.disconnectedAt) throw new ConvexError("Connect Google Calendar first (Settings › Calendar).");
    const row = await settingsRow(ctx);
    const ids = new Set([...(conn.list ?? []).filter((c) => !c.removed && (mayShow(me, conn, c) || c.id === row?.calendarId)).map((c) => c.id), ...(conn.calendarId ? [conn.calendarId] : [])]);
    if (a.calendarId && !ids.has(a.calendarId)) throw new ConvexError("Pick one of your calendars.");
    const now = Date.now();
    const changedCal = !!a.calendarId && a.calendarId !== (row?.calendarId ?? conn.calendarId);
    const fields = { ...p, ...(a.calendarId ? { calendarId: a.calendarId } : {}), updatedAt: now };
    if (row) await ctx.db.patch(row._id, { ...fields, ...(changedCal ? { busy: undefined } : {}) });
    else await ctx.db.insert("callSettings", fields);
  },
});

/** Heston (Nov 4, 21:57): switch the booking page on or off. Off, it says no times are open; booked calls stay. */
export const setPaused = mutation({
  args: { paused: v.boolean() },
  handler: async (ctx, { paused }) => {
    await requireAll(ctx, "settings");
    await audit(ctx, { kind: "settings", text: `turned the booking page ${paused ? "off" : "on"}`, where: "Settings › Booking calls", link: "/settings/calls" });
    const row = await settingsRow(ctx);
    if (!row) throw new ConvexError("Save your booking settings first.");
    await ctx.db.patch(row._id, { paused, updatedAt: Date.now() });
  },
});

/** The lead page's Upcoming call card (and past ones). */
export const forDeal = query({
  args: { dealId: v.string() },
  handler: async (ctx, { dealId }) => {
    await requireAll(ctx, "clients");
    const id = ctx.db.normalizeId("deals", dealId);
    if (!id) return [];
    const now = Date.now();
    return (await ctx.db.query("calls").withIndex("by_deal", (q) => q.eq("dealId", id)).collect())
      .filter((c) => c.status !== "taken" && c.status !== "lapsed" && c.status !== "verifying")
      .sort((a, b) => b.start - a.start)
      .map((c) => ({ _id: c._id, start: c.start, end: c.end, status: c.status, meet: c.meet ?? null, onCalendar: !!c.event, calError: c.calError ?? null, upcoming: c.end > now && c.status !== "cancelled", note: c.note ?? null, was: c.was ?? null }));
  },
});

/** Done on the Dashboard's Needs you row. */
export const done = mutation({
  args: { callId: v.id("calls") },
  handler: async (ctx, { callId }) => {
    await requireAll(ctx, "clients");
    const c = await ctx.db.get(callId);
    if (!c?.notice || c.notice.doneAt) return;
    await ctx.db.patch(c._id, { notice: { ...c.notice, doneAt: Date.now() } });
  },
});

/** For home.needs: a call booked, moved or cancelled that the owner hasn't marked Done. */
export async function callNeeds(ctx: QueryCtx) {
  const out = [];
  for (const c of await ctx.db.query("calls").withIndex("by_start", (q) => q.gte("start", Date.now() - 7 * 86_400_000)).collect()) {
    if (!c.notice || c.notice.doneAt || c.status === "taken" || c.status === "holding" || c.status === "verifying" || c.status === "lapsed") continue;
    out.push({ kind: "call" as const, at: c.notice.at, callId: c._id, dealId: c.dealId ?? null, who: c.name, what: c.notice.kind, start: c.start, end: c.end, was: c.was?.start ?? null, calError: c.calError ?? null });
  }
  return out;
}
