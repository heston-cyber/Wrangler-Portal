// Phase 7 step 1 (D106, D110, D113, D134; Heston, Nov 18: "Approved"): the platform admin page (frame 751:1808,
// "Businesses", and 854:10912, "Invite a business"). Only the platform's admin sees it (MT1: its own login, PLATFORM_ADMINS). It shows
// each business's name, owner, status and counts, never its clients or its work: everything here comes from the
// platform's own tables (businesses, memberships, users, businessInvites), not from any business's records. Inviting a
// business emails its owner (email 38); the business is made when they sign up and confirm their email (lib/invites.ts).
// Public sign-up stays off (D106): there is no other way to make a business.
import { v, ConvexError } from "convex/values";
import { internalAction, internalQuery, mutation, query } from "./lib/functions";
import { mutation as rawMutation, query as rawQuery } from "./_generated/server";
import { clientLive, vendorLive } from "./lib/inviteLive";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { platformAdminOf, requirePlatformAdmin } from "./lib/access";
import { isPlatformAdmin } from "./lib/owners";
import { mailBrandOf } from "./lib/mail";
import { INVITE_MS } from "./lib/invites";
import { businessInviteMail } from "./lib/mails";
import { platformBrand } from "./lib/mail";
import { deliverOnce } from "./invoiceReminders";
import { SUPPORT } from "./lib/email";
import { SITE } from "./lib/site";
import { bump } from "./lib/rate";
import { deletionAgain } from "./yourData";
import { usedOf } from "./lib/newLimits";
import { wouldAsk } from "./lib/deviceLimit";
import { MAX_CENTS, MAX_DEVICES, MAX_SEATS, seatsOf, termsOf } from "./lib/wpPlans";
import { BY_BILLING, pauseOf } from "./lib/paused";
import { billOf, billingOn, ensureBill, inMode, settle, stageNow } from "./lib/wpBill";
import { DAY, TRIAL_DAYS } from "./lib/wpStage";
import { whyClosed } from "./lib/signupOpen";
import { turnstileKeys } from "./lib/turnstile";

const EMAIL = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']{2,}$/;
const clean = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f<>{}]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** MT1 (Dec 21): the platform's admin is its own login (lib/access.ts requirePlatformAdmin), not any business's owner. */
const platformAdmin = requirePlatformAdmin;

/** Whether the signed-in person is the platform admin (the app opens the admin pages only then). Anyone may ask. */
export const me = query({
  args: {},
  handler: async (ctx) => ({ admin: !!(await platformAdminOf(ctx)) }),
});

type Row = { _id: string; kind: "business" | "invite"; name: string; owner: string; email: string | null; since: number; status: "active" | "setting_up" | "invited" | "expired";
  yours: boolean; paused: { at: number; reason: string; hard: boolean } | null; limits: boolean; deleting: number | null; clients: number; vendors: number; team: number; lastActive: number | null; expiresAt: number | null };

