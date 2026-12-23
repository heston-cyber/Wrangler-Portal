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
import { MOVED, asBusinessArg } from "./lib/functions";
import { usedOf } from "./lib/newLimits";
import { BY_BILLING, pauseOf, pausedError } from "./lib/paused";
import { placeOf } from "./lib/place";
import { bump, bumpDay } from "./lib/rate";
import { sessionBlocked } from "./lib/sessionLock";
import { SITE } from "./lib/site";
import { StripeError, keyMode, platformKey, stripeCall, stripeSignatureOk, type StripeResult } from "./lib/stripeApi";
import { billOf, billingOn, ensureBill, inMode, settle, stageNow } from "./lib/wpBill";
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
/** The owner of the business they're in, or a refusal. `leaving`: for receipts and cancelling, which stay open also while
 *  the platform admin has paused it or plans are switched off, so nobody pays for something they can't stop. */
async function ownerOf(ctx: MutationCtx, place: string | undefined, leaving = false) {
  const me = await staffOf(ctx);
  if (me && place !== undefined && me.place._id !== place) throw new ConvexError(MOVED);
  if (!me?.owner) throw new ConvexError("Not allowed. Only the owner can do this.");
  if (!leaving) {
    if (!billingOn()) throw new ConvexError("Plans aren't open yet.");
    if (await heldBy(ctx, me.place.businessId)) throw pausedError();
  }
  const b = await ctx.db.get(me.place.businessId);
  if (!b) throw new ConvexError("That business isn't here.");
  return { user: me.user, b };
}

/** Did the platform admin pause it? (Not the clock, for not paying.) */
const heldBy = async (ctx: QueryCtx | MutationCtx, businessId: Id<"businesses">) => { const p = await pauseOf(ctx, businessId); return !!p && p.by !== BY_BILLING; };
/** The Agency terms its owner can say yes to: what the admin offered, or, once that plan has ended, the ones it had. */
const offerFor = (row: Doc<"wpBilling">, b: Doc<"businesses">) => {
  const a = b.plan?.kind === "agency" ? b.plan.agreed : undefined;
  return row.offer ?? (!row.free && !row.sub?.alive && a?.cents ? { seats: a.seats, mobile: a.mobile, desktop: a.desktop, web: a.web, cents: a.cents } : null);
};
/** Why, as its page says it: with no subscription left there's no card to update, only a plan to choose. */
const whyShown = (why: string | null, row: Doc<"wpBilling"> | null) => (why === "card" && !row?.sub?.alive ? "ended" : why);

// ---------- the pages ----------

