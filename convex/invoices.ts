// Phase 2 Part B, step 2 (D45, D46): invoices, owner side. A draft lives only in the portal. Send is the owner's
// confirm (D46: nothing sends without it): the portal then makes the invoice in the business's own Stripe account
// (its connected account), gives it the business's next number (D52) and finalizes it. Stripe holds the money from
// then on; the Connect webhook keeps this copy in step. The client's page, Pay and the email: invoicePay.ts.
import { dropLinksOf } from "./lib/links";
import { audit } from "./lib/audit";
import { action, internalMutation, internalQuery, mutation, query } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { addressError, billingPostal, cleanAddress, cleanPhone } from "./lib/postal";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import { requireMe, requireAll } from "./lib/access";
import { belonging, grouped, recalling } from "./lib/together";
import { businessInScope } from "./lib/business";
import { invoicePrefix } from "./lib/invoiceNumber";
import { stripeCall, StripeError, type StripeResult } from "./lib/stripeApi";
import { clientDocs, openDelivery } from "./projects";
import { pageOf, totals as builderTotals } from "./lib/wsBuilder";
import { announceSent, payLink } from "./invoicePay";
import { keepItem, itemV, unchanged, type LibItem } from "./lib/libraryItems";
import { libKey, stillBillable } from "./products";
import { randomToken } from "./lib/hash";
import { nextReminder } from "./invoiceReminders";
import { crmProject } from "./crm";
import { storageDropped, storagePaid } from "./footage";
import { deliveryDropped, deliveryPaid } from "./delivery";

const DAY = 86_400_000;
const MIN_CENTS = 50; // Stripe's smallest card charge in USD
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const label = (p: { name: string; jobNumber?: string }) => (p.jobNumber ? `${p.jobNumber} ${p.name}` : p.name);

function ownBusiness(ctx: unknown): Id<"businesses"> {
  const id = businessInScope(ctx);
  if (!id) throw new ConvexError("Not allowed.");
  return id;
}

/** Subtotal, discount, tax and total, in cents. Tax applies after the discount. */
export function totals(i: { lines: Array<{ qty: number; unitCents: number }>; discountCents?: number; taxPercent?: number }) {
  const subtotal = i.lines.reduce((s, l) => s + Math.round(l.qty * l.unitCents), 0);
  const discount = Math.min(Math.max(0, i.discountCents ?? 0), subtotal);
  // Stripe works tax out on each line (the discount is its own negative line) and rounds each, so the portal does too.
  // Nov 21 (review): in whole numbers, not floating point (7.25% of $30.00 is 217.5 cents, which floats read as 217.4999…);
  // a half cent rounds away from zero, on the discount line too. Checked against Stripe in test mode.
  const milli = Math.round(Math.max(0, i.taxPercent ?? 0) * 1000);
  const taxOf = (cents: number) => Math.floor((cents * milli + 50_000) / 100_000);
  const tax = milli ? i.lines.reduce((t, l) => t + taxOf(Math.round(l.qty * l.unitCents)), 0) - (discount ? taxOf(discount) : 0) : 0;
  return { subtotal, discount, tax, total: subtotal - discount + tax };
}

/** What the lists and chips show: Draft, Due, Overdue, Partly paid, Processing, Payment failed, Paid, Void… */
export function displayStatus(i: Doc<"invoices">, now = Date.now()) {
  if (i.status === "draft") return "draft" as const;
  if (i.status === "sending") return "sending" as const;
  if (i.status === "paid") return "paid" as const;
  if (i.status === "void") return "void" as const;
  if (i.status === "uncollectible") return "uncollectible" as const;
  if (i.processing) return "processing" as const;
  if (i.lastFailure && (!i.paidAt || i.lastFailure.at > i.paidAt)) return "failed" as const;
  if (i.amountPaidCents > 0) return "partly_paid" as const;
  return new Date(`${i.dueDate}T23:59:59`).getTime() < now ? ("overdue" as const) : ("due" as const);
}

async function rowOf(ctx: QueryCtx, i: Doc<"invoices">) {
  const client = i.clientId ? await ctx.db.get(i.clientId) : null;
  const project = i.projectId ? await ctx.db.get(i.projectId) : null;
  return {
    _id: i._id, kind: i.kind, title: i.title, number: i.number ?? i.stripe?.number ?? null, status: displayStatus(i),
    client: client ? { _id: client._id, name: client.name } : null, project: project ? { _id: project._id, label: label(project) } : null,
    billTo: i.billTo, dueDate: i.dueDate, totalCents: i.totalCents, amountPaidCents: i.amountPaidCents, amountRemainingCents: i.amountRemainingCents,
    sentAt: i.sentAt ?? null, issuedAt: i.issuedAt ?? i.sentAt ?? null, viewedAt: i.viewedAt ?? null, paidAt: i.paidAt ?? null, createdAt: i.createdAt, updatedAt: i.updatedAt,
    lastFailure: i.lastFailure ?? null, sendError: i.sendError ?? null, notEmailed: !!i.quiet, pendingMode: i.status === "sending" ? (i.pending?.mode ?? "email") : null,
  };
}

// ---------- reading ----------

/** Payments › Invoices: every invoice in the business, newest first. */
export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "payments");
    const rows = await ctx.db.query("invoices").withIndex("by_updated").order("desc").take(500);
    return Promise.all(rows.map((i) => rowOf(ctx, i)));
  },
});

/** Payments › Overview (frames 281:8360 …): the four numbers, what needs the owner, paid totals and recent activity.
 *  Amounts are what Stripe reported (the portal's copy); refunds are taken off what was paid. */
export const overview = query({
  args: { tzOffsetMin: v.optional(v.number()) },
  handler: async (ctx, { tzOffsetMin = 0 }) => {
    await requireAll(ctx, "payments");
    return overviewData(ctx, tzOffsetMin);
  },
});

/** The numbers behind Payments › Overview (also the Dashboard's Money this month). The caller has checked who's asking. */
export async function overviewData(ctx: QueryCtx, tzOffsetMin = 0) {
  {
    const biz = await ctx.db.get(ownBusiness(ctx));
    const all = await ctx.db.query("invoices").withIndex("by_updated").order("desc").take(1000);
    const now = Date.now();
    // Month and year boundaries in the owner's own time zone (the page passes its offset).
    const local = new Date(now - tzOffsetMin * 60_000);
    const startOf = (y: number, m: number) => Date.UTC(y, m, 1) + tzOffsetMin * 60_000;
    const thisMonth = startOf(local.getUTCFullYear(), local.getUTCMonth());
    const lastMonth = startOf(local.getUTCFullYear(), local.getUTCMonth() - 1);
    const thisYear = startOf(local.getUTCFullYear(), 0);
    const sum = { due: 0, dueN: 0, overdue: 0, overdueN: 0, way: 0, wayN: 0, month: 0, year: 0, last: 0 };
    const needs: Array<{ _id: string; kind: "draft" | "failed"; title: string; client: string | null; at: number; cents: number; detail: string }> = [];
    const activity: Array<{ invoiceId: string; kind: string; at: number; title: string; meta: string }> = [];
    const by = (await recalling(ctx, ["clients"], all.length)).db; // MT2: a long list reads the clients once
    const nameOf = async (i: Doc<"invoices">) => (i.clientId ? (await by.get(i.clientId))?.name ?? null : i.billTo.company ?? i.billTo.name ?? null);
    const usd = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    for (const i of all) {
      const st = displayStatus(i, now);
      const client = await nameOf(i);
      if (st === "due" || st === "partly_paid" || st === "failed") { sum.due += i.amountRemainingCents; sum.dueN++; }
      if (st === "overdue") { sum.overdue += i.amountRemainingCents; sum.overdueN++; }
      if (st === "processing") { sum.way += (i.payments ?? []).filter((p) => p.status === "processing").reduce((t, p) => t + p.cents, 0) || i.amountRemainingCents; sum.wayN++; }
      // Paid: each payment on the day it was paid, less what was refunded; an invoice paid before the portal kept
      // payments counts its amount paid on the day it was paid.
      const paid: Array<{ at: number; cents: number; method: string; refundedCents?: number }> = [...(i.payments ?? []).filter((p) => p.status === "paid"), ...(outsidePayment(i) ? [outsidePayment(i)!] : [])]; // Dec 9: and one recorded outside Stripe
      const parts = paid.length ? paid.map((p) => ({ at: p.at, cents: p.cents - (p.refundedCents ?? 0) })) : i.amountPaidCents > 0 ? [{ at: i.paidAt ?? i.updatedAt, cents: i.amountPaidCents - (i.refundedCents ?? 0) }] : [];
      for (const p of parts) {
        if (p.at >= thisMonth) sum.month += p.cents;
        if (p.at >= thisYear) sum.year += p.cents;
        if (p.at >= lastMonth && p.at < thisMonth) sum.last += p.cents;
      }
      if (st === "draft") needs.push({ _id: i._id, kind: "draft", title: i.title, client, at: i.createdAt, cents: i.totalCents, detail: "Draft" });
      if (st === "failed") needs.push({ _id: i._id, kind: "failed", title: i.title, client, at: i.lastFailure?.at ?? i.updatedAt, cents: i.amountRemainingCents, detail: /declin/i.test(i.lastFailure?.message ?? "") ? "Card declined" : "Payment failed" });
      const number = i.number ?? i.stripe?.number ?? "";
      for (const h of i.history) {
        const meta = (extra?: string | null) => [client, number || null, extra ?? null].filter(Boolean).join(" · ");
        if (h.kind === "paid" || h.kind === "part_paid") {
          const p = [...paid].reverse().find((x) => Math.abs(x.at - h.at) < 3 * 86_400_000);
          activity.push({ invoiceId: i._id, kind: "paid", at: h.at, title: `Payment received · ${usd(p?.cents ?? (h.kind === "paid" ? i.totalCents : i.amountPaidCents))}`, meta: meta(p?.method) });
        } else if (h.kind === "viewed") activity.push({ invoiceId: i._id, kind: "viewed", at: h.at, title: "Invoice viewed", meta: meta() });
        else if (h.kind === "sent") activity.push({ invoiceId: i._id, kind: "sent", at: h.at, title: "Invoice sent", meta: meta() });
        else if (h.kind === "processing") activity.push({ invoiceId: i._id, kind: "processing", at: h.at, title: "Bank payment started", meta: meta() });
        else if (h.kind === "failed") activity.push({ invoiceId: i._id, kind: "failed", at: h.at, title: "Payment failed", meta: meta() });
        else if (h.kind === "refunded") activity.push({ invoiceId: i._id, kind: "refunded", at: h.at, title: h.detail ?? "Refunded", meta: meta() });
      }
    }
    // Dec 9 (review, Low 1): invoices recorded from outside the portal count on the day they were paid here too, so
    // Overview, the Dashboard and Reports agree.
    for (const r of await ctx.db.query("pastInvoices").collect()) {
      if (!r.paidOn || r.paidCents <= 0) continue;
      const at = Date.parse(`${r.paidOn}T12:00:00-06:00`);
      if (at >= thisMonth) sum.month += r.paidCents;
      if (at >= thisYear) sum.year += r.paidCents;
      if (at >= lastMonth && at < thisMonth) sum.last += r.paidCents;
    }
    activity.sort((a, b) => b.at - a.at);
    needs.sort((a, b) => (a.kind === b.kind ? b.at - a.at : a.kind === "draft" ? -1 : 1));
    return {
      stripe: biz?.stripe ? biz.stripe.status : null, invoices: all.length,
      due: { cents: sum.due, n: sum.dueN }, overdue: { cents: sum.overdue, n: sum.overdueN }, onItsWay: { cents: sum.way, n: sum.wayN },
      paid: { month: sum.month, year: sum.year, lastMonth: sum.last },
      needs: needs.slice(0, 8), activity: activity.slice(0, 6),
    };
  }
}