/** Businesses and open invites, with counts only (D110). */
export const overview = query({
  args: {},
  handler: async (ctx) => {
    await platformAdmin(ctx);
    const now = Date.now();
    const rows: Row[] = [];
    const pauses = new Map((await ctx.db.query("businessPauses").withIndex("by_ended", (q) => q.eq("endedAt", undefined)).collect()).map((p) => [p.businessId as string, { at: p.at, reason: p.reason, hard: !!p.hard }]));
    const going = new Map((await ctx.db.query("businessDeletions").collect()).filter((d) => d.status === "scheduled").map((d) => [d.businessId as string, d.deleteAt])); // its owner asked to delete it (it waits while it's paused)
    for (const b of await ctx.db.query("businesses").collect()) {
      const ms = (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", b._id)).collect()).filter((m) => !m.revokedAt);
      const owners = ms.filter((m) => m.role === "owner").sort((a, c) => a.createdAt - c.createdAt);
      const ownerUsers: Doc<"users">[] = [];
      for (const m of owners) { const u = m.userId ? await ctx.db.get(m.userId) : await ctx.db.query("users").withIndex("email", (q) => q.eq("email", m.email)).first(); if (u) ownerUsers.push(u); }
      const yours = !!b.protected; // MT1: the platform's own business (Wrangler), shown first with "Owner"
      const ownerName = b.ownerName?.trim() || ownerUsers[0]?.name || owners[0]?.email || "";
      rows.push({
        _id: b._id, kind: "business", name: b.name, owner: ownerName, email: owners[0]?.email ?? null, since: b.createdAt, yours,
        status: b.setupDoneAt ? "active" : "setting_up",
        paused: pauses.get(b._id) ?? null, limits: !!b.newLimits, deleting: going.get(b._id) ?? null, // MT4
        clients: ms.filter((m) => m.role === "client").length, vendors: ms.filter((m) => m.role === "vendor").length, team: ms.filter((m) => m.role === "team").length,
        lastActive: ownerUsers.reduce<number | null>((t, u) => (u.lastSignInAt && (!t || u.lastSignInAt > t) ? u.lastSignInAt : t), null), expiresAt: null,
      });
    }
    for (const i of await ctx.db.query("businessInvites").collect()) {
      if (i.acceptedAt || i.revokedAt || i.self) continue;
      rows.push({ _id: i._id, kind: "invite", name: i.business, owner: i.email, email: i.email, since: i.sentAt, yours: false, status: i.expiresAt > now ? "invited" : "expired",
        paused: null, limits: false, deleting: null, clients: 0, vendors: 0, team: 0, lastActive: null, expiresAt: i.expiresAt });
    }
    const order = { active: 0, setting_up: 1, invited: 2, expired: 3 } as const;
    rows.sort((a, b) => (a.yours === b.yours ? 0 : a.yours ? -1 : 1) || order[a.status] - order[b.status] || b.since - a.since);
    const biz = rows.filter((r) => r.kind === "business");
    return {
      rows,
      totals: { businesses: biz.length, active: biz.filter((r) => r.status === "active").length, settingUp: biz.filter((r) => r.status === "setting_up").length,
        invited: rows.filter((r) => r.status === "invited").length, clients: biz.reduce((n, r) => n + r.clients, 0), vendors: biz.reduce((n, r) => n + r.vendors, 0) },
    };
  },
});

/** Q4 (Heston, Nov 18): before a business invite goes out, does this email already have an open invite from a business
 *  (not yet accepted or joined) as a client, vendor or team member? Yes or no only (D110: this page never shows another
 *  business's people), asked by the Invite a business dialog. Your business invite wins at sign-up and the other invite
 *  waits for their answer (MT3). `inUse` is the same check Send invite makes: the platform admin's own email
 *  can't own a business (MT3: any other can, also one that already has a login). Plain access, because those invites aren't the admin's focus business's; admin only. */
export const otherInvites = rawQuery({
  args: { email: v.string() },
  handler: async (ctx, a) => {
    await platformAdmin(ctx);
    const email = a.email.trim().toLowerCase();
    if (email.length > 254 || !EMAIL.test(email)) return { open: false, inUse: false };
    const now = Date.now();
    const clients = (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()).some((i) => !i.revokedAt && !i.acceptedAt && clientLive(i, now));
    const vendors = (await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", email)).collect()).some((x) => !x.archivedAt && !x.joinedAt && x.invitedAt && vendorLive(x, now));
    const team = (await ctx.db.query("teamInvites").withIndex("by_email", (q) => q.eq("email", email)).collect()).some((i) => !i.revokedAt && !i.acceptedAt && i.expiresAt > now);
    return { open: clients || vendors || team, inUse: adminOnly(email) };
  },
});

/** MT3 (D1): any address can own a new business, also one that already has a login here (they accept it in their
 *  switcher). Only the platform admin's own can't. */
const adminOnly = (email: string) => isPlatformAdmin(email);

/** Makes (or renews) the invite row, with the checks. Sends nothing: Invite a business sends email 38, and a Mac
 *  download invite for someone new to WP (macDownload.ts, Dec 22) sends its own. The caller checks it's the platform admin. */
export async function openBusinessInvite(ctx: MutationCtx, a: { business: string; email: string; note?: string }): Promise<{ inviteId: Id<"businessInvites">; now: number }> {
  const business = clean(a.business, 80), email = a.email.trim().toLowerCase(), note = a.note ? clean(a.note, 600) : "";
  if (business.length < 2) throw new ConvexError("Type the business's name.");
  if (!EMAIL.test(email) || email.length > 254) throw new ConvexError("Type the owner's email.");
  if (adminOnly(email)) throw new ConvexError("That's the platform admin's own email. Use another address for the business's owner.");
  await bump(ctx, "businessInvite", "platform"); // at most 200 an hour
  const now = Date.now();
  const open = (await ctx.db.query("businessInvites").withIndex("by_email", (q) => q.eq("email", email)).collect()).find((i) => !i.acceptedAt && !i.revokedAt);
  let inviteId: Id<"businessInvites">;
  if (open) { inviteId = open._id; await ctx.db.patch(open._id, { business, ...(note ? { note } : { note: undefined }), sentAt: now, expiresAt: now + INVITE_MS, declinedAt: undefined, self: undefined }); } // (self: it was left by a sign-up; now it's an invite)
  else inviteId = await ctx.db.insert("businessInvites", { email, business, ...(note ? { note } : {}), createdAt: now, sentAt: now, expiresAt: now + INVITE_MS });
  return { inviteId, now };
}

/** Invite a business (854:10912): Business name, Owner's email, a note. Nothing is sent until this is pressed. */
export const invite = mutation({
  args: { business: v.string(), email: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, a) => {
    await platformAdmin(ctx);
    const { inviteId, now } = await openBusinessInvite(ctx, a);
    // MT1 (Dec 21): the platform admin belongs to no business, so this isn't in any business's Activity; the invite row
    // itself keeps when it was sent (sentAt), resent and cancelled.
    await ctx.scheduler.runAfter(0, internal.platform.mailInvite, { inviteId, at: now });
    return { inviteId };
  },
});

/** Send it again: another 14 days from now. */
export const resend = mutation({
  args: { inviteId: v.string() },
  handler: async (ctx, a) => {
    await platformAdmin(ctx);
    const inviteId = ctx.db.normalizeId("businessInvites", a.inviteId);
    const i = inviteId ? await ctx.db.get(inviteId) : null;
    if (!i || i.revokedAt) throw new ConvexError("That invite isn't here.");
    if (i.acceptedAt) throw new ConvexError("They've already set up their business.");
    await bump(ctx, "businessInvite", "platform");
    const now = Date.now();
    await ctx.db.patch(i._id, { sentAt: now, expiresAt: now + INVITE_MS, declinedAt: undefined });
    await ctx.scheduler.runAfter(0, internal.platform.mailInvite, { inviteId: i._id, at: now });
    return null;
  },
});

/** Cancel an invite that hasn't been accepted: the link stops working. */
export const revoke = mutation({
  args: { inviteId: v.string() },
  handler: async (ctx, a) => {
    await platformAdmin(ctx);
    const inviteId = ctx.db.normalizeId("businessInvites", a.inviteId);
    const i = inviteId ? await ctx.db.get(inviteId) : null;
    if (!i || i.revokedAt || i.acceptedAt) return null;
    await ctx.db.patch(i._id, { revokedAt: Date.now() });
    return null;
  },
});

export const inviteMail = internalQuery({
  args: { inviteId: v.id("businessInvites") },
  handler: async (ctx, { inviteId }) => {
    const i = await ctx.db.get(inviteId);
    if (!i || i.revokedAt || i.acceptedAt) return null;
    // MT1: the platform's own email, so no business's privacy link (the same as its other emails, platformBrand(null))
    return { i, privacyUrl: null };
  },
});

/** Email 38 (753:2117), from WranglerPortal. */
export const mailInvite = internalAction({
  args: { inviteId: v.id("businessInvites"), at: v.number() },
  handler: async (ctx, { inviteId, at }) => {
    const d = await ctx.runQuery(internal.platform.inviteMail, { inviteId });
    if (!d) return;
    const link = `${SITE()}/?invited=${encodeURIComponent(d.i.email).replace(/%40/g, "@")}&side=owner`;
    const until = new Date(d.i.expiresAt).toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "long", day: "numeric" });
    await deliverOnce(ctx, `business-invite:${inviteId}:${at}`, "business_invite", d.i.email, businessInviteMail(platformBrand(d.privacyUrl), { business: d.i.business, note: d.i.note ?? null, link, until }), SUPPORT(), null);
  },
});