/** Settings › Plan: the owner's only. null: not theirs to see, or plans aren't open. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await staffOf(ctx);
    if (!me?.owner) return null;
    const businessId = me.place.businessId, b = await ctx.db.get(businessId), row = inMode(await billOf(ctx, businessId));
    if (!b || (!billingOn() && !row?.sub?.alive) || (await heldBy(ctx, businessId))) return null; // (switched off: only who still pays sees it, to cancel)
    const terms = termsOf(b), s = stageNow(row, b), seats = await seatsOf(ctx, businessId);
    const ask = (await ctx.db.query("agencyAsks").withIndex("by_business", (q) => q.eq("businessId", businessId)).order("desc").first());
    const sub = row?.sub?.alive ? row.sub : null, offer = row && s.stage !== "none" ? offerFor(row, b) : null;
    const going = (await ctx.db.query("businessDeletions").withIndex("by_business", (q) => q.eq("businessId", businessId)).collect()).find((d) => d.status === "scheduled");
    return {
      stage: s.stage, why: whyShown(s.why, row), deleteAt: going?.deleteAt ?? null, readOnlyAt: s.readOnlyAt, pausedAt: s.pausedAt, trialEndsAt: row?.trialEndsAt ?? null,
      plan: terms, sub: sub ? { kind: sub.kind ?? null, every: sub.every, cents: sub.cents, periodEnd: sub.periodEnd ?? null, cancelAt: sub.cancelAt ?? null, status: sub.status } : null,
      offer: offer && !(sub?.kind === "agency" && sub.cents === offer.cents) ? offer : null,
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
    if (!me || (await heldBy(ctx, me.place.businessId))) return null; // (paused by the platform admin: paying wouldn't help)
    const row = await billOf(ctx, me.place.businessId);
    if (!row || (row.stage !== "grace" && row.stage !== "readonly" && row.stage !== "lapsed")) return null;
    const b = await ctx.db.get(me.place.businessId), s = stageNow(row, b);
    if (!b || !s.why || (row.stage === "grace" && !me.owner)) return null;
    // "Heston can turn it back on": the first owner's name, for the team.
    const first = me.owner ? null : (await ctx.db.query("memberships").withIndex("by_business_email", (q) => q.eq("businessId", b._id)).collect()).filter((m) => m.role === "owner" && !m.revokedAt).sort((x, y) => x.createdAt - y.createdAt)[0];
    const u = first?.userId ? await ctx.db.get(first.userId) : null;
    return { stage: row.stage, why: me.owner ? whyShown(s.why, inMode(row)) : null, owner: me.owner, failedAt: me.owner ? row.failedAt ?? null : null, readOnlyAt: s.readOnlyAt, ownerName: ((u?.name as string | undefined) ?? b.ownerName ?? "").trim().split(/\s+/)[0] || null };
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

type Door = { businessId: Id<"businesses">; billId: Id<"wpBilling">; name: string; email: string; busy: number };
const OPENING = "The payment page is already opening. Give it a moment.";
/** Every way to a Stripe page starts here. `lock`: one payment page is made at a time, so nobody ends up with two plans; `busy`
 *  says whose turn it is, for one that took longer than its minute. */
export const door = internalMutation({
  args: { place: v.optional(v.string()), lock: v.optional(v.boolean()), leaving: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<Door> => {
    const { user, b } = await ownerOf(ctx, a.place, a.leaving);
    await bump(ctx, "planPage", b._id);
    const row = await ensureBill(ctx, b._id), busy = Math.max(Date.now(), (row.busyAt ?? 0) + 1);
    // Security review: with a test key in by mistake, the customer who really pays must never make way for a made-up one.
    if (row.customerId && row.live && !isLive()) throw new ConvexError("Payments for WP are being worked on. Nothing about your plan changed. Try again later.");
    if (a.lock) {
      if (row.busyAt && row.busyAt > Date.now() - 60_000) throw new ConvexError(OPENING);
      await ctx.db.patch(row._id, { busyAt: busy });
    }
    return { businessId: b._id, billId: row._id, name: b.name, email: user.email, busy };
  },
});
export const row = internalQuery({
  args: { billId: v.id("wpBilling") },
  handler: async (ctx, { billId }) => {
    const r = await ctx.db.get(billId), b = r ? await ctx.db.get(r.businessId) : null;
    if (!r || !b) throw new ConvexError("That business isn't here.");
    return { ...inMode(r), offer: offerFor(r, b), bytes: (await usedOf(ctx, b._id)).bytes };
  },
});
const PAGE_FOR = HOUR + 5 * 60_000; // a payment page is open for an hour
/** Room for everyone on the plan they're choosing? Then no more people than it has are invited while its page is open. */
export const hold = internalMutation({
  args: { ...asBusinessArg, billId: v.id("wpBilling"), name: v.string(), seats: v.number() },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.billId);
    if (!r) return;
    const { used, waiting } = await seatsOf(ctx, r.businessId);
    if (used > a.seats) throw new ConvexError(`You have ${used} people${waiting ? `, counting ${waiting === 1 ? "an invite" : `${waiting} invites`} still waiting` : ""}, and ${a.name} is for ${a.seats}. Make room first, then choose it.`);
    await ctx.db.patch(r._id, { wants: { seats: a.seats, until: Date.now() + PAGE_FOR } });
  },
});
/** `busy`: from the one opening a payment page, whose turn may be over. false: it is, or the business was paused or deleted
 *  meanwhile; then nothing is kept, and the page it made has to be closed. */
