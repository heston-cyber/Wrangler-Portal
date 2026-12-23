// Wrangler Portal, MT5 step 4 (Heston, Dec 23: "Approve the designs", "in Stripe test mode"): how a business pays for WP.
// Its owner chooses a plan here and pays on Stripe's own page; Stripe's pages also change the card, show receipts, confirm a
// change of plan and cancel. Nothing Stripe or a browser *says* is trusted: every event and every return from a page only
// makes WP read the customer back from Stripe (`sync`), and what's read moves the business's stage (lib/wpBill.ts settle).
//
// Only the owner, in the business they're in now, reaches any of it (`door`). These functions are raw, because an owner has to
// be able to pay while their business is read-only or paused for not paying; so they check for themselves. A business the
// platform admin paused can't pay its way back in. tests/wpBilling.test.ts.
import { v, ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { action, httpAction, internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { requirePlatformAdmin } from "./lib/access";
import { MOVED } from "./lib/functions";
import { usedOf } from "./lib/newLimits";
import { pauseOf, pausedError } from "./lib/paused";
import { placeOf } from "./lib/place";
import { bump, bumpDay } from "./lib/rate";
import { sessionBlocked } from "./lib/sessionLock";
import { SITE } from "./lib/site";
import { StripeError, keyMode, platformKey, stripeCall, stripeSignatureOk, type StripeResult } from "./lib/stripeApi";
import { BY_BILLING, billOf, billingOn, ensureBill, settle, stageNow } from "./lib/wpBill";
import { PLAN_NAMES, monthSecondsOf, seatsOf, termsOf } from "./lib/wpPlans";
import { DAY } from "./lib/wpStage";
import { agencyPrice, centsFor, lookupKey, portalPages, prices, read, type Every, type Read, type SetKind } from "./lib/wpStripe";

const HOUR = 3_600_000;
const kindArg = v.union(v.literal("freelancer"), v.literal("multi"), v.literal("agency")), everyArg = v.union(v.literal("month"), v.literal("year"));
const isLive = () => keyMode(platformKey()) === "live";

// ---------- who's asking ----------

/** The signed-in person's place, staff only; null for anyone else. */
async function staffOf(ctx: QueryCtx | MutationCtx) {
  const id = await getAuthUserId(ctx), user = id ? await ctx.db.get(id) : null;
  if (!user?.email || user.role === "guest" || user.role === "admin" || (await sessionBlocked(ctx))) return null;
  const { place } = await placeOf(ctx, user);
  if (!place || (place.role !== "owner" && place.role !== "team")) return null;
  return { user: { ...user, email: user.email.toLowerCase() }, place, owner: place.role === "owner" };
}
/** The owner of the business they're in, or a refusal. */
async function ownerOf(ctx: MutationCtx, place: string | undefined) {
  const me = await staffOf(ctx);
  if (me && place !== undefined && me.place._id !== place) throw new ConvexError(MOVED);
  if (!me?.owner) throw new ConvexError("Not allowed. Only the owner can do this.");
  if (!billingOn()) throw new ConvexError("Plans aren't open yet.");
  const pause = await pauseOf(ctx, me.place.businessId);
  if (pause && pause.by !== BY_BILLING) throw pausedError();
  const b = await ctx.db.get(me.place.businessId);
  if (!b) throw new ConvexError("That business isn't here.");
  return { user: me.user, b };
}

// ---------- the pages ----------

/** Settings › Plan: the owner's only. null: not theirs to see, or plans aren't open. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await staffOf(ctx);
    if (!me?.owner || !billingOn()) return null;
    const businessId = me.place.businessId, b = await ctx.db.get(businessId), row = await billOf(ctx, businessId), pause = await pauseOf(ctx, businessId);
    if (!b || (pause && pause.by !== BY_BILLING)) return null;
    const terms = termsOf(b), s = stageNow(row, b), seats = await seatsOf(ctx, businessId);
    const ask = (await ctx.db.query("agencyAsks").withIndex("by_business", (q) => q.eq("businessId", businessId)).order("desc").first());
    const sub = row?.sub?.alive ? row.sub : null;
    return {
      stage: s.stage, why: s.why, readOnlyAt: s.readOnlyAt, pausedAt: s.pausedAt, trialEndsAt: row?.trialEndsAt ?? null,
      plan: terms, sub: sub ? { kind: sub.kind ?? null, every: sub.every, cents: sub.cents, periodEnd: sub.periodEnd ?? null, cancelAt: sub.cancelAt ?? null, status: sub.status } : null,
      offer: row?.offer && !(sub?.kind === "agency" && sub.cents === row.offer.cents) ? row.offer : null,
      card: row?.card ?? null, customer: !!row?.customerId, email: me.user.email, asked: ask?.status === "new" ? ask.at : null,
      seats, used: { bytes: (await usedOf(ctx, businessId)).bytes, seconds: monthSecondsOf(b) }, limits: !!b.newLimits, test: !isLive(),
    };
  },
});

/** The line over every page (frame 6), for the owner and the team: what's wrong, and since when. null: nothing is. */
export const notice = query({
  args: {},
  handler: async (ctx) => {
    if (!billingOn()) return null;
    const me = await staffOf(ctx);
    if (!me) return null;
    const row = await billOf(ctx, me.place.businessId);
    if (!row || (row.stage !== "grace" && row.stage !== "readonly" && row.stage !== "lapsed")) return null;
    const b = await ctx.db.get(me.place.businessId), s = stageNow(row, b);
    if (!b || !s.why || (row.stage === "grace" && !me.owner)) return null;
    // "Heston can turn it back on": the first owner's name, for the team.
    const first = me.owner ? null : (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", b._id)).collect()).filter((m) => m.role === "owner" && !m.revokedAt).sort((x, y) => x.createdAt - y.createdAt)[0];
    const u = first?.userId ? await ctx.db.get(first.userId) : null;
    return { stage: row.stage, why: s.why, owner: me.owner, failedAt: me.owner ? row.failedAt ?? null : null, readOnlyAt: s.readOnlyAt, ownerName: ((u?.name as string | undefined) ?? b.ownerName ?? "").trim().split(/\s+/)[0] || null };
  },
});

/** "Tell us about your agency" (frame 7): one open request per business, answered on the admin page. */
export const askAgency = mutation({
  args: { place: v.optional(v.string()), people: v.number(), about: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { user, b } = await ownerOf(ctx, a.place);
    if (!Number.isInteger(a.people) || a.people < 1 || a.people > 500) throw new ConvexError("How many people? A whole number from 1 to 500.");
    await bumpDay(ctx, "agencyAsk", b._id);
    const about = (a.about ?? "").replace(/[\u0000-\u0009\u000b-\u001f\u007f<>]/g, " ").trim().slice(0, 1000);
    const open = (await ctx.db.query("agencyAsks").withIndex("by_business", (q) => q.eq("businessId", b._id)).collect()).find((x) => x.status === "new");
    const said = { email: user.email, people: a.people, about: about || undefined, at: Date.now() };
    if (open) await ctx.db.patch(open._id, said);
    else await ctx.db.insert("agencyAsks", { businessId: b._id, status: "new", ...said });
    return null;
  },
});

// ---------- the ways to Stripe ----------

type Door = { businessId: Id<"businesses">; billId: Id<"wpBilling">; name: string; email: string };
/** Every way to a Stripe page starts here. `lock`: one payment page is made at a time, so nobody ends up with two plans. */
export const door = internalMutation({
  args: { place: v.optional(v.string()), lock: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<Door> => {
    const { user, b } = await ownerOf(ctx, a.place);
    await bump(ctx, "planPage", b._id);
    const row = await ensureBill(ctx, b._id);
    if (a.lock) {
      if (row.busyAt && row.busyAt > Date.now() - 60_000) throw new ConvexError("The payment page is already opening. Give it a moment.");
      await ctx.db.patch(row._id, { busyAt: Date.now() });
    }
    return { businessId: b._id, billId: row._id, name: b.name, email: user.email };
  },
});
export const row = internalQuery({
  args: { billId: v.id("wpBilling") },
  handler: async (ctx, { billId }) => {
    const r = await ctx.db.get(billId), b = r ? await ctx.db.get(r.businessId) : null;
    if (!r || !b) throw new ConvexError("That business isn't here.");
    return { ...r, seats: await seatsOf(ctx, b._id), bytes: (await usedOf(ctx, b._id)).bytes };
  },
});
export const note = internalMutation({
  args: { billId: v.id("wpBilling"), customerId: v.optional(v.string()), checkoutId: v.optional(v.string()), done: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    if (!(await ctx.db.get(a.billId))) return;
    await ctx.db.patch(a.billId, { ...(a.customerId ? { customerId: a.customerId, live: isLive() } : {}), ...(a.checkoutId ? { checkoutId: a.checkoutId } : {}), ...(a.done ? { busyAt: undefined } : {}) });
  },
});

const portal = async (customer: string, flow?: Record<string, unknown>, agency?: string) => String((await stripeCall("POST", "billing_portal/sessions", {
  form: { customer, configuration: await portalPages(flow?.type === "subscription_update_confirm" ? "change" : "main", SITE(), agency), return_url: `${SITE()}/settings/plan?back=1`,
    ...(flow ? { flow_data: { ...flow, after_completion: { type: "redirect", redirect: { return_url: `${SITE()}/settings/plan?back=1` } } } } : {}) },
})).url);
/** What a person reads when Stripe says no. Its own words stay in the log. */
async function said<T>(f: () => Promise<T>): Promise<T> {
  try { return await f(); } catch (e) {
    if (e instanceof ConvexError) throw e;
    console.error("wpBilling:", e instanceof Error ? e.message : e);
    throw new ConvexError("Stripe didn't answer as it should. Nothing was charged. Try again in a minute.");
  }
}
/** The customer this business is in the Stripe mode we're in now. One kept from the other mode (test, then live) is nobody. */
const customerIn = (r: Pick<Doc<"wpBilling">, "customerId" | "live">) => (r.customerId && !!r.live === isLive() ? r.customerId : null);

/** Choose a plan, or change it: the address of Stripe's page for it. Nothing is charged until they confirm there. */
export const choose = action({
  args: { place: v.optional(v.string()), kind: kindArg, every: everyArg },
  handler: async (ctx, a): Promise<{ url: string }> => {
    const d = await ctx.runMutation(internal.wpBilling.door, { place: a.place, lock: true });
    try {
      return await said(async () => {
        let r = await ctx.runQuery(internal.wpBilling.row, { billId: d.billId });
        // A payment page opened before is closed first, and then Stripe is asked what they have: whatever was paid there counts.
        if (r.checkoutId && customerIn(r)) { try { await stripeCall("POST", `checkout/sessions/${r.checkoutId}/expire`); } catch { /* finished or expired already */ } }
        await syncNow(ctx, d.billId);
        r = await ctx.runQuery(internal.wpBilling.row, { billId: d.billId });
        const sub = customerIn(r) && r.sub?.alive ? r.sub : null, name = PLAN_NAMES[a.kind];
        const terms = a.kind === "agency" ? null : termsOf({ plan: { kind: a.kind, at: 0 } })!;
        if (a.kind === "agency" && !r.offer) throw new ConvexError("Tell us about your agency first. We'll set up your seats and price.");
        const seats = terms?.seats ?? r.offer!.seats;
        if (r.seats.used > seats) throw new ConvexError(`You have ${r.seats.used} people${r.seats.waiting ? `, counting ${r.seats.waiting === 1 ? "an invite" : `${r.seats.waiting} invites`} still waiting` : ""}, and ${name} is for ${seats}. Make room first, then choose it.`);
        if (terms?.bytes && r.bytes > terms.bytes) throw new ConvexError(`Your videos take more room than ${name} has. Delete some first, or choose a bigger plan.`);
        const cents = a.kind === "agency" ? r.offer!.cents : centsFor(a.kind as SetKind, a.every), every: Every = a.kind === "agency" ? "month" : a.every;
        if (sub) {
          if (sub.kind === a.kind && sub.every === every && sub.cents === cents) throw new ConvexError(`You're already on ${name}.`);
          if (sub.cancelAt) throw new ConvexError("Your plan is set to end. Keep it first, then change it.");
          if (sub.status !== "active" && sub.status !== "trialing") throw new ConvexError("Your card hasn't gone through yet. Update it first, then change your plan.");
        }
        const price = a.kind === "agency" ? await agencyPrice(cents) : (await prices())[lookupKey(a.kind as SetKind, a.every)];
        if (sub) return { url: await portal(customerIn(r)!, { type: "subscription_update_confirm", subscription_update_confirm: { subscription: sub.id, items: [{ id: sub.itemId, price, quantity: 1 }] } }, a.kind === "agency" ? price : undefined) };
        let customer = customerIn(r);
        if (!customer) {
          customer = String((await stripeCall("POST", "customers", { form: { name: d.name, email: d.email, metadata: { wp_business: d.businessId } }, idem: `wp-customer-${d.billId}-${isLive() ? "live" : "test"}` })).id);
          await ctx.runMutation(internal.wpBilling.note, { billId: d.billId, customerId: customer });
        }
        // What's left of a free trial stays free. Stripe takes an end at least 48 hours off, so the last two days aren't kept.
        const free = r.trialEndsAt && r.trialEndsAt > Date.now() + 49 * HOUR ? Math.floor(r.trialEndsAt / 1000) : undefined;
        const meta = { wp_business: d.businessId, wp_kind: a.kind };
        const s = await stripeCall("POST", "checkout/sessions", { form: {
          mode: "subscription", customer, client_reference_id: d.businessId, line_items: [{ price, quantity: 1 }], payment_method_collection: "always", metadata: meta,
          subscription_data: { metadata: meta, ...(free ? { trial_end: free } : {}) }, expires_at: Math.floor(Date.now() / 1000) + 3600,
          success_url: `${SITE()}/settings/plan?back=1`, cancel_url: `${SITE()}/settings/plan/choose`,
        } });
        await ctx.runMutation(internal.wpBilling.note, { billId: d.billId, checkoutId: String(s.id) });
        return { url: String(s.url) };
      });
    } finally { await ctx.runMutation(internal.wpBilling.note, { billId: d.billId, done: true }); }
  },
});

/** Stripe's page for the card, for receipts and billing details (also where a plan set to end is kept), or for cancelling. */
export const manage = action({
  args: { place: v.optional(v.string()), what: v.union(v.literal("card"), v.literal("receipts"), v.literal("cancel")) },
  handler: async (ctx, a): Promise<{ url: string }> => {
    const d = await ctx.runMutation(internal.wpBilling.door, { place: a.place });
    return await said(async () => {
      const r = await ctx.runQuery(internal.wpBilling.row, { billId: d.billId }), customer = customerIn(r);
      if (!customer) throw new ConvexError("You haven't paid for a plan yet. Choose one first.");
      if (a.what === "card") return { url: await portal(customer, { type: "payment_method_update" }) };
      if (a.what === "cancel" && r.sub?.alive && !r.sub.cancelAt) return { url: await portal(customer, { type: "subscription_cancel", subscription_cancel: { subscription: r.sub.id } }) };
      return { url: await portal(customer) };
    });
  },
});

/** Back from one of Stripe's pages: read what happened, so the page is right at once. */
export const refresh = action({
  args: { place: v.optional(v.string()) },
  handler: async (ctx, a): Promise<null> => {
    const d = await ctx.runMutation(internal.wpBilling.door, { place: a.place });
    await said(() => syncNow(ctx, d.billId));
    return null;
  },
});

// ---------- reading Stripe ----------

export const startRead = internalMutation({
  args: { billId: v.id("wpBilling") },
  handler: async (ctx, { billId }) => {
    const r = await ctx.db.get(billId);
    if (!r) return null;
    await ctx.db.patch(billId, { seq: r.seq + 1 });
    return { seq: r.seq + 1, customer: customerIn(r), failedAt: r.failedAt ?? null };
  },
});

const everything = async (customer: string): Promise<{ r: Read | null; subs: StripeResult[]; card: Read["card"] }> => {
  const [c, s] = await Promise.all([
    stripeCall("GET", `customers/${customer}`, { form: { expand: ["invoice_settings.default_payment_method"] } }),
    stripeCall("GET", "subscriptions", { form: { customer, status: "all", limit: 20, expand: ["data.default_payment_method", "data.latest_invoice"] } }),
  ]);
  const subs = (s.data ?? []) as StripeResult[], pm = c.invoice_settings?.default_payment_method;
  return { r: read(subs, c), subs, card: pm?.card ? { brand: String(pm.card.brand), last4: String(pm.card.last4) } : null };
};

/** Reads a customer from Stripe and saves it. When they gave a newer card, the plan is moved to it, and what they owe is
 *  tried once on it: the newest bill only. Older ones are let go, so months they couldn't use WP aren't charged. */
async function syncNow(ctx: Pick<ActionCtx, "runMutation">, billId: Id<"wpBilling">): Promise<void> {
  const at = await ctx.runMutation(internal.wpBilling.startRead, { billId });
  if (!at?.customer) return;
  let now = await everything(at.customer), changed = false;
  if (now.r?.alive && now.r.newCard) {
    await stripeCall("POST", `subscriptions/${now.r.subId}`, { form: { default_payment_method: now.r.newCard } });
    changed = true;
  }
  const failed = at.failedAt ?? now.r?.failedAt;
  if (now.r && (now.r.status === "past_due" || now.r.status === "unpaid") && failed && now.r.cardAt && now.r.cardAt > failed) changed = (await payNewest(now.r)) || changed;
  let seq = at.seq;
  if (changed) {
    const again = await ctx.runMutation(internal.wpBilling.startRead, { billId });
    if (!again?.customer) return;
    seq = again.seq; now = await everything(again.customer);
  }
  await ctx.runMutation(internal.wpBilling.apply, { billId, seq, read: now.r, card: now.card });
}
async function payNewest(r: Read): Promise<boolean> {
  const owed = ((await stripeCall("GET", "invoices", { form: { subscription: r.subId, limit: 20 } })).data ?? []) as StripeResult[];
  // "unpaid": bills made after the retries stopped wait as drafts, and one has to be finished before it can be paid.
  const open = owed.filter((i) => i.status === "open" || i.status === "draft").sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
  if (!open.length) return false;
  const [first, ...older] = open;
  try {
    if (first.status === "draft") await stripeCall("POST", `invoices/${first.id}/finalize`, { form: { auto_advance: false } });
    await stripeCall("POST", `invoices/${first.id}/pay`, { idem: `wp-pay-${first.id}-${r.cardAt}` }); // once for each card, however many times this runs
  } catch (e) {
    if (!(e instanceof StripeError) || e.status >= 500 || e.status === 0) throw e;
    return false; // the card said no: it stays as it was
  }
  for (const i of older) try { await (i.status === "draft" ? stripeCall("DELETE", `invoices/${i.id}`) : stripeCall("POST", `invoices/${i.id}/void`)); } catch (e) { console.error("wpBilling: an older bill stays open:", i.id, e instanceof Error ? e.message : e); }
  return true;
}

/** Saves what was read. An older reading never replaces a newer one. */
export const apply = internalMutation({
  args: { billId: v.id("wpBilling"), seq: v.number(), read: v.any(), card: v.any() },
  handler: async (ctx, a) => {
    const row = await ctx.db.get(a.billId), r = a.read as Read | null, now = Date.now();
    if (!row || a.seq <= row.applied) return;
    const b = await ctx.db.get(row.businessId);
    if (!b) return;
    const set: Partial<Doc<"wpBilling">> = { applied: a.seq, syncedAt: now, card: r?.card ?? a.card ?? undefined };
    if (!r) Object.assign(set, { sub: undefined, ok: undefined });
    else {
      set.sub = { id: r.subId, status: r.status, alive: r.alive, every: r.every, cents: r.cents, ...(r.itemId ? { itemId: r.itemId } : {}), ...(r.kind ? { kind: r.kind } : {}),
        ...(r.periodEnd ? { periodEnd: r.periodEnd } : {}), ...(r.cancelAt ? { cancelAt: r.cancelAt } : {}), ...(r.more ? { more: true } : {}) };
      set.ok = r.ok || undefined;
      // The first failure starts the clock and only a payment stops it: not a new try, and not cancelling.
      set.failedAt = r.ok ? undefined : row.failedAt ?? r.failedAt ?? undefined;
      set.endedAt = r.alive ? undefined : r.endedAt ?? row.endedAt ?? now;
      if (r.ok) set.free = undefined;
      if (r.more) console.error("wpBilling: two plans at Stripe for one business:", row.customerId);
    }
    if (r?.ok && r.kind) {
      const offer = r.kind === "agency" && row.offer?.cents === r.cents ? row.offer : null;
      const agreed = r.kind === "agency" ? (offer ? { seats: offer.seats, mobile: offer.mobile, desktop: offer.desktop, web: offer.web, cents: offer.cents } : b.plan?.agreed) : undefined;
      if (b.plan?.kind !== r.kind || offer) await ctx.db.patch(b._id, { plan: { kind: r.kind, at: now, ...(agreed ? { agreed } : {}) } });
      if (offer) set.offer = undefined;
      if (r.charged && b.newLimits) await ctx.db.patch(b._id, { newLimits: undefined }); // MT4-D5: paid for, so the plan's own limits take over
    }
    const s = await settle(ctx, a.billId, set, now);
    if (s?.stage === "trial" && r && !r.alive && b.plan && !row.offer) await ctx.db.patch(b._id, { plan: undefined }); // left before the trial was over: back on the trial
  },
});

/** From an event, or the clock. Stripe not answering is tried again, a little later each time. */
export const sync = internalAction({
  args: { billId: v.id("wpBilling"), tries: v.optional(v.number()) },
  handler: async (ctx, { billId, tries = 0 }) => {
    try { await syncNow(ctx, billId); } catch (e) {
      console.error("wpBilling sync:", e instanceof Error ? e.message : e);
      if (tries < 5) await ctx.scheduler.runAfter(60_000 * 3 ** tries, internal.wpBilling.sync, { billId, tries: tries + 1 });
    }
  },
});

/** Ends a customer's plans at Stripe now and lets go of what's unpaid: the business is paused for not paying, or gone. */
export const endAtStripe = internalAction({
  args: { customerId: v.string(), live: v.boolean(), tries: v.optional(v.number()) },
  handler: async (ctx, { customerId, live, tries = 0 }) => {
    if (live !== isLive()) { console.error("wpBilling: a plan is left in Stripe's other mode:", customerId); return; }
    try {
      const subs = ((await stripeCall("GET", "subscriptions", { form: { customer: customerId, limit: 20 } })).data ?? []) as StripeResult[];
      for (const s of subs) await stripeCall("DELETE", `subscriptions/${s.id}`);
      for (const i of ((await stripeCall("GET", "invoices", { form: { customer: customerId, status: "open", limit: 50 } })).data ?? []) as StripeResult[]) await stripeCall("POST", `invoices/${i.id}/void`);
    } catch (e) {
      console.error("wpBilling end:", e instanceof Error ? e.message : e);
      if (tries < 6) await ctx.scheduler.runAfter(60_000 * 3 ** tries, internal.wpBilling.endAtStripe, { customerId, live, tries: tries + 1 });
    }
  },
});

// ---------- Stripe's events ----------

export const billOfCustomer = internalQuery({
  args: { customerId: v.string() },
  handler: async (ctx, { customerId }) => (await ctx.db.query("wpBilling").withIndex("by_customer", (q) => q.eq("customerId", customerId)).first())?._id ?? null,
});
const EVENTS = /^(customer\.(updated|deleted|subscription\.)|invoice\.|checkout\.session\.|payment_method\.)/;

/** POST /stripe/billing: events of WP's own Stripe account, signed with STRIPE_BILLING_WEBHOOK_SECRET. An event only says
 *  whose plan to read again. A connected account's (`account`) and the other mode's aren't WP's own. */
export const billingWebhook = httpAction(async (ctx, req) => {
  const secret = process.env.STRIPE_BILLING_WEBHOOK_SECRET, body = await req.text();
  if (!secret || !(await stripeSignatureOk(body, req.headers.get("stripe-signature"), secret))) return new Response("bad signature", { status: 400 });
  let ev: StripeResult;
  try { ev = JSON.parse(body); } catch { return new Response("bad body", { status: 400 }); }
  if (!keyMode(platformKey())) return new Response("no key", { status: 500 });
  if (!!ev.livemode !== isLive()) return new Response("other mode", { status: 200 });
  const o = (ev.data?.object ?? {}) as StripeResult, was = ev.data?.previous_attributes as StripeResult | undefined;
  const raw = o.object === "customer" ? o.id : o.customer ?? was?.customer, customerId = typeof raw === "string" ? raw : raw?.id;
  if (ev.account || !EVENTS.test(String(ev.type)) || !customerId) return new Response("not ours", { status: 200 });
  const billId = await ctx.runQuery(internal.wpBilling.billOfCustomer, { customerId: String(customerId) });
  if (!billId) return new Response("not ours", { status: 200 });
  await ctx.scheduler.runAfter(0, internal.wpBilling.sync, { billId });
  return new Response("ok", { status: 200 });
});

// ---------- the clock ----------

/** Every hour: whose time has come (a trial, two weeks, 60 days), and a plan Stripe hasn't been asked about for a day. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let n = 0;
    for (const row of await ctx.db.query("wpBilling").collect()) {
      const s = await settle(ctx, row._id, {}, now);
      const due = row.sub?.alive && ((row.syncedAt ?? 0) < now - DAY || (!!row.sub.periodEnd && row.sub.periodEnd < now && (row.syncedAt ?? 0) < row.sub.periodEnd + HOUR));
      if (billingOn() && s?.stage !== "lapsed" && due && customerIn(row)) await ctx.scheduler.runAfter(1000 * n++, internal.wpBilling.sync, { billId: row._id });
    }
  },
});

// ---------- the platform admin's side ----------

/** The Requests tab: who asked about the Agency plan, waiting first. */
export const asks = query({
  args: {},
  handler: async (ctx) => {
    await requirePlatformAdmin(ctx);
    const some = async (status: "new" | "done", n: number) => await ctx.db.query("agencyAsks").withIndex("by_status", (q) => q.eq("status", status)).order("desc").take(n);
    const out = [];
    for (const x of [...(await some("new", 200)), ...(await some("done", 50))]) {
      const b = await ctx.db.get(x.businessId);
      if (b) out.push({ _id: x._id, businessId: b._id, business: b.name, email: x.email, people: x.people, about: x.about ?? null, at: x.at, status: x.status, answeredAt: x.answeredAt ?? null });
    }
    return out;
  },
});
export const closeAsk = mutation({
  args: { askId: v.string() },
  handler: async (ctx, { askId }) => {
    await requirePlatformAdmin(ctx);
    const id = ctx.db.normalizeId("agencyAsks", askId), x = id ? await ctx.db.get(id) : null;
    if (x?.status === "new") await ctx.db.patch(x._id, { status: "done", answeredAt: Date.now() });
    return null;
  },
});
