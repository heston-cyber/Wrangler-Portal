// Phase 3c step 2 (Nov 2) · bookings, the owner's side: Book a vendor (S5 · Phase 3c 732:3051), the Crew card on the
// project Overview (730:2326, D96), Vendors › Bookings (730:3942), the bookings on a vendor's page, and the expected
// costs in the project's Ledger (730:3160). Sending a booking emails the vendor (email 24, 735:5139); they accept or
// decline it in their vendor portal (step 4). Nothing here moves money (D92). Owner only.
import { refuseOverEmails } from "./lib/newLimits";
import { internalAction, internalQuery, mutation, query } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { queueCalendar } from "./calendar";
import { internal } from "./_generated/api";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { requireMe, requireAll, seesValue } from "./lib/access";
import { businessInScope } from "./lib/business";
import { ratesOf } from "./crm";
import { daysIn, isDate, todayCentral } from "./lib/bookings";
import { type BookingRow, label, order, rowOf } from "./lib/bookingRows";
import { mailBrandOf } from "./lib/mail";
import { bookingOfferMail, vendorBookingCancelledMail } from "./lib/mails";
import { deliverOnce } from "./invoiceReminders";
import { SITE } from "./lib/site";

const clip = (s: string | undefined, n: number) => (s ?? "").trim().slice(0, n);

async function ownerBiz(ctx: QueryCtx | MutationCtx) {
  const me = await requireAll(ctx, "production");
  const id = businessInScope(ctx);
  const b = id ? await ctx.db.get(id) : null;
  if (!b) throw new ConvexError("Not allowed.");
  return { b, me };
}

// ---------- reads ----------

/** 5e review M5 (Heston, Nov 6): without "See what a project is worth", a booking shows no rate or expected cost. */
export type ShownBooking = Omit<BookingRow, "rate" | "expectedCents"> & { rate: BookingRow["rate"] | null; expectedCents: number | null };
const shown = (row: BookingRow, value: boolean): ShownBooking => (value ? row : { ...row, rate: null, expectedCents: null });

/** What the Book a vendor dialog needs: your vendors, your projects, and Pricing's subcontractor costs. */
export const form = query({
  args: { projectId: v.optional(v.string()) },
  handler: async (ctx, { projectId }) => {
    const { b, me } = await ownerBiz(ctx);
    const value = seesValue(me);
    const r = await ratesOf(ctx, b);
    const vendors = (await ctx.db.query("vendors").collect()).filter((x) => !x.archivedAt).sort((a, c) => a.name.localeCompare(c.name))
      .map((x) => ({ _id: x._id, name: x.name, roles: x.roles, rates: value ? x.rates : [] }));
    const projects = (await ctx.db.query("projects").collect()).sort((a, c) => (c.updatedAt ?? c.createdAt) - (a.updatedAt ?? a.createdAt))
      .map((p) => ({ _id: p._id, label: label(p) }));
    const pid = projectId ? ctx.db.normalizeId("projects", projectId) : null;
    return {
      vendors, projects, project: pid ? projects.find((p) => p._id === pid) ?? null : null,
      rates: { costs: value ? r.costs : [], kinds: r.kinds, fullDayHours: r.fullDayHours },
    };
  },
});

export const list = query({
  args: {},
  handler: async (ctx) => {
    const value = seesValue((await ownerBiz(ctx)).me);
    const today = todayCentral();
    const out: BookingRow[] = [];
    for (const x of await ctx.db.query("vendorBookings").collect()) out.push(await rowOf(ctx, x, today));
    return out.sort(order).map((x) => shown(x, value));
  },
});

/** The Crew card (D96): everyone booked on this project, cancelled ones left out. */
export const forProject = query({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    const value = seesValue((await ownerBiz(ctx)).me);
    const id = ctx.db.normalizeId("projects", projectId);
    if (!id || !(await ctx.db.get(id))) return null;
    const today = todayCentral();
    const out: BookingRow[] = [];
    for (const x of await ctx.db.query("vendorBookings").withIndex("by_project", (q) => q.eq("projectId", id)).collect()) if (x.status !== "cancelled") out.push(await rowOf(ctx, x, today));
    return out.sort(order).map((x) => shown(x, value));
  },
});

export const forVendor = query({
  args: { vendorId: v.string() },
  handler: async (ctx, { vendorId }) => {
    const value = seesValue((await ownerBiz(ctx)).me);
    const id = ctx.db.normalizeId("vendors", vendorId);
    if (!id || !(await ctx.db.get(id))) return null;
    const today = todayCentral();
    const out: BookingRow[] = [];
    for (const x of await ctx.db.query("vendorBookings").withIndex("by_vendor", (q) => q.eq("vendorId", id)).collect()) out.push(await rowOf(ctx, x, today));
    return out.sort((a, c) => c.start.localeCompare(a.start) || c.offeredAt - a.offeredAt).map((x) => shown(x, value)); // newest work first
  },
});

