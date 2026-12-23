// Delete my account (Heston, Dec 16 10:04 PM CT; read-back https://claude.ai/artifact/VpM3uNG9fvynx8nYLcBhE1, approved
// Dec 16 11:13 PM CT "Approved, all recommendations"). Apple 5.1.1(v): a person starts deleting their own account in the app.
//   AD-D1 at once (no waiting period)          AD-D2 their name on what they wrote becomes "Former client" (vendor, team member)
//   AD-D3 a business's only owner is sent to delete the business (Settings › Your data); the platform admin can't, here
//   AD-D4 a bell item and an Activity line in each business they were in   AD-D5 type DELETE, nothing more
//   AD-D6 call-sheet guests later (a guest login is refused here; their passes in the person's businesses are locked)
// What happens to each table: lib/accountMap.ts (tests/accountDeletion.test.ts keeps it complete).
//
// Order: the delete call itself locks the person out in one transaction (sign-in, every session, memberships, invites,
// review and board links, their name, email and phone on the login), so whatever happens next they're out. Then short
// steps, each its own transaction, replace their name on what they wrote and clear the rest; the last one deletes the
// login. A step that fails leaves the row "running" with an old heartbeat; the hourly sweep starts it again (5 tries,
// then Site watch).
//
// Review fixes (Dec 17, independent review + Fable security review):
//  - Scope: rows found by email are touched only in the businesses the login was ever in (any membership, ended ones
//    too), and only rows made before the deletion (a new login on the same email keeps its own). Rows found by the login's
//    id are its own wherever they are.
//  - Past emails: an email change records the old address (users.pastEmails, with when it stopped being theirs), so rows
//    still under it are found, and only those made while it was theirs.
//  - Per business: the role, bell and "Former …" word come from that business's own memberships.
//  - Team members' and owners' Activity lines keep their name (the business's own security record); a client's or
//    vendor's become "Former client" / "Former vendor".
//  - The record keeps no name or email once done (the email log row too); it keeps the login id, so a restore from an
//    older backup can re-apply it (replay; docs/BACKUPS.md).
import { mutation as rawMutation } from "./_generated/server";
import { internalAction, internalMutation, internalQuery, query } from "./lib/functions";
import { stopBusinessKeys } from "./lib/businessKeys";
import { v, ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { nextDateAt } from "./lib/dateReminders";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { viewerOf } from "./lib/access";
import { sessionBlocked } from "./lib/sessionLock";
import { freshStep } from "./lib/twoStep";
import { isPlatformAdmin } from "./lib/owners";
import { isDemoDeployment } from "./lib/demo";
import { bump } from "./lib/rate";
import { FORMER, SCAN_TABLES, type FormerKind } from "./lib/accountMap";
import { platformBrand } from "./lib/mail";
import { accountDeletedMail } from "./lib/mails";
import { deliverOnce } from "./invoiceReminders";
import { clearNote } from "./workNotes";
import { clearMeeting } from "./meetings";
import { TZ } from "./lib/gcal";

const PAGE = 100;
const STALE = 30 * 60_000;
const TRIES = 5;
const MAIL_TRIES = 3;
const HOUR = 3_600_000;
const FORGET_FAILED = 30 * 24 * HOUR;
export const CONFIRM_WORD = "DELETE";

type Ctx = QueryCtx | MutationCtx;
type Blocked = "onlyOwner" | "admin" | "demo" | "scheduled" | null;
type Mail = { e: string; from: number; until: number; held?: boolean }; // held: another login has this address now
type Role = { b: Id<"businesses">; kind: FormerKind };
type Facts = {
  userId: Id<"users">; email: string; emails: Mail[]; name: string; kind: FormerKind; label: string; blocked: Blocked;
  businesses: Array<{ _id: Id<"businesses">; name: string; kind: FormerKind }>; scope: Array<Id<"businesses">>; roles: Role[]; ownerOf: string[];
};

const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: TZ, month: "long", day: "numeric", year: "numeric" });
const lower = (s: string | undefined | null) => (s ?? "").trim().toLowerCase();
const ROLE_WORD: Record<FormerKind, string> = { client: "Client", vendor: "Vendor", team: "Team member", owner: "Owner" };
const token = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** One business's kind of login, from that business's own memberships. */
function kindIn(ms: Array<Doc<"memberships">>): FormerKind {
  if (ms.some((m) => m.role === "owner")) return "owner";
  if (ms.some((m) => m.role === "team")) return "team";
  if (ms.some((m) => m.role === "client")) return "client";
  return "vendor";
}

/** What deleting this login would do: its email (and past ones), its businesses and its kind in each, and anything that
 *  stops it. Reads only global tables (users, memberships, businesses, businessDeletions). */
