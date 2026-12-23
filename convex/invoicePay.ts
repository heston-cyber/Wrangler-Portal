// Phase 2 Part B, step 3 (D45): the client's side of an invoice.
//   - The invoice page: /i/<token>. The token is the invoice email's "View and pay" link, so it opens with or without
//     a portal account (like a share link); a signed-in client also finds it under Payments › Invoices.
//   - Pay: Stripe's Payment Element on that page confirms the invoice's own payment (its confirmation_secret), on the
//     business's connected account. Card details go from the browser to Stripe; the portal never sees them.
//   - After a payment (and on every invoice event from the Connect webhook) the portal reads the invoice's payments
//     back from Stripe: paid, processing (a bank payment clearing) or failed, each with "Visa •••• 4242".
//   - Send (the owner's confirm) emails the invoice (email 08) and posts "Invoice to pay" to the person's Inbox.
import { viewerOf, requireAll, ownerSideLooking } from "./lib/access";
import { sessionBlocked } from "./lib/sessionLock";
import { action, internalAction, internalMutation, internalQuery, query, focusBusiness, visit, forBusiness, mutation } from "./lib/functions";
import { v, ConvexError } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { getAuthUserId } from "@convex-dev/auth/server";
import { switchedOff } from "./emails";
import { claimHolds, displayStatus, outsideOutcome, outsidePayment, shownPayments, totals } from "./invoices";
import { invoicePrefix } from "./lib/invoiceNumber";
import { randomToken } from "./lib/hash";
import { SITE, siteHost } from "./lib/site";
import { stripeCall, StripeError, type StripeResult } from "./lib/stripeApi";
import { businessOf, clientOfEmail, hasAccess, postToInbox } from "./lib/inbox";
import { mailBrandOf } from "./lib/mail";
import { invoiceMail } from "./lib/mails";
import { didntGo, sendEmail } from "./lib/email";
import { afterPayments } from "./invoiceReminders";

const label = (p: { name: string; jobNumber?: string }) => (p.jobNumber ? `${p.jobNumber} ${p.name}` : p.name);
const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
export const payLink = (token: string) => `${SITE()}/i/${token}`;

async function byToken(ctx: QueryCtx | MutationCtx, token: string) {
  if (!TOKEN.test(token)) return null;
  const i = await visit(ctx, (db) => db.query("invoices").withIndex("by_pay_token", (q) => q.eq("payToken", token)).first());
  // Drafts never reach a client, and an invoice still being made in Stripe isn't theirs yet.
  return i && i.status !== "draft" && i.status !== "sending" ? i : null;
}

async function signedInEmail(ctx: QueryCtx | MutationCtx): Promise<{ email: string; name: string | null } | null> {
  const userId = await getAuthUserId(ctx);
  if (userId && (await sessionBlocked(ctx))) return null; // second review B
  const u = userId ? await ctx.db.get(userId) : null;
  if (u?.role === "guest") return null; // Phase 5b step 4: a call-sheet guest sees no billing (D127)
  return u?.email ? { email: String(u.email).toLowerCase(), name: (u.name as string | undefined) ?? null } : null;
}

/** Is this signed-in person one the invoice is for: the person billed, or one of the client's people with portal access? */
export async function isTheirs(ctx: QueryCtx | MutationCtx, i: Doc<"invoices">, email: string) {
  const biz = await businessOf(ctx, i);
  if (!biz || !(await hasAccess(ctx, biz, email))) return false;
  if (i.billTo.email.toLowerCase() === email) return true;
  return !!i.clientId && (await clientOfEmail(ctx, biz, email)) === i.clientId;
}