/** A project's Invoices tab. */
export const forProject = query({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    await requireAll(ctx, "payments");
    const id = ctx.db.normalizeId("projects", projectId);
    if (!id) return [];
    const rows = await ctx.db.query("invoices").withIndex("by_project", (q) => q.eq("projectId", id)).collect();
    return Promise.all(rows.sort((a, b) => a.createdAt - b.createdAt).map((i) => rowOf(ctx, i)));
  },
});

/** One invoice, with everything its page and the live preview need. */
export const get = query({
  args: { invoiceId: v.string() },
  handler: async (ctx, { invoiceId }) => {
    await requireAll(ctx, "payments");
    const id = ctx.db.normalizeId("invoices", invoiceId);
    const i = id ? await ctx.db.get(id) : null;
    if (!i) return null;
    const biz = await ctx.db.get(ownBusiness(ctx));
    return {
      ...(await rowOf(ctx, i)),
      lines: i.lines, discountCents: i.discountCents ?? 0, taxPercent: i.taxPercent ?? 0, memo: i.memo ?? "", totals: totals(i),
      clientId: i.clientId ?? null, projectId: i.projectId ?? null, history: i.history, refundedCents: i.refundedCents ?? 0, disputed: i.disputed ?? null,
      stripe: i.stripe ? { invoiceId: i.stripe.invoiceId, hostedUrl: i.stripe.hostedUrl ?? null, pdfUrl: i.stripe.pdfUrl ?? null, livemode: i.stripe.livemode } : null,
      business: biz ? {
        name: biz.name, legalName: biz.legalName ?? null, prefix: invoicePrefix(biz.name), email: biz.replyTo ?? null, address: biz.address ?? null, phone: biz.phone ?? null, privacyUrl: biz.privacyUrl ?? null,
        logoUrl: biz.logoFileId ? await ctx.storage.getUrl(biz.logoFileId) : null, logoLightUrl: biz.logoLightFileId ? await ctx.storage.getUrl(biz.logoLightFileId) : null,
        // Nov 21: printed on the invoice and receipt. A made invoice keeps the EIN it was made with (as Stripe's does); a
        // draft shows today's, as it would go out.
        ein: i.ein ?? (i.status === "draft" || i.status === "sending" ? biz.taxId?.value ?? null : null),
      } : null,
      payToken: i.payToken ?? null, payments: shownPayments(i),
      // Dec 9: paid outside Stripe (who recorded it and a note are the owner's side only).
      paidOutside: i.paidOutside ? { method: i.paidOutside.method, label: OUTSIDE_LABEL[i.paidOutside.method], paidOn: i.paidOutside.paidOn, cents: i.paidOutside.cents, note: i.paidOutside.note ?? null, by: i.paidOutside.by, pending: !!i.paidOutside.pending, at: i.paidOutside.at } : null,
      // Step 4: "Last reminder: … · next: … (automatic)" under the actions.
      reminders: {
        last: (i.reminders ?? []).length ? Math.max(...(i.reminders ?? []).map((r) => r.at)) : null,
        next: biz?.stripe?.status === "connected" && i.payToken ? nextReminder(i, biz.reminders)?.at ?? null : null,
        auto: !!biz?.reminders?.on,
        canSend: i.status === "open" && !i.processing && i.amountRemainingCents > 0 && !i.quiet, // D-h: Email it first
      },
    };
  },
});

/** The New invoice form: clients with their people and projects, and whether Stripe is ready. */
export const options = query({
  args: {},
  handler: async (ctx) => {
    await requireAll(ctx, "payments");
    const biz = await ctx.db.get(ownBusiness(ctx));
    const clients = await ctx.db.query("clients").collect();
    const projectsOf = grouped(await ctx.db.query("projects").collect(), (p) => p.clientId);
    const peopleOf = await belonging(ctx, "clientPeople", "by_client", "clientId", clients.length); // MT2
    const out = [];
    for (const c of clients.sort((a, b) => a.name.localeCompare(b.name))) {
      const people = (await peopleOf(c._id)).filter((p) => !p.removedAt);
      out.push({
        _id: c._id, name: c.name,
        // Dec 9: the client's billing details, to start a draft's bill-to from (changeable per invoice).
        billing: { name: c.billing?.name ?? null, email: c.billing?.email ?? null, address: c.billing?.address ?? null, phone: c.billing?.phone ?? null },
        people: people.map((p) => ({ name: p.name ?? p.email, email: p.email, role: p.role })),
        projects: (projectsOf.get(c._id) ?? []).sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt)).map((p) => ({ _id: p._id, label: label(p) })),
      });
    }
    return {
      clients: out,
      business: biz ? { name: biz.name, legalName: biz.legalName ?? null, prefix: invoicePrefix(biz.name), logoUrl: biz.logoFileId ? await ctx.storage.getUrl(biz.logoFileId) : null, ein: biz.taxId?.value ?? null } : null,
      nextNumber: biz ? `${invoicePrefix(biz.name)}-${String(((await ctx.db.query("counters").withIndex("by_key", (q) => q.eq("key", "invoiceSeq")).first())?.value ?? 0) + 1).padStart(4, "0")}` : null,
      stripeReady: biz?.stripe?.status === "connected",
    };
  },
});

// ---------- drafts ----------

const lineArg = v.object({ id: v.string(), description: v.string(), qty: v.number(), unitCents: v.number(), item: itemV });
const draftArgs = {
  clientId: v.optional(v.string()), projectId: v.optional(v.string()),
  kind: v.union(v.literal("deposit"), v.literal("final"), v.literal("other")), title: v.string(),
  billTo: v.object({ name: v.string(), email: v.string(), company: v.optional(v.string()), address: v.optional(v.string()), phone: v.optional(v.string()) }),
  lines: v.array(lineArg), discountCents: v.optional(v.number()), taxPercent: v.optional(v.number()),
  dueDate: v.string(), memo: v.optional(v.string()),
};

function cleanDraft(a: { title: string; billTo: { name: string; email: string; company?: string; address?: string; phone?: string }; lines: Array<{ id: string; description: string; qty: number; unitCents: number; item?: LibItem }>; discountCents?: number; taxPercent?: number; dueDate: string; memo?: string }) {
  const lines = a.lines.slice(0, 50).map((l) => ({
    id: l.id.slice(0, 40) || Math.random().toString(36).slice(2, 10),
    description: l.description.trim().slice(0, 300),
    qty: Math.max(0, Math.min(10_000, Math.round(l.qty * 100) / 100)),
    unitCents: Math.max(0, Math.min(100_000_000, Math.round(l.unitCents))),
    ...(l.item ? { item: l.item } : {}),
  }));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.dueDate)) throw new ConvexError("Pick a due date.");
  const tooLong = addressError(a.billTo.address);
  if (tooLong) throw new ConvexError(tooLong.replace("the address", "the billing address"));
  return {
    title: a.title.trim().slice(0, 120) || "Invoice",
    billTo: { name: a.billTo.name.trim().slice(0, 120), email: a.billTo.email.trim().toLowerCase().slice(0, 200), ...(a.billTo.company ? { company: a.billTo.company.trim().slice(0, 120) } : {}),
      ...(cleanAddress(a.billTo.address) ? { address: cleanAddress(a.billTo.address) } : {}), ...(cleanPhone(a.billTo.phone) ? { phone: cleanPhone(a.billTo.phone) } : {}) },
    lines,
    discountCents: a.discountCents ? Math.max(0, Math.round(a.discountCents)) : undefined,
    taxPercent: a.taxPercent ? Math.max(0, Math.min(30, Math.round(a.taxPercent * 1000) / 1000)) : undefined,
    dueDate: a.dueDate,
    memo: a.memo?.trim().slice(0, 1000) || undefined,
  };
}

/** Save draft: makes or updates a draft. Only drafts change; once sent, Stripe holds it. */
export const saveDraft = mutation({
  args: { invoiceId: v.optional(v.string()), ...draftArgs },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "payments");
    const clientId = a.clientId ? ctx.db.normalizeId("clients", a.clientId) : null;
    const projectId = a.projectId ? ctx.db.normalizeId("projects", a.projectId) : null;
    if (a.clientId && !(clientId && (await ctx.db.get(clientId)))) throw new ConvexError("That client isn't here.");
    if (a.projectId && !(projectId && (await ctx.db.get(projectId)))) throw new ConvexError("That project isn't here.");
    // Nov 21: a library line keeps its product only when the product is this business's (checked here, not trusted).
    const d = cleanDraft({ ...a, lines: await Promise.all(a.lines.map(async (l) => ({ ...l, item: await keepItem(ctx, l.item) }))) });
    const t = totals(d);
    const now = Date.now();
    const fields = { ...d, kind: a.kind, clientId: clientId ?? undefined, projectId: projectId ?? undefined, totalCents: t.total, amountRemainingCents: t.total, updatedAt: now };
    if (a.invoiceId) {
      const id = ctx.db.normalizeId("invoices", a.invoiceId);
      const i = id ? await ctx.db.get(id) : null;
      if (!i) throw new ConvexError("That invoice isn't here.");
      if (i.status !== "draft") throw new ConvexError("Only drafts can change. This one has been sent.");
      await ctx.db.patch(i._id, { ...fields, sendError: undefined });
      return i._id;
    }
    return await ctx.db.insert("invoices", {
      ...fields, status: "draft", amountPaidCents: 0, createdAt: now, createdBy: me.name ?? me.email,
      history: [{ kind: "created", at: now, by: me.name ?? me.email }],
    });
  },
});

