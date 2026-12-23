// Phase 3c (Oct 31) · Vendors, the owner's side: the vendor record (S5 · Phase 3c 730:2 All vendors, 730:653 empty,
// 730:1153 the vendor page, 732:2909 Add vendor). A business's subcontractors with their roles, rates (shown beside the
// business's own Pricing subcontractor costs), details, gear, W-9 status and notes. Bookings, briefings, the vendor
// portal and payments build on this in the next steps. Owner only.
import { refuseOverEmails } from "./lib/newLimits";
import { INVITE_MS } from "./lib/invites";
import { inviteCap } from "./lib/rate";
import { isPlatformAdmin } from "./lib/owners";
import { internalAction, internalQuery, mutation, query } from "./lib/functions";
import { refuseReadOnly } from "./lib/readOnly";
import { holdDevices, placesOf } from "./lib/place";
import { internal } from "./_generated/api";
import { ensureMembership, syncVendorMemberships } from "./lib/business";
import { hasLogin, joinsAtOnce, ownsHere } from "./lib/joining";
import { mailBrandOf } from "./lib/mail";
import { vendorEmailChangedMail, vendorInviteMail } from "./lib/mails";
import { maskEmail } from "./lib/wsSigning";
import { deliverOnce } from "./invoiceReminders";
import { v, ConvexError } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireMe, requireAll, seesValue, type Me } from "./lib/access";
import { audit } from "./lib/audit";
import { ticketFor } from "./fileTickets";
import { businessInScope } from "./lib/business";
import type { Rates } from "./lib/estimate";
import { ratesOf } from "./crm";
import { todayCentral } from "./lib/bookings";
import { paidAmount, paidDay } from "./lib/bookingRows";
import { cleanBlocks, MAX_PICTURE_BYTES, PICTURE_TYPES, vendorPicture } from "./lib/profiles";
import { claimUpload, deleteFile } from "./lib/fileOwners";
import { noteBlocksV } from "./schema";

const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
const clip = (s: string | undefined, n: number) => (s ?? "").trim().slice(0, n);

/** 5e review H2 (Heston, Nov 6, "Go and approved", answer a): W-9s, payout details, how a vendor is paid and what
 *  they've been paid are for the owner and the Vendor payments switch. */
const seesVendorPay = (me: Me) => !me.team || me.team.perms.vendorPayments;

async function ownerBiz(ctx: QueryCtx | MutationCtx) {
  await requireAll(ctx, "production");
  const id = businessInScope(ctx);
  const b = id ? await ctx.db.get(id) : null;
  if (!b) throw new ConvexError("Not allowed.");
  return b;
}
const rateV = v.object({ role: v.string(), unit: v.union(v.literal("day"), v.literal("hour")), cents: v.number() });
const detailsV = {
  name: v.string(), email: v.string(), roles: v.array(v.string()), rates: v.array(rateV),
  basedIn: v.optional(v.string()), phone: v.optional(v.string()), portfolio: v.optional(v.string()), gear: v.optional(v.array(v.string())), notes: v.optional(v.string()),
};
type Details = { name: string; email: string; roles: string[]; rates: Array<{ role: string; unit: "day" | "hour"; cents: number }>; basedIn?: string; phone?: string; portfolio?: string; gear?: string[]; notes?: string };

/** MT3: only this business's own owner is refused (and the platform admin). Someone who owns, works in or is a client of
 *  another business can be this one's vendor; what else an address is used for on WranglerPortal is never said. */