export const note = internalMutation({
  args: { billId: v.id("wpBilling"), busy: v.optional(v.number()), customerId: v.optional(v.string()), checkoutId: v.optional(v.string()), tried: v.optional(v.string()), done: v.optional(v.boolean()), failed: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<boolean> => {
    const r = await ctx.db.get(a.billId);
    if (!r || (a.busy !== undefined && r.busyAt !== a.busy) || (a.checkoutId && (await heldBy(ctx, r.businessId)))) return false;
    if (a.customerId && r.customerId && r.live && !isLive()) return false;
    await ctx.db.patch(r._id, { ...(a.checkoutId ? { checkoutId: a.checkoutId } : {}), ...(a.tried ? { tried: a.tried } : {}), ...(a.done ? { busyAt: undefined } : {}), ...(a.failed ? { wants: undefined } : {}),
      // A new customer starts clean: what was read of one in the other mode isn't theirs.
      ...(a.customerId ? { customerId: a.customerId, live: isLive(), checkoutId: undefined, sub: undefined, ok: undefined, card: undefined, pm: undefined, tried: undefined, ...(r.customerId ? { failedAt: undefined, endedAt: undefined } : {}) } : {}) });
    return true;
  },
});

const portal = async (customer: string, flow?: Record<string, unknown>, agency?: string) => String((await stripeCall("POST", "billing_portal/sessions", {
  form: { customer, configuration: await portalPages(flow?.type === "subscription_update_confirm" ? "change" : "main", SITE(), agency), return_url: `${SITE()}/settings/plan?back=1`,
    ...(flow ? { flow_data: { ...flow, after_completion: { type: "redirect", redirect: { return_url: `${SITE()}/settings/plan?back=1` } } } } : {}) },
})).url);
/** What a person reads when Stripe says no. Its own words stay in the log. */
async function said<T>(f: () => Promise<T>, why = "Nothing was charged. Try again in a minute."): Promise<T> {
  try { return await f(); } catch (e) {
    if (e instanceof ConvexError) throw e;
    console.error("wpBilling:", e instanceof Error ? e.message : e);
    throw new ConvexError(`Stripe didn't answer as it should. ${why}`);
  }
}
/** The customer this business is in the Stripe mode we're in now. One kept from the other mode (test, then live) is nobody. */
const customerIn = (r: Pick<Doc<"wpBilling">, "customerId" | "live">) => (r.customerId && !!r.live === isLive() ? r.customerId : null);

/** Choose a plan, or change it: the address of Stripe's page for it. Nothing is charged until they confirm there. */
export const choose = action({
  args: { place: v.optional(v.string()), kind: kindArg, every: everyArg },
  handler: async (ctx, a): Promise<{ url: string }> => {
    const d = await ctx.runMutation(internal.wpBilling.door, { place: a.place, lock: true });
    let opened = false;
    try {
      const page = await said(async () => {
        let r = await ctx.runQuery(internal.wpBilling.row, { billId: d.billId });
        // A payment page opened before is closed first, and then Stripe is asked what they have: whatever was paid there counts.
        if (customerIn(r)) await closePages(customerIn(r)!);
        await syncNow(ctx, d.billId);
        r = await ctx.runQuery(internal.wpBilling.row, { billId: d.billId });
        const sub = customerIn(r) && r.sub?.alive ? r.sub : null, name = PLAN_NAMES[a.kind];
        const terms = a.kind === "agency" ? null : termsOf({ plan: { kind: a.kind, at: 0 } })!;
        if (a.kind === "agency" && !r.offer) throw new ConvexError("Tell us about your agency first. We'll set up your seats and price.");
        const seats = terms?.seats ?? r.offer!.seats;
        await ctx.runMutation(internal.wpBilling.hold, { billId: d.billId, name, seats });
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
          customer = String((await stripeCall("POST", "customers", { form: { name: d.name, email: d.email, metadata: { wp_business: d.businessId } } })).id);
          if (!(await ctx.runMutation(internal.wpBilling.note, { billId: d.billId, busy: d.busy, customerId: customer }))) throw new ConvexError(OPENING);
        }
        // What's left of a free trial stays free. Stripe takes an end at least 48 hours off, so the last two days aren't kept.
        const free = r.trialEndsAt && r.trialEndsAt > Date.now() + 49 * HOUR ? Math.floor(r.trialEndsAt / 1000) : undefined;
        const meta = { wp_business: d.businessId, wp_kind: a.kind };
        const s = await stripeCall("POST", "checkout/sessions", { form: {
          mode: "subscription", customer, client_reference_id: d.businessId, line_items: [{ price, quantity: 1 }], payment_method_collection: "always", metadata: meta,
          subscription_data: { metadata: meta, ...(free ? { trial_end: free } : {}) }, expires_at: Math.floor(Date.now() / 1000) + 3600,
          success_url: `${SITE()}/settings/plan?back=1`, cancel_url: `${SITE()}/settings/plan/choose`,
        } });
        if (!(await ctx.runMutation(internal.wpBilling.note, { billId: d.billId, busy: d.busy, checkoutId: String(s.id) }))) { await closePages(customer); throw new ConvexError(OPENING); }
        return { url: String(s.url) };
      });
      opened = true;
      return page;
    } finally { await ctx.runMutation(internal.wpBilling.note, { billId: d.billId, busy: d.busy, done: true, failed: !opened }); }
  },
});

