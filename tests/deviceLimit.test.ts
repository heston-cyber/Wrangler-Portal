// MT5 step 5, counting only (Heston, Dec 23; D1 to D5): who would go over their plan's devices. Through the real password
// sign-in, with nobody stopped, asked or signed out.
//   DL1 the plan's own numbers: a second browser is one too many, a second app of another kind isn't
//   DL2 one device that signs in again, and one that has signed out, don't count twice
//   DL3 no plan is no limit; a client has none; someone in two businesses gets the larger allowance
//   DL4 the platform admin sees how many people and how often, for two weeks, and nobody's name; nobody else is told
import { Scrypt } from "lucia";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { adminOf, world } from "./payHarness";

const api = anyApi, H = "heston@wranglerproductions.com", PW = "longenoughpassword", DAY = 86_400_000;
beforeAll(async () => {
  Object.assign(process.env, { ALLOWED_EMAILS: H, PLATFORM_ADMINS: "admin@platform.example", SITE_URL: "https://app.wranglerportal.com", CONVEX_SITE_URL: "https://x.convex.site", RESEND_API_KEY: "re_test", EMAIL_ONLY_TO: "" });
  const { generateKeyPairSync } = await import("node:crypto");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.JWT_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.JWKS = JSON.stringify({ keys: [{ use: "sig", alg: "RS256", ...pair.publicKey.export({ format: "jwk" }) }] });
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }); vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "em" }), { status: 200 }))); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

type W = Awaited<ReturnType<typeof world>>;
const settle = (w: W) => w.t.finishAllScheduledFunctions(vi.runAllTimers);
const dev = (n: string, label: string, app?: boolean) => ({ deviceKey: `${n}-key-000000000001`, label, ...(app ? { app } : {}) });
const CHROME = dev("chrome", "Mac · Chrome"), SAFARI = dev("safari", "Mac · Safari"), MAC = dev("macapp", "Mac app · Studio", true), PHONE = dev("iphone", "iPhone app · Phone", true), PAD = dev("ipadapp", "iPad app · Pad", true);
async function start(email = H) {
  const w = await world(), secret = await new Scrypt().hash(PW);
  const { u, b } = await w.t.run(async (ctx) => {
    const x = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).unique())!, own = (await ctx.db.query("businesses").collect())[0]!;
    await ctx.db.patch(x._id, { emailVerificationTime: 1 });
    await ctx.db.insert("authAccounts", { userId: x._id, provider: "password", providerAccountId: email, secret, emailVerified: email } as never);
    if (!(await ctx.db.query("memberships").collect()).some((m) => m.email === email)) await ctx.db.insert("memberships", { businessId: own._id, email, userId: x._id, role: "owner", createdAt: 0 });
    return { u: x._id, b: own._id };
  });
  const on = async (device: ReturnType<typeof dev>) => {
    const list = () => w.t.run((ctx) => ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", u)).collect());
    const before = new Set((await list()).map((s) => s._id));
    await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signIn", email, password: PW } });
    const s = (await list()).find((x) => !before.has(x._id))!._id as Id<"authSessions">, as = w.t.withIdentity({ subject: `${u}|${s}` });
    await as.mutation(api.security.seenDevice, device); await settle(w); vi.setSystemTime(Date.now() + 60_000);
    return { s, as };
  };
  const plan = (p: unknown, id: Id<"businesses"> = b) => w.t.run((ctx) => ctx.db.patch(id, { plan: p } as never));
  const over = () => w.t.run(async (ctx) => (await ctx.db.query("signInLog").collect()).filter((r) => r.over).map((r) => `${r.device}: ${r.over!.used} of ${r.over!.allowed} ${r.over!.kind}`));
  return { w, u, b, on, plan, over };
}
const ONE = { kind: "freelancer", at: 0 }, AGENCY = { kind: "agency", at: 0, agreed: { seats: 9, mobile: 2, desktop: 3, web: 3 } };

describe("DL device limits, counting only", () => {
  test("DL1 a second browser is one too many; every kind has its own number; nobody is signed out", async () => {
    const x = await start(); await x.plan(ONE);
    const first = await x.on(CHROME); await x.on(MAC); await x.on(PHONE);
    expect(await x.over()).toEqual([]);
    const more = [await x.on(SAFARI), await x.on(PAD)];
    expect(await x.over()).toEqual(["Mac · Safari: 2 of 1 web", "iPad app · Pad: 2 of 1 mobile"]);
    expect(await x.w.t.run(async (ctx) => { for (const s of [first, ...more]) if (!(await ctx.db.get(s.s))) return "signed out"; return "all in"; })).toBe("all in");
    expect(await first.as.query(api.signInLog.mine, {})).toBeTruthy();
    expect(JSON.stringify(await first.as.query(api.signInLog.mine, {}))).not.toContain("allowed"); // the person's own list doesn't say
  });
  test("DL2 signing in again on the same device, and one that signed out, aren't extra", async () => {
    const x = await start(); await x.plan(ONE);
    const a = await x.on(CHROME); await x.on(CHROME); expect(await x.over()).toEqual([]);
    const now = await x.on(CHROME);
    await x.w.t.run(async (ctx) => { for (const s of await ctx.db.query("authSessions").collect()) await ctx.db.delete(s._id); });
    expect([a.s, now.s].every(Boolean)).toBe(true);
    await x.on(SAFARI); expect(await x.over()).toEqual([]);
  });
  test("DL3 no plan, no limit; the larger of two; a client has none", async () => {
    const x = await start(); for (const d of [CHROME, SAFARI]) await x.on(d);
    expect(await x.over()).toEqual([]);
    await x.plan(ONE);
    const second = await x.w.t.run(async (ctx) => { const { _id, _creationTime, ...b } = (await ctx.db.get(x.b))!; const id = await ctx.db.insert("businesses", { ...b, name: "Juniper Films", plan: AGENCY } as never); await ctx.db.insert("memberships", { businessId: id, email: H, userId: x.u, role: "team", teamRole: "producer", createdAt: 1 } as never); return id as Id<"businesses">; });
    await x.on(dev("firefox", "Mac · Firefox")); expect(await x.over()).toEqual([]);
    await x.on(dev("edgeedge", "Windows PC · Edge")); expect(await x.over()).toEqual(["Windows PC · Edge: 4 of 3 web"]);
    expect(await x.w.t.run(async (ctx) => (await ctx.db.query("signInLog").collect()).find((r) => r.over)!.over!.businessId)).toBe(second);
    const maya = await start("maya@harbor.example"); await maya.plan(ONE);
    for (const d of [CHROME, SAFARI, MAC, PHONE]) await maya.on(d);
    expect(await maya.over()).toEqual([]);
  });
  test("DL4 the platform admin sees numbers for two weeks", async () => {
    const x = await start(); await x.plan(ONE); await x.on(CHROME); await x.on(SAFARI); await x.on(dev("firefox", "Mac · Firefox"));
    const as = await adminOf(x.w), look = async () => (await as.query(api.platform.plans, {}) as Record<string, { asks: unknown }>)[x.b]!;
    expect((await look()).asks).toEqual({ people: 1, times: 2 }); expect(JSON.stringify(await look())).not.toContain(H);
    vi.setSystemTime(Date.now() + 15 * DAY); expect((await look()).asks).toEqual({ people: 0, times: 0 });
  });
});