/** Phase 7 (decision 4 of the read-back), MT1 (Dec 21): whose look a sign-in or reset code email wears. Someone tied to
 *  exactly one business (a membership, an invite, a vendor record or a team invite) that carries Wrangler's flag
 *  (legacy.noPoweredBy) gets that business's look, as before MT1; anyone else (tied to another business, to none or to
 *  several, or the platform admin) gets WranglerPortal's, since the code comes before we know which business they're
 *  signing in to. The email goes only to the address asked about. */
export const codeBrand = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email: raw }) => {
    const email = raw.trim().toLowerCase();
    if (isPlatformAdmin(email)) return null;
    const ids = new Set<string>();
    for (const m of await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", email)).collect()) if (!m.revokedAt) ids.add(m.businessId);
    for (const i of await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()) if (!i.revokedAt && i.businessId) ids.add(i.businessId);
    for (const x of await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", email)).collect()) if (!x.archivedAt && x.businessId) ids.add(x.businessId);
    for (const i of await ctx.db.query("teamInvites").withIndex("by_email", (q) => q.eq("email", email)).collect()) if (!i.revokedAt && i.businessId) ids.add(i.businessId);
    if (ids.size !== 1) return null;
    const id = [...ids][0] as Id<"businesses">;
    // As before MT1: only Wrangler's own people get its name on their codes (the flag on its record); everyone else's
    // codes say WranglerPortal (Phase 7).
    const b = await ctx.db.get(id);
    return b?.legacy?.noPoweredBy ? await mailBrandOf(ctx, id) : null;
  },
});

