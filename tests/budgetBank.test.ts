// Budget B4 (TB.7): a bank connected through Plaid. Plaid is played by a stand-in here that keeps the promises its docs make
// (transactions/sync's cursor, pending ones that post under a new name, update mode, item/remove). Its own test banks are
// the next check, on the preview.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { world } from "./payHarness";
import { BANK_AGREE } from "../convex/lib/bankAgree";
import { PERMS } from "../convex/lib/perms";
import { accountOf, rowOf } from "../convex/lib/plaid";

const api = anyApi, TZ = "America/Chicago", YEAR = { from: "2026-01-01", to: "2026-12-31", tz: TZ };
type W = Awaited<ReturnType<typeof world>>;
type Tx = { transaction_id: string; account_id: string; amount: number; date: string; name?: string; merchant_name?: string | null; original_description?: string | null; pending?: boolean; iso_currency_code?: string | null };
type Update = { added?: Tx[]; modified?: Tx[]; removed?: string[] };
const tx = (id: string, date: string, amount: number, name: string, more: Partial<Tx> = {}): Tx => ({ transaction_id: id, account_id: "chk", amount, date, name, original_description: name, merchant_name: null, pending: false, iso_currency_code: "USD", ...more });

/** Plaid, as its docs describe it. log: each update in order; a cursor is how many of them have been read. */
function stand() {
  const p = {
    calls: [] as Array<{ path: string; body: any }>, log: [] as Update[], fail: null as null | { path: string; code: string; type?: string; times: number }, status: "HISTORICAL_UPDATE_COMPLETE",
    finished: true, codes: new Set(["public-1"]), item: "item-1", bank: "First Platypus Bank", live: new Set<string>(), size: 500,
    accounts: [{ account_id: "chk", name: "Plaid Checking", mask: "0000", type: "depository", subtype: "checking", balances: { current: 110.5, iso_currency_code: "USD" } }, { account_id: "card", name: "Plaid Credit Card", mask: "3333", type: "credit", subtype: "credit card", balances: { current: 410, iso_currency_code: "USD" } }, { account_id: "401k", name: "Plaid 401k", mask: "6666", type: "investment", subtype: "401k", balances: { current: 23631.98, iso_currency_code: "USD" } }],
  };
  const answer = (o: object, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(input));
    if (u.hostname !== "sandbox.plaid.com" && u.hostname !== "production.plaid.com") return answer({ id: "em" });
    const body = JSON.parse(String(init!.body)), h = new Headers(init!.headers);
    p.calls.push({ path: u.pathname, body });
    expect([h.get("plaid-client-id"), h.get("plaid-secret"), JSON.stringify(body).includes("plaid-secret-value")]).toEqual(["plaid-client", "plaid-secret-value", false]);
    const no = (error_code: string, error_type = "ITEM_ERROR") => answer({ error_code, error_type, error_message: `about ${body.access_token}` }, 400);
    if (p.fail?.path === u.pathname && p.fail.times-- > 0) return no(p.fail.code, p.fail.type);
    if (body.access_token && !p.live.has(body.access_token)) return no("ITEM_NOT_FOUND", "ITEM_ERROR");
    switch (u.pathname) {
      case "/link/token/create": return answer({ link_token: "link-1", hosted_link_url: "https://secure.plaid.com/hl/abc" });
      case "/link/token/get": return answer({ link_token: body.link_token, link_sessions: p.finished ? [{ results: { item_add_results: [...p.codes].map((public_token) => ({ public_token })) } }] : [{ results: { item_add_results: [] } }] });
      case "/item/public_token/exchange": if (!p.codes.delete(body.public_token)) return no("INVALID_PUBLIC_TOKEN", "INVALID_INPUT"); p.live.add(`access-${p.item}`); return answer({ access_token: `access-${p.item}`, item_id: p.item });
      case "/item/get": return answer({ item: { item_id: p.item, institution_id: "ins_109508", institution_name: p.bank } });
      case "/accounts/get": return answer({ accounts: p.accounts });
      case "/item/remove": p.live.delete(body.access_token); return answer({ request_id: "r" });
      case "/transactions/sync": {
        const at = Number(body.cursor ?? 0), next = p.log.slice(at, at + 1)[0];
        expect(body.count).toBeLessThanOrEqual(500);
        return answer({ accounts: p.accounts, added: next?.added ?? [], modified: next?.modified ?? [], removed: (next?.removed ?? []).map((transaction_id) => ({ transaction_id, account_id: "chk" })), next_cursor: String(Math.min(at + 1, p.log.length)), has_more: at + 1 < p.log.length, transactions_update_status: p.status });
      }
    }
    throw new Error(`no ${u.pathname}`);
  }));
  return p;
}
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-07-01T17:00:00Z") });
  Object.assign(process.env, { SITE_URL: "https://app.wranglerportal.com", PLAID_CLIENT_ID: "plaid-client", PLAID_SECRET: "plaid-secret-value", CALENDAR_SECRET_KEY: "test-calendar-secret-key-0123456789abcdef" });
  delete process.env.PLAID_ENV;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); for (const k of ["PLAID_CLIENT_ID", "PLAID_SECRET", "PLAID_ENV", "BANK_SECRET_KEY"]) delete process.env[k]; });