/** The invoice as the client sees it (no internal notes, no owner history). */
export async function clientView(ctx: QueryCtx, i: Doc<"invoices">) {
  const biz = i.businessId ? await ctx.db.get(i.businessId) : null;
  const project = i.projectId ? await ctx.db.get(i.projectId) : null;
  const connected = biz?.stripe?.status === "connected" && biz.stripe.accountId === i.stripe?.accountId;
  const status = displayStatus(i);
  const t = totals(i);
  return {
    token: i.payToken!, kind: i.kind, title: i.title, number: i.number ?? i.stripe?.number ?? "", status,
    billTo: i.billTo, project: project ? label(project) : null, lines: i.lines.map((l) => ({ id: l.id, description: l.description, qty: l.qty, unitCents: l.unitCents })), discountCents: i.discountCents ?? 0, taxPercent: i.taxPercent ?? 0,
    memo: i.memo ?? "", dueDate: i.dueDate, sentAt: i.issuedAt ?? i.sentAt ?? i.createdAt, paidAt: i.paidAt ?? null, voidedAt: i.voidedAt ?? null,
    subtotalCents: t.subtotal, totalCents: i.totalCents, amountPaidCents: i.amountPaidCents, amountRemainingCents: i.amountRemainingCents,
    payments: shownPayments(i), paidOutside: !!outsidePayment(i), // Dec 9: a payment recorded outside Stripe shows as a row; its receipt doesn't say Stripe took it
    lastFailure: status === "failed" ? i.lastFailure?.message ?? null : null,
    // Pay shows only while Stripe can take it: the invoice is open, nothing is clearing, and the business is still connected.
    canPay: i.status === "open" && !i.processing && i.amountRemainingCents > 0 && !!connected && !claimHolds(i), // Dec 9: not while it's being recorded as paid outside Stripe
    hostedUrl: i.status === "open" && connected ? i.stripe?.hostedUrl ?? null : null,
    pdfUrl: i.stripe?.pdfUrl ?? null,
    testMode: i.stripe ? !i.stripe.livemode : false,
    business: biz ? {
      name: biz.name, legalName: biz.legalName ?? null, prefix: invoicePrefix(biz.name), email: biz.replyTo ?? null, address: biz.address ?? null, phone: biz.phone ?? null, privacyUrl: biz.privacyUrl ?? null,
      logoUrl: biz.logoFileId ? await ctx.storage.getUrl(biz.logoFileId) : null,
      logoLightUrl: biz.logoLightFileId ? await ctx.storage.getUrl(biz.logoLightFileId) : null, // for the PDFs
      ein: i.ein ?? null, // Nov 21 (Heston): the EIN the invoice was made with, on its page and receipt (security review #2)
    } : { name: "", legalName: null, prefix: "", email: null, address: null, privacyUrl: null, logoUrl: null, logoLightUrl: null, ein: null },
  };
}
export type ClientInvoice = Awaited<ReturnType<typeof clientView>>;

// ---------- the client's pages ----------

/** /i/<token>: the invoice page. Anyone with the link (it's the one in their email), signed in or not. */
export const page = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const i = await byToken(ctx, token);
    if (!i) return null;
    focusBusiness(ctx, i.businessId);
    return await clientView(ctx, i);
  },
});

/** Payments › Invoices for a signed-in client: the invoices billed to them, or to the client they're one of. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await signedInEmail(ctx);
    if (!me || (await viewerOf(ctx)).kind === "vendor") return []; // Nov 2: the vendor side sees no client billing
    // Billed to them, or to a client they're one of (looked up by index, so no other client's invoice is read).
    const seen = new Map<string, Doc<"invoices">>();
    for (const i of await ctx.db.query("invoices").withIndex("by_bill_email", (q) => q.eq("billTo.email", me.email)).collect()) seen.set(i._id, i);
    for (const cp of await ctx.db.query("clientPeople").withIndex("by_email", (q) => q.eq("email", me.email)).collect()) {
      if (cp.removedAt) continue;
      for (const i of await ctx.db.query("invoices").withIndex("by_client", (q) => q.eq("clientId", cp.clientId)).collect()) seen.set(i._id, i);
    }
    const out = [];
    for (const i of [...seen.values()].sort((a, b) => b.updatedAt - a.updatedAt)) {
      // D-g: not on their portal until emailed; Heston (Nov 21, decision 2): once they've paid it, it shows as their receipt.
      if (i.status === "draft" || i.status === "sending" || !i.payToken || (i.quiet && i.status !== "paid")) continue;
      if (!(await isTheirs(ctx, i, me.email))) continue;
      const project = i.projectId ? await ctx.db.get(i.projectId) : null;
      out.push({
        token: i.payToken, title: i.title, number: i.number ?? "", status: displayStatus(i), project: project ? label(project) : null,
        totalCents: i.totalCents, amountPaidCents: i.amountPaidCents, amountRemainingCents: i.amountRemainingCents, dueDate: i.dueDate,
        paidAt: i.paidAt ?? null, voidedAt: i.voidedAt ?? null, processingSince: (i.payments ?? []).find((p) => p.status === "processing")?.at ?? null,
      });
    }
    return out;
  },
});

/** "Viewed {date}" in the owner's history: the first time someone other than the owner opens the invoice page. */
export const markViewed = mutation({ whenReadOnly: true,
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const i = await byToken(ctx, token);
    if (!i || i.viewedAt) return null;
    if (await ownerSideLooking(ctx, i.billTo.email)) return null; // Phase 6 sweep L7: the owner's side checking the client's page isn't the client viewing it
    focusBusiness(ctx, i.businessId);
    const me = await signedInEmail(ctx);
    const now = Date.now();
    await ctx.db.patch(i._id, { viewedAt: now, history: [...i.history, { kind: "viewed", at: now, detail: me?.name ?? i.billTo.name }].slice(-60) });
    return null;
  },
});