export const deleteDraft = mutation({
  args: { invoiceId: v.string() },
  handler: async (ctx, { invoiceId }) => {
    await requireAll(ctx, "payments");
    const id = ctx.db.normalizeId("invoices", invoiceId);
    const i = id ? await ctx.db.get(id) : null;
    if (!i) return null;
    if (i.status !== "draft") throw new ConvexError("Only a draft can be deleted. Void a sent invoice instead.");
    if (i.storageId) await storageDropped(ctx, i, "deleted"); // Phase 5: a storage draft deleted goes back to not kept
    if (i.deliveryId) await deliveryDropped(ctx, i); // Q6
    await dropLinksOf(ctx, "invoice", i._id); // D248: its links go with it
    await ctx.db.delete(i._id);
    return null;
  },
});

// ---------- sending (D46: the owner's confirm) ----------

/** Checks a draft can go out, marks it as sending (so a double press can't send twice) and gives it its number. */
export const STUCK_MS = 15 * 60_000;

export const claimForSend = internalMutation({
  args: { invoiceId: v.id("invoices"), mode: v.optional(v.union(v.literal("email"), v.literal("quiet"))) },
  handler: async (ctx, { invoiceId, mode }) => {
    const me = await requireAll(ctx, "payments");
    const i = await ctx.db.get(invoiceId);
    if (!i) throw new ConvexError("That invoice isn't here.");
    // A send that stopped partway can be tried again; send() then checks what's in Stripe. Review 2 #1 (Nov 21): after
    // 15 minutes, longer than a send can still be running (an action stops at 10, each Stripe call at 30 seconds).
    const stuck = i.status === "sending" && Date.now() - i.updatedAt > STUCK_MS;
    if (i.status !== "draft" && !stuck) throw new ConvexError(i.status === "sending" ? "It's already being sent." : i.quiet ? "This invoice was already made. Email it from its page." : "This invoice has already been sent.");
    // C-197: one that stopped partway may already be out in Stripe, so only the owner finishes it (and Claude's tries never restart its 15 minutes).
    if (stuck && (ctx as { viaClaude?: boolean }).viaClaude) throw new ConvexError("This invoice stopped partway through being made. The owner finishes it on its page.");
    const biz = await ctx.db.get(ownBusiness(ctx));
    if (!biz?.stripe || biz.stripe.status !== "connected") throw new ConvexError("Connect Stripe first (Settings › Payments).");
    if (!i.lines.length || i.lines.some((l) => !l.description)) throw new ConvexError("Every line needs a description.");
    if (!EMAIL.test(i.billTo.email)) throw new ConvexError("The bill-to email doesn't look right.");
    const t = totals(i);
    if (t.total < MIN_CENTS) throw new ConvexError("The total must be at least $0.50.");
    if (dueMoment(i.dueDate) < Date.now() + 10 * 60_000) throw new ConvexError("The due date has passed. Pick a later one.");
    // D52: the business's next number, kept if a send fails and is tried again.
    let number = i.number;
    if (!number) {
      const key = "invoiceSeq";
      const row = await ctx.db.query("counters").withIndex("by_key", (q) => q.eq("key", key)).first();
      const next = (row?.value ?? 0) + 1;
      if (row) await ctx.db.patch(row._id, { value: next }); else await ctx.db.insert("counters", { key, value: next });
      number = `${invoicePrefix(biz.name)}-${String(next).padStart(4, "0")}`;
    }
    const attempt = (i.sendAttempt ?? 0) + 1;
    await ctx.db.patch(i._id, { status: "sending", number, totalCents: t.total, amountRemainingCents: t.total, sendError: undefined, sendAttempt: attempt, pending: { ...(i.pending ?? {}), mode: mode ?? i.pending?.mode ?? "email" }, updatedAt: Date.now() });
    const earlier = (await ctx.db.query("invoices").withIndex("by_bill_email", (q) => q.eq("billTo.email", i.billTo.email)).collect()).find((x) => x.stripe?.accountId === biz.stripe!.accountId && x.stripe?.customerId);
    return { invoice: { ...i, number }, totals: t, accountId: biz.stripe.accountId, customerId: i.pending?.customerId ?? earlier?.stripe?.customerId ?? null, pending: i.pending ?? null, attempt, by: me.name ?? me.email, business: biz.name, claude: !!(ctx as { viaClaude?: boolean }).viaClaude };
  },
});

export const recordSent = internalMutation({
  args: { invoiceId: v.id("invoices"), attempt: v.optional(v.number()), stripe: v.any(), by: v.string(), email: v.optional(v.boolean()) },
  handler: async (ctx, { invoiceId, attempt, stripe, by, email }) => {
    const i = await ctx.db.get(invoiceId);
    if (!i) return;
    const s = stripe as { accountId: string; customerId: string; invoice: StripeResult };
    const now = Date.now();
    // Review 2 #2 (Nov 21): recorded once. Already recorded (the same Stripe invoice) is a no-op; anything else that isn't
    // this attempt's send (a stale attempt, or a different Stripe invoice) is never written over the invoice: it's flagged.
    if (i.status !== "sending" || stale(i, attempt)) {
      if (i.stripe?.invoiceId === s.invoice.id) return;
      await ctx.db.patch(invoiceId, { sendError: `Stripe also holds ${s.invoice.number ?? s.invoice.id} for this invoice. Check it in Stripe and void the extra one.`.slice(0, 300), history: [...i.history, { kind: "flagged", at: now, detail: `A second Stripe invoice (${s.invoice.id}) was found; it wasn't recorded` }].slice(-60), updatedAt: now });
      return;
    }
    // Review 2 #3: Stripe's status as applyStripeInvoice reads it (paid, uncollectible), not everything-else-is-open.
    const held = (s.invoice.status === "paid" || s.invoice.status === "uncollectible" ? s.invoice.status : "open") as "paid" | "uncollectible" | "open";
    if (email === false && held === "paid" && (ctx as { viaClaude?: boolean }).viaClaude) throw new ConvexError("Stripe says this invoice is already paid. The owner finishes it on its page.");
    if (email === false) {
      // Create without emailing: open and payable from its link, nothing announced, no sentAt (reminders count from Email it).
      await audit(ctx, { kind: "sent", text: `made invoice ${s.invoice.number ?? i.number ?? i.title} in Stripe without emailing it`, where: "Payments › Invoices", link: `/payments/invoices/${invoiceId}`, businessId: i.businessId });
      await ctx.db.patch(invoiceId, {
        status: held, quiet: true, payToken: i.payToken ?? randomToken(18),
        stripe: { accountId: s.accountId, invoiceId: s.invoice.id, customerId: s.customerId, number: s.invoice.number ?? i.number, hostedUrl: s.invoice.hosted_invoice_url ?? undefined, pdfUrl: s.invoice.invoice_pdf ?? undefined, livemode: !!s.invoice.livemode },
        totalCents: Number(s.invoice.total ?? i.totalCents), amountPaidCents: Number(s.invoice.amount_paid ?? 0), amountRemainingCents: Number(s.invoice.amount_remaining ?? s.invoice.total ?? i.totalCents),
        ...(s.invoice.status === "paid" && !i.paidAt ? { paidAt: stripePaidAt(s.invoice, now) } : {}),
        issuedAt: i.issuedAt ?? now, ein: i.ein ?? (await einNow(ctx, i)), updatedAt: now, history: [...i.history, { kind: "created", at: now, by, detail: "in Stripe, not emailed" }],
      });
      const made = await ctx.db.get(invoiceId);
      if (made?.status === "paid") await paidAtSend(ctx, made);
      return;
    }
    await audit(ctx, { kind: "sent", text: `sent invoice ${s.invoice.number ?? i.number ?? i.title}`, where: "Payments › Invoices", link: `/payments/invoices/${invoiceId}`, businessId: i.businessId });
    await ctx.db.patch(invoiceId, {
      status: held,
      stripe: { accountId: s.accountId, invoiceId: s.invoice.id, customerId: s.customerId, number: s.invoice.number ?? i.number, hostedUrl: s.invoice.hosted_invoice_url ?? undefined, pdfUrl: s.invoice.invoice_pdf ?? undefined, livemode: !!s.invoice.livemode },
      totalCents: Number(s.invoice.total ?? i.totalCents), amountPaidCents: Number(s.invoice.amount_paid ?? 0), amountRemainingCents: Number(s.invoice.amount_remaining ?? s.invoice.total ?? i.totalCents),
      // Review L7: paid at send (a credit balance covered it): Stripe's paid time, as the webhook records it.
      ...(s.invoice.status === "paid" && !i.paidAt ? { paidAt: stripePaidAt(s.invoice, now) } : {}),
      sentAt: now, issuedAt: i.issuedAt ?? now, ein: i.ein ?? (await einNow(ctx, i)), updatedAt: now,
      history: [...i.history, { kind: "sent", at: now, by, detail: i.billTo.email }],
    });
    // Step 3: the client's link, their Inbox item and the invoice email (08).
    const sent = await ctx.db.get(invoiceId);
    if (sent && sent.status === "open") await announceSent(ctx, sent);
    // Phase 5 (review L5): paid at send (a credit balance covered it): the webhook will see it already paid and skip, so
    // what being paid does happens here (storage year, delivery, final files, pipeline card).
    if (sent?.status === "paid") await paidAtSend(ctx, sent);
  },
});