/** Closes every payment page a customer still has open. One paid or run out a moment ago says no, and that's fine; one that's
 *  still open after this is a failure, because it can still be paid on. */
async function closePages(customer: string) {
  const open = async () => ((await stripeCall("GET", "checkout/sessions", { form: { customer, status: "open", limit: 100 } })).data ?? []) as StripeResult[];
  let no: unknown = null;
  for (const s of await open()) try { await stripeCall("POST", `checkout/sessions/${s.id}/expire`); } catch (e) { no = e; }
  if (no && (await open()).length) throw no;
}
/** The platform admin paused a business or changed what it pays: a payment page it still has open is closed. */
export const closePage = internalAction({
  args: { ...asBusinessArg, billId: v.id("wpBilling"), tries: v.optional(v.number()) },
  handler: async (ctx, { billId, tries = 0 }) => {
    try {
      const customer = customerIn(await ctx.runQuery(internal.wpBilling.row, { billId }));
      if (customer) await closePages(customer);
      await syncNow(ctx, billId);
    } catch (e) {
      console.error("wpBilling close:", e instanceof Error ? e.message : e);
      if (tries < 4) await ctx.scheduler.runAfter(60_000 * 2 ** tries, internal.wpBilling.closePage, { billId, tries: tries + 1 });
    }
  },
});

/** Stripe's page for the card, for receipts and billing details (also where a plan set to end is kept), or for cancelling. */
export const manage = action({
  args: { place: v.optional(v.string()), what: v.union(v.literal("card"), v.literal("receipts"), v.literal("cancel")) },
  handler: async (ctx, a): Promise<{ url: string }> => {
    const d = await ctx.runMutation(internal.wpBilling.door, { place: a.place, leaving: true });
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
    const d = await ctx.runMutation(internal.wpBilling.door, { place: a.place, leaving: true });
    await said(() => syncNow(ctx, d.billId), "What you just did there may take a few minutes to show here.");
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
    return { seq: r.seq + 1, customer: customerIn(r), failedAt: r.failedAt ?? null, pm: r.pm ?? (r.syncedAt ? null : undefined), tried: r.tried ?? null, held: await heldBy(ctx, r.businessId) };
  },
});

type All = { r: Read | null; card: Read["card"]; gone: boolean };
const everything = async (customer: string, seen: string | null | undefined): Promise<All> => {
  const [c, s] = await Promise.all([
    stripeCall("GET", `customers/${customer}`, { form: { expand: ["invoice_settings.default_payment_method"] } }),
    stripeCall("GET", "subscriptions", { form: { customer, status: "all", limit: 20, expand: ["data.default_payment_method", "data.latest_invoice"] } }),
  ]);
  if (c.deleted) return { r: null, card: null, gone: true }; // deleted in Stripe: their next plan starts with a new customer
  const pm = c.invoice_settings?.default_payment_method;
  return { r: read((s.data ?? []) as StripeResult[], c, seen), card: pm?.card ? { brand: String(pm.card.brand), last4: String(pm.card.last4) } : null, gone: false };
};