// ---------- paying ----------

export const payTarget = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const i = await byToken(ctx, token);
    if (!i || !i.stripe) return null;
    const biz = i.businessId ? await ctx.db.get(i.businessId) : null;
    return {
      invoiceId: i._id, accountId: i.stripe.accountId, stripeId: i.stripe.invoiceId, businessId: i.businessId ?? null, syncedAt: i.syncedAt ?? 0,
      open: i.status === "open" && !i.processing && i.amountRemainingCents > 0 && !claimHolds(i), // Dec 9 (review H1): no payment starts while it's being recorded as paid outside Stripe
      connected: biz?.stripe?.status === "connected" && biz.stripe.accountId === i.stripe.accountId,
      walletsReady: !!(biz?.stripe?.domain?.ok && biz.stripe.domain.name === siteHost()),
    };
  },
});

/** Pay: what the Payment Element needs (the invoice payment's client secret, the business's connected account, the
 *  platform's publishable key). Nothing is charged here; the browser confirms the payment with Stripe directly. */
export const start = action({
  args: { token: v.string() },
  handler: async (ctx, { token }): Promise<{ clientSecret: string; accountId: string; publishableKey: string; amountCents: number }> => {
    const t = await ctx.runQuery(internal.invoicePay.payTarget, { token });
    if (!t) throw new ConvexError("This invoice isn't here.");
    if (!t.connected) throw new ConvexError("This invoice can't be paid here right now. Use the link in your email, or reply to it.");
    if (!t.open) throw new ConvexError("There's nothing to pay on this invoice.");
    const publishableKey = process.env.STRIPE_PUBLISHABLE_KEY ?? "";
    if (!/^pk_(test|live)_/.test(publishableKey)) throw new ConvexError("Paying in the portal isn't switched on yet. Use \"Pay on Stripe instead\".");
    // A business connected before this was added: register the portal's address now, so Apple Pay, Google Pay and
    // Link can show. It never throws; card and bank payments work either way.
    if (!t.walletsReady && t.businessId) await forBusiness(ctx, t.businessId).runAction(internal.payments.ensureDomain, { businessId: t.businessId, accountId: t.accountId });
    try {
      const inv = await stripeCall("GET", `invoices/${t.stripeId}`, { account: t.accountId, form: { expand: ["confirmation_secret"] } });
      if (inv.status !== "open") throw new ConvexError("There's nothing to pay on this invoice.");
      const secret = inv.confirmation_secret?.client_secret as string | undefined;
      if (!secret) throw new ConvexError("Stripe didn't give a payment for this invoice. Use \"Pay on Stripe instead\".");
      return { clientSecret: secret, accountId: t.accountId, publishableKey, amountCents: Number(inv.amount_remaining ?? 0) };
    } catch (e) {
      if (e instanceof ConvexError) throw e;
      throw new ConvexError(e instanceof StripeError ? e.message : "Couldn't reach Stripe. Try again.");
    }
  },
});

