// MT2 (Dec 22), the rest of T2.1 and T2.2 (tests/mt2Scale.test.ts has the pages): at 50 businesses of 2,000 records,
//   every change and action the owner, a client and a vendor can make stays inside Convex's limits for one call, with
//   what it sets going in the background, and reads no more than it does with one business
//   T2.5  every timed job (convex/crons.ts) finishes inside the limits and reaches every business
import { readFileSync } from "node:fs";
import { beforeAll, expect, test, vi } from "vitest";
import { bigWorld, caller, over, type BigDb } from "./helpers/bigWorld";
import { apart, big, busySeed, functions, home, logins, makeSeed, mixed, realArgs } from "./helpers/busyWorld";

/** For the timed jobs: something due today in every business. */
const NOW = Date.UTC(2026, 11, 22, 18), DAY = 86_400_000, day = (n: number) => new Date(NOW + n * DAY).toISOString().slice(0, 10);
const due = (table: string, i: number): object => ({ ...mixed(table, i), ...({
  fileRequests: { status: "open", due: day(1), remind: true, remindedAt: undefined, files: [], createdAt: NOW - 5 * DAY },
  footageStorage: { status: ["offered", "paid", "kept"][i % 3], keepUntil: day(-1), paidUntil: day(10) },
  deliveries: { state: "published", keptUntil: day(i % 2 ? 5 : -1) },
  deliveryAssets: { published: true },
  shoots: { date: day(2), status: "scheduled" },
  calls: { status: "lapsed", updatedAt: NOW - 30 * DAY },
  tasks: { remindAt: NOW - 60_000, reminders: [{ id: "r", day: day(0), time: "11:59", at: NOW - 60_000 }] },
  invoices: { status: "open", dueDate: day(-3), sentAt: NOW - 30 * DAY, amountRemainingCents: 100, payToken: `pay${i}`, stripe: { accountId: "acct_x", customerId: "cus_x", livemode: false } },
  vendorInvoices: { status: "approved", payout: { mode: "test", status: "processing", id: "po", at: NOW - DAY } },
  versions: { status: "ready", storageCheckedAt: undefined },
  subscriptions: { status: "active", periodEnd: NOW + 6.5 * DAY },
  auditLog: { at: 0 }, bellItems: { at: 0 },
} as Record<string, object>)[table] });

let db: BigDb, alone: BigDb;
beforeAll(async () => {
  await makeSeed();
  ({ db } = bigWorld(busySeed(), home, 50, big, mixed));
  alone = bigWorld(busySeed(), home, 1, big, mixed).db;
});

test("T2.1 and T2.2: every change and action, and what each sets going", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const args = realArgs();
  const tooMuch: string[] = [], grew: string[] = [];
  let ran = 0, worked = 0;
  for (const { name, key, kind } of await functions()) {
    if (kind === "query") continue;
    for (const who of ["owner", "client", "vendor"]) {
      const go = async (d: BigDb) => {
        const c = caller(d, logins()[who]);
        let ok = true;
        await d.trying(async () => {
          await c.run(name, args[key] ?? {}).catch(() => { ok = false; });
          // What it left to run afterwards, on what it wrote (one step on; nothing outside answers here).
          const later = caller(d, null);
          for (const j of c.jobs.slice(0, 5)) await later.run(j.name, j.args).catch(() => {});
          c.notes.push(...later.notes);
        });
        return { notes: c.notes, ok };
      };
      const r = await go(db), one = await go(alone);
      for (const n of r.notes) if (over(n.reads).length) tooMuch.push(`${n.name} (${name} as ${who}): ${over(n.reads).join(", ")}`);
      // Not the bytes: a token made up on the spot isn't always the same length.
      const asks = (x: typeof r) => JSON.stringify(x.notes.map((n) => [n.name, n.reads.documentsRead, n.reads.ranges, n.reads.documentsWritten]));
      if (asks(r) !== asks(one)) grew.push(`${name} as ${who}: alone | beside 49: ${apart(asks(one), asks(r))}`);
      ran++; if (r.ok) worked++;
    }
  }
  vi.useRealTimers();
  expect(tooMuch).toEqual([]);
  expect(grew).toEqual([]);
  expect(worked).toBeGreaterThan(350); // the rest are refused (another's work, or a service that isn't connected here)
  expect(ran).toBeGreaterThan(1500);
}, 300_000);

