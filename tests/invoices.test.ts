// Phase 2 Part B, step 2: invoices (owner side). Stripe is a stand-in fetch that remembers what it was asked to make.
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { signForTest } from "../convex/lib/stripeApi";
import { totals } from "../convex/invoices";

const api = anyApi;
const internal = anyApi;
const modules = import.meta.glob("../convex/**/*.ts");
const SECRET = "whsec_inv";

beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.STRIPE_PLATFORM_KEY = "sk_test_platform";
  process.env.STRIPE_CONNECT_WEBHOOK_SECRET = SECRET;
});
afterEach(() => vi.unstubAllGlobals());

type Call = { method: string; path: string; form: Record<string, string>; account: string | null };
function fakeStripe(opts: { totalOverride?: number; oob?: "zero" | "total" | "refuse" | "lost" } = {}) {
  const calls: Call[] = [];
  const invoices = new Map<string, { id: string; total: number; status: string; number?: string; customer: string }>();
  // Dec 9: what Stripe itself holds. rows: its payments on the invoice; cardPays(): a card pays it in full; down: unreachable.
  const ctl = {
    rows: [] as unknown[], down: false,
    cardPays(id = "in_1", cents?: number) { const inv = invoices.get(id)!; const amount = cents ?? inv.total; if (amount >= inv.total) inv.status = "paid"; ctl.rows.push(cardRow(`pi_${ctl.rows.length + 1}`, amount)); },
  };
  (calls as Call[] & { ctl: typeof ctl }).ctl = ctl;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const h = (init.headers ?? {}) as Record<string, string>;
    const path = url.replace("https://api.stripe.com/v1/", "").replace(/\?.*$/, "");
    const form = Object.fromEntries(new URLSearchParams(String(init.body ?? "")));
    calls.push({ method: init.method ?? "GET", path, form, account: h["Stripe-Account"] ?? null });
    const ok = (o: unknown) => new Response(JSON.stringify(o));
    if (path === "customers") return ok({ id: "cus_1" });
    if (path === "accounts/acct_A") return ok({ id: "acct_A", capabilities: { card_payments: "active", us_bank_account_ach_payments: "active", link_payments: "inactive" } });
    if (path === "tax_rates") return ok({ id: "txr_1" });
    if (path === "invoices") { const inv = { id: `in_${invoices.size + 1}`, total: 0, status: "draft", customer: form.customer }; invoices.set(inv.id, inv); return ok(inv); }
    if (path === "invoiceitems") { const inv = invoices.get(form.invoice)!; inv.total += Number(form.amount); return ok({ id: "ii" }); }
    if (path === "invoice_payments") return ok({ data: ctl.rows });
    const m = /^invoices\/(in_\d+)(\/(finalize|void|pay))?$/.exec(path);
    if (m) {
      const inv = invoices.get(m[1])!;
      if (form.number) inv.number = form.number;
      if (m[3] === "finalize") inv.status = "open";
      if (m[3] === "void") inv.status = "void";
      // Dec 9: paid outside Stripe. Stripe marks it paid and takes nothing; what it reports as paid isn't relied on
      // (zero: nothing; total: the whole amount). refuse: Stripe says no. lost: it happens, but the answer never arrives.
      if (m[3] === "pay") {
        if (form.paid_out_of_band !== "true") return new Response(JSON.stringify({ error: { message: "a charge would be attempted" } }), { status: 400 });
        if (inv.status === "paid") return new Response(JSON.stringify({ error: { message: "Invoice is already paid" } }), { status: 400 });
        if (ctl.down) throw new Error("ECONNRESET");
        if (opts.oob === "refuse") return new Response(JSON.stringify({ error: { message: "no" } }), { status: 400 });
        inv.status = "paid";
        if (opts.oob === "lost") throw new Error("socket hang up");
      }
      const total = opts.totalOverride ?? inv.total;
      if (ctl.down) throw new Error("ECONNRESET");
      const byCard = (ctl.rows as Array<{ amount_paid: number }>).reduce((t, r) => t + r.amount_paid, 0);
      if (inv.status === "paid") return ok({ ...inv, total, amount_paid: opts.oob === "total" ? total : byCard, amount_remaining: 0, status_transitions: { paid_at: Math.floor(Date.now() / 1000) }, livemode: false, hosted_invoice_url: `https://invoice.stripe.com/${inv.id}`, invoice_pdf: `https://pay.stripe.com/${inv.id}.pdf` });
      return ok({ ...inv, total, amount_paid: 0, amount_remaining: total, livemode: false, hosted_invoice_url: `https://invoice.stripe.com/${inv.id}`, invoice_pdf: `https://pay.stripe.com/${inv.id}.pdf` });
    }
    return new Response(JSON.stringify({ error: { message: `unexpected ${path}` } }), { status: 400 });
  }));
  return calls as Call[] & { ctl: typeof ctl };
}
/** One of Stripe's own payments on an invoice (a card that went through), as invoice_payments lists it. */
const cardRow = (id: string, cents: number, at = Date.parse("2026-11-20T18:00:00Z")) => ({ status: "paid", amount_paid: cents, status_transitions: { paid_at: Math.floor(at / 1000) },
  payment: { payment_intent: { id, status: "succeeded", amount: cents, amount_received: cents, created: Math.floor(at / 1000), payment_method: { type: "card", card: { brand: "visa", last4: "4242" } }, latest_charge: null } } });

async function world() {
  const t = convexTest(schema, modules);
  const w = await t.run(async (ctx) => {
    const sess = async (userId: Id<"users">) => `${userId}|${await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 3_600_000 })}`;
    const stripe = { accountId: "acct_A", status: "connected" as const, chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true, livemode: false, startedAt: 0, checkedAt: 0 };
    const A = await ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0, stripe });
    const B = await ctx.db.insert("businesses", { slug: "other", name: "Other Films", createdAt: 1 });
    const heston = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
    await ctx.db.insert("memberships", { businessId: A, email: "heston@wranglerproductions.com", userId: heston, role: "owner", createdAt: 0 });
    const boss = await ctx.db.insert("users", { email: "boss@other.example", name: "Boss", role: "owner" });
    await ctx.db.insert("memberships", { businessId: B, email: "boss@other.example", userId: boss, role: "owner", createdAt: 1 });
    const maya = await ctx.db.insert("users", { email: "maya@harbor.example", name: "Maya", role: "client" });
    await ctx.db.insert("memberships", { businessId: A, email: "maya@harbor.example", userId: maya, role: "client", createdAt: 0 });
    const harbor = await ctx.db.insert("clients", { businessId: A, name: "Harbor Coffee", createdAt: 0 });
    await ctx.db.insert("clientPeople", { businessId: A, clientId: harbor, email: "maya@harbor.example", name: "Maya Brooks", role: "signer", createdAt: 0 });
    const p = await ctx.db.insert("projects", { businessId: A, name: "Launch", jobNumber: "26127", client: "Harbor Coffee", clientId: harbor, createdAt: 0 });
    await ctx.db.insert("deliveryFiles", { businessId: A, projectId: p, name: "Final.mov", kind: "dropbox", dropboxPath: "/Final.mov", createdAt: 0 });
    return { A, B, harbor, p, hestonSub: await sess(heston), bossSub: await sess(boss), mayaSub: await sess(maya) };
  });
  return { t, ...w, heston: t.withIdentity({ subject: w.hestonSub }), boss: t.withIdentity({ subject: w.bossSub }), maya: t.withIdentity({ subject: w.mayaSub }) };
}