const LOCK = "test-bank-secret-key-0123456789abcdefgh";
const real = async (w: W, limit: number) => { Object.assign(process.env, { PLAID_ENV: "production", BANK_SECRET_KEY: LOCK }); await w.t.mutation((await import("../convex/_generated/api")).internal.budgetBank.allow, { limit, asBusiness: w.A as never }); };
const file = async (w: W, name: string, kind: string, rows: Array<{ day: string; cents: number; text: string }>, last4?: string) => { const accountId = await w.heston.mutation(api.budget.saveAccount, { name, kind, ...(last4 ? { last4 } : {}) }); return { accountId, importId: (await w.heston.mutation(api.budgetImport.bringIn, { accountId, fileName: "june.csv", tz: TZ, rows })).importId }; };
const settle = (w: W) => w.t.finishAllScheduledFunctions(vi.runAllTimers);
const list = async (w: W) => (await w.heston.query(api.budget.transactions, YEAR)).rows.map((x: any) => [x.day, x.cents, x.payee]);
const banks = (w: W, who = w.heston) => who.query(api.budgetBank.banks, {});
/** Everyone signed in has just passed a second step (secondStep.test.ts tries that itself). */
const stepped = (w: W) => w.t.run(async (ctx) => {
  for (const r of await ctx.db.query("secondSteps").collect()) await ctx.db.delete(r._id);
  for (const s of await ctx.db.query("authSessions").collect()) await ctx.db.insert("secondSteps", { sessionId: s._id, userId: s.userId, method: "passkey", at: Date.now(), tries: 0, updatedAt: Date.now() });
});
const agree = BANK_AGREE.version;
async function start(w: W, bankId?: string) {
  await stepped(w);
  const { url } = await w.heston.action(api.budgetBank.connect, { tz: TZ, ...(bankId ? { bankId } : { agree }) });
  expect(url).toBe("https://secure.plaid.com/hl/abc");
}
async function connect(w: W) {
  await start(w);
  const row = await w.t.run(async (ctx) => (await ctx.db.query("moneyBanks").collect()).find((b) => b.status === "linking")!);
  const r = await w.heston.action(api.budgetBank.finish, { bankId: row._id });
  await settle(w);
  return { r, id: row._id as string };
}
const check = async (w: W, id: string) => { vi.setSystemTime(Date.now() + 120_000); await w.heston.mutation(api.budgetBank.check, { id }); await settle(w); };