/** Every business with something due, and the jobs that are run by the clock. */
function dueWorld(businesses: number, size: typeof big) {
  Object.assign(process.env, { STRIPE_PAYOUTS_KEY: "sk_test_x", STRIPE_PLATFORM_KEY: "sk_test_x", GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "x" });
  const from = busySeed();
  Object.assign(from.businesses[0], { reminders: { on: true, beforeDays: 3, afterDays: 1, everyDays: 7, stopAfter: 3 }, stripe: { accountId: "acct_x", status: "connected", livemode: false } });
  from.dropbox = [{ _id: "dbx;dropbox", _creationTime: 1, businessId: home, accountId: "a", refreshToken: "r", cursor: "c", idsAt: 1, connectedAt: 1 }];
  return bigWorld(from, home, businesses, size, due);
}
const timed = () => [...readFileSync("convex/crons.ts", "utf8").matchAll(/internal\.(\w+)\.(\w+)/g)].map((m) => `${m[1]}:${m[2]}`);

test("T2.5: every timed job, with something due in every business", async () => {
  const { db, ids } = dueWorld(50, big);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const names = timed();
  expect(names.length).toBeGreaterThan(20);
  const tooMuch: string[] = [], failed: string[] = [];
  const times: Record<string, number> = {};
  for (const name of names) {
    const c = caller(db, null);
    await db.trying(async () => {
      await c.run(name, {}).catch((e) => failed.push(`${name}: ${(e as Error).message}`));
      const later = caller(db, null);
      for (const j of c.jobs.slice(0, 200)) await later.run(j.name, j.args).catch(() => {});
      c.notes.push(...later.notes);
    });
    for (const n of c.notes) {
      times[n.name] = (times[n.name] ?? 0) + 1;
      if (over(n.reads).length) tooMuch.push(`${n.name} (${name}): ${over(n.reads).join(", ")}`);
    }
  }
  vi.useRealTimers();
  expect(failed).toEqual([]);
  expect([...new Set(tooMuch)]).toEqual([]);
  // Each business's part ran once for each of them, and what was due in them all was done.
  expect(ids.length).toBe(50);
  for (const name of ["library:versionsForStorage", "invoiceReminders:runOne", "subscriptions:upcomingDue", "fileRequests:expireUploads", "fileRequests:dueTomorrow", "footage:due", "delivery:runOne", "vendorPayouts:inFlight", "callSheets:weatherDue", "calls:lapsedDue", "dropbox:patchConnection", "calendarSync:lock"])
    expect(`${name} ran ${times[name]} times`).toBe(`${name} ran 50 times`);
  const all = 100 + 49 * 5; // one of each in every business: the owner's has 100, the other 49 have 5
  expect(times).toMatchObject({ "fileRequests:markReminded": all, "calls:purge": all, "vendorPayouts:payoutOf": all });
}, 300_000);

test("T2.5: when one business's part of a timed job fails, every other business's work is still done, and Site watch hears of it", async () => {
  const { db, ids } = dueWorld(4, () => 4);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const bad = ids[1], others = (list: string[]) => list.filter((x) => !x.includes(bad) && !x.includes("~1~") && !x.startsWith("siteWatch")).map((x) => x.replace(/new\d+;/g, "new;"));
  const told: string[] = [];
  for (const [job, part] of Object.entries({
    "uploads:refreshStorage": "library:versionsForStorage", "subscriptions:runUpcoming": "subscriptions:upcomingDue", "fileRequests:remindDue": "fileRequests:dueTomorrow",
    "footage:runDue": "footage:due", "vendorPayouts:poll": "vendorPayouts:inFlight", "callSheets:weatherAll": "callSheets:weatherDue", "calls:purgeLapsed": "calls:lapsedDue",
    "invoiceReminders:runDue": "invoiceReminders:runOne", "delivery:runDue": "delivery:runOne",
  })) {
    expect(timed()).toContain(job);
    const go = async (broken: boolean) => {
      const c = caller(db, null, (name, args) => broken && name === part && args.asBusiness === bad);
      let error = "";
      await db.trying(async () => { await c.run(job, {}).catch((e) => { error = (e as Error).message; }); });
      if (broken) told.push(...db.changed.filter((x) => x.startsWith("siteWatchFindings") && x.includes(`job:${job.replace(":", ".")}`)).map(() => job));
      return { error, did: others([...db.changed, ...c.jobs.map((j) => `${j.name} ${JSON.stringify(j.args)}`)]), calls: c.notes.length };
    };
    const well = await go(false), broken = await go(true);
    expect([job, well.error, broken.error]).toEqual([job, "", expect.stringContaining("Failed for 1 of 4 businesses")]);
    expect([job, broken.did]).toEqual([job, well.did]);
    expect(broken.calls, job).toBeGreaterThan(4); // it went on past the one that failed
  }
  vi.useRealTimers();
  expect(new Set(told).size).toBe(9);
}, 60_000);