const due = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
const draft = (w: Awaited<ReturnType<typeof world>>, extra: Record<string, unknown> = {}) => ({
  clientId: w.harbor, projectId: w.p, kind: "final", title: "Final invoice", billTo: { name: "Maya Brooks", email: "Maya@Harbor.example", company: "Harbor Coffee" },
  lines: [{ id: "a", description: "Final payment · 26127 Launch", qty: 1, unitCents: 450000 }, { id: "b", description: "Extra round", qty: 2, unitCents: 25000 }],
  dueDate: due, memo: "Thank you, Maya.", ...extra,
});

describe("totals", () => {
  test("subtotal, discount, then tax on what's left", () => {
    expect(totals({ lines: [{ qty: 2, unitCents: 1000 }, { qty: 1, unitCents: 500 }], discountCents: 500, taxPercent: 10 })).toEqual({ subtotal: 2500, discount: 500, tax: 200, total: 2200 });
    expect(totals({ lines: [{ qty: 1, unitCents: 100 }], discountCents: 900 })).toMatchObject({ discount: 100, total: 0 });
  });
});

describe("drafts and sending", () => {
  test("a draft lives only in the portal; Send makes it in the business's Stripe account with its number, then finalizes", async () => {
    const w = await world();
    const calls = fakeStripe();
    const id = await w.heston.mutation(api.invoices.saveDraft, draft(w));
    expect(calls).toHaveLength(0);
    let inv = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(inv).toMatchObject({ status: "draft", totalCents: 500000, number: null, billTo: { email: "maya@harbor.example" } });

    expect(await w.heston.action(api.invoices.send, { invoiceId: id })).toEqual({ number: "WRNGLR-0001" });
    // Everything on the connected account (reading which payment methods it has is the platform reading the account).
    expect(calls.filter((c) => !c.path.startsWith("accounts/")).every((c) => c.account === "acct_A")).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST customers", "GET accounts/acct_A", "POST invoices", "POST invoiceitems", "POST invoiceitems", "POST invoices/in_1", "GET invoices/in_1", "POST invoices/in_1/finalize",
    ]);
    const create = calls[2].form;
    expect(create).toMatchObject({ collection_method: "send_invoice", auto_advance: "false", description: "Thank you, Maya.", "metadata[portal_invoice]": id,
      "payment_settings[payment_method_types][0]": "card", "payment_settings[payment_method_types][1]": "us_bank_account" });
    expect(create["payment_settings[payment_method_types][2]"]).toBeUndefined(); // Link isn't switched on for this account
    expect(calls[4].form).toMatchObject({ amount: "50000", description: "Extra round (2 × $250.00)" });
    expect(calls[5].form).toEqual({ number: "WRNGLR-0001" });
    expect(calls.some((c) => /\/send$/.test(c.path))).toBe(false); // Stripe's own email stays off
    inv = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(inv).toMatchObject({ status: "due", number: "WRNGLR-0001", stripe: { invoiceId: "in_1", hostedUrl: "https://invoice.stripe.com/in_1" } });
    expect(inv.history.map((h: { kind: string }) => h.kind)).toEqual(["created", "sent"]);

    // Sent invoices don't change, and can't be sent twice.
    await expect(w.heston.mutation(api.invoices.saveDraft, { invoiceId: id, ...draft(w) })).rejects.toThrow(/Only drafts/);
    await expect(w.heston.action(api.invoices.send, { invoiceId: id })).rejects.toThrow(/already/);
    // The next one counts on; the customer is reused.
    const id2 = await w.heston.mutation(api.invoices.saveDraft, draft(w, { kind: "other", title: "Extra shoot day" }));
    const calls2 = fakeStripe();
    expect(await w.heston.action(api.invoices.send, { invoiceId: id2 })).toEqual({ number: "WRNGLR-0002" });
    expect(calls2.some((c) => c.path === "customers")).toBe(false);
  });

  test("checks before sending: Stripe connected, a real total, a due date ahead; a failed send goes back to draft and keeps its number", async () => {
    const w = await world();
    fakeStripe();
    const small = await w.heston.mutation(api.invoices.saveDraft, draft(w, { lines: [{ id: "a", description: "Tiny", qty: 1, unitCents: 10 }] }));
    await expect(w.heston.action(api.invoices.send, { invoiceId: small })).rejects.toThrow(/at least \$0.50/);
    const past = await w.heston.mutation(api.invoices.saveDraft, draft(w, { dueDate: "2020-01-01" }));
    await expect(w.heston.action(api.invoices.send, { invoiceId: past })).rejects.toThrow(/due date has passed/);

    // Stripe's total disagrees: nothing is finalized; the draft keeps its number for the retry.
    const calls = fakeStripe({ totalOverride: 1 });
    const id = await w.heston.mutation(api.invoices.saveDraft, draft(w));
    await expect(w.heston.action(api.invoices.send, { invoiceId: id })).rejects.toThrow(/doesn't match/);
    expect(calls.some((c) => c.path.endsWith("/finalize"))).toBe(false);
    const back = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(back).toMatchObject({ status: "draft", number: "WRNGLR-0001" });
    expect(back.sendError).toMatch(/doesn't match/);

    await w.t.run(async (ctx) => { await ctx.db.patch(w.A, { stripe: undefined }); });
    await expect(w.heston.action(api.invoices.send, { invoiceId: id })).rejects.toThrow(/Connect Stripe first/);
  });

  test("void: only an unpaid sent invoice; a draft is deleted instead", async () => {
    const w = await world();
    fakeStripe();
    const id = await w.heston.mutation(api.invoices.saveDraft, draft(w));
    await expect(w.heston.action(api.invoices.voidInvoice, { invoiceId: id })).rejects.toThrow(/delete it instead/);
    await w.heston.action(api.invoices.send, { invoiceId: id });
    await w.heston.action(api.invoices.voidInvoice, { invoiceId: id });
    expect(await w.heston.query(api.invoices.get, { invoiceId: id })).toMatchObject({ status: "void" });
    const d = await w.heston.mutation(api.invoices.saveDraft, draft(w));
    await w.heston.mutation(api.invoices.deleteDraft, { invoiceId: d });
    expect(await w.heston.query(api.invoices.get, { invoiceId: d })).toBeNull();
  });

  test("only the owner, only their own business", async () => {
    const w = await world();
    fakeStripe();
    const id = await w.heston.mutation(api.invoices.saveDraft, draft(w));
    await expect(w.maya.query(api.invoices.list, {})).rejects.toThrow();
    await expect(w.maya.mutation(api.invoices.saveDraft, draft(w))).rejects.toThrow();
    expect(await w.boss.query(api.invoices.list, {})).toEqual([]);
    expect(await w.boss.query(api.invoices.get, { invoiceId: id })).toBeNull();
    await expect(w.boss.action(api.invoices.send, { invoiceId: id })).rejects.toThrow();
    await expect(w.boss.mutation(api.invoices.saveDraft, draft(w))).rejects.toThrow(); // Wrangler's client and project
  });
});