describe("Budget B4: a connected bank (TB.7)", () => {
  test("Plaid's records read as WP's: money out is less than zero, four digits at most, no pending, no loans, no euros", () => {
    const k = (id: string) => `bnk:b:${id}`;
    expect(rowOf(tx("a", "2026-06-01", 12.34, "ADOBE *CREATIVE", { merchant_name: "Adobe" }), k)).toMatchObject({ cents: -1234, day: "2026-06-01", text: "ADOBE *CREATIVE", key: "bnk:b:a" });
    expect(rowOf(tx("a", "2026-06-01", -500.1, "STRIPE"), k)).toMatchObject({ cents: 50010 });
    expect(rowOf(tx("a", "2026-06-01", 1.005 * 100, "x"), k)).toMatchObject({ cents: -10050 });
    expect([rowOf(tx("a", "2026-06-01", 5, "x", { pending: true }), k), rowOf(tx("a", "2026-06-01", 0, "x"), k), rowOf(tx("a", "nope", 5, "x"), k), rowOf(tx("a", "2026-06-01", 5, "x", { iso_currency_code: "EUR" }), k)]).toEqual([null, null, null, "foreign"]);
    expect(accountOf({ account_id: "x", name: "Checking", mask: "123456789", type: "depository", subtype: "checking" })).toEqual({ id: "x", name: "Checking", kind: "checking", last4: "6789" });
    expect(accountOf({ account_id: "x", type: "loan" })).toBeNull();
  });

  test("connect, new transactions, a pending charge that posts, one the bank changes and one it takes back", async () => {
    const p = stand(), w = await world();
    p.log.push({ added: [tx("a", "2026-06-01", 54.99, "ADOBE *CREATIVE CLOUD", { merchant_name: "Adobe" }), tx("b", "2026-06-02", 5, "BLUE BOTTLE COFFEE"), tx("b2", "2026-06-02", 5, "BLUE BOTTLE COFFEE"), tx("pend", "2026-06-29", 40, "SHELL OIL", { pending: true })] });
    p.log.push({ added: [tx("c", "2026-06-03", -1500, "MOBILE CHECK DEPOSIT"), tx("card1", "2026-06-04", 20, "FEDEX", { account_id: "card" }), tx("ret", "2026-06-05", 900, "FIDELITY", { account_id: "401k" }), tx("eur", "2026-06-05", 30, "PARIS CAFE", { iso_currency_code: "EUR" })] });
    const { r, id } = await connect(w);
    expect(r).toBe("ok");
    const [b] = (await banks(w)).banks;
    expect(b).toMatchObject({ name: "First Platypus Bank", status: "ok", test: true, busy: false, history: true, foreign: 1, lastError: null });
    expect(b.accounts.map((a: any) => [a.name, a.last4, a.card, a.cents])).toEqual([["Plaid Checking", "0000", false, 11050], ["Plaid Credit Card", "3333", true, 41000]]);
    expect(await list(w)).toEqual([["2026-06-04", -2000, "Fedex"], ["2026-06-03", 150000, expect.any(String)], ["2026-06-02", -500, "Blue Bottle Coffee"], ["2026-06-02", -500, "Blue Bottle Coffee"], ["2026-06-01", -5499, "Adobe"]]);

    // The gas posts for another amount under a new name; the coffee was really $6; the bank takes the card charge back.
    p.log.push({ added: [tx("shell", "2026-07-01", 43.17, "SHELL OIL")], modified: [tx("b", "2026-06-02", 6, "BLUE BOTTLE COFFEE")], removed: ["pend", "card1"] });
    await check(w, id);
    expect((await list(w)).map((x: any) => x[1])).toEqual([-4317, 150000, -600, -500, -5499]);
    // Read again with nothing new: nothing changes. It's sent again under its old name: it's back, once.
    await check(w, id);
    p.log.push({ added: [tx("card1", "2026-06-04", 20, "FEDEX", { account_id: "card" })] });
    await check(w, id);
    expect((await list(w)).map((x: any) => x[1])).toEqual([-4317, -2000, 150000, -600, -500, -5499]);
    // A third coffee that day, in a later update, is a third coffee.
    p.log.push({ added: [tx("b3", "2026-06-02", 5, "BLUE BOTTLE COFFEE")] });
    await check(w, id);
    expect((await list(w)).filter((x: any) => x[1] === -500)).toHaveLength(2);
  });

  test("a bank file and the connection don't bring one purchase in twice, and undoing the file leaves the connection's", async () => {
    const p = stand(), w = await world();
    const account = await w.heston.mutation(api.budget.saveAccount, { name: "Checking", kind: "checking", last4: "0000" });
    const f = await w.heston.mutation(api.budgetImport.bringIn, { accountId: account, fileName: "june.csv", tz: TZ, rows: [{ day: "2026-06-02", cents: -500, text: "Blue Bottle" }, { day: "2026-06-04", cents: -2000, text: "Fedex Office" }, { day: "2026-06-06", cents: -900, text: "Only in the file" }] });
    await w.heston.mutation(api.budget.save, { day: "2026-06-08", cents: -7500, payee: "Adorama lens rental", category: "rent_gear" }).catch(() => w.heston.mutation(api.budget.save, { day: "2026-06-08", cents: -7500, payee: "Adorama lens rental" }));
    p.log.push({ added: [tx("b", "2026-06-02", 5, "BLUE BOTTLE COFFEE"), tx("b2", "2026-06-02", 5, "BLUE BOTTLE COFFEE"), tx("fx", "2026-06-05", 20, "FEDEX"), tx("ad", "2026-06-09", 75, "ADORAMA")] });
    const { id } = await connect(w);
    expect((await w.heston.query(api.budget.setup, {})).accounts.map((a: any) => a.name)).toEqual(["Checking", "Plaid Credit Card"]); // the same last four: the same account
    expect((await list(w)).map((x: any) => x[1])).toEqual([-7500, -900, -2000, -500, -500]);
    await expect(w.heston.mutation(api.budgetImport.undo, { id: (await w.t.run(async (ctx) => (await ctx.db.query("moneyImports").collect()).find((i) => i.bankId)!))._id })).rejects.toThrow(/still connected/);
    await w.heston.mutation(api.budgetImport.undo, { id: f.importId });
    expect((await list(w)).map((x: any) => x[1])).toEqual([-7500, -2000, -500, -500]); // only the file's own is gone
    // Disconnected and taken out: the typed one is typed again.
    await w.heston.action(api.budgetBank.disconnect, { id, lines: "delete" });
    await settle(w);
    expect(await list(w)).toEqual([["2026-06-08", -7500, "Adorama lens rental"]]);
    expect([p.live.size, (await banks(w)).banks]).toEqual([0, []]);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("moneyImports").collect()).length)).toBe(0);
  });

  test("a long history comes in and is taken out in steps small enough for Convex's one second", async () => {
    const p = stand(), w = await world(), n = 150;
    p.log.push({ added: Array.from({ length: n }, (_, i) => tx(`t${i}`, `2026-0${1 + Math.floor(i / 28)}-${String(1 + (i % 28)).padStart(2, "0")}`, 10 + i, "SHOP")) });
    const { id } = await connect(w);
    expect(await list(w)).toHaveLength(n);
    await w.heston.action(api.budgetBank.disconnect, { id, lines: "delete" });
    expect((await list(w)).length).toBeGreaterThan(0); // the rest goes in the steps that follow
    await settle(w);
    expect([await list(w), await w.t.run(async (ctx) => (await ctx.db.query("moneyImports").collect()).length)]).toEqual([[], 0]);
  });

  test("a payment from the bank that's plainly an invoice's is paired with it; when two accounts have one that fits, neither is", async () => {
    for (const two of [false, true]) {
      const p = stand(), w = await world();
      await w.t.run(async (ctx) => await ctx.db.insert("invoices", {
        businessId: w.A, clientId: w.harbor, kind: "final", title: "A", lines: [{ id: "l", description: "A", qty: 1, unitCents: 80000 }], dueDate: "2026-06-15", status: "paid", billTo: { name: "Maya Brooks", email: "maya@harbor.example", company: "Harbor Coffee" },
        totalCents: 80000, amountPaidCents: 80000, amountRemainingCents: 0, paidAt: Date.UTC(2026, 5, 10, 18), sentAt: 0, paidOutside: { method: "check", cents: 80000, at: Date.UTC(2026, 5, 10, 18), by: "Heston", paidOn: "2026-06-10" }, history: [], createdAt: 0, updatedAt: 0,
      } as never));
      p.log.push({ added: [tx("z", "2026-06-11", -800, "ZELLE FROM HARBOR"), ...(two ? [tx("z2", "2026-06-12", -800, "ZELLE FROM HARBOR", { account_id: "card" })] : []), tx("o", "2026-06-12", 5, "BLUE BOTTLE")] });
      const { id } = await connect(w);
      expect((await banks(w)).banks.find((b: any) => b._id === id)).toMatchObject({ status: "ok", lastError: null });
      const lines = await w.t.run(async (ctx) => await ctx.db.query("moneyEntries").collect());
      expect([lines.length, lines.filter((e) => e.pair).length]).toEqual(two ? [3, 0] : [2, 1]);
    }
  });

  test("disconnected with its lines kept, then connected again under new names: nothing twice", async () => {
    const p = stand(), w = await world(), june = (n: string) => ({ added: [tx(`a${n}`, "2026-06-01", 54.99, "ADOBE"), tx(`b${n}`, "2026-06-02", 5, "BLUE BOTTLE"), tx(`c${n}`, "2026-06-02", 5, "BLUE BOTTLE")] });
    p.log.push(june("1"));
    const first = await connect(w);
    await w.heston.action(api.budgetBank.disconnect, { id: first.id, lines: "keep" });
    await settle(w);
    expect(await list(w)).toHaveLength(3);
    p.log = [june("2"), { added: [tx("d", "2026-06-02", 5, "BLUE BOTTLE")] }]; p.item = "item-2"; p.codes.add("public-2");
    await connect(w);
    expect(await list(w)).toHaveLength(4);
    expect((await w.heston.query(api.budget.setup, {})).accounts).toHaveLength(2);
    // The first connection's lines can still be undone, like a file: the second has them, so they stay.
    const old = (await w.heston.query(api.budgetImport.imports, {}))[0];
    expect(old.fileName).toBe("First Platypus Bank (was connected)");
    await w.heston.mutation(api.budgetImport.undo, { id: old._id });
    expect(await list(w)).toHaveLength(4);
  });

  test("an expired sign-in: it says so, the same connection picks up where it left off", async () => {
    const p = stand(), w = await world();
    p.log.push({ added: [tx("a", "2026-06-01", 54.99, "ADOBE")] });
    const { id } = await connect(w);
    p.fail = { path: "/transactions/sync", code: "ITEM_LOGIN_REQUIRED", times: 1 };
    await check(w, id);
    expect((await banks(w)).banks[0]).toMatchObject({ status: "login", lastError: null });
    p.log.push({ added: [tx("b", "2026-06-20", 10, "FEDEX")] });
    await start(w, id);
    const sent = p.calls.filter((c) => c.path === "/link/token/create").at(-1)!.body;
    expect([sent.access_token, sent.products]).toEqual(["access-item-1", undefined]);
    expect(await w.heston.action(api.budgetBank.finish, { bankId: id })).toBe("ok");
    await settle(w);
    expect((await banks(w)).banks[0].status).toBe("ok");
    expect(await list(w)).toHaveLength(2);
    // The bank being down isn't a sign-in problem. Access ended at the bank is.
    p.fail = { path: "/transactions/sync", code: "INSTITUTION_DOWN", type: "INSTITUTION_ERROR", times: 1 };
    await check(w, id);
    expect((await banks(w)).banks[0]).toMatchObject({ status: "ok", lastError: expect.stringMatching(/tries again/) });
    p.live.clear();
    await check(w, id);
    expect((await banks(w)).banks[0].status).toBe("gone");
    await stepped(w);
    await expect(w.heston.action(api.budgetBank.connect, { tz: TZ, bankId: id })).rejects.toThrow(/Disconnect the bank/);
    await w.heston.action(api.budgetBank.disconnect, { id, lines: "keep" });
    expect((await banks(w)).banks).toEqual([]);
  });

  test("pages that change while they're read start again, and nothing is counted twice", async () => {
    const p = stand(), w = await world();
    for (let i = 0; i < 3; i++) p.log.push({ added: Array.from({ length: 250 }, (_, n) => tx(`t${i}-${n}`, `2026-0${i + 3}-${String((n % 28) + 1).padStart(2, "0")}`, 5, "BLUE BOTTLE")) });
    let n = 0;
    const real = fetch as any;
    vi.stubGlobal("fetch", vi.fn(async (u: any, init: any) => { if (String(u).endsWith("/transactions/sync") && ++n === 3) return new Response(JSON.stringify({ error_code: "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION", error_type: "TRANSACTIONS_ERROR" }), { status: 400 }); return real(u, init); }));
    await connect(w);
    expect(n).toBeGreaterThan(5);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("moneyEntries").collect()).length)).toBe(750);
  });

  test("never back from Plaid's page: WP finishes it anyway; never finished: nothing is left; the same bank twice: the second is ended", async () => {
    const p = stand(), w = await world();
    p.finished = false;
    await start(w);
    expect((await banks(w)).banks).toEqual([]);
    for (let m = 0; m < 62; m++) { vi.advanceTimersByTime(60_000); await w.t.finishInProgressScheduledFunctions(); } // every look finds nothing
    expect(await w.t.run(async (ctx) => (await ctx.db.query("moneyBanks").collect()).length)).toBe(0);
    p.finished = true;
    await start(w);
    await settle(w);
    expect((await banks(w)).banks).toHaveLength(1);
    p.codes.add("public-2"); p.item = "item-2";
    expect((await connect(w)).r).toBe("twice");
    expect([...p.live]).toEqual(["access-item-1"]);
    expect((await banks(w)).banks).toHaveLength(1);
    // The key was traded for, then something broke: it's kept, and the next look finishes (here: the same bank again, so it's ended).
    p.codes.add("public-3"); p.item = "item-3"; p.fail = { path: "/accounts/get", code: "INTERNAL_SERVER_ERROR", type: "API_ERROR", times: 1 };
    expect((await connect(w)).r).toBe("soon");
    expect([...p.live]).toEqual(["access-item-1"]);
    // Broken until the last look: given up on, and ended at Plaid too.
    p.codes.add("public-4"); p.item = "item-4"; p.fail = { path: "/accounts/get", code: "INTERNAL_SERVER_ERROR", type: "API_ERROR", times: 99 };
    await start(w);
    const row = await w.t.run(async (ctx) => (await ctx.db.query("moneyBanks").collect()).find((b) => b.status === "linking")!);
    expect(await w.heston.action(api.budgetBank.finish, { bankId: row._id })).toBe("soon");
    for (let m = 0; m < 62; m++) { vi.advanceTimersByTime(60_000); await w.t.finishInProgressScheduledFunctions(); }
    expect([[...p.live], await w.t.run(async (ctx) => (await ctx.db.query("moneyBanks").collect()).length)]).toEqual([["access-item-1"], 1]);
  });

  test("Plaid not answering a disconnect keeps the connection, so the access isn't left open", async () => {
    const p = stand(), w = await world();
    const { id } = await connect(w);
    p.fail = { path: "/item/remove", code: "INTERNAL_SERVER_ERROR", type: "API_ERROR", times: 1 };
    await expect(w.heston.action(api.budgetBank.disconnect, { id, lines: "keep" })).rejects.toThrow(/still connected/);
    expect((await banks(w)).banks).toHaveLength(1);
  });

  test("the key never leaves the server: not in a row, a page, the export's fields or the activity log", async () => {
    const p = stand(), w = await world();
    p.log.push({ added: [tx("a", "2026-06-01", 54.99, "ADOBE")] });
    await connect(w);
    const all = await w.t.run(async (ctx) => JSON.stringify([await ctx.db.query("moneyBanks").collect(), await ctx.db.query("moneyEntries").collect(), await ctx.db.query("moneyImports").collect(), await ctx.db.query("auditLog").collect()]));
    expect([/access-item-1/.test(all), /public-1/.test(all), /link-1/.test(all), /"sealed":"v1\./.test(all)]).toEqual([false, false, false, true]);
    expect(JSON.stringify(await banks(w))).not.toMatch(/sealed|cursor|item-1|v1\./);
  });

  test("before Plaid opens: a second step a moment ago on this very sign-in, and a yes to the wording, kept with the date (TB.8)", async () => {
    const p = stand(), w = await world(), go = (a: object) => w.heston.action(api.budgetBank.connect, { tz: TZ, ...a });
    const steps = (patch: object) => w.t.run(async (ctx) => { for (const r of await ctx.db.query("secondSteps").collect()) await ctx.db.patch(r._id, patch); });
    await expect(go({ agree })).rejects.toThrow(/Confirm it's you/);
    await stepped(w);
    await steps({ method: "email" }); // an emailed code isn't one: the same inbox resets the password
    await expect(go({ agree })).rejects.toThrow(/Confirm it's you/);
    await steps({ method: "passkey", at: Date.now() - 10 * 60_000 }); // ten minutes ago
    await expect(go({ agree })).rejects.toThrow(/Confirm it's you/);
    await stepped(w);
    await w.t.run(async (ctx) => { // only their other device passed
      const mine = (await ctx.db.query("secondSteps").collect()), heston = (await ctx.db.query("users").collect()).find((u) => u.role === "owner" || u.name === "Heston")!;
      for (const r of mine.filter((x) => x.userId === heston._id)) await ctx.db.patch(r._id, { sessionId: await ctx.db.insert("authSessions", { userId: heston._id, expirationTime: Date.now() + 3_600_000 }) });
    });
    await expect(go({ agree })).rejects.toThrow(/Confirm it's you/);
    await stepped(w);
    await expect(go({})).rejects.toThrow(/Tick that you agree/);
    await expect(go({ agree: "2020-01-01" })).rejects.toThrow(/wording has changed/);
    expect([p.calls.length, (await w.t.run((ctx) => ctx.db.query("moneyBanks").collect())).length]).toEqual([0, 0]); // Plaid was never asked, and nothing was started
    expect(await banks(w)).toMatchObject({ agreed: false });
    const { id } = await connect(w);
    const kept = async () => (await w.t.run((ctx) => ctx.db.query("moneySettings").collect())).flatMap((s) => (s.bankAgreed ?? []).map((x) => [x.version, x.by, new Date(x.at).toISOString().slice(0, 10)]));
    expect([await kept(), (await banks(w)).agreed]).toEqual([[[agree, "Heston", "2026-07-01"]], true]);
    expect(createHash("sha256").update(BANK_AGREE.text).digest("hex").slice(0, 16)).toBe("44ea231216577ed1"); // new words need a new version, or the record says they agreed to something else
    await start(w, id); // the same wording again: not asked twice to sign in to a bank they connected
    expect(await kept()).toHaveLength(1);
    await w.t.run(async (ctx) => { for (const s of await ctx.db.query("moneySettings").collect()) await ctx.db.patch(s._id, { bankAgreed: s.bankAgreed!.map((x) => ({ ...x, version: "older" })) }); });
    await expect(go({ bankId: id })).rejects.toThrow(/Tick that you agree/); // the wording changed since: asked again
    await w.t.run(async (ctx) => { const u = await ctx.db.insert("users", { email: "second@x.example", name: "Jo", role: "owner" }); for (const s of await ctx.db.query("moneySettings").collect()) await ctx.db.patch(s._id, { bankAgreed: [...s.bankAgreed!, { ...s.bankAgreed![0], userId: u, version: agree }] }); });
    await expect(go({ bankId: id })).rejects.toThrow(/Tick that you agree/); // another owner's yes isn't theirs
    await go({ bankId: id, agree });
    await w.heston.action(api.budgetBank.disconnect, { id, lines: "delete" });
    expect((await kept()).map((x) => x[0])).toEqual(["older", agree, agree]); // still on record once the bank is gone
  });

  test("who: only this business's owner connects or disconnects; someone with Budget sees it and can check; nobody else gets anything", async () => {
    const p = stand(), w = await world();
    const { id } = await connect(w), before = p.calls.length;
    const person = async (email: string, on: boolean) => w.t.withIdentity({ subject: await w.t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email, name: "Pat", role: "team", emailVerificationTime: 0 });
      await ctx.db.insert("memberships", { businessId: w.A, email, userId: u, role: "team", teamRole: "bookkeeper", perms: { ...Object.fromEntries(PERMS.map((x) => [x, true])), budget: on }, createdAt: 1 } as never);
      return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
    }) });
    const given = await person("book@x.example", true), without = await person("all@x.example", false);
    await stepped(w); // so it's who they are that stops them
    expect(await banks(w, given as never)).toMatchObject({ owner: false, left: 0, banks: [{ name: "First Platypus Bank" }] });
    for (const who of [w.t, w.maya, without, given, w.boss] as any[]) {
      if (who !== w.boss) await expect(who.action(api.budgetBank.connect, { tz: TZ, agree })).rejects.toThrow(/Not allowed|sign in|Only the owner/i);
      await expect(who.action(api.budgetBank.connect, { tz: TZ, bankId: id, agree })).rejects.toThrow(/Not allowed|sign in|Only the owner|isn't connected/i);
      await expect(who.action(api.budgetBank.disconnect, { id, lines: "delete" })).rejects.toThrow(/Not allowed|sign in|Only the owner|isn't connected/i);
      if (who === w.boss) expect(await who.action(api.budgetBank.finish, { bankId: id })).toBe("nothing"); else await expect(who.action(api.budgetBank.finish, { bankId: id })).rejects.toThrow(/Not allowed|sign in|Only the owner/i);
      if (who !== given) await expect(who.mutation(api.budgetBank.check, { id })).rejects.toThrow(/Not allowed|sign in|isn't connected/i);
      if (who !== given && who !== w.boss) await expect(who.query(api.budgetBank.banks, {})).rejects.toThrow(/Not allowed|sign in/i);
    }
    expect((await banks(w, w.boss)).banks).toEqual([]);
    expect([p.calls.length, p.live.size]).toEqual([before, 1]); // Plaid was never asked for any of them
    vi.setSystemTime(Date.now() + 120_000);
    await (given as any).mutation(api.budgetBank.check, { id });
    await settle(w);
    expect(p.calls.length).toBeGreaterThan(before);
  });

  test("the 6-hourly look reads every business's banks, each in its own; a business being deleted ends its banks' access", async () => {
    const p = stand(), w = await world(), { internal } = await import("../convex/_generated/api");
    await connect(w);
    p.log.push({ added: [tx("n", "2026-06-20", 10, "FEDEX")] });
    expect(await w.t.action(internal.budgetBank.pullAll, {})).toBe(1);
    await settle(w);
    expect(await list(w)).toHaveLength(1);
    const [b] = await w.t.run(async (ctx) => await ctx.db.query("moneyBanks").collect());
    await w.t.action(internal.budgetBank.forget, { bankId: b._id, sealed: b.sealed!, env: b.env });
    expect(p.live.size).toBe(0);
  });

  test("MT4: a paused business's banks aren't read; deleting a business ends its banks' access at Plaid", async () => {
    const p = stand(), w = await world(), { internal } = await import("../convex/_generated/api");
    const { id } = await connect(w);
    p.log.push({ added: [tx("n", "2026-06-20", 10, "FEDEX")] });
    const pause = await w.t.run((ctx) => ctx.db.insert("businessPauses", { businessId: w.A, at: Date.now(), by: "admin", reason: "Test" }));
    const asked = p.calls.length;
    expect(await w.t.action(internal.budgetBank.pullAll, {})).toBe(0);
    await w.t.action(internal.budgetBank.pull, { bankId: id as never, asBusiness: w.A } as never).catch(() => null); // one already on its way when it was paused
    await settle(w);
    expect([p.calls.length - asked, (await w.t.run((ctx) => ctx.db.query("moneyEntries").collect())).length]).toEqual([0, 0]);
    await w.t.run((ctx) => ctx.db.patch(pause, { endedAt: Date.now() }));
    expect(await w.t.action(internal.budgetBank.pullAll, {})).toBe(1);
    await settle(w);
    expect(await list(w)).toHaveLength(1);
    // The run itself, from after the final export (yourData.test.ts does the whole of it).
    p.fail = { path: "/item/remove", code: "INTERNAL_SERVER_ERROR", type: "API_ERROR", times: 1 }; // Plaid is away at first
    const deletionId = await w.t.run(async (ctx) => {
      const now = Date.now(), finalExportId = await ctx.storage.store(new Blob(["zip"]));
      return await ctx.db.insert("businessDeletions", { businessId: w.A, name: "A", ownerEmail: "a@x.example", requestedBy: "a", requestedAt: now, deleteAt: now, status: "running", finalExportId });
    });
    await w.t.mutation(internal.yourData.deleteStep, { deletionId, asBusiness: w.A });
    await w.t.finishAllScheduledFunctions(vi.runAllTimers, 1000);
    expect(await w.t.run(async (ctx) => [await ctx.db.get(w.A), (await ctx.db.query("moneyBanks").collect()).length])).toEqual([null, 0]);
    expect([p.live.size, p.calls.filter((c) => c.path === "/item/remove").length]).toEqual([0, 2]);
  });

  test("real banks: only once Heston turns them on, and only for a business given logins; a login is used up for good", async () => {
    const p = stand(), w = await world();
    expect(await banks(w)).toMatchObject({ ready: true, test: true, owner: true, left: 10 });
    process.env.PLAID_ENV = "production";
    expect(await banks(w)).toMatchObject({ ready: false }); // real banks need their own lock
    process.env.BANK_SECRET_KEY = LOCK;
    expect(await banks(w)).toMatchObject({ test: false, left: 0 });
    await stepped(w);
    await expect(w.heston.action(api.budgetBank.connect, { tz: TZ, agree })).rejects.toThrow(/every bank login/);
    const biz = await w.t.run(async (ctx) => (await ctx.db.query("moneyBanks").collect()).length || (await ctx.db.query("businesses").collect())[0]._id);
    await w.t.mutation((await import("../convex/_generated/api")).internal.budgetBank.allow, { limit: 1, asBusiness: biz as never });
    const { id } = await connect(w);
    expect(await banks(w)).toMatchObject({ left: 0, banks: [{ test: false }] });
    await w.heston.action(api.budgetBank.disconnect, { id, lines: "keep" });
    expect((await banks(w)).left).toBe(0);
    expect(p.live.size).toBe(0);
    delete process.env.PLAID_CLIENT_ID;
    expect(await banks(w)).toMatchObject({ ready: false, left: 0 });
  });

  test("security review H1: an account from a bank file with no last four digits: nothing is read until the owner says which it is", async () => {
    const p = stand(), w = await world(), june = [{ day: "2026-06-02", cents: -500, text: "Blue Bottle" }, { day: "2026-06-04", cents: -2000, text: "Fedex Office" }];
    const f = await file(w, "Checking", "checking", june);
    p.log.push({ added: [tx("b", "2026-06-02", 5, "BLUE BOTTLE"), tx("fx", "2026-06-04", 20, "FEDEX OFFICE"), tx("n", "2026-06-20", 9, "ZOOM")] });
    const { r, id } = await connect(w);
    expect(r).toBe("ask");
    let [b] = (await banks(w)).banks;
    expect(b).toMatchObject({ ask: true, waiting: [{ id: "chk", name: "Plaid Checking", last4: "0000", fits: [{ name: "Checking" }] }, { id: "card", fits: [{ name: "Checking" }] }] });
    expect([(await list(w)).length, p.calls.some((c) => c.path === "/transactions/sync")]).toEqual([2, false]);
    await expect(w.heston.mutation(api.budgetBank.check, { id })).rejects.toThrow(/which account/);
    await expect(w.heston.mutation(api.budgetBank.choose, { id, picks: [] })).rejects.toThrow(/Pick one/);
    await expect(w.boss.mutation(api.budgetBank.choose, { id, picks: [{ id: "chk", accountId: null }, { id: "card", accountId: null }] })).rejects.toThrow(/isn't connected/);
    await expect(w.heston.mutation(api.budgetBank.choose, { id, picks: [{ id: "chk", accountId: f.accountId }, { id: "card", accountId: f.accountId }] })).rejects.toThrow(/different account/);
    await w.heston.mutation(api.budgetBank.choose, { id, picks: [{ id: "chk", accountId: f.accountId }, { id: "card", accountId: null }] });
    await settle(w);
    expect((await list(w)).map((x: any) => x[1])).toEqual([-900, -2000, -500]);
    [b] = (await banks(w)).banks;
    expect([b.ask, b.waiting, (await w.heston.query(api.budget.setup, {})).accounts.map((a: any) => [a.name, a.last4])]).toEqual([false, [], [["Checking", "0000"], ["Plaid Credit Card", "3333"]]]);
    // An account added at the bank later that could be one here is asked about too, and what it holds waits for the answer.
    await file(w, "Savings", "savings", [{ day: "2026-06-10", cents: 100, text: "Interest" }]);
    p.accounts.push({ account_id: "sav", name: "Plaid Saving", mask: "1111", type: "depository", subtype: "savings", balances: { current: 200, iso_currency_code: "USD" } });
    p.log.push({ added: [tx("i", "2026-06-10", -1, "INTEREST", { account_id: "sav" })] });
    await check(w, id);
    [b] = (await banks(w)).banks;
    expect([b.ask, b.busy, b.waiting[0].name, (await list(w)).length]).toEqual([true, false, "Plaid Saving", 4]);
    await w.heston.mutation(api.budgetBank.choose, { id, picks: [{ id: "sav", accountId: null }] });
    await settle(w);
    expect((await list(w)).length).toBe(5); // a new account, as the owner said
  });

  test("security review M1, M2: the login limit counts links still open; a mistyped PLAID_ENV pauses real banks and never drops their key", async () => {
    const p = stand(), w = await world();
    await real(w, 1);
    await start(w);
    await expect(start(w)).rejects.toThrow(/started connecting/);
    await settle(w);
    const [b] = (await banks(w)).banks, { internal } = await import("../convex/_generated/api");
    process.env.PLAID_ENV = "Production";
    await w.t.action(internal.budgetBank.pullAll, {});
    await settle(w);
    expect((await banks(w)).banks[0].status).toBe("ok");
    await expect(w.heston.action(api.budgetBank.disconnect, { id: b._id, lines: "keep" })).rejects.toThrow(/switched off/);
    expect(p.live.size).toBe(1);
    process.env.PLAID_ENV = "production";
    // The calendars' key changing doesn't matter to it.
    process.env.CALENDAR_SECRET_KEY = "another-calendar-secret-key-0123456789abc";
    expect(await w.heston.action(api.budgetBank.disconnect, { id: b._id, lines: "keep" })).toBeNull();
    expect(p.live.size).toBe(0);
  });

  test("security review M3: a bank whose access ended, connected again without disconnecting: the new one takes its place", async () => {
    const p = stand(), w = await world();
    p.log.push({ added: [tx("a", "2026-06-01", 54.99, "ADOBE")] });
    const { id } = await connect(w);
    p.live.clear();
    await check(w, id);
    expect((await banks(w)).banks[0].status).toBe("gone");
    p.codes.add("public-2"); p.item = "item-2"; p.log = [{ added: [tx("a2", "2026-06-01", 54.99, "ADOBE"), tx("z", "2026-06-20", 9, "ZOOM")] }];
    expect((await connect(w)).r).toBe("ok");
    expect((await banks(w)).banks.map((x: any) => x.status)).toEqual(["ok"]);
    expect([(await list(w)).length, [...p.live], (await w.heston.query(api.budget.setup, {})).accounts.length]).toEqual([2, ["access-item-2"], 2]);
  });

  test("security review M4: the file undone, then disconnected with its lines taken out: nothing is left behind", async () => {
    const p = stand(), w = await world(), f = await file(w, "Checking", "checking", [{ day: "2026-06-02", cents: -500, text: "Blue Bottle" }, { day: "2026-06-04", cents: -2000, text: "Fedex" }], "0000");
    p.log.push({ added: [tx("b", "2026-06-02", 5, "BLUE BOTTLE"), tx("fx", "2026-06-04", 20, "FEDEX")] });
    const { id } = await connect(w);
    await w.heston.mutation(api.budgetImport.undo, { id: f.importId });
    expect(await list(w)).toHaveLength(2);
    await w.heston.action(api.budgetBank.disconnect, { id, lines: "delete" });
    await settle(w);
    expect(await list(w)).toEqual([]);
  });

  test("security review L3: one transaction read by itself, a day off the file's: the same one", async () => {
    const p = stand(), w = await world();
    await file(w, "Checking", "checking", [{ day: "2026-06-02", cents: -500, text: "Blue Bottle" }, { day: "2026-06-20", cents: -2000, text: "Fedex Office" }], "0000");
    p.log.push({ added: [tx("b", "2026-06-02", 5, "BLUE BOTTLE")] });
    const { id } = await connect(w);
    p.log.push({ added: [tx("fx", "2026-06-21", 20, "FEDEX OFFICE")] });
    await check(w, id);
    expect(await list(w)).toHaveLength(2);
  });

  test("security review L1, L4: a failed read writes nothing, and reading it again leaves a file's line on its own day", async () => {
    const p = stand(), w = await world();
    await file(w, "Checking", "checking", [{ day: "2025-12-31", cents: -2000, text: "Fedex Office" }, { day: "2026-01-03", cents: -100, text: "Parking" }], "0000");
    p.log.push({ added: [tx("dec", "2025-12-30", 2, "PARKING"), tx("fx", "2026-01-02", 20, "FEDEX OFFICE"), tx("pk", "2026-01-03", 1, "PARKING"), tx("gone", "2026-01-04", 7, "MISTAKE")] }, { added: [tx("n", "2026-01-05", 3, "TOLL")] });
    const was = fetch as any; let n = 0;
    vi.stubGlobal("fetch", vi.fn(async (u: any, init: any) => String(u).endsWith("/transactions/sync") && ++n === 2 ? new Response(JSON.stringify({ error_code: "INTERNAL_SERVER_ERROR", error_type: "API_ERROR" }), { status: 500 }) : was(u, init)));
    const { id } = await connect(w), days = async () => (await w.heston.query(api.budget.transactions, { ...YEAR, from: "2025-12-01" })).rows.map((x: any) => [x.day, x.cents]);
    expect(await days()).toEqual([["2026-01-03", -100], ["2025-12-31", -2000]]);
    p.log[0].added!.pop(); // the bank dropped it between the two reads, without a word
    await check(w, id);
    expect(await days()).toEqual([["2026-01-05", -300], ["2026-01-03", -100], ["2025-12-31", -2000], ["2025-12-30", -200]]);
    await w.t.run(async (ctx) => { const b = (await ctx.db.query("moneyBanks").collect())[0]; await ctx.db.patch(b._id, { cursor: undefined }); });
    await check(w, id); // all of it again
    expect(await days()).toEqual([["2026-01-05", -300], ["2026-01-03", -100], ["2025-12-31", -2000], ["2025-12-30", -200]]);
  });

  test("second review H-1: a wrong or missing BANK_SECRET_KEY pauses real banks, and putting it right brings them back", async () => {
    const p = stand(), w = await world(), { internal } = await import("../convex/_generated/api");
    await real(w, 2);
    const { id } = await connect(w), look = async () => { await w.t.action(internal.budgetBank.pullAll, {}); await settle(w); return (await banks(w)).banks[0]; };
    for (const lock of ["another-bank-secret-key-0123456789abcdef", ""]) {
      process.env.BANK_SECRET_KEY = lock;
      expect(await look()).toMatchObject({ status: "ok" });
      await expect(w.heston.action(api.budgetBank.disconnect, { id, lines: "keep" })).rejects.toThrow(/right now/);
      if (!lock) await expect(w.heston.mutation(api.budgetBank.check, { id })).rejects.toThrow(/switched off/);
    }
    // Put right: it reads on. Ending an access while the lock is wrong waits for the right one.
    process.env.BANK_SECRET_KEY = LOCK;
    p.log.push({ added: [tx("z", "2026-06-20", 9, "ZOOM")] });
    expect(await look()).toMatchObject({ status: "ok", lastError: null });
    expect([(await list(w)).length, p.live.size]).toEqual([1, 1]);
    const [b] = await w.t.run(async (ctx) => await ctx.db.query("moneyBanks").collect());
    process.env.BANK_SECRET_KEY = "another-bank-secret-key-0123456789abcdef";
    await w.t.action(internal.budgetBank.forget, { bankId: b._id, sealed: b.sealed!, env: b.env });
    expect(p.live.size).toBe(1);
    process.env.BANK_SECRET_KEY = LOCK;
    await settle(w);
    expect(p.live.size).toBe(0);
  });

  test("second review M-1: a file's account with other digits or another kind is asked about, not doubled", async () => {
    for (const [kind, last4] of [["checking", "9999"], ["savings", undefined]] as const) {
      const p = stand(), w = await world(), f = await file(w, "Main", kind, [{ day: "2026-06-02", cents: -500, text: "Blue Bottle" }], last4);
      p.log.push({ added: [tx("b", "2026-06-02", 5, "BLUE BOTTLE")] });
      const { r, id } = await connect(w), ask = (await banks(w)).banks[0].waiting;
      expect([r, ask.map((x: any) => [x.name, x.fits.map((y: any) => y.name)])]).toEqual(["ask", [["Plaid Checking", ["Main"]], ["Plaid Credit Card", ["Main"]]]]);
      await expect(w.heston.mutation(api.budgetBank.choose, { id, picks: ask.map((x: any) => ({ id: x.id, accountId: f.accountId })) })).rejects.toThrow(/different account/);
      await w.heston.mutation(api.budgetBank.choose, { id, picks: [{ id: "chk", accountId: f.accountId }, { id: "card", accountId: null }] });
      await settle(w);
      expect(await list(w)).toHaveLength(1);
    }
  });

  test("second review M-2, L-3: an ended bank with renamed accounts, or one wanting a sign-in, connected as new: nothing twice, one connection", async () => {
    const p = stand(), w = await world();
    p.log.push({ added: [tx("a", "2026-06-01", 54.99, "ADOBE")] });
    const { id } = await connect(w), mainId = (await banks(w)).banks[0].accounts[0]._id, cardId = (await banks(w)).banks[0].accounts[1]._id;
    p.live.clear();
    await check(w, id);
    Object.assign(p.accounts[0], { name: "Everyday Checking", mask: "7777" }); Object.assign(p.accounts[1], { name: "Rewards Card", mask: "8888" });
    p.codes.add("public-2"); p.item = "item-2"; p.log = [{ added: [tx("a2", "2026-06-01", 54.99, "ADOBE")] }];
    const second = await connect(w);
    expect(second.r).toBe("ask");
    await w.heston.mutation(api.budgetBank.choose, { id: second.id, picks: [{ id: "chk", accountId: mainId }, { id: "card", accountId: cardId }] });
    await settle(w);
    expect(await list(w)).toHaveLength(1);
    p.fail = { path: "/transactions/sync", code: "ITEM_LOGIN_REQUIRED", times: 1 };
    await check(w, second.id);
    p.codes.add("public-3"); p.item = "item-3"; p.log = [{ added: [tx("a3", "2026-06-01", 54.99, "ADOBE")] }];
    expect((await connect(w)).r).toBe("ok");
    expect([(await list(w)).length, [...p.live], (await banks(w)).banks.filter((x: any) => x.status === "ok").length]).toEqual([1, ["access-item-3"], 1]);
  });

  test("second review L-2: a read that stopped part way, and a line the bank dropped before the next one: it goes", async () => {
    const p = stand(), w = await world(), { internal } = await import("../convex/_generated/api");
    const { id } = await connect(w), as = { bankId: id as never, asBusiness: w.A as never };
    vi.setSystemTime(Date.now() + 3600_000);
    const s = (await w.t.mutation(internal.budgetBank.start, as))!, row = (n: string, day: string) => ({ id: n, account: "chk", key: `bnk:${id}:${n}`, day, cents: -500, text: "SHELL" });
    await w.t.mutation(internal.budgetBank.apply, { ...as, run: s.run, accounts: [], removed: [], rows: [row("x", "2026-06-10"), row("y", "2026-06-20")] }); // then the server stops
    expect(await list(w)).toHaveLength(2);
    vi.setSystemTime(Date.now() + 3600_000);
    p.log.push({ added: [tx("y", "2026-06-20", 5, "SHELL")] });
    await check(w, id);
    expect((await list(w)).map((x: any) => x[0])).toEqual(["2026-06-20"]);
    await check(w, id);
    expect(await list(w)).toHaveLength(1);
  });

  test("second review L-4: signed in again with a question still open says so", async () => {
    stand(); const w = await world();
    await file(w, "Main", "checking", [{ day: "2026-06-02", cents: -500, text: "Blue Bottle" }]);
    const { id } = await connect(w);
    await w.t.run(async (ctx) => { await ctx.db.patch(id as never, { status: "login" } as never); });
    expect(await w.heston.action(api.budgetBank.finish, { bankId: id })).toBe("ask");
  });
});