async function notOwner(ctx: MutationCtx, email: string, businessId: Id<"businesses">) {
  if (isPlatformAdmin(email) || (await ownsHere(ctx, email, businessId))) throw new ConvexError("That's this business's owner, so it can't be a vendor.");
}
function clean(a: Details) {
  const email = a.email.trim().toLowerCase();
  if (!a.name.trim()) throw new ConvexError("Add their name.");
  if (!EMAIL.test(email) || email.length > 254) throw new ConvexError("Add their email.");
  const roles = [...new Set(a.roles.map((r) => clip(r, 40)).filter(Boolean))].slice(0, 12);
  const rates = a.rates.slice(0, 12).map((r) => ({ role: clip(r.role, 40) || roles[0] || "Rate", unit: r.unit, cents: Math.round(r.cents) }));
  if (rates.some((r) => !Number.isFinite(r.cents) || r.cents < 0 || r.cents > 10_000_000)) throw new ConvexError("Check their rates.");
  return {
    name: clip(a.name, 120), email, roles, rates, basedIn: clip(a.basedIn, 80) || undefined, phone: clip(a.phone, 40) || undefined,
    portfolio: clip(a.portfolio, 300) || undefined, gear: a.gear ? [...new Set(a.gear.map((g) => clip(g, 40)).filter(Boolean))].slice(0, 30) : undefined, notes: clip(a.notes, 2000) || undefined,
  };
}

