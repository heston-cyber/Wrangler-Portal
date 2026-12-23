// MT5 step 4 (Heston, Dec 23: "Approve the designs"): paying for WP, against a Stripe of the tests' own. T5.9 a free trial,
// then a plan paid at Stripe. T5.10 a card that fails: two weeks, read-only, paused, and paying brings it back (what
// read-only stops is tests/readOnly.test.ts). T5.11 only the owner, in their own business, and only Stripe's word.
// T5.12 a plan's video storage and transcripts.
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import { internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { signForTest } from "../convex/lib/stripeApi";
import { DAY, standingOf } from "../convex/lib/wpStage";
import { startTrial } from "../convex/lib/wpBill";
import { modules } from "./matrix";
import { business, person } from "./helpers/places";
import { fakeStripe } from "./helpers/fakeStripe";

const api = anyApi, ADMIN = "admin@platform.example", SECRET = "whsec_test";
beforeAll(() => {
  delete process.env.ALLOWED_EMAILS;
  process.env.PLATFORM_ADMINS = ADMIN;
  process.env.SITE_URL = "https://preview.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://x.convex.site";
  process.env.RESEND_API_KEY = "re_test"; process.env.EMAIL_ONLY_TO = "";
  process.env.STRIPE_BILLING_WEBHOOK_SECRET = SECRET;
});
beforeEach(() => { process.env.WP_BILLING = "on"; process.env.STRIPE_PLATFORM_KEY = "sk_test_x"; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function start(trialDays: number | null = 14) {
  const t = convexTest(schema, modules) as never as Parameters<typeof business>[0], stripe = fakeStripe();
  vi.stubGlobal("fetch", vi.fn(stripe.fetch));
  const a = await business(t, "Alpha Films"), boss = t.withIdentity({ subject: a.bossSub });
  if (trialDays !== null) await t.run((ctx) => startTrial(ctx as never, a.biz, Date.now() - (14 - trialDays) * DAY));
  const adminSub = await t.run(async (ctx) => { const u = await ctx.db.insert("users", { email: ADMIN, name: "Admin", role: "admin" }); return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`; });
  const bill = () => t.run(async (ctx) => (await ctx.db.query("wpBilling").collect()).find((x) => x.businessId === a.biz)!) as Promise<Doc<"wpBilling">>;
  const biz = () => t.run(async (ctx) => (await ctx.db.get(a.biz))!) as Promise<Doc<"businesses">>;
  const settle = async () => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); await t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
  const event = async (type: string, object: unknown, more = {}, secret = SECRET) => {
    const body = JSON.stringify({ id: `evt_${Math.random()}`, type, livemode: false, data: { object }, ...more });
    const r = await (t as unknown as { fetch: (p: string, i: RequestInit) => Promise<Response> }).fetch("/stripe/billing", { method: "POST", body, headers: { "stripe-signature": await signForTest(body, secret) } });
    await settle();
    return `${r.status} ${await r.text()}`;
  };
  const patch = (p: Partial<Doc<"wpBilling">>) => bill().then((b) => t.run((ctx) => ctx.db.patch(b._id, p)));
  const tick = async () => { await t.mutation(internal.wpBilling.tick, {}); await settle(); };
  const choose = (kind = "multi", every = "month") => boss.action(api.wpBilling.choose, { kind, every }) as Promise<{ url: string }>;
  /** Chooses a plan, pays, and Stripe says so. */
  const buy = async (kind = "multi", every = "month") => {
    await choose(kind, every);
    const sub = stripe.pay(Object.keys(stripe.checkouts).at(-1)!);
    expect(await event("checkout.session.completed", { object: "checkout.session", customer: sub.customer })).toBe("200 ok");
    return sub;
  };
  return { t, stripe, a, boss, admin: t.withIdentity({ subject: adminSub }), bill, biz, settle, event, patch, tick, choose, buy };
}
const page = (x: { query: (f: never, a: never) => Promise<unknown> }) => x.query(api.wpBilling.mine as never, {} as never) as Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any
const paused = (w: Awaited<ReturnType<typeof start>>) => w.t.run(async (ctx) => (await ctx.db.query("businessPauses").collect()).filter((p) => !p.endedAt));

describe("the clock (MT5-D8, D9)", () => {
  const at = (days: number) => 1_000 * DAY + days * DAY, t0 = at(0);
  test("a trial is 14 days, then read-only for 60, then paused", () => {
    const c = { trialEndsAt: t0 };
    expect(standingOf(c, t0 - 1)).toMatchObject({ stage: "trial", readOnlyAt: t0 });
    expect(standingOf(c, t0)).toMatchObject({ stage: "readonly", why: "trial" });
    expect(standingOf(c, at(60) - 1).stage).toBe("readonly");
    expect(standingOf(c, at(60)).stage).toBe("lapsed");
  });
  test("a failed card is two weeks of full use, then the same", () => {
    const c = { trialEndsAt: at(-90), failedAt: t0 };
    expect(standingOf(c, at(14) - 1)).toMatchObject({ stage: "grace", why: "card", readOnlyAt: at(14) });
    expect(standingOf(c, at(14)).stage).toBe("readonly");
    expect(standingOf(c, at(74) - 1).stage).toBe("readonly");
    expect(standingOf(c, at(74)).stage).toBe("lapsed");
    expect(standingOf({ ...c, ok: true }, at(100)).stage).toBe("paid");
  });
  test("a plan that ended is read-only at once, unless some trial is left; no billing, or free, never lapses", () => {
    expect(standingOf({ endedAt: t0, trialEndsAt: at(-90) }, t0)).toMatchObject({ stage: "readonly", why: "ended", pausedAt: at(60) });
    expect(standingOf({ endedAt: t0, trialEndsAt: at(5) }, t0)).toMatchObject({ stage: "trial" });
    for (const c of [null, {}, { free: true, failedAt: 1, endedAt: 1, trialEndsAt: 1 }]) expect(standingOf(c, at(900)).stage).toBe("none");
  });
});

describe("T5.9 a trial, then a plan", () => {
  test("choosing keeps the trial's days, one customer and one plan; nothing changes until Stripe says it's paid", async () => {
    const w = await start(10), { stripe, boss } = w;
    await w.t.run((ctx) => ctx.db.patch(w.a.biz, { newLimits: true }));
    expect(await page(boss)).toMatchObject({ stage: "trial", plan: null, sub: null, test: true });
    expect((await w.choose()).url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const c = Object.values(stripe.checkouts)[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(c.form).toMatchObject({ mode: "subscription", payment_method_collection: "always", success_url: "https://preview.wranglerportal.com/settings/plan?back=1" });
    expect(Math.abs(Number(c.form.subscription_data.trial_end) * 1000 - (Date.now() + 10 * DAY))).toBeLessThan(60_000);
    expect(stripe.prices[c.form.line_items[0].price]).toMatchObject({ unit_amount: 9900, lookup_key: "wp_multi_month_v1", recurring: { interval: "month" } });
    expect(stripe.calls.every((x) => x.account === null)).toBe(true); // WP's own account, never a business's
    expect((await w.biz()).plan).toBeUndefined();
    expect((await w.bill()).stage).toBe("trial");
    stripe.pay(Object.keys(stripe.checkouts)[0]);
    await boss.action(api.wpBilling.refresh, {}); // back from the page, before any event
    expect(await page(boss)).toMatchObject({ stage: "paid", plan: { kind: "multi" }, sub: { kind: "multi", every: "month", cents: 9900, status: "trialing" }, card: { last4: "4242" } });
    expect((await w.biz()).newLimits).toBe(true); // a card isn't a payment: the starting limits stay until the first one
    const sub = Object.values(stripe.subs)[0] as Record<string, unknown>; sub.status = "active";
    await w.event("customer.subscription.updated", { object: "subscription", customer: sub.customer });
    expect((await w.biz()).newLimits).toBeUndefined();
  });

  test("in a trial's last two days, or after it, the first month is paid at once; a year costs ten months", async () => {
    const w = await start(1);
    await w.buy("freelancer", "year");
    const c = Object.values(w.stripe.checkouts)[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(c.form.subscription_data.trial_end).toBeUndefined();
    expect(await page(w.boss)).toMatchObject({ stage: "paid", sub: { every: "year", cents: 39000 } });
  });

  test("two payment pages never make two plans: the older one is closed, and one just paid counts", async () => {
    const w = await start();
    await w.choose("freelancer"); await w.choose("multi");
    const [first, second] = Object.keys(w.stripe.checkouts);
    expect(() => w.stripe.pay(first)).toThrow(/closed/);
    w.stripe.pay(second); // paid in another tab, and Stripe's event isn't here yet
    await expect(w.choose("multi")).rejects.toThrow(/already on Multi-user/);
    expect(Object.keys(w.stripe.subs)).toHaveLength(1);
    expect(Object.keys(w.stripe.customers)).toHaveLength(1);
    await w.patch({ busyAt: Date.now() });
    await expect(w.choose("freelancer")).rejects.toThrow(/already opening/);
  });

  test("changing plan is confirmed on Stripe's page; a plan too small for the people or the videos is refused first", async () => {
    const w = await start();
    await w.buy("multi");
    await w.choose("multi", "year");
    const p = w.stripe.portals.at(-1)!, sub = Object.values(w.stripe.subs)[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(p.flow_data).toMatchObject({ type: "subscription_update_confirm", subscription_update_confirm: { subscription: sub.id, items: { 0: { id: sub.items.data[0].id, quantity: "1" } } } });
    expect(Object.keys(w.stripe.checkouts)).toHaveLength(1);
    await person(w.t, "team@alpha.example", [[w.a.biz, "team"]]);
    await expect(w.choose("freelancer")).rejects.toThrow(/You have 2 people, and Freelancer is for 1/);
    await w.t.run(async (ctx) => { for (const m of await ctx.db.query("memberships").collect()) if (m.role === "team") await ctx.db.patch(m._id, { revokedAt: 1 }); });
    const videoId = await w.t.run((ctx) => ctx.db.insert("videos", { businessId: w.a.biz, projectId: w.a.project, title: "V", createdAt: 0, updatedAt: 0 } as never));
    await w.t.run((ctx) => ctx.db.insert("versions", { businessId: w.a.biz, videoId, number: 1, status: "ready", bunnyGuid: "g", fileName: "v.mp4", storageBytes: 600e9, startTimecode: "01:00:00:00", createdAt: 0 } as never));
    await expect(w.choose("freelancer")).rejects.toThrow(/more room than Freelancer/);
    sub.items.data[0].price = Object.values(w.stripe.prices).find((x) => (x as { lookup_key: string }).lookup_key === "wp_multi_year_v1");
    await w.event("customer.subscription.updated", { object: "subscription", customer: sub.customer });
    expect(await page(w.boss)).toMatchObject({ sub: { every: "year", cents: 99000 } });
  });

  test("cancelling keeps the plan to the end of what's paid, then it's read-only; choosing again brings it back", async () => {
    const w = await start(-30), sub = await w.buy();
    await w.boss.action(api.wpBilling.manage, { what: "cancel" });
    expect(w.stripe.portals.at(-1)!.flow_data.type).toBe("subscription_cancel");
    sub.cancel_at_period_end = true;
    await w.event("customer.subscription.updated", { object: "subscription", customer: sub.customer });
    expect((await page(w.boss)).sub.cancelAt).toBeGreaterThan(Date.now());
    expect((await w.bill()).stage).toBe("paid");
    await expect(w.choose("freelancer")).rejects.toThrow(/set to end/);
    Object.assign(sub, { status: "canceled", ended_at: Math.floor(Date.now() / 1000) });
    await w.event("customer.subscription.deleted", { object: "subscription", customer: sub.customer });
    expect(await page(w.boss)).toMatchObject({ stage: "readonly", why: "ended", sub: null });
    expect(await w.boss.query(api.wpBilling.notice, {})).toMatchObject({ stage: "readonly", why: "ended", owner: true });
    await w.buy("freelancer");
    expect(await page(w.boss)).toMatchObject({ stage: "paid", plan: { kind: "freelancer" } });
  });

  test("a new business starts its trial only once plans are open; with them off nobody lapses and there's no page", async () => {
    const w = await start(-90);
    await w.tick();
    expect((await w.bill()).stage).toBe("lapsed");
    expect(await paused(w)).toHaveLength(1);
    process.env.WP_BILLING = "";
    expect(await page(w.boss)).toBeNull();
    await w.tick(); // switched off: everyone's let go at once
    expect((await w.bill()).stage).toBe("none");
    expect(await paused(w)).toHaveLength(0);
    await expect(w.choose()).rejects.toThrow(/aren't open yet/);
    const b = await business(w.t, "Beta Films");
    await w.t.run((ctx) => startTrial(ctx as never, b.biz));
    expect(await w.t.run(async (ctx) => (await ctx.db.query("wpBilling").collect()).length)).toBe(1);
  });
});

describe("T5.10 a card that fails", () => {
  /** On a plan whose card failed `days` ago. */
  async function failing(days: number) {
    const w = await start(-60), sub = await w.buy();
    sub.status = "past_due";
    const inv = w.stripe.bill(sub, "open", Math.floor((Date.now() - days * DAY) / 1000));
    w.stripe.cards[sub.default_payment_method].created -= 100 * 86_400; // the card is older than its failing
    await w.event("invoice.payment_failed", { object: "invoice", customer: sub.customer });
    return { ...w, sub, inv };
  }
  test("two weeks of full use, then read-only, then paused, and the plan ends at Stripe so nothing more is charged", async () => {
    const w = await failing(1);
    expect(await page(w.boss)).toMatchObject({ stage: "grace", why: "card" });
    expect(await w.boss.query(api.wpBilling.notice, {})).toMatchObject({ stage: "grace", why: "card", owner: true });
    await w.boss.mutation(api.library.createProject, { name: "Still working" });
    await w.patch({ failedAt: Date.now() - 15 * DAY });
    await w.tick();
    expect((await w.bill()).stage).toBe("readonly");
    await expect(w.boss.mutation(api.library.createProject, { name: "No" })).rejects.toThrow(/read-only right now, so this wasn't saved/);
    w.sub.status = "unpaid"; // Stripe gave up trying; the first failure still counts
    await w.event("customer.subscription.updated", { object: "subscription", customer: w.sub.customer });
    expect((await w.bill()).failedAt).toBeLessThan(Date.now() - 14 * DAY);
    await w.patch({ failedAt: Date.now() - 75 * DAY });
    await w.tick();
    expect(await paused(w)).toMatchObject([{ by: "billing" }]);
    expect(w.sub.status).toBe("canceled");
    expect(w.inv.status).toBe("void");
    await expect(w.boss.query(api.library.overview, {})).rejects.toThrow(/paused/i);
    // Its plan ended because it was paused: that's no fresh start.
    await w.event("customer.subscription.deleted", { object: "subscription", customer: w.sub.customer });
    expect((await w.bill()).stage).toBe("lapsed");
    // Its owner can still choose a plan, and that turns it on again.
    expect(await page(w.boss)).toMatchObject({ stage: "lapsed" });
    await w.buy("multi");
    expect(await paused(w)).toHaveLength(0);
    await w.boss.mutation(api.library.createProject, { name: "Back" });
  });

  test("a new card pays the newest bill once, lets the older ones go, and is the plan's card from then on", async () => {
    const w = await failing(40);
    expect((await w.bill()).stage).toBe("readonly");
    const newest = w.stripe.bill(w.sub, "draft", Math.floor(Date.now() / 1000) - 10 * 86_400);
    w.sub.status = "unpaid";
    await w.boss.action(api.wpBilling.manage, { what: "card" });
    expect(w.stripe.portals.at(-1)!.flow_data.type).toBe("payment_method_update");
    w.stripe.customers[w.sub.customer].invoice_settings.default_payment_method = w.stripe.card("1111");
    await w.event("customer.updated", { object: "customer", id: w.sub.customer });
    await w.boss.action(api.wpBilling.refresh, {});
    expect([w.inv.status, newest.status]).toEqual(["void", "paid"]);
    expect(w.stripe.count("POST", /\/pay$/)).toBe(1);
    expect(await page(w.boss)).toMatchObject({ stage: "paid", card: { last4: "1111" } });
    expect((await w.bill()).failedAt).toBeUndefined();
  });

  test("a new card that's refused too changes nothing, and isn't tried again and again", async () => {
    const w = await failing(5), pm = w.stripe.card("0002");
    w.stripe.declined.add(pm);
    w.stripe.customers[w.sub.customer].invoice_settings.default_payment_method = pm;
    await w.event("customer.updated", { object: "customer", id: w.sub.customer });
    expect(w.inv.status).toBe("open");
    expect((await w.bill()).stage).toBe("grace");
  });

  test("a pause the platform admin made isn't ended by paying, and can't be paid out of", async () => {
    const w = await start(-90);
    await w.admin.mutation(api.platform.pause, { businessId: w.a.biz, reason: "Reported", hard: false });
    await w.tick();
    expect(await paused(w)).toMatchObject([{ by: ADMIN }]);
    expect(await page(w.boss)).toBeNull();
    await expect(w.choose()).rejects.toThrow(/paused/i);
    // One the clock made and the admin undid gives two weeks to choose.
    await w.admin.mutation(api.platform.unpause, { businessId: w.a.biz });
    await w.tick();
    expect(await paused(w)).toMatchObject([{ by: "billing" }]);
    await w.admin.mutation(api.platform.unpause, { businessId: w.a.biz });
    await w.tick();
    expect(await paused(w)).toHaveLength(0);
    expect((await w.bill()).stage).toBe("trial");
  });

  test("the platform's own business never lapses", async () => {
    const w = await start(-300);
    await w.t.run((ctx) => ctx.db.patch(w.a.biz, { protected: true }));
    await w.tick();
    expect((await w.bill()).stage).toBe("grace");
    expect(await paused(w)).toHaveLength(0);
  });
});

describe("T5.11 who can, and whose word counts", () => {
  test("only the owner, in the business they're in: team, clients, vendors, strangers and the admin get nothing and open nothing", async () => {
    const w = await start(-20), { t, a } = w;
    await w.tick();
    const b = await business(t, "Beta Films");
    const people: Record<string, ReturnType<typeof t.withIdentity>> = { nobody: t as never, admin: w.admin };
    for (const r of ["team", "client", "vendor"] as const) people[r] = t.withIdentity({ subject: (await person(t, `${r}@x.example`, [[a.biz, r]])).subs[0] });
    for (const [who, as] of Object.entries(people)) {
      expect(await page(as), who).toBeNull();
      for (const go of [() => as.action(api.wpBilling.choose, { kind: "multi", every: "month" }), () => as.action(api.wpBilling.manage, { what: "card" }), () => as.action(api.wpBilling.refresh, {}), () => as.mutation(api.wpBilling.askAgency, { people: 5 })])
        await expect(go(), who).rejects.toThrow(/Not allowed\. Only the owner/);
    }
    expect(w.stripe.calls).toEqual([]);
    // The team hears it's read-only and who can change that; clients and vendors don't.
    expect(await people.team.query(api.wpBilling.notice, {})).toEqual({ stage: "readonly", why: "trial", owner: false, failedAt: null, readOnlyAt: expect.any(Number), ownerName: "Alpha" });
    for (const who of ["client", "vendor", "nobody", "admin"]) expect(await people[who].query(api.wpBilling.notice, {}), who).toBeNull();
    // Another business's owner pays for their own, never this one.
    const beta = t.withIdentity({ subject: b.bossSub });
    await beta.action(api.wpBilling.choose, { kind: "freelancer", every: "month" });
    expect((await w.bill()).customerId).toBeUndefined();
    // Someone in both, moved to the other in another tab, is told instead of paying for the wrong one.
    const both = await person(t, "robin@reyes.example", [[a.biz, "owner"], [b.biz, "owner"]]);
    await expect(t.withIdentity({ subject: both.subs[0] }).action(api.wpBilling.choose, { kind: "multi", every: "month", place: both.ids[1] })).rejects.toThrow(/in another business now/);
  });

  test("an event that's forged, a connected account's, the other mode's or a stranger's does nothing; a true one is read back, not believed", async () => {
    const w = await start(), sub = await w.buy(), of = { object: "subscription", customer: sub.customer, status: "canceled" };
    const reads = w.stripe.count("GET", /^subscriptions/);
    expect(await w.event("customer.subscription.deleted", of, {}, "whsec_other")).toBe("400 bad signature");
    expect(await w.event("customer.subscription.deleted", of, { account: "acct_1" })).toBe("200 not ours");
    expect(await w.event("customer.subscription.deleted", of, { livemode: true })).toBe("200 other mode");
    expect(await w.event("customer.subscription.deleted", { ...of, customer: "cus_other" })).toBe("200 not ours");
    expect(w.stripe.count("GET", /^subscriptions/)).toBe(reads);
    expect(await w.event("customer.subscription.deleted", of)).toBe("200 ok"); // an old event: Stripe itself says it's active
    expect((await w.bill()).stage).toBe("paid");
  });

  test("an older reading never replaces a newer one; Stripe being down is tried again", async () => {
    const w = await start(), sub = await w.buy(), b = await w.bill();
    await w.t.mutation(internal.wpBilling.apply, { billId: b._id, seq: b.applied, read: null, card: null });
    expect((await w.bill()).sub?.id).toBe(sub.id);
    w.stripe.down = true;
    await expect(w.boss.action(api.wpBilling.refresh, {})).rejects.toThrow(/Nothing was charged/);
    sub.status = "past_due";
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await w.t.action(internal.wpBilling.sync, { billId: b._id });
    w.stripe.down = false;
    await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers();
    expect((await w.bill()).stage).toBe("grace");
  });

  test("a customer from Stripe's test mode is nobody once the live key is in", async () => {
    const w = await start(), sub = await w.buy();
    process.env.STRIPE_PLATFORM_KEY = "sk_live_x";
    await w.choose("freelancer");
    const c = Object.values(w.stripe.checkouts).at(-1) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(c.form.customer).not.toBe(sub.customer);
  });

  test("deleting a business ends its plan at Stripe", async () => {
    const w = await start(), sub = await w.buy();
    await w.t.action(internal.wpBilling.endAtStripe, { customerId: sub.customer, live: true });
    expect(sub.status).toBe("trialing"); // the other mode's isn't touched
    await w.t.action(internal.wpBilling.endAtStripe, { customerId: sub.customer, live: false });
    expect(sub.status).toBe("canceled");
  });
});

describe("the Agency plan", () => {
  const TERMS = { kind: "agency", seats: 8, mobile: 2, desktop: 3, web: 3 };
  test("asked for once, answered with seats and a price, paid at that price; more people never come before paying more", async () => {
    const w = await start(-20), set = (plan: unknown) => w.admin.mutation(api.platform.setPlan, { businessId: w.a.biz, plan });
    await w.tick();
    await expect(w.choose("agency")).rejects.toThrow(/Tell us about your agency/);
    await expect(w.boss.mutation(api.wpBilling.askAgency, { people: 0 })).rejects.toThrow(/whole number/);
    await w.boss.mutation(api.wpBilling.askAgency, { people: 6 });
    await w.boss.mutation(api.wpBilling.askAgency, { people: 8, about: "Two <b>offices" });
    expect(await w.admin.query(api.wpBilling.asks, {})).toMatchObject([{ business: "Alpha Films", people: 8, about: "Two  b offices", status: "new" }]);
    await expect(w.boss.query(api.wpBilling.asks, {})).rejects.toThrow(/Not allowed/);
    await set({ ...TERMS, cents: 45000 });
    expect(await w.admin.query(api.wpBilling.asks, {})).toMatchObject([{ status: "done" }]);
    expect(await page(w.boss)).toMatchObject({ stage: "trial", plan: { kind: "agency", seats: 8 }, offer: { cents: 45000 } }); // two weeks to start paying
    await w.buy("agency");
    expect(await page(w.boss)).toMatchObject({ stage: "paid", plan: { kind: "agency", seats: 8, cents: 45000 }, offer: null });
    await set({ ...TERMS, seats: 9, cents: 45000 }); // the same price: at once
    expect((await w.biz()).plan?.agreed?.seats).toBe(9);
    await set({ ...TERMS, seats: 20, cents: 90000 }); // a new price: when its owner confirms it
    expect((await w.biz()).plan?.agreed?.seats).toBe(9);
    await w.choose("agency");
    const sub = Object.values(w.stripe.subs)[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    sub.items.data[0].price = Object.values(w.stripe.prices).find((x) => (x as { unit_amount: number }).unit_amount === 90000);
    await w.event("customer.subscription.updated", { object: "subscription", customer: sub.customer });
    expect((await w.biz()).plan?.agreed).toMatchObject({ seats: 20, cents: 90000 });
    await expect(set({ kind: "multi" })).rejects.toThrow(/pays for its plan at Stripe/);
    await expect(set(null)).rejects.toThrow(/pays for its plan at Stripe/);
  });
  test("a plan the admin gives with no price is free and never lapses", async () => {
    const w = await start(-90);
    await w.tick();
    await w.admin.mutation(api.platform.setPlan, { businessId: w.a.biz, plan: TERMS });
    expect(await paused(w)).toHaveLength(0);
    expect(await page(w.boss)).toMatchObject({ stage: "none", plan: { kind: "agency" } });
  });
});

describe("T5.12 what a plan holds", () => {
  test("video stops at the plan's storage and transcripts at its hours for the month; next month starts again", async () => {
    const w = await start(-60);
    await w.buy("freelancer");
    const videoId = await w.t.run((ctx) => ctx.db.insert("videos", { businessId: w.a.biz, projectId: w.a.project, title: "V", createdAt: 0, updatedAt: 0 } as never)) as Id<"videos">;
    const v1 = await w.t.run((ctx) => ctx.db.insert("versions", { businessId: w.a.biz, videoId, number: 1, status: "ready", bunnyGuid: "g", fileName: "v.mp4", storageBytes: 499e9, lengthSeconds: 3600, startTimecode: "01:00:00:00", createdAt: 0 } as never)) as Id<"versions">;
    const room = (size: number) => w.t.query(internal.limits.room, { videoId, size, asBusiness: w.a.biz } as never);
    expect(await room(1e9)).toBeNull();
    expect(await room(2e9)).toMatch(/500 GB, the most your Freelancer plan holds/);
    const take = () => w.t.mutation(internal.limits.takeHours, { versionId: v1, asBusiness: w.a.biz } as never);
    expect(await take()).toBeNull();
    expect((await page(w.boss)).used).toEqual({ bytes: 499e9, seconds: 3600 });
    await w.t.run(async (ctx) => { const b = (await ctx.db.get(w.a.biz))!; await ctx.db.patch(b._id, { monthSeconds: { ...b.monthSeconds!, n: 19.5 * 3600 } }); });
    expect(await take()).toMatch(/More come on the 1st/);
    await w.t.run(async (ctx) => { await ctx.db.patch(w.a.biz, { monthSeconds: { month: "2020-01", n: 1e6 } }); });
    expect(await take()).toBeNull();
    // An Agency's are as agreed: WP doesn't stop them.
    await w.t.run((ctx) => ctx.db.patch(w.a.biz, { plan: { kind: "agency", at: 1, agreed: { seats: 5, mobile: 1, desktop: 1, web: 1 } } }));
    expect(await room(9e12)).toBeNull();
  });
});
