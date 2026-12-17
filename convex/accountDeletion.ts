// Delete my account (Heston, Dec 16 10:04 PM CT; read-back https://claude.ai/artifact/VpM3uNG9fvynx8nYLcBhE1, approved
// Dec 16 11:13 PM CT "Approved, all recommendations"). Apple 5.1.1(v): a person starts deleting their own account in the app.
//   AD-D1 at once (no waiting period)          AD-D2 their name on what they wrote becomes "Former client" (vendor, team member)
//   AD-D3 a business's only owner is sent to delete the business (Settings › Your data); the platform admin can't, here
//   AD-D4 a bell item and an Activity line in each business they were in   AD-D5 type DELETE, nothing more
//   AD-D6 call-sheet guests later (a guest login is refused here)
// What happens to each table: lib/accountMap.ts (tests/accountDeletion.test.ts keeps it complete).
//
// Order: the delete call itself locks the person out in one transaction (sign-in, every session, memberships, invites,
// their name, email and phone on the login), so whatever happens next they're out. Then short steps, each its own
// transaction, replace their name on what they wrote and clear the rest; the last one deletes the login. A step that
// fails leaves the row "running" with an old heartbeat; the hourly sweep starts it again (5 tries, then Site watch).
import { mutation as rawMutation } from "./_generated/server";
import { internalAction, internalMutation, internalQuery, query } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { viewerOf } from "./lib/access";
import { allowedEmails } from "./lib/owners";
import { bump } from "./lib/rate";
import { FORMER, SCAN_TABLES, type FormerKind } from "./lib/accountMap";
import { platformBrand } from "./lib/mail";
import { accountDeletedMail } from "./lib/mails";
import { deliverOnce } from "./invoiceReminders";
import { TZ } from "./lib/gcal";

const PAGE = 200;
const STALE = 30 * 60_000;
const TRIES = 5;
export const CONFIRM_WORD = "DELETE";

type Ctx = QueryCtx | MutationCtx;
type Blocked = "onlyOwner" | "admin" | null;
type Facts = {
  userId: Id<"users">; email: string; name: string; kind: FormerKind; label: string; blocked: Blocked;
  businesses: Array<{ _id: Id<"businesses">; name: string }>; ownerOf: string[];
};

const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { timeZone: TZ, month: "long", day: "numeric", year: "numeric" });

/** Who is asking, what kind of login it is, which businesses it's in, and anything that stops the deletion. Reads only
 *  global tables (users, memberships, businesses). Null for anyone who can't delete a login here (signed out, a guest,
 *  a phone handed over, a login with no access anywhere). */