async function paidAtSend(ctx: MutationCtx, i: Doc<"invoices">) {
  await ctx.db.patch(i._id, { history: [...i.history, { kind: "paid", at: Date.now(), detail: "Paid in full (a credit balance covered it)" }].slice(-60) });
  await audit(ctx, { kind: "paid", text: `paid invoice ${i.stripe?.number ?? i.number ?? i.title} (a credit balance covered it)`, where: "Payments › Invoices", link: `/payments/invoices/${i._id}`, by: { name: i.billTo?.name || "A client", role: "Client" }, businessId: i.businessId });
  await whenNewlyPaid(ctx, (await ctx.db.get(i._id))!);
}

/** What a send has made in Stripe so far (so a failure can clean up and a retry can pick up). */
export const recordPending = internalMutation({
  args: { invoiceId: v.id("invoices"), attempt: v.optional(v.number()), pending: v.object({ customerId: v.optional(v.string()), draftId: v.optional(v.string()), taxRateId: v.optional(v.string()) }) },
  handler: async (ctx, { invoiceId, attempt, pending }) => {
    const i = await ctx.db.get(invoiceId);
    if (i && !stale(i, attempt)) await ctx.db.patch(invoiceId, { pending: { ...(i.pending ?? {}), ...pending }, updatedAt: Date.now() });
    return null;
  },
});

/** Stripe couldn't tell us whether the send went through: it stays "sending" with the Stripe invoice remembered, so
 *  Finish sending (after 15 minutes) checks Stripe and picks it up instead of starting again. */
export const recordSendUnsure = internalMutation({
  args: { invoiceId: v.id("invoices"), attempt: v.optional(v.number()), message: v.string() },
  handler: async (ctx, { invoiceId, attempt, message }) => {
    const i = await ctx.db.get(invoiceId);
    if (i?.status === "sending" && !stale(i, attempt)) await ctx.db.patch(invoiceId, { sendError: message.slice(0, 300), updatedAt: Date.now() });
  },
});

/** Review P-b (Nov 21): Finish sending, for an invoice stuck in "sending" (the site's editor can't, it only saves drafts).
 *  Carries on the way it was started: emailed, or made without emailing. */
export const finishSend = action({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }): Promise<{ number: string; emailed: boolean }> => {
    const mode = await ctx.runQuery(internal.invoices.sendingMode, { invoiceId });
    const r = await finalize(ctx, invoiceId, mode !== "quiet");
    return { ...r, emailed: mode !== "quiet" };
  },
});

export const sendingMode = internalQuery({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }) => {
    await requireAll(ctx, "payments");
    const i = await ctx.db.get(invoiceId);
    if (!i) throw new ConvexError("That invoice isn't here.");
    if (i.status !== "sending") throw new ConvexError("It isn't partway through sending.");
    return i.pending?.mode ?? "email";
  },
});

/** Review 3 #4: the next number, for a send rebuilt after its Stripe invoice was voided (that one keeps the old number). */
export const renumberForSend = internalMutation({
  args: { invoiceId: v.id("invoices"), attempt: v.number(), was: v.string() },
  handler: async (ctx, { invoiceId, attempt, was }): Promise<string> => {
    const i = await ctx.db.get(invoiceId);
    if (!i || i.status !== "sending" || stale(i, attempt)) throw new ConvexError("This send was taken over by a newer one.");
    const biz = await ctx.db.get(ownBusiness(ctx));
    const row = await ctx.db.query("counters").withIndex("by_key", (q) => q.eq("key", "invoiceSeq")).first();
    const next = (row?.value ?? 0) + 1;
    if (row) await ctx.db.patch(row._id, { value: next }); else await ctx.db.insert("counters", { key: "invoiceSeq", value: next });
    const number = `${invoicePrefix(biz?.name ?? "")}-${String(next).padStart(4, "0")}`;
    // Review 3b: forget the voided Stripe invoice in the same write, so a run that stops here doesn't renumber twice.
    await ctx.db.patch(invoiceId, { number, pending: { ...(i.pending ?? {}), draftId: undefined }, history: [...i.history, { kind: "renumbered", at: Date.now(), detail: `${was} was voided in Stripe, so this one is ${number}` }].slice(-60), updatedAt: Date.now() });
    return number;
  },
});

export const recordSendFailed = internalMutation({
  args: { invoiceId: v.id("invoices"), attempt: v.optional(v.number()), message: v.string() },
  handler: async (ctx, { invoiceId, attempt, message }) => {
    const i = await ctx.db.get(invoiceId);
    if (i?.status === "sending" && !stale(i, attempt)) await ctx.db.patch(invoiceId, { status: "draft", sendError: message.slice(0, 300), pending: i.pending?.customerId ? { customerId: i.pending.customerId } : undefined, updatedAt: Date.now() });
  },
});

/** Send (after the owner confirms in the dialog): makes the invoice in the business's Stripe account and finalizes it.
 *  Stripe's own emails stay off: the portal sends its own (email 08, from recordSent). */
export const send = action({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }): Promise<{ number: string }> => finalize(ctx, invoiceId, true),
});

/** Nov 21 (Heston): "Create without emailing". The same invoice in Stripe, finalized and payable, with its number and
 *  its pay link (returned), but nothing goes to anyone: no email, no Inbox item, not on the client's portal, no
 *  reminders (D-g, D-h). Email it (below) sends it later. */
export const create = action({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }): Promise<{ number: string; link: string }> => {
    const r = await finalize(ctx, invoiceId, false);
    const link = await ctx.runQuery(internal.invoices.payLinkOf, { invoiceId });
    return { ...r, link: link ?? "" };
  },
});

export const payLinkOf = internalQuery({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }) => {
    const i = await ctx.db.get(invoiceId);
    return i?.payToken ? payLink(i.payToken) : null;
  },
});

/** Email it: the invoice made without emailing goes out now, as Send would have sent it (the email, the Inbox item,
 *  the client's portal, and the reminders from now). Once: a second press is refused. */
export const emailIt = mutation({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }) => {
    const me = await requireAll(ctx, "payments");
    const i = await ctx.db.get(invoiceId);
    if (!i) throw new ConvexError("That invoice isn't here.");
    if (!i.quiet) throw new ConvexError(i.status === "draft" || i.status === "sending" ? "Send the invoice first." : "This invoice was already emailed.");
    if (i.status !== "open") throw new ConvexError(i.status === "paid" ? "It's already paid, so there's nothing to email." : `It's ${i.status}, so it can't be emailed.`);
    if (!EMAIL.test(i.billTo.email)) throw new ConvexError("The bill-to email doesn't look right.");
    // Review L1: the same refusals as Send reminder (a bank payment clearing; Stripe disconnected, so they couldn't pay).
    if (i.processing) throw new ConvexError("A bank payment is on its way, so there's nothing to email them to pay.");
    const biz = await ctx.db.get(ownBusiness(ctx));
    if (biz?.stripe?.status !== "connected") throw new ConvexError("Stripe isn't connected, so they couldn't pay it. Connect Stripe first (Settings › Payments).");
    const now = Date.now(), by = me.name ?? me.email;
    await ctx.db.patch(invoiceId, { quiet: undefined, sentAt: now, updatedAt: now, history: [...i.history, { kind: "sent", at: now, by, detail: i.billTo.email }].slice(-60) });
    await audit(ctx, { kind: "sent", text: `emailed invoice ${i.number ?? i.title}`, where: "Payments › Invoices", link: `/payments/invoices/${invoiceId}`, businessId: i.businessId });
    await announceSent(ctx, (await ctx.db.get(invoiceId))!);
    return { to: i.billTo.email };
  },
});

class UnsureError extends Error {}

/** The business's EIN now (kept on the invoice when it's made). */
const einNow = async (ctx: MutationCtx, i: Doc<"invoices">) => (i.businessId ? (await ctx.db.get(i.businessId))?.taxId?.value : undefined);

/** A write from a send attempt that isn't the invoice's latest one (review 2 #1). Callers that don't say are let through. */
const stale = (i: Doc<"invoices">, attempt: number | undefined) => attempt !== undefined && (i.sendAttempt ?? 0) !== attempt;

async function dropStripeDraft(account: string, id: string): Promise<Holds> {
  try { await stripeCall("DELETE", `invoices/${id}`, { account }); return { kind: "gone" }; }
  catch (d) { return d instanceof StripeError && d.status === 404 ? { kind: "gone" } : await whatStripeHolds(account, id); }
}

/** Review 2 #1 (Nov 21): what Stripe holds for a send's invoice, for certain. A draft is deleted, and only counts as gone
 *  once Stripe says so (a refused delete may mean it was finalized meanwhile, so it's read again). */
type Holds = { kind: "gone"; voided?: boolean; number?: string } | { kind: "held"; inv: StripeResult } | { kind: "unsure" };
async function whatStripeHolds(account: string, id: string): Promise<Holds> {
  const read = async () => {
    try { return await stripeCall("GET", `invoices/${id}`, { account }); }
    catch (g) { return g instanceof StripeError && g.status === 404 ? null : undefined; }
  };
  const first = await read();
  if (first === undefined) return { kind: "unsure" };
  if (first?.status === "void") return { kind: "gone", voided: true, number: first.number ?? undefined };
  if (first === null || first.deleted) return { kind: "gone" };
  if (first.status !== "draft") return { kind: "held", inv: first };
  try { await stripeCall("DELETE", `invoices/${id}`, { account }); return { kind: "gone" }; }
  catch (d) {
    if (d instanceof StripeError && d.status === 404) return { kind: "gone" };
    const again = await read();
    if (again === null || again?.status === "void" || again?.deleted) return { kind: "gone" };
    if (again && again.status !== "draft") return { kind: "held", inv: again };
    return { kind: "unsure" };
  }
}