// ---------- MT4 (Heston, Dec 22): pausing a business, its starting limits, requests for an invite, and who may sign up ----------

const theBusiness = async (ctx: MutationCtx, raw: string) => {
  const id = ctx.db.normalizeId("businesses", raw), b = id ? await ctx.db.get(id) : null;
  if (!b) throw new ConvexError("That business isn't here.");
  return b;
};

/** Pause a business (lib/paused.ts says what that stops). `hard` shuts its clients and vendors out of their signed papers
 *  and receipts too. Pressing it again changes the reason or that choice. Nobody is emailed. */
export const pause = mutation({
  args: { businessId: v.string(), reason: v.string(), hard: v.boolean() },
  handler: async (ctx, a) => {
    const me = await platformAdmin(ctx), b = await theBusiness(ctx, a.businessId), reason = clean(a.reason, 300);
    if (b.protected) throw new ConvexError(`${b.name} runs WranglerPortal, so it can't be paused.`);
    if (reason.length < 3) throw new ConvexError("Say why, in a few words. Only you see it.");
    const now = Date.now(), open = await pauseOf(ctx, b._id);
    // (MT5: one the clock made for not paying becomes the admin's own, so it can't be paid away)
    if (open) await ctx.db.patch(open._id, { reason, hard: a.hard || undefined, ...(open.by === BY_BILLING ? { by: me.email } : {}) });
    else await ctx.db.insert("businessPauses", { businessId: b._id, at: now, by: me.email, reason, ...(a.hard ? { hard: true } : {}) });
    await tellStripe(ctx, b._id, true); // a payment page left open could still be paid on
    return null;
  },
});
/** MT5: nobody pays for WP while the platform admin has them paused, so Stripe stops charging, and goes on after. */
const tellStripe = async (ctx: MutationCtx, businessId: Id<"businesses">, close = false) => {
  const bill = await billOf(ctx, businessId);
  if (bill?.customerId) await ctx.scheduler.runAfter(0, close ? internal.wpBilling.closePage : internal.wpBilling.sync, { billId: bill._id });
};
/** Turn it back on: everything is as it was. Email held back while it was paused isn't sent. */
export const unpause = mutation({
  args: { businessId: v.string() },
  handler: async (ctx, a) => {
    const me = await platformAdmin(ctx), b = await theBusiness(ctx, a.businessId);
    const was = await pauseOf(ctx, b._id);
    for (let p = was; p; p = await pauseOf(ctx, b._id)) await ctx.db.patch(p._id, { endedAt: Date.now(), endedBy: me.email });
    // MT5: its time to pay ran out: it has two weeks to choose a plan, or it would be paused again within the hour.
    const bill = was ? await billOf(ctx, b._id) : null, now = Date.now();
    if (bill && stageNow(bill, b).stage === "lapsed") await settle(ctx, bill._id, { failedAt: undefined, endedAt: undefined, resetAt: now, trialEndsAt: now + TRIAL_DAYS * DAY });
    if (bill) await tellStripe(ctx, b._id);
    if (was) await deletionAgain(ctx, b._id); // its owner had asked to delete it: a new week to change their mind
    return null;
  },
});
/** MT4-D5: lifts a new business's starting limits, for good. */
export const trust = mutation({
  args: { businessId: v.string() },
  handler: async (ctx, a) => {
    await platformAdmin(ctx);
    const b = await theBusiness(ctx, a.businessId);
    if (b.newLimits) await ctx.db.patch(b._id, { newLimits: undefined });
    return null;
  },
});

