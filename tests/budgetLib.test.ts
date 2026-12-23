// Budget (D241): reading bank files (TB.4, TB.5), finding recurring bills, pairing and mileage, without a database.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { accountantZip, type AccountantData } from "../src/lib/budgetCsv";
import { describe, expect, test } from "vitest";
import { csvRows, looksFlipped, planImport, importKeys, readBankFile, readCents, readDay, type CsvLayout } from "../convex/lib/bankFile";
import { CATEGORIES, TAX_LINES, budgetsFor, categoriesOf, catMap, cleanPayee, feeBetween, findRecurring, guessCategory, isDay, matcher, matchesFor, mileRate, milesOf, paceOf, plainlyPaid, ruleFor, ruleWords, surePairs, taxesOf, wayOf } from "../convex/lib/money";

const csv = (text: string, name = "a.csv") => { const r = readBankFile(name, text); if (!r.ok || r.format !== "csv") throw new Error(JSON.stringify(r)); return r.layout; };
const rows = (l: CsvLayout, flip = false) => csvRows(l, flip).rows.map((r) => [r.day, r.cents, r.text]);

describe("bank files", () => {
  test("amounts and dates as banks write them; anything unclear is refused, not guessed", () => {
    expect(["1,234.56", "-12", "(12.00)", "12.00-", "$5", "-$5.10", "$-5.10", "+5.5", "12.00 DR", "12.00 CR", "−3.00", "US$ 7.00", ".99", "1234567.8900"].map(readCents)).toEqual([123456, -1200, -1200, -1200, 500, -510, -510, 550, -1200, 1200, -300, 700, 99, 123456789]);
    expect(["", "abc", "1.234,56", "1,23.00", "12.345", "1 2", "--5", "$", "NaN", "1e5", "99999999999999999999"].map(readCents)).toEqual(Array(11).fill(null).map((_, i) => (i === 6 ? null : null)));
    expect(["2026-06-12", "6/12/2026", "06/12/26", "20260612", "Jun 12, 2026", "12 Jun 2026", "2026-06-12T00:00:00", "6/12/2026 10:04"].map((d) => readDay(d))).toEqual(Array(8).fill("2026-06-12"));
    expect(readDay("12/06/2026", true)).toBe("2026-06-12");
    expect(["13/13/2026", "2/30/2026", "June", "", "6/12"].map((d) => readDay(d))).toEqual([null, null, null, null, null]);
    expect(isDay("2026-02-29")).toBe(false);
  });

  test("CSV: Chase, a card that writes spending above zero, debit and credit columns, no header at all, a few lines on top", () => {
    expect(rows(csv('Transaction Date,Post Date,Description,Category,Type,Amount,Memo\r\n06/12/2026,06/13/2026,"JOE\'S, INC",Food,Sale,-5.50,\r\n06/14/2026,06/14/2026,Payment Thank You,,Payment,100.00,\r\n'))).toEqual([["2026-06-12", -550, "JOE'S, INC"], ["2026-06-14", 10000, "Payment Thank You"]]);
    const amex = csv("Date,Description,Amount\n06/12/2026,ADOBE,59.99\n06/13/2026,UBER,12.00\n06/14/2026,AUTOPAY,-71.99\n");
    expect(looksFlipped(amex, "card")).toBe(true); expect(looksFlipped(amex, "checking")).toBe(false);
    expect(rows(amex, true)).toEqual([["2026-06-12", -5999, "ADOBE"], ["2026-06-13", -1200, "UBER"], ["2026-06-14", 7199, "AUTOPAY"]]);
    expect(rows(csv("Date,Payee,Debit,Credit,Balance\n6/1/26,Rent,\"1,200.00\",,50\n6/2/26,Client,,300.00,350\n"))).toEqual([["2026-06-01", -120000, "Rent"], ["2026-06-02", 30000, "Client"]]);
    expect(rows(csv('"06/12/2026","-25.00","*","","PURCHASE AUTHORIZED ON 06/11 SHELL"\n"06/13/2026","500.00","*","","DEPOSIT"\n'))).toEqual([["2026-06-12", -2500, "PURCHASE AUTHORIZED ON 06/11 SHELL"], ["2026-06-13", 50000, "DEPOSIT"]]);
    expect(rows(csv("Account: ****1234\nDownloaded,6/30/2026\n\nDate;Description;Amount\n2026-06-12;Tape;-3.00\n".replace(/;/g, ",")))).toEqual([["2026-06-12", -300, "Tape"]]);
    // No signs, a type that says which way. And a pending line waits until it posts.
    expect(rows(csv("Date,Description,Amount,Transaction Type,Status\n6/12/2026,Tape,3.00,debit,Posted\n6/13/2026,Client,9.00,credit,Posted\n6/14/2026,Hotel,99.00,debit,Pending\n"))).toEqual([["2026-06-12", -300, "Tape"], ["2026-06-13", 900, "Client"]]);
    expect(rows(csv("Date;Description;Amount\n2026-06-12;Tape;-3.00\n"))).toEqual([["2026-06-12", -300, "Tape"]]);
    expect(rows(csv("Date,Description,Amount\n25/12/2025,Gift,-3.00\n06/01/2026,Tape,-1.00\n"))).toEqual([["2025-12-25", -300, "Gift"], ["2026-01-06", -100, "Tape"]]);
    const odd = csvRows(csv("Date,Description,Amount\n6/12/2026,Tape,-3.00\n6/13/2026,Tape,oops\n6/14/2026,Tape,-3.00\nTotal,,\n"), false);
    expect(odd.rows).toHaveLength(2); expect(odd.bad).toEqual([{ line: 3, why: "no amount" }, { line: 5, why: "no date or amount" }]);
  });

  const ofx = (body: string, head = "OFXHEADER:100\nDATA:OFXSGML\n\n") => `${head}<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD<BANKACCTFROM><BANKID>1<ACCTID>000012345678<ACCTTYPE>CHECKING</BANKACCTFROM><BANKTRANLIST>${body}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
  test("QFX and OFX, with and without closing tags; only the last four digits of the account are kept", () => {
    const old = readBankFile("a.qfx", ofx("<STMTTRN>\n<TRNTYPE>DEBIT\n<DTPOSTED>20260612120000[-6:CST]\n<TRNAMT>-5.50\n<FITID>A1\n<NAME>JOE&amp;S\n<MEMO>COFFEE\n</STMTTRN>\n<STMTTRN>\n<TRNTYPE>CHECK\n<DTPOSTED>20260613\n<TRNAMT>-20.00\n<FITID>A2\n<CHECKNUM>1001\n<STMTTRN><DTPOSTED>20260614<TRNAMT>7<FITID>A2<NAME>X</STMTTRN>"));
    expect(old).toMatchObject({ ok: true, format: "ofx", accounts: [{ kind: "checking", last4: "5678", bad: [], rows: [{ day: "2026-06-12", cents: -550, text: "JOE&S COFFEE", fit: "A1" }, { day: "2026-06-13", cents: -2000, text: "Check 1001", fit: "A2" }, { day: "2026-06-14", cents: 700, text: "X" }] }] });
    expect(JSON.stringify(old)).not.toContain("12345678");
    const xml = readBankFile("a.ofx", '<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><CCACCTFROM><ACCTID>4111111111111111</ACCTID></CCACCTFROM><BANKTRANLIST><STMTTRN><DTPOSTED>20260612</DTPOSTED><TRNAMT>-5.50</TRNAMT><FITID>Z</FITID><NAME>SHOP</NAME></STMTTRN></BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>');
    expect(xml).toMatchObject({ ok: true, accounts: [{ kind: "card", last4: "1111", rows: [{ cents: -550, text: "SHOP" }] }] });
  });

  test("TB.5 what isn't a bank file says so in words, and never throws", () => {
    const no = (text: string, name = "a.csv") => { const r = readBankFile(name, text); expect(r.ok).toBe(false); return (r as { error: string }).error; };
    expect(no("")).toMatch(/empty/); expect(no("%PDF-1.7 ...")).toMatch(/PDF/); expect(no("PK\u0003\u0004stuff", "a.xlsx")).toMatch(/Excel/); expect(no("<!doctype html><p>Sign in")).toMatch(/isn't a bank file/); expect(no('{"a":1}')).toMatch(/isn't a bank file/);
    expect(no("!Type:Bank\nD6/12")).toMatch(/QIF/); expect(no("hello there\nnothing here")).toMatch(/can't find a date/); expect(no("Name,Email,Phone\nA,b@c.d,1\n")).toMatch(/can't find a date/);
    expect(no('Date,Description,Amount\n6/12/2026,"Tape,-3.00\n6/13/2026,More,-4.00\n')).toMatch(/cut off/); expect(no("Date,Description,Amount\n")).toMatch(/no transactions/); expect(no("<OFX></OFX>")).toMatch(/no account/); expect(no(ofx(""))).toMatch(/no transactions/);
    expect(no("\u0000\u0001\u0002binary")).toMatch(/isn't a bank file/);
    let s = 7; const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const bits = ["Date", "Amount", "Description", ",", ",", "\n", '"', ";", "6/12/2026", "-5.00", "<OFX>", "<STMTTRN>", "<STMTRS>", "<TRNAMT>", "&#99999999;", "x"];
    for (let i = 0; i < 2000; i++) { const t = Array.from({ length: 30 }, () => bits[Math.floor(rnd() * bits.length)]).join(""); const r = readBankFile("x", t); if (r.ok && r.format === "csv") csvRows(r.layout, i % 2 === 0); }
  });

  test("a huge file is read in good time", () => {
    const big = `Date,Description,Amount\n${Array.from({ length: 60_000 }, (_, i) => `6/${(i % 28) + 1}/2026,"SHOP ${i}, TULSA",-${i % 90}.10`).join("\n")}`, at = Date.now();
    expect(csvRows(csv(big), false).rows).toHaveLength(60_000);
    expect(Date.now() - at).toBeLessThan(4000);
  });

  test("the bank's words changed for the same day and amount: the same line. Two new ones the same day: both new", () => {
    const have = [{ id: "1", day: "2026-06-10", cents: -550, key: importKeys([{ day: "2026-06-10", cents: -550, text: "JOES" }])[0], hand: false }];
    expect(planImport([{ day: "2026-06-10", cents: -550, text: "Joe's Coffee" }], have)).toMatchObject({ add: [], dup: [0], fill: [], ask: [] });
    expect(planImport([{ day: "2026-06-10", cents: -550, text: "JOES" }, { day: "2026-06-10", cents: -550, text: "Tape" }], have)).toMatchObject({ add: [1], dup: [0], fill: [], ask: [] });
    expect(planImport([{ day: "2026-06-11", cents: -550, text: "JOES" }], have)).toMatchObject({ add: [0], dup: [], fill: [], ask: [] }); // the next day's coffee
  });
  test("review M2, M3: another kind of file that doesn't cover the day can't say it's the same line; a typed one needs a word in common", () => {
    const csvLine = { id: "1", day: "2026-06-10", cents: -550, key: "csv:x#1", hand: false }, q = (day: string, fit: string) => ({ day, cents: -550, text: "Joe's", fit });
    expect(planImport([q("2026-06-11", "1"), q("2026-06-20", "2")], [csvLine])).toMatchObject({ add: [0, 1], dup: [], fill: [], ask: [{ row: 0, id: "1" }] });
    expect(planImport([q("2026-06-09", "0"), q("2026-06-20", "2")], [csvLine])).toMatchObject({ add: [1], dup: [0], fill: [], ask: [] }); // this file covers the 10th
    const typed = (day: string, cents: number, text: string) => ({ id: "t", day, cents, text, hand: true });
    expect(planImport([{ day: "2026-06-09", cents: -2000, text: "SHELL OIL" }], [typed("2026-06-05", -2000, "Cash tip")])).toMatchObject({ add: [0], fill: [], ask: [{ row: 0, id: "t" }] });
    expect(planImport([{ day: "2026-06-09", cents: -2000, text: "SHELL OIL" }], [typed("2026-06-05", -2000, "Shell")])).toMatchObject({ add: [], fill: [{ row: 0, id: "t" }], ask: [] });
    expect(planImport([{ day: "2026-06-29", cents: -120000, text: "CHECK 1042" }], [typed("2026-06-01", -120000, "Studio rent")])).toMatchObject({ add: [0], ask: [{ row: 0, id: "t" }] });
    expect(planImport([{ day: "2026-07-09", cents: -120000, text: "CHECK 1042" }], [typed("2026-06-01", -120000, "Studio rent")]).ask).toEqual([]);
    // Second review M1: each month's check goes with that month's rent, whichever comes first in the file.
    const rents = [{ ...typed("2026-06-01", -120000, "Rent"), id: "june" }, { ...typed("2026-07-01", -120000, "Rent"), id: "july" }], checks = [{ day: "2026-06-22", cents: -120000, text: "CHECK 1" }, { day: "2026-07-08", cents: -120000, text: "CHECK 2" }];
    expect(planImport(checks, rents).ask).toEqual([{ row: 0, id: "june" }, { row: 1, id: "july" }]);
    expect(planImport([...checks].reverse(), rents).ask).toEqual([{ row: 0, id: "july" }, { row: 1, id: "june" }]);
    // L2: the town isn't a word in common.
    expect(planImport([{ day: "2026-06-09", cents: -2000, text: "SHELL OIL TULSA OK" }], [typed("2026-06-08", -2000, "Lunch in Tulsa")])).toMatchObject({ fill: [], ask: [{ row: 0, id: "t" }] });
  });
});

describe("sums", () => {
  test("every category has a real tax line, or none; a business's changes keep the rest", () => {
    for (const c of CATEGORIES) { if (c.group === "neutral") expect(c.line).toBeNull(); else expect(TAX_LINES.map((l) => l.line)).toContain(c.line); }
    expect(new Set(CATEGORIES.map((c) => c.key)).size).toBe(CATEGORIES.length);
    const mine = catMap(categoriesOf([{ key: "meals", name: "Food" }, { key: "own_1", name: "Props", group: "expense", line: "22" }, { key: "own_2" }]));
    expect(mine.get("meals")).toMatchObject({ name: "Food", line: "24b", pct: 50 }); expect(mine.get("own_1")).toMatchObject({ pct: 100, custom: true }); expect(mine.has("own_2")).toBe(false);
  });
  test("a loss sets nothing aside; a rate that isn't out yet is marked; a year before the table has none", () => {
    const t = taxesOf([{ day: "2026-01-01", cents: -100, category: "software" }], [], CATEGORIES, { year: 2026, car: "miles", setAsidePct: 25, taxPaidCents: 0 });
    expect([t.netCents, t.setAsideCents, t.setAsideLeftCents]).toEqual([-100, 0, 0]);
    expect(mileRate("2027-02-01")).toEqual({ rate: 760, from: "2027-01-01", final: false }); expect(mileRate("2025-12-31")!.rate).toBe(700); expect(mileRate("2021-05-01")).toBeNull();
    expect(milesOf([{ day: "2021-05-01", miles10: 50 }, { day: "2024-05-01", miles10: 100 }])).toMatchObject({ miles10: 150, noRate10: 50, cents: 670 });
  });
  test("pace: over, close, fast for the day of the month, fine", () => {
    expect([paceOf(101, 100, "2026-06", "2026-06-15"), paceOf(85, 100, "2026-06", "2026-06-29"), paceOf(70, 100, "2026-06", "2026-06-15"), paceOf(60, 100, "2026-06", "2026-06-15"), paceOf(9, 100, "2026-06", "2026-06-01"), paceOf(95, 100, "2026-06", "2026-07-02")]).toEqual(["over", "close", "fast", "ok", "ok", "ok"]);
    expect([...budgetsFor([{ category: "a", from: "2026-03", cents: 5 }, { category: "a", from: "2026-01", cents: 4 }, { category: "a", from: "2026-05", cents: 0 }], "2026-04")]).toEqual([["a", 5]]);
  });
  test("a bank's words made readable, a first guess, and the longest rule", () => {
    expect(["SQ *JOES COFFEE 8829 TULSA OK", "DEBIT CARD PURCHASE 06/12 ADOBE *CREATIVE CLOUD", "AMZN MKTP US*2K4LX", "Zelle to Jordan", "TST* BARONS GRILL", "PAYPAL *FRAMEIO", "SHELL OIL 5744 BROKEN ARROW OK"].map(cleanPayee)).toEqual(["Joes Coffee", "Adobe Creative Cloud", "Amzn Mktp Us", "Zelle to Jordan", "Barons Grill", "Frameio", "Shell Oil"]);
    expect([guessCategory("ADOBE *CC", -100), guessCategory("SHELL OIL", -100), guessCategory("STRIPE TRANSFER", 100), guessCategory("AUTOPAY", 100), guessCategory("ADOBE refund", 100), guessCategory("Joe Smith", -100), guessCategory("Interest paid", 5)]).toEqual(["software", "car", null, "transfer", null, null, "other_income"]);
    expect(ruleFor("ADOBE *STOCK 1", [{ match: "adobe", category: "a" }, { match: "adobe *stock", category: "b" }])!.category).toBe("b");
    // two letters have to be a word of their own; the words a new rule gets are the ones the bank really writes
    expect(["QT 421 TULSA OK", "BOUTQTX", "SHOP*QT"].map((t) => !!ruleFor(t, [{ match: "qt", category: "car" }]))).toEqual([true, false, true]);
    expect([ruleWords("ADOBE *CREATIVE CLOUD 408", "Adobe Creative Cloud"), ruleWords("STATE FARM  INSURANCE 800", "State Farm Insurance"), ruleWords("QT 421 TULSA OK", "QT"), ruleWords("CHECK 1042", "The gaffer")]).toEqual(["adobe", "state farm insurance", "qt", null]);
    expect(cleanPayee("IRS USATAXPYMT")).toBe("IRS Usataxpymt");
    // Plaid's made-up bank, Dec 22: a name of nothing but marks, stars in the middle, and no first guess for an airline
    expect(["CREDIT CARD 3333 PAYMENT *//", "United Airlines **** REFUND ****"].map(cleanPayee)).toEqual(["Credit Card 3333 Payment", "United Airlines REFUND"]);
    expect(["United Airlines", "UNITED AIR 0162", "McDonalds", "McDonald's"].map((t) => guessCategory(t, -100))).toEqual(["travel", "travel", "meals", "meals"]);
  });
  test("pairing: fees within reason, runs of payments behind a Stripe deposit, and nothing sure when two could fit", () => {
    expect([feeBetween(97070, [100000]), feeBetween(-31500, [-30000]), feeBetween(100001, [100000]), feeBetween(50000, [100000]), feeBetween(-100, [100]), feeBetween(100, [])]).toEqual([2930, 1500, null, null, null, null]);
    const live = [{ key: "a", day: "2026-06-01", cents: 100000, stripe: true }, { key: "b", day: "2026-06-02", cents: 50000, stripe: true }, { key: "c", day: "2026-06-02", cents: 50000 }];
    expect(matchesFor({ day: "2026-06-04", cents: 145590, text: "STRIPE TRANSFER" }, live)[0]).toEqual({ keys: ["a", "b"], feeCents: 4410, exact: false });
    expect(matchesFor({ day: "2026-06-04", cents: 145590, text: "DEPOSIT" }, live)).toEqual([]);
    expect(matchesFor({ day: "2026-06-18", cents: 100000, text: "" }, live)).toHaveLength(1); // a check deposited late
    expect(matchesFor({ day: "2026-06-24", cents: 100000, text: "" }, live)).toEqual([]); // too late to be it
    const find = matcher(live), l = (id: string, day: string, cents: number, plain = true) => ({ id, day, cents, text: "", plain });
    expect(surePairs([l("1", "2026-06-03", 100000), l("2", "2026-06-03", 50000)], find)).toEqual(new Map([["1", "a"]]));
    expect(surePairs([l("1", "2026-06-03", 100000), l("2", "2026-06-04", 100000)], find)).toEqual(new Map());
    // One of the two doesn't read as a payment: it still could be, so the other isn't sure either.
    expect(surePairs([l("1", "2026-06-03", 100000), l("2", "2026-06-04", 100000, false)], find)).toEqual(new Map());
    expect(surePairs([l("1", "2026-06-03", 100000, false)], find)).toEqual(new Map());
    // Said not to be this one: not asked again.
    expect(matchesFor({ day: "2026-06-03", cents: 100000, text: "" }, live, new Set(["a"]))).toEqual([]);
  });
  test("review M1: what reads as a payment, and what doesn't", () => {
    const p = (text: string, cents: number, kind = "checking", ruled: string | null = null) => plainlyPaid({ day: "2026-06-03", cents, text }, kind, ruled);
    expect([p("ZELLE TO JORDAN", -30000), p("CHECK 1042", -30000), p("ACH DEBIT JORDAN ELLIS", -30000), p("MOBILE DEPOSIT", 50000), p("ZELLE FROM HARBOR", 50000, "checking", "client_income")]).toEqual([true, true, true, true, true]);
    expect([p("ADORAMA CAMERA", -30000), p("BOBS CAMERAS", -30000), p("CHECK CARD PURCHASE BOBS", -30000), p("ZELLE TO JORDAN", -30000, "card"), p("ZELLE TO JORDAN", -30000, "checking", "rent"), p("INTEREST PAYMENT", 500), p("STRIPE TRANSFER", 50000), p("ONLINE TRANSFER TO SAVINGS", -30000), p("TRANSFER FROM SAVINGS", 30000)]).toEqual(Array(9).fill(false));
  });
  test("review M4: a refund is paired against what the bank saw, alone or inside a Stripe deposit", () => {
    // $1,000 paid Jun 1, $200 of it refunded Jun 3; $500 paid Jun 2. The bank: 970.70 for the first, or one deposit of
    // 1,000 + 500 - 200 less 29.30 + 14.80 = 1,255.90 for all three.
    const live = [{ key: "a", day: "2026-06-01", cents: 80000, bankCents: 100000, stripe: true }, { key: "b", day: "2026-06-02", cents: 50000, stripe: true }, { key: "a:back", day: "2026-06-03", cents: 0, bankCents: -20000, stripe: true }];
    expect(matchesFor({ day: "2026-06-03", cents: 97070, text: "STRIPE" }, live)[0]).toEqual({ keys: ["a"], feeCents: 2930, exact: false });
    expect(matchesFor({ day: "2026-06-05", cents: 125590, text: "STRIPE" }, live)[0]).toEqual({ keys: ["a", "b", "a:back"], feeCents: 4410, exact: false });
    expect(matchesFor({ day: "2026-06-05", cents: -20000, text: "STRIPE" }, live)[0]).toEqual({ keys: ["a:back"], feeCents: 0, exact: true });
    expect([feeBetween(125590, [100000, 50000, -20000]), feeBetween(-20000, [-20000]), feeBetween(-15175, [5000, -20000]), feeBetween(100, [-100])]).toEqual([4410, 0, 175, null]);
    // 50.00 paid less 200.00 sent back, less 1.75: Stripe takes 151.75.
    expect(matchesFor({ day: "2026-06-05", cents: -15175, text: "STRIPE" }, [{ key: "p", day: "2026-06-03", cents: 5000, stripe: true }, { key: "r", day: "2026-06-04", cents: 0, bankCents: -20000, stripe: true }])[0]).toEqual({ keys: ["p", "r"], feeCents: 175, exact: false });
  });
  test("review L6: a year of a busy business is matched in a blink", () => {
    const d = (i: number) => new Date(Date.UTC(2026, 0, 1 + (i % 365))).toISOString().slice(0, 10), live = Array.from({ length: 1000 }, (_, i) => ({ key: `k${i}`, day: d(i), cents: 100000 + i, stripe: true }));
    const at = performance.now(), find = matcher(live);
    for (let i = 0; i < 6000; i++) find({ day: d(i), cents: i % 2 ? 100000 + (i % 1000) : -i, text: i % 20 ? "SHOP" : "STRIPE" });
    expect(performance.now() - at).toBeLessThan(400);
  });
  test("review M5: the tax lines as each year's form numbers them", () => {
    const t = (year: number) => taxesOf([{ day: `${year}-02-01`, cents: -100, category: "interest" }, { day: `${year}-02-01`, cents: -100, category: "software" }], [], CATEGORIES, { year, car: "miles", setAsidePct: 25, taxPaidCents: 0 }).deductions.map((l) => l.line);
    expect([t(2026), t(2025), t(2024), t(2022)]).toEqual([["16c", "27b"], ["16b", "27b"], ["16b", "27a"], ["16b", "27a"]]);
  });
  test("review M8, M9, M10: income counts whole; a rule works one way; guesses that hide a cost aren't made", () => {
    expect(catMap(categoriesOf([{ key: "own_1", name: "Rentals", group: "income", line: "6", pct: 50 }])).get("own_1")!.pct).toBe(100);
    const venmo = [{ match: "venmo", category: "contractors", ...wayOf(catMap(CATEGORIES).get("contractors")) }];
    expect([!!ruleFor("VENMO PAYMENT", venmo, -80000), !!ruleFor("VENMO CASHOUT", venmo, 80000)]).toEqual([true, false]);
    expect([["UBER *EATS", -100], ["UBER TRIP", -100], ["OKLAHOMA NATURAL GAS AUTOPAY", -100], ["GUSTO AUTOMATIC PAYMENT", -100], ["STRIPE FEE", -100], ["COX AUTOPAY 12", -100], ["AUTOPAY THANK YOU", 100], ["CHASE CREDIT CRD AUTOPAY", -100], ["GEICO AUTO", -100]].map(([t, c]) => guessCategory(t as string, c as number))).toEqual(["meals", "travel", "utilities", "wages", "fees", null, "transfer", "transfer", "car"]);
  });
  test("recurring: monthly, yearly and weekly bills with their next day; groceries and one-offs aren't", () => {
    const m = (payee: string, days: string[], cents: number | number[]) => days.map((day, i) => ({ day, cents: -(Array.isArray(cents) ? cents[i] : cents), payee, category: "software" }));
    const all = [...m("Adobe 8812", ["2026-08-31"], 5999), ...m("Adobe", ["2026-09-30", "2026-10-31", "2026-11-30"], [5999, 5999, 6499]), ...m("Domain", ["2024-12-28", "2025-12-28"], 1200), ...m("Gym", ["2026-01-02", "2026-02-02", "2026-03-02"], 3000),
      ...m("Reasors", ["2026-11-01", "2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29"], [3000, 11000, 4500, 21000, 900]), ...m("Lens", ["2026-05-05"], 200000), ...m("Payroll", ["2026-11-06", "2026-11-13", "2026-11-20", "2026-11-27"], 50000)];
    expect(findRecurring(all, "2026-12-01").map((r) => [r.payee, r.often, r.lastCents, r.nextDay, r.yearCents, r.changedFrom, r.ended])).toEqual([
      ["Payroll", "week", 50000, "2026-12-04", 2600000, null, false], ["Domain", "year", 1200, "2026-12-28", 1200, null, false], ["Adobe", "month", 6499, "2026-12-30", 77988, 5999, false], ["Gym", "month", 3000, "2026-04-02", 36000, null, true]]);
  });
});

describe("the accountant's file", () => {
  test("three CSVs: the year by line, every transaction, the miles; nothing a spreadsheet would run", () => {
    const line = (line: string, name: string, cents: number, spentCents = cents) => ({ line, name, cents, spentCents, parts: [{ key: "k", name: "Meals, clients", cents, spentCents, note: "50% written off" }] });
    const d: AccountantData = { year: 2026, setAsidePct: 25, car: "miles", mileRows: [{ from: "2026-07-01", rate: 760, final: true, miles10: 1000, cents: 7600 }], trips: [{ day: "2026-08-01", miles: 100, purpose: "+shoot", from: null, to: "OKC", rate: 0.76 }],
      taxes: { income: [line("1", "Gross receipts", 500000)], deductions: [line("24b", "Deductible meals", 2500, 5000)], incomeCents: 500000, deductionCents: 2500, netCents: 497500, taxPaidCents: 0, setAsideCents: 124375, setAsideLeftCents: 124375 },
      lines: [{ day: "2026-08-01", payee: "=HYPERLINK(1)", detail: null, cents: -5000, category: "Meals", taxLine: "24b Deductible meals", counts: "Yes", feeCents: 0, feeLine: null, account: "Card", project: null, receipts: 1 }] };
    const z = accountantZip(d, "Harbor & Co."), files = Object.fromEntries(Object.entries(unzipSync(z.bytes)).map(([k, v]) => [k, strFromU8(v)]));
    expect(z.name).toBe("harbor-co-2026-taxes.zip");
    expect(Object.keys(files).sort()).toEqual(["2026-mileage.csv", "2026-schedule-c-summary.csv", "2026-transactions.csv"]);
    expect(files["2026-transactions.csv"]).toContain("2026-08-01,'=HYPERLINK(1),,-50,Meals,24b Deductible meals,Yes,,,Card,,1");
    expect(files["2026-schedule-c-summary.csv"]).toContain("Line 24b,Deductible meals,50,25,");
    expect(files["2026-schedule-c-summary.csv"]).toContain(",Profit,,4975");
    expect(files["2026-mileage.csv"]).toContain("2026-08-01,100,'+shoot,,OKC,0.76");
  });
});

test("Budget names the table in every read, change and delete by id: without it one line costs about 20 ms of the 1 second a step has", () => {
  for (const f of ["budget.ts", "budgetBank.ts", "budgetImport.ts", "budgetTax.ts"]) {
    const code = readFileSync(join(__dirname, "..", "convex", f), "utf8");
    expect([f, code.match(/\bdb\.(get|patch|replace|delete)\((?!")[^,)]*/g)]).toEqual([f, null]);
  }
});