async function finalize(ctx: ActionCtx, invoiceId: Id<"invoices">, email: boolean): Promise<{ number: string }> {
  {
    const c = await ctx.runQuery(internal.invoices.sendGuard, { invoiceId }).then(() => ctx.runMutation(internal.invoices.claimForSend, { invoiceId, mode: email ? "email" : "quiet" }));
    const i = c.invoice as Doc<"invoices"> & { number: string };
    const account = c.accountId as string;
    const meta = { portal_invoice: invoiceId, portal_business: i.businessId ?? "" };
    const k = (what: string) => `wp-${what}-${invoiceId}-a${c.attempt}`; // a new attempt never replays an old one
    let finalized: StripeResult | null = null;
    let customerId: string | null = c.customerId as string | null;
    let draftId: string | null = (c.pending as { draftId?: string } | null)?.draftId ?? null;
    let finalizing = false; // Review P-a: only a finalize that was asked for can have gone through
    const fenced = { invoiceId, attempt: c.attempt as number }; // review 2 #1: a stale attempt's writes are ignored
    try {
      // A send that stopped partway: Stripe may already hold it (even finalized). Pick that up instead of starting over.
      if (draftId) {
        const was = await whatStripeHolds(account, draftId);
        if (was.kind === "unsure") throw new UnsureError();
        if (was.kind === "held") finalized = was.inv;
        // Review 3 #4 (Nov 21): a voided Stripe invoice keeps its number, so the rebuild takes the business's next one
        // (numbers stay unique; the void shows in the history).
        if (was.kind === "gone" && was.voided) i.number = await ctx.runMutation(internal.invoices.renumberForSend, { ...fenced, was: String(was.number ?? i.number) });
        draftId = null; // gone, or a draft now deleted: start clean with this attempt's keys
      }
      if (!finalized) {
        customerId = customerId ?? (await stripeCall("POST", "customers", {
          account, idem: k("cust"),
          form: { name: i.billTo.company ? `${i.billTo.name} (${i.billTo.company})` : i.billTo.name, email: i.billTo.email, metadata: meta },
        })).id as string;
        await ctx.runMutation(internal.invoices.recordPending, { ...fenced, pending: { customerId } });
        const due = Math.floor(dueMoment(i.dueDate) / 1000);
        // How the client can pay on the portal's page: card (with Apple Pay and Google Pay), plus US bank account (D25)
        // and Link where the business's Stripe account has them switched on.
        const methods = ["card"];
        try {
          const caps = ((await stripeCall("GET", `accounts/${account}`)).capabilities ?? {}) as Record<string, string>;
          if (caps.us_bank_account_ach_payments === "active") methods.push("us_bank_account");
          if (caps.link_payments === "active") methods.push("link");
        } catch { /* card only */ }
        // Nov 21 (Heston): the business's EIN on Stripe's copy too, as the account's own tax ID (when saved on this account).
        let ein = i.businessId ? await ctx.runQuery(internal.taxId.forInvoice, { businessId: i.businessId, accountId: account }) : null;
        // Security review (Nov 21) #1: a tax ID removed in Stripe's dashboard would make every send fail: check it's
        // still there; if Stripe says it's gone, forget it (Settings then shows it isn't in Stripe) and send without it.
        if (ein && i.businessId) {
          // Re-review C: a 404, or an answer that says it was deleted, both mean gone.
          const gone = await stripeCall("GET", `tax_ids/${ein}`, { account }).then((x) => !!x.deleted, (g) => g instanceof StripeError && g.status === 404);
          if (gone) { await ctx.runMutation(internal.taxId.forgetStripeId, { businessId: i.businessId, stripeId: ein }); ein = null; }
        }
        // Nov 21: library lines (re-review #4: checked before Stripe's invoice is made, all at once).
        const picked = i.lines.filter(unchanged).map((l) => ({ priceId: l.item!.priceId, unitCents: l.unitCents }));
        const portalOk = picked.length ? await ctx.runQuery(internal.products.billable, { accountId: account, lines: picked }) : [];
        const libPrices = portalOk.length ? await stillBillable(account, picked.filter((x) => portalOk.includes(libKey(x)))) : [];
        let taxRate: string | null = null;
        if (i.taxPercent) taxRate = (await stripeCall("POST", "tax_rates", { account, idem: k("tax"), form: { display_name: "Tax", percentage: i.taxPercent, inclusive: false } })).id as string;
        const inv = await stripeCall("POST", "invoices", {
          account, idem: k("inv"),
          form: {
            customer: customerId, collection_method: "send_invoice", due_date: due, auto_advance: false, pending_invoice_items_behavior: "exclude",
            ...(i.memo ? { description: i.memo } : {}), metadata: { ...meta, portal_kind: i.kind, portal_title: i.title },
            ...(taxRate ? { default_tax_rates: [taxRate] } : {}),
            ...(ein ? { account_tax_ids: [ein] } : {}),
            payment_settings: { payment_method_types: methods },
          },
        });
        if (typeof inv.id !== "string" || !inv.id) throw new Error("Stripe didn't say which invoice it made."); // review 3 #3: no items on no invoice
        draftId = inv.id;
        await ctx.runMutation(internal.invoices.recordPending, { ...fenced, pending: { draftId } });
        // One invoice item per line (the amount carries the quantity; the portal's own page shows qty and unit price).
        // Nov 21: a library line, unchanged, bills its Stripe price (Stripe's product reports count it); anything else is a
        // plain amount, as before. Only prices still on this business's library, on this account, count.
        for (const [n, l] of i.lines.entries()) {
          const amount = Math.round(l.qty * l.unitCents);
          const desc = l.qty === 1 ? l.description : `${l.description} (${l.qty} × $${(l.unitCents / 100).toFixed(2)})`;
          const form = unchanged(l) && libPrices.includes(libKey({ priceId: l.item!.priceId, unitCents: l.unitCents }))
            ? { customer: customerId, invoice: inv.id, pricing: { price: l.item!.priceId }, quantity: l.qty, description: desc }
            : { customer: customerId, invoice: inv.id, amount, currency: "usd", description: desc };
          await stripeCall("POST", "invoiceitems", { account, idem: k(`item${n}`), form });
        }
        if (i.discountCents) await stripeCall("POST", "invoiceitems", { account, idem: k("disc"), form: { customer: customerId, invoice: inv.id, amount: -Math.min(i.discountCents, c.totals.subtotal), currency: "usd", description: "Discount" } });
        await stripeCall("POST", `invoices/${inv.id}`, { account, form: { number: i.number } });
        const check = await stripeCall("GET", `invoices/${inv.id}`, { account });
        if (Number(check.total) !== c.totals.total) throw new StripeError(`Stripe's total (${check.total}) doesn't match the portal's (${c.totals.total}). Nothing was sent.`, 0, "mismatch");
        // C-197 review M1: credit the client has in Stripe pays an invoice the moment it's made. Spending it is the owner's.
        if (c.claude && (Number(check.starting_balance ?? 0) < 0 || Number(check.amount_due ?? check.total) < c.totals.total)) throw new StripeError("This client has credit in Stripe, which would pay this invoice at once. Only the owner makes it; the draft is on the site.", 0, "credit");
        // Review P-a (Nov 21): a key, so a repeated finalize (a reply lost on the way back) can't act twice.
        finalizing = true;
        finalized = await stripeCall("POST", `invoices/${inv.id}/finalize`, { account, idem: k("fin"), form: { auto_advance: false } });
        // Review 2 #3: an answer that isn't this invoice, finalized, is no answer: ask Stripe what it holds instead.
        if (finalized.id !== inv.id || !["open", "paid", "uncollectible"].includes(String(finalized.status))) throw new Error("finalize answer unclear");
      }
    } catch (e) {
      // Review P-a (Nov 21): don't assume nothing went out. A finalize whose reply was lost has made a live, payable
      // invoice; one stopped before finalizing hasn't, but its draft must really be gone before going back to draft.
      let unsure = e instanceof UnsureError;
      finalized = null;
      if (draftId && !unsure) {
        // Stopped before finalizing: delete the draft first (as before); only a refused delete needs Stripe read back.
        const now = finalizing ? await whatStripeHolds(account, draftId) : await dropStripeDraft(account, draftId);
        if (now.kind === "held" && finalizing) finalized = now.inv;
        else if (now.kind !== "gone") unsure = true; // still there (a refused delete) or no answer: never forget it
      }
      if (!finalized && unsure) {
        const message = "Stripe didn't answer clearly, so it may have gone through. In 15 minutes press Finish sending on this invoice: the portal checks Stripe first and won't make a second one.";
        await ctx.runMutation(internal.invoices.recordSendUnsure, { ...fenced, message });
        throw new ConvexError(message);
      } else if (!finalized) {
        const message = e instanceof StripeError ? e.message : "Couldn't reach Stripe. Nothing was sent; try again.";
        await ctx.runMutation(internal.invoices.recordSendFailed, { ...fenced, message });
        throw new ConvexError(message);
      }
    }
    // Review 2 #3: what Stripe holds must be this invoice for this amount before it's recorded; otherwise it stays
    // "sending" with the reason, for Heston to look at in Stripe (never recorded silently).
    const held = finalized!;
    if (Number(held.total) !== c.totals.total) {
      const message = `Stripe holds ${held.number ?? held.id} for $${(Number(held.total) / 100).toFixed(2)}, not the portal's $${(c.totals.total / 100).toFixed(2)}. Check it in Stripe (void it there if it's wrong) before finishing this one.`;
      await ctx.runMutation(internal.invoices.recordSendUnsure, { ...fenced, message });
      throw new ConvexError(message);
    }
    // Finalized in Stripe: from here the invoice IS sent, whatever happens next. If saving fails, it stays "sending"
    // and Finish sending (after 15 minutes) picks the finalized invoice up rather than making another.
    await ctx.runMutation(internal.invoices.recordSent, { ...fenced, by: c.by, email, stripe: { accountId: account, customerId: customerId ?? held.customer, invoice: held } });
    return { number: i.number };
  }
}

/** Owner only, before anything is claimed (so a refused caller never touches the counter). */
export const sendGuard = internalQuery({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx) => { await requireAll(ctx, "payments"); return null; },
});

/** The moment an invoice falls due: the end of its due date, US Central time (Stripe needs a time in the future). */
export function dueMoment(iso: string) { return Date.parse(`${iso}T23:59:00-06:00`); }

// ---------- the deposit from a signed contract (step 4c) ----------

/** Is this business's Stripe connected to the portal? (Then a signed contract's amount becomes a portal draft.) */
export const connectedFor = internalQuery({
  args: { businessId: v.optional(v.id("businesses")) },
  handler: async (ctx, { businessId }) => {
    const b = businessId ? await ctx.db.get(businessId) : null;
    return !!b?.stripe && b.stripe.status !== "disconnected";
  },
});

/** A contract everyone signed, with an amount set (Wrangler Sign, S3): a DRAFT invoice in the portal, for the owner
 *  to check and send (D46). One per document version, however often it runs. The project is left for the owner to
 *  pick; the client is the one the signer belongs to. */
