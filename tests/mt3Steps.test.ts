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
/** The other business's sign-ins to the services it connected, and whether any call was made with one since last asked. */
const THEIRS = "their-own-token";
const CONNECTED = {
  dropbox: { accountId: "theirs", refreshToken: THEIRS, accessToken: THEIRS, accessExpiresAt: 9e12, connectedAt: 1 },
  calendars: { email: "owner@other.example", refreshToken: THEIRS, accessToken: THEIRS, accessExpiresAt: 9e12, inviteVendors: true, inviteClient: false, connectedAt: 1 },
};
const asTheirs = () => { const f = vi.mocked(fetch), used = f.mock.calls.some((c) => JSON.stringify([String(c[0]), c[1]?.headers ?? null, String(c[1]?.body ?? "")]).includes(THEIRS)); f.mockClear(); return used; };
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
          // Its own sign-ins to Google, Dropbox and Zoom, so a call made with one of them shows.
          if ("refreshToken" in rest) Object.assign(rest, { refreshToken: THEIRS, accessToken: THEIRS, accessExpiresAt: Date.now() + 3_600_000 });
          try { await ctx.db.insert(table as never, { ...rest, businessId: other.biz } as never); } catch { /* a row named after its own business */ }
        }
      }
      for (const [table, row] of Object.entries(CONNECTED)) await ctx.db.insert(table as never, { ...row, businessId: other.biz } as never);
    });
    const { ids: places, subs } = await person(t, "mal@own.example", [[mine, "owner"], [other.biz, role]]);
    const me = t.withIdentity({ subject: subs[0] }), table = argsFor(ids), hits: string[] = [];
    let before = await rowsOf(t, other.biz), ran = 0;
    for (const f of publicFunctions()) {
      if (!actions.has(f.key) || /^(switcher|accountDeletion|yourData|demo|demoAdmin)\./.test(f.key)) continue;
      ran++;
      for (let d = from; d <= 480; d += SETTINGS.includes(f.key) ? 3 : 12) /* MT4: each step also asks whether the business is paused, so a run takes longer */ {
        await me.mutation(api.switcher.go, { to: places[0] });
        const run = call(me, f.ref, table[f.key], "").then((out) => { if (JSON.stringify(out ?? null).includes(other.biz)) hits.push(`${f.key}: gave something of the other business`); }, () => {});
        await ticks(d);
        await me.mutation(api.switcher.go, { to: places[1] });
        await run;
      }
      const after = await rowsOf(t, other.biz), diff = changes(before, after);
      if (diff.length) hits.push(`${f.key}: ${diff.join(", ")}`);
      if (asTheirs()) hits.push(`${f.key}: used the other business's own sign-in to a service`);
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
    for (const ref of [api.payments.connect, api.register.makeSheetKey, api.dropbox.disconnect, api.wsArchive.disconnect]) for (let d = 0; d < 540; d += 3) { // past the last step's own check (two-step sign-in and MT4, Dec 22, each added a few turns)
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

  // Second look (Dec 22): the same from no business at all, joining one's own and then the other between the steps.
  test("an action started in no business stays in none: joining two while it runs gives nothing of either", async () => {
    services();
    const { t } = await setup();
    const beta = await business(t, "Beta Films"), kim = await person(t, "kim@none.example", []), me = t.withIdentity({ subject: kim.subs[0] }), now = Date.now();
    const ids = await t.run(async (ctx) => {
      for (const [table, row] of Object.entries(CONNECTED)) await ctx.db.insert(table as never, { ...row, businessId: beta.biz } as never);
      const sent = { email: "kim@none.example", createdAt: now, sentAt: now, expiresAt: now + 86_400_000 };
      return {
        own: await ctx.db.insert("businessInvites", { ...sent, business: "Kim Co" }),
        team: await ctx.db.insert("teamInvites", { ...sent, businessId: beta.biz, teamRole: "editor", tokenHash: "h", invitedBy: "Beta boss" } as never),
      };
    });
    const reset = () => t.run(async (ctx) => {
      for (const m of await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", "kim@none.example")).collect()) await ctx.db.delete(m._id);
      for (const r of await ctx.db.query("sessionPlaces").collect()) if (r.userId === kim.user) await ctx.db.delete(r._id);
      await ctx.db.patch(kim.user, { lastPlace: undefined });
      await ctx.db.patch(ids.own, { acceptedAt: undefined, businessId: undefined });
      await ctx.db.patch(ids.team, { acceptedAt: undefined, userId: undefined } as never);
    });
    const got: string[] = [];
    for (const [name, ref] of [["calendars", api.calendar.calendars], ["dropbox", api.dropbox.disconnect]] as const) for (let d1 = 0; d1 <= 14; d1++) for (let d2 = 0; d2 <= 30; d2 += 4) {
      await reset();
      const run = me.action(ref, {}).then(() => got.push(`${name} went through`), () => {});
      await ticks(d1);
      await me.mutation(api.switcher.accept, { invite: ids.own }).catch(() => {});
      await ticks(d2);
      await me.mutation(api.switcher.accept, { invite: ids.team }).catch(() => {});
      await run;
      if (asTheirs()) got.push(`${name} used Beta's sign-in (${d1}, ${d2})`);
    }
    expect([...new Set(got)].filter((g) => g !== "dropbox went through")).toEqual([]); // (disconnecting nothing, all in one's own new business, is fine)
  });

  test("a vendor of two businesses can act for the one they name, not only the one their device is in", async () => {
    services();
    const { t } = await setup();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films"), c = await business(t, "Gamma Films");
    const { ids: places, subs } = await person(t, "robin@reyes.example", [[a.biz, "vendor"], [b.biz, "vendor"], [c.biz, "client"]]);
    const me = t.withIdentity({ subject: subs[0] });
    await me.mutation(api.switcher.go, { to: places[0] });
    for (const businessId of [a.biz, b.biz]) for (const place of [undefined, places[0]]) expect(await me.action(api.vendorPayouts.refreshMine, { businessId, ...(place ? { place } : {}) })).toEqual({ state: "none" });
    await expect(me.action(api.vendorPayouts.refreshMine, { businessId: c.biz })).rejects.toThrow(); // only its client
    await expect(me.action(api.vendorPayouts.refreshMine, { businessId: b.biz, place: places[1] })).rejects.toThrow(/another business now/);
  });
});