async function factsFor(ctx: Ctx, user: Doc<"users">, viewerKind?: string): Promise<Facts | null> {
  const email = lower(user.email);
  if (!email || user.role === "guest") return null;
  const now = Date.now();
  // Re-check M2 (Dec 17): each address counts only for the time it was theirs (from the change that gave it to them until
  // the change that took it away), so another login that used the same address before or after keeps its rows.
  const past = ((user as { pastEmails?: Array<{ email: string; from?: number; until: number }> }).pastEmails ?? []).map((p) => ({ e: lower(p.email), from: p.from ?? 0, until: p.until }));
  const lastChange = past.reduce((m, p) => Math.max(m, p.until), 0);
  const emails: Mail[] = [{ e: email, from: lastChange, until: now }, ...past.filter((p) => p.e && p.e !== email)];
  // Memberships move with an email change (same transaction), so the current email and the login id find them all.
  const byId = new Map<string, Doc<"memberships">>();
  for (const m of await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", email)).collect()) byId.set(m._id, m);
  for (const m of await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", user._id)).collect()) byId.set(m._id, m);
  const ms = [...byId.values()];
  const live = ms.filter((m) => !m.revokedAt);
  const scope = [...new Set(ms.map((m) => m.businessId as string))] as Array<Id<"businesses">>;
  const roles: Role[] = scope.map((b) => ({ b, kind: kindIn(ms.filter((m) => m.businessId === b && !m.revokedAt).length ? ms.filter((m) => m.businessId === b && !m.revokedAt) : ms.filter((m) => m.businessId === b)) }));
  const businesses: Facts["businesses"] = [];
  for (const id of [...new Set(live.map((m) => m.businessId as string))] as Array<Id<"businesses">>) {
    const b = await ctx.db.get(id);
    if (b) businesses.push({ _id: b._id, name: b.name, kind: roles.find((r) => r.b === id)!.kind });
  }
  const admin = user.role === "admin" || emails.some((x) => isPlatformAdmin(x.e)); // MT1: the platform admin's own login
  let kind: FormerKind;
  if (viewerKind === "owner" || live.some((m) => m.role === "owner") || admin) kind = "owner";
  else if (viewerKind === "team" || live.some((m) => m.role === "team") || user.role === "team") kind = "team";
  else if (viewerKind === "client" || live.some((m) => m.role === "client") || user.role === "client") kind = "client";
  else if (user.role === "owner") kind = "owner"; // an owner login whose business is gone
  else if (viewerKind === "vendor" || live.some((m) => m.role === "vendor") || user.role === "vendor") kind = "vendor";
  else kind = "client"; // a login with no side (the plainest wording)
  let blocked: Blocked = null;
  const ownerOf: string[] = [];
  if (isDemoDeployment()) blocked = "demo"; // the demo's sample logins are shared by every demo link
  else if (admin) blocked = "admin"; // the platform's own admin login (PLATFORM_ADMINS)
  for (const m of live.filter((x) => x.role === "owner")) {
    const others = (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", m.businessId)).collect())
      .filter((x) => !x.revokedAt && x.role === "owner" && x.email !== email && x.userId !== user._id);
    if (!others.length) { blocked = blocked ?? "onlyOwner"; ownerOf.push((await ctx.db.get(m.businessId))?.name ?? "your business"); }
  }
  // A business deletion they asked for still mails them its reminders: cancel it or let it finish first.
  if (!blocked && kind === "owner") {
    const pending = await ctx.db.query("businessDeletions").withIndex("by_status", (q) => q.eq("status", "scheduled")).collect();
    const mine = pending.filter((d) => emails.some((x) => x.e === lower(d.ownerEmail)));
    if (mine.length) { blocked = "scheduled"; ownerOf.push(...mine.map((d) => d.name)); }
  }
  const name = (user.name as string | undefined)?.trim() || email.split("@")[0];
  return { userId: user._id, email, emails, name, kind, label: FORMER[kind], blocked, businesses, scope, roles, ownerOf };
}

/** The caller's own facts, from their sign-in only. Null for anyone who can't delete a login here: signed out, a
 *  call-sheet guest, a phone handed over, a session ended on the server. A login with no access left (taken off a team,
 *  every invite ended) can still delete itself. */
async function factsOf(ctx: Ctx): Promise<Facts | null> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const user = await ctx.db.get(userId);
  if (!user || !user.email || user.role === "guest") return null;
  if (await sessionBlocked(ctx)) return null;
  return factsFor(ctx, user, (await viewerOf(ctx)).kind);
}

// ---------- the confirm page ----------

/** The confirm page's "what will happen": the person's own email, kind of login and businesses, and what blocks it. */
export const preview = query({
  args: {},
  handler: async (ctx) => {
    const f = await factsOf(ctx);
    if (!f) return null;
    return { kind: f.kind, label: f.label, email: f.email, businesses: f.businesses.map((b) => b.name), blocked: f.blocked, ownerOf: f.ownerOf };
  },
});

// ---------- the delete ----------

const BLOCKED_TEXT = (f: Facts) => ({
  admin: "The portal's admin login can't be deleted from here.",
  demo: "Accounts can't be deleted in the demo.",
  onlyOwner: `You're the only owner of ${f.ownerOf.join(" and ")}. Delete the business in Settings › Your data instead.`,
  scheduled: `You've asked to delete ${f.ownerOf.join(" and ")}. Cancel that in Settings › Your data first, or wait until it's done.`,
});

/** Locks the login out in this transaction and starts the run. Used by deleteMine (the person) and replay (a restore). */
async function lockOut(ctx: MutationCtx, f: Facts, notify: boolean): Promise<Id<"accountDeletions">> {
  const { userId } = f;
  const now = Date.now();
  const inScope = (b: Id<"businesses"> | undefined | null) => !!b && f.scope.includes(b);
  // Another login that used the same address before them (it's in that login's past addresses), or holds it now, keeps
  // its own rows: the window starts after the other login's time with it, and a held past address opens no lock-out.
  const others = (await ctx.db.query("users").collect()).filter((u) => u._id !== userId); // a few hundred logins: fine to read whole
  for (const x of f.emails) {
    for (const u of others) for (const p of u.pastEmails ?? []) if (lower(p.email) === x.e && p.until > x.from && p.until <= x.until) x.from = p.until;
    x.held = x.e !== f.email && (others.some((u) => lower(u.email) === x.e) || (await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", x.e)).collect()).some((m) => !m.revokedAt));
  }
  const theirs = (row: { businessId?: Id<"businesses"> | null; _creationTime: number }, x: Mail) => inScope(row.businessId) && row._creationTime >= x.from && row._creationTime <= x.until;

  // 1. Sign-in: the password account (its codes and try counters), every session and its refresh tokens.
  for (const a of await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", userId)).collect()) {
    for (const c of await ctx.db.query("authVerificationCodes").withIndex("accountId", (q) => q.eq("accountId", a._id)).collect()) await ctx.db.delete(c._id);
    for (const r of await ctx.db.query("authRateLimits").withIndex("identifier", (q) => q.eq("identifier", a._id)).collect()) await ctx.db.delete(r._id);
    await ctx.db.delete(a._id);
  }
  for (const s of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", userId)).collect()) {
    for (const t of await ctx.db.query("authRefreshTokens").withIndex("sessionId", (q) => q.eq("sessionId", s._id)).collect()) await ctx.db.delete(t._id);
    await ctx.db.delete(s._id);
  }
  // 2. The login's own settings.
  for (const t of ["sessionDevices", "silentSignins", "emailChanges", "alertPrefs", "pushSubs", "handBack", "sessionLocks", "sessionPlaces", "secondSteps", "twoStep", "stepDoors", "signInLog", "projectTeam", "appHandoffs", "appDevices", "myApps", "setupTracks"] as const)
    for (const r of await ctx.db.query(t).withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(r._id);
  for (const r of await ctx.db.query("userPrefs").withIndex("by_user_key", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(r._id);
  // C-058: calendar accounts they added (their own Google or Apple sign-in), and the copies of those events.
  for (const r of await ctx.db.query("calendarAccounts").withIndex("by_user", (q) => q.eq("addedBy", userId)).collect()) {
    await ctx.db.delete(r._id);
    if (!r.businessId) continue;
    await ctx.scheduler.runAfter(0, internal.calendarAccounts.purge, { asBusiness: r.businessId, accountId: r._id, before: Date.now() + 1 });
    await ctx.scheduler.runAfter(0, internal.meetings.leaveAccount, { asBusiness: r.businessId, accountId: r._id }); // a calendar's id is often its person's address
  }
  // 3. What lets them in, in the businesses they were in (so coming back needs a new invite). Another business's invite
  //    to the same address is that business's own, and stays. The vendor record stays the business's.
  for (const r of await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", f.email)).collect()) {
    await ctx.db.delete(r._id);
    if (r.role === "owner" && !r.revokedAt) await stopBusinessKeys(ctx, r.businessId);
  }
  for (const r of await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) {
    await ctx.db.delete(r._id);
    if (r.role === "owner" && !r.revokedAt) await stopBusinessKeys(ctx, r.businessId);
  }
  const shares: Array<Id<"shares">> = [];
  for (const x of f.emails) {
    if (x.held) continue; // an email change (security.ts moveContacts) may have carried the other login's own invites and records onto it
    const e = x.e;
    // Invites and records are made before the login exists (the invite itself), so they count from the start.
    for (const t of ["invites", "teamInvites", "shareMembers", "canvasPeople"] as const)
      for (const r of await ctx.db.query(t).withIndex("by_email", (q) => q.eq("email", e)).collect()) if (theirs(r, { ...x, from: 0 })) await ctx.db.delete(r._id);
    for (const r of await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", e)).collect()) {
      if (!theirs(r, { ...x, from: 0 })) continue;
      if (r.invitedAt || r.joinedAt || r.inviteExpiresAt) await ctx.db.patch(r._id, { invitedAt: undefined, inviteExpiresAt: undefined, joinedAt: undefined });
      // A booked editor's Review link (vendorPortal editorShare) goes off, as when the vendor is archived (vendors.ts endAccess).
      for (const k of await ctx.db.query("vendorBookings").withIndex("by_vendor", (q) => q.eq("vendorId", r._id)).collect()) {
        if (!k.reviewShareId) continue;
        shares.push(k.reviewShareId);
        const sh = await ctx.db.get(k.reviewShareId);
        // Off, and a new token, so switching it back on never revives the former vendor's bookmark (re-check L8).
        if (sh) await ctx.db.patch(sh._id, { offAt: sh.offAt ?? now, token: `x${token()}${token()}` });
      }
    }
    // Call-sheet passes in their businesses are locked (a deleted login would otherwise let an old link sign in as a guest).
    for (const r of await ctx.db.query("guestPasses").withIndex("by_email", (q) => q.eq("email", e)).collect())
      if (inScope(r.businessId) && r._creationTime <= x.until && !r.lockedAt) await ctx.db.patch(r._id, { lockedAt: now, codeHash: undefined, codeExpiresAt: undefined });
    // Their place on the Mac download list (the platform's own).
    for (const r of await ctx.db.query("macDownloadPeople").withIndex("by_email", (q) => q.eq("email", e)).collect()) if (r._creationTime <= x.until) await ctx.db.delete(r._id);
    // A platform invite to start a business, not yet used.
    for (const t of ["accessRequests", "signupStarts", "agencyAsks"] as const) for (const r of await ctx.db.query(t).withIndex("by_email", (q) => q.eq("email", e)).collect()) if (r._creationTime <= x.until) await ctx.db.delete(r._id); // MT4, MT5
    for (const r of await ctx.db.query("businessInvites").withIndex("by_email", (q) => q.eq("email", e)).collect())
      if (!r.acceptedAt && !r.revokedAt && r._creationTime <= x.until) await ctx.db.patch(r._id, { revokedAt: now });
  }
  // 4. The login itself: name, email, phone and picture go now (with no email it is nobody everywhere); the row goes last.
  await ctx.db.patch(userId, { name: undefined, email: undefined, phone: undefined, image: undefined, emailVerificationTime: undefined, phoneVerificationTime: undefined, tools: undefined, pastEmails: undefined } as never);

  // The browsers that used a booked editor's link (its link activity and viewing rows): notes, replies and history left
  // through it with those browser keys are the editor's (re-check M3).
  const guestKeys = new Set<string>();
  for (const sh of new Set(shares)) {
    for (const r of await ctx.db.query("shareActivity").withIndex("by_share", (q) => q.eq("shareId", sh)).collect()) if (r.whoKey?.startsWith("g:") && r.whoKey.length > 2) guestKeys.add(r.whoKey.slice(2));
    for (const r of await ctx.db.query("views").withIndex("by_share", (q) => q.eq("shareId", sh)).collect()) { const k = r.whoKey.split(":g:")[1]; if (k && k !== "anon") guestKeys.add(k); }
  }
  const run = token();
  const id = await ctx.db.insert("accountDeletions", {
    at: now, kind: f.kind, businesses: f.businesses.map((b) => b._id), scope: f.scope, roles: f.roles, shares: [...new Set(shares)],
    guestKeys: [...guestKeys].slice(0, 200), status: "running", step: "scan", tableIndex: 0, cursor: null, heartbeat: now, attempts: 1, run,
    userId, email: f.email, emails: f.emails.map((x) => ({ email: x.e, from: x.from, until: x.until, ...(x.held ? { held: true } : {}) })), name: f.name, counts: {},
  });
  // AD-D4: each business they were in hears about it (bell and Activity). The line keeps their name, like the contact record.
  if (notify) for (const b of f.businesses) {
    const role = ROLE_WORD[b.kind];
    await ctx.db.insert("auditLog", { businessId: b._id, at: now, kind: "deleted", who: f.name, role, text: "deleted their portal account", where: "Account" });
    await ctx.scheduler.runAfter(0, internal.bell.post, {
      businessId: b._id, kind: b.kind === "vendor" ? "vendors" : "messages", key: `account-deleted:${b._id}:${now}`, link: "/settings/activity",
      title: `${f.name} (${role.toLowerCase()}) deleted their portal account.`,
    });
  }
  await ctx.scheduler.runAfter(0, internal.accountDeletion.step, { deletionId: id, run });
  return id;
}

/** The person deletes their own login (rawMutation, so the run is trusted code that reaches every business the login was
 *  in; this function itself only ever acts on the caller's own login, found from their sign-in, never from an argument). */
export const deleteMine = rawMutation({
  args: { typed: v.string() },
  handler: async (ctx, { typed }): Promise<{ ok: true } | { error: "typed" }> => {
    const f = await factsOf(ctx);
    if (!f) throw new ConvexError((await getAuthUserId(ctx)) ? "Not allowed." : "Sign in first.");
    if (f.blocked) throw new ConvexError(BLOCKED_TEXT(f)[f.blocked]);
    await freshStep(ctx);
    await bump(ctx, "accountDelete", f.userId); // AD-T8: counted before the word is checked, and kept (a wrong word returns, it doesn't throw)
    if (typed.trim() !== CONFIRM_WORD) return { error: "typed" };
    await lockOut(ctx, f, true);
    return { ok: true };
  },
});

/** After a restore from a backup older than some deletions: the deletions' login ids (saved from the live accountDeletions
 *  table before the restore, docs/BACKUPS.md) are deleted again. A login that isn't back, or is blocked, is skipped. */
export const replay = internalMutation({
  args: { userIds: v.array(v.id("users")), dryRun: v.optional(v.boolean()) },
  handler: async (ctx, { userIds, dryRun }) => {
    if (isDemoDeployment()) throw new ConvexError("Not on the demo.");
    const out: Record<string, string> = {};
    for (const id of userIds) {
      const u = await ctx.db.get(id);
      const f = u ? await factsFor(ctx as unknown as QueryCtx, u) : null;
      if (!f) { out[id] = "not back"; continue; }
      if (f.blocked) { out[id] = `skipped: ${f.blocked}`; continue; }
      if (dryRun !== false) { out[id] = `would delete: ${f.kind} login in ${f.businesses.length} business(es)`; continue; } // the default: say only
      await lockOut(ctx as unknown as MutationCtx, f, false);
      out[id] = "deleted again";
    }
    return out;
  },
});

// ---------- the run ----------

type Run = Doc<"accountDeletions">;
const labelIn = (d: Run, b: unknown) => FORMER[(d.roles ?? []).find((r) => r.b === b)?.kind ?? d.kind];
const kindInRun = (d: Run, b: unknown): FormerKind => (d.roles ?? []).find((r) => r.b === b)?.kind ?? d.kind;
const inScopeRun = (d: Run, b: unknown) => typeof b === "string" && (d.scope ?? d.businesses).includes(b as Id<"businesses">);
/** An email-matched row is theirs: one of their addresses while it was theirs, in a business they were in, and made
 *  before the deletion started (a new login on the same email, after a new invite, keeps its own rows). */
function mineByEmail(d: Run, email: unknown, row: { businessId?: unknown; _creationTime: number }) {
  if (typeof email !== "string" || !inScopeRun(d, row.businessId)) return false;
  const e = lower(email);
  return (d.emails ?? (d.email ? [{ email: d.email, until: d.at }] : [])).some((x) => x.email === e && row._creationTime >= ((x as { from?: number }).from ?? 0) && row._creationTime <= Math.min(x.until, d.at));
}

async function scanPage(ctx: MutationCtx, d: Run, table: (typeof SCAN_TABLES)[number]) {
  const uid = d.userId!, name = d.name ?? "", at = d.at;
  const sharesOff = new Set((d.shares ?? []).map(String));
  const keys = new Set(d.guestKeys ?? []);
  const viaLink = (row: Record<string, unknown>) => !row.authorId && inScopeRun(d, row.businessId) && (row._creationTime as number) <= at
    && ((typeof row.guestKey === "string" && keys.has(row.guestKey)) || (typeof row.shareId === "string" && sharesOff.has(row.shareId) && !row.guestKey));
  const q = table === "emailLog"
    ? ctx.db.query("emailLog").withIndex("by_at", (x) => x.lte("at", at))
    : ctx.db.query(table as "notes");
  const r = await (q as unknown as { paginate: (o: { cursor: string | null; numItems: number }) => Promise<{ page: unknown[]; continueCursor: string; isDone: boolean }> }).paginate({ cursor: d.cursor, numItems: table === "workNotes" || table === "meetings" ? 10 : PAGE }); // a private note goes with its words, which can be long
  let n = 0;
  const former = (row: Record<string, unknown>) => labelIn(d, row.businessId);
  for (const raw of r.page) {
    const row = raw as unknown as Record<string, unknown> & { _id: string; _creationTime: number };
    const id = row._id as never;
    if (table === "notes") {
      // Theirs by login, or left through a booked editor's Review link of theirs (a guest note with no login on it).
      if (row.authorId === uid || viaLink(row)) {
        const kind = (row.authorKind as string | undefined) ?? (row.shareId || row.guestKey ? (row.authorId ? "client" : "guest") : "owner");
        await ctx.db.patch(id, { authorName: former(row), authorId: undefined, guestKey: undefined, authorKind: kind } as never); n++;
        // Re-check M1: the link's "left a note" line names them too.
        if (typeof row.shareId === "string")
          for (const a of await ctx.db.query("shareActivity").withIndex("by_share", (q) => q.eq("shareId", row.shareId as Id<"shares">)).collect())
            if (a.noteId === row._id && a.who !== former(row)) await ctx.db.patch(a._id, { who: former(row), whoKey: `former:${d._id}` });
      }
    } else if (table === "replies") {
      if (row.authorId === uid || viaLink(row)) {
        const kind = (row.authorKind as string | undefined) ?? (row.guestKey ? "guest" : "owner");
        await ctx.db.patch(id, { authorName: former(row), authorId: undefined, guestKey: undefined, authorKind: kind } as never); n++;
      }
    } else if (table === "messages") {
      if ((row.side === "client" || row.side === "owner") && mineByEmail(d, row.email, row as never)) {
        // An owner-side message carries the business's name when it has one; only their own name is replaced.
        const rename = row.side === "client" || row.name === name;
        await ctx.db.patch(id, { email: undefined, ...(rename ? { name: former(row) } : {}) } as never); n++;
        if (rename) {
          const t = await ctx.db.get(row.threadId as Id<"msgThreads">);
          if (t && t.lastName === row.name && t.lastAt === row.createdAt) await ctx.db.patch(t._id, { lastName: former(row) });
        }
      }
    } else if (table === "taskComments") {
      if (mineByEmail(d, (row.by as { email?: string } | undefined)?.email, row as never)) { await ctx.db.patch(id, { by: { email: "", name: former(row) } } as never); n++; }
    } else if (table === "boardEvents") {
      // C-057: a board's Activity is the business's own record, like the audit log (Heston, Dec 17: team members and
      // owners keep their name there). Their email goes, from the row and from any line that names it.
      if (inScopeRun(d, row.businessId)) {
        const addrs = (d.emails ?? []).map((x) => x.email).filter(Boolean);
        const text = addrs.reduce((acc, a) => acc.split(a).join(former(row)), row.text as string);
        const mine = mineByEmail(d, row.byEmail, row as never) || (typeof row.byEmail === "string" && addrs.includes(row.byEmail as string) && !(d.emails ?? []).find((x) => x.email === row.byEmail)?.held);
        // someone with no name of their own was named by their address: that goes too
        const by = addrs.includes(String(row.by).toLowerCase()) ? former(row) : (row.by as string);
        if (mine || text !== row.text || by !== row.by) { await ctx.db.patch(id, { ...(mine ? { byEmail: undefined } : {}), text, by } as never); n++; }
      }
    } else if (table === "tasks") { // C-057: they leave every People cell on a board (who a task is given to: the "bell" step)
      // Review M2: matched by the address alone (not when the task was made: they may have been put in the cell later,
      // after an email change); an address another login has now is left alone.
      const mineNow = new Set((d.emails ?? []).filter((x) => !(x as { held?: boolean }).held).map((x) => x.email));
      const cells = row.cells as Record<string, unknown> | undefined;
      if (cells && inScopeRun(d, row.businessId)) {
        let changed = false;
        const next: Record<string, unknown> = {};
        for (const [k, val] of Object.entries(cells)) {
          if (Array.isArray(val) && val.some((x) => x && typeof x === "object" && typeof (x as { email?: unknown }).email === "string")) {
            const left = val.filter((x) => !mineNow.has(String((x as { email: string }).email).toLowerCase()));
            if (left.length !== val.length) changed = true;
            if (left.length) next[k] = left;
          } else next[k] = val;
        }
        if (changed) { await ctx.db.patch(id, { cells: Object.keys(next).length ? next : undefined } as never); n++; }
      }
    } else if (table === "msgReads") {
      if (mineByEmail(d, row.who, row as never)) { await ctx.db.delete(id); n++; }
      // The business's own side reads as one; a team member's name on it is replaced.
      else if (row.who === "owner" && name && row.name === name && (row.readAt as number) <= at && inScopeRun(d, row.businessId) && ["team", "owner"].includes(kindInRun(d, row.businessId))) { await ctx.db.patch(id, { name: former(row) } as never); n++; }
    } else if (table === "opens") { if (row.userId === uid) { await ctx.db.delete(id); n++; } }
    else if (table === "channelMembers" || table === "channelReads") { if (row.userId === uid) { await ctx.db.delete(id); n++; } }
    else if (table === "channelMessages") {
      if (row.userId === uid) {
        await ctx.db.patch(id, { userId: undefined, name: former(row) } as never); n++;
        const c = await ctx.db.get(row.channelId as Id<"channels">);
        if (c && c.seq === row.seq) await ctx.db.patch(c._id, { lastName: former(row) });
      }
    }
    else if (table === "auditLog") {
      if (row.userId === uid) {
        // Team members and owners keep their name: the business's own record of who did what (Heston's call, Dec 17).
        const keepName = ["team", "owner"].includes(kindInRun(d, row.businessId));
        await ctx.db.patch(id, { ...(keepName ? {} : { who: former(row) }), userId: undefined, device: undefined } as never); n++;
      }
    } else if (table === "fileOwners") { if (row.userId === uid) { await ctx.db.patch(id, { userId: undefined } as never); n++; } }
    else if (table === "shots") { const done = row.done as { userId?: string } | undefined; if (done?.userId === uid) { await ctx.db.patch(id, { done: { ...done, name: former(row), initials: "F", userId: undefined } } as never); n++; } }
    else if (table === "downloads" || table === "shareActivity") {
      const k = typeof row.whoKey === "string" && row.whoKey.startsWith("g:") ? row.whoKey.slice(2) : "";
      if (row.whoKey === `u:${uid}` || (k && keys.has(k) && inScopeRun(d, row.businessId) && row._creationTime <= at)) { await ctx.db.patch(id, { who: former(row), whoKey: `former:${d._id}` } as never); n++; }
    } else if (table === "views") {
      const k = typeof row.whoKey === "string" ? row.whoKey.split(":g:")[1] : undefined;
      if (typeof row.whoKey === "string" && (row.whoKey.endsWith(`:u:${uid}`) || (k && keys.has(k) && inScopeRun(d, row.businessId) && row._creationTime <= at)))
        { await ctx.db.patch(id, { who: former(row), whoKey: row.whoKey.replace(`:u:${uid}`, `:former:${d._id}`).replace(`:g:${k}`, `:former:${d._id}`) } as never); n++; }
    } else if (table === "briefs") {
      const patch: Record<string, undefined> = {};
      if (mineByEmail(d, row.submittedBy, row as never)) patch.submittedBy = undefined;
      if (mineByEmail(d, row.updatedBy, row as never)) patch.updatedBy = undefined;
      // Re-check M5: "Sent back by <email>" lines in its history.
      const addrs = (d.emails ?? []).map((x) => x.email).filter(Boolean);
      const hist = row.history as Array<{ at: number; text: string }>;
      const scrub = (t: string) => addrs.reduce((acc, a) => acc.split(a).join(former(row)), t);
      const newHist = inScopeRun(d, row.businessId) ? hist.map((h) => ({ ...h, text: scrub(h.text) })) : hist;
      const histChanged = newHist.some((h, i) => h.text !== hist[i].text);
      if (Object.keys(patch).length || histChanged) { await ctx.db.patch(id, { ...patch, ...(histChanged ? { history: newHist } : {}) } as never); n++; }
    } else if (table === "deliveryLinks") {
      if (mineByEmail(d, row.by, row as never)) { await ctx.db.patch(id, { by: "", on: false } as never); n++; }
    } else if (table === "fileRequests") {
      const files = row.files as Array<{ by: string; at: number }>;
      const mine = (f: { by: string; at: number }) => mineByEmail(d, f.by, { businessId: row.businessId, _creationTime: f.at });
      if (files.some(mine)) { await ctx.db.patch(id, { files: files.map((f) => (mine(f) ? { ...f, by: "" } : f)) } as never); n++; }
    } else if (table === "workNotes") { // WP Notes (M1): matched by login. A private note was only ever theirs, so it goes.
      const n0 = row as unknown as Doc<"workNotes">;
      if (n0.authorId === uid && n0.private) { await clearNote(ctx, n0); n++; }
      else {
        const files = (n0.files ?? []).map((f) => { if (f.byId !== uid) return f; const { byId, ...rest } = f; void byId; return { ...rest, by: former(row) }; });
        const patch = {
          ...(n0.authorId === uid ? { authorId: undefined, authorName: former(row) } : {}), ...(n0.editedById === uid ? { editedById: undefined, editedBy: former(row) } : {}),
          ...((n0.files ?? []).some((f) => f.byId === uid) ? { files } : {}),
        };
        if (Object.keys(patch).length) {
          await ctx.db.patch(n0._id, patch);
          if (n0.authorId === uid) for (const b of await ctx.db.query("workNoteBodies").withIndex("by_note", (q) => q.eq("noteId", n0._id)).collect()) await ctx.db.patch(b._id, { authorId: undefined });
          n++;
        }
      }
    } else if (table === "meetings") { // WP Meetings (M2): as a note, and they may be among the people who were there.
      const m0 = row as unknown as Doc<"meetings">;
      if (m0.authorId === uid && m0.private) { await clearMeeting(ctx, m0); n++; }
      else {
        const files = (m0.files ?? []).map((f) => { if (f.byId !== uid) return f; const { byId, ...rest } = f; void byId; return { ...rest, by: former(row) }; });
        const there = (p: { email?: string }) => mineByEmail(d, p.email, row as never);
        const patch = {
          ...(m0.authorId === uid ? { authorId: undefined, authorName: former(row) } : {}), ...(m0.editedById === uid ? { editedById: undefined, editedBy: former(row) } : {}),
          ...((m0.files ?? []).some((f) => f.byId === uid) ? { files } : {}), ...(m0.people.some(there) ? { people: m0.people.map((p) => (there(p) ? { name: former(row) } : p)) } : {}),
        };
        if (Object.keys(patch).length) {
          await ctx.db.patch(m0._id, patch);
          if (m0.authorId === uid) for (const b of await ctx.db.query("meetingBodies").withIndex("by_meeting", (q) => q.eq("meetingId", m0._id)).collect()) await ctx.db.patch(b._id, { authorId: undefined });
          n++;
        }
      }
    } else if (table === "pictures" || table === "pictureFolders") { // C-153: the business's; matched by login
      if (row.byId === uid) { await ctx.db.patch(id, { byId: undefined, ...(table === "pictures" ? { by: former(row) } : {}) } as never); n++; }
    } else if (table === "recipes" || table === "luts" || table === "sunViews") { // C-166, C-168: the business's too
      const star = (row.starBy as string[] | undefined)?.includes(uid), last = row.lastById === uid;
      if (row.byId === uid || star || last) { await ctx.db.patch(id, { ...(row.byId === uid ? { byId: undefined, by: former(row) } : {}), ...(last ? { lastById: undefined, lastBy: former(row) } : {}), ...(star ? { starBy: (row.starBy as string[]).filter((x) => x !== uid) } : {}) } as never); n++; }
    } else if (table === "emailLog") {
      // Re-check M4: the address is also inside some keys ("msg44:<thread>:<email>:<time>"). A past address nobody else has
      // now counts up to the deletion (the "email changed" notice went to it just after the change).
      const e = lower(row.to as string);
      const hit = (d.emails ?? []).find((x) => x.email && (x.email === e || String(row.key).includes(x.email))
        && row._creationTime >= ((x as { from?: number }).from ?? 0) && row._creationTime <= ((x as { held?: boolean }).held ? x.until : at));
      if (hit) {
        const key = (d.emails ?? []).reduce((k, x) => (x.email ? k.split(x.email).join("former") : k), String(row.key));
        await ctx.db.patch(id, { to: "", key } as never); n++;
      }
    }
  }
  return { n, cursor: r.continueCursor, done: r.isDone };
}

/** One step of the run; it schedules the next until the login is gone. Trusted code (no sign-in, no business). A step
 *  whose run token isn't the row's any more (the sweep started it again) stops. */
export const step = internalMutation({
  args: { deletionId: v.id("accountDeletions"), run: v.optional(v.string()) },
  handler: async (ctx, { deletionId, run }) => {
    const d = await ctx.db.get(deletionId);
    if (!d || d.status !== "running" || !d.userId) return;
    if (d.run && run !== d.run) return;
    const now = Date.now();
    const next = async (patch: Partial<Run>) => {
      await ctx.db.patch(deletionId, { ...patch, heartbeat: now, attempts: 1 }); // progress: the sweep's count starts again
      await ctx.scheduler.runAfter(0, internal.accountDeletion.step, { deletionId, run: d.run });
    };
    const counts = { ...(d.counts ?? {}) };
    if (d.step === "scan") {
      const table = SCAN_TABLES[d.tableIndex];
      if (!table) return next({ step: "bell", tableIndex: 0, cursor: null });
      const r = await scanPage(ctx as unknown as MutationCtx, d, table);
      if (r.n) counts[table] = (counts[table] ?? 0) + r.n;
      return next(r.done ? { counts, tableIndex: d.tableIndex + 1, cursor: null } : { counts, cursor: r.cursor });
    }
    if (d.step === "bell") { // indexed: their bell, and tasks given to them (they stay, given to nobody)
      const bell = await ctx.db.query("bellItems").withIndex("by_user_at", (q) => q.eq("userId", d.userId!)).take(PAGE);
      for (const b of bell) await ctx.db.delete(b._id);
      let tasks = 0, full = false;
      for (const x of d.emails ?? []) {
        const rows = await ctx.db.query("tasks").withIndex("by_assignee", (q) => q.eq("assigneeEmail", x.email)).take(PAGE * 5);
        // A task given to a new login on the same email after the deletion (or changed since) is left alone.
        const mine = rows.filter((t) => mineByEmail(d, t.assigneeEmail, t) && t.updatedAt <= d.at).slice(0, PAGE);
        for (const t of mine) await ctx.db.patch(t._id, { assignee: undefined, assigneeEmail: undefined });
        tasks += mine.length;
        if (mine.length === PAGE) full = true;
      }
      // C-091: their own reminders before projects' key dates, in any business (never shown to anyone else). One already
      // sent keeps only the login's id, like the rest of a project's record.
      for (const p of await ctx.db.query("projects").withIndex("by_remind", (q) => q.gt("remindAt", 0)).collect()) {
        if (!p.dateReminders?.some((r) => r.userId === d.userId)) continue;
        const left = p.dateReminders.filter((r) => r.userId !== d.userId);
        await ctx.db.patch(p._id, { dateReminders: left.length ? left : undefined, remindAt: nextDateAt(left) });
      }
      if (bell.length) counts.bellItems = (counts.bellItems ?? 0) + bell.length;
      if (tasks) counts.tasks = (counts.tasks ?? 0) + tasks;
      return next(bell.length === PAGE || full ? { counts } : { counts, step: "finish" });
    }
    if (d.step === "finish") {
      const u = await ctx.db.get(d.userId);
      // Never a login that signed in again meanwhile (it would have a password account and an email again).
      const back = await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", d.userId!)).first();
      if (u && !back && !u.email) await ctx.db.delete(d.userId);
      // The login id stays (opaque; for replay after a restore). The name goes now; the email once the mail has gone.
      await ctx.db.patch(deletionId, { status: "done", step: "done", doneAt: now, heartbeat: now, cursor: null, name: undefined, shares: undefined });
      await ctx.scheduler.runAfter(0, internal.accountDeletion.doneMail, { deletionId }); // the sweep forgets the email if this never runs
    }
  },
});

export const mailFacts = internalQuery({
  args: { deletionId: v.id("accountDeletions") },
  handler: async (ctx, { deletionId }) => {
    const d = await ctx.db.get(deletionId);
    if (!d || d.status !== "done" || !d.email) return null;
    const names: string[] = [];
    for (const b of d.businesses) { const x = await ctx.db.get(b); if (x) names.push(x.name); }
    return { email: d.email, at: d.at, kind: d.kind, businesses: names };
  },
});

/** The record forgets the person's addresses (and the email log its copy of the confirmation's address). Never while the
 *  run is still going (it needs them). */
export const forgetEmail = internalMutation({
  args: { deletionId: v.id("accountDeletions") },
  handler: async (ctx, { deletionId }) => { await forget(ctx as unknown as MutationCtx, deletionId); },
});
async function forget(ctx: MutationCtx, deletionId: Id<"accountDeletions">) {
  const d = await ctx.db.get(deletionId);
  if (!d || d.status === "running") return;
  await ctx.db.patch(deletionId, { email: undefined, emails: undefined, name: undefined });
  for (const r of await ctx.db.query("emailLog").withIndex("by_key", (q) => q.eq("key", `account-deleted:${deletionId}`)).collect()) if (r.to) await ctx.db.patch(r._id, { to: "" });
}

/** The confirmation email, to the person only (AD-T9), tried up to 3 times. Then the record forgets their email. */
export const doneMail = internalAction({
  args: { deletionId: v.id("accountDeletions"), tryNo: v.optional(v.number()) },
  handler: async (ctx, { deletionId, tryNo }): Promise<void> => {
    const f: { email: string; at: number; kind: FormerKind; businesses: string[] } | null = await ctx.runQuery(internal.accountDeletion.mailFacts, { deletionId });
    if (!f) return;
    const n = tryNo ?? 1;
    const brand = platformBrand();
    try {
      await deliverOnce(ctx, `account-deleted:${deletionId}`, "account_deleted", f.email, accountDeletedMail(brand, { email: f.email, on: day(f.at), label: FORMER[f.kind], businesses: f.businesses }), brand.replyTo, null);
    } catch (e) {
      if (n < MAIL_TRIES) { await ctx.scheduler.runAfter(n * 15 * 60_000, internal.accountDeletion.doneMail, { deletionId, tryNo: n + 1 }); return; }
      console.error("account deletion mail failed", deletionId, e);
    }
    await ctx.runMutation(internal.accountDeletion.forgetEmail, { deletionId });
  },
});

/** Hourly: a run that stopped part way starts again where it got to (AD-T10); after 5 tries without progress the portal's
 *  admins hear. A stopped run keeps what it needs for 30 days, for restart. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let n = 0;
    for (const d of await ctx.db.query("accountDeletions").withIndex("by_status", (q) => q.eq("status", "running")).take(50)) {
      if (now - d.heartbeat < STALE) continue;
      if (d.attempts >= TRIES) {
        await ctx.db.patch(d._id, { status: "failed", error: `Stopped after ${TRIES} tries at step ${d.step}.` });
        await ctx.scheduler.runAfter(0, internal.bell.post, { kind: "sitewatch", title: "A \"Delete my account\" run stopped part way. It needs a look.", key: `account-deletion-stuck:${d._id}` });
        continue;
      }
      const run = token();
      await ctx.db.patch(d._id, { attempts: d.attempts + 1, heartbeat: now, run });
      await ctx.scheduler.runAfter(0, internal.accountDeletion.step, { deletionId: d._id, run });
      n++;
    }
    // The record forgets the email: 6 hours after a finished run (if its mail never ran), 30 days after a stopped one.
    for (const [status, after] of [["done", 6 * HOUR], ["failed", FORGET_FAILED]] as const)
      for (const d of await ctx.db.query("accountDeletions").withIndex("by_status", (q) => q.eq("status", status)).order("desc").take(50))
        if ((d.email || d.emails) && now - (d.doneAt ?? d.heartbeat) > after) await forget(ctx as unknown as MutationCtx, d._id);
    return n;
  },
});

/** Starts a stopped run again where it got to (after the Site watch alert and a fix). */
export const restart = internalMutation({
  args: { deletionId: v.id("accountDeletions") },
  handler: async (ctx, { deletionId }) => {
    const d = await ctx.db.get(deletionId);
    if (!d || d.status !== "failed" || !d.userId || !d.emails) return false; // past 30 days it no longer knows what to match
    const run = token();
    await ctx.db.patch(deletionId, { status: "running", attempts: 1, heartbeat: Date.now(), run, error: undefined });
    await ctx.scheduler.runAfter(0, internal.accountDeletion.step, { deletionId, run });
    return true;
  },
});
