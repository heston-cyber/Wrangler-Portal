// MT1 T1.3 (Heston, Dec 21): every scheduled job runs per business. A job starts with no business (a cron names none),
// so each one either fans out per business or reads a record and acts for that record's business. Run every job in
// crons.ts over the matrix world (records in several businesses, all of them due), with no test shim: none may fail
// (for want of a business or anything else), and none may leave a record that belongs to nobody.
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { anyApi } from "convex/server";
import { setup } from "./matrix";
import { BUSINESS_TABLES } from "../convex/lib/tenancy";

const internal = anyApi as any;
const JOBS = [...readFileSync(new URL("../convex/crons.ts", import.meta.url), "utf8").matchAll(/internal\.([a-zA-Z0-9_]+)\.([a-zA-Z0-9_]+)/g)].map((m) => `${m[1]}.${m[2]}`);
const ACTIONS = new Set(["dropbox.sync", "uploads.refreshStorage", "vendorPayouts.poll", "siteWatch.check", "calendarSync.pullAll", "calendarAccounts.pullAll", "callSheets.weatherAll"]);

beforeAll(() => { vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 })); });
afterAll(() => { vi.unstubAllGlobals(); delete process.env.MT1_NO_SHIM; });

const settle = async (t: any) => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); try { await t.finishAllScheduledFunctions(vi.runAllTimers); } finally { vi.useRealTimers(); } };

describe("T1.3 scheduled jobs run per business", () => {
  test("every cron, with no business named, over records of several businesses: none fails for want of one, nothing is left untagged", async () => {
    const { t } = await setup();
    process.env.MT1_NO_SHIM = "1";
    const bizCount = await t.run(async (ctx: any) => (await ctx.db.query("businesses").collect()).length);
    expect(bizCount).toBeGreaterThanOrEqual(2);
    const failed: string[] = [];
    const looseOf = () => t.run(async (ctx: any) => {
      const out: string[] = [];
      for (const table of BUSINESS_TABLES) for (const r of await ctx.db.query(table).collect()) if (r.businessId === undefined) out.push(`${table} ${r._id}`);
      return out.sort();
    });
    const loose0 = await looseOf();
    for (const job of JOBS) {
      const [mod, fn] = job.split(".");
      const ref = internal[mod][fn];
      for (const ahead of [0, 40 * 86_400_000]) {
        vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ahead });
        try { await (ACTIONS.has(job) ? t.action(ref, {}) : t.mutation(ref, {}).catch((e: Error) => /is not a (mutation|function)|action/i.test(String(e)) ? t.action(ref, {}) : Promise.reject(e))); }
        catch (e) { failed.push(`${job}: ${String((e as Error).message).split("\n")[0]}`); }
        vi.useRealTimers();
        try { await settle(t); } catch (e) { failed.push(`${job} (its follow-on): ${String((e as Error).message).split("\n")[0]}`); }
      }
    }
    const loose = await looseOf();
    expect(failed).toEqual([]);
    // The matrix keeps one record with no business in each table on purpose (nobody's: the access test reads them);
    // the jobs ran over those too, and added none of their own.
    expect(loose0.length).toBeGreaterThan(0);
    expect(loose).toEqual(loose0);
  }, 600_000);
});
