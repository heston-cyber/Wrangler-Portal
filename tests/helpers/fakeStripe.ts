// MT5 step 4 tests: a small Stripe of its own, holding customers, plans and bills the way Stripe does, as far as
// convex/wpBilling.ts asks. Every call is kept in `calls`, so a test can say what was (and wasn't) asked of it.
type R = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);

/** a[b][0]=c back into an object. */
function parse(q: URLSearchParams): R {
  const out: R = {};
  for (const [k, v] of q) {
    const path = k.replace(/\]/g, "").split("[");
    let o = out;
    path.forEach((p, i) => { if (i === path.length - 1) o[p] = v; else o = o[p] ??= {}; });
  }
  return out;
}
const values = (x: unknown) => Object.values((x ?? {}) as R);

export function fakeStripe() {
  let n = 0;
  const id = (p: string) => `${p}_${++n}`;
  const s = {
    calls: [] as Array<{ method: string; path: string; form: R; idem: string | null; account: string | null }>,
    customers: {} as R, cards: {} as R, products: {} as R, prices: {} as R, configs: {} as R, subs: {} as R, invoices: {} as R, checkouts: {} as R, portals: [] as R[],
    down: false, busy: false, declined: new Set<string>(), idems: {} as Record<string, R>,
    count: (method: string, path: RegExp) => s.calls.filter((c) => c.method === method && path.test(c.path)).length,
    card(last4: string, created = now()) { const c = { id: id("pm"), created, card: { brand: "visa", last4 } }; s.cards[c.id] = c; return c.id; },
    /** They paid on the Checkout page. */
    pay(checkout: string, last4 = "4242") {
      const c = s.checkouts[checkout], f = c.form, trial = Number(f.subscription_data?.trial_end ?? 0), price = s.prices[f.line_items[0].price];
      if (c.status !== "open") throw new Error("that page is closed");
      c.status = "complete";
      const sub: R = { id: id("sub"), customer: f.customer, created: now(), status: trial ? "trialing" : "active", metadata: f.subscription_data?.metadata ?? {}, default_payment_method: s.card(last4),
        items: { data: [{ id: id("si"), price, current_period_end: trial || now() + (price.recurring.interval === "year" ? 365 : 30) * DAY }] } };
      s.subs[sub.id] = sub;
      if (!trial) s.bill(sub, "paid");
      return sub;
    },
    bill(sub: R, status: string, created = now()) { const i = { id: id("in"), customer: sub.customer, subscription: sub.id, status, created, amount_paid: status === "paid" ? 3900 : 0, status_transitions: { finalized_at: created } }; s.invoices[i.id] = i; sub.latest_invoice = i.id; return i; },
  };
  const view = (sub: R, expand: boolean) => (expand ? { ...sub, latest_invoice: s.invoices[sub.latest_invoice] ?? null, default_payment_method: s.cards[sub.default_payment_method] ?? null } : sub);
  const no = (status: number, code: string, message = code) => new Response(JSON.stringify({ error: { code, message } }), { status });
  function answer(method: string, path: string, f: R): R | Response {
    const [a, b, c, d] = path.split("/"), made = (o: R, into: R) => (into[o.id] = o);
    if (a === "products") return method === "POST" ? made({ ...f }, s.products) : s.products[b] ?? no(404, "resource_missing");
    if (a === "prices") {
      if (method === "GET") return { data: values(s.prices).filter((p) => values(f.lookup_keys).includes(p.lookup_key)) };
      if (!s.products[f.product]) return no(400, "resource_missing", "No such product");
      return made({ id: id("price"), ...f, unit_amount: Number(f.unit_amount) }, s.prices);
    }
    if (a === "customers") {
      if (method === "POST" && !b) return made({ id: id("cus"), ...f, invoice_settings: {} }, s.customers);
      const cus = s.customers[b];
      if (cus?.deleted) return { id: b, deleted: true };
      return cus ? { ...cus, invoice_settings: { default_payment_method: s.cards[cus.invoice_settings.default_payment_method] ?? null } } : no(404, "resource_missing");
    }
    if (a === "subscriptions") {
      if (!b) return { data: values(s.subs).filter((x) => x.customer === f.customer && (f.status === "all" || x.status !== "canceled")).map((x) => view(x, !!f.expand)) };
      const sub = s.subs[b];
      if (method === "GET") return sub ?? no(404, "resource_missing");
      if (method === "DELETE" && sub.status === "canceled") return no(404, "resource_missing");
      if (method === "DELETE") Object.assign(sub, { status: "canceled", ended_at: now(), cancellation_details: { reason: "cancellation_requested" } });
      else Object.assign(sub, f);
      return sub;
    }
    if (a === "invoices") {
      if (!b) return { data: values(s.invoices).filter((x) => (!f.subscription || x.subscription === f.subscription) && (!f.customer || x.customer === f.customer) && (!f.status || x.status === f.status)) };
      const inv = s.invoices[b], sub = s.subs[inv.subscription];
      if (method === "DELETE") return no(400, "invoice_not_editable"); // a subscription's draft is never deleted
      if (c === "void") { if (inv.status !== "open") return no(400, "invoice_not_editable"); inv.status = "void"; }
      if (c === "finalize") inv.status = "open";
      if (method === "POST" && !c) Object.assign(inv, f);
      if (c === "finalize" && f.auto_advance) inv.auto_advance = f.auto_advance;
      if (c === "pay") {
        if (s.busy) return no(429, "lock_timeout");
        if (s.declined.has(sub.default_payment_method)) return no(402, "card_declined");
        Object.assign(inv, { status: "paid", amount_paid: 3900 }); if (inv.id === sub.latest_invoice) sub.status = "active";
      }
      return inv;
    }
    if (a === "checkout") {
      if (!c && method === "GET") return { data: values(s.checkouts).filter((x) => x.form.customer === f.customer && x.status === f.status) };
      if (!c) return made({ id: id("cs"), status: "open", url: `https://checkout.stripe.com/${n}`, form: f }, s.checkouts);
      if (d === "expire") { if (s.checkouts[c].status !== "open") return no(400, "not_open"); s.checkouts[c].status = "expired"; }
      return s.checkouts[c];
    }
    if (a === "billing_portal" && b === "configurations") return method === "GET" ? { data: values(s.configs) } : made({ id: id("bpc"), ...f }, s.configs);
    if (a === "billing_portal") { s.portals.push(f); return { id: id("bps"), url: `https://billing.stripe.com/${n}` }; }
    return no(500, "unknown", path);
  }
  const fetch = async (url: unknown, init: RequestInit = {}) => {
    const u = new URL(String(url)), method = init.method ?? "GET", h = init.headers as Record<string, string>;
    if (u.host !== "api.stripe.com") return new Response(JSON.stringify({ id: "em_1" }));
    const path = u.pathname.replace("/v1/", ""), form = parse(method === "GET" ? u.searchParams : new URLSearchParams(String(init.body ?? ""))), idem = h["Idempotency-Key"] ?? null;
    s.calls.push({ method, path, form, idem, account: h["Stripe-Account"] ?? null });
    if (s.down) return no(500, "api_error");
    if (idem && s.idems[idem]) return new Response(JSON.stringify(s.idems[idem]));
    const out = answer(method, path, form);
    if (out instanceof Response) return out;
    if (idem) s.idems[idem] = out;
    return new Response(JSON.stringify(out));
  };
  return { ...s, get down() { return s.down; }, set down(x: boolean) { s.down = x; }, get busy() { return s.busy; }, set busy(x: boolean) { s.busy = x; }, fetch };
}