export const get = query({
  args: { bookingId: v.string() },
  handler: async (ctx, { bookingId }) => {
    const value = seesValue((await ownerBiz(ctx)).me);
    const id = ctx.db.normalizeId("vendorBookings", bookingId);
    const x = id ? await ctx.db.get(id) : null;
    if (!x) return null;
    const vendor = await ctx.db.get(x.vendorId);
    // Phase 3c step 3: the newest briefing for this booking, to open from here.
    const brief = (await ctx.db.query("briefings").withIndex("by_booking", (q) => q.eq("bookingId", x._id)).collect()).sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
    return { ...shown(await rowOf(ctx, x, todayCentral()), value), vendorEmail: vendor?.email ?? null, suggestedCents: value ? x.suggestedCents ?? null : null, createdBy: x.createdBy ?? null,
      briefing: brief ? { _id: brief._id, sentAt: brief.sentAt ?? null, readAt: brief.readAt ?? null } : null };
  },
});

// ---------- writes ----------

export const create = mutation({
  args: {
    vendorId: v.id("vendors"), projectId: v.id("projects"), role: v.string(), start: v.string(), end: v.string(),
    cents: v.number(), unit: v.union(v.literal("day"), v.literal("hour")), hours: v.optional(v.number()),
    suggestedCents: v.optional(v.number()), location: v.optional(v.string()), note: v.optional(v.string()),
    shootId: v.optional(v.id("shoots")), // hierarchy 3c: booked for this shoot day (it joins the shoot's crew)
  },
  handler: async (ctx, a) => {
    const { me } = await ownerBiz(ctx);
    const vendor = await ctx.db.get(a.vendorId);
    if (!vendor || vendor.archivedAt) throw new ConvexError("That vendor isn't on your list.");
    if (!(await ctx.db.get(a.projectId))) throw new ConvexError("That project isn't here.");
    const role = clip(a.role, 40);
    if (!role) throw new ConvexError("Pick a role.");
    await refuseOverEmails(ctx, vendor.businessId); // MT4: an offer nobody hears of isn't one
    if (!isDate(a.start) || !isDate(a.end)) throw new ConvexError("Pick the dates.");
    if (a.end < a.start) throw new ConvexError("The last day is before the first.");
    if (daysIn(a.start, a.end) > 366) throw new ConvexError("A booking can be a year at most.");
    if (!(Number.isInteger(a.cents) && a.cents > 0 && a.cents <= 10_000_000)) throw new ConvexError("Add the agreed rate.");
    let hours: number | undefined;
    if (a.unit === "hour") {
      if (!(Number(a.hours) > 0 && Number(a.hours) <= 2000)) throw new ConvexError("Add the hours you expect.");
      hours = Math.round(a.hours! * 100) / 100;
    }
    const shoot = a.shootId ? await ctx.db.get(a.shootId) : null;
    if (a.shootId) {
      await requireAll(ctx, "shoots"); // 3c review L5: a shoot's crew is the Shoots switch's
      if (!shoot || shoot.status !== "scheduled") throw new ConvexError("That shoot isn't here any more.");
      if (!shoot.projectId) throw new ConvexError("Attach this shoot to a project first: crew are booked on a project.");
      if (shoot.projectId !== a.projectId) throw new ConvexError("That shoot is on another project.");
      if (shoot.date < a.start || shoot.date > a.end) throw new ConvexError("The booking's dates don't include the shoot day.");
    }
    const now = Date.now();
    const id = await ctx.db.insert("vendorBookings", {
      vendorId: a.vendorId, projectId: a.projectId, role, start: a.start, end: a.end, rate: { cents: a.cents, unit: a.unit },
      ...(hours ? { hours } : {}), ...(a.suggestedCents && a.suggestedCents > 0 ? { suggestedCents: Math.round(a.suggestedCents) } : {}),
      ...(clip(a.location, 160) ? { location: clip(a.location, 160) } : {}), ...(clip(a.note, 1000) ? { note: clip(a.note, 1000) } : {}),
      status: "offered", offeredAt: now, createdBy: me.name ?? me.email, ...(shoot ? { shootId: shoot._id } : {}), createdAt: now, updatedAt: now,
    });
    if (shoot) {
      // On the shoot's crew at once (as when the owner picks booked crew); its calendar event is updated quietly.
      await ctx.db.patch(shoot._id, { crew: [...shoot.crew, { name: vendor.name, role, vendorId: vendor._id, bookingId: id }], updatedAt: now, history: [...shoot.history, { at: now, text: `Booked ${vendor.name} (${role})` }] });
      if (shoot.calendar || shoot.calendarEvent) { await ctx.db.patch(shoot._id, { calAt: now }); await queueCalendar(ctx, shoot._id, "none"); }
    }
    await ctx.scheduler.runAfter(0, internal.bookings.mailOffer, { bookingId: id });
    return id;
  },
});