describe("Stripe's events", () => {
  test("partly paid, then paid in full: a paid final invoice opens the project's final files; another account's event is ignored", async () => {
    const w = await world();
    fakeStripe();
    const id = await w.heston.mutation(api.invoices.saveDraft, draft(w));
    await w.heston.action(api.invoices.send, { invoiceId: id });
    const post = async (evId: string, type: string, account: string, obj: Record<string, unknown>) => {
      const body = JSON.stringify({ id: evId, type, account, livemode: false, data: { object: obj } });
      return (await w.t.fetch("/stripe/connect", { method: "POST", body, headers: { "stripe-signature": await signForTest(body, SECRET) } })).status;
    };
    expect(await post("evt_a", "invoice.updated", "acct_A", { id: "in_1", status: "open", total: 500000, amount_paid: 100000, amount_remaining: 400000 })).toBe(200);
    expect(await w.heston.query(api.invoices.get, { invoiceId: id })).toMatchObject({ status: "partly_paid", amountPaidCents: 100000 });

    // Another business's account can't touch it.
    expect(await post("evt_b", "invoice.paid", "acct_OTHER", { id: "in_1", status: "paid", total: 500000, amount_paid: 500000, amount_remaining: 0 })).toBe(200);
    expect((await w.heston.query(api.invoices.get, { invoiceId: id })).status).toBe("partly_paid");

    expect(await post("evt_c", "invoice.paid", "acct_A", { id: "in_1", status: "paid", total: 500000, amount_paid: 500000, amount_remaining: 0 })).toBe(200);
    const inv = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(inv).toMatchObject({ status: "paid", amountRemainingCents: 0 });
    expect(inv.history.map((h: { kind: string }) => h.kind)).toEqual(["created", "sent", "part_paid", "paid", "delivery_opened"]);
    const project = await w.t.run(async (ctx) => ctx.db.get(w.p));
    expect(project?.deliveryUnlockedAt).toBeTruthy();

    expect(await post("evt_d", "invoice.payment_failed", "acct_A", { id: "in_1", status: "paid", total: 500000, amount_paid: 500000, amount_remaining: 0 })).toBe(200);
  });
});