/** After the Payment Element returns (or the bank redirect comes back): read the invoice and its payments from Stripe. */
export const refresh = action({ whenReadOnly: true,
  args: { token: v.string() },
  handler: async (ctx, { token }): Promise<null> => {
    const t = await ctx.runQuery(internal.invoicePay.payTarget, { token });
    if (!t) return null;
    // Anyone with the link can press this: at most one read from Stripe every few seconds per invoice.
    if (Date.now() - t.syncedAt < 4000) return null;
    // Run as the invoice's own business, so a client of several businesses isn't left ambiguous.
    await forBusiness(ctx, t.businessId).runAction(internal.invoicePay.sync, { accountId: t.accountId, stripeId: t.stripeId });
    return null;
  },
});

const BRAND: Record<string, string> = { visa: "Visa", mastercard: "Mastercard", amex: "Amex", discover: "Discover", diners: "Diners", jcb: "JCB", unionpay: "UnionPay" };
/** "Visa •••• 4242", "Bank •••• 6789", "Link": how a payment shows on the invoice and receipt. */
export function methodLabel(pm: StripeResult | null | undefined): string {
  if (!pm || typeof pm !== "object") return "Payment";
  if (pm.type === "card" && pm.card) return `${BRAND[pm.card.brand] ?? "Card"} •••• ${pm.card.last4}`;
  if (pm.type === "us_bank_account" && pm.us_bank_account) return `Bank •••• ${pm.us_bank_account.last4}`;
  if (pm.type === "link") return "Link";
  return pm.type ? String(pm.type).replace(/_/g, " ").replace(/^./, (c: string) => c.toUpperCase()) : "Payment";
}

/** One invoice's payments, as the portal keeps them: paid, processing or failed (an attempt that wasn't charged). */
export type Failure = { at: number; message: string; key: string };
export function paymentsFrom(list: StripeResult[]): { payments: NonNullable<Doc<"invoices">["payments"]>; failure: Failure | null; processing: boolean } {
  const payments: NonNullable<Doc<"invoices">["payments"]> = [];
  let failure: Failure | null = null;
  for (const ip of list) {
    const pi = ip.payment?.payment_intent;
    if (!pi || typeof pi !== "object") continue;
    const at = Number(ip.status_transitions?.paid_at ?? pi.created ?? ip.created ?? 0) * 1000;
    const method = methodLabel(pi.payment_method ?? pi.last_payment_error?.payment_method);
    // Dec 9 (review M5): a row counts as paid when its payment went through; one whose payment was never made (an
    // invoice paid outside Stripe leaves its own unpaid) doesn't, whatever the row itself says.
    if (pi.status === "succeeded" || (ip.status === "paid" && !["canceled", "requires_payment_method", "requires_confirmation", "requires_action"].includes(String(pi.status)))) {
      // Second 5e review: the charge says what's been refunded so far (a refund whose event came before the first sync).
      const ch = typeof pi.latest_charge === "object" && pi.latest_charge ? pi.latest_charge : null;
      const refunded = Number(ch?.amount_refunded ?? 0);
      payments.push({ id: String(pi.id), at, method, cents: Number(ip.amount_paid ?? pi.amount_received ?? pi.amount ?? 0), status: "paid", ...(refunded > 0 ? { refundedCents: refunded } : {}) });
    }
    else if (pi.status === "processing") payments.push({ id: String(pi.id), at, method, cents: Number(pi.amount ?? ip.amount_requested ?? 0), status: "processing" });
    else if (pi.last_payment_error) {
      // Each failed attempt is its own charge: the payment and charge ids name it (a bank payment fails days after it
      // started, so no timestamp on the payment says when it failed).
      const charge = typeof pi.latest_charge === "object" && pi.latest_charge ? pi.latest_charge : null;
      const when = Number(charge?.created ?? pi.last_payment_error.payment_method?.created ?? pi.created ?? 0) * 1000;
      payments.push({ id: String(pi.id), at: when, method, cents: Number(pi.amount ?? 0), status: "failed" });
      const key = `${pi.id}:${charge?.id ?? pi.last_payment_error.charge ?? "pm"}`;
      if (!failure || when >= failure.at) failure = { at: when, key, message: String(charge?.failure_message ?? pi.last_payment_error.message ?? "The payment didn't go through.").slice(0, 200) };
    }
  }
  payments.sort((a, b) => a.at - b.at);
  return { payments, failure, processing: payments.some((p) => p.status === "processing") };
}