/** Pricing's subcontractor cost for a role ("Shooter" → the Shooter cost, per its kind's unit). */
export function pricingCost(r: Rates | undefined, role: string): { cents: number; unit: "day" | "hour"; name: string } | null {
  if (!r) return null;
  const c = r.costs.find((x) => x.name.trim().toLowerCase() === role.trim().toLowerCase());
  if (!c) return null;
  const kind = r.kinds.find((k) => k.id === c.kindId);
  return { cents: c.cents, unit: kind?.unit ?? "hour", name: c.name };
}
const status = (x: Doc<"vendors">) => (x.joinedAt ? "in the portal" : x.declinedAt ? "declined the invite" : x.invitedAt ? `invited ${new Date(x.invitedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "not invited");

/** Step 4: from the vendor's invoices. Paid this year counts invoices paid since Jan 1 (Central), for 1099s. */
async function totalsOf(ctx: QueryCtx, vendorId: Id<"vendors">) {
  const rows = await ctx.db.query("vendorInvoices").withIndex("by_vendor", (q) => q.eq("vendorId", vendorId)).collect();
  const year = `${todayCentral().slice(0, 4)}-`;
  const sum = (xs: typeof rows) => xs.reduce((t, x) => t + x.totalCents, 0);
  const sent = rows.filter((x) => x.status === "sent"), approved = rows.filter((x) => x.status === "approved"), paid = rows.filter((x) => x.status === "paid" && (paidDay(x) ?? "").startsWith(year));
  return { paidThisYearCents: paid.reduce((t, x) => t + paidAmount(x), 0), approvedCents: sum(approved), approvedCount: approved.length, waitingCents: sum(sent), waitingCount: sent.length };
}

/** A vendor's invoices, for their page (each opens at Vendors › Payments). */
export const invoices = query({
  args: { vendorId: v.string() },
  handler: async (ctx, { vendorId }) => {
    await ownerBiz(ctx);
    if (!seesVendorPay(await requireAll(ctx, "production"))) return null; // H2: what a vendor billed and was paid
    const id = ctx.db.normalizeId("vendors", vendorId);
    if (!id) return null;
    const rows = (await ctx.db.query("vendorInvoices").withIndex("by_vendor", (q) => q.eq("vendorId", id)).collect()).filter((x) => x.status !== "draft").sort((a, b) => (b.sentAt ?? 0) - (a.sentAt ?? 0));
    const out = [];
    for (const x of rows) { const p = await ctx.db.get(x.projectId); out.push({ _id: x._id, number: x.number, status: x.status, project: p?.name ?? "A project", totalCents: x.totalCents, sentAt: x.sentAt ?? null, paidAt: x.paidAt ?? null, paidOn: paidDay(x) }); }
    return out;
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    await ownerBiz(ctx);
    const pay = seesVendorPay(await requireAll(ctx, "production"));
    const rows = (await ctx.db.query("vendors").collect()).filter((x) => !x.archivedAt).sort((a, b) => a.name.localeCompare(b.name));
    const out = [];
    for (const x of rows) out.push({ _id: x._id, name: x.name, picture: await vendorPicture(ctx, x), roles: x.roles, basedIn: x.basedIn ?? null, portal: status(x), w9: !!x.w9, paidThisYearCents: pay ? (await totalsOf(ctx, x._id)).paidThisYearCents : null });
    return out;
  },
});

export const get = query({
  args: { vendorId: v.string() },
  handler: async (ctx, { vendorId }) => {
    const b = await ownerBiz(ctx);
    const me = await requireAll(ctx, "production");
    const pay = seesVendorPay(me), value = seesValue(me);
    const id = ctx.db.normalizeId("vendors", vendorId);
    const x = id ? await ctx.db.get(id) : null;
    if (!x) return null;
    const rates = await ratesOf(ctx, b);
    // The Stripe recipient and payout method never leave the server; the rest follows the switches (H2, M5).
    const { payout: _payout, w9, payMethod, rates: theirRates, ...rest } = x;
    void _payout;
    return {
      ...rest, portal: status(x), picture: await vendorPicture(ctx, x), about: x.about ?? [], // Dec 17: picture + About
      // Phase 7 security review (L2): the file's name (which a vendor types) only for Vendor payments; others see "W-9".
      w9: w9 ? { name: pay ? w9.name : "W-9", uploadedAt: w9.uploadedAt, canOpen: pay } : null, // opened through w9Link (second 5e review)
      payMethod: pay ? payMethod : undefined,
      rates: value ? theirRates : [], ratesHidden: !value,
      costs: value ? x.roles.map((role) => ({ role, cost: pricingCost(rates, role) })) : [],
      totals: pay ? await totalsOf(ctx, x._id) : null,
    };
  },
});

export const add = mutation({
  args: { ...detailsV, invite: v.boolean() },
  handler: async (ctx, a) => {
    const b = await ownerBiz(ctx);
    const d = clean(a);
    await notOwner(ctx, d.email, b._id);
    const dup = (await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", d.email)).collect()).find((x) => !x.archivedAt);
    if (dup) throw new ConvexError(`${dup.name} is already a vendor with that email.`);
    const now = Date.now();
    if (!seesValue(await requireAll(ctx, "production"))) d.rates = []; // M5: rates are a job amount
    const id = await ctx.db.insert("vendors", { ...d, ...(a.invite ? { invitedAt: now } : {}), createdAt: now, updatedAt: now });
    if (a.invite) await inviteNow(ctx, id);
    return id;
  },
});

export const update = mutation({
  args: { vendorId: v.id("vendors"), ...detailsV },
  handler: async (ctx, { vendorId, ...a }) => {
    const b = await ownerBiz(ctx);
    const x = await ctx.db.get(vendorId);
    if (!x) throw new ConvexError("That vendor isn't here.");
    const d = clean(a);
    const me = await requireAll(ctx, "production");
    if (!seesValue(me)) d.rates = x.rates; // M5: they don't see the rates, so they keep them as they are
    // Second 5e review (W-9 check, Nov 10): the vendor's email is their portal login, and the portal shows their W-9 and
    // bank form, so only the owner or someone with Vendor payments may change it, and the change is in Activity.
    if (d.email !== x.email) {
      if (!seesVendorPay(me)) throw new ConvexError("Only the owner or someone with Vendor payments can change a vendor's email.");
      await audit(ctx, { kind: "settings", text: `changed ${x.name}'s vendor email from ${x.email} to ${d.email}`, where: "Vendors", link: `/vendors/${x._id}` });
    }
    if (d.email !== x.email) await notOwner(ctx, d.email, b._id);
    if (d.email !== x.email && (await ctx.db.query("vendors").withIndex("by_email", (q) => q.eq("email", d.email)).collect()).some((y) => y._id !== x._id && !y.archivedAt)) throw new ConvexError("Another vendor has that email.");
    // Review fix (step 6): a new email is a new login. The old address loses this business, and the new one needs a
    // fresh invite before it sees any of their bookings, invoices or W-9.
    if (d.email !== x.email) await endAccess(ctx, x);
    // Phase 6 sweep M3: a new email is a new person for payouts too: the Stripe recipient (and its bank) is dropped, so the
    // new address sets up direct deposit from the start.
    // Phase 7 security review (L5): the previous person's payment note and onboarding go too, so the new address starts
    // fresh and isn't shown them (their W-9 stays on file for the business: Heston to decide).
    await ctx.db.patch(vendorId, { ...d, ...(d.email !== x.email ? { invitedAt: undefined, joinedAt: undefined, declinedAt: undefined, payout: undefined, payMethod: undefined, onboard: undefined } : {}), updatedAt: Date.now() });
    // Nov 18: the old address is told (a safety notice) when someone there had a login or direct deposit.
    if (d.email !== x.email && (x.joinedAt || x.payout)) await ctx.scheduler.runAfter(0, internal.vendors.mailEmailChanged, { vendorId, oldEmail: x.email, newEmail: d.email, at: Date.now() });
    return null;
  },
});

