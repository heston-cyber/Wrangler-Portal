// MT5 step 2 (Heston, Dec 23): WP's plans and seats, set from the platform admin page. T5.5: the plan's people are its
// limit, refused with a plain message and nothing sent. T5.6: two invites at once for the last seat, only one goes out.
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { adminOf, world } from "./payHarness";
import { termsOf } from "../convex/lib/wpPlans";

const api = anyApi;
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.PLATFORM_ADMINS = "admin@platform.example";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://x.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
});
let last: W | null = null;
afterEach(async () => { if (last) await settle(last); last = null; vi.unstubAllGlobals(); vi.useRealTimers(); }); // (no email left to go out in the next test)

const DAY = 86_400_000;
type W = Awaited<ReturnType<typeof world>>;
const settle = async (w: W) => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
async function start() {
  const w = await world(), admin = await adminOf(w), mails: string[] = [];
  last = w;
  vi.stubGlobal("fetch", vi.fn(async (_: unknown, init?: RequestInit) => { mails.push(JSON.parse(String(init?.body)).to[0]); return new Response(JSON.stringify({ id: "em" }), { status: 200 }); }));
  // Wrangler's business, and who already takes a seat there.
  const biz = await w.t.run(async (ctx) => (await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", "heston@wranglerproductions.com")).collect()).find((m) => m.role === "owner")!.businessId);
  const base = (await admin.query(api.platform.plans, {}))[biz].used as number;
  const invite = (email: string) => w.heston.mutation(api.team.invite, { email, role: "editor" });
  const set = (plan: unknown) => admin.mutation(api.platform.setPlan, { businessId: biz, plan });
  const agency = (seats: number, more = {}) => set({ kind: "agency", seats, mobile: 2, desktop: 3, web: 3, ...more });
  const seats = async () => (await w.heston.query(api.team.page, {})).seats;
  return { w, admin, mails, biz, base, invite, set, agency, seats };
}

describe("MT5 step 2 · plans and seats", () => {
  test("what each plan includes (MT5-D1, D3, D7)", () => {
    expect(termsOf({ plan: { kind: "freelancer", at: 1 } })).toEqual({ kind: "freelancer", name: "Freelancer", seats: 1, mobile: 1, desktop: 1, web: 1, cents: 3900, bytes: 500e9, seconds: 72000 });
    expect(termsOf({ plan: { kind: "multi", at: 1 } })).toEqual({ kind: "multi", name: "Multi-user", seats: 3, mobile: 1, desktop: 1, web: 1, cents: 9900, bytes: 1500e9, seconds: 216000 });
    expect(termsOf({})).toBeNull();
  });

  test("T5.5 a business without a plan has no limit; Freelancer is one person; Multi-user stops at three, counting open invites", async () => {
    const { w, base, invite, set, seats, mails } = await start();
    expect(base).toBe(1); // the owner; the clients and vendors in this world take no seat
    expect(await seats()).toBeNull();
    await set({ kind: "freelancer" });
    expect(await seats()).toEqual({ plan: "Freelancer", max: 1, used: 1, waiting: 0 });
    await expect(invite("a@team.example")).rejects.toThrow(/for one person, so this invite wasn't sent/);
    await set({ kind: "multi" });
    await invite("a@team.example"); await invite("b@team.example");
    await expect(invite("c@team.example")).rejects.toThrow(/Every seat on your Multi-user plan is taken \(3 people/);
    expect(await seats()).toEqual({ plan: "Multi-user", max: 3, used: 3, waiting: 2 });
    await settle(w);
    expect(mails.sort()).toEqual(["a@team.example", "b@team.example"]);
    expect(await w.t.run((ctx) => ctx.db.query("teamInvites").collect())).toHaveLength(2);
    await set(null);
    await invite("c@team.example");
    expect(await seats()).toBeNull();
  });

  test("a seat comes back when an invite is cancelled, declined or runs out, or someone leaves; sending it again needs one", async () => {
    const { w, biz, invite, set, seats } = await start();
    await set({ kind: "multi" });
    const a = (await invite("a@team.example")).inviteId as Id<"teamInvites">, b = (await invite("b@team.example")).inviteId as Id<"teamInvites">;
    await w.heston.mutation(api.team.resendInvite, { inviteId: a }); // still waiting: it has its seat
    await w.heston.mutation(api.team.cancelInvite, { inviteId: b });
    const c = (await invite("c@team.example")).inviteId as Id<"teamInvites">;
    await w.t.run((ctx) => ctx.db.patch(a, { expiresAt: Date.now() - DAY }));
    const d = (await invite("d@team.example")).inviteId as Id<"teamInvites">;
    await expect(w.heston.mutation(api.team.resendInvite, { inviteId: a })).rejects.toThrow(/Every seat/);
    await w.t.run((ctx) => ctx.db.patch(c, { declinedAt: Date.now() }));
    await w.heston.mutation(api.team.resendInvite, { inviteId: a });
    await expect(w.heston.mutation(api.team.resendInvite, { inviteId: c })).rejects.toThrow(/Every seat/);
    // d joins: the seat its invite held is now theirs, once. Then they're taken off the team.
    const m = await w.t.run(async (ctx) => { await ctx.db.patch(d, { acceptedAt: Date.now() }); return await ctx.db.insert("memberships", { businessId: biz, email: "d@team.example", role: "team", teamRole: "editor", createdAt: Date.now() } as never); });
    expect(await seats()).toMatchObject({ used: 3, waiting: 1 });
    await w.heston.mutation(api.team.remove, { membershipId: m });
    expect(await seats()).toMatchObject({ used: 2, waiting: 1 });
  });

  test("T5.6 two invites at once for the last seat: one goes out", async () => {
    const { w, invite, set, mails } = await start();
    await set({ kind: "multi" });
    await invite("a@team.example");
    const r = await Promise.allSettled([invite("b@team.example"), invite("c@team.example")]);
    expect(r.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    await settle(w);
    expect(mails).toHaveLength(2);
    expect(await w.t.run((ctx) => ctx.db.query("teamInvites").collect())).toHaveLength(2);
  });

  test("an Agency's own numbers; a plan too small is refused and changes nothing; bad numbers are refused", async () => {
    const { w, admin, biz, invite, set, agency } = await start();
    await agency(5, { cents: 24900 });
    for (const e of ["a", "b", "c", "d"]) await invite(`${e}@team.example`);
    await expect(invite("e@team.example")).rejects.toThrow(/Every seat on your Agency plan/);
    expect((await admin.query(api.platform.plans, {}))[biz]).toEqual({ open: false, free: false, plan: { kind: "agency", name: "Agency", seats: 5, mobile: 2, desktop: 3, web: 3, cents: 24900, bytes: null, seconds: null }, used: 5, waiting: 4, pays: null, asks: { people: 0, times: 0 } });
    await expect(set({ kind: "multi" })).rejects.toThrow(/has 5 people \(4 still invited\) and this plan has 3 seats/);
    await expect(agency(4)).rejects.toThrow(/make room first/);
    for (const [n, more] of [[0, {}], [2.5, {}], [501, {}], [9, { web: 0 }], [9, { mobile: 21 }], [9, { cents: -1 }], [9, { cents: 1.5 }]] as const) await expect(agency(n, more)).rejects.toThrow(/whole number|price/);
    expect((await admin.query(api.platform.plans, {}))[biz].plan.seats).toBe(5);
    await agency(6);
    await invite("e@team.example");
    expect(await w.t.run(async (ctx) => (await ctx.db.get(biz as Id<"businesses">))!.plan)).toMatchObject({ kind: "agency", agreed: { seats: 6 } });
  });

  test("only the platform admin sees or sets plans; nobody else, not even the owner; one business's seats never count another's", async () => {
    const { w, admin, biz, invite, agency } = await start();
    for (const who of [w.heston, w.boss, w.maya, w.t]) {
      await expect(who.query(api.platform.plans, {})).rejects.toThrow();
      await expect(who.mutation(api.platform.setPlan, { businessId: biz, plan: { kind: "agency", seats: 500, mobile: 1, desktop: 1, web: 1 } })).rejects.toThrow();
    }
    await agency(9);
    await invite("a@team.example");
    const all = await admin.query(api.platform.plans, {}), others = Object.keys(all).filter((k) => k !== biz);
    expect(others.length).toBeGreaterThan(0);
    for (const k of others) expect(all[k]).toMatchObject({ plan: null, waiting: 0 });
    expect(JSON.stringify(all)).not.toMatch(/@/); // counts only (D110)
  });
});