async function factsOf(ctx: Ctx): Promise<Facts | null> {
  const v = await viewerOf(ctx);
  if (v.kind === "nobody") return null;
  const user = await ctx.db.get(v.userId);
  if (!user) return null;
  const email = v.email;
  const ms = (await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", email)).collect()).filter((m) => !m.revokedAt);
  const ids = [...new Set(ms.map((m) => m.businessId as string))] as Array<Id<"businesses">>;
  const businesses: Facts["businesses"] = [];
  for (const id of ids) { const b = await ctx.db.get(id); if (b) businesses.push({ _id: b._id, name: b.name }); }
  let kind: FormerKind, blocked: Blocked = null;
  const ownerOf: string[] = [];
  if (v.kind === "owner") {
    kind = "owner";
    if (allowedEmails().includes(email)) blocked = "admin"; // the platform's own admin login (ALLOWED_EMAILS)
    for (const m of ms.filter((x) => x.role === "owner")) {
      const others = (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", m.businessId)).collect())
        .filter((x) => !x.revokedAt && x.role === "owner" && x.email !== email);
      if (!others.length) { blocked = blocked ?? "onlyOwner"; ownerOf.push((await ctx.db.get(m.businessId))?.name ?? "your business"); }
    }
  } else if (v.kind === "team") kind = "team";
  else kind = ms.some((m) => m.role === "client") ? "client" : "vendor"; // a client-and-vendor login: what they wrote is a client's
  const name = (user.name as string | undefined) || v.name;
  return { userId: v.userId, email, name, kind, label: FORMER[kind], blocked, businesses, ownerOf };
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

/** Lock out (one transaction): sign-in and every session, memberships and invites, the name, email and phone on the
 *  login. Then the run (rawMutation's scheduler, so the run is trusted code that reaches every business the login was in;
 *  this function itself only ever touches the caller's own login, found from their sign-in, never from an argument). */
export const deleteMine = rawMutation({
  args: { typed: v.string() },
  handler: async (ctx, { typed }): Promise<{ ok: true } | { error: "typed" }> => {
    const f = await factsOf(ctx);
    if (!f) throw new ConvexError((await getAuthUserId(ctx)) ? "Not allowed." : "Sign in first.");
    if (f.blocked === "admin") throw new ConvexError("The portal's admin login can't be deleted from here.");
    if (f.blocked === "onlyOwner") throw new ConvexError(`You're the only owner of ${f.ownerOf.join(" and ")}. Delete the business in Settings › Your data instead.`);
    await bump(ctx, "accountDelete", f.userId); // AD-T8: counted before the word is checked, and kept (a wrong word returns, it doesn't throw)
    if (typed.trim() !== CONFIRM_WORD) return { error: "typed" };
    const { userId, email } = f;
    const now = Date.now();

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
    for (const t of ["sessionDevices", "emailChanges", "alertPrefs", "pushSubs", "handBack", "sessionLocks", "projectTeam"] as const)
      for (const r of await ctx.db.query(t).withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(r._id);
    for (const r of await ctx.db.query("userPrefs").withIndex("by_user_key", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(r._id);
    // 3. What lets them in, in every business (so coming back needs a new invite). The vendor record stays the business's.
    for (const r of await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", email)).collect()) await ctx.db.delete(r._id);
    for (const r of await ctx.db.query("memberships").withIndex("by_user", (q) => q.eq("userId", userId)).collect()) await ctx.db.delete(r._id);
    for (const t of ["invites", "teamInvites", "shareMembers"] as const)
      for (const r of await ctx.db.query(t).withIndex("by_email", (q) => q.eq("email", email)).collect()) await ctx.db.delete(r._id);
    for (const r of await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", email)).collect())
      if (r.invitedAt || r.joinedAt || r.inviteExpiresAt) await ctx.db.patch(r._id, { invitedAt: undefined, inviteExpiresAt: undefined, joinedAt: undefined });
    // 4. The login itself: name, email, phone and picture go now (with no email it is nobody everywhere); the row goes last.
    await ctx.db.patch(userId, { name: undefined, email: undefined, phone: undefined, image: undefined, emailVerificationTime: undefined, phoneVerificationTime: undefined, tools: undefined });

    const id = await ctx.db.insert("accountDeletions", {
      at: now, kind: f.kind, businesses: f.businesses.map((b) => b._id), status: "running", step: "scan", tableIndex: 0, cursor: null,
      heartbeat: now, attempts: 1, userId, email, counts: {},
    });
    // AD-D4: each business hears about it (bell and Activity). The line keeps their name, like the business's contact record.
    const role = f.kind === "client" ? "Client" : f.kind === "vendor" ? "Vendor" : f.kind === "team" ? "Team member" : "Owner";
    for (const b of f.businesses) {
      await ctx.db.insert("auditLog", { businessId: b._id, at: now, kind: "deleted", who: f.name, role, text: "deleted their portal account", where: "Account" });
      await ctx.scheduler.runAfter(0, internal.bell.post, {
        businessId: b._id, kind: f.kind === "vendor" ? "vendors" : "messages", key: `account-deleted:${id}`, link: "/settings/activity",
        title: `${f.name} (${role.toLowerCase()}) deleted their portal account.`,
      });
    }
    await ctx.scheduler.runAfter(0, internal.accountDeletion.step, { deletionId: id });
    return { ok: true };
  },
});

// ---------- the run ----------

async function scanPage(ctx: MutationCtx, d: Doc<"accountDeletions">, table: (typeof SCAN_TABLES)[number]) {
  const uid = d.userId!, email = d.email ?? "", label = FORMER[d.kind];
  const r = await ctx.db.query(table as "notes").paginate({ cursor: d.cursor, numItems: PAGE });
  let n = 0;
  for (const raw of r.page) {
    const row = raw as unknown as Record<string, unknown> & { _id: Id<"notes"> };
    const id = row._id as never;
    const same = (x: unknown) => typeof x === "string" && !!email && x.trim().toLowerCase() === email;
    if (table === "notes" || table === "replies") { if (row.authorId === uid) { await ctx.db.patch(id, { authorName: label, authorId: undefined, guestKey: undefined } as never); n++; } }
    else if (table === "messages") { if (row.side === "client" && same(row.email)) { await ctx.db.patch(id, { name: label, email: undefined } as never); n++; } }
    else if (table === "taskComments") { if (same((row.by as { email?: string } | undefined)?.email)) { await ctx.db.patch(id, { by: { email: "", name: label } } as never); n++; } }
    else if (table === "msgReads") { if (same(row.who)) { await ctx.db.delete(id); n++; } }
    else if (table === "opens") { if (row.userId === uid) { await ctx.db.delete(id); n++; } }
    else if (table === "auditLog") { if (row.userId === uid) { await ctx.db.patch(id, { who: label, userId: undefined, device: undefined } as never); n++; } }
    else if (table === "fileOwners") { if (row.userId === uid) { await ctx.db.patch(id, { userId: undefined } as never); n++; } }
    else if (table === "shots") { const done = row.done as { userId?: string } | undefined; if (done?.userId === uid) { await ctx.db.patch(id, { done: { ...done, name: label, initials: "F", userId: undefined } } as never); n++; } }
    else if (table === "canvasPeople") { if (same(row.email)) { await ctx.db.delete(id); n++; } }
  }
  return { n, cursor: r.continueCursor, done: r.isDone };
}

/** One step of the run; it schedules the next until the login is gone. Trusted code (no sign-in, no business). */
export const step = internalMutation({
  args: { deletionId: v.id("accountDeletions") },
  handler: async (ctx, { deletionId }) => {
    const d = await ctx.db.get(deletionId);
    if (!d || d.status !== "running" || !d.userId) return;
    const now = Date.now();
    const next = async (patch: Partial<Doc<"accountDeletions">>) => {
      await ctx.db.patch(deletionId, { ...patch, heartbeat: now });
      await ctx.scheduler.runAfter(0, internal.accountDeletion.step, { deletionId });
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
      const tasks = d.email ? await ctx.db.query("tasks").withIndex("by_assignee", (q) => q.eq("assigneeEmail", d.email)).take(PAGE) : [];
      for (const t of tasks) await ctx.db.patch(t._id, { assignee: undefined, assigneeEmail: undefined });
      if (bell.length) counts.bellItems = (counts.bellItems ?? 0) + bell.length;
      if (tasks.length) counts.tasks = (counts.tasks ?? 0) + tasks.length;
      return next(bell.length === PAGE || tasks.length === PAGE ? { counts } : { counts, step: "finish" });
    }
    if (d.step === "finish") {
      const u = await ctx.db.get(d.userId);
      // Never a login that signed in again meanwhile (a new invite can make a new account; this one has no email to match).
      const back = await ctx.db.query("authAccounts").withIndex("userIdAndProvider", (q) => q.eq("userId", d.userId!)).first();
      if (u && !back && !u.email) await ctx.db.delete(d.userId);
      await ctx.db.patch(deletionId, { status: "done", step: "done", doneAt: now, heartbeat: now, userId: undefined, cursor: null });
      await ctx.scheduler.runAfter(0, internal.accountDeletion.doneMail, { deletionId });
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

export const forgetEmail = internalMutation({
  args: { deletionId: v.id("accountDeletions") },
  handler: async (ctx, { deletionId }) => { if (await ctx.db.get(deletionId)) await ctx.db.patch(deletionId, { email: undefined }); },
});

/** The confirmation email, to the person only (AD-T9). Then the run forgets their email. */
export const doneMail = internalAction({
  args: { deletionId: v.id("accountDeletions") },
  handler: async (ctx, { deletionId }): Promise<void> => {
    const f: { email: string; at: number; kind: FormerKind; businesses: string[] } | null = await ctx.runQuery(internal.accountDeletion.mailFacts, { deletionId });
    if (!f) return;
    const brand = platformBrand();
    try {
      await deliverOnce(ctx, `account-deleted:${deletionId}`, "account_deleted", f.email, accountDeletedMail(brand, { email: f.email, on: day(f.at), label: FORMER[f.kind], businesses: f.businesses }), brand.replyTo, null);
    } finally {
      await ctx.runMutation(internal.accountDeletion.forgetEmail, { deletionId });
    }
  },
});

/** Hourly: a run that stopped part way starts again where it got to (AD-T10); after 5 tries the portal's admins hear. */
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
      await ctx.db.patch(d._id, { attempts: d.attempts + 1, heartbeat: now });
      await ctx.scheduler.runAfter(0, internal.accountDeletion.step, { deletionId: d._id });
      n++;
    }
    return n;
  },
});