/** What each new business has used of its starting limits: three counts, nothing of what they are (D110). Plain access: the
 *  platform admin's own scope reaches no business's records. */
export const limitsUsed = rawQuery({
  args: {},
  handler: async (ctx) => {
    await platformAdmin(ctx);
    const out: Record<string, Awaited<ReturnType<typeof usedOf>>> = {};
    for (const b of await ctx.db.query("businesses").collect()) if (b.newLimits) out[b._id] = await usedOf(ctx, b._id);
    return out;
  },
});

/** MT5 step 2: each business's plan and seats: counts only, never who (D110). Plain access, as above. */
export const plans = rawQuery({
  args: {},
  handler: async (ctx) => {
    await platformAdmin(ctx);
    const out: Record<string, { plan: ReturnType<typeof termsOf>; used: number; waiting: number; pays: Pays | null; asks: { people: number; times: number }; open: boolean; free: boolean }> = {};
    for (const b of await ctx.db.query("businesses").collect()) {
      const row = billingOn() ? inMode(await billOf(ctx, b._id)) : null, s = stageNow(row, b), sub = row?.sub?.alive ? row.sub : null;
      out[b._id] = { plan: termsOf(b), ...(await seatsOf(ctx, b._id)), asks: await wouldAsk(ctx, b._id), open: billingOn(), free: !!row?.free, pays: row && s.stage !== "none"
        ? { stage: s.stage, why: s.why, until: s.stage === "trial" || s.stage === "grace" ? s.readOnlyAt : s.pausedAt, cents: sub?.cents ?? null, every: sub?.every ?? null, offer: row.offer?.cents ?? null, twice: !!sub?.more } : null };
    }
    return out;
  },
});
type Pays = { stage: string; why: string | null; until: number | null; cents: number | null; every: "month" | "year" | null; offer: number | null; twice: boolean };
const whole = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
/** Put a business on a plan, change it, or (null) take it off: no limits then. Refused while it has more people than the
 *  plan has seats; nobody is ever taken off a team here. Nobody is charged or emailed. Once plans are open (step 4): `free`
 *  keeps it free for good, until this says otherwise; without it a business put on a plan has two weeks for its owner to
 *  start paying (and one with no plan that was free, or whose time ran out, has two weeks to choose); a business that already
 *  pays keeps its plan until its owner confirms the new price at Stripe. */