// Dec 9 (Heston, approved 13:56): a client's billing details (contact, email, address with its lines, phone) are set on
// the client's page; an invoice draft's bill-to carries an address and a phone, changeable per invoice; both print on
// the portal's page, PDF and receipt. Stripe's own copy isn't given them.
describe("Dec 9: billing details on invoices", () => {
  test("H1 · a draft carries the address (its lines kept) and phone; changing them on one invoice doesn't change the client", async () => {
    const w = await world();
    fakeStripe();
    await w.heston.mutation(api.clients.setBilling, { clientId: w.harbor, name: "  Accounts   Payable ", email: "AP@Harbor.example", address: "  P.O. Box 12  \n\n Oklahoma   City, OK 73101 \r\n", phone: " (405)  555-0100 " });
    const opts = await w.heston.query(api.invoices.options, {});
    const billing = opts.clients.find((c: { _id: string }) => c._id === w.harbor).billing;
    expect(billing).toEqual({ name: "Accounts Payable", email: "ap@harbor.example", address: "P.O. Box 12\nOklahoma City, OK 73101", phone: "(405) 555-0100" });
    expect((await w.heston.query(api.clients.page, { clientId: w.harbor })).billing).toEqual(billing);

    const id = await w.heston.mutation(api.invoices.saveDraft, draft(w, { billTo: { name: "Accounts Payable", email: "ap@harbor.example", company: "Harbor Coffee", address: billing.address, phone: billing.phone } }));
    expect((await w.heston.query(api.invoices.get, { invoiceId: id })).billTo).toEqual({ name: "Accounts Payable", email: "ap@harbor.example", company: "Harbor Coffee", address: "P.O. Box 12\nOklahoma City, OK 73101", phone: "(405) 555-0100" });

    // This invoice only: a different address, no phone.
    await w.heston.mutation(api.invoices.saveDraft, { invoiceId: id, ...draft(w, { billTo: { name: "Accounts Payable", email: "ap@harbor.example", company: "Harbor Coffee", address: "1 Dock St\nSuite 4\nTulsa, OK 74103", phone: "  " } }) });
    const inv = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(inv.billTo.address).toBe("1 Dock St\nSuite 4\nTulsa, OK 74103");
    expect(inv.billTo.phone).toBeUndefined();
    expect((await w.heston.query(api.clients.page, { clientId: w.harbor })).billing.address).toBe("P.O. Box 12\nOklahoma City, OK 73101");

    // A phone stays on one line; other fields are left alone; a bad billing email is refused; null clears a field.
    await w.heston.mutation(api.clients.setBilling, { clientId: w.harbor, address: "a\nb\nc\nd\ne", phone: "405\n555" });
    expect((await w.heston.query(api.clients.page, { clientId: w.harbor })).billing).toMatchObject({ address: "a\nb\nc\nd\ne", phone: "405 555", name: "Accounts Payable" });
    await expect(w.heston.mutation(api.clients.setBilling, { clientId: w.harbor, email: "not an email" })).rejects.toThrow(/billing email/);
    await w.heston.mutation(api.clients.setBilling, { clientId: w.harbor, phone: null, address: null });
    expect((await w.heston.query(api.clients.page, { clientId: w.harbor })).billing).toEqual({ name: "Accounts Payable", email: "ap@harbor.example", address: null, phone: null });
    // Another business's owner can't reach this client.
    await expect(w.boss.mutation(api.clients.setBilling, { clientId: w.harbor, phone: "1" })).rejects.toThrow();
  });

  test("H2 · an invoice already sent keeps the bill-to it was sent with, the client sees it on their page, and Stripe isn't given it", async () => {
    const w = await world();
    const calls = fakeStripe();
    const billTo = { name: "Maya Brooks", email: "maya@harbor.example", company: "Harbor Coffee", address: "P.O. Box 12\nOklahoma City, OK 73101", phone: "(405) 555-0100" };
    const id = await w.heston.mutation(api.invoices.saveDraft, draft(w, { billTo }));
    await w.heston.action(api.invoices.send, { invoiceId: id });
    const sent = calls.map((c) => JSON.stringify(c.form)).join(" ");
    expect(sent).not.toContain("P.O. Box 12");
    expect(sent).not.toContain("555-0100");

    await w.heston.mutation(api.clients.setBilling, { clientId: w.harbor, address: "9 New Rd\nNorman, OK 73019", phone: "(405) 555-0199" });
    const inv = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(inv.billTo).toEqual(billTo);
    const token = (await w.t.run(async (ctx) => (await ctx.db.get(id as Id<"invoices">))!.payToken)) as string;
    expect((await w.t.query(api.invoicePay.page, { token })).billTo).toEqual(billTo);
  });

  test("H1b · the client's own Your company form keeps lines too: an edit there doesn't glue the owner's lines together, and the phone is kept", async () => {
    const w = await world();
    await w.heston.mutation(api.clients.setBilling, { clientId: w.harbor, address: "P.O. Box 12\nOklahoma City, OK 73101", phone: "(405) 555-0100" });
    // What the client's form holds is the address with its lines (review M1: a one-line field dropped the break).
    const maya = await w.maya.query(api.clientOnboard.state, {});
    expect(maya.billing.address).toBe("P.O. Box 12\nOklahoma City, OK 73101");
    // They fix the ZIP and save: still two lines, and the owner's phone stays.
    await w.maya.mutation(api.clientOnboard.company, { billingName: "Maya Brooks", billingEmail: "maya@harbor.example", address: maya.billing.address.replace("73101", "73102") });
    expect((await w.heston.query(api.clients.page, { clientId: w.harbor })).billing).toEqual({ name: "Maya Brooks", email: "maya@harbor.example", address: "P.O. Box 12\nOklahoma City, OK 73102", phone: "(405) 555-0100" });
    // Too long or too many lines is said, never cut (review L4); odd characters never print (L3).
    await expect(w.maya.mutation(api.clientOnboard.company, { address: "a\nb\nc\nd\ne\nf" })).rejects.toThrow(/5 lines/);
    await expect(w.heston.mutation(api.clients.setBilling, { clientId: w.harbor, address: "x".repeat(301) })).rejects.toThrow(/under 300/);
    await expect(w.heston.mutation(api.business.updateSettings, { address: "1\n2\n3\n4\n5\n6" })).rejects.toThrow(/5 lines/);
    await expect(w.heston.mutation(api.clients.setBilling, { clientId: w.harbor, email: `${"a".repeat(250)}@harbor.example` })).rejects.toThrow(/billing email/);
    await w.heston.mutation(api.clients.setBilling, { clientId: w.harbor, address: "1 Dock\u202e St\u0000\u200b\n<b>Tulsa</b>", phone: "405\u0007 555" });
    expect((await w.heston.query(api.clients.page, { clientId: w.harbor })).billing).toMatchObject({ address: "1 Dock St\nb Tulsa /b", phone: "405 555" });
  });

  test("H1c · a draft made for the client any other way starts with their billing address and phone too (a project's final invoice)", async () => {
    const w = await world();
    await w.heston.mutation(api.clients.setBilling, { clientId: w.harbor, address: "P.O. Box 12\nOklahoma City, OK 73101", phone: "(405) 555-0100" });
    const { billingPostal } = await import("../convex/lib/postal");
    expect(await w.t.run(async (ctx) => billingPostal(ctx, w.harbor))).toEqual({ address: "P.O. Box 12\nOklahoma City, OK 73101", phone: "(405) 555-0100" });
    expect(await w.t.run(async (ctx) => billingPostal(ctx, null))).toEqual({});
    // Every place that makes a draft for a client uses it.
    const { readFileSync } = await import("node:fs");
    for (const f of ["convex/quotes.ts", "convex/footage.ts", "convex/delivery.ts"]) expect(readFileSync(f, "utf8")).toMatch(/await billingPostal\(ctx, /);
    expect(readFileSync("convex/invoices.ts", "utf8").match(/await billingPostal\(ctx, /g)).toHaveLength(2);
  });
});

describe("Dec 9: the business's address and phone", () => {
  test("H3 · a three-line address comes back as three lines; the phone is on the invoice (owner's and client's view); an email footer keeps the address on one line", async () => {
    const w = await world();
    fakeStripe();
    await w.heston.mutation(api.business.updateSettings, { address: " 123 Film Row \n Suite 4\n\nOklahoma   City, OK 73102 ", phone: " (405)  555-0142 " });
    const s = await w.heston.query(api.business.settings, {});
    expect(s.address).toBe("123 Film Row\nSuite 4\nOklahoma City, OK 73102");
    expect(s.address.split("\n")).toHaveLength(3);
    expect(s.phone).toBe("(405) 555-0142");

    const id = await w.heston.mutation(api.invoices.saveDraft, draft(w));
    expect((await w.heston.query(api.invoices.get, { invoiceId: id })).business).toMatchObject({ address: "123 Film Row\nSuite 4\nOklahoma City, OK 73102", phone: "(405) 555-0142" });
    await w.heston.action(api.invoices.send, { invoiceId: id });
    const token = (await w.t.run(async (ctx) => (await ctx.db.get(id as Id<"invoices">))!.payToken)) as string;
    expect((await w.t.query(api.invoicePay.page, { token })).business).toMatchObject({ address: "123 Film Row\nSuite 4\nOklahoma City, OK 73102", phone: "(405) 555-0142" });

    const { brandFrom } = await import("../convex/lib/mail");
    const biz = await w.t.run(async (ctx) => (await ctx.db.get(w.A))!);
    const brand = brandFrom(biz, { ownerEmail: "heston@wranglerproductions.com", logoUrl: null, noPoweredBy: true });
    expect(brand.address).toBe("123 Film Row, Suite 4, Oklahoma City, OK 73102");
    expect(JSON.stringify(brand)).not.toContain("555-0142"); // the phone stays off email footers

    // Clearing both; and only the owner's details: a null clears.
    await w.heston.mutation(api.business.updateSettings, { address: null, phone: "" });
    expect(await w.heston.query(api.business.settings, {})).toMatchObject({ address: null, phone: null });
  });
});

// Dec 9 (Heston, approved 13:56): a sent invoice paid by check, cash or a bank transfer is marked paid outside Stripe.
// Stripe marks it paid and takes nothing (paid_out_of_band); no money moves. Stripe's own payments on the invoice decide
// what was paid outside (independent review, Dec 9). Money code: Stripe test mode first.
describe("Dec 9: paid outside Stripe", () => {
  const sent = async (w: Awaited<ReturnType<typeof world>>, extra: Record<string, unknown> = {}) => {
    const id = await w.heston.mutation(api.invoices.saveDraft, draft(w, extra));
    await w.heston.action(api.invoices.send, { invoiceId: id });
    return id as Id<"invoices">;
  };
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const noon = (d: string) => Date.parse(`${d}T12:00:00-06:00`);
  const paidEntries = (inv: { history: Array<{ kind: string }> }) => inv.history.filter((h) => h.kind === "paid");

  for (const shape of ["zero", "total"] as const) {
    test(`H4 · marking it paid makes one Stripe call that takes nothing, and shows as paid with its method (Stripe reports ${shape} paid)`, async () => {
      const w = await world();
      const calls = fakeStripe({ oob: shape });
      const id = await sent(w);
      const before = calls.length;
      await w.heston.action(api.invoices.markPaidOutside, { invoiceId: id, method: "check", paidOn: "2026-12-01", note: "  Check   #1042 (kept private) " });
      const made = calls.slice(before);
      // One call that changes anything; the rest read Stripe's copy back.
      expect(made.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`)).toEqual(["POST invoices/in_1/pay"]);
      expect(made[0].form).toEqual({ paid_out_of_band: "true" }); // nothing charged: no payment method, no amount
      expect(made.every((c) => c.account === "acct_A")).toBe(true);
      expect(calls.some((c) => /payment_intents|charges|refunds|transfers|payouts/.test(c.path))).toBe(false);

      const inv = await w.heston.query(api.invoices.get, { invoiceId: id });
      expect(inv).toMatchObject({ status: "paid", totalCents: 500000, amountPaidCents: 500000, amountRemainingCents: 0, paidAt: noon("2026-12-01") });
      expect(inv.paidOutside).toMatchObject({ method: "check", label: "Check", paidOn: "2026-12-01", cents: 500000, note: "Check #1042 (kept private)", by: "Heston", pending: false });
      expect(inv.payments).toEqual([{ id: "outside", at: noon("2026-12-01"), method: "Check", cents: 500000, status: "paid" }]);
      expect(paidEntries(inv)).toHaveLength(1);
      expect(paidEntries(inv)[0]).toMatchObject({ by: "Heston", detail: "Paid in full · check, outside Stripe (paid 2026-12-01)" });
      // The client's page: paid, with the method; never who recorded it or the note.
      const token = (await w.t.run(async (ctx) => (await ctx.db.get(id))!.payToken)) as string;
      const page = await w.t.query(api.invoicePay.page, { token });
      expect(page).toMatchObject({ status: "paid", canPay: false, amountRemainingCents: 0, paidOutside: true });
      expect(page.payments).toEqual([{ id: "outside", at: noon("2026-12-01"), method: "Check", cents: 500000, status: "paid" }]);
      // A phrase no random id can contain (the bare number "1042" can, now and then, inside a token).
      expect(JSON.stringify(page)).not.toContain("kept private");
      expect(JSON.stringify(page)).not.toContain("Check #1042");
      // A final invoice paid in full opens the project's final files and tells the client in their Inbox (the dialog says so).
      expect((await w.t.run(async (ctx) => (await ctx.db.get(w.p))!.deliveryUnlockedAt))).toBeTruthy();
      expect(inv.history.map((h: { kind: string }) => h.kind)).toContain("delivery_opened");
      const inbox = await w.t.run(async (ctx) => (await ctx.db.query("inboxItems").collect()).map((x) => String(x.kind)));
      expect(inbox.filter((k) => /paid|payment|receipt/i.test(k))).toEqual([]); // no "payment received" item: nothing went through Stripe

      // Twice: it records once. The second ask is refused before Stripe is asked, and nothing doubles.
      const n = calls.length;
      await expect(w.heston.action(api.invoices.markPaidOutside, { invoiceId: id, method: "cash", paidOn: "2026-12-02" })).rejects.toThrow(/already paid/);
      expect(calls.length).toBe(n);
      // Stripe's later events (its own numbers, no payments of its own) change nothing.
      await w.t.mutation(internal.invoices.applyStripeInvoice, { accountId: "acct_A", invoice: { id: "in_1", status: "paid", total: 500000, amount_paid: shape === "total" ? 500000 : 0, amount_remaining: 0, number: "WRNGLR-0001" }, eventType: "invoice.paid" });
      await w.t.mutation(internal.invoicePay.applyPayments, { accountId: "acct_A", stripeId: "in_1", payments: [], failure: null, processing: false });
      const again = await w.heston.query(api.invoices.get, { invoiceId: id });
      expect(again).toMatchObject({ status: "paid", amountPaidCents: 500000, amountRemainingCents: 0, paidAt: noon("2026-12-01") });
      expect(again.payments).toHaveLength(1);
      expect(paidEntries(again)).toHaveLength(1);
      // Activity: one line, by Heston, in this business.
      const lines = await w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((x) => /paid/.test(x.text)));
      expect(lines.map((x) => [x.text, x.businessId])).toEqual([["marked invoice WRNGLR-0001 as paid outside Stripe (check)", w.A]]);
    });
  }

  test("H4b · the webhook first: Stripe's own payments decide, and it's recorded as paid outside once, in the right business", async () => {
    const w = await world();
    fakeStripe({ oob: "zero" });
    const id = await sent(w);
    await w.heston.mutation(internal.invoices.outsideClaim, { invoiceId: id, method: "bank", paidOn: today });
    let inv = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(inv.paidOutside).toMatchObject({ pending: true });
    expect(inv.payments).toEqual([]); // nothing shows as paid while it waits
    // Stripe's event lands with no identity (the webhook), before the owner's action hears back: invoice, then payments.
    await w.t.mutation(internal.invoices.applyStripeInvoice, { accountId: "acct_A", invoice: { id: "in_1", status: "paid", total: 500000, amount_paid: 0, amount_remaining: 0 }, eventType: "invoice.paid" });
    await w.t.mutation(internal.invoicePay.applyPayments, { accountId: "acct_A", stripeId: "in_1", payments: [], failure: null, processing: false });
    inv = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(inv).toMatchObject({ status: "paid", amountPaidCents: 500000, amountRemainingCents: 0, paidOutside: { method: "bank", label: "Bank transfer", cents: 500000, pending: false } });
    expect(paidEntries(inv)).toHaveLength(1);
    expect(paidEntries(inv)[0]).toMatchObject({ by: "Heston" });
    expect((paidEntries(inv)[0] as { detail: string }).detail).toMatch(/bank transfer, outside Stripe/);
    const lines = await w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((x) => /paid/.test(x.text)));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ businessId: w.A, text: "marked invoice WRNGLR-0001 as paid outside Stripe (bank transfer)" });
  });

  test("H4e · a card gets there first: nothing is recorded outside, nothing is counted twice, and Heston is told (review H1)", async () => {
    const w = await world();
    const calls = fakeStripe({ oob: "zero" });
    const id = await sent(w);
    calls.ctl.cardPays(); // the client pays the whole invoice by card in Stripe; the portal hasn't heard yet
    await expect(w.heston.action(api.invoices.markPaidOutside, { invoiceId: id, method: "check", paidOn: "2026-12-01" })).rejects.toThrow(/paid online before it could be recorded/);
    const inv = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(inv).toMatchObject({ status: "paid", amountPaidCents: 500000, amountRemainingCents: 0, paidOutside: null });
    expect(inv.payments.map((p: { method: string; cents: number }) => [p.method, p.cents])).toEqual([["Visa •••• 4242", 500000]]);
    expect(inv.paidAt).not.toBe(noon("2026-12-01")); // the day Stripe says, not the one typed for the check
    expect(inv.history.map((h: { kind: string }) => h.kind)).toEqual(expect.arrayContaining(["paid", "outside_dropped"]));
    expect(paidEntries(inv)[0]).toMatchObject({ detail: "Paid in full" });
    const lines = await w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((x) => /paid/.test(x.text)));
    expect(lines.map((x) => x.text)).toEqual(["paid invoice WRNGLR-0001"]);
    // Counted once in the month's and the year's money (Payments › Overview) and in Reports.
    const day = new Date(Date.parse("2026-11-20T18:00:00Z")).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    const r = await w.heston.query(api.reports.page, { from: "2026-01-01", to: "2026-12-31", tz: "America/Chicago" });
    expect(r.summary.revenueCents).toBe(500000);
    expect(r.detail.payments).toEqual([{ day, invoice: "WRNGLR-0001", client: "Harbor Coffee", project: "26127 Launch", cents: 500000 }]);

    // The same race the other way round: the webhook for the card arrives while a claim waits.
    const w2 = await world();
    const c2 = fakeStripe({ oob: "zero" });
    const id2 = await sent(w2);
    await w2.heston.mutation(internal.invoices.outsideClaim, { invoiceId: id2, method: "check", paidOn: "2026-12-01" });
    c2.ctl.cardPays();
    await w2.t.action(internal.invoicePay.sync, { accountId: "acct_A", stripeId: "in_1" });
    const inv2 = await w2.heston.query(api.invoices.get, { invoiceId: id2 });
    expect(inv2).toMatchObject({ status: "paid", amountPaidCents: 500000, paidOutside: null });
    expect(inv2.payments).toHaveLength(1);
  });

  test("H4f · part by card, the rest by check: both payments show, the sums count each once on its own day", async () => {
    const w = await world();
    const calls = fakeStripe({ oob: "zero" });
    const id = await sent(w);
    calls.ctl.cardPays("in_1", 100000); // $1,000 by card on Nov 20; Stripe still has the invoice open
    await w.t.mutation(internal.invoices.applyStripeInvoice, { accountId: "acct_A", invoice: { id: "in_1", status: "open", total: 500000, amount_paid: 100000, amount_remaining: 400000 } });
    await w.t.mutation(internal.invoicePay.applyPayments, { accountId: "acct_A", stripeId: "in_1", payments: [{ id: "pi_1", at: Date.parse("2026-11-20T18:00:00Z"), method: "Visa •••• 4242", cents: 100000, status: "paid" }], failure: null, processing: false });
    await w.heston.action(api.invoices.markPaidOutside, { invoiceId: id, method: "check", paidOn: "2026-12-01" });
    const inv = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(inv).toMatchObject({ status: "paid", amountPaidCents: 500000, amountRemainingCents: 0, paidOutside: { cents: 400000, pending: false } });
    expect(inv.payments.map((p: { method: string; cents: number }) => [p.method, p.cents])).toEqual([["Visa •••• 4242", 100000], ["Check", 400000]]);
    const nov = await w.heston.query(api.reports.page, { from: "2026-11-01", to: "2026-11-30", tz: "America/Chicago" });
    const dec = await w.heston.query(api.reports.page, { from: "2026-12-01", to: "2026-12-31", tz: "America/Chicago" });
    expect([nov.summary.revenueCents, dec.summary.revenueCents]).toEqual([100000, 400000]);
    expect((await w.heston.query(api.crm.company, { clientId: w.harbor }))).toMatchObject({ billedCents: 500000, paidCents: 500000, outstandingCents: 0 });
    // Correcting the day moves the check's income, not the card's; the amount can't change.
    await w.heston.mutation(api.invoices.editPaidOutside, { invoiceId: id, method: "bank", paidOn: "2026-11-28", note: "wire" });
    const fixed = await w.heston.query(api.invoices.get, { invoiceId: id });
    expect(fixed.paidOutside).toMatchObject({ method: "bank", label: "Bank transfer", paidOn: "2026-11-28", cents: 400000, note: "wire" });
    expect((await w.heston.query(api.reports.page, { from: "2026-11-01", to: "2026-11-30", tz: "America/Chicago" })).summary.revenueCents).toBe(500000);
    await expect(w.heston.mutation(api.invoices.editPaidOutside, { invoiceId: id, method: "bank", paidOn: "2099-01-01" })).rejects.toThrow(/future/);
    await expect(w.boss.mutation(api.invoices.editPaidOutside, { invoiceId: id, method: "cash", paidOn: "2026-11-28" })).rejects.toThrow();
  });

  test("H4c · Stripe says no: nothing changes. A lost answer, or Stripe unreachable: the claim waits, holds the invoice, and Check with Stripe finishes or clears it (review M1)", async () => {
    const w = await world();
    fakeStripe({ oob: "refuse" });
    const id = await sent(w);
    await expect(w.heston.action(api.invoices.markPaidOutside, { invoiceId: id, method: "check", paidOn: today })).rejects.toThrow(/didn't mark it as paid/);
    expect(await w.heston.query(api.invoices.get, { invoiceId: id })).toMatchObject({ status: "due", amountPaidCents: 0, amountRemainingCents: 500000, paidOutside: null });

    // The answer is lost but it happened: Stripe's own copy says paid, with no payments of its own.
    const w2 = await world();
    fakeStripe({ oob: "lost" });
    const id2 = await sent(w2);
    await w2.heston.action(api.invoices.markPaidOutside, { invoiceId: id2, method: "check", paidOn: today });
    expect(await w2.heston.query(api.invoices.get, { invoiceId: id2 })).toMatchObject({ status: "paid", amountPaidCents: 500000, amountRemainingCents: 0, paidOutside: { pending: false, cents: 500000 } });

    // Stripe can't be reached at all: the claim is left waiting.
    const w3 = await world();
    const c3 = fakeStripe({ oob: "zero" });
    const id3 = await sent(w3);
    c3.ctl.down = true;
    await expect(w3.heston.action(api.invoices.markPaidOutside, { invoiceId: id3, method: "check", paidOn: today })).rejects.toThrow(/isn't clear whether this was recorded/);
    const token = (await w3.t.run(async (ctx) => (await ctx.db.get(id3))!.payToken)) as string;
    expect(await w3.heston.query(api.invoices.get, { invoiceId: id3 })).toMatchObject({ status: "due", paidOutside: { pending: true } });
    // While it waits: the client can't start a payment, no reminder is due, and it can't be voided or claimed again.
    expect((await w3.t.query(api.invoicePay.page, { token })).canPay).toBe(false);
    expect((await w3.t.query(internal.invoicePay.payTarget, { token }))!.open).toBe(false);
    const { nextReminder } = await import("../convex/invoiceReminders");
    const row = await w3.t.run(async (ctx) => (await ctx.db.get(id3))!);
    const on = { on: true, beforeDays: 3, overdueDays: [1, 7] } as never;
    expect(nextReminder({ ...row, paidOutside: undefined }, on)).not.toBeNull();
    expect(nextReminder(row, on)).toBeNull();
    await expect(w3.heston.action(api.invoices.voidInvoice, { invoiceId: id3 })).rejects.toThrow(/being recorded/);
    await expect(w3.heston.action(api.invoices.markPaidOutside, { invoiceId: id3, method: "check", paidOn: today })).rejects.toThrow(/already being recorded/);
    // Stripe is back and still has it unpaid. Fresh: it keeps waiting. Old enough to be dead: the claim is cleared.
    c3.ctl.down = false;
    expect(await w3.heston.action(api.invoices.checkOutside, { invoiceId: id3 })).toBe("waiting");
    await w3.t.run(async (ctx) => { const i = (await ctx.db.get(id3))!; await ctx.db.patch(id3, { paidOutside: { ...i.paidOutside!, at: Date.now() - 11 * 60_000 } }); });
    expect((await w3.t.query(api.invoicePay.page, { token })).canPay).toBe(true); // a dead claim no longer holds the invoice
    expect(await w3.heston.action(api.invoices.checkOutside, { invoiceId: id3 })).toBe("released");
    expect(await w3.heston.query(api.invoices.get, { invoiceId: id3 })).toMatchObject({ status: "due", paidOutside: null });
    // And trying again works.
    await w3.heston.action(api.invoices.markPaidOutside, { invoiceId: id3, method: "check", paidOn: today });
    expect(await w3.heston.query(api.invoices.get, { invoiceId: id3 })).toMatchObject({ status: "paid", paidOutside: { pending: false } });
    expect(await w3.heston.action(api.invoices.checkOutside, { invoiceId: id3 })).toBe("recorded");
  });

  test("H4d · only a sent, unpaid invoice with nothing on its way; a real day, not in the future, not a year too early", async () => {
    const w = await world();
    fakeStripe({ oob: "zero" });
    const draftId = await w.heston.mutation(api.invoices.saveDraft, draft(w));
    await expect(w.heston.action(api.invoices.markPaidOutside, { invoiceId: draftId, method: "check", paidOn: today })).rejects.toThrow(/draft can't be marked paid/);
    const id = await sent(w);
    const later = new Date(Date.now() + 2 * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    const lastYear = new Date(Date.now() - 400 * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
    await expect(w.heston.action(api.invoices.markPaidOutside, { invoiceId: id, method: "check", paidOn: later })).rejects.toThrow(/future/);
    await expect(w.heston.action(api.invoices.markPaidOutside, { invoiceId: id, method: "check", paidOn: lastYear })).rejects.toThrow(/more than a year before/);
    await expect(w.heston.action(api.invoices.markPaidOutside, { invoiceId: id, method: "check", paidOn: "2026-02-30" })).rejects.toThrow(/Pick the day/);
    await expect(w.heston.action(api.invoices.markPaidOutside, { invoiceId: id, method: "wire" as never, paidOn: today })).rejects.toThrow();
    await w.t.run(async (ctx) => { await ctx.db.patch(id, { processing: true }); });
    await expect(w.heston.action(api.invoices.markPaidOutside, { invoiceId: id, method: "check", paidOn: today })).rejects.toThrow(/on its way/);
    expect(await w.heston.query(api.invoices.get, { invoiceId: id })).toMatchObject({ paidOutside: null });
  });

  test("H6 · only the owner or a team member with Payments; another business, a client and nobody are refused before Stripe is asked", async () => {
    const w = await world();
    const calls = fakeStripe({ oob: "zero" });
    const id = await sent(w);
    const n = calls.length;
    for (const who of [w.boss, w.maya, w.t]) {
      await expect(who.action(api.invoices.markPaidOutside, { invoiceId: id, method: "check", paidOn: today })).rejects.toThrow();
      await expect(who.action(api.invoices.checkOutside, { invoiceId: id })).rejects.toThrow();
    }
    expect(calls.length).toBe(n);
    expect(await w.heston.query(api.invoices.get, { invoiceId: id })).toMatchObject({ status: "due", paidOutside: null });
    // The connector can only ask: it's an ask on the Confirm page, never a direct change.
    const { ACTIONS } = await import("../convex/lib/siteActions");
    expect(ACTIONS["invoices.markPaidOutside"]).toMatchObject({ mode: "ask", area: "money" });
    expect(ACTIONS["invoices.editPaidOutside"]).toMatchObject({ mode: "ask", area: "money" });
  });
});

// Dec 9 (Heston, approved 13:56): an invoice the portal never made (an older Stripe account, a check) is recorded on the
// client's page so their totals are complete. A record only.
describe("Dec 9: invoices recorded from outside the portal", () => {
  const past = { number: "LIABRZ8F-0006", title: "Payment 2 · promo video", issuedOn: "2026-09-14", totalCents: 515000, paidCents: 515000, paidOn: "2026-09-30", method: "check" as const };

  test("H5 · it counts in the client's Billed and Paid and in Reports on the day it was paid, never reaches Stripe, and can't be sent or paid", async () => {
    const w = await world();
    const calls = fakeStripe();
    const before = await w.heston.query(api.crm.company, { clientId: w.harbor });
    expect(before).toMatchObject({ billedCents: 0, paidCents: 0, outstandingCents: 0, outsideCents: { billed: 0, paid: 0 } });

    const id = await w.heston.mutation(api.pastInvoices.save, { clientId: w.harbor, projectId: w.p, ...past, note: "  Check   #2231 " });
    await w.heston.mutation(api.pastInvoices.save, { clientId: w.harbor, number: "LIABRZ8F-0005", title: "Payment 1", issuedOn: "2026-08-02", totalCents: 300000, paidCents: 100000, paidOn: "2026-08-20", method: "card" });
    expect(calls).toHaveLength(0); // nothing is made in Stripe
    const rows = await w.heston.query(api.pastInvoices.list, { clientId: w.harbor });
    expect(rows.map((r: { number: string }) => r.number)).toEqual(["LIABRZ8F-0006", "LIABRZ8F-0005"]);
    expect(rows[0]).toMatchObject({ totalCents: 515000, paidCents: 515000, paidOn: "2026-09-30", methodLabel: "Check", note: "Check #2231", project: "26127 Launch", createdBy: "Heston" });

    expect(await w.heston.query(api.crm.company, { clientId: w.harbor })).toMatchObject({ billedCents: 815000, paidCents: 615000, outstandingCents: 200000, outsideCents: { billed: 815000, paid: 615000 } });
    // Reports: income on the day it was paid, marked as recorded from outside.
    const r = await w.heston.query(api.reports.page, { from: "2026-09-01", to: "2026-09-30", tz: "America/Chicago" });
    expect(r.summary).toMatchObject({ revenueCents: 515000, outsideCents: 515000 });
    expect(r.detail.payments).toEqual([{ day: "2026-09-30", invoice: "LIABRZ8F-0006 · outside the portal", client: "Harbor Coffee", project: "26127 Launch", cents: 515000, outside: true }]);
    expect(r.months.find((m: { month: string }) => m.month === "2026-09")).toMatchObject({ paidCents: 515000, invoicedCents: 515000 });
    expect((await w.heston.query(api.reports.page, { from: "2026-10-01", to: "2026-10-31", tz: "America/Chicago" })).summary.revenueCents).toBe(0);

    // It isn't an invoice: not on the invoice list, not on the client's own Payments page, nothing to send or pay.
    expect(await w.heston.query(api.invoices.list, {})).toEqual([]);
    expect(JSON.stringify(await w.maya.query(api.invoicePay.mine, {}))).not.toContain("LIABRZ8F");
    await expect(w.heston.action(api.invoices.send, { invoiceId: id as never })).rejects.toThrow();
    await expect(w.heston.action(api.invoices.markPaidOutside, { invoiceId: id as never, method: "check", paidOn: "2026-09-30" })).rejects.toThrow();
    expect(calls).toHaveLength(0);

    // Changing and removing it.
    await w.heston.mutation(api.pastInvoices.save, { id, clientId: w.harbor, ...past, paidCents: 0, paidOn: null, method: null });
    expect(await w.heston.query(api.crm.company, { clientId: w.harbor })).toMatchObject({ billedCents: 815000, paidCents: 100000, outstandingCents: 715000 });
    await w.heston.mutation(api.pastInvoices.remove, { id });
    expect(await w.heston.query(api.crm.company, { clientId: w.harbor })).toMatchObject({ billedCents: 300000, paidCents: 100000 });
    expect(await w.heston.mutation(api.pastInvoices.remove, { id })).toBeNull(); // already gone
  });

  test("H5b · what's refused: no total, paid more than the total, a day in the future, paid with no day, another client's project, the same number twice", async () => {
    const w = await world();
    const save = (x: Record<string, unknown>) => w.heston.mutation(api.pastInvoices.save, { clientId: w.harbor, ...past, ...x });
    await expect(save({ totalCents: 0 })).rejects.toThrow(/total/);
    await expect(save({ totalCents: 100, paidCents: 101 })).rejects.toThrow(/more than the total/);
    await expect(save({ paidCents: -5 })).rejects.toThrow(/less than zero/);
    await expect(save({ issuedOn: "2099-01-01" })).rejects.toThrow(/future/);
    await expect(save({ paidOn: "2099-01-01" })).rejects.toThrow(/future/);
    await expect(save({ paidOn: null })).rejects.toThrow(/day it was paid/);
    await expect(save({ issuedOn: "2026-02-30" })).rejects.toThrow(/invoiced/);
    await expect(save({ title: "   " })).rejects.toThrow(/what it was for/);
    const elsewhere = await w.t.run(async (ctx) => { const c = await ctx.db.insert("clients", { businessId: w.A, name: "Dockside", createdAt: 0 }); return await ctx.db.insert("projects", { businessId: w.A, name: "Other", client: "Dockside", clientId: c, createdAt: 0 }); });
    await expect(save({ projectId: elsewhere })).rejects.toThrow(/isn't one of this client's/);
    const first = await save({});
    await expect(save({})).rejects.toThrow(/already recorded/);
    const second = await save({ number: "LIABRZ8F-0007" });
    await expect(save({ id: second, number: "liabrz8f-0006" })).rejects.toThrow(/already recorded/); // on a change too (review)
    await save({ id: first, title: "Payment 2, corrected" }); // its own number is fine
    fakeStripe();
    const sentId = await w.heston.mutation(api.invoices.saveDraft, draft(w));
    await w.heston.action(api.invoices.send, { invoiceId: sentId });
    await expect(save({ number: "WRNGLR-0001" })).rejects.toThrow(/already counted/);
  });

  test("H6b · only the owner or a team member with Payments; another business sees and changes nothing", async () => {
    const w = await world();
    const id = await w.heston.mutation(api.pastInvoices.save, { clientId: w.harbor, ...past });
    await expect(w.maya.query(api.pastInvoices.list, { clientId: w.harbor })).rejects.toThrow();
    await expect(w.maya.mutation(api.pastInvoices.save, { clientId: w.harbor, ...past, number: "X-1" })).rejects.toThrow();
    await expect(w.t.query(api.pastInvoices.list, { clientId: w.harbor })).rejects.toThrow();
    expect(await w.boss.query(api.pastInvoices.list, { clientId: w.harbor })).toEqual([]);
    await expect(w.boss.mutation(api.pastInvoices.save, { clientId: w.harbor, ...past, number: "X-2" })).rejects.toThrow();
    await expect(w.boss.mutation(api.pastInvoices.save, { id, clientId: w.harbor, ...past, totalCents: 1 })).rejects.toThrow();
    expect(await w.boss.mutation(api.pastInvoices.remove, { id })).toBeNull();
    expect(await w.heston.query(api.pastInvoices.list, { clientId: w.harbor })).toHaveLength(1);
    expect((await w.heston.query(api.pastInvoices.list, { clientId: w.harbor }))[0].totalCents).toBe(515000);
    const { ACTIONS } = await import("../convex/lib/siteActions");
    expect(ACTIONS["pastInvoices.remove"]).toMatchObject({ mode: "delete" });
    expect(ACTIONS["pastInvoices.save"]).toMatchObject({ mode: "ask", area: "money" }); // recording money received asks, as a vendor payment does
  });
});