/** Reads one invoice and its payments from Stripe and copies them onto the portal's invoice. Run after a payment and
 *  on every invoice event from the webhook. */
export const sync = internalAction({
  args: { accountId: v.string(), stripeId: v.string() },
  handler: async (ctx, { accountId, stripeId }): Promise<null> => {
    const inv = await stripeCall("GET", `invoices/${stripeId}`, { account: accountId });
    const list = await stripeCall("GET", "invoice_payments", { account: accountId, form: { invoice: stripeId, limit: 20, expand: ["data.payment.payment_intent.payment_method", "data.payment.payment_intent.latest_charge"] } });
    await ctx.runMutation(internal.invoices.applyStripeInvoice, { accountId, invoice: inv });
    await ctx.runMutation(internal.invoicePay.applyPayments, { accountId, stripeId, ...paymentsFrom((list.data ?? []) as StripeResult[]) });
    return null;
  },
});

/** Refunds and disputes (charge.refunded, charge.dispute.*): matched to the invoice by the payment they belong to.
 *  The portal only records them; refunds are made, and disputes answered, in Stripe. */
export const applyChargeEvent = internalMutation({
  args: { accountId: v.string(), type: v.string(), object: v.any() },
  handler: async (ctx, { accountId, type, object }) => {
    const o = object as StripeResult;
    const pi = String(o.payment_intent ?? "");
    if (!pi) return null;
    // The payment intent id is only on the invoice's own payments list, so look through that Stripe account's invoices.
    const i = (await ctx.db.query("invoices").withIndex("by_account", (q) => q.eq("stripe.accountId", accountId)).collect()).find((x) => (x.payments ?? []).some((p) => p.id === pi));
    if (!i) return null;
    const now = Date.now();
    const money = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    if (type === "charge.refunded") {
      const refunded = Number(o.amount_refunded ?? 0);
      // Second 5e review: events can arrive out of order; the refunded amount only goes up.
      const payments = (i.payments ?? []).map((p) => (p.id === pi ? { ...p, refundedCents: Math.max(p.refundedCents ?? 0, refunded) } : p));
      const total = payments.reduce((s, p) => s + (p.refundedCents ?? 0), 0);
      if (total === (i.refundedCents ?? 0)) return null;
      await ctx.db.patch(i._id, { payments, refundedCents: total, history: [...i.history, { kind: "refunded", at: now, detail: `${money(total - (i.refundedCents ?? 0))} refunded in Stripe` }].slice(-60), updatedAt: now });
      return null;
    }
    if (type.startsWith("charge.dispute.")) {
      const status = String(o.status ?? "needs_response");
      const closed = type === "charge.dispute.closed";
      // Phase 6 sweep L2 (and its review): the same dispute's event delivered twice doesn't write the line twice, and a
      // late "created" for a dispute already closed doesn't open it again. Another dispute (a second charge) is its own.
      const did = o.id ? String(o.id) : undefined;
      const same = !!did && i.disputed?.id === did;
      if (same && (i.disputed!.status === status || (!closed && i.history.some((h) => h.kind === "dispute_closed" && h.at >= i.disputed!.at)))) return null;
      await ctx.db.patch(i._id, {
        disputed: { at: now, status, cents: Number(o.amount ?? 0), ...(o.reason ? { reason: String(o.reason) } : {}), ...(did ? { id: did } : {}) },
        history: [...i.history, { kind: closed ? "dispute_closed" : "disputed", at: now, detail: closed ? (status === "won" ? "Dispute won" : status === "lost" ? "Dispute lost" : `Dispute ${status}`) : `${money(Number(o.amount ?? 0))} disputed${o.reason ? ` (${String(o.reason).replace(/_/g, " ")})` : ""}. Respond in Stripe.` }].slice(-60),
        updatedAt: now,
      });
    }
    return null;
  },
});