/** Reads a customer from Stripe and saves it. When they gave a newer card, the plan is moved to it, and what they owe is
 *  tried once on it: the newest bill only. Older ones are let go, so months they couldn't use WP aren't charged. While the
 *  platform admin has the business paused, Stripe is told not to charge, and to go on after: a month that starts while it's
 *  paused is let go, a year isn't (it would be a free year) but waits, and so does what was owed before. */
async function syncNow(ctx: Pick<ActionCtx, "runMutation">, billId: Id<"wpBilling">): Promise<void> {
  const at = await ctx.runMutation(internal.wpBilling.startRead, { billId });
  if (!at?.customer) return;
  let now = await everything(at.customer, at.pm), changed = false;
  if (now.r?.alive && now.r.held !== at.held) {
    // The bills first: if this stops halfway, the subscription still says it has to be done.
    for (const i of await billsOf({ subscription: now.r.subId })) await stripeCall("POST", i.status === "draft" && !at.held ? `invoices/${i.id}/finalize` : `invoices/${i.id}`, { form: { auto_advance: !at.held } });
    await stripeCall("POST", `subscriptions/${now.r.subId}`, { form: at.held ? { pause_collection: { behavior: now.r.every === "year" ? "keep_as_draft" : "void" }, metadata: { wp_held: "1" } } : { pause_collection: "", metadata: { wp_held: "" } } });
    changed = true;
  }
  if (now.r?.alive && now.r.newCard) {
    await stripeCall("POST", `subscriptions/${now.r.subId}`, { form: { default_payment_method: now.r.newCard } });
    changed = true;
  }
  const failed = at.failedAt ?? now.r?.failedAt;
  if (now.r && !at.held && (now.r.status === "past_due" || now.r.status === "unpaid") && failed && now.r.cardAt && (now.r.chose || now.r.cardAt > failed)) {
    const how = await payNewest(now.r, at.tried);
    if (how.refused) await ctx.runMutation(internal.wpBilling.note, { billId, tried: how.refused });
    changed = how.paid || changed;
  }
  let seq = at.seq;
  if (changed) {
    const again = await ctx.runMutation(internal.wpBilling.startRead, { billId });
    if (!again?.customer) return;
    seq = again.seq; now = await everything(again.customer, again.pm);
  }
  await ctx.runMutation(internal.wpBilling.apply, { billId, seq, read: now.r, card: now.card, gone: now.gone });
}
/** The bills that still wait to be paid. */
async function billsOf(of: Record<string, string>): Promise<StripeResult[]> {
  const out: StripeResult[] = [];
  for (const status of ["draft", "open"]) out.push(...(((await stripeCall("GET", "invoices", { form: { ...of, status, limit: 100 } })).data ?? []) as StripeResult[]));
  return out;
}
/** `refused`: which bill the card said no to, and with which card, so it isn't tried again until one of them is another. */
async function payNewest(r: Read, tried: string | null): Promise<{ paid?: true; refused?: string }> {
  // "unpaid": bills made after the retries stopped wait as drafts, and one has to be finished before it can be paid.
  const open = (await billsOf({ subscription: r.subId })).sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
  if (!open.length) return {};
  const [first, ...older] = open, key = `${first.id}:${r.cardId}`;
  if (tried === key) return {};
  try {
    if (first.status === "draft") await stripeCall("POST", `invoices/${first.id}/finalize`, { form: { auto_advance: false } });
    await stripeCall("POST", `invoices/${first.id}/pay`, { idem: `wp-pay-${first.id}-${r.cardId}` }); // once for each card, however many times this runs
  } catch (e) {
    if (e instanceof StripeError && e.status === 402) return { refused: key }; // the card said no: it stays as it was
    if (!(e instanceof StripeError) || e.status === 0 || e.status === 409 || e.status === 429 || e.status >= 500) throw e; // Stripe is busy: all of it again in a minute
    console.error("wpBilling: a bill couldn't be tried:", first.id, e.message);
    return {}; // anything else says nothing about the card, so it's tried again next time
  }
  for (const i of older) try { await letGo(i); } catch (e) { console.error("wpBilling: an older bill stays open:", i.id, e instanceof Error ? e.message : e); }
  return { paid: true };
}
/** A bill nobody has to pay any more. Stripe doesn't delete a subscription's draft: it's finished first, and then void. */
async function letGo(i: StripeResult) {
  if (i.status === "draft") await stripeCall("POST", `invoices/${i.id}/finalize`, { form: { auto_advance: false } });
  await stripeCall("POST", `invoices/${i.id}/void`);
}

