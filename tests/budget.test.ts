// Budget (D241, Dec 22; read-back tests TB.1 to TB.6). Every total here was worked out by hand, in the comments, before
// the code was run. TB.1's sweep over every login is access.test.ts and isolation.test.ts; TB.8 is mt2Scale.test.ts.
import { beforeAll, describe, expect, test } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";
import { WRITES, stretches } from "../convex/lib/bankFile";
import { LOCKED_OFF, PERMS, SUGGESTED, type Perm } from "../convex/lib/perms";
import { ACTIONS } from "../convex/lib/siteActions";
import { canOpen } from "../src/lib/teamAccess";
import { summaryRows } from "../src/lib/budgetCsv";
import { dollars } from "../src/lib/reportsCsv";

const api = anyApi, TZ = "America/Chicago", YEAR = { from: "2026-01-01", to: "2026-12-31", tz: TZ };
beforeAll(() => { process.env.SITE_URL = "https://app.wranglerportal.com"; });
type W = Awaited<ReturnType<typeof world>>;

async function teamUser(w: W, email: string, on: Perm[], role: "producer" | "editor" | "bookkeeper" = "producer") {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role: "team", emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: role, perms: Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])), createdAt: 1 });
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return w.t.withIdentity({ subject: sub });
}
const invoice = (w: W, x: { title: string; at: number; cents: number; refunded?: number; project?: boolean; outside?: boolean }) => w.t.run(async (ctx) => await ctx.db.insert("invoices", {
  businessId: w.A, clientId: w.harbor, ...(x.project ? { projectId: w.p } : {}), kind: "final", title: x.title, lines: [{ id: "l", description: x.title, qty: 1, unitCents: x.cents }], dueDate: "2026-01-15", status: "paid",
  billTo: { name: "Maya Brooks", email: "maya@harbor.example", company: "Harbor Coffee" }, totalCents: x.cents, amountPaidCents: x.cents, amountRemainingCents: 0, paidAt: x.at, sentAt: x.at,
  ...(x.outside ? { paidOutside: { method: "check", cents: x.cents, at: x.at, by: "Heston", paidOn: "2026-06-01" } } : { payments: [{ id: `py_${x.title}`, at: x.at, method: "Visa •••• 4242", cents: x.cents, status: "paid", ...(x.refunded ? { refundedCents: x.refunded } : {}) }], ...(x.refunded ? { refundedCents: x.refunded } : {}) }),
  history: [], createdAt: 0, updatedAt: x.at,
} as never) as Id<"invoices">);
const vendorPaid = (w: W, cents: number, day: string) => w.t.run(async (ctx) => {
  const vendorId = await ctx.db.insert("vendors", { businessId: w.A, name: "Jordan Ellis", email: "jordan@x.example", roles: ["Shooter"], rates: [], createdAt: 0, updatedAt: 0 } as never);
  const bookingId = await ctx.db.insert("vendorBookings", { businessId: w.A, vendorId, projectId: w.p, role: "Shooter", start: day, end: day, rate: { cents, unit: "day" }, status: "accepted", offeredAt: 0, createdAt: 0, updatedAt: 0 } as never);
  return await ctx.db.insert("vendorInvoices", { businessId: w.A, vendorId, bookingId, projectId: w.p, number: "INV-9", mode: "lines", hours: [], lines: [{ description: "Day", cents }], rate: { cents, unit: "day" }, totalCents: cents, status: "paid", paidOn: day, paidCents: cents, createdAt: 0, updatedAt: 0 } as never) as Id<"vendorInvoices">;
});
const add = (who: any, day: string, cents: number, payee: string, category: string | null, more: object = {}) => who.mutation(api.budget.save, { day, cents, payee, category, ...more }) as Promise<string>;
const account = (who: any, name = "Checking", kind = "checking") => who.mutation(api.budget.saveAccount, { name, kind, last4: "4321" }) as Promise<string>;
const listAll = async (who: any, more: object = {}) => (await who.query(api.budget.transactions, { ...YEAR, ...more })).rows as any[];
/** As the page does it: a stretch of days at a time, again until there's no more. */
const bring = async (who: any, accountId: string, rows: object[], fileName = "june.csv") => {
  const t = { added: 0, filled: 0, skipped: 0, sorted: 0, paired: 0 } as Record<string, any>; let importId: string | null = null;
  for (const p of rows.length ? stretches(rows as never) : [{ rows }]) for (let more = true; more;) {
    const r: any = await who.mutation(api.budgetImport.bringIn, { accountId, fileName, ...p, tz: TZ, ...(importId ? { importId } : {}) });
    for (const k of Object.keys(t)) t[k] += r[k];
    importId = r.importId; more = r.more;
  }
  return { ...t, importId } as any;
};