export const setPlan = rawMutation({
  args: { businessId: v.string(), free: v.optional(v.boolean()), plan: v.union(v.null(), v.object({ kind: v.union(v.literal("freelancer"), v.literal("multi")) }),
    v.object({ kind: v.literal("agency"), seats: v.number(), mobile: v.number(), desktop: v.number(), web: v.number(), cents: v.optional(v.number()) })) },
  handler: async (ctx, a) => {
    await platformAdmin(ctx);
    const b = await theBusiness(ctx, a.businessId), p = a.plan;
    const row = billingOn() ? inMode(await billOf(ctx, b._id)) : null, sub = row?.sub?.alive ? row.sub : null, cents = p?.kind === "agency" ? p.cents ?? 0 : 0;
    if (sub && !cents) throw new ConvexError(`${b.name} pays for its plan at Stripe. Its owner cancels that first, or give it an Agency plan with a price.`);
    const done = async () => { if (row?.checkoutId) await ctx.scheduler.runAfter(0, internal.wpBilling.closePage, { billId: row._id }); return null; }; // a page open at the old price is closed
    if (a.free && cents) throw new ConvexError("Free, or a price? Not both.");
    if (billingOn() && p?.kind === "agency" && !cents && !a.free) throw new ConvexError("Type a price a month, or tick Free.");
    const now = Date.now(), change = async (set: Partial<Doc<"wpBilling">>) => { await settle(ctx, (await ensureBill(ctx, b._id))._id, set, now); };
    const twoWeeks = { free: undefined, failedAt: undefined, endedAt: undefined, resetAt: now, trialEndsAt: Math.max(row?.trialEndsAt ?? 0, now + TRIAL_DAYS * DAY) };
    if (!p) {
      await ctx.db.patch(b._id, { plan: undefined });
      if (billingOn() && a.free) await change({ free: true, offer: undefined });
      else if (row) await change({ offer: undefined, ...(row.free || !["none", "trial"].includes(stageNow(row, b).stage) ? twoWeeks : {}) }); // (one from before plans stays as it was)
      return await done();
    }
    if (p.kind === "agency") {
      if (!whole(p.seats, 1, MAX_SEATS)) throw new ConvexError(`Seats: a whole number from 1 to ${MAX_SEATS}.`);
      if (![p.mobile, p.desktop, p.web].every((n) => whole(n, 1, MAX_DEVICES))) throw new ConvexError(`Devices: whole numbers from 1 to ${MAX_DEVICES}.`);
      if (p.cents !== undefined && !whole(p.cents, 0, MAX_CENTS)) throw new ConvexError("Type a price a month, or leave it empty.");
    }
    const plan: NonNullable<Doc<"businesses">["plan"]> = { kind: p.kind, at: Date.now(),
      ...(p.kind === "agency" ? { agreed: { seats: p.seats, mobile: p.mobile, desktop: p.desktop, web: p.web, ...(p.cents !== undefined ? { cents: p.cents } : {}) } } : {}) };
    const max = termsOf({ plan })!.seats, { used, waiting } = await seatsOf(ctx, b._id);
    if (used > max) throw new ConvexError(`${b.name} has ${used} people${waiting ? ` (${waiting} still invited)` : ""} and this plan has ${max} ${max === 1 ? "seat" : "seats"}. It has to make room first.`);
    if (p.kind === "agency") for (const x of await ctx.db.query("agencyAsks").withIndex("by_business", (q) => q.eq("businessId", b._id)).collect()) if (x.status === "new") await ctx.db.patch(x._id, { status: "done", answeredAt: Date.now() });
    if (!billingOn() || a.free || p.kind !== "agency" || !cents) {
      const same = b.plan?.kind === p.kind && !!row && ["trial", "grace"].includes(stageNow(row, b).stage); // saved again as it was: its time runs on
      if (!same || a.free || p.kind === "agency") await ctx.db.patch(b._id, { plan });
      if (billingOn() && a.free) await change({ free: true, offer: undefined });
      else if (billingOn() && !same) await change({ offer: undefined, ...twoWeeks });
      return await done();
    }
    const offer = { seats: p.seats, mobile: p.mobile, desktop: p.desktop, web: p.web, cents };
    if (sub?.kind === "agency" && sub.cents === cents) { await ctx.db.patch(b._id, { plan }); await ctx.db.patch(row!._id, { offer: undefined }); } // the same price: it has them now, and an offer at another is off
    else if (sub) await ctx.db.patch(row!._id, { offer }); // on its owner's Plan page until they confirm it
    else {
      await ctx.db.patch(b._id, { plan });
      await change({ offer, ...twoWeeks });
    }
    return await done();
  },
});