/** Take back an offer, or call off an accepted booking. Its expected cost leaves the Ledger. Nov 2: the vendor gets an
 *  email (Heston: email notifications for everything), unless it was never sent (cancelled before the offer went). */
export const cancel = mutation({
  args: { bookingId: v.id("vendorBookings") },
  handler: async (ctx, { bookingId }) => {
    await ownerBiz(ctx);
    const x = await ctx.db.get(bookingId);
    if (!x) throw new ConvexError("That booking isn't here.");
    if (x.status !== "offered" && x.status !== "accepted") throw new ConvexError(x.status === "declined" ? "They already declined it." : "It's already cancelled.");
    const now = Date.now();
    await ctx.db.patch(bookingId, { status: "cancelled", cancelledAt: now, updatedAt: now });
    if (x.reviewShareId) { const sh = await ctx.db.get(x.reviewShareId); if (sh && !sh.offAt) await ctx.db.patch(sh._id, { offAt: now }); } // a booked editor's Review access ends
    // Hierarchy 3c: a booking made for a shoot day comes off that shoot's crew.
    const sh = x.shootId ? await ctx.db.get(x.shootId) : null;
    if (sh && sh.crew.some((c) => c.bookingId === x._id)) {
      await ctx.db.patch(sh._id, { crew: sh.crew.filter((c) => c.bookingId !== x._id), updatedAt: now });
      if (sh.calendar || sh.calendarEvent) { await ctx.db.patch(sh._id, { calAt: now }); await queueCalendar(ctx, sh._id, "none"); }
    }
    await ctx.scheduler.runAfter(0, internal.bookings.mailCancelled, { bookingId, wasAccepted: x.status === "accepted" });
    return null;
  },
});

// ---------- email 24 ----------

export const mailData = internalQuery({
  args: { bookingId: v.id("vendorBookings") },
  handler: async (ctx, { bookingId }) => {
    const x = await ctx.db.get(bookingId);
    if (!x || x.status !== "offered") return null;
    const vendor = await ctx.db.get(x.vendorId);
    const p = await ctx.db.get(x.projectId);
    if (!vendor || !p) return null;
    return { x, vendor: { name: vendor.name, email: vendor.email }, project: p.name, brand: await mailBrandOf(ctx, x.businessId ?? null), link: `${SITE()}/vendor/bookings/${x._id}` };
  },
});

export const cancelData = internalQuery({
  args: { bookingId: v.id("vendorBookings") },
  handler: async (ctx, { bookingId }) => {
    const x = await ctx.db.get(bookingId);
    if (!x || x.status !== "cancelled") return null;
    const offered = await ctx.db.query("emailLog").withIndex("by_key", (q) => q.eq("key", `booking-offer:${bookingId}`)).unique();
    if (!offered?.resendId) return null; // the offer never reached them: nothing to take back by email
    const vendor = await ctx.db.get(x.vendorId);
    const p = await ctx.db.get(x.projectId);
    if (!vendor || !p) return null;
    return { x, vendor: { name: vendor.name, email: vendor.email }, project: p.name, brand: await mailBrandOf(ctx, x.businessId ?? null), link: `${SITE()}/vendor/bookings` };
  },
});
export const mailCancelled = internalAction({
  args: { bookingId: v.id("vendorBookings"), wasAccepted: v.boolean() },
  handler: async (ctx, { bookingId, wasAccepted }) => {
    const d = await ctx.runQuery(internal.bookings.cancelData, { bookingId });
    if (!d) return;
    await deliverOnce(ctx, `booking-cancelled:${bookingId}`, "booking_cancelled", d.vendor.email, vendorBookingCancelledMail(d.brand, {
      name: d.vendor.name, role: d.x.role, project: d.project, start: d.x.start, end: d.x.end, wasAccepted, link: d.link,
    }), d.brand.replyTo, d.x.businessId ?? null);
  },
});

export const mailOffer = internalAction({
  args: { bookingId: v.id("vendorBookings") },
  handler: async (ctx, { bookingId }) => {
    const d = await ctx.runQuery(internal.bookings.mailData, { bookingId });
    if (!d) return;
    await deliverOnce(ctx, `booking-offer:${bookingId}`, "booking_offer", d.vendor.email, bookingOfferMail(d.brand, {
      name: d.vendor.name, role: d.x.role, project: d.project, start: d.x.start, end: d.x.end, rateCents: d.x.rate.cents, unit: d.x.rate.unit,
      hours: d.x.hours ?? null, location: d.x.location ?? null, note: d.x.note ?? null, link: d.link,
    }), d.brand.replyTo, d.x.businessId ?? null);
  },
});