export const draftFromContract = internalMutation({
  args: { documentId: v.id("wsDocuments"), versionNumber: v.number(), label: v.string(), docTitle: v.string(), amountCents: v.number(), description: v.string(),
    billTo: v.object({ name: v.string(), email: v.string() }), dueDays: v.number() },
  handler: async (ctx, a) => {
    const doc = await ctx.db.get(a.documentId);
    if (!doc) throw new ConvexError("That document isn't here.");
    const key = `contract:${a.documentId}:v${a.versionNumber}`;
    const existing = (await ctx.db.query("invoices").withIndex("by_bill_email", (q) => q.eq("billTo.email", a.billTo.email.trim().toLowerCase())).collect()).find((i) => i.fromContract === key);
    if (existing) return { invoiceId: existing._id, made: false };
    const biz = doc.businessId ?? null;
    const email = a.billTo.email.trim().toLowerCase();
    const person = (await ctx.db.query("clientPeople").withIndex("by_email", (q) => q.eq("email", email)).collect()).find((p) => !p.removedAt && (p.businessId ?? null) === biz);
    const now = Date.now();
    const due = new Date(now + Math.max(0, a.dueDays) * DAY);
    const dueDate = `${due.getUTCFullYear()}-${String(due.getUTCMonth() + 1).padStart(2, "0")}-${String(due.getUTCDate()).padStart(2, "0")}`;
    const lines = [{ id: "deposit", description: `${a.description} · ${a.docTitle}`.slice(0, 300), qty: 1, unitCents: Math.round(a.amountCents) }];
    // Phase 6 master test F1: the contract's CRM card names the job's project, so the deposit goes on it (when the
    // project is this business's and the same client's as the person billed; otherwise it waits in Not attached).
    const deal = (await ctx.db.query("deals").withIndex("by_document", (q) => q.eq("documentId", a.documentId)).collect()).find((d) => (d.businessId ?? null) === biz && d.projectId);
    const proj = deal?.projectId ? await ctx.db.get(deal.projectId) : null;
    const projectId = proj && (proj.businessId ?? null) === biz && person?.clientId && proj.clientId === person.clientId ? proj._id : null;
    const invoiceId = await ctx.db.insert("invoices", {
      ...(biz ? { businessId: biz } : {}), ...(person?.clientId ? { clientId: person.clientId } : {}), ...(projectId ? { projectId } : {}),
      kind: /deposit/i.test(a.description) ? "deposit" : "other", title: `${a.description} · ${a.label}`.slice(0, 120),
      billTo: { name: a.billTo.name.trim() || email, email, ...(await billingPostal(ctx, person?.clientId)) }, lines, dueDate, status: "draft",
      totalCents: lines[0].unitCents, amountPaidCents: 0, amountRemainingCents: lines[0].unitCents,
      fromContract: key, history: [{ kind: "created", at: now, detail: `from ${a.label} (signed)` }], createdAt: now, updatedAt: now,
    });
    return { invoiceId, made: true };
  },
});

// ---------- the final invoice from a signed contract (Phase 2, the plan's "Final invoice") ----------

/** Signed contracts of this project's client that have a balance left after the deposit (made in the builder, so the
 *  portal knows their total), and whether a final invoice has been drafted from each. */
async function finalCandidates(ctx: QueryCtx | MutationCtx, projectId: Id<"projects">) {
  const p = await ctx.db.get(projectId);
  if (!p?.clientId) return { project: p, rows: [] as Array<{ documentId: Id<"wsDocuments">; label: string; title: string; totalCents: number; depositCents: number; balanceCents: number; invoiceId: Id<"invoices"> | null; billTo: { name: string; email: string } | null }> };
  const people = (await ctx.db.query("clientPeople").withIndex("by_client", (q) => q.eq("clientId", p.clientId!)).collect()).filter((x) => !x.removedAt);
  const docs = (await clientDocs(ctx, new Set(people.map((x) => x.email)), p.businessId)).filter((d) => d.status === "completed");
  const mine = await ctx.db.query("invoices").withIndex("by_client", (q) => q.eq("clientId", p.clientId!)).collect();
  const rows = [];
  for (const d of docs) {
    const doc = await ctx.db.get(d._id);
    const build = doc?.buildId ? await ctx.db.get(doc.buildId) : await ctx.db.query("wsBuilds").withIndex("by_document", (q) => q.eq("documentId", d._id)).first();
    if (!build) continue; // an uploaded PDF: the portal doesn't know its total
    const t = builderTotals(pageOf(build.blocks));
    const totalCents = Math.round(t.total * 100), depositCents = Math.round(t.deposit * 100), balanceCents = totalCents - depositCents;
    if (balanceCents <= 0) continue;
    const signer = doc?.sentVersion !== undefined ? (await ctx.db.query("wsSignings").withIndex("by_document", (q) => q.eq("documentId", d._id).eq("versionNumber", doc.sentVersion!)).collect()).sort((a, b) => a.order - b.order)[0] : null;
    const existing = mine.find((i) => i.fromContract === `final:${d._id}` && i.status !== "void");
    rows.push({ documentId: d._id, label: d.label, title: d.title, totalCents, depositCents, balanceCents, invoiceId: existing?._id ?? null, billTo: signer ? { name: signer.name, email: signer.email } : null });
  }
  return { project: p, rows };
}

/** Project › Invoices: "Draft final invoice" for each signed contract with a balance. */
export const finalOptions = query({
  args: { projectId: v.string() },
  handler: async (ctx, { projectId }) => {
    await requireAll(ctx, "payments");
    const id = ctx.db.normalizeId("projects", projectId);
    return id ? (await finalCandidates(ctx, id)).rows : [];
  },
});

/** Drafts the final invoice for one signed contract: its balance (the total less the deposit), billed to the person
 *  who signed it. A draft only; the owner checks and sends it (D46). One per contract. */
export const draftFinal = mutation({
  args: { projectId: v.id("projects"), documentId: v.id("wsDocuments") },
  handler: async (ctx, { projectId, documentId }) => {
    await requireAll(ctx, "payments");
    const { project, rows } = await finalCandidates(ctx, projectId);
    const r = rows.find((x) => x.documentId === documentId);
    if (!project || !r) throw new ConvexError("That contract has no balance left to invoice on this project.");
    if (r.invoiceId) return r.invoiceId;
    if (!r.billTo) throw new ConvexError("That contract has no client signer to bill.");
    const usd = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const now = Date.now();
    const due = new Date(now + 7 * DAY);
    const dueDate = `${due.getUTCFullYear()}-${String(due.getUTCMonth() + 1).padStart(2, "0")}-${String(due.getUTCDate()).padStart(2, "0")}`;
    return await ctx.db.insert("invoices", {
      ...(project.businessId ? { businessId: project.businessId } : {}), clientId: project.clientId, projectId,
      kind: "final", title: `Final invoice · ${r.label}`, billTo: { name: r.billTo.name, email: r.billTo.email.trim().toLowerCase(), ...(await billingPostal(ctx, project.clientId)) },
      lines: [{ id: "balance", description: `Balance · ${r.title}`.slice(0, 300), qty: 1, unitCents: r.balanceCents }],
      memo: `Contract total ${usd(r.totalCents)}, less the ${usd(r.depositCents)} deposit (${r.label}).`,
      dueDate, status: "draft", totalCents: r.balanceCents, amountPaidCents: 0, amountRemainingCents: r.balanceCents,
      fromContract: `final:${documentId}`, history: [{ kind: "created", at: now, detail: `final invoice from ${r.label}` }], createdAt: now, updatedAt: now,
    });
  },
});

// ---------- voiding ----------

export const voidTarget = internalQuery({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }) => {
    await requireAll(ctx, "payments");
    const i = await ctx.db.get(invoiceId);
    if (!i) throw new ConvexError("That invoice isn't here.");
    if (i.status !== "open") throw new ConvexError(i.status === "draft" ? "A draft isn't sent; delete it instead." : "Only an unpaid invoice can be voided.");
    if (i.amountPaidCents > 0) throw new ConvexError("Part of this invoice is paid, so it can't be voided. Refund in Stripe first.");
    if (i.processing) throw new ConvexError("A bank payment is on its way, so it can't be voided now. Wait for it to clear or fail.");
    if (claimHolds(i)) throw new ConvexError("This invoice is being recorded as paid outside Stripe. Give it a few minutes, or press Check with Stripe."); // Dec 9
    return { accountId: i.stripe!.accountId, stripeId: i.stripe!.invoiceId };
  },
});

/** Void (after the owner confirms): the client can't pay it any more. Can't be undone. */
export const voidInvoice = action({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }): Promise<null> => {
    const t = await ctx.runQuery(internal.invoices.voidTarget, { invoiceId });
    try {
      const inv = await stripeCall("POST", `invoices/${t.stripeId}/void`, { account: t.accountId });
      await ctx.runMutation(internal.invoices.applyStripeInvoice, { accountId: t.accountId, invoice: inv });
      await ctx.runMutation(internal.auditLog.log, { kind: "deleted", text: `voided invoice ${inv.number ?? ""}`.trim(), where: "Payments › Invoices", link: `/payments/invoices/${invoiceId}` });
    } catch (e) {
      throw new ConvexError(e instanceof StripeError ? e.message : "Couldn't reach Stripe. Try again.");
    }
    return null;
  },
});

// ---------- paid outside Stripe (Dec 9) ----------
// A sent invoice paid by check, cash or a bank transfer. Stripe marks it paid and takes nothing (paid_out_of_band); no
// money moves. How it's kept straight (independent review, Dec 9, H1):
//   1. a claim is stored on the invoice (pending) before Stripe is asked;
//   2. Stripe is asked once (its own idempotency key);
//   3. the invoice and ITS PAYMENTS are read back from Stripe, and the payments decide: what Stripe's own payments
//      don't cover was paid outside (the claim settles for that amount); if a card got there first and covers it
//      all, the claim is dropped and the owner is told. A webhook arriving first goes through the same step.
// While a claim is fresh the client can't start a payment and no reminder goes out; a stuck one can be tried again.

