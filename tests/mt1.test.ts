// MT1 (Heston, Dec 21): no default business. Stage A: Wrangler's record is given, in its own fields, what it used to
// get only for being the default, before the code stops falling back to it.
import { convexTest } from "convex-test";
import { afterEach, beforeEach, expect, test } from "vitest";
import { anyApi } from "convex/server";
import schema from "../convex/schema";
import { DEFAULT_SETTINGS } from "../convex/footage";
import { DEFAULT_DELIVERY } from "../convex/delivery";
import { WRANGLER_RATES } from "../convex/lib/estimate";

const modules = import.meta.glob("../convex/**/*.ts");
const internal = anyApi;
const saved = { a: process.env.ALLOWED_EMAILS, p: process.env.PLATFORM_ADMINS };
beforeEach(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com,second@wranglerproductions.com"; delete process.env.PLATFORM_ADMINS; });
afterEach(() => { process.env.ALLOWED_EMAILS = saved.a; process.env.PLATFORM_ADMINS = saved.p; });

test("T1.0a: the migration gives Wrangler its own values, flags and owner memberships, and nothing else changes", async () => {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const heston = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
    const w = await ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 1 });
    const other = await ctx.db.insert("businesses", { slug: "other", name: "Other Co", createdAt: 2 });
    await ctx.db.insert("memberships", { businessId: w, email: "heston@wranglerproductions.com", role: "owner", createdAt: 1 });
    await ctx.db.insert("memberships", { businessId: other, email: "boss@other.test", role: "owner", createdAt: 2 });
    return { heston, w, other };
  });
  expect((await t.query(internal.migrations.mt1SelfTest, {})).ok).toBe(false);
  const r = await t.mutation(internal.migrations.mt1Wrangler, {});
  expect(r.found).toBe(true);
  expect(r.ownersAdded).toBe(1); // second@ had no membership yet; heston@ already had one
  await t.run(async (ctx) => {
    const w = (await ctx.db.get(ids.w))!;
    expect(w.protected).toBe(true);
    expect(w.legacy).toEqual({ slack: true, leads: true, signStripe: true, payouts: true, starter: true, noPoweredBy: true });
    expect(w.setupDoneAt).toBeTypeOf("number");
    expect(w.footage).toEqual(DEFAULT_SETTINGS);
    expect((w as { delivery?: unknown }).delivery).toEqual(DEFAULT_DELIVERY);
    expect(w.estimateRates).toEqual(WRANGLER_RATES);
    expect(w.ownerName).toBe("Heston Hill");
    const o = (await ctx.db.get(ids.other))!;
    expect(o.protected).toBeUndefined();
    expect(o.legacy).toBeUndefined();
    expect(o.footage).toBeUndefined();
    const owners = (await ctx.db.query("memberships").collect()).filter((m) => m.businessId === ids.w && m.role === "owner").map((m) => m.email).sort();
    expect(owners).toEqual(["heston@wranglerproductions.com", "second@wranglerproductions.com"]);
  });
  const st = await t.query(internal.migrations.mt1SelfTest, {});
  expect(st.ok).toBe(true);
  expect(st.wrangler).toMatchObject({ ownersListed: 2, ownersIn: 2 });
  expect(st.businessesWithoutOwner).toBe(0);
  // a second run changes nothing
  const again = await t.mutation(internal.migrations.mt1Wrangler, {});
  expect(again.filled).toEqual([]);
  expect(again.ownersAdded).toBe(0);
});

test("T1.0b: values Wrangler already saved are kept, never overwritten", async () => {
  const t = convexTest(schema, modules);
  const w = await t.run(async (ctx) => ctx.db.insert("businesses", {
    slug: "wrangler", name: "Wrangler Productions", createdAt: 1, ownerName: "H. Hill", setupDoneAt: 5,
    footage: { on: false, priceCents: 5000, keepDays: 60 }, delivery: { termYears: 3, priceCents: 9900, offerRenewal: false, reminders: false },
  } as never));
  const r = await t.mutation(internal.migrations.mt1Wrangler, {});
  expect(r.filled).not.toContain("footage");
  expect(r.filled).not.toContain("delivery");
  expect(r.filled).not.toContain("ownerName");
  expect(r.filled).not.toContain("setupDoneAt");
  await t.run(async (ctx) => {
    const b = (await ctx.db.get(w))!;
    expect(b.footage).toEqual({ on: false, priceCents: 5000, keepDays: 60 });
    expect((b as { delivery?: unknown }).delivery).toEqual({ termYears: 3, priceCents: 9900, offerRenewal: false, reminders: false });
    expect(b.ownerName).toBe("H. Hill");
    expect(b.setupDoneAt).toBe(5);
  });
});

test("T1.0c: with no Wrangler record it does nothing", async () => {
  const t = convexTest(schema, modules);
  expect(await t.mutation(internal.migrations.mt1Wrangler, {})).toEqual({ found: false });
});