/** Saves what was read. An older reading never replaces a newer one. */
export const apply = internalMutation({
  args: { billId: v.id("wpBilling"), seq: v.number(), read: v.any(), card: v.any(), gone: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const row = await ctx.db.get(a.billId), r = a.read as Read | null, now = Date.now();
    if (!row || a.seq <= row.applied) return;
    const b = await ctx.db.get(row.businessId);
    if (!b) return;
    const set: Partial<Doc<"wpBilling">> = { applied: a.seq, syncedAt: now, card: r?.card ?? a.card ?? undefined, pm: r?.theirs ?? undefined };
    if (r?.alive || (row.wants && row.wants.until < now)) Object.assign(set, { checkoutId: undefined }, row.wants && row.wants.until < now ? { wants: undefined } : {}); // no page is open any more
    if (a.gone) Object.assign(set, { customerId: undefined, live: undefined, checkoutId: undefined });
    if (!r) Object.assign(set, { sub: undefined, ok: undefined, ...(row.sub ? { endedAt: row.endedAt ?? now } : {}) });
    else {
      set.sub = { id: r.subId, status: r.status, alive: r.alive, every: r.every, cents: r.cents, ...(r.itemId ? { itemId: r.itemId } : {}), ...(r.kind ? { kind: r.kind } : {}),
        ...(r.periodEnd ? { periodEnd: r.periodEnd } : {}), ...(r.cancelAt ? { cancelAt: r.cancelAt } : {}), ...(r.more ? { more: true } : {}) };
      set.ok = r.ok || undefined;
      // The first failure starts the clock and only a payment stops it: not a new try, and not cancelling. When the platform
      // admin gave it a new start (resetAt), one from before counts from then, and a plan that ended before doesn't at all.
      const past = !r.alive && !!row.resetAt && (r.endedAt ?? now) < row.resetAt;
      set.failedAt = r.ok || past ? undefined : row.failedAt ?? (r.failedAt ? Math.max(r.failedAt, row.resetAt ?? 0) : undefined);
      set.endedAt = r.alive || past ? undefined : r.endedAt ?? row.endedAt ?? now;
      if (r.ok) Object.assign(set, { free: undefined, resetAt: undefined });
      if (r.more && !row.sub?.more) await tellAdmin(ctx, `payment twice, ${b.name}`, `${b.name} has two plans at Stripe and pays for both. End one there, and give back what it paid for it.`);
    }
    if (r?.ok && r.kind) {
      const offer = r.kind === "agency" && row.offer?.cents === r.cents ? row.offer : null;
      const agreed = r.kind === "agency" ? (offer ? { seats: offer.seats, mobile: offer.mobile, desktop: offer.desktop, web: offer.web, cents: offer.cents } : b.plan?.agreed) : undefined;
      const plan = { kind: r.kind, at: now, ...(agreed ? { agreed } : {}) };
      if (b.plan?.kind !== r.kind || offer) {
        await ctx.db.patch(b._id, { plan });
        set.wants = undefined;
        // Checked before they paid, and held since; so this is only for what slipped past both.
        const { used } = await seatsOf(ctx, b._id), seats = termsOf({ plan })!.seats;
        if (used > seats) {
          await ctx.scheduler.runAfter(0, internal.bell.post, { asBusiness: b._id, businessId: b._id, kind: "payments", title: `Your ${PLAN_NAMES[r.kind]} plan is for ${seats === 1 ? "1 person" : `${seats} people`}, and you have ${used}. Remove someone, or choose a bigger plan.`, key: `plan-small:${r.subId}:${r.kind}`, link: "/settings/plan" });
          await tellAdmin(ctx, `seats, ${b.name}`, `${b.name} has ${used} people on a plan with ${seats} seats.`);
        }
      }
      if (r.kind === "agency" && !offer && agreed?.cents !== r.cents) await tellAdmin(ctx, `payment, ${b.name}`, `${b.name} pays ${r.cents / 100} dollars for Agency, which isn't the price it was given.`);
      if (offer) set.offer = undefined;
      if (r.charged && b.newLimits) await ctx.db.patch(b._id, { newLimits: undefined }); // MT4-D5: paid for, so the plan's own limits take over
    }
    // Left before the trial was over: back on the trial. An Agency's terms wait for it as an offer.
    const back = stageNow({ ...row, ...set }, b, now).stage === "trial" && !!r && !r.alive && !!b.plan && !row.offer, terms = back ? offerFor({ ...row, ...set }, b) : null;
    if (terms) set.offer = terms;
    await settle(ctx, a.billId, set, now);
    if (back && !terms) await ctx.db.patch(b._id, { plan: undefined });
  },
});
/** What only the platform admin can put right: on Site watch, a line of its own for each thing and business. One with
 *  "payment" in `what` is urgent there (siteWatch.ts isUrgent). */
