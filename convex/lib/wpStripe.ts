// Wrangler Portal, MT5 step 4 (Heston, Dec 23): WP's own plans on WP's own Stripe account (STRIPE_PLATFORM_KEY, never a
// connected account: those are the businesses' own, for charging their clients). Stripe's pages take the card, show
// receipts, change the plan and cancel, so WP never sees a card number. This file is what WP asks of Stripe, and how it
// reads the answer. The prices are made the first time they're needed and found by their lookup key after that.
import { stripeCall, type StripeResult } from "./stripeApi";
import { PLAN_CENTS, PLAN_NAMES, type PlanKind } from "./wpPlans";

export type Every = "month" | "year";
export type SetKind = Exclude<PlanKind, "agency">;
const VERSION = "v1"; // a new price is a new version: whoever has the old one keeps it
export const lookupKey = (kind: SetKind, every: Every) => `wp_${kind}_${every}_${VERSION}`;
/** Two months free when paid yearly (MT5-D7). */
export const centsFor = (kind: SetKind, every: Every) => PLAN_CENTS[kind] * (every === "year" ? 10 : 1);
const SET_KINDS: SetKind[] = ["freelancer", "multi"], EVERY: Every[] = ["month", "year"];

const productId = (kind: PlanKind) => `wp_plan_${kind}`;
/** The plan's product in Stripe, made if it isn't there. */
export async function product(kind: PlanKind): Promise<string> {
  const id = productId(kind);
  try { return String((await stripeCall("GET", `products/${id}`)).id); }
  catch (e) { if ((e as { code?: string }).code !== "resource_missing") throw e; }
  return String((await stripeCall("POST", "products", { form: { id, name: `WP ${PLAN_NAMES[kind]}`, metadata: { wp_kind: kind } }, idem: `wp-product-${kind}-${VERSION}` })).id);
}
/** The four set prices, by lookup key. */
export async function prices(): Promise<Record<string, string>> {
  const keys = SET_KINDS.flatMap((k) => EVERY.map((e) => lookupKey(k, e)));
  const have = await stripeCall("GET", "prices", { form: { lookup_keys: keys, active: true, limit: 10 } });
  const out: Record<string, string> = {};
  for (const p of (have.data ?? []) as StripeResult[]) out[String(p.lookup_key)] = String(p.id);
  for (const kind of SET_KINDS) for (const every of EVERY) {
    const key = lookupKey(kind, every);
    if (out[key]) continue;
    out[key] = String((await stripeCall("POST", "prices", {
      form: { product: await product(kind), currency: "usd", unit_amount: centsFor(kind, every), recurring: { interval: every }, lookup_key: key, metadata: { wp_kind: kind } }, idem: `wp-price-${key}`,
    })).id);
  }
  return out;
}

/** An Agency's price, as agreed with it: one per amount, by the month. */
export async function agencyPrice(cents: number): Promise<string> {
  const key = `wp_agency_month_${cents}_${VERSION}`;
  const have = (await stripeCall("GET", "prices", { form: { lookup_keys: [key], active: true, limit: 1 } })).data as StripeResult[] | undefined;
  if (have?.[0]) return String(have[0].id);
  return String((await stripeCall("POST", "prices", { form: { product: await product("agency"), currency: "usd", unit_amount: cents, recurring: { interval: "month" }, lookup_key: key, metadata: { wp_kind: "agency" } }, idem: `wp-price-${key}` })).id);
}

/** Until this version a change of plan on Stripe's page always ended a free trial, and charged at once. */
const PORTAL_VERSION = "2025-09-30.clover";
/** Stripe's customer pages, set up twice: "main" (card, receipts, cancelling, billing details) and "change" (confirming one
 *  change of plan that WP has already checked). Changing plans freely isn't on "main", so nobody can move to a plan their
 *  team doesn't fit. */
export async function portalPages(which: "main" | "change", site: string, agency?: string): Promise<string> {
  const name = `${which}-${VERSION}${agency ? `-${agency}` : ""}`; // an agency's own price has a page of its own
  const all = await stripeCall("GET", "billing_portal/configurations", { form: { active: true, limit: 100 } });
  const found = ((all.data ?? []) as StripeResult[]).find((c) => c.metadata?.wp === name);
  if (found) return String(found.id);
  const p = which === "change" && !agency ? await prices() : {};
  const features = which === "main" ? {
    invoice_history: { enabled: true }, payment_method_update: { enabled: true }, customer_update: { enabled: true, allowed_updates: ["name", "email", "address", "tax_id"] },
    subscription_cancel: { enabled: true, mode: "at_period_end" },
  } : {
    payment_method_update: { enabled: true },
    subscription_update: { enabled: true, default_allowed_updates: ["price"], proration_behavior: "always_invoice", trial_update_behavior: "continue_trial",
      products: agency ? [{ product: productId("agency"), prices: [agency] }] : SET_KINDS.map((k) => ({ product: productId(k), prices: EVERY.map((e) => p[lookupKey(k, e)]) })) },
  };
  return String((await stripeCall("POST", "billing_portal/configurations", { form: { features, default_return_url: `${site}/settings/plan`, metadata: { wp: name } }, idem: `wp-portal-${name}`, version: PORTAL_VERSION })).id);
}