describe("Budget (D241)", () => {
  test("TB.1 only the owner, until they turn Budget on for a Producer or Bookkeeper; an Editor never; Claude never", async () => {
    const w = await world();
    const id = await add(w.heston, "2026-03-02", -5999, "Adobe", "software");
    const calls = [[api.budget.overview, YEAR], [api.budget.transactions, YEAR], [api.budget.setup, {}], [api.budget.entry, { id, tz: TZ }], [api.budget.budgets, { month: "2026-03", tz: TZ }], [api.budgetTax.taxes, { year: 2026, tz: TZ }], [api.budgetTax.forAccountant, { year: 2026, tz: TZ }], [api.budgetTax.recurring, { tz: TZ }], [api.budgetImport.imports, {}], [api.budgetImport.rules, {}]] as const;
    for (const role of ["producer", "bookkeeper"] as const) expect(SUGGESTED[role].budget).toBe(false);
    expect(LOCKED_OFF.editor).toContain("budget");
    const without = await teamUser(w, "all@x.example", PERMS.filter((p) => p !== "budget")), editor = await teamUser(w, "ed@x.example", [...PERMS], "editor"), given = await teamUser(w, "book@x.example", ["budget"], "bookkeeper");
    for (const [fn, args] of calls) {
      for (const who of [w.t, w.maya, without, editor]) await expect((who as any).query(fn, args)).rejects.toThrow(/Not allowed|Not signed in|sign in/i);
      await expect(given.query(fn, args as never)).resolves.toBeDefined();
    }
    // Another business's owner: their own empty books, and this line isn't there for them.
    expect((await w.boss.query(api.budget.overview, YEAR)).empty).toBe(true);
    expect(await w.boss.query(api.budget.entry, { id, tz: TZ })).toBeNull();
    await expect(w.boss.mutation(api.budget.save, { id, day: "2026-03-02", cents: -1, payee: "x" })).rejects.toThrow(/isn't here/);
    await w.boss.mutation(api.budget.remove, { id });
    expect(await listAll(w.heston)).toHaveLength(1);
    // C-197: the connector keeps the books for the owner; the bank itself and the accountant's file are the owner's alone.
    expect(Object.entries(ACTIONS).filter(([k, e]) => /^budget/.test(k) && e.mode === "owner").map(([k]) => k).sort()).toEqual(["budgetBank.check", "budgetBank.choose", "budgetBank.connect", "budgetBank.disconnect", "budgetTax.forAccountant"]);
    const sw = (on: Perm[]) => Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])) as Record<Perm, boolean>;
    expect(canOpen("/budget/taxes", sw(["budget"]), true, "bookkeeper")).toBe(true);
    expect(canOpen("/budget", sw(["payments", "reports"]), true, "bookkeeper")).toBe(false);
  });

  test("TB.1 names stay behind their own switches: a client's needs Payments or Reports, a vendor's Vendor payments, a project's Projects", async () => {
    const w = await world();
    await invoice(w, { title: "Final", at: Date.UTC(2026, 2, 3, 18), cents: 100000, project: true });
    await vendorPaid(w, 30000, "2026-03-04");
    const given = await teamUser(w, "b@x.example", ["budget"], "bookkeeper");
    expect((await listAll(given)).map((r) => [r.payee, r.detail, r.to, r.project])).toEqual([["Vendor payment", null, null, null], ["Invoice payment", null, null, null]]);
    expect((await listAll(w.heston)).map((r) => r.payee)).toEqual(["Jordan Ellis", "Harbor Coffee"]);
    await expect(add(given, "2026-03-05", -100, "Tape", "supplies", { projectId: w.p })).rejects.toThrow(/Not allowed/);
    expect(await given.query(api.budget.projectChoices, {})).toEqual([]);
  });

  test("TB.2 a made-up year: every total matches the answer worked out by hand", async () => {
    const w = await world();
    // In:  $1,000 paid Jan 31 at 11:30 PM Central (Feb 1 in UTC), $200 of it refunded = 800.00; an old $500 check = 500.00;
    //      bank interest 12.34. Total 1,312.34.
    await invoice(w, { title: "Final", at: Date.UTC(2026, 1, 1, 5, 30), cents: 100000, refunded: 20000 });
    await w.heston.mutation(api.pastInvoices.save, { clientId: w.harbor, title: "Old job", issuedOn: "2026-02-20", totalCents: 50000, paidCents: 50000, paidOn: "2026-03-03" });
    await add(w.heston, "2026-03-31", 1234, "Interest", "other_income");
    // Out: vendor 300.00; Adobe 59.99 twice less a 10.00 refund = 109.98; dinner 100.01; gas 40.00; parking 12.50; lens 1,999.99.
    //      Total 2,562.48. Left: 1,312.34 - 2,562.48 = -1,250.14.
    await vendorPaid(w, 30000, "2026-02-20");
    await add(w.heston, "2026-01-05", -5999, "Adobe", "software"); await add(w.heston, "2026-02-05", -5999, "Adobe", "software"); await add(w.heston, "2026-02-09", 1000, "Adobe", "software");
    await add(w.heston, "2026-02-11", -10001, "Dinner", "meals"); await add(w.heston, "2026-02-12", -4000, "Shell", "car"); await add(w.heston, "2026-02-12", -1250, "Garage", "parking"); await add(w.heston, "2026-04-01", -199999, "B&H", "gear");
    // None of these are income or an expense:
    await add(w.heston, "2026-02-14", -50000, "To savings", "transfer"); await add(w.heston, "2026-02-14", 50000, "From checking", "transfer"); await add(w.heston, "2026-02-15", -7500, "Movies", "personal");
    await add(w.heston, "2026-02-16", -100000, "Heston", "owner_pay"); await add(w.heston, "2026-04-15", -25000, "IRS", "income_tax");
    // Not sorted: counted nowhere, and said so. 33.33 out, 20.00 in.
    await add(w.heston, "2026-05-01", -3333, "Mystery", null); await add(w.heston, "2026-05-02", 2000, "Mystery", null);
    // The year before: not this year's.
    await add(w.heston, "2025-12-31", -999, "Late", "supplies");

    const o = await w.heston.query(api.budget.overview, YEAR);
    expect([o.inCents, o.outCents, o.leftCents]).toEqual([131234, 256248, -125014]);
    expect(o.unsorted).toEqual({ count: 2, inCents: 2000, outCents: 3333 });
    expect(Object.fromEntries(o.byCategory.map((c: any) => [c.key, c.cents]))).toEqual({ client_income: 130000, other_income: 1234, contractors: 30000, software: 10998, meals: 10001, car: 4000, parking: 1250, gear: 199999 });
    // Money from invoices is Reports' revenue for the same days, to the cent.
    expect(o.invoiceCents).toBe((await w.heston.query(api.reports.page, YEAR)).tiles.revenueCents);
    // January has the late-night payment: 800.00 in, 59.99 out.
    expect((await w.heston.query(api.budget.overview, { from: "2026-01-01", to: "2026-01-31", tz: TZ })).inCents).toBe(80000);
    expect(o.months.find((m: any) => m.month === "2026-01")).toEqual({ month: "2026-01", inCents: 80000, outCents: 5999 });
    expect(o.months.reduce((t: number, m: any) => t + m.outCents, 0)).toBe(256248);
    // The list adds up the same way, and each filter shows its own.
    const l = await w.heston.query(api.budget.transactions, YEAR);
    expect([l.total, l.inCents, l.outCents]).toEqual([18, 131234, 256248]);
    expect((await w.heston.query(api.budget.transactions, { ...YEAR, show: "unsorted" })).total).toBe(2);
    expect((await w.heston.query(api.budget.transactions, { ...YEAR, category: "software" })).outCents).toBe(10998);
    expect((await w.heston.query(api.budget.transactions, { ...YEAR, text: "harbor" })).total).toBe(2);
    expect((await w.heston.query(api.budget.transactions, { ...YEAR, text: "1999.99" })).rows[0].payee).toBe("B&H");
  });

  test("budgets: an amount from a month on, the pace, and months before keep theirs", async () => {
    const w = await world();
    await add(w.heston, "2026-03-05", -9000, "Adobe", "software"); await add(w.heston, "2026-04-05", -12000, "Adobe", "software"); await add(w.heston, "2026-03-06", -3000, "Lunch", "meals");
    await w.heston.mutation(api.budget.saveBudget, { category: "software", month: "2026-03", cents: 10000 });
    await w.heston.mutation(api.budget.saveBudget, { category: "software", month: "2026-05", cents: 20000 });
    const at = async (month: string) => { const b = await w.heston.query(api.budget.budgets, { month, tz: TZ }); const c = b.cats.find((x: any) => x.key === "software"); return [c.budgetCents, c.spentCents, c.pace, c.usualCents, b.otherCents]; };
    expect(await at("2026-02")).toEqual([0, 0, null, 0, 0]);
    expect(await at("2026-03")).toEqual([10000, 9000, "ok", 0, 3000]); // a finished month within its amount is fine
    expect(await at("2026-04")).toEqual([10000, 12000, "over", 3000, 0]); // 90.00 over the three months before
    expect(await at("2026-05")).toEqual([20000, 0, "ok", 7000, 0]); // (90 + 120) / 3
    await w.heston.mutation(api.budget.saveBudget, { category: "software", month: "2026-05", cents: 0 });
    expect(await at("2026-05")).toEqual([0, 0, null, 7000, 0]);
    expect((await at("2026-04"))[0]).toBe(10000);
    await expect(w.heston.mutation(api.budget.saveBudget, { category: "client_income", month: "2026-05", cents: 100 })).rejects.toThrow(/spending/);
  });

  test("TB.3 an invoice paid through Stripe and its bank deposit count once, with Stripe's fee as the only cost; the same for a vendor payment", async () => {
    const w = await world(), acct = await account(w.heston);
    // $1,000.00 by card on Jun 1 and $500.00 on Jun 2. Stripe keeps 29.30 + 14.80 = 44.10 and pays out 1,455.90 on Jun 4.
    const i1 = await invoice(w, { title: "A", at: Date.UTC(2026, 5, 1, 18), cents: 100000 }), i2 = await invoice(w, { title: "B", at: Date.UTC(2026, 5, 2, 18), cents: 50000 });
    const v = await vendorPaid(w, 30000, "2026-06-05");
    const r = await bring(w.heston, acct, [{ day: "2026-06-04", cents: 145590, text: "STRIPE TRANSFER ST-X1Y2" }, { day: "2026-06-08", cents: -30000, text: "ZELLE TO JORDAN" }, { day: "2026-06-09", cents: -1500, text: "USPS" }]);
    // The vendor's is the only payment of 300.00 near that day: paired without asking. The deposit is only suggested.
    expect(r).toMatchObject({ added: 3, paired: 1, sorted: 0 });
    let o = await w.heston.query(api.budget.overview, YEAR);
    expect([o.inCents, o.outCents, o.unsorted.count, o.unsorted.inCents]).toEqual([150000, 30000, 2, 145590]); // the deposit isn't income while it waits
    const dep = (await listAll(w.heston)).find((x) => x.cents === 145590);
    expect(dep).toMatchObject({ unsorted: true, twice: "paid", paired: false });
    const e = await w.heston.query(api.budget.entry, { id: dep.id, tz: TZ });
    expect(e.options[0]).toMatchObject({ keys: [`inv:${i1}:py_A`, `inv:${i2}:py_B`], feeCents: 4410 });
    await w.heston.mutation(api.budget.pair, { id: dep.id, keys: e.options[0].keys, tz: TZ });
    o = await w.heston.query(api.budget.overview, YEAR);
    // In 1,500.00. Out 300.00 to the vendor and 44.10 to Stripe. The stamps still wait.
    expect([o.inCents, o.outCents, o.unsorted]).toEqual([150000, 34410, { count: 1, inCents: 0, outCents: 1500 }]);
    // A payment is one line's only.
    const again = await add(w.heston, "2026-06-05", 100000, "Copy", null);
    await expect(w.heston.mutation(api.budget.pair, { id: again, keys: [`inv:${i1}:py_A`], tz: TZ })).rejects.toThrow(/already paired/);
    // Unpaired, it waits again; it never becomes income by itself.
    await w.heston.mutation(api.budget.unpair, { id: dep.id });
    expect((await w.heston.query(api.budget.overview, YEAR)).inCents).toBe(150000);
    // The vendor's payment is unmarked: its bank line goes back to be sorted, so the money isn't lost.
    await w.t.run(async (ctx) => { await ctx.db.patch(v, { status: "approved", paidOn: undefined, paidCents: undefined }); });
    const z = (await listAll(w.heston)).find((x) => x.cents === -30000);
    expect(z).toMatchObject({ paired: false, broken: true, unsorted: true });
    await w.heston.mutation(api.budget.sort, { items: [{ id: z.id, category: "contractors" }] });
    expect((await w.heston.query(api.budget.overview, YEAR)).outCents).toBe(30000);
  });

  test("TB.3 two payments of the same amount are never paired by guess, and amounts too far apart never at all", async () => {
    const w = await world(), acct = await account(w.heston);
    await invoice(w, { title: "A", at: Date.UTC(2026, 5, 1, 18), cents: 100000, outside: true }); await invoice(w, { title: "B", at: Date.UTC(2026, 5, 2, 18), cents: 100000, outside: true });
    expect(await bring(w.heston, acct, [{ day: "2026-06-03", cents: 100000, text: "MOBILE DEPOSIT" }])).toMatchObject({ added: 1, paired: 0 });
    const d = (await listAll(w.heston)).find((x) => x.unsorted), e = await w.heston.query(api.budget.entry, { id: d.id, tz: TZ });
    expect(e.options).toHaveLength(2);
    const far = await add(w.heston, "2026-06-03", 70000, "Deposit", null);
    await expect(w.heston.mutation(api.budget.pair, { id: far, keys: e.options[0].keys, tz: TZ })).rejects.toThrow(/too far apart/);
    const much = await add(w.heston, "2026-06-03", 100001, "Deposit", null);
    await expect(w.heston.mutation(api.budget.pair, { id: much, keys: e.options[0].keys, tz: TZ })).rejects.toThrow(/too far apart/);
  });

  test("TB.4 the same file twice, then one that overlaps: no duplicates, and two real purchases that look the same both stay", async () => {
    const w = await world(), acct = await account(w.heston);
    const june = [{ day: "2026-06-10", cents: -550, text: "SQ *JOES COFFEE" }, { day: "2026-06-10", cents: -550, text: "SQ *JOES COFFEE" }, { day: "2026-06-11", cents: -5999, text: "ADOBE" }];
    expect(await bring(w.heston, acct, june)).toMatchObject({ added: 3, skipped: 0 });
    expect(await bring(w.heston, acct, june)).toMatchObject({ added: 0, skipped: 3, importId: null });
    expect(await bring(w.heston, acct, [...june.slice(1), { day: "2026-06-12", cents: -550, text: "SQ *JOES COFFEE" }])).toMatchObject({ added: 1, skipped: 2 });
    expect((await listAll(w.heston)).filter((x) => x.cents === -550)).toHaveLength(3);
    // The same days as QFX (ids, other words): still nothing new. This file covers all three days, so one that's a day later at the bank is the same line too.
    expect(await bring(w.heston, acct, [{ day: "2026-06-10", cents: -550, text: "Joe's", fit: "1" }, { day: "2026-06-11", cents: -550, text: "Joe's", fit: "2" }, { day: "2026-06-11", cents: -5999, text: "Adobe Inc", fit: "3" }, { day: "2026-06-12", cents: -550, text: "Joe's", fit: "4" }])).toMatchObject({ added: 0, skipped: 4 });
    // Another account's identical purchase is its own.
    expect(await bring(w.heston, await account(w.heston, "Card", "card"), june)).toMatchObject({ added: 3 });
  });

  test("TB.4 a typed line is filled in by the bank's, one taken out stays out, and an import can be undone", async () => {
    const w = await world(), acct = await account(w.heston);
    const typed = await add(w.heston, "2026-06-09", -4210, "Chilis with Maya", "meals", { note: "Harbor kickoff" });
    const r = await bring(w.heston, acct, [{ day: "2026-06-11", cents: -4210, text: "CHILIS TULSA" }, { day: "2026-06-11", cents: -900, text: "PARKING" }]);
    expect(r).toMatchObject({ added: 1, filled: 1 });
    expect(await w.heston.query(api.budget.entry, { id: typed, tz: TZ })).toMatchObject({ payee: "Chilis with Maya", category: "meals", note: "Harbor kickoff", bankText: "CHILIS TULSA", fromFile: true });
    // What the bank says can't be typed over; the rest can.
    await w.heston.mutation(api.budget.save, { id: typed, day: "2020-01-01", cents: -1, payee: "Chili's" });
    expect(await w.heston.query(api.budget.entry, { id: typed, tz: TZ })).toMatchObject({ day: "2026-06-09", cents: -4210, payee: "Chili's" });
    const p = (await listAll(w.heston)).find((x) => x.cents === -900);
    await w.heston.mutation(api.budget.remove, { id: p.id });
    expect(await bring(w.heston, acct, [{ day: "2026-06-11", cents: -900, text: "PARKING" }])).toMatchObject({ added: 0, skipped: 1 });
    expect(await listAll(w.heston)).toHaveLength(1);
    await w.heston.mutation(api.budgetImport.undo, { id: r.importId });
    expect(await listAll(w.heston)).toMatchObject([{ id: typed, payee: "Chili's", category: "meals" }]);
    expect(await w.heston.query(api.budget.entry, { id: typed, tz: TZ })).toMatchObject({ bankText: null, fromFile: false });
    expect(await w.t.run(async (ctx) => (await ctx.db.query("moneyEntries").collect()).length)).toBe(1);
  });

  test("TB.5b an empty account can be removed; one with anything on it can't, and another business's stays", async () => {
    const w = await world(), acct = await account(w.heston), left = () => w.t.run(async (ctx) => (await ctx.db.query("moneyAccounts").collect()).length);
    const r = await bring(w.heston, acct, [{ day: "2026-06-10", cents: -550, text: "COFFEE" }]);
    await expect(w.heston.mutation(api.budget.removeAccount, { id: acct })).rejects.toThrow(/Only an empty account/);
    await w.heston.mutation(api.budgetImport.undo, { id: r.importId });
    await w.boss.mutation(api.budget.removeAccount, { id: acct });
    expect(await left()).toBe(1);
    await w.heston.mutation(api.budget.removeAccount, { id: acct });
    expect(await left()).toBe(0);
  });

  test("TB.5 a line that isn't right stops the whole import, and nothing is half saved", async () => {
    const w = await world(), acct = await account(w.heston), ok = { day: "2026-06-10", cents: -550, text: "COFFEE" };
    const count = () => w.t.run(async (ctx) => [(await ctx.db.query("moneyEntries").collect()).length, (await ctx.db.query("moneyImports").collect()).length]);
    for (const bad of [{ ...ok, day: "2026-02-30" }, { ...ok, day: "2199-01-01" }, { ...ok, cents: 1.5 }, { ...ok, cents: 0 }, { ...ok, cents: 9e15 }]) await expect(bring(w.heston, acct, [ok, bad])).rejects.toThrow(/nothing was brought in/);
    await expect(bring(w.heston, acct, [])).rejects.toThrow(/nothing in that file/);
    await expect(bring(w.heston, acct, Array.from({ length: 1501 }, () => ok))).rejects.toThrow(/up to 1,500 at a time/);
    await expect(bring(w.boss, acct, [ok])).rejects.toThrow(/isn't here/);
    expect(await count()).toEqual([0, 0]);
    await expect(w.heston.mutation(api.budget.saveAccount, { name: "X", kind: "card", last4: "4111111111111111" })).rejects.toThrow(/last four/);
    expect(await bring(w.heston, acct, Array.from({ length: 1500 }, (_, i) => ({ ...ok, text: `SHOP ${"abcdefghij"[i % 10]}` })))).toMatchObject({ added: 1500 });
  });

  test("a second's worth at a time (Dec 22: 148 lines stopped a step on the preview): nothing twice, nothing lost", async () => {
    const w = await world(), acct = await account(w.heston);
    const rows = Array.from({ length: 330 }, (_, i) => ({ day: `2026-0${1 + Math.floor(i / 100)}-${String(1 + (i % 28)).padStart(2, "0")}`, cents: -(1000 + i), text: `SHOP ${"abcdefghij"[i % 10]} STORE` }));
    // One step writes WRITES lines and says there's more. Left there, and the same file brought in again: the rest, once.
    const one: any = await w.heston.mutation(api.budgetImport.bringIn, { accountId: acct, fileName: "year.csv", rows: rows.slice(0, 100), tz: TZ });
    expect(one).toMatchObject({ added: WRITES, more: true, skipped: 0 });
    const other = await account(w.heston, "Other");
    await expect(w.heston.mutation(api.budgetImport.bringIn, { accountId: other, fileName: "x", rows: rows.slice(0, 1), tz: TZ, importId: one.importId })).rejects.toThrow(/isn't here any more/);
    expect(await bring(w.heston, acct, rows, "year.csv")).toMatchObject({ added: 330 - WRITES, skipped: WRITES });
    expect(await bring(w.heston, acct, rows)).toMatchObject({ added: 0, skipped: 330 });
    const all = await w.t.run(async (ctx) => ({ lines: await ctx.db.query("moneyEntries").collect(), imports: await ctx.db.query("moneyImports").collect() }));
    expect([all.lines.length, new Set(all.lines.map((e) => e.importKey)).size, all.imports.map((m) => [m.added, m.skipped])]).toEqual([330, 330, [[WRITES, 0], [330 - WRITES, WRITES]]]);
    // A rule that fits all of them, and undoing, go in steps too.
    const steps = async (go: () => Promise<{ n: number; more: boolean }>) => { let n = 0; for (let more = true; more;) { const x = await go(); expect(x.n).toBeLessThanOrEqual(WRITES); n += x.n; more = x.more; } return n; };
    expect(await steps(() => w.heston.mutation(api.budgetImport.saveRule, { match: "store", category: "supplies", tz: TZ }))).toBe(330);
    for (const m of all.imports) await steps(() => w.heston.mutation(api.budgetImport.undo, { id: m._id }));
    expect(await w.t.run(async (ctx) => [(await ctx.db.query("moneyEntries").collect()).length, (await ctx.db.query("moneyImports").collect()).length])).toEqual([0, 0]);
  });
  test("two deposits one payment could be are both left to a person, also when they come in on different steps", async () => {
    const w = await world(), acct = await account(w.heston);
    await invoice(w, { title: "A", at: Date.UTC(2026, 5, 10, 18), cents: 80000, outside: true });
    const pay = (day: string) => ({ day, cents: 80000, text: "ZELLE FROM HARBOR" }), fill = Array.from({ length: WRITES }, (_, i) => ({ day: "2026-06-11", cents: -(500 + i), text: "SHOP" }));
    const both = await bring(w.heston, acct, [pay("2026-06-10"), ...fill, pay("2026-06-12")]);
    expect(both).toMatchObject({ added: WRITES + 2, paired: 0 });
    for (let more = true; more;) more = (await w.heston.mutation(api.budgetImport.undo, { id: both.importId })).more;
    expect(await bring(w.heston, acct, [pay("2026-06-10"), ...fill])).toMatchObject({ paired: 1 });
    // A stretch says what lies outside it; a day is never cut in two.
    expect(stretches([pay("2026-06-10"), ...Array.from({ length: 20 }, (_, i) => ({ day: "2026-06-11", cents: i + 1, text: "x" })), pay("2026-06-12")], 5).map((s) => [s.rows.length, s.others])).toEqual([[21, [{ day: "2026-06-12", cents: 80000 }]], [1, [{ day: "2026-06-10", cents: 80000 }]]]);
  });

  test("review, Dec 22: steps and stretches don't count a typed line twice, and a line that's already here can be the payment too", async () => {
    // A typed $20 of gas: Target asks about it in the first stretch, Shell in the second still fills it in.
    const w = await world(), acct = await account(w.heston);
    await add(w.heston, "2026-06-10", -2000, "Shell", "car");
    await w.heston.mutation(api.budgetImport.saveRule, { match: "shell", category: "car", tz: TZ });
    const one: any = await w.heston.mutation(api.budgetImport.bringIn, { accountId: acct, fileName: "f", rows: [{ day: "2026-06-08", cents: -2000, text: "TARGET" }], tz: TZ });
    const two: any = await w.heston.mutation(api.budgetImport.bringIn, { accountId: acct, fileName: "f", rows: [{ day: "2026-06-11", cents: -2000, text: "SHELL OIL" }], tz: TZ, importId: one.importId });
    expect([one.added, two.added, two.filled]).toEqual([1, 0, 1]);
    // Two typed lunches, and the bank's two in different steps: each asks about its own, so neither counts twice.
    const l = await world(), la = await account(l.heston), filler = Array.from({ length: 45 }, (_, i) => ({ day: "2026-06-10", cents: -3000 - i, text: `SHOP ${i}` }));
    await add(l.heston, "2026-06-08", -2000, "Lunch", "meals"); await add(l.heston, "2026-06-10", -2000, "Lunch", "meals");
    await l.heston.mutation(api.budgetImport.saveRule, { match: "cafe", category: "meals", tz: TZ });
    await bring(l.heston, la, [{ day: "2026-06-10", cents: -2000, text: "CAFE ONE" }, ...filler, { day: "2026-06-11", cents: -2000, text: "CAFE TWO" }]);
    const cafes = (await l.t.run(async (ctx) => await ctx.db.query("moneyEntries").collect())).filter((e) => e.bankText?.startsWith("CAFE"));
    expect([cafes.length, new Set(cafes.map((e) => e.twin)).size, cafes.every((e) => !!e.twin && !e.category)]).toEqual([2, 2, true]);
    // An $800 deposit from Harbor waits on one account; another that fits the same payment comes in later, on another.
    const v = await world(), a = await account(v.heston), b = await account(v.heston, "Savings"), pay = (day: string) => [{ day, cents: 80000, text: "ZELLE FROM HARBOR" }];
    await bring(v.heston, a, pay("2026-06-09"));
    await invoice(v, { title: "A", at: Date.UTC(2026, 5, 10, 18), cents: 80000, outside: true });
    expect(await bring(v.heston, b, pay("2026-06-11"))).toMatchObject({ added: 1, paired: 0, sorted: 0 });
    // What earlier stretches skipped is on the import's own record too.
    const c: any = await w.heston.mutation(api.budgetImport.bringIn, { accountId: acct, fileName: "g", rows: [{ day: "2026-07-08", cents: -1, text: "X" }], tz: TZ, skipped: 300 });
    expect((await w.t.run(async (ctx) => await ctx.db.get(c.importId as Id<"moneyImports">)))!.skipped).toBe(300);
  });

  test("rules file what's waiting and what comes next; a payment WP already counts is paired first", async () => {
    const w = await world(), acct = await account(w.heston);
    await invoice(w, { title: "A", at: Date.UTC(2026, 5, 1, 18), cents: 80000, outside: true });
    await bring(w.heston, acct, [{ day: "2026-06-10", cents: -5999, text: "ADOBE *CREATIVE CLOUD" }, { day: "2026-06-10", cents: -2999, text: "ADOBE *STOCK" }]);
    expect(await w.heston.mutation(api.budgetImport.saveRule, { match: "Adobe", category: "software", payee: "Adobe", tz: TZ })).toEqual({ n: 2, more: false });
    expect(await w.heston.mutation(api.budgetImport.saveRule, { match: "adobe *stock", category: "music", tz: TZ })).toEqual({ n: 0, more: false }); // those are sorted now: a rule never re-files
    await w.heston.mutation(api.budgetImport.saveRule, { match: "zelle from", category: "client_income", tz: TZ });
    const r = await bring(w.heston, acct, [{ day: "2026-07-10", cents: -2999, text: "ADOBE *STOCK" }, { day: "2026-07-10", cents: -5999, text: "ADOBE *CREATIVE CLOUD" }, { day: "2026-06-03", cents: 80000, text: "ZELLE FROM HARBOR" }]);
    expect(r).toMatchObject({ added: 3, sorted: 2, paired: 1 });
    const o = await w.heston.query(api.budget.overview, YEAR), by = Object.fromEntries(o.byCategory.map((c: any) => [c.key, c.cents]));
    expect(by).toEqual({ client_income: 80000, software: 5999 * 2 + 2999, music: 2999 });
    await expect(w.heston.mutation(api.budgetImport.saveRule, { match: "a", category: "software", tz: TZ })).rejects.toThrow(/two letters/);
  });

  test("TB.6 Schedule C: half of meals, miles on both sides of July 1, and never miles and gas together", async () => {
    const w = await world();
    await invoice(w, { title: "Final", at: Date.UTC(2026, 2, 3, 18), cents: 1000000 });
    await add(w.heston, "2026-03-05", -10001, "Dinner", "meals"); await add(w.heston, "2026-03-06", -40000, "Shell", "car"); await add(w.heston, "2026-03-06", -1250, "Garage", "parking"); await add(w.heston, "2026-03-07", -5999, "Adobe", "software"); await add(w.heston, "2026-04-15", -50000, "IRS", "income_tax");
    // 100.0 miles on Jun 30 at 72.5¢ = 72.50. 50.3 miles each way on Jul 1 at 76¢: 100.6 x .76 = 76.456 = 76.46. Together 148.96.
    await w.heston.mutation(api.budgetTax.saveTrip, { day: "2026-06-30", miles: 100, purpose: "Scout" });
    const t2 = await w.heston.mutation(api.budgetTax.saveTrip, { day: "2026-07-01", miles: 50.3, roundTrip: true, purpose: "Shoot", projectId: w.p });
    let t = await w.heston.query(api.budgetTax.taxes, { year: 2026, tz: TZ });
    expect(t.miles.rows.map((r: any) => [r.rate, r.miles10, r.cents])).toEqual([[725, 1000, 7250], [760, 1006, 7646]]);
    // Line 9: parking 12.50 + miles 148.96 = 161.46 (gas is covered by the miles). 24b: half of 100.01 = 50.01. 27b: 59.99.
    // Write-offs 271.46. Net 10,000.00 - 271.46 = 9,728.54. A quarter: 2,432.14 (2,432.135). 500.00 already paid: 1,932.14 left.
    expect(t.deductions.map((l: any) => [l.line, l.cents])).toEqual([["9", 16146], ["24b", 5001], ["27b", 5999]]);
    expect([t.incomeCents, t.deductionCents, t.netCents, t.setAsideCents, t.taxPaidCents, t.setAsideLeftCents]).toEqual([1000000, 27146, 972854, 243214, 50000, 193214]);
    // Actual car costs instead: gas 400.00 + parking 12.50 = 412.50, and no miles. Net 10,000 - 412.50 - 50.01 - 59.99 = 9,477.50. At 30%: 2,843.25.
    await w.heston.mutation(api.budget.saveSettings, { car: "actual", setAsidePct: 30 });
    t = await w.heston.query(api.budgetTax.taxes, { year: 2026, tz: TZ });
    expect([t.deductions[0].cents, t.netCents, t.setAsideCents]).toEqual([41250, 947750, 284325]);
    await expect(w.heston.mutation(api.budgetTax.saveTrip, { day: "2026-07-01", miles: 5, purpose: " " })).rejects.toThrow(/what the drive was for/);
    await w.heston.mutation(api.budgetTax.removeTrip, { id: t2 });
    // The accountant's file is the same year, a row each, and says what doesn't count.
    const f = await w.heston.query(api.budgetTax.forAccountant, { year: 2026, tz: TZ });
    expect(f.lines.map((l: any) => [l.day, l.cents, l.taxLine, l.counts])).toEqual([["2026-03-03", 1000000, "1 Gross receipts", "Yes"], ["2026-03-05", -10001, "24b Deductible meals", "Yes, 50%"], ["2026-03-06", -40000, "9 Car and truck expenses", "Yes"], ["2026-03-06", -1250, "9 Car and truck expenses", "Yes"], ["2026-03-07", -5999, "27b Other expenses", "Yes"], ["2026-04-15", -50000, null, "No"]]);
    expect(f.taxes.netCents).toBe(947750);
  });

  test("BG-D5 an expense put on a project counts in its profit once: not while unsorted, not when it's a vendor payment already there", async () => {
    const w = await world(), acct = await account(w.heston);
    const L = async () => { const l = await w.heston.query(api.crm.ledger, { projectId: w.p }); return [l.actual.expenseCents, l.budgetCents]; };
    expect(await L()).toEqual([0, 0]);
    const id = await add(w.heston, "2026-06-10", -12000, "Drone rental", null, { projectId: w.p });
    expect(await L()).toEqual([0, 0]);
    await w.heston.mutation(api.budget.sort, { items: [{ id, category: "gear_rental" }] });
    expect(await L()).toEqual([12000, 12000]);
    await add(w.heston, "2026-06-12", 2000, "Drone rental refund", "gear_rental", { projectId: w.p });
    expect(await L()).toEqual([10000, 10000]);
    // Typed into the job ledger too: Budget says so.
    await w.heston.mutation(api.crm.logEntry, { projectId: w.p, kind: "cost", cents: 12000, date: "2026-06-11" });
    expect((await w.heston.query(api.budget.entry, { id, tz: TZ })).inLedger).toBe("typed");
    // A vendor's payment: approving their invoice put it in the ledger. Its bank line adds nothing.
    await vendorPaid(w, 30000, "2026-06-20");
    await bring(w.heston, acct, [{ day: "2026-06-21", cents: -30000, text: "ZELLE" }]);
    expect((await L())[1]).toBe(10000);
    await w.heston.mutation(api.budget.remove, { id });
    expect((await L())[1]).toBe(-2000);
  });

  test("receipts: a photo or PDF, up to five, never a page or script; they go with the line", async () => {
    const w = await world(), id = await add(w.heston, "2026-06-10", -12000, "Lens cloths", "supplies");
    const upload = (type: string) => w.t.run(async (ctx) => { const s = await ctx.storage.store(new Blob(["x"], { type })); await ctx.db.patch(s as never, { contentType: type } as never); return s; });
    const alive = (s: string) => w.t.run(async (ctx) => !!(await ctx.db.system.get(s as Id<"_storage">)));
    const pic = await upload("image/jpeg");
    expect(await w.heston.mutation(api.budget.attach, { id, storageId: pic, name: "a.jpg" })).toEqual({ id: pic });
    for (const type of ["image/svg+xml", "text/html", "application/zip"]) { const s = await upload(type); expect(await w.heston.mutation(api.budget.attach, { id, storageId: s, name: "a" })).toMatchObject({ error: /photo or a PDF/ }); expect(await alive(s)).toBe(false); }
    // Somebody else's file, by its id: refused, and theirs stays.
    const other = await add(w.boss, "2026-06-10", -1, "x", null);
    await expect(w.boss.mutation(api.budget.attach, { id: other, storageId: pic, name: "a.jpg" })).rejects.toThrow(/isn't one of yours/);
    for (let i = 0; i < 4; i++) await w.heston.mutation(api.budget.attach, { id, storageId: await upload("application/pdf"), name: "r.pdf" });
    expect(await w.heston.mutation(api.budget.attach, { id, storageId: await upload("application/pdf"), name: "r.pdf" })).toMatchObject({ error: /up to 5/ });
    expect((await listAll(w.heston, { show: "receipt" }))).toHaveLength(0);
    await w.heston.mutation(api.budget.detach, { id, fileId: pic });
    expect(await alive(pic)).toBe(false);
    await w.heston.mutation(api.budget.remove, { id });
    expect(await w.t.run(async (ctx) => (await ctx.db.system.query("_storage").collect()).length)).toBe(0);
  });

  test("categories: renamed, moved, hidden and added, never to a line that doesn't fit; lines filed under them keep them", async () => {
    const w = await world();
    const key = await w.heston.mutation(api.budget.saveCategory, { name: "Props", group: "expense", line: "22" });
    await add(w.heston, "2026-06-10", -5000, "Fake snow", key);
    await w.heston.mutation(api.budget.saveCategory, { key: "software", name: "Apps", line: "18" });
    await w.heston.mutation(api.budget.saveCategory, { key, name: "Props", hidden: true });
    const s = await w.heston.query(api.budget.setup, {}), of = (k: string) => s.categories.find((c: any) => c.key === k);
    expect(of("software")).toMatchObject({ name: "Apps", line: "18", group: "expense" });
    expect(of(key)).toMatchObject({ name: "Props", line: "22", hidden: true, custom: true });
    expect((await w.heston.query(api.budget.overview, YEAR)).outCents).toBe(5000);
    expect(s.setAsidePct).toBe(25);
    for (const bad of [{ name: "Apps", group: "expense" }, { name: "Y", group: "expense", line: "1" }, { name: "Y", group: "income", line: "22" }, { name: "Y", group: "expense", line: "99" }, { name: " ", group: "expense" }]) await expect(w.heston.mutation(api.budget.saveCategory, bad)).rejects.toThrow();
    expect((await w.boss.query(api.budget.setup, {})).categories.find((c: any) => c.key === "software").name).toBe("Software and subscriptions");
  });

  // ---------- what the independent review found (Dec 22), one test each ----------
  const totals = async (w: W) => { const o = await w.heston.query(api.budget.overview, YEAR); return [o.inCents, o.outCents, o.unsorted.count, o.twice.count]; };
  const rule = async (w: W, match: string, category: string) => (await w.heston.mutation(api.budgetImport.saveRule, { match, category, tz: TZ })).n;

  test("H1: a rule never files money WP may have counted: not on what's here, not on what comes in", async () => {
    const w = await world(), acct = await account(w.heston);
    await invoice(w, { title: "A", at: Date.UTC(2026, 5, 1, 18), cents: 100000 }); await invoice(w, { title: "B", at: Date.UTC(2026, 5, 2, 18), cents: 50000 });
    await bring(w.heston, acct, [{ day: "2026-06-04", cents: 145590, text: "STRIPE TRANSFER ST-1" }]);
    expect(await rule(w, "stripe", "client_income")).toBe(0);
    expect(await totals(w)).toEqual([150000, 0, 1, 0]);
    // Next month: 800.00 paid, 23.50 kept, 776.50 arrives. And a deposit WP knows nothing about, which the rule does file.
    await invoice(w, { title: "C", at: Date.UTC(2026, 6, 1, 18), cents: 80000 });
    expect(await bring(w.heston, acct, [{ day: "2026-07-03", cents: 77650, text: "STRIPE TRANSFER ST-2" }, { day: "2026-07-25", cents: 4000, text: "STRIPE TRANSFER ST-3" }])).toMatchObject({ sorted: 1, paired: 0 });
    expect(await totals(w)).toEqual([234000, 0, 2, 0]);
    expect((await listAll(w.heston, { show: "twice" })).map((x) => x.cents)).toEqual([77650, 145590]);
  });

  test("H2: a payment marked paid after its bank line was filed is asked about, in the list and in both totals; before that, the project's ledger is", async () => {
    const w = await world(), acct = await account(w.heston);
    const v = await vendorPaid(w, 30000, "2026-06-20");
    await w.t.run(async (ctx) => {
      await ctx.db.patch(v, { status: "approved", paidOn: undefined, paidCents: undefined });
      await ctx.db.insert("ledgerEntries", { businessId: w.A, projectId: w.p, kind: "cost", cents: 30000, date: "2026-06-18", vendorInvoiceId: v, createdAt: 0 } as never);
    });
    await bring(w.heston, acct, [{ day: "2026-06-21", cents: -30000, text: "ZELLE TO JORDAN" }]);
    const z = (await listAll(w.heston))[0];
    await w.heston.mutation(api.budget.save, { id: z.id, day: z.day, cents: z.cents, payee: "Jordan", category: "contractors", projectId: w.p });
    expect((await listAll(w.heston))[0]).toMatchObject({ category: "contractors", twice: null, inLedger: true });
    expect((await w.heston.query(api.budget.entry, { id: z.id, tz: TZ })).inLedger).toBe("vendor");
    await w.t.run(async (ctx) => { await ctx.db.patch(v, { status: "paid", paidOn: "2026-06-20", paidCents: 30000 }); });
    expect(await totals(w)).toEqual([0, 60000, 0, 1]); // counted twice, and said so
    expect((await w.heston.query(api.budgetTax.taxes, { year: 2026, tz: TZ })).twice).toEqual({ count: 1, cents: 30000 });
    const e = await w.heston.query(api.budget.entry, { id: z.id, tz: TZ });
    await w.heston.mutation(api.budget.pair, { id: z.id, keys: e.options[0].keys, tz: TZ });
    expect(await totals(w)).toEqual([0, 30000, 0, 0]);
    // The same with a client's check. "It's separate" is an answer too, and it's kept.
    await add(w.heston, "2026-07-02", 50000, "Harbor check", "client_income");
    await invoice(w, { title: "D", at: Date.UTC(2026, 6, 1, 18), cents: 50000 });
    expect(await totals(w)).toEqual([100000, 30000, 0, 1]);
    const c = (await listAll(w.heston, { show: "twice" }))[0];
    await w.heston.mutation(api.budget.notSame, { id: c.id, what: "payments", tz: TZ });
    expect(await totals(w)).toEqual([100000, 30000, 0, 0]);
    expect((await w.heston.query(api.budget.entry, { id: c.id, tz: TZ })).options).toEqual([]);
  });

  test("H3: undoing a file that went into the wrong account gives a typed line back on no account, so the right one finds it", async () => {
    const w = await world(), checking = await account(w.heston), card = await account(w.heston, "Card", "card"), file = [{ day: "2026-06-11", cents: -4210, text: "CHILIS TULSA" }];
    await add(w.heston, "2026-06-10", -4210, "Chilis", "meals");
    const r = await bring(w.heston, checking, file);
    expect(r).toMatchObject({ added: 0, filled: 1 });
    await w.heston.mutation(api.budgetImport.undo, { id: r.importId });
    expect(await bring(w.heston, card, file)).toMatchObject({ added: 0, filled: 1 });
    expect(await totals(w)).toEqual([0, 4210, 0, 0]);
    expect((await listAll(w.heston)).map((x) => x.account)).toEqual(["Card"]);
  });

  test("H4: when a pair's payment is gone, picking a category in the dialog makes the money count", async () => {
    const w = await world(), acct = await account(w.heston), v = await vendorPaid(w, 30000, "2026-06-05");
    expect(await bring(w.heston, acct, [{ day: "2026-06-08", cents: -30000, text: "ZELLE TO JORDAN" }])).toMatchObject({ paired: 1 });
    const z = (await listAll(w.heston)).find((x) => x.id);
    // While the payment stands, a category changes nothing.
    await w.heston.mutation(api.budget.save, { id: z.id, day: z.day, cents: z.cents, payee: "Jordan", category: "rent" });
    expect(await totals(w)).toEqual([0, 30000, 0, 0]);
    await w.t.run(async (ctx) => { await ctx.db.patch(v, { status: "approved", paidOn: undefined, paidCents: undefined }); });
    expect(await totals(w)).toEqual([0, 0, 1, 0]);
    await w.heston.mutation(api.budget.save, { id: z.id, day: z.day, cents: z.cents, payee: "Jordan", category: "contractors" });
    expect(await totals(w)).toEqual([0, 30000, 0, 0]);
    expect((await listAll(w.heston))[0]).toMatchObject({ broken: false, category: "contractors" });
  });

  test("M1: a purchase for the same amount as a vendor's payment isn't taken for it, and the real one still is", async () => {
    const w = await world(), checking = await account(w.heston), card = await account(w.heston, "Card", "card");
    await vendorPaid(w, 30000, "2026-06-05");
    expect(await bring(w.heston, card, [{ day: "2026-06-06", cents: -30000, text: "ADORAMA CAMERA" }])).toMatchObject({ paired: 0 });
    expect(await bring(w.heston, checking, [{ day: "2026-06-07", cents: -30000, text: "ZELLE TO JORDAN" }])).toMatchObject({ paired: 1 });
    await rule(w, "adorama", "gear");
    expect(await totals(w)).toEqual([0, 60000, 0, 0]);
  });

  test("M2, M3: a line that may be here already comes in, waits, and one answer settles it either way", async () => {
    const w = await world(), acct = await account(w.heston);
    await bring(w.heston, acct, [{ day: "2026-06-10", cents: -550, text: "SQ *JOES COFFEE" }]);
    expect(await bring(w.heston, acct, [{ day: "2026-06-11", cents: -550, text: "Joe's", fit: "1" }, { day: "2026-06-20", cents: -900, text: "Parking", fit: "2" }], "a.qfx")).toMatchObject({ added: 2, skipped: 0 });
    const c = (await listAll(w.heston, { show: "twice" }))[0];
    expect(c).toMatchObject({ day: "2026-06-11", twice: "twin", unsorted: true });
    expect((await w.heston.query(api.budget.entry, { id: c.id, tz: TZ })).twin).toMatchObject({ day: "2026-06-10", cents: -550, typed: false, account: "Checking" });
    // A rule leaves it alone too.
    await rule(w, "joe", "meals");
    expect((await w.heston.query(api.budget.overview, YEAR)).outCents).toBe(550);
    await w.heston.mutation(api.budget.merge, { id: c.id });
    expect((await listAll(w.heston)).filter((x) => x.cents === -550)).toHaveLength(1);
    // The one put away stays away.
    expect(await bring(w.heston, acct, [{ day: "2026-06-11", cents: -550, text: "Joe's", fit: "1" }], "a.qfx")).toMatchObject({ added: 0, skipped: 1 });

    // Rent typed on Jul 1; the check clears on Jul 9. Kept as one: the typed line, with the bank's words, once.
    const rent = await add(w.heston, "2026-07-01", -120000, "Studio rent", "rent", { note: "July" });
    const r = await bring(w.heston, acct, [{ day: "2026-07-09", cents: -120000, text: "CHECK 1042" }]);
    const k = (await listAll(w.heston, { show: "twice" }))[0];
    expect(await w.heston.mutation(api.budget.merge, { id: k.id })).toBe(rent);
    expect(await w.heston.query(api.budget.entry, { id: rent, tz: TZ })).toMatchObject({ day: "2026-07-01", category: "rent", note: "July", bankText: "CHECK 1042", fromFile: true });
    expect(await bring(w.heston, acct, [{ day: "2026-07-09", cents: -120000, text: "CHECK 1042" }])).toMatchObject({ added: 0, skipped: 1 });
    await w.heston.mutation(api.budgetImport.undo, { id: r.importId });
    expect((await listAll(w.heston, { text: "studio rent" }))).toMatchObject([{ id: rent, account: null, category: "rent" }]);
    // Cash and gas for the same amount: two things. And one typed after the bank's is already here is asked about then.
    await add(w.heston, "2026-08-05", -2000, "Cash tip", "travel");
    await bring(w.heston, acct, [{ day: "2026-08-09", cents: -2000, text: "SHELL OIL" }]);
    const s = (await listAll(w.heston, { show: "twice" }))[0];
    await w.heston.mutation(api.budget.notSame, { id: s.id, what: "line", tz: TZ });
    expect(await listAll(w.heston, { show: "twice" })).toEqual([]);
    const late = await add(w.heston, "2026-08-10", -2000, "Gas", "car");
    expect((await listAll(w.heston, { show: "twice" })).map((x) => x.id)).toEqual([late]);
    const cash = await account(w.heston, "Wallet", "cash");
    await add(w.heston, "2026-08-10", -2000, "Tips", "travel", { accountId: cash });
    expect(await listAll(w.heston, { show: "twice" })).toHaveLength(1);
    // Nobody else's to answer.
    await expect(w.boss.mutation(api.budget.merge, { id: late })).rejects.toThrow(/isn't here/);
    await expect(w.boss.mutation(api.budget.notSame, { id: late, what: "line", tz: TZ })).rejects.toThrow(/isn't here/);
  });

  test("M4: refunds: the deposit pairs with the whole payment, the money sent back with the refund, and income is what's left", async () => {
    const w = await world(), acct = await account(w.heston);
    await invoice(w, { title: "A", at: Date.UTC(2026, 5, 1, 18), cents: 100000, refunded: 20000 }); await invoice(w, { title: "B", at: Date.UTC(2026, 7, 1, 18), cents: 60000, refunded: 60000 });
    await bring(w.heston, acct, [{ day: "2026-06-03", cents: 97070, text: "STRIPE TRANSFER" }, { day: "2026-06-04", cents: -20000, text: "STRIPE REFUND" }, { day: "2026-08-03", cents: 60000, text: "DEPOSIT" }, { day: "2026-08-04", cents: -60000, text: "REFUND" }]);
    for (const x of await listAll(w.heston, { show: "twice" })) { const e = await w.heston.query(api.budget.entry, { id: x.id, tz: TZ }); await w.heston.mutation(api.budget.pair, { id: x.id, keys: e.options[0].keys, tz: TZ }); }
    // 1,000 less 200 = 800 in, 600 less 600 = 0 in; 29.30 kept by Stripe.
    expect(await totals(w)).toEqual([80000, 2930, 0, 0]);
  });

  test("M6, M7: with miles, every car cost is left out, and the accountant's file says so on each row; the other way, the miles are", async () => {
    const w = await world();
    const lease = await w.heston.mutation(api.budget.saveCategory, { name: "Truck lease", group: "expense", line: "20a", car: true });
    await w.heston.mutation(api.budget.saveCategory, { key: "repairs", name: "Repairs", car: true });
    await add(w.heston, "2026-03-05", -40000, "Shell", "car"); await add(w.heston, "2026-03-06", -50000, "Ford", lease); await add(w.heston, "2026-03-07", -7000, "Jiffy", "repairs"); await add(w.heston, "2026-03-08", -1000, "Garage", "parking");
    await w.heston.mutation(api.budgetTax.saveTrip, { day: "2026-03-05", miles: 1000, purpose: "Shoot" }); // 725.00
    let t = await w.heston.query(api.budgetTax.taxes, { year: 2026, tz: TZ }), f = await w.heston.query(api.budgetTax.forAccountant, { year: 2026, tz: TZ });
    expect(t.deductionCents).toBe(72500 + 1000);
    expect(f.lines.map((l: any) => l.counts)).toEqual(["No, covered by miles", "No, covered by miles", "No, covered by miles", "Yes"]);
    await w.heston.mutation(api.budget.saveSettings, { car: "actual" });
    t = await w.heston.query(api.budgetTax.taxes, { year: 2026, tz: TZ }); f = await w.heston.query(api.budgetTax.forAccountant, { year: 2026, tz: TZ });
    expect(t.deductionCents).toBe(98000);
    expect(f.lines.every((l: any) => l.counts === "Yes")).toBe(true);
    const miles = summaryRows(f, "x").filter((r) => String(r[1]).startsWith("From "));
    expect(miles.map((r) => [r[2], r[3]])).toEqual([[1000, dollars(0)]]);
  });

  test("M8, L1, L3: income counts whole; January's tax payment is last year's; a hidden category's spending still shows in Budgets", async () => {
    const w = await world();
    const k = await w.heston.mutation(api.budget.saveCategory, { name: "Rentals", group: "income", line: "6", pct: 50 });
    await add(w.heston, "2026-03-05", 100000, "Gear out", k);
    // A quarter of 1,000.00 is 250.00; 100.00 paid in Jan 2027 for 2026, 30.00 in Jan 2026 for 2025, 20.00 in April said to be for 2025.
    await add(w.heston, "2027-01-15", -10000, "IRS", "income_tax"); await add(w.heston, "2026-01-15", -3000, "IRS", "income_tax"); await add(w.heston, "2026-04-15", -2000, "IRS", "income_tax", { taxYear: 2025 });
    const t = async (year: number) => { const x = await w.heston.query(api.budgetTax.taxes, { year, tz: TZ }); return [x.incomeCents, x.taxPaidCents, x.setAsideLeftCents]; };
    expect([await t(2026), await t(2025), await t(2027)]).toEqual([[100000, 10000, 15000], [0, 5000, 0], [0, 0, 0]]);
    await add(w.heston, "2026-03-06", -5000, "Snow", "supplies");
    await w.heston.mutation(api.budget.saveCategory, { key: "supplies", name: "Supplies", hidden: true });
    expect((await w.heston.query(api.budget.budgets, { month: "2026-03", tz: TZ })).otherCents).toBe(5000);
  });

  test("M9: a rule for spending leaves money in from the same name to be sorted", async () => {
    const w = await world(), acct = await account(w.heston);
    await rule(w, "venmo", "contractors");
    expect(await bring(w.heston, acct, [{ day: "2026-06-04", cents: 80000, text: "VENMO CASHOUT" }, { day: "2026-06-05", cents: -20000, text: "VENMO PAYMENT" }])).toMatchObject({ sorted: 1 });
    expect(await totals(w)).toEqual([0, 20000, 1, 0]);
  });

  test("L2: a payment held by a line outside the days shown isn't asked about", async () => {
    const w = await world(), i = await invoice(w, { title: "A", at: Date.UTC(2026, 5, 2, 18), cents: 100000 });
    const held = await add(w.heston, "2026-05-31", 100000, "Check", null);
    await w.heston.mutation(api.budget.pair, { id: held, keys: [`inv:${i}:py_A`], tz: TZ });
    await add(w.heston, "2026-06-03", 100000, "Another client", null);
    expect((await w.heston.query(api.budget.transactions, { from: "2026-06-01", to: "2026-06-30", tz: TZ })).rows.map((x: any) => x.twice)).toEqual([null, null]);
  });

  test("M11: rules and Recurring still work past 6,000 lines", async () => {
    const w = await world(), now = Date.now(), d = (i: number) => new Date(now - (i % 600) * 86_400_000).toISOString().slice(0, 10);
    await w.t.run(async (ctx) => { for (let i = 0; i < 6100; i++) await ctx.db.insert("moneyEntries", { businessId: w.A, day: d(i), cents: -1000 - i, payee: `Shop ${i}`, bankText: i < 20 ? "ADOBE" : `SHOP ${i}`, source: "file", importKey: `k${i}`, createdBy: "x", createdAt: 0, updatedAt: 0 } as never); });
    expect(await rule(w, "adobe", "software")).toBe(20);
    await expect(w.heston.query(api.budgetTax.recurring, { tz: TZ })).resolves.toBeDefined();
  });

  // ---------- the second look (Dec 22) ----------
  const entryOf = (w: W, id: string) => w.heston.query(api.budget.entry, { id, tz: TZ });
  const pairIt = async (w: W, id: string) => w.heston.mutation(api.budget.pair, { id, keys: (await entryOf(w, id)).options[0].keys, tz: TZ });
  const of = async (w: W, text: string) => (await listAll(w.heston, { text }))[0];

  test("2-H1: nothing is paired without asking unless it names who was paid: not another client's check, a transfer or someone else", async () => {
    const w = await world(), acct = await account(w.heston);
    await invoice(w, { title: "A", at: Date.UTC(2026, 5, 1, 18), cents: 100000 });
    await vendorPaid(w, 50000, "2026-06-05");
    expect(await bring(w.heston, acct, [{ day: "2026-06-03", cents: 97070, text: "STRIPE TRANSFER" }, { day: "2026-06-04", cents: 100000, text: "MOBILE CHECK DEPOSIT" }, { day: "2026-06-05", cents: -50000, text: "ONLINE TRANSFER TO SAVINGS" }])).toMatchObject({ paired: 0 });
    expect(await bring(w.heston, acct, [{ day: "2026-06-06", cents: -50000, text: "ZELLE TO MARCUS LEE" }])).toMatchObject({ paired: 0 });
    expect(await bring(w.heston, acct, [{ day: "2026-06-07", cents: -50000, text: "ZELLE TO JORDAN ELLIS" }])).toMatchObject({ paired: 1 });
    expect((await listAll(w.heston, { show: "twice" })).map((x) => x.cents)).toEqual([100000, 97070]); // only the two that could be the invoice
    // An invoice paid by check, and a deposit that names the client.
    await invoice(w, { title: "B", at: Date.UTC(2026, 6, 1, 18), cents: 70000, outside: true });
    expect(await bring(w.heston, acct, [{ day: "2026-07-03", cents: 70000, text: "ZELLE FROM HARBOR COFFEE" }])).toMatchObject({ paired: 1 });
  });

  test("2-H2: pairing one copy leaves the typed one asked about; one answer and it counts once", async () => {
    const w = await world(), acct = await account(w.heston), other = await account(w.heston, "Other");
    await add(w.heston, "2026-06-05", -30000, "Second shooter", "contractors", { accountId: other });
    await vendorPaid(w, 30000, "2026-06-05");
    expect(await bring(w.heston, acct, [{ day: "2026-06-06", cents: -30000, text: "ZELLE TO JORDAN" }])).toMatchObject({ paired: 0 }); // the typed one comes first
    await pairIt(w, (await of(w, "zelle")).id);
    expect(await totals(w)).toEqual([0, 60000, 0, 1]);
    await w.heston.mutation(api.budget.merge, { id: (await of(w, "second shooter")).id });
    expect(await totals(w)).toEqual([0, 30000, 0, 0]);
    // A client's payment typed whole, and Stripe's deposit of it less the fee: 500.00 in, 14.80 kept.
    await add(w.heston, "2026-07-01", 50000, "Harbor paid", "client_income"); await invoice(w, { title: "C", at: Date.UTC(2026, 6, 1, 18), cents: 50000 });
    await bring(w.heston, acct, [{ day: "2026-07-03", cents: 48520, text: "STRIPE TRANSFER" }]);
    await pairIt(w, (await of(w, "stripe")).id);
    expect(await totals(w)).toEqual([100000, 31480, 0, 1]);
    await w.heston.mutation(api.budget.merge, { id: (await of(w, "harbor paid")).id });
    expect(await totals(w)).toEqual([50000, 31480, 0, 0]);
  });

  test("2-H3: undoing the file a merged line was kept from brings the other file's line back; one taken out stays out", async () => {
    const w = await world(), acct = await account(w.heston), csv = [{ day: "2026-06-10", cents: -55000, text: "ADORAMA" }], qfx = [{ day: "2026-06-11", cents: -55000, text: "Adorama Inc", fit: "1" }];
    const a = await bring(w.heston, acct, csv); await bring(w.heston, acct, qfx, "a.qfx");
    const kept = await w.heston.mutation(api.budget.merge, { id: (await listAll(w.heston, { show: "twice" }))[0].id });
    await w.heston.mutation(api.budgetImport.undo, { id: a.importId });
    expect((await listAll(w.heston)).map((x) => [x.day, x.cents])).toEqual([["2026-06-11", -55000]]);
    expect(kept).toBeTruthy();
    // Again, but this time the kept one is taken out before the undo: neither comes back.
    const b = await bring(w.heston, acct, csv); // asked about the QFX one
    await w.heston.mutation(api.budget.merge, { id: (await listAll(w.heston, { show: "twice" }))[0].id });
    await w.heston.mutation(api.budget.remove, { id: (await listAll(w.heston))[0].id });
    await w.heston.mutation(api.budgetImport.undo, { id: b.importId });
    await bring(w.heston, acct, qfx, "a.qfx");
    expect(await listAll(w.heston)).toEqual([]);
  });

  test("2-H4: a filled-in line is known by the bank's day: another file of those days adds nothing, and a real line on the typed day isn't lost", async () => {
    const w = await world(), acct = await account(w.heston);
    await add(w.heston, "2026-07-01", -120000, "Studio rent", "rent");
    await bring(w.heston, acct, [{ day: "2026-07-09", cents: -120000, text: "CHECK 1042" }]);
    await w.heston.mutation(api.budget.merge, { id: (await listAll(w.heston, { show: "twice" }))[0].id });
    expect(await bring(w.heston, acct, [{ day: "2026-07-09", cents: -120000, text: "Check", fit: "9" }], "a.qfx")).toMatchObject({ added: 0, skipped: 1 });
    await add(w.heston, "2026-08-01", -2000, "Shell gas", "car");
    expect(await bring(w.heston, acct, [{ day: "2026-08-04", cents: -2000, text: "SHELL OIL" }])).toMatchObject({ filled: 1 });
    expect(await bring(w.heston, acct, [{ day: "2026-08-01", cents: -2000, text: "OFFICE DEPOT" }])).toMatchObject({ added: 1 });
    // Taken out: a QFX of the bank's day doesn't bring it back.
    await w.heston.mutation(api.budget.remove, { id: (await of(w, "shell gas")).id });
    expect(await bring(w.heston, acct, [{ day: "2026-08-04", cents: -2000, text: "Shell", fit: "10" }], "a.qfx")).toMatchObject({ added: 0 });
  });

  test("2-M2, M4, M5: a tax payment typed twice, a corrected amount, and a question about a line that was merged away", async () => {
    const w = await world(), acct = await account(w.heston);
    await rule(w, "irs", "income_tax");
    await bring(w.heston, acct, [{ day: "2026-04-15", cents: -100000, text: "IRS USATAXPYMT" }, { day: "2026-05-02", cents: -4210, text: "CHILIS" }]);
    await add(w.heston, "2026-04-14", -100000, "Estimated tax", "income_tax");
    const taxes = () => w.heston.query(api.budgetTax.taxes, { year: 2026, tz: TZ });
    expect([(await taxes()).taxPaidCents, (await taxes()).twice.count]).toEqual([200000, 1]);
    await w.heston.mutation(api.budget.merge, { id: (await of(w, "estimated tax")).id });
    expect([(await taxes()).taxPaidCents, (await taxes()).twice.count]).toEqual([100000, 0]);

    const lunch = await add(w.heston, "2026-05-01", -4120, "Lunch", "meals");
    expect((await entryOf(w, lunch)).twin).toBeNull();
    await w.heston.mutation(api.budget.save, { id: lunch, day: "2026-05-01", cents: -4210, payee: "Lunch" });
    expect((await entryOf(w, lunch)).twin).toMatchObject({ payee: "Chilis" });
    // L1: corrected again, the question goes, and a rule may file the bank's line.
    await w.heston.mutation(api.budget.save, { id: lunch, day: "2026-05-01", cents: -4100, payee: "Lunch" });
    expect(await rule(w, "chilis", "meals")).toBe(1);

    // Rent typed; the CSV's check asks about it; the QFX's asks about the CSV's. The CSV's is merged into the typed one.
    await add(w.heston, "2026-07-01", -120000, "Studio rent", "rent");
    await bring(w.heston, acct, [{ day: "2026-07-09", cents: -120000, text: "CHECK 1042" }]);
    await bring(w.heston, acct, [{ day: "2026-07-10", cents: -120000, text: "Check", fit: "9" }], "a.qfx");
    const qfx = (await listAll(w.heston)).find((x) => x.day === "2026-07-10");
    await w.heston.mutation(api.budget.merge, { id: (await listAll(w.heston)).find((x) => x.day === "2026-07-09").id });
    expect((await entryOf(w, qfx.id)).twin).toMatchObject({ payee: "Studio rent" });
    await w.heston.mutation(api.budget.merge, { id: qfx.id });
    expect((await listAll(w.heston, { from: "2026-07-01", to: "2026-07-31" })).map((x) => x.cents)).toEqual([-120000]);
  });

  test("2-M3: two refunds of one payment are two lines, each on its own day", async () => {
    const w = await world(), acct = await account(w.heston), i = await invoice(w, { title: "A", at: Date.UTC(2026, 5, 1, 18), cents: 100000, refunded: 30000 });
    await w.t.run(async (ctx) => { await ctx.db.patch(i, { history: [{ kind: "refunded", at: Date.UTC(2026, 5, 10, 18), detail: "$200.00 refunded in Stripe" }, { kind: "refunded", at: Date.UTC(2026, 6, 10, 18), detail: "$100.00 refunded in Stripe" }] }); });
    await bring(w.heston, acct, [{ day: "2026-06-12", cents: -20000, text: "STRIPE REFUND" }, { day: "2026-07-12", cents: -10000, text: "STRIPE REFUND" }]);
    for (const x of await listAll(w.heston, { show: "twice" })) await pairIt(w, x.id);
    expect(await totals(w)).toEqual([70000, 0, 0, 0]);
  });

  test("2-M6, L4, L5, L6: every question has a no, a no is kept, and it can be asked again", async () => {
    const w = await world(), acct = await account(w.heston);
    const id = await add(w.heston, "2026-06-10", -5000, "Parking", "parking", { projectId: w.p });
    await w.heston.mutation(api.crm.logEntry, { projectId: w.p, kind: "cost", cents: 5000, date: "2026-06-11" });
    expect((await of(w, "parking")).inLedger).toBe(true);
    await w.heston.mutation(api.budget.notSame, { id, what: "ledger", tz: TZ });
    expect((await of(w, "parking")).inLedger).toBe(false);
    // A wire for 500.00 that cost 15.00 to send. "These aren't the same" isn't asked again, until somebody says to look.
    const v = await vendorPaid(w, 50000, "2026-06-20");
    await bring(w.heston, acct, [{ day: "2026-06-21", cents: -51500, text: "WIRE OUT 8812" }]);
    const x = (await of(w, "wire")).id;
    await pairIt(w, x);
    expect(await totals(w)).toEqual([0, 5000 + 50000 + 1500, 0, 0]);
    await w.heston.mutation(api.budget.unpair, { id: x });
    expect((await entryOf(w, x)).options).toEqual([]);
    await w.heston.mutation(api.budget.notSame, { id: x, what: "again", tz: TZ });
    await pairIt(w, x);
    // Eight payments near one Stripe deposit: one no covers them all.
    for (let n = 0; n < 8; n++) await invoice(w, { title: `S${n}`, at: Date.UTC(2026, 7, 1 + n, 18), cents: 10000 + n * 100 });
    await bring(w.heston, acct, [{ day: "2026-08-09", cents: 9900, text: "STRIPE TRANSFER" }]);
    const s = (await of(w, "stripe")).id;
    expect((await entryOf(w, s)).options.length).toBeGreaterThan(0);
    await w.heston.mutation(api.budget.notSame, { id: s, what: "payments", tz: TZ });
    expect((await entryOf(w, s)).options).toEqual([]);
    // A typed line whose payment is gone can be corrected.
    const typed = await add(w.heston, "2026-06-20", -50000, "Jordan", null);
    await w.heston.mutation(api.budget.unpair, { id: x });
    await w.heston.mutation(api.budget.pair, { id: typed, keys: [`vendor:${v}`], tz: TZ });
    await expect(w.heston.mutation(api.budget.save, { id: typed, day: "2026-06-20", cents: -40000, payee: "Jordan" })).rejects.toThrow(/Unpair it first/);
    await w.t.run(async (ctx) => { await ctx.db.patch(v, { status: "approved", paidOn: undefined, paidCents: undefined }); });
    await w.heston.mutation(api.budget.save, { id: typed, day: "2026-06-20", cents: -40000, payee: "Jordan" });
    expect(await entryOf(w, typed)).toMatchObject({ cents: -40000, broken: false });
  });

  test("2-L8: a date that isn't right is said beside the file, before anything is brought in", async () => {
    const w = await world(), acct = await account(w.heston);
    expect(await w.heston.query(api.budgetImport.preview, { accountId: acct, rows: [{ day: "2199-01-01", cents: -1, text: "x" }] })).toMatchObject({ add: 0, error: expect.stringMatching(/dates/) });
  });
});