/** The Requests tab (854:10978): the ones waiting first, then the answered ones, newest first. */
export const requests = query({
  args: {},
  handler: async (ctx) => {
    await platformAdmin(ctx);
    // The newest of each: the form is public, so the list is never read whole.
    const some = async (status: "new" | "invited" | "declined", n: number) => await ctx.db.query("accessRequests").withIndex("by_status_answered", (q) => q.eq("status", status)).order("desc").take(n);
    const rows = [...(await some("new", 500)), ...(await some("invited", 100)), ...(await some("declined", 100))];
    const out = [];
    for (const r of rows.sort((a, b) => (a.status === "new" ? 0 : 1) - (b.status === "new" ? 0 : 1) || b.at - a.at)) {
      const i = r.inviteId ? await ctx.db.get(r.inviteId) : null;
      out.push({ _id: r._id, name: r.name, email: r.email, business: r.business, does: r.does ?? null, website: r.website ?? null, about: r.about ?? null, from: r.from, at: r.at, status: r.status,
        answeredAt: r.answeredAt ?? null, joined: !!i?.acceptedAt });
    }
    return { rows: out, waiting: out.filter((r) => r.status === "new").length };
  },
});
/** Invite: the same as Invite a business, filled in from the request (854:10912). Decline: nobody is told (MT4-D3). */
export const answerRequest = mutation({
  args: { requestId: v.string(), invite: v.optional(v.object({ business: v.string(), email: v.string(), note: v.optional(v.string()) })) },
  handler: async (ctx, a) => {
    await platformAdmin(ctx);
    const id = ctx.db.normalizeId("accessRequests", a.requestId), r = id ? await ctx.db.get(id) : null;
    if (!r) throw new ConvexError("That request isn't here any more.");
    if (!a.invite) { if (r.status === "new") await ctx.db.patch(r._id, { status: "declined", answeredAt: Date.now() }); return null; }
    const { inviteId, now } = await openBusinessInvite(ctx, a.invite);
    await ctx.db.patch(r._id, { status: "invited", answeredAt: now, inviteId });
    await ctx.scheduler.runAfter(0, internal.platform.mailInvite, { inviteId, at: now });
    return null;
  },
});

/** Who may make a business: only the invited, or anyone. */
export const signupState = query({
  args: {},
  handler: async (ctx) => {
    await platformAdmin(ctx);
    const row = await ctx.db.query("signupMode").withIndex("by_key", (q) => q.eq("key", "signup")).unique();
    return { open: !!row?.open, at: row?.at ?? null, blocked: whyClosed(), checks: !!turnstileKeys() };
  },
});
export const setSignup = mutation({
  args: { open: v.boolean(), typed: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await platformAdmin(ctx);
    if (a.open) {
      const why = whyClosed();
      if (why) throw new ConvexError(why);
      if (a.typed?.trim().toUpperCase() !== "OPEN") throw new ConvexError("Type OPEN to let anyone create an account.");
    }
    const row = await ctx.db.query("signupMode").withIndex("by_key", (q) => q.eq("key", "signup")).unique(), set = { open: a.open, at: Date.now(), by: me.email };
    if (row) await ctx.db.patch(row._id, set); else await ctx.db.insert("signupMode", { key: "signup", ...set });
    return null;
  },
});