// ---------- reading Stripe's answer ----------

/** What WP keeps of a customer's subscription. `alive`: it still exists and holds their place (a second one is never made). */
export type Read = {
  subId: string; itemId: string | null; status: string; alive: boolean; ok: boolean; kind: PlanKind | null; every: Every; cents: number;
  periodEnd: number | null; cancelAt: number | null; endedAt: number | null; failedAt: number | null; charged: boolean; more: boolean;
  card: { brand: string; last4: string } | null;
  /** The card the customer chose since, when the subscription still charges another of its own. */
  newCard: string | null; cardId: string | null; cardAt: number | null;
  /** The customer's own card now, and whether they changed it since it was last read (`seen`). */
  theirs: string | null; chose: boolean;
  held: boolean; // WP told Stripe not to charge: the platform admin paused the business
};
const ms = (t: unknown) => (typeof t === "number" ? t * 1000 : null);
const ALIVE = ["trialing", "active", "past_due", "unpaid", "paused"];
const RANK: Record<string, number> = { active: 0, trialing: 1, past_due: 2, unpaid: 3, paused: 4 };

/** The subscription that counts, from everything a customer has: a live one before an ended one, then the newest. */
export function read(subs: StripeResult[], customer: StripeResult, seen?: string | null): Read | null {
  const real = subs.filter((s) => s.status !== "incomplete" && s.status !== "incomplete_expired"); // never paid: as if it wasn't there
  const s = [...real].sort((a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || (b.created ?? 0) - (a.created ?? 0))[0];
  if (!s) return null;
  const item = (s.items?.data ?? [])[0] as StripeResult | undefined, price = (item?.price ?? {}) as StripeResult;
  const alive = ALIVE.includes(s.status), ok = s.status === "active" || s.status === "trialing";
  const kindOf = String(price.metadata?.wp_kind ?? s.metadata?.wp_kind ?? "");
  const inv = (typeof s.latest_invoice === "object" ? s.latest_invoice : null) as StripeResult | null;
  const failed = (alive && !ok) || (s.status === "canceled" && s.cancellation_details?.reason === "payment_failed");
  // The subscription's own card is the one Stripe charges; the customer's is used when it has none. "Update card" sets the
  // customer's, so when that's the newer one, or another they had and chose there, it takes over (wpBilling.ts).
  const obj = (x: unknown) => (x && typeof x === "object" ? x as StripeResult : null);
  const own = obj(s.default_payment_method), theirs = obj(customer.invoice_settings?.default_payment_method);
  const chose = !!theirs && seen !== undefined && theirs.id !== seen;
  const newer = !!own && !!theirs && own.id !== theirs.id && (chose || (theirs.created ?? 0) > (own.created ?? 0)), pm = newer ? theirs : own ?? theirs;
  return {
    subId: String(s.id), itemId: item ? String(item.id) : null, status: String(s.status), alive, ok,
    kind: kindOf in PLAN_NAMES ? kindOf as PlanKind : null, every: price.recurring?.interval === "year" ? "year" : "month", cents: Number(price.unit_amount ?? 0),
    periodEnd: ms(item?.current_period_end ?? s.current_period_end), cancelAt: ms(s.cancel_at) ?? (s.cancel_at_period_end ? ms(item?.current_period_end ?? s.current_period_end) : null),
    endedAt: alive ? null : ms(s.ended_at) ?? ms(s.canceled_at) ?? Date.now(),
    failedAt: failed ? ms(inv?.status_transitions?.finalized_at) ?? ms(inv?.created) ?? Date.now() : null,
    charged: s.status === "active" && inv?.status === "paid" && (inv.amount_paid ?? 0) > 0, more: real.filter((x) => ALIVE.includes(x.status)).length > 1,
    card: pm?.card ? { brand: String(pm.card.brand ?? "card"), last4: String(pm.card.last4 ?? "") } : null,
    newCard: newer ? String(theirs!.id) : null, cardId: pm ? String(pm.id) : null, cardAt: ms(pm?.created), theirs: theirs ? String(theirs.id) : null, chose, held: s.metadata?.wp_held === "1",
  };
}
