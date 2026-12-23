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
  const settle = async () => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); await t.finishAllScheduledFunctions(vi.runAllTimers, 3000); vi.useRealTimers(); };
  const event = async (type: string, object: unknown, more = {}, secret = SECRET) => {
    const body = JSON.stringify({ id: `evt_${Math.random()}`, type, livemode: process.env.STRIPE_PLATFORM_KEY!.startsWith("sk_live"), data: { object }, ...more });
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
    const first = stripe.bill(sub, "open"); // the trial's over and its first bill isn't paid yet
    await w.event("customer.subscription.updated", { object: "subscription", customer: sub.customer });
    expect((await w.biz()).newLimits).toBe(true);
    Object.assign(first, { status: "paid", amount_paid: 9900 });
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
    // Turned back on with its time to pay long gone, it has two weeks to choose.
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
    expect(await people.team.query(api.wpBilling.notice, {})).toEqual({ stage: "readonly", why: null, owner: false, failedAt: null, readOnlyAt: expect.any(Number), ownerName: "Alpha" });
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
    await expect(w.choose("freelancer")).rejects.toThrow(/Nothing was charged/);
    await expect(w.boss.action(api.wpBilling.refresh, {})).rejects.toThrow(/may take a few minutes to show/); // (they may have just paid there)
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
  test("a plan the admin gives as free never lapses", async () => {
    const w = await start(-90), set = (free?: boolean, more = {}) => w.admin.mutation(api.platform.setPlan, { businessId: w.a.biz, plan: { ...TERMS, ...more }, free });
    await w.tick();
    await expect(set()).rejects.toThrow(/price a month, or tick Free/);
    await expect(set(true, { cents: 100 })).rejects.toThrow(/Not both/);
    await set(true);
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

// The independent review of Dec 23: one test for each thing it found, by its number.
describe("the review's findings", () => {
  const findings = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("siteWatchFindings").collect()).map((x) => `${x.title} ${JSON.stringify(x)}`).join("\n"));
  type W = Awaited<ReturnType<typeof start>>;
  type Sub = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const changed = (w: W, sub: Sub) => w.event("customer.subscription.updated", { object: "subscription", customer: sub.customer });
  /** Its card failed `days` ago, and the clock has said what that means. */
  async function failing(days: number) {
    const w = await start(-60), sub: Sub = await w.buy();
    sub.status = "past_due";
    const inv = w.stripe.bill(sub, "open", Math.floor((Date.now() - days * DAY) / 1000));
    w.stripe.cards[sub.default_payment_method].created -= 100 * 86_400;
    await changed(w, sub);
    return { ...w, sub, inv };
  }
  /** Its owner asked to delete it, and the day has come. */
  const deleting = (w: W) => w.t.run((ctx) => ctx.db.insert("businessDeletions", { businessId: w.a.biz, name: "Alpha Films", ownerEmail: "boss@alpha.example", requestedBy: "Boss", requestedAt: Date.now() - 60 * DAY, deleteAt: Date.now() - 1, status: "scheduled" })) as Promise<Id<"businessDeletions">>;
  const run = async (w: W, deletionId: Id<"businessDeletions">) => { await w.t.action(internal.yourData.runDeletion, { deletionId, asBusiness: w.a.biz }); await w.settle(); return w.t.run((ctx) => ctx.db.get(deletionId)) as Promise<Doc<"businessDeletions">>; };

  test("H1 deleting a business ends its plan at Stripe, bills and all; what's in the other mode isn't touched", async () => {
    const w = await start(-60), sub: Sub = await w.buy(), open = w.stripe.bill(sub, "open"), draft = w.stripe.bill(sub, "draft");
    await w.t.action(internal.wpBilling.endAtStripe, { customerId: sub.customer, live: true });
    expect(sub.status).toBe("active");
    const d = await run(w, await deleting(w));
    expect(d.status).toBe("done");
    expect([sub.status, open.status, draft.status]).toEqual(["canceled", "void", "void"]);
    expect(d.stripe).toBeUndefined();
    expect(await w.bill()).toBeFalsy();
  });
  test("H1 when Stripe never answers, the admin hears it, the customer isn't forgotten, and it's asked again each day", async () => {
    const w = await start(-60), sub: Sub = await w.buy(), id = await deleting(w);
    w.stripe.down = true;
    expect((await run(w, id)).stripe).toEqual({ customerId: sub.customer, live: false });
    expect(await findings(w)).toContain("Alpha Films was deleted, but its plan is still going at Stripe");
    w.stripe.down = false;
    await w.t.run((ctx) => ctx.db.patch(id, { doneAt: Date.now() - 2 * DAY }));
    await w.t.mutation(internal.yourData.purge, {}); await w.settle();
    expect(sub.status).toBe("canceled");
    expect((await w.t.run((ctx) => ctx.db.get(id)) as Doc<"businessDeletions">).stripe).toBeUndefined();
  });

  test("H2 ending an unpaid plan never ends one that's paid: not a late run, not when Stripe knows better", async () => {
    const w = await failing(75), { sub } = w, b = await w.bill();
    expect([b.stage, sub.status]).toEqual(["lapsed", "canceled"]);
    const late = { customerId: sub.customer, live: false, lapsed: { billId: b._id, subId: sub.id as string } };
    const paid: Sub = await w.buy("freelancer");
    await w.t.action(internal.wpBilling.endAtStripe, late);
    expect([paid.status, (await w.bill()).stage]).toEqual(["active", "paid"]);
    // WP thinks it isn't paid, but Stripe says it is: it's read again, not ended.
    await w.patch({ stage: "lapsed", ok: undefined });
    await w.t.action(internal.wpBilling.endAtStripe, { ...late, lapsed: { billId: b._id, subId: paid.id } });
    expect([paid.status, (await w.bill()).stage]).toEqual(["active", "paid"]);
  });
  test("H2 the clock asks Stripe before it takes anything away, and takes nothing away while Stripe is silent", async () => {
    const w = await failing(1), { sub, inv } = w;
    Object.assign(inv, { status: "paid", amount_paid: 9900 }); sub.status = "active"; // paid, and the event never came
    await w.patch({ failedAt: Date.now() - 75 * DAY, syncedAt: Date.now() - 2 * 3_600_000 });
    w.stripe.down = true;
    await w.t.mutation(internal.wpBilling.tick, {});
    expect((await w.bill()).stage).toBe("grace");
    w.stripe.down = false;
    await w.tick();
    expect([(await w.bill()).stage, sub.status]).toEqual(["paid", "active"]);
    expect(await paused(w)).toHaveLength(0);
  });

  test("M1 a business paused for not paying is still deleted when its owner asked; one the admin paused waits", async () => {
    const w = await start(-90), id = await deleting(w);
    await w.tick();
    expect(await paused(w)).toMatchObject([{ by: "billing" }]);
    expect((await page(w.boss)).deleteAt).toBeLessThan(Date.now()); // their page says so
    await w.admin.mutation(api.platform.pause, { businessId: w.a.biz, reason: "Reported", hard: false });
    expect((await run(w, id)).status).toBe("scheduled");
    await w.t.run(async (ctx) => { for (const p of await ctx.db.query("businessPauses").collect()) await ctx.db.patch(p._id, { by: "billing" }); });
    expect((await run(w, id)).status).toBe("done");
    expect(await w.t.run((ctx) => ctx.db.get(w.a.biz))).toBeNull();
  });

  test("M2, M11 read-only: what clients' signing, booking and paying brings about is emailed; what staff would send isn't, and reminders wait", async () => {
    const w = await start(-20);
    await w.tick();
    expect((await w.bill()).stage).toBe("readonly");
    const ask = (kind: string) => w.t.mutation(internal.mailGate.ask, { business: w.a.biz, kind });
    for (const k of ["ws-invite", "ws-code", "ws-copy", "ws-owner-signed", "ws-owner-all_signed", "receipt", "call_booked_lead", "call_moved_lead", "call_cancelled_owner", "payment-failed", "subscription-failed", "subscription-upcoming", "owner-paid", "export_ready"]) expect(await ask(k), k).toBe("ok");
    for (const k of ["ws-reminder", "ws-voided", "invite", "team_invite", "share-invite", "invoice", "invoice-reminder-before", "quote", "proposal", "message", "callsheet"]) expect(await ask(k), k).toBe("paused");
    await w.t.run((ctx) => ctx.db.patch(w.a.biz, { reminders: { on: true, beforeDays: 3, afterDays: 1, everyDays: 7, stopAfter: 3 }, stripe: { status: "connected", accountId: "acct_1", chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true, livemode: false, startedAt: 1, checkedAt: 1 } } as never));
    const inv = await w.t.run((ctx) => ctx.db.insert("invoices", { businessId: w.a.biz, clientId: w.a.client, projectId: w.a.project, kind: "other", title: "T", number: "A-1", billTo: { name: "Jo", email: "jo@x.example" }, lines: [], dueDate: new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10),
      status: "open", payToken: "tok", totalCents: 100, amountPaidCents: 0, amountRemainingCents: 100, payments: [], history: [], sentAt: Date.now() - 7 * DAY, createdAt: 0, updatedAt: 0 } as never)) as Id<"invoices">;
    const due = () => w.t.mutation(internal.invoiceReminders.runOne, { asBusiness: w.a.biz });
    expect(await due()).toBe(0);
    expect((await w.t.run((ctx) => ctx.db.get(inv)) as Doc<"invoices">).reminders).toBeUndefined();
    await w.patch({ stage: "paid" });
    expect(await due()).toBe(1);
  });

  test("M3 the admin's two weeks last two weeks, whatever Stripe still says about before", async () => {
    const w = await failing(75), { sub } = w;
    await w.admin.mutation(api.platform.unpause, { businessId: w.a.biz });
    await changed(w, sub);
    expect(await page(w.boss)).toMatchObject({ stage: "trial" });
    expect((await w.bill()).trialEndsAt).toBeGreaterThan(Date.now() + 13 * DAY);
    // The same when its plan couldn't be ended there: the failing starts from now.
    const v = await failing(30);
    await v.patch({ failedAt: undefined, resetAt: Date.now() });
    await changed(v, v.sub);
    expect(await page(v.boss)).toMatchObject({ stage: "grace", why: "card" });
  });

  test("M4 an admin's pause on a business that hadn't paid is the admin's: paying doesn't end it", async () => {
    const w = await start(-90);
    await w.tick();
    await w.admin.mutation(api.platform.pause, { businessId: w.a.biz, reason: "Reported", hard: false });
    expect(await paused(w)).toMatchObject([{ by: ADMIN, reason: "Reported" }]);
    await expect(w.choose()).rejects.toThrow(/paused/i);
    await w.patch({ ok: true }); await w.tick();
    expect(await paused(w)).toHaveLength(1);
  });

  test("M5 nobody is invited past the plan being paid for; anyone who slips in is told of, to the owner and the admin", async () => {
    const w = await start();
    const invite = (email: string) => w.boss.mutation(api.team.invite, { email, role: "editor" });
    await w.choose("freelancer");
    await expect(invite("one@x.example")).rejects.toThrow(/plan being paid for now is for 1 person/);
    await w.choose("multi"); // the other plan instead: room for three
    await invite("one@x.example");
    await w.patch({ wants: undefined });
    await invite("two@x.example"); await invite("three@x.example");
    w.stripe.pay(Object.keys(w.stripe.checkouts).at(-1)!);
    await changed(w, Object.values(w.stripe.subs)[0] as Sub);
    expect(await page(w.boss)).toMatchObject({ stage: "paid", plan: { kind: "multi" }, seats: { used: 4 } });
    expect(await w.t.run(async (ctx) => (await ctx.db.query("bellItems").collect()).map((x) => x.title))).toEqual(["Your Multi-user plan is for 3 people, and you have 4. Remove someone, or choose a bigger plan."]);
    expect(await findings(w)).toContain("Alpha Films has 4 people on a plan with 3 seats");
  });

  const AGENCY = { kind: "agency", seats: 8, mobile: 2, desktop: 3, web: 3 };
  const agency = async () => {
    const w = await start(-20), set = (plan: unknown) => w.admin.mutation(api.platform.setPlan, { businessId: w.a.biz, plan });
    await set({ ...AGENCY, cents: 45000 });
    return { ...w, set };
  };
  test("M6 an Agency whose plan ended pays its way back on the terms it had", async () => {
    const w = await agency();
    await w.patch({ trialEndsAt: 1 });
    const sub: Sub = await w.buy("agency");
    Object.assign(sub, { status: "canceled", ended_at: Math.floor(Date.now() / 1000) });
    await changed(w, sub);
    expect(await page(w.boss)).toMatchObject({ stage: "readonly", why: "ended", offer: { cents: 45000, seats: 8 } });
    await w.buy("agency");
    expect(await page(w.boss)).toMatchObject({ stage: "paid", plan: { kind: "agency", seats: 8, cents: 45000 }, offer: null });
  });

  test("M7 nobody is charged while the admin has them paused, and receipts and cancelling stay open, also with plans off", async () => {
    const w = await start(-60), sub: Sub = await w.buy();
    await w.admin.mutation(api.platform.pause, { businessId: w.a.biz, reason: "Reported", hard: false }); await w.settle();
    expect(sub).toMatchObject({ pause_collection: { behavior: "void" }, metadata: { wp_held: "1" }, status: "active" });
    await w.boss.action(api.wpBilling.manage, { what: "cancel" });
    expect(w.stripe.portals.at(-1)!.flow_data.type).toBe("subscription_cancel");
    await w.admin.mutation(api.platform.unpause, { businessId: w.a.biz }); await w.settle();
    expect(sub).toMatchObject({ pause_collection: "", metadata: { wp_held: "" } });
    expect((await w.bill()).stage).toBe("paid");
    process.env.WP_BILLING = "";
    expect(await page(w.boss)).toMatchObject({ stage: "none", sub: { kind: "multi" } });
    expect((await w.boss.action(api.wpBilling.manage, { what: "receipts" })).url).toMatch(/^https:\/\/billing/);
    await expect(w.choose()).rejects.toThrow(/aren't open yet/);
  });

  test("M8 a plan bought in Stripe's test mode is no plan once the live key is in; a test key by mistake takes nothing away", async () => {
    const w = await start(-30);
    await w.buy();
    process.env.STRIPE_PLATFORM_KEY = "sk_live_x";
    await w.tick();
    expect(await page(w.boss)).toMatchObject({ stage: "readonly", sub: null, card: null });
    await w.patch({ live: true, stage: "paid" });
    process.env.STRIPE_PLATFORM_KEY = "sk_test_x";
    await w.tick();
    expect((await w.bill()).stage).toBe("paid");
  });

  test("M9 on a plan too, a failed upload stops counting, and one far bigger than it said is taken out when it's over", async () => {
    const w = await start(-60);
    await w.buy("freelancer");
    const ver = (fileSize: number, storageBytes: number) => w.t.run(async (ctx) => {
      const videoId = await ctx.db.insert("videos", { businessId: w.a.biz, projectId: w.a.project, title: "V", createdAt: 0, updatedAt: 0 } as never);
      return await ctx.db.insert("versions", { businessId: w.a.biz, videoId, number: 1, status: "ready", bunnyGuid: "g", fileName: "v.mp4", fileSize, storageBytes, startTimecode: "01:00:00:00", createdAt: 0 } as never);
    }) as Promise<Id<"versions">>;
    const ask = (f: "limited" | "tooMuch", versionId: Id<"versions">) => w.t.query(internal.limits[f], { versionId, asBusiness: w.a.biz } as never);
    const small = await ver(1e9, 2e9);
    expect([await ask("limited", small), await ask("tooMuch", small)]).toEqual([true, null]);
    expect(await ask("tooMuch", await ver(1e6, 600e9))).toMatch(/500 GB, the most your Freelancer plan holds/);
    await w.t.run((ctx) => ctx.db.patch(w.a.biz, { plan: undefined }));
    expect(await ask("limited", small)).toBe(false);
  });

  test("M10 once Stripe has ended the plan itself there's no card to update, only a plan to choose", async () => {
    const w = await failing(20), { sub } = w;
    expect(await w.boss.query(api.wpBilling.notice, {})).toMatchObject({ stage: "readonly", why: "card" });
    Object.assign(sub, { status: "canceled", ended_at: Math.floor(Date.now() / 1000), cancellation_details: { reason: "payment_failed" } });
    await changed(w, sub);
    expect(await w.boss.query(api.wpBilling.notice, {})).toMatchObject({ stage: "readonly", why: "ended" });
    expect(await page(w.boss)).toMatchObject({ why: "ended", sub: null });
  });

  test("small: a page that can't be closed stops a second one; the clock looks after one paid without a word; a new admin price closes it", async () => {
    const w = await start();
    await w.choose("freelancer");
    const page1 = Object.keys(w.stripe.checkouts)[0];
    w.stripe.down = true;
    await expect(w.choose("multi")).rejects.toThrow(/didn't answer/);
    w.stripe.down = false;
    expect(Object.keys(w.stripe.checkouts)).toHaveLength(1);
    w.stripe.pay(page1);
    await w.patch({ syncedAt: Date.now() - 2 * 3_600_000 });
    await w.tick();
    expect(await w.bill()).toMatchObject({ stage: "paid" });
    expect((await w.bill()).checkoutId).toBeUndefined();
    const a = await agency();
    await a.choose("agency");
    await a.set({ ...AGENCY, seats: 20, cents: 90000 }); await a.settle();
    expect(() => a.stripe.pay(Object.keys(a.stripe.checkouts)[0])).toThrow(/closed/);
  });
  test("small: an offer that was taken back can't be said yes to later", async () => {
    const w = await agency();
    await w.buy("agency");
    await w.set({ ...AGENCY, seats: 20, cents: 90000 });
    expect((await page(w.boss)).offer).toMatchObject({ cents: 90000 });
    await w.set({ ...AGENCY, cents: 45000 });
    expect((await page(w.boss)).offer).toBeNull();
    await expect(w.choose("agency")).rejects.toThrow(/Tell us about your agency/);
  });
  test("small: a refused card is tried once, not daily; an older saved card chosen on Stripe's page is the plan's from then on", async () => {
    const w = await failing(5), { sub, stripe } = w, cus = stripe.customers[sub.customer], bad = stripe.card("0002"), old = stripe.card("9999", 1_500_000_000);
    stripe.declined.add(bad);
    cus.invoice_settings.default_payment_method = bad;
    for (let i = 0; i < 3; i++) { stripe.idems = {}; await w.event("customer.updated", { object: "customer", id: sub.customer }); }
    expect(stripe.count("POST", /\/pay$/)).toBe(1);
    cus.invoice_settings.default_payment_method = old;
    await w.event("customer.updated", { object: "customer", id: sub.customer });
    expect(await page(w.boss)).toMatchObject({ stage: "paid", card: { last4: "9999" } });
    expect(sub.default_payment_method).toBe(old);
  });
  test("small: a customer deleted in Stripe can choose again, as a new one", async () => {
    const w = await start(-60), sub: Sub = await w.buy();
    sub.status = "canceled"; w.stripe.customers[sub.customer].deleted = true;
    await w.event("customer.deleted", { object: "customer", id: sub.customer });
    expect(await page(w.boss)).toMatchObject({ stage: "readonly", customer: false });
    const next = await w.buy();
    expect(next.customer).not.toBe(sub.customer);
    expect((await w.bill()).stage).toBe("paid");
  });
  test("a change of plan during a trial keeps the trial (Stripe's page ends it unless told)", async () => {
    const w = await start(10);
    await w.buy("multi"); await w.choose("freelancer");
    const c = Object.values(w.stripe.configs).find((x) => (x as Sub).features.subscription_update) as Sub;
    expect(c.features.subscription_update.trial_update_behavior).toBe("continue_trial");
  });
  test("read-only staff take access away but don't give it back", async () => {
    const w = await start(-20);
    const v = await w.t.run((ctx) => ctx.db.insert("vendors", { businessId: w.a.biz, name: "V", email: "v@x.example", roles: [], rates: [], createdAt: 0, updatedAt: 0 } as never)) as Id<"vendors">;
    await w.tick();
    await w.boss.mutation(api.vendors.archive, { vendorId: v, archived: true });
    await expect(w.boss.mutation(api.vendors.archive, { vendorId: v, archived: false })).rejects.toThrow(/read-only/);
  });
});

describe("the security review's findings", () => {
  type W = Awaited<ReturnType<typeof start>>;
  type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const finding = (w: W, part: string) => w.t.run(async (ctx) => (await ctx.db.query("siteWatchFindings").collect()).find((x) => x.key.includes(part)));
  const hold = async (w: W) => { await w.admin.mutation(api.platform.pause, { businessId: w.a.biz, reason: "Reported", hard: false }); await w.settle(); };
  const LIVE_SITE = "https://app.wranglerportal.com", PREVIEW = "https://preview.wranglerportal.com";
  afterEach(() => { process.env.SITE_URL = PREVIEW; });

  test("H1 with a test key in by mistake, the customer who really pays never makes way for a made-up one", async () => {
    process.env.STRIPE_PLATFORM_KEY = "sk_live_x";
    const w = await start(-60), sub: Any = await w.buy(), had = await w.bill();
    expect(had).toMatchObject({ customerId: sub.customer, live: true });
    process.env.STRIPE_PLATFORM_KEY = "sk_test_x";
    await expect(w.choose("freelancer")).rejects.toThrow(/being worked on/);
    await expect(w.boss.action(api.wpBilling.manage, { what: "receipts" })).rejects.toThrow(/being worked on/);
    expect(await w.t.mutation(internal.wpBilling.note, { billId: had._id, customerId: "cus_test" })).toBe(false);
    process.env.STRIPE_PLATFORM_KEY = "sk_live_x";
    expect(await w.bill()).toMatchObject({ customerId: sub.customer, live: true });
    expect(await page(w.boss)).toMatchObject({ stage: "paid" });
  });

  test("H2 on the live site a test key opens no plans: no trial starts, nobody is held, and a test card buys nothing", async () => {
    process.env.SITE_URL = LIVE_SITE;
    const w = await start(-20);
    expect(await w.bill()).toBeFalsy();
    await expect(w.choose()).rejects.toThrow(/aren't open yet/);
    process.env.STRIPE_PLATFORM_KEY = "sk_live_x";
    await w.t.run((ctx) => startTrial(ctx as never, w.a.biz, Date.now() - 34 * DAY));
    await w.tick();
    expect((await w.bill()).stage).toBe("readonly");
    await expect(w.boss.mutation(api.team.invite, { email: "x@x.example", role: "editor" })).rejects.toThrow(/read-only/);
    process.env.STRIPE_PLATFORM_KEY = "sk_test_x";
    await w.boss.mutation(api.team.invite, { email: "x@x.example", role: "editor" });
  });

  test("M1 an admin's pause and a deletion close the payment page that's open, so nobody pays for what they can't use", async () => {
    const w = await start(-20);
    await w.choose();
    await hold(w);
    expect(() => w.stripe.pay(Object.keys(w.stripe.checkouts)[0])).toThrow(/closed/);
    await w.admin.mutation(api.platform.unpause, { businessId: w.a.biz }); await w.settle();
    await w.choose();
    const id = await w.t.run((ctx) => ctx.db.insert("businessDeletions", { businessId: w.a.biz, name: "Alpha Films", ownerEmail: "boss@alpha.example", requestedBy: "Boss", requestedAt: 0, deleteAt: 1, status: "scheduled" }));
    await w.t.action(internal.yourData.runDeletion, { deletionId: id, asBusiness: w.a.biz }); await w.settle();
    expect(() => w.stripe.pay(Object.keys(w.stripe.checkouts)[1])).toThrow(/closed/);
  });
  test("M1 a page still being made when the admin pauses the business is closed too", async () => {
    const w = await start(-20), real = w.stripe.fetch;
    vi.stubGlobal("fetch", vi.fn(async (u: unknown, i?: RequestInit) => {
      const r = await real(u, i);
      if (i?.method === "POST" && String(u).endsWith("/checkout/sessions")) await w.t.run((ctx) => ctx.db.insert("businessPauses", { businessId: w.a.biz, at: Date.now(), by: ADMIN, reason: "Reported" }));
      return r;
    }));
    await expect(w.choose()).rejects.toThrow(/already opening/);
    expect(Object.values(w.stripe.checkouts).map((c) => (c as Any).status)).toEqual(["expired"]);
  });
  test("small: when Stripe is slow, the page whose turn was over is closed, and only the newer one is left", async () => {
    const w = await start(-20), real = w.stripe.fetch;
    await w.choose();
    let slow = true;
    vi.stubGlobal("fetch", vi.fn(async (u: unknown, i?: RequestInit) => {
      const r = await real(u, i);
      if (slow && i?.method === "POST" && String(u).endsWith("/checkout/sessions")) { slow = false; await w.patch({ busyAt: Date.now() - 61_000 }); await w.choose("freelancer"); }
      return r;
    }));
    await expect(w.choose("multi")).rejects.toThrow(/already opening/);
    expect(Object.values(w.stripe.checkouts).filter((c) => (c as Any).status === "open").length).toBeLessThan(2);
    await w.choose("multi");
    expect(Object.values(w.stripe.checkouts).filter((c) => (c as Any).status === "open")).toHaveLength(1);
  });

  test("M2 the admin's Plan box: free only when it says so, no plan leaves a trial alone, and free can be undone", async () => {
    const w = await start(5), set = (plan: unknown, free?: boolean) => w.admin.mutation(api.platform.setPlan, { businessId: w.a.biz, plan, free });
    const ends = (await w.bill()).trialEndsAt!;
    await set(null);
    expect(await w.bill()).toMatchObject({ stage: "trial", trialEndsAt: ends });
    await set({ kind: "multi" });
    const two = (await w.bill()).trialEndsAt!;
    expect(two).toBeGreaterThan(Date.now() + 13 * DAY);
    await w.patch({ trialEndsAt: two - DAY });
    await set({ kind: "multi" }); // saved again: its time runs on
    expect((await w.bill()).trialEndsAt).toBe(two - DAY);
    await w.patch({ trialEndsAt: 1 }); await w.tick();
    expect(await w.bill()).toMatchObject({ stage: "lapsed" });
    await set({ kind: "multi" }, true);
    expect(await w.bill()).toMatchObject({ stage: "none", free: true });
    expect((await w.admin.query(api.platform.plans, {}) as Any)[w.a.biz]).toMatchObject({ free: true, open: true });
    await set(null);
    expect(await w.bill()).toMatchObject({ stage: "trial" });
    expect((await w.bill()).free).toBeUndefined();
    const old = await start(null); // from before plans: no plan is as it was
    await old.admin.mutation(api.platform.setPlan, { businessId: old.a.biz, plan: null });
    expect(await old.bill()).toBeFalsy();
  });

  test("M3 what the admin must put right is urgent when it's money, says who, and isn't written over by the next thing", async () => {
    const w = await start(-60);
    const id = await w.t.run((ctx) => ctx.db.insert("businessDeletions", { businessId: w.a.biz, name: "Beta Films", ownerEmail: "b@x.example", requestedBy: "B", requestedAt: 0, deleteAt: 1, status: "done" }));
    await w.t.mutation(internal.wpBilling.ended, { deletionId: id, left: "cus_QwErTy1234AbCd" }); await w.settle();
    expect(await finding(w, "payment after deletion, Beta Films")).toMatchObject({ urgent: true, detail: expect.stringMatching(/Beta Films was deleted.*ends in 4AbCd/) });
    await w.event("charge.dispute.created", { object: "dispute" });
    expect((await finding(w, "Beta Films"))?.detail).toContain("Beta Films was deleted");
  });

  test("M4 Stripe being busy isn't the card saying no: a new card is tried again", async () => {
    const w = await start(-60), sub: Any = await w.buy();
    sub.status = "past_due";
    const inv = w.stripe.bill(sub, "open", Math.floor(Date.now() / 1000) - 5 * 86_400);
    w.stripe.cards[sub.default_payment_method].created -= 100 * 86_400;
    await w.event("invoice.payment_failed", { object: "invoice", customer: sub.customer });
    w.stripe.customers[sub.customer].invoice_settings.default_payment_method = w.stripe.card("1111");
    w.stripe.busy = true;
    await w.event("customer.updated", { object: "customer", id: sub.customer });
    expect(inv.status).toBe("open");
    expect((await w.bill()).tried).toBeUndefined();
    w.stripe.busy = false;
    await w.event("customer.updated", { object: "customer", id: sub.customer });
    expect(inv.status).toBe("paid");
  });

  test("M5 a read-only business's staff can't add through one of their own links, or get an address to upload to", async () => {
    const w = await start(-20);
    const v = await w.t.run(async (ctx) => {
      const c = await ctx.db.insert("clients", { businessId: w.a.biz, name: "C", createdAt: 0 } as never), p = await ctx.db.insert("projects", { businessId: w.a.biz, clientId: c, name: "P", createdAt: 0 } as never);
      const video = await ctx.db.insert("videos", { businessId: w.a.biz, projectId: p, title: "V", createdAt: 0, updatedAt: 0 } as never);
      return await ctx.db.insert("versions", { businessId: w.a.biz, videoId: video, number: 1, status: "ready", bunnyGuid: "", fileName: "v.mp4", startTimecode: "01:00:00:00", createdAt: 0 } as never) as Id<"versions">;
    });
    const still = () => w.boss.action(api.stills.upload, { dataBase64: "aGVsbG8=", contentType: "image/png", versionId: v, share: { token: "anything" } });
    await still();
    await w.tick();
    await expect(still()).rejects.toThrow(/read-only/);
    await expect(w.boss.mutation(api.places.uploadUrl, {})).rejects.toThrow(/read-only/);
  });

  test("M6 while the admin has them paused no bill is collected; after, what was owed is, and a year that came due isn't free", async () => {
    const w = await start(-60), sub: Any = await w.buy("multi", "year"), open = w.stripe.bill(sub, "open");
    await hold(w);
    expect(sub.pause_collection).toEqual({ behavior: "keep_as_draft" });
    expect(open).toMatchObject({ status: "open", auto_advance: "false" });
    const year = w.stripe.bill(sub, "draft"); // it renewed meanwhile
    await w.admin.mutation(api.platform.unpause, { businessId: w.a.biz }); await w.settle();
    expect(year).toMatchObject({ status: "open", auto_advance: "true" });
    expect(open).toMatchObject({ status: "open", auto_advance: "true" });
    expect(sub.pause_collection).toBe("");
  });

  test("small: a disputed payment reaches the admin at once; a paused team isn't told that paying would help; two plans are told of", async () => {
    const w = await start(-60), sub: Any = await w.buy();
    expect(await w.event("charge.dispute.created", { object: "dispute", charge: "ch_1" }, { account: "acct_1" })).toBe("200 not ours");
    expect(await finding(w, "disputed")).toBeFalsy();
    expect(await w.event("charge.dispute.created", { object: "dispute", charge: "ch_1" })).toBe("200 ok");
    expect(await finding(w, "disputed")).toMatchObject({ urgent: true });
    w.stripe.subs.sub_two = { ...sub, id: "sub_two", created: 1 };
    await w.event("customer.subscription.created", { object: "subscription", customer: sub.customer });
    expect(await finding(w, "payment twice, Alpha Films")).toMatchObject({ urgent: true });
    await w.patch({ stage: "readonly" }); await hold(w);
    await w.patch({ stage: "readonly", ok: undefined, endedAt: 1 });
    expect(await w.boss.query(api.wpBilling.notice, {})).toBeNull();
  });
});