const tellAdmin = async (ctx: Pick<MutationCtx, "scheduler">, what: string, error: string) => { await ctx.scheduler.runAfter(0, internal.siteWatch.jobFailed, { name: `WP's plans: ${what}`, error }); };

/** From an event, or the clock. Stripe not answering is tried again, a little later each time. */
export const sync = internalAction({
  args: { ...asBusinessArg, billId: v.id("wpBilling"), tries: v.optional(v.number()) },
  handler: async (ctx, { billId, tries = 0 }) => {
    try { await syncNow(ctx, billId); } catch (e) {
      console.error("wpBilling sync:", e instanceof Error ? e.message : e);
      if (tries < 5) await ctx.scheduler.runAfter(60_000 * 3 ** tries, internal.wpBilling.sync, { billId, tries: tries + 1 });
    }
  },
});

/** Is it still paused for not paying, with this plan? Asked just before the plan is ended. */
export const stillLapsed = internalQuery({
  args: { ...asBusinessArg, billId: v.id("wpBilling"), subId: v.string() },
  handler: async (ctx, { billId, subId }) => { const r = await ctx.db.get(billId); return r?.stage === "lapsed" && r.sub?.id === subId; },
});
/** A deleted business's plan has ended at Stripe (or never will by itself, and the platform admin hears it). */
export const ended = internalMutation({
  args: { ...asBusinessArg, deletionId: v.optional(v.id("businessDeletions")), left: v.optional(v.string()) },
  handler: async (ctx, { deletionId, left }) => {
    const d = deletionId ? await ctx.db.get(deletionId) : null, name = d?.name ?? "A business"; // (Site watch hides whole customer numbers)
    if (left) await tellAdmin(ctx, `payment after deletion, ${name}`, `${name} was deleted, but its plan is still going at Stripe, so it may still be charged. Find the customer there by that name (its number ends in ${left.slice(-5)}) and end the plan.`);
    else if (deletionId && d) await ctx.db.patch(deletionId, { stripe: undefined });
  },
});
/** Ends plans at Stripe now and lets go of what's unpaid. `lapsed`: the business is paused for not paying, so only that plan,
 *  and only if Stripe too says it isn't paid: one paid a moment ago is read again instead (the clock asks each hour, so
 *  there's no trying again here that could come late). Otherwise the business is gone, and everything it had ends. */