export const OUTSIDE_METHODS = ["check", "cash", "bank", "other"] as const;
export type OutsideMethod = (typeof OUTSIDE_METHODS)[number];
export const OUTSIDE_LABEL: Record<OutsideMethod, string> = { check: "Check", cash: "Cash", bank: "Bank transfer", other: "Other" };
const outsideMethodV = v.union(v.literal("check"), v.literal("cash"), v.literal("bank"), v.literal("other"));
/** A claim that got no answer can be tried again after this long. */
export const OUTSIDE_STUCK_MS = 2 * 60_000;
/** How long a waiting claim holds the invoice (no online payment started, no reminder). After that it's taken as dead. */
export const OUTSIDE_HOLD_MS = 10 * 60_000;
export const claimHolds = (i: Pick<Doc<"invoices">, "paidOutside">, now = Date.now()) => !!i.paidOutside?.pending && now - i.paidOutside.at < OUTSIDE_HOLD_MS;
const centralDay = (ms: number) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
const dayMoment = (day: string) => Date.parse(`${day}T12:00:00-06:00`);
const realDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(dayMoment(d)) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;

/** The day it was paid: a real day, not in the future, and not more than a year before the invoice was made (a typed
 *  2025 for 2026 would put the income in another year; review M4). A check can come before its invoice, so earlier
 *  days within the year are fine. */
function paidOnError(paidOn: string, i: Doc<"invoices">, now: number): string | null {
  if (!realDay(paidOn)) return "Pick the day it was paid.";
  if (paidOn > centralDay(now)) return "The day it was paid can't be in the future.";
  if (dayMoment(paidOn) < i.createdAt - 366 * DAY) return "That's more than a year before this invoice was made. Check the year.";
  return null;
}
const cleanNote = (note?: string | null) => Array.from((note ?? "").replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩﻿<>{}]/g, " ").replace(/\s+/g, " ").trim()).slice(0, 200).join("") || undefined;

/** Step one: the invoice is marked as being recorded. Refuses anything that isn't a sent, unpaid invoice of this
 *  business with nothing on its way. */
export const outsideClaim = internalMutation({
  args: { invoiceId: v.id("invoices"), method: outsideMethodV, paidOn: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "payments");
    const i = await ctx.db.get(a.invoiceId);
    if (!i) throw new ConvexError("That invoice isn't here.");
    if (i.status !== "open" || !i.stripe) throw new ConvexError(i.status === "draft" || i.status === "sending" ? "Send or create the invoice first; a draft can't be marked paid." : i.status === "paid" ? "This invoice is already paid." : "Only a sent, unpaid invoice can be marked paid.");
    if (i.kind === "subscription") throw new ConvexError("A subscription's invoice is charged by Stripe. Change how it's paid on the subscription.");
    if (i.processing) throw new ConvexError("A bank payment is on its way. Wait for it to clear or fail before marking this paid.");
    if (i.amountRemainingCents <= 0) throw new ConvexError("Nothing is left to pay on this invoice.");
    if (i.disputed) throw new ConvexError("A payment on this invoice is disputed. Settle that in Stripe first.");
    const biz = await ctx.db.get(ownBusiness(ctx));
    if (biz?.stripe?.status !== "connected" || biz.stripe.accountId !== i.stripe.accountId) throw new ConvexError("This invoice was made on a Stripe account that isn't connected now, so it can't be marked paid here.");
    const now = Date.now();
    const bad = paidOnError(a.paidOn, i, now);
    if (bad) throw new ConvexError(bad);
    if (i.paidOutside?.pending && now - i.paidOutside.at < OUTSIDE_STUCK_MS) throw new ConvexError("This is already being recorded. Give it a minute.");
    const note = cleanNote(a.note);
    await ctx.db.patch(i._id, { paidOutside: { method: a.method, paidOn: a.paidOn, cents: i.amountRemainingCents, ...(note ? { note } : {}), by: me.name || me.email, at: now, pending: true }, updatedAt: now });
    return { accountId: i.stripe.accountId, stripeId: i.stripe.invoiceId, at: now };
  },
});

/** Stripe said no (and its own copy is still unpaid): the claim is taken back. Only the claim this run made, or one
 *  that has waited long enough to be dead. */
export const outsideRelease = internalMutation({
  args: { invoiceId: v.id("invoices"), at: v.optional(v.number()) },
  handler: async (ctx, { invoiceId, at }) => {
    await requireAll(ctx, "payments");
    const i = await ctx.db.get(invoiceId);
    const o = i?.paidOutside;
    if (!i || !o?.pending || i.status !== "open") return false;
    if (at !== undefined ? o.at !== at : Date.now() - o.at < OUTSIDE_STUCK_MS) return false;
    await ctx.db.patch(invoiceId, { paidOutside: undefined, updatedAt: Date.now() });
    return true;
  },
});

/** Where a claim stands, for the action's answer to the owner. */
export const outsideState = internalQuery({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }) => {
    await requireAll(ctx, "payments");
    const i = await ctx.db.get(invoiceId);
    if (!i) throw new ConvexError("That invoice isn't here.");
    return { status: i.status, recorded: !!i.paidOutside && !i.paidOutside.pending, pending: !!i.paidOutside?.pending, at: i.paidOutside?.at ?? null, accountId: i.stripe?.accountId ?? null, stripeId: i.stripe?.invoiceId ?? null };
  },
});

/** Once Stripe's own payments on a paid invoice are known (invoicePay.applyPayments): a waiting claim settles for what
 *  those payments don't cover, or is dropped when they cover everything (a card got there first). Returns what to
 *  change on the invoice, or null when there's no waiting claim. Runs for the owner's action and for the webhook, so
 *  the audit line names the business and who recorded it (review M2). */
export async function outsideOutcome(ctx: MutationCtx, i: Doc<"invoices">, stripePaidCents: number, now = Date.now()): Promise<null | { patch: Partial<Doc<"invoices">>; paidDetail?: { detail: string; by: string }; note?: { kind: string; at: number; detail: string } }> {
  const o = i.paidOutside;
  if (!o?.pending || i.status !== "paid") return null;
  const number = i.stripe?.number ?? i.number ?? i.title;
  const where = { where: "Payments › Invoices", link: `/payments/invoices/${i._id}`, businessId: i.businessId ?? null };
  const gap = i.totalCents - stripePaidCents;
  if (gap > 0) {
    await audit(ctx, { kind: "paid", text: `marked invoice ${number} as paid outside Stripe (${OUTSIDE_LABEL[o.method].toLowerCase()})`, ...where, by: { name: o.by, role: "Owner" } });
    return {
      patch: {
        paidOutside: { method: o.method, paidOn: o.paidOn, cents: gap, ...(o.note ? { note: o.note } : {}), by: o.by, at: o.at },
        amountPaidCents: Math.max(i.amountPaidCents, i.totalCents), amountRemainingCents: 0, paidAt: Math.min(dayMoment(o.paidOn), now),
      },
      paidDetail: { detail: `Paid in full · ${OUTSIDE_LABEL[o.method].toLowerCase()}, outside Stripe (paid ${o.paidOn})`, by: o.by },
    };
  }
  // Stripe took all of it itself: the client paid online before this could be recorded. Nothing is recorded outside.
  await audit(ctx, { kind: "paid", text: `paid invoice ${number}`, ...where, by: { name: i.billTo?.name || "A client", role: "Client" } });
  return { patch: { paidOutside: undefined }, note: { kind: "outside_dropped", at: now, detail: `Paid online before it could be recorded as paid by ${OUTSIDE_LABEL[o.method].toLowerCase()}; nothing was recorded outside Stripe` } };
}

/** Reads the invoice and its payments back from Stripe and lets them settle (or drop) the claim. */
async function settleFromStripe(ctx: ActionCtx, accountId: string, stripeId: string) {
  await ctx.runAction(internal.invoicePay.sync, { accountId, stripeId });
}

/** Mark a sent invoice as paid outside Stripe (a check, cash, a bank transfer), after the owner confirms. Stripe marks
 *  it paid and takes nothing; no money moves. Paid in full, it does what any paid invoice does (a final invoice opens
 *  the project's final files and tells the client). It can't be undone. */
export const markPaidOutside = action({
  args: { invoiceId: v.id("invoices"), method: outsideMethodV, paidOn: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, a): Promise<null> => {
    const t = await ctx.runMutation(internal.invoices.outsideClaim, a);
    let asked = false;
    try {
      // One key per claim: asked twice (a retry, a double click), Stripe answers once.
      const inv = await stripeCall("POST", `invoices/${t.stripeId}/pay`, { account: t.accountId, form: { paid_out_of_band: true }, idem: `oob-${a.invoiceId}-${t.at}` });
      asked = inv.status === "paid";
    } catch (e) {
      // Did it happen anyway (an answer that was lost), or was it already paid? Stripe's own copy decides.
      const now = await stripeCall("GET", `invoices/${t.stripeId}`, { account: t.accountId }).catch(() => null);
      if (!now) throw new ConvexError("Stripe didn't answer, so it isn't clear whether this was recorded. Press Check with Stripe on the invoice in a couple of minutes.");
      if (now.status !== "paid") {
        await ctx.runMutation(internal.invoices.outsideRelease, { invoiceId: a.invoiceId, at: t.at });
        throw new ConvexError(e instanceof StripeError && e.status === 403 ? "The portal's Stripe key isn't allowed to mark invoices paid. Nothing changed." : "Stripe didn't mark it as paid. Nothing changed; try again in a minute.");
      }
      asked = true;
    }
    if (!asked) {
      await ctx.runMutation(internal.invoices.outsideRelease, { invoiceId: a.invoiceId, at: t.at });
      throw new ConvexError("Stripe didn't mark it as paid. Nothing changed; try again in a minute.");
    }
    try { await settleFromStripe(ctx, t.accountId, t.stripeId); }
    catch { throw new ConvexError("Stripe has it as paid, but the portal couldn't read it back yet. Press Check with Stripe on the invoice in a minute."); }
    const after = await ctx.runQuery(internal.invoices.outsideState, { invoiceId: a.invoiceId });
    if (!after.recorded) throw new ConvexError(after.pending ? "Stripe has it as paid, but the portal couldn't finish recording it. Press Check with Stripe on the invoice in a minute." : "This invoice was paid online before it could be recorded, so nothing was marked as paid outside Stripe. Its payments show what came in.");
    return null;
  },
});

/** "Check with Stripe" on an invoice whose claim is still waiting: reads Stripe's copy. Paid there: it settles (or the
 *  claim is dropped for a card). Still unpaid there and the claim is old enough to be dead: the claim is taken back,
 *  so it can be tried again. */
