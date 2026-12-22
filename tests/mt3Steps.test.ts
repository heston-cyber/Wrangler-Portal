// MT3 security check (Dec 22, H1): an action runs in steps, and each step asks who is calling. Someone with places in two
// businesses who switches between two steps must not have their rights checked in one and the work done in the other,
// whether or not the call named its page's place.
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { argsFor, call, modules, publicFunctions, setup } from "./matrix";
import { business, person, type Biz, type T } from "./helpers/places";
import { BUSINESS_TABLES } from "../convex/lib/tenancy";
const api = anyApi;
beforeAll(() => {
  Object.assign(process.env, { SITE_URL: "https://app.wranglerportal.com", CONVEX_SITE_URL: "https://x.convex.site", RESEND_API_KEY: "re_test", EMAIL_ONLY_TO: "", STRIPE_PLATFORM_KEY: "sk_test_platform", DROPBOX_APP_KEY: "k", DROPBOX_APP_SECRET: "s" });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const ticks = async (n: number) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
/** Every service answers "yes", so the actions get as far as they can. */
const services = () => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "ext_1", url: "https://ext.example/x", status: "paid", data: [], access_token: "at", refresh_token: "rt", expires_in: 3600, email: "ext@ext.example", livemode: false, requirements: { currently_due: ["x"] } }))));
const rowsOf = (t: T, biz: Biz) => t.run(async (ctx) => {
  const m: Array<[string, string]> = [["business", JSON.stringify(await ctx.db.get(biz))]];
  for (const table of BUSINESS_TABLES) for (const r of await ctx.db.query(table as never).collect() as Array<{ _id: string; businessId?: Biz }>) if (r.businessId === biz) m.push([`${table}:${r._id}`, JSON.stringify(r)]);
  return m;
}).then((m) => new Map(m));
const changes = (a: Map<string, string>, b: Map<string, string>) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).map((k) => `${!a.has(k) ? "new" : !b.has(k) ? "removed" : "changed"} ${k.split(":")[0]}`);

/** The settings actions the check broke into, each with what must stay as it was. */
const SETTINGS = ["payments.connect", "payments.refresh", "payments.disconnect", "register.makeSheetKey", "dropbox.disconnect", "wsArchive.disconnect", "zoom.disconnect", "calendar.disconnect"];

describe("MT3: switching business while an action runs", { timeout: 115_000 }, () => {
  test.each([["client", 1], ["vendor", 3], ["team", 5]] as const)("every public action, without its place, by an owner of one business who is a %s of another: nothing changes in the other", async (role, from) => {
    services();
    const actions = new Set<string>();
    for (const [path, load] of Object.entries(modules)) {
      const file = path.replace("../convex/", "").replace(/\.ts$/, "");
      if (file.includes("_generated") || file.includes(".test")) continue;
      for (const [name, f] of Object.entries((await load()) as Record<string, { isPublic?: boolean; isAction?: boolean }>)) if (f?.isPublic && f.isAction) actions.add(`${file}.${name}`);
    }
    const { t, ids } = await setup();
    const mine = ids.businessId; // the matrix's business: its records are the arguments, and the caller owns it
    await t.run(async (ctx) => { for (const table of BUSINESS_TABLES) for (const r of await ctx.db.query(table as never).collect() as Array<{ _id: never; businessId?: Biz }>) if (!r.businessId) await ctx.db.patch(r._id, { businessId: mine } as never); });
    const other = await business(t, "Other Films");
    // The other business has up to two of each kind of record too, so there's something to change or remove.
    await t.run(async (ctx) => {
      for (const table of BUSINESS_TABLES) {
        let n = 0;
        for (const r of await ctx.db.query(table as never).collect() as Array<Record<string, unknown>>) {
          if (r.businessId !== mine || n++ >= 2) continue;
          const { _id, _creationTime, ...rest } = r; void _id; void _creationTime;
          for (const k of ["token", "linkToken", "payToken", "hash", "tokenHash", "slug", "key", "state"]) if (typeof rest[k] === "string") rest[k] = `v${rest[k]}`;
          try { await ctx.db.insert(table as never, { ...rest, businessId: other.biz } as never); } catch { /* a row named after its own business */ }
        }
      }
    });
    const { ids: places, subs } = await person(t, "mal@own.example", [[mine, "owner"], [other.biz, role]]);
    const me = t.withIdentity({ subject: subs[0] }), table = argsFor(ids), hits: string[] = [];
    let before = await rowsOf(t, other.biz), ran = 0;
    for (const f of publicFunctions()) {
      if (!actions.has(f.key) || /^(switcher|accountDeletion|yourData|demo|demoAdmin)\./.test(f.key)) continue;
      ran++;
      for (let d = from; d <= 240; d += SETTINGS.includes(f.key) ? 2 : 9) {
        await me.mutation(api.switcher.go, { to: places[0] });
        const run = call(me, f.ref, table[f.key], "").catch(() => {});
        await ticks(d);
        await me.mutation(api.switcher.go, { to: places[1] });
        await run;
      }
      const after = await rowsOf(t, other.biz), diff = changes(before, after);
      if (diff.length) hits.push(`${f.key}: ${diff.join(", ")}`);
      before = after;
    }
    expect(ran).toBeGreaterThan(60);
    expect(hits).toEqual([]);
  });

  test("connecting Stripe, making the sheet key and disconnecting Dropbox land in the business they started in, or nowhere", async () => {
    services();
    const { t } = await setup();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const { ids: places, subs } = await person(t, "mal@alpha.example", [[a.biz, "owner"], [b.biz, "client"]]);
    const me = t.withIdentity({ subject: subs[0] });
    await t.run(async (ctx) => {
      await ctx.db.insert("sheetKeys", { businessId: b.biz, hash: "beta", prefix: "wrs_beta", createdAt: 1 });
      await ctx.db.insert("dropbox", { businessId: b.biz, accountId: "beta", refreshToken: "r", connectedAt: 1 } as never);
    });
    const before = await rowsOf(t, b.biz);
    let made = 0;
    for (const ref of [api.payments.connect, api.register.makeSheetKey, api.dropbox.disconnect, api.wsArchive.disconnect]) for (let d = 0; d < 300; d += 3) {
      await me.mutation(api.switcher.go, { to: places[0] });
      await t.run(async (ctx) => { await ctx.db.patch(a.biz, { stripe: undefined }); });
      const run = me.action(ref, {}).then(() => { made++; }, () => {});
      await ticks(d);
      await me.mutation(api.switcher.go, { to: places[1] });
      await run;
    }
    expect(made).toBeGreaterThan(0); // (the later switches come after the last step: those worked, in Alpha)
    expect(changes(before, await rowsOf(t, b.biz))).toEqual([]);
  });
});