export const endAtStripe = internalAction({
  args: { ...asBusinessArg, customerId: v.string(), live: v.boolean(), lapsed: v.optional(v.object({ billId: v.id("wpBilling"), subId: v.string() })), deletionId: v.optional(v.id("businessDeletions")), tries: v.optional(v.number()) },
  handler: async (ctx, { asBusiness: _, tries = 0, ...a }) => {
    const { customerId, live, lapsed, deletionId } = a, bills = async (of: Record<string, string>) => { for (const i of await billsOf(of)) await letGo(i); };
    if (live !== isLive()) {
      if (!lapsed) await ctx.runMutation(internal.wpBilling.ended, { deletionId, ...(live ? { left: customerId } : {}) }); // (a test plan costs nobody anything)
      return;
    }
    try {
      if (lapsed) {
        if (!(await ctx.runQuery(internal.wpBilling.stillLapsed, lapsed))) return;
        const s = await stripeCall("GET", `subscriptions/${lapsed.subId}`);
        if (s.status !== "active" && s.status !== "trialing") {
          if (s.status !== "canceled") await stripeCall("DELETE", `subscriptions/${lapsed.subId}`);
          await bills({ subscription: lapsed.subId });
        }
        await syncNow(ctx, lapsed.billId);
        return;
      }
      await closePages(customerId); // or it could still be paid on, for a business that's gone
      for (const s of ((await stripeCall("GET", "subscriptions", { form: { customer: customerId, limit: 100 } })).data ?? []) as StripeResult[]) await stripeCall("DELETE", `subscriptions/${s.id}`);
      await bills({ customer: customerId });
      await ctx.runMutation(internal.wpBilling.ended, { deletionId });
    } catch (e) {
      console.error("wpBilling end:", e instanceof Error ? e.message : e);
      if (lapsed) return;
      if (tries < 6) await ctx.scheduler.runAfter(60_000 * 3 ** tries, internal.wpBilling.endAtStripe, { ...a, tries: tries + 1 });
      else await ctx.runMutation(internal.wpBilling.ended, { deletionId, left: customerId });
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
  // A payment for WP disputed at the bank: Stripe has a deadline for the answer, and only the platform admin can give it.
  if (!ev.account && ev.type === "charge.dispute.created") { await tellAdmin(ctx, "payment disputed", "Someone disputed a payment for WP with their bank. Open Disputes in Stripe to see whose it is, and answer it before its date."); return new Response("ok", { status: 200 }); }
  const o = (ev.data?.object ?? {}) as StripeResult, was = ev.data?.previous_attributes as StripeResult | undefined;
  const raw = o.object === "customer" ? o.id : o.customer ?? was?.customer, customerId = typeof raw === "string" ? raw : raw?.id;
  if (ev.account || !EVENTS.test(String(ev.type)) || !customerId) return new Response("not ours", { status: 200 });
  const billId = await ctx.runQuery(internal.wpBilling.billOfCustomer, { customerId: String(customerId) });
  if (!billId) return new Response("not ours", { status: 200 });
  await ctx.scheduler.runAfter(0, internal.wpBilling.sync, { billId });
  return new Response("ok", { status: 200 });
});

// ---------- the clock ----------

/** Every hour: whose time has come (a trial, two weeks, 60 days), and a plan Stripe hasn't been asked about for a day. Before
 *  anyone who pays at Stripe is made read-only or paused, Stripe is asked (and `apply` does it): they may have just paid. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let n = 0;
    for (const row of await ctx.db.query("wpBilling").collect()) {
      const read = row.syncedAt ?? 0, asks = billingOn() && !!customerIn(row), alive = !!row.sub?.alive, to = stageNow(row, await ctx.db.get(row.businessId), now).stage;
      const first = asks && (alive || !!row.checkoutId) && to !== row.stage && (to === "readonly" || to === "lapsed") && read < now - HOUR;
      if (!first) await settle(ctx, row._id, {}, now);
      const due = alive ? to !== "lapsed" && (read < now - DAY || (!!row.sub!.periodEnd && row.sub!.periodEnd < now && read < row.sub!.periodEnd + HOUR)) : !!row.checkoutId && read < now - HOUR;
      if (first || (asks && due)) await ctx.scheduler.runAfter(1000 * n++, internal.wpBilling.sync, { billId: row._id });
      const late = asks && alive && read ? Math.floor((now - read) / HOUR) : 0; // three days without an answer, then once a day
      if (late >= 72 && late % 24 === 0) await tellAdmin(ctx, "payment checks", `Stripe hasn't answered for ${late / 24} days about ${(await ctx.db.get(row.businessId))?.name ?? "a business"}'s plan.`);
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