export const applyPayments = internalMutation({
  args: { accountId: v.string(), stripeId: v.string(), payments: v.any(), failure: v.any(), processing: v.boolean() },
  handler: async (ctx, a) => {
    const i = await ctx.db.query("invoices").withIndex("by_stripe", (q) => q.eq("stripe.invoiceId", a.stripeId)).first();
    if (!i || i.stripe?.accountId !== a.accountId) return null;
    // 5e review M4 (Nov 6): Stripe's payments list doesn't carry refunds; what charge.refunded recorded on each payment
    // is kept by its id (it used to be wiped by the next sync, and the next refund then shrank the refunded total).
    // Second 5e review: the larger of what's recorded and what Stripe's charge says, so a refund never goes back down.
    const refunds = new Map((i.payments ?? []).filter((p) => p.refundedCents).map((p) => [p.id, p.refundedCents!]));
    const payments = (a.payments as NonNullable<Doc<"invoices">["payments"]>).map((p) => {
      const r = Math.max(refunds.get(p.id) ?? 0, p.refundedCents ?? 0);
      return r > 0 ? { ...p, refundedCents: r } : p;
    });
    const refundTotal = payments.reduce((t, p) => t + (p.refundedCents ?? 0), 0);
    const failure = a.failure as Failure | null;
    const now = Date.now();
    const history = [...i.history];
    // A failed attempt is new when its payment/charge isn't the one already recorded (the webhook's general "a payment
    // attempt failed" has no key, so it's replaced by Stripe's reason). Its time is when the portal learned of it.
    const newFail = !!failure && i.status === "open" && failure.key !== i.lastFailure?.key;
    const recorded = newFail ? { at: i.lastFailure && !i.lastFailure.key && now - i.lastFailure.at < 10 * 60_000 ? i.lastFailure.at : now, message: failure!.message, key: failure!.key } : null;
    if (recorded) history.push({ kind: "failed", at: recorded.at, detail: recorded.message });
    const startedProcessing = a.processing && !i.processing && i.status === "open";
    if (startedProcessing) history.push({ kind: "processing", at: now, detail: payments.find((p) => p.status === "processing")?.method });
    const moreRefunded = refundTotal > (i.refundedCents ?? 0);
    // Dec 9: a waiting "paid outside Stripe" claim settles now that Stripe's own payments are known (or is dropped).
    const outside = await outsideOutcome(ctx, i, payments.filter((p) => p.status === "paid").reduce((t, p) => t + p.cents, 0), now);
    if (outside?.paidDetail) { for (let k = history.length - 1; k >= 0; k--) if (history[k].kind === "paid") { history[k] = { ...history[k], ...outside.paidDetail }; break; } }
    if (outside?.note) history.push(outside.note);
    if (moreRefunded) history.push({ kind: "refunded", at: now, detail: `$${((refundTotal - (i.refundedCents ?? 0)) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} refunded in Stripe` });
    await ctx.db.patch(i._id, {
      payments, processing: i.status === "paid" ? false : a.processing, ...(outside?.patch ?? {}),
      ...(recorded ? { lastFailure: recorded } : {}), ...(moreRefunded ? { refundedCents: refundTotal } : {}),
      history: history.slice(-60), syncedAt: now, updatedAt: now,
    });
    // Step 4: a receipt and "Payment received" for each new payment; the failed-payment email for a new failure.
    await afterPayments(ctx, i, payments, recorded);
    return null;
  },
});

// ---------- the owner's side ----------

/** The owner's "Client's page" link: the invoice page as the client sees it (made now for an invoice sent before step 3). */
export const ownerLink = mutation({ whenReadOnly: true,
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }) => {
    await requireAll(ctx, "payments"); // Phase 5e: the owner, or Payments on
    const i = await ctx.db.get(invoiceId);
    if (!i || i.status === "draft" || i.status === "sending") throw new ConvexError("Send the invoice first.");
    const token = i.payToken ?? randomToken(18);
    if (!i.payToken) await ctx.db.patch(i._id, { payToken: token });
    return payLink(token);
  },
});

// ---------- the invoice email (08) and the Inbox item ----------

/** Called when Send succeeds: gives the invoice its link, posts "Invoice to pay" to the person's Inbox, and schedules
 *  the email. One of each per invoice, however often it runs. */