/** Second 5e review: open a vendor's W-9 (owner or Vendor payments): a 10-minute link, checked now. */
export const w9Link = mutation({
  args: { vendorId: v.id("vendors") },
  handler: async (ctx, { vendorId }) => {
    await requireAll(ctx, "vendorPayments"); // and Production, in ownerBiz: the owner, or a member with both switches
    const b = await ownerBiz(ctx);
    const x = await ctx.db.get(vendorId);
    if (!x?.w9) throw new ConvexError("There's no W-9 on file.");
    return ticketFor(ctx, x.w9.fileId, b._id, x.w9.name || "W-9.pdf");
  },
});

/** Take a vendor off the list (their bookings, invoices and 1099 totals stay). */
export const archive = mutation({ whenReadOnly: true,
  args: { vendorId: v.id("vendors"), archived: v.boolean() },
  handler: async (ctx, { vendorId, archived }) => {
    const b = await ownerBiz(ctx);
    if (!archived) await refuseReadOnly(ctx, b._id); // MT5: that gives access back
    const x = await ctx.db.get(vendorId);
    if (!x) throw new ConvexError("That vendor isn't here.");
    const wasIn = !!x.joinedAt || (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", b._id).eq("email", x.email)).collect()).some((m) => m.role === "vendor" && !m.revokedAt);
    await ctx.db.patch(vendorId, { archivedAt: archived ? Date.now() : undefined, ...(archived && wasIn && !x.joinedAt ? { joinedAt: Date.now() } : {}), updatedAt: Date.now() });
    // Review fix (step 6): off the list ends their portal access to this business (and a booked editor's Review link);
    // back on the list gives it back to a vendor who had joined (MT3: one who hadn't yet still answers their invite).
    if (archived && !x.archivedAt) await endAccess(ctx, x);
    if (!archived && x.archivedAt && x.invitedAt) {
      const user = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", x.email)).first();
      // (they said yes to this business before, and leaving it takes that back; none of their devices moves here by itself)
      if (x.joinedAt && user) await holdDevices(ctx, user, await placesOf(ctx, x.email));
      if (x.joinedAt) await ensureMembership(ctx, b._id, x.email, "vendor", user?._id);
      else if (user && await joinsAtOnce(ctx, user)) await syncVendorMemberships(ctx, x.email, user._id);
    }
    return null;
  },
});

/** Their vendor login loses this business, and any Review link a booking gave them is switched off. */
export async function endAccess(ctx: MutationCtx, x: Doc<"vendors">) {
  const now = Date.now();
  const biz = x.businessId;
  if (biz) for (const m of await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", biz).eq("email", x.email)).collect())
    if (m.role === "vendor" && !m.revokedAt) await ctx.db.patch(m._id, { revokedAt: now });
  for (const k of await ctx.db.query("vendorBookings").withIndex("by_vendor", (q) => q.eq("vendorId", x._id)).collect()) {
    if (!k.reviewShareId) continue;
    const sh = await ctx.db.get(k.reviewShareId);
    if (sh && !sh.offAt) await ctx.db.patch(sh._id, { offAt: now });
  }
}

// ---------- the vendor portal invite (step 4) ----------

/** Records the invite and emails them. MT3 (D3): someone who already has a login accepts it first, in their switcher. */
async function inviteNow(ctx: MutationCtx, vendorId: Id<"vendors">) {
  const x = (await ctx.db.get(vendorId))!;
  await refuseOverEmails(ctx, x.businessId); // MT4: nobody shows as invited when no email can go
  const now = Date.now();
  await ctx.db.patch(vendorId, { invitedAt: now, ...(x.joinedAt ? {} : { inviteExpiresAt: now + INVITE_MS, declinedAt: undefined }), updatedAt: now }); // Phase 7 (D134): 14 days
  const user = await ctx.db.query("users").withIndex("email", (q) => q.eq("email", x.email)).unique();
  if (await joinsAtOnce(ctx, user)) await syncVendorMemberships(ctx, x.email, user!._id); // a login with nothing left: at once, as before
  await inviteCap(ctx, x.businessId ?? "default", x.email); // Phase 7 reviews (M4)
  await ctx.scheduler.runAfter(0, internal.vendors.mailInvite, { vendorId, at: now });
}

/** Invite to the vendor portal, or send the invite again. */
export const invite = mutation({
  args: { vendorId: v.id("vendors") },
  handler: async (ctx, { vendorId }) => {
    await ownerBiz(ctx);
    const x = await ctx.db.get(vendorId);
    if (!x || x.archivedAt) throw new ConvexError("That vendor isn't on your list.");
    await inviteNow(ctx, vendorId);
    return null;
  },
});

export const inviteData = internalQuery({
  args: { vendorId: v.id("vendors") },
  handler: async (ctx, { vendorId }) => {
    const x = await ctx.db.get(vendorId);
    if (!x || x.archivedAt || !x.invitedAt) return null;
    // Phase 7 (email 37): the roles, and the date the link stops working (D134; none once they've joined).
    const until = !x.joinedAt && x.inviteExpiresAt ? new Date(x.inviteExpiresAt).toLocaleDateString("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric" }) : null;
    // D94: already a vendor of another business here (their login and profile are done; only this business's W-9 and payment method).
    const vendorElsewhere = (await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", x.email)).collect()).some((m) => m.role === "vendor" && !m.revokedAt && m.businessId !== x.businessId);
    return { name: x.name, email: x.email, hasAccount: await hasLogin(ctx, x.email), vendorElsewhere, roles: x.roles, businessId: x.businessId ?? null, until, brand: await mailBrandOf(ctx, x.businessId ?? null) };
  },
});

export const emailChangeData = internalQuery({
  args: { vendorId: v.id("vendors") },
  handler: async (ctx, { vendorId }) => {
    const x = await ctx.db.get(vendorId);
    if (!x || x.archivedAt) return null;
    return { name: x.name, brand: await mailBrandOf(ctx, x.businessId ?? null) };
  },
});

export const mailEmailChanged = internalAction({
  args: { vendorId: v.id("vendors"), oldEmail: v.string(), newEmail: v.string(), at: v.number() },
  handler: async (ctx, { vendorId, oldEmail, newEmail, at }) => {
    const d = await ctx.runQuery(internal.vendors.emailChangeData, { vendorId });
    if (!d) return;
    await deliverOnce(ctx, `vendor-email-changed:${vendorId}:${at}`, "vendor_email_changed", oldEmail, vendorEmailChangedMail(d.brand, { name: d.name, newEmailMasked: maskEmail(newEmail) }), d.brand.replyTo, (d.brand.businessId ?? null) as Id<"businesses"> | null);
  },
});

export const mailInvite = internalAction({
  args: { vendorId: v.id("vendors"), at: v.number() },
  handler: async (ctx, { vendorId, at }) => {
    const d = await ctx.runQuery(internal.vendors.inviteData, { vendorId });
    if (!d) return;
    await deliverOnce(ctx, `vendor-invite:${vendorId}:${at}`, "vendor_invite", d.email, vendorInviteMail(d.brand, { name: d.name, email: d.email, hasAccount: d.hasAccount, vendorElsewhere: d.vendorElsewhere, roles: d.roles, businessId: d.businessId, until: d.until }), d.brand.replyTo, d.businessId);
  },
});

// ---------- Dec 17 (Heston): a vendor's picture (logo or photo) and About ----------
export const pictureUploadUrl = mutation({
  args: { vendorId: v.id("vendors") },
  handler: async (ctx, { vendorId }) => {
    await ownerBiz(ctx);
    if (!(await ctx.db.get(vendorId))) throw new ConvexError("That vendor isn't here.");
    return await ctx.storage.generateUploadUrl();
  },
});

/** After the browser uploads: a PNG, JPG, WebP or SVG up to 5 MB, this business's own fresh upload. A refused file is
 *  deleted and the reason returned (not thrown, so the delete isn't rolled back). The old picture is deleted. */
export const setPicture = mutation({
  args: { vendorId: v.id("vendors"), storageId: v.id("_storage") },
  handler: async (ctx, a) => {
    const b = await ownerBiz(ctx);
    const x = await ctx.db.get(a.vendorId);
    if (!x) throw new ConvexError("That vendor isn't here.");
    if (!(await claimUpload(ctx, a.storageId, b._id, "vendorPicture")).fresh) return { error: "The file didn't upload. Try again." };
    const meta = await ctx.db.system.get(a.storageId);
    const refuse = async (msg: string) => { await deleteFile(ctx, a.storageId, b._id); return { error: msg }; };
    if (!meta) return refuse("The file didn't upload. Try again.");
    if (meta.size > MAX_PICTURE_BYTES) return refuse(`That picture is ${Math.ceil(meta.size / 1024 / 1024)} MB. The limit is 5 MB.`);
    if (!PICTURE_TYPES.test(meta.contentType ?? "")) return refuse("A picture needs to be a PNG, JPG, WebP or SVG.");
    if (x.pictureFileId) await deleteFile(ctx, x.pictureFileId, b._id);
    await ctx.db.patch(x._id, { pictureFileId: a.storageId, updatedAt: Date.now() });
    return { error: null };
  },
});

export const removePicture = mutation({
  args: { vendorId: v.id("vendors") },
  handler: async (ctx, { vendorId }) => {
    const b = await ownerBiz(ctx);
    const x = await ctx.db.get(vendorId);
    if (!x) throw new ConvexError("That vendor isn't here.");
    if (x.pictureFileId) await deleteFile(ctx, x.pictureFileId, b._id);
    await ctx.db.patch(x._id, { pictureFileId: undefined, updatedAt: Date.now() });
    return null;
  },
});

/** The owner's description of the vendor, like a project's notes. Never shown to the vendor. */
export const setAbout = mutation({
  args: { vendorId: v.id("vendors"), blocks: noteBlocksV },
  handler: async (ctx, a) => {
    await ownerBiz(ctx);
    const x = await ctx.db.get(a.vendorId);
    if (!x) throw new ConvexError("That vendor isn't here.");
    await ctx.db.patch(x._id, { about: cleanBlocks(a.blocks), updatedAt: Date.now() });
    return null;
  },
});
