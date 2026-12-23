// The setup tracker's record (Heston, Dec 23: "Approve it all"; plan "WP setup tracker", phase 1).
//   ST1 each of an owner's steps ticks from the real thing, wherever it was done; one list for every sign-in
//   ST2 Skip counts as finished; the business, the W-9 and how a vendor is paid can't be skipped
//   ST3 all done: gone for good, even when a new step turns up later; someone already set up never has it
//   ST4 the walk-through opens once per sign-in, at the first step left
//   ST5 clients and vendors: their own steps; people from before setup existed have none; a team member's are the Mac's
//   ST6 everyone's steps are their own: per person, per business; nobody signed out, and no demo copy, has any
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";
import { OMIT_TABLES } from "../convex/yourData";
import { canOpen } from "../src/lib/teamAccess";

const api = anyApi;
beforeAll(() => { process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com"; process.env.RESEND_API_KEY = "re_test"; process.env.EMAIL_ONLY_TO = ""; });
afterEach(() => { vi.unstubAllGlobals(); delete process.env.IPHONE_APP_URL; });

type W = Awaited<ReturnType<typeof world>>;
type Got = { done: number; total: number; seen: boolean; walk: string | null; steps: Array<{ key: string; done: boolean; skipped: boolean; canSkip: boolean; to: string }> } | null;
const ticked = (p: Got) => p!.steps.filter((s) => s.done).map((s) => s.key);
const left = (p: Got) => p!.steps.filter((s) => !s.done && !s.skipped).map((s) => s.key);
const OWNER = ["email", "business", "emails", "rates", "stripe", "calendar", "dropbox", "claude", "client"];

/** A login of its own in a new business. */
async function someone(w: W, email: string, role: "owner" | "team" | "client" | "vendor", businessId?: Id<"businesses">) {
  const { biz, u } = await w.t.run(async (ctx) => {
    const biz = businessId ?? await ctx.db.insert("businesses", { slug: email.split("@")[1].split(".")[0], name: "Juniper & Ash", createdAt: 1 });
    const u = await ctx.db.insert("users", { email, name: "Nora Ash", role, emailVerificationTime: 1 } as never);
    await ctx.db.insert("memberships", { businessId: biz, email, userId: u, role, createdAt: 1, ...(role === "team" ? { teamRole: "producer" } : {}) } as never);
    return { biz, u };
  });
  const session = async () => w.t.withIdentity({ subject: `${u}|${await w.t.run((c) => c.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 1e9 }))}` });
  return { biz, u, session };
}
const macOpen = (w: W) => w.t.run(async (ctx) => { await ctx.db.insert("macDownload", { key: "mac", mode: "accounts", updatedAt: 1 }); });
const newClient = (w: W, email: string) => w.t.run(async (ctx) => { // Maya as someone invited after setup existed
  for (const i of await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).collect()) await ctx.db.patch(i._id, { expiresAt: Date.now() + 86_400_000 });
});

describe("ST the setup tracker's record", () => {
  test("ST1 an owner's steps tick from the real thing", async () => {
    const w = await world(), n = await someone(w, "nora@juniperash.example", "owner");
    const nora = await n.session();
    let p: Got = await nora.query(api.setupTrack.progress, {});
    expect(p!.steps.map((s) => s.key)).toEqual(OWNER);
    expect(ticked(p)).toEqual(["email"]);
    expect(p).toMatchObject({ done: 1, total: 9, seen: false, walk: "/setup?step=2" });
    const set = (f: (ctx: { db: import("../convex/_generated/server").MutationCtx["db"] }) => Promise<unknown>) => w.t.run(async (ctx) => { await f(ctx); });
    const ticks: Array<[string, Parameters<typeof set>[0]]> = [
      ["business", (c) => c.db.patch(n.biz, { setup: { step: 1, business: 1 } })],
      ["emails", (c) => c.db.patch(n.biz, { replyTo: "hello@juniperash.example" })],
      ["rates", (c) => c.db.patch(n.biz, { estimateRates: { kinds: [], costs: [], links: [], fullDayHours: 8, halfDayHours: 4, travel: { on: false, thresholdHours: 2, kindId: "" }, reservePct: 25, defaults: { hourlyCents: 15_000, dailyCents: 0 } } } as never)],
      ["stripe", (c) => c.db.patch(n.biz, { stripe: { accountId: "acct_N", status: "connected", chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true, livemode: false, startedAt: 0, checkedAt: 0 } } as never)],
      ["calendar", (c) => c.db.insert("calendars", { businessId: n.biz, email: "n@x.example", refreshToken: "r", inviteVendors: false, inviteClient: false, connectedAt: 1 } as never)],
      ["dropbox", (c) => c.db.insert("dropbox", { businessId: n.biz, accountId: "a", refreshToken: "r", connectedAt: 1 } as never)],
      ["claude", (c) => c.db.insert("portalKeys", { businessId: n.biz, hash: "h", prefix: "p", label: "Claude", createdAt: 1, madeBy: n.u } as never)],
      ["client", (c) => c.db.insert("clients", { businessId: n.biz, name: "Fern & Field", createdAt: 1 })],
    ];
    const want = ["email"];
    for (const [key, f] of ticks) {
      await set(f).catch((e) => { throw new Error(`${key}: ${e.message}`); });
      want.push(key);
      p = await nora.query(api.setupTrack.progress, {});
      expect(ticked(p)).toEqual(want);
    }
    expect(p).toMatchObject({ done: 9, total: 9, walk: null });
    expect(await (await n.session()).query(api.setupTrack.progress, {})).toMatchObject({ done: 9, total: 9 }); // another device
  });

  test("ST1 a rate of nothing isn't a rate; a key that ended isn't a connection", async () => {
    const w = await world(), n = await someone(w, "nora@juniperash.example", "owner"), nora = await n.session();
    await w.t.run(async (ctx) => {
      await ctx.db.patch(n.biz, { estimateRates: { kinds: [{ id: "shooting", name: "Shooting", unit: "hour", clientCents: 0 }], costs: [], links: [], fullDayHours: 8, halfDayHours: 4, travel: { on: false, thresholdHours: 2, kindId: "" }, reservePct: 25, defaults: { hourlyCents: 0, dailyCents: 0 } } } as never);
      await ctx.db.insert("portalKeys", { businessId: n.biz, hash: "h", prefix: "p", label: "Claude", createdAt: 1, madeBy: n.u, revokedAt: 5 } as never);
    });
    expect(ticked(await nora.query(api.setupTrack.progress, {}))).toEqual(["email"]);
  });

  test("ST2 Skip counts as finished, except where the step is needed", async () => {
    const w = await world(), n = await someone(w, "nora@juniperash.example", "owner"), nora = await n.session();
    await nora.mutation(api.setupTrack.skip, { key: "dropbox" });
    await nora.mutation(api.setupTrack.skip, { key: "dropbox" });
    await nora.mutation(api.setupTrack.skip, { key: "made-up" });
    await expect(nora.mutation(api.setupTrack.skip, { key: "business" })).rejects.toThrow(/can't be skipped/);
    const p: Got = await nora.query(api.setupTrack.progress, {});
    expect(p).toMatchObject({ done: 2, total: 9, seen: true });
    expect(p!.steps.find((s) => s.key === "dropbox")).toMatchObject({ done: false, skipped: true });
    expect(p!.steps.find((s) => s.key === "business")).toMatchObject({ canSkip: false });
    expect(await w.t.run(async (ctx) => (await ctx.db.query("setupTracks").collect()).map((r) => r.skipped))).toEqual([["dropbox"]]);
    await w.t.run(async (ctx) => { await ctx.db.insert("dropbox", { businessId: n.biz, accountId: "a", refreshToken: "r", connectedAt: 1 } as never); }); // done after all
    expect((await nora.query(api.setupTrack.progress, {}))!.steps.find((s: { key: string }) => s.key === "dropbox")).toMatchObject({ done: true, skipped: false });
  });

  test("ST3 all done: gone for good; finishing early does nothing", async () => {
    const w = await world(), n = await someone(w, "nora@juniperash.example", "owner"), nora = await n.session();
    await nora.mutation(api.setupTrack.finish, {});
    expect(await nora.query(api.setupTrack.progress, {})).not.toBeNull();
    await w.t.run(async (ctx) => { await ctx.db.patch(n.biz, { setup: { step: 1, business: 1 } }); });
    for (const key of OWNER.slice(2)) await nora.mutation(api.setupTrack.skip, { key });
    expect(await nora.query(api.setupTrack.progress, {})).toMatchObject({ done: 9, total: 9, seen: true });
    await nora.mutation(api.setupTrack.finish, {});
    expect(await nora.query(api.setupTrack.progress, {})).toBeNull();
    await macOpen(w); // new steps turn up
    expect(await nora.query(api.setupTrack.progress, {})).toBeNull();
    expect(await (await n.session()).query(api.setupTrack.progress, {})).toBeNull();
    await nora.mutation(api.setupTrack.skip, { key: "mac" });
    await nora.mutation(api.setupTrack.walked, {});
  });

  test("ST4 the walk-through: once per sign-in, at the first step left", async () => {
    const w = await world(), n = await someone(w, "nora@juniperash.example", "owner"), laptop = await n.session(), other = await n.session();
    await laptop.mutation(api.setupTrack.walked, {});
    expect((await laptop.query(api.setupTrack.progress, {}))!.walk).toBeNull();
    await w.t.run(async (ctx) => { await ctx.db.patch(n.biz, { setup: { step: 1, business: 1 }, replyTo: "a@b.example" }); });
    await laptop.mutation(api.setupTrack.skip, { key: "rates" });
    expect((await other.query(api.setupTrack.progress, {}))!.walk).toBe("/setup?step=5");
    await other.mutation(api.setupTrack.walked, {});
    for (const d of [laptop, other]) expect((await d.query(api.setupTrack.progress, {}))!.walk).toBeNull(); // each device keeps its own
    for (let i = 0; i < 12; i++) await (await n.session()).mutation(api.setupTrack.walked, {});
    expect(await w.t.run(async (ctx) => (await ctx.db.query("setupTracks").collect()).map((r) => r.walked!.length))).toEqual([10]);
  });

  test("ST4 a page the app opened is the app's own sign-in", async () => {
    const w = await world(), n = await someone(w, "nora@juniperash.example", "owner"), app = await n.session(), page = await n.session();
    await w.t.run(async (ctx) => {
      const [a, p] = (await ctx.db.query("authSessions").collect()).filter((s) => s.userId === n.u);
      await ctx.db.insert("appHandoffs", { userId: n.u, parentSessionId: a._id, childSessionId: p._id, codeHash: "h", createdAt: 1, expiresAt: 2, usedAt: 1 } as never);
    });
    await app.mutation(api.setupTrack.walked, {});
    expect((await page.query(api.setupTrack.progress, {}))!.walk).toBeNull();
  });

  test("ST3 finished as a client, then a vendor there too, and again as a new vendor record: the W-9 still shows", async () => {
    const w = await world(), v = await someone(w, "riley@cuts.example", "vendor", w.A), riley = await v.session();
    const add = () => w.t.run((ctx) => ctx.db.insert("vendors", { businessId: w.A, name: "Riley", email: "riley@cuts.example", roles: [], rates: [], createdAt: 1, updatedAt: 1, inviteExpiresAt: Date.now() + 1e9 } as never)) as Promise<Id<"vendors">>;
    await w.t.run((ctx) => ctx.db.insert("setupTracks", { businessId: w.A, userId: v.u, as: "client", skipped: ["tour"], finishedAt: 5 }));
    const first = await add();
    let p: Got = await riley.query(api.setupTrack.progress, { businessId: w.A });
    expect(left(p)).toEqual(["profile", "w9", "pay", "tour"]);
    await w.t.run((ctx) => ctx.db.insert("setupTracks", { businessId: w.A, userId: v.u, as: first, skipped: [], finishedAt: 5 }));
    expect(await riley.query(api.setupTrack.progress, { businessId: w.A })).toBeNull();
    await w.t.run((ctx) => ctx.db.delete(first)); await add();
    p = await riley.query(api.setupTrack.progress, { businessId: w.A });
    expect(left(p)).toContain("w9");
  });

  test("ST5 a new client and one from before; a vendor; a team member", async () => {
    const w = await world();
    expect(await w.maya.query(api.setupTrack.progress, {})).toBeNull(); // here before setup existed (D114)
    await newClient(w, "maya@harbor.example");
    let p: Got = await w.maya.query(api.setupTrack.progress, {});
    expect(p!.steps.map((s) => s.key)).toEqual(["email", "about", "company", "prefs", "tour"]);
    expect(p!.walk).toBe("/welcome?step=2");
    await w.maya.mutation(api.clientOnboard.tour, { skipped: true });
    p = await w.maya.query(api.setupTrack.progress, {});
    expect(left(p)).toEqual(["about", "company", "prefs"]);

    const v = await someone(w, "riley@cuts.example", "vendor", w.A);
    const vendorId = await w.t.run((ctx) => ctx.db.insert("vendors", { businessId: w.A, name: "Riley", email: "riley@cuts.example", roles: [], rates: [], createdAt: 1, updatedAt: 1, inviteExpiresAt: Date.now() + 1e9 } as never));
    const riley = await v.session();
    p = await riley.query(api.setupTrack.progress, { businessId: w.A });
    expect(p!.steps.map((s) => s.key)).toEqual(["email", "profile", "w9", "pay", "tour"]);
    for (const key of ["w9", "pay"]) await expect(riley.mutation(api.setupTrack.skip, { key, businessId: w.A })).rejects.toThrow(/can't be skipped/);
    await w.t.run((ctx) => ctx.db.patch(vendorId as Id<"vendors">, { inviteExpiresAt: undefined }));
    expect(await riley.query(api.setupTrack.progress, {})).toBeNull(); // from before

    const t = await someone(w, "tess@crew.example", "team", w.A), tess = await t.session();
    expect(await tess.query(api.setupTrack.progress, {})).toBeNull(); // nothing to set up without the Mac app
    await macOpen(w);
    p = await tess.query(api.setupTrack.progress, {});
    expect(p!.steps.map((s) => s.key)).toEqual(["email", "mac", "macAlerts", "macLogin"]);
    expect(p!.walk).toBe("/setup?step=7");
    for (const s of p!.steps.filter((x) => x.key !== "email")) expect(canOpen(s.to, {} as never, true, "producer")).toBe(true); // a page they may open
  });

  test("ST5 the Mac's steps carry over, for a vendor without alerts; the iPhone's shows once it's open to them", async () => {
    const w = await world(), n = await someone(w, "nora@juniperash.example", "owner"), site = await n.session(), mac = await n.session();
    await macOpen(w);
    expect((await site.query(api.setupTrack.progress, {}))!.total).toBe(12);
    await mac.mutation(api.myApps.opened, { version: "0.1.19" });
    await mac.mutation(api.setupTrack.macDone, { step: "alerts" });
    await mac.mutation(api.setupTrack.macDone, { step: "alerts" });
    expect(ticked(await site.query(api.setupTrack.progress, {}))).toEqual(["email", "mac", "macAlerts"]);
    await mac.mutation(api.setupTrack.macDone, { step: "login" });
    expect(ticked(await site.query(api.setupTrack.progress, {}))).toContain("macLogin");
    process.env.IPHONE_APP_URL = "https://testflight.apple.com/join/abc123";
    expect(left(await site.query(api.setupTrack.progress, {}))).toContain("iphone");
    const v = await someone(w, "riley@cuts.example", "vendor", w.A);
    await w.t.run((ctx) => ctx.db.insert("vendors", { businessId: w.A, name: "Riley", email: "riley@cuts.example", roles: [], rates: [], createdAt: 1, updatedAt: 1, inviteExpiresAt: Date.now() + 1e9 } as never));
    const keys = (await (await v.session()).query(api.setupTrack.progress, {}))!.steps.map((s: { key: string }) => s.key);
    expect(keys).toContain("macLogin"); expect(keys).not.toContain("macAlerts");
  });

  test("ST6 per person and business; signed out, a demo copy and another business get nothing", async () => {
    const w = await world(), n = await someone(w, "nora@juniperash.example", "owner"), nora = await n.session();
    expect(await w.heston.query(api.setupTrack.progress, {})).not.toBeNull(); // Wrangler is in now
    await nora.mutation(api.setupTrack.skip, { key: "stripe" });
    expect((await w.heston.query(api.setupTrack.progress, {}))!.steps.some((s: { skipped: boolean }) => s.skipped)).toBe(false);
    expect(await nora.query(api.setupTrack.progress, { businessId: w.A })).toBeNull();
    await expect(nora.mutation(api.setupTrack.skip, { businessId: w.A, key: "stripe" })).rejects.toThrow(/Not allowed/);
    expect(await w.t.query(api.setupTrack.progress, {})).toBeNull();
    for (const f of [() => w.t.mutation(api.setupTrack.skip, { key: "stripe" }), () => w.t.mutation(api.setupTrack.macDone, { step: "alerts" }), () => w.t.mutation(api.setupTrack.walked, {}), () => w.t.mutation(api.setupTrack.finish, {})]) await expect(f()).rejects.toThrow(/Not allowed/);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("setupTracks").collect()).length)).toBe(1);
    await w.t.run(async (ctx) => { const linkId = await ctx.db.insert("demoLinks", { token: "t", tag: "t", name: "Sam", createdAt: 1, endsAt: 2, visits: 0, sides: [] } as never); await ctx.db.patch(n.biz, { demo: { linkId } }); });
    expect(await nora.query(api.setupTrack.progress, {})).toBeNull();
    expect(OMIT_TABLES.has("setupTracks")).toBe(true); // nobody's steps or sign-ins are in the business's export
  });
});