export async function announceSent(ctx: MutationCtx, i: Doc<"invoices">): Promise<string> {
  const token = i.payToken ?? randomToken(18);
  if (!i.payToken) await ctx.db.patch(i._id, { payToken: token });
  const biz = await businessOf(ctx, i);
  if (biz) {
    const amount = `$${(i.amountRemainingCents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    await postToInbox(ctx, {
      businessId: biz, clientId: i.clientId, email: i.billTo.email, kind: "invoice", title: `Invoice ${i.number ?? ""} · ${amount}`.replace("  ", " "),
      text: `${i.title} · due ${new Date(`${i.dueDate}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`,
      link: `/i/${token}`, linkLabel: "Pay", source: { module: "payments", id: i._id }, key: `invoice:${i._id}`,
    });
  }
  await ctx.scheduler.runAfter(0, internal.invoicePay.sendInvoiceEmail, { invoiceId: i._id });
  return token;
}

export const invoiceEmailData = internalQuery({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }) => {
    const i = await ctx.db.get(invoiceId);
    if (!i || i.status !== "open" || !i.payToken) return null;
    const project = i.projectId ? await ctx.db.get(i.projectId) : null;
    return {
      to: i.billTo.email, name: i.billTo.name, number: i.number ?? "", title: i.title, project: project ? label(project) : null,
      amountCents: i.amountRemainingCents, dueDate: i.dueDate, memo: i.memo ?? null, link: payLink(i.payToken),
      brand: await mailBrandOf(ctx, i.businessId ?? null),
    };
  },
});

export const claimEmail = internalMutation({
  args: { key: v.string(), to: v.string(), kind: v.optional(v.string()), businessId: v.optional(v.id("businesses")) },
  handler: async (ctx, { key, to, kind, businessId }): Promise<boolean | "off"> => {
    if (kind && (await switchedOff(ctx, to, kind, businessId))) return "off"; // Nov 2: Settings › Notifications
    if (await ctx.db.query("emailLog").withIndex("by_key", (q) => q.eq("key", key)).unique()) return false;
    await ctx.db.insert("emailLog", { key, kind: kind ?? "invoice", to, at: Date.now() });
    return true;
  },
});

/** Email 08 · Invoice sent: "Here's invoice {number} …" with "View and pay". It isn't an optional email, so there's no
 *  unsubscribe line (as with signing emails). */
export const sendInvoiceEmail = internalAction({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, { invoiceId }): Promise<{ sent: boolean }> => {
    const d = await ctx.runQuery(internal.invoicePay.invoiceEmailData, { invoiceId });
    if (!d) return { sent: false };
    const key = `invoice-sent:${invoiceId}`;
    if (!(await ctx.runMutation(internal.invoicePay.claimEmail, { key, to: d.to }))) return { sent: false };
    const m = invoiceMail(d.brand, d);
    try {
      const id = await sendEmail({ from: m.from, to: d.to, subject: m.subject, text: m.text, html: m.html, tag: "invoice", replyTo: d.brand.replyTo, business: d.brand.businessId ?? null }, ctx);
      if (didntGo(id)) { await ctx.runMutation(internal.emails.unclaim, { key, quiet: true }); return { sent: false }; } // MT4: they can send it again later
      await ctx.runMutation(internal.emails.sent, { key, resendId: id || "sent" });
      const held = id === "held"; // the preview only emails the addresses it's allowed to
      if (!held) await ctx.runMutation(internal.emails.markInboxEmailed, { key: `invoice:${invoiceId}`, email: d.to });
      await ctx.runMutation(internal.invoicePay.noteEmailed, { invoiceId, to: d.to, held });
      return { sent: true };
    } catch (e) {
      await ctx.runMutation(internal.emails.unclaim, { key });
      throw e;
    }
  },
});

export const noteEmailed = internalMutation({
  args: { invoiceId: v.id("invoices"), to: v.string(), held: v.optional(v.boolean()) },
  handler: async (ctx, { invoiceId, to, held }) => {
    const i = await ctx.db.get(invoiceId);
    if (i) await ctx.db.patch(invoiceId, { history: [...i.history, { kind: held ? "email_held" : "emailed", at: Date.now(), detail: to }].slice(-60) });
    return null;
  },
});

export type { Id };