export const checkOutside = action({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }): Promise<"recorded" | "released" | "waiting" | "none"> => {
    const st = await ctx.runQuery(internal.invoices.outsideState, { invoiceId });
    if (!st.pending || !st.accountId || !st.stripeId) return st.recorded ? "recorded" : "none";
    try { await settleFromStripe(ctx, st.accountId, st.stripeId); }
    catch { throw new ConvexError("Couldn't reach Stripe. Try again in a minute."); }
    const after = await ctx.runQuery(internal.invoices.outsideState, { invoiceId });
    if (after.recorded) return "recorded";
    if (!after.pending) return "none";
    return (await ctx.runMutation(internal.invoices.outsideRelease, { invoiceId })) ? "released" : "waiting";
  },
});

/** Correct what was recorded about an outside payment (the day, how, the note). Stripe doesn't hold these, so nothing
 *  changes there; the income moves to the corrected day in Overview and Reports. */
export const editPaidOutside = mutation({
  args: { invoiceId: v.id("invoices"), method: outsideMethodV, paidOn: v.string(), note: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, a) => {
    const me = await requireAll(ctx, "payments");
    const i = await ctx.db.get(a.invoiceId);
    const o = i?.paidOutside;
    if (!i || !o || o.pending || i.status !== "paid") throw new ConvexError("This invoice has no payment recorded outside Stripe.");
    const now = Date.now();
    const bad = paidOnError(a.paidOn, i, now);
    if (bad) throw new ConvexError(bad);
    const note = cleanNote(a.note);
    if (o.method === a.method && o.paidOn === a.paidOn && (o.note ?? undefined) === note) return null;
    await ctx.db.patch(i._id, {
      paidOutside: { method: a.method, paidOn: a.paidOn, cents: o.cents, ...(note ? { note } : {}), by: o.by, at: o.at },
      paidAt: Math.min(dayMoment(a.paidOn), now), updatedAt: now,
      history: [...i.history, { kind: "outside_changed", at: now, by: me.name || me.email, detail: `${OUTSIDE_LABEL[a.method]}, paid ${a.paidOn}` }].slice(-60),
    });
    await audit(ctx, { kind: "settings", text: `changed how invoice ${i.stripe?.number ?? i.number ?? i.title} was recorded as paid outside Stripe`, where: "Payments › Invoices", link: `/payments/invoices/${i._id}` });
    return null;
  },
});

/** A payment recorded outside Stripe, as a row beside Stripe's own payments (pages, receipt, PDF, the sums). Not while
 *  it's pending. Never more than what Stripe's own payments leave uncovered, so nothing is counted twice. */
export function outsidePayment(i: Doc<"invoices">): { id: string; at: number; method: string; cents: number; status: "paid" } | null {
  const o = i.paidOutside;
  if (!o || o.pending || i.status !== "paid") return null;
  const stripePaid = (i.payments ?? []).filter((p) => p.status === "paid").reduce((t, p) => t + p.cents, 0);
  const cents = Math.min(o.cents, Math.max(0, i.totalCents - stripePaid));
  if (cents <= 0) return null;
  return { id: "outside", at: i.paidAt ?? o.at, method: OUTSIDE_LABEL[o.method], cents, status: "paid" };
}
/** Every payment to show: Stripe's (not the failed ones) and one recorded outside it. */
export const shownPayments = (i: Doc<"invoices">) => [...(i.payments ?? []).filter((p) => p.status !== "failed"), ...(outsidePayment(i) ? [outsidePayment(i)!] : [])].sort((x, y) => x.at - y.at);

// ---------- the webhook's side ----------

/** Review L7: when Stripe says the invoice was paid (status_transitions.paid_at, in seconds), not when its webhook arrived
 *  (a retried or delayed event can come days later). `now` when Stripe gives none. */
export function stripePaidAt(s: StripeResult, now: number): number {
  const t = Number(s?.status_transitions?.paid_at);
  return Number.isFinite(t) && t > 0 ? Math.min(t * 1000, now) : now;
}

async function byStripe(ctx: QueryCtx | MutationCtx, accountId: string, stripeId: string) {
  const i = await ctx.db.query("invoices").withIndex("by_stripe", (q) => q.eq("stripe.invoiceId", stripeId)).first();
  return i && i.stripe?.accountId === accountId ? i : null;
}

/** An invoice.* event (or the void call): copies Stripe's status and amounts onto the portal's invoice, notes what
 *  changed in its history, and opens the final files when a final invoice is paid in full. */
export const applyStripeInvoice = internalMutation({
  args: { accountId: v.string(), invoice: v.any(), eventType: v.optional(v.string()) },
  handler: async (ctx, { accountId, invoice, eventType }) => {
    const s = invoice as StripeResult;
    const i = await byStripe(ctx, accountId, String(s.id));
    if (!i) return null;
    const now = Date.now();
    // Review fix (Oct 30): never backwards. An old or out-of-order payload (Stripe retries late) can't take a paid,
    // void or uncollectible invoice back to open, and the amount paid never goes down.
    const FINAL = ["paid", "void", "uncollectible"];
    const incoming = (["open", "paid", "void", "uncollectible"].includes(s.status) ? s.status : i.status) as Doc<"invoices">["status"];
    const status = FINAL.includes(i.status) && incoming === "open" ? i.status : incoming;
    const paid = Math.max(i.amountPaidCents, Number(s.amount_paid ?? i.amountPaidCents));
    const stale = status !== incoming || paid !== Number(s.amount_paid ?? paid);
    const history = [...i.history];
    if (status === "paid" && i.status !== "paid") history.push({ kind: "paid", at: now, detail: "Paid in full" });
    // Dec 9: with a "paid outside Stripe" claim waiting, who paid isn't known yet (the check, or a card that got there
    // first). It's said once Stripe's own payments are read (invoicePay.applyPayments → outsideOutcome).
    if (status === "paid" && i.status !== "paid" && !i.paidOutside?.pending) await audit(ctx, { kind: "paid", text: `paid invoice ${s.number ?? i.number ?? i.title}`, where: "Payments › Invoices", link: `/payments/invoices/${i._id}`, by: { name: i.billTo?.name || "A client", role: "Client" }, businessId: i.businessId });
    else if (status === "open" && paid > i.amountPaidCents) history.push({ kind: "part_paid", at: now, detail: `$${((paid - i.amountPaidCents) / 100).toFixed(2)} paid` });
    if (status === "void" && i.status !== "void") history.push({ kind: "voided", at: now });
    if (status === "uncollectible" && i.status !== "uncollectible") history.push({ kind: "uncollectible", at: now });
    // (A failed attempt goes into the history when its payments are read back, with Stripe's reason: invoicePay.sync.)
    await ctx.db.patch(i._id, {
      status,
      totalCents: Number(s.total ?? i.totalCents), amountPaidCents: paid, amountRemainingCents: stale ? i.amountRemainingCents : Number(s.amount_remaining ?? i.amountRemainingCents),
      ...(status === "paid" || paid > i.amountPaidCents ? { processing: false } : {}),
      // Keep a reason the portal already read from Stripe for this same attempt (within ten minutes).
      ...(eventType === "invoice.payment_failed" ? { lastFailure: i.lastFailure && now - i.lastFailure.at < 10 * 60_000 ? i.lastFailure : { at: now, message: "A payment attempt failed" }, processing: false } : {}),
      ...(status === "paid" && !i.paidAt ? { paidAt: stripePaidAt(s, now) } : {}),
      ...(status === "void" && !i.voidedAt ? { voidedAt: now } : {}),
      stripe: { ...i.stripe!, number: s.number ?? i.stripe!.number, hostedUrl: s.hosted_invoice_url ?? i.stripe!.hostedUrl, pdfUrl: s.invoice_pdf ?? i.stripe!.pdfUrl },
      history: history.slice(-60), updatedAt: now,
    });
    if (status === "paid" && i.status !== "paid") await whenNewlyPaid(ctx, i);
    if (i.storageId && status === "void" && i.status !== "void") await storageDropped(ctx, i, "voided");
    if (i.deliveryId && status === "void" && i.status !== "void") await deliveryDropped(ctx, i);
    return i._id;
  },
});

/** What happens once when an invoice becomes paid: Stripe telling us later (applyStripeInvoice) or paid the moment it
 *  was finalized because a credit balance covered it (recordSent; Nov 21 review P-c: that case used to skip the final
 *  files and the pipeline card). Called only on the change to paid, so it never runs twice. */
async function whenNewlyPaid(ctx: MutationCtx, i: Doc<"invoices">) {
  // Phase 5: a raw footage storage invoice paid keeps the footage a year.
  if (i.storageId) await storagePaid(ctx, i);
  if (i.deliveryId) await deliveryPaid(ctx, i); // Q6
  // A final invoice paid in full opens the project's final files (the Part A lock, now automatic).
  if (i.kind === "final" && i.projectId) {
    const p = await ctx.db.get(i.projectId);
    if (p && !p.deliveryUnlockedAt) {
      const told = await openDelivery(ctx, p);
      const now = await ctx.db.get(i._id);
      if (now) await ctx.db.patch(i._id, { history: [...now.history, { kind: told === null ? "delivery_waiting" : "delivery_opened", at: Date.now(), detail: told === null ? "No final files added yet; unlock them on the project's Delivery tab when they are" : "Final files opened for the client" }].slice(-60) });
    }
    // Phase 3: the final invoice paid moves the pipeline card to Paid (forward only, D60). Phase 6 master test B1: after
    // the files open, so the first delivery still counts as the first (a Paid card read as "delivered before" and the
    // raw-footage offer never came).
    await crmProject(ctx, i.projectId, "paid", `${i.number ?? "final invoice"} paid`);
  }
}

/** Invoice deleted in Stripe (a draft someone removed there): the portal's copy goes back to being a draft. */
export const stripeInvoiceDeleted = internalMutation({
  args: { accountId: v.string(), stripeId: v.string() },
  handler: async (ctx, { accountId, stripeId }) => {
    const i = await byStripe(ctx, accountId, stripeId);
    if (i && i.status === "sending") await ctx.db.patch(i._id, { status: "draft", stripe: undefined, sendError: "The draft was deleted in Stripe. Send again to make a new one.", updatedAt: Date.now() });
  },
});

/** For Settings › Payments: unpaid invoices that a disconnect would hide the Pay button on. */
export async function openCount(ctx: QueryCtx) {
  return (await ctx.db.query("invoices").collect()).filter((i) => i.status === "open").length;
}

export const dayMs = DAY;
