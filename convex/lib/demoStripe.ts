// D212/D218 (Dec 4): Stripe on the demo deployment. Nothing ever reaches Stripe there (there's no key, and the fetch
// backstop refuses it); instead the few calls that sending an invoice or a quote makes get plausible answers, so the
// send finishes as it would in a real portal and the demo bar says what it would have done. Anything else Stripe does
// (connecting an account, subscriptions, refunds, payouts, the Payment Element) is refused with a plain line.
// Answers only last for the one function run that asks (enough for a send, which asks for an invoice it just made).
import { DemoBlocked } from "./demo";

type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const invoices = new Map<string, { id: string; number: string | null; items: number; taxPct: number; status: string; customer: string; meta: R }>();
const taxRates = new Map<string, number>();
const rand = () => Math.random().toString(36).slice(2, 12);

function view(id: string): R {
  const x = invoices.get(id);
  if (!x) return { id, object: "invoice", status: "open" }; // made by an earlier run: whatever the portal holds stands
  const tax = Math.round((x.items * x.taxPct) / 100);
  const total = x.items + tax;
  return {
    id: x.id, object: "invoice", status: x.status, number: x.number, customer: x.customer, total, subtotal: x.items, tax,
    amount_due: total, amount_paid: x.status === "paid" ? total : 0, amount_remaining: x.status === "paid" ? 0 : total,
    hosted_invoice_url: null, invoice_pdf: null, metadata: x.meta, created: Math.floor(Date.now() / 1000),
  };
}

export function demoStripe(method: "GET" | "POST" | "DELETE", path: string, form: R = {}): R {
  const p = path.split("?")[0];
  if (method === "POST" && p === "customers") return { id: `cus_demo_${rand()}`, object: "customer" };
  if (method === "GET" && /^accounts\//.test(p)) return { id: p.split("/")[1], capabilities: { card_payments: "active", us_bank_account_ach_payments: "active", link_payments: "active" }, charges_enabled: true, payouts_enabled: true };
  if (method === "GET" && /^tax_ids\//.test(p)) return { id: p.split("/")[1] };
  if (method === "GET" && /^prices\//.test(p)) return { id: p.split("/")[1], active: false }; // library lines bill as plain amounts
  if (method === "POST" && p === "tax_rates") { const id = `txr_demo_${rand()}`; taxRates.set(id, Number(form.percentage ?? 0)); return { id }; }
  if (method === "POST" && p === "invoices") {
    const id = `in_demo_${rand()}`;
    const rate = Array.isArray(form.default_tax_rates) ? taxRates.get(String(form.default_tax_rates[0])) ?? 0 : 0;
    invoices.set(id, { id, number: null, items: 0, taxPct: rate, status: "draft", customer: String(form.customer ?? ""), meta: (form.metadata as R) ?? {} });
    return view(id);
  }
  if (method === "POST" && p === "invoiceitems") {
    const x = invoices.get(String(form.invoice ?? ""));
    if (x) x.items += Number(form.amount ?? 0);
    return { id: `ii_demo_${rand()}` };
  }
  const m = /^invoices\/([^/]+)(?:\/(finalize|void|send|mark_uncollectible))?$/.exec(p);
  if (m) {
    const x = invoices.get(m[1]);
    if (method === "DELETE") { invoices.delete(m[1]); return { id: m[1], deleted: true }; }
    if (method === "GET") return view(m[1]);
    if (!m[2]) { if (x && form.number) x.number = String(form.number); return view(m[1]); }
    if (m[2] === "finalize") { if (x) x.status = "open"; return view(m[1]); }
    if (m[2] === "void") { if (x) x.status = "void"; return { ...view(m[1]), status: "void" }; }
    if (m[2] === "mark_uncollectible") return { ...view(m[1]), status: "uncollectible" };
  }
  if (method === "GET" && p === "invoice_payments") return { data: [] };
  throw new DemoBlocked("Stripe");
}
