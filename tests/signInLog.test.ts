// MT5 step 1 (Dec 23): Settings › Security › Sign-in activity, driven through the real password sign-in and sign-out.
import { Scrypt } from "lucia";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { counterAt, totpCode } from "../convex/lib/totp";
import { lineText, whenText } from "../src/modules/security/Activity";
import { world } from "./payHarness";

const api = anyApi;
const H = "heston@wranglerproductions.com", PW = "longenoughpassword";
beforeAll(async () => {
  process.env.ALLOWED_EMAILS = H;
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://x.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
  const { generateKeyPairSync } = await import("node:crypto");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.JWT_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.JWKS = JSON.stringify({ keys: [{ use: "sig", alg: "RS256", ...pair.publicKey.export({ format: "jwk" }) }] });
});
const mails: Array<{ to: string; text: string }> = [];
beforeEach(() => {
  mails.length = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.stubGlobal("fetch", vi.fn(async (_: unknown, init?: RequestInit) => { const b = JSON.parse(String(init?.body ?? "{}")); if (b.to) mails.push({ to: b.to[0], text: b.text }); return new Response(JSON.stringify({ id: "em" }), { status: 200 }); }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

type W = Awaited<ReturnType<typeof world>>;
type Row = { kind: string; count: number; device: string | null; isNew: boolean; step: string | null; by: string | null; current?: boolean; naming?: boolean; at: number; since: number };
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const settle = (w: W) => w.t.finishAllScheduledFunctions(vi.runAllTimers);
const idOf = (w: W, email: string) => w.t.run(async (ctx) => (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).unique())!._id);
async function password(w: W, email: string) {
  const secret = await new Scrypt().hash(PW), u = await idOf(w, email);
  await w.t.run(async (ctx) => { await ctx.db.patch(u, { emailVerificationTime: 1 }); await ctx.db.insert("authAccounts", { userId: u, provider: "password", providerAccountId: email, secret, emailVerified: email } as never); });
  return u;
}
async function start() { const w = await world(); await password(w, H); return w; }
async function signIn(w: W, email = H, device?: { deviceKey: string; label: string; app?: boolean }) {
  const u = await idOf(w, email);
  const list = () => w.t.run((ctx) => ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", u)).collect());
  const before = new Set((await list()).map((s) => s._id));
  const r = await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signIn", email, password: PW } }) as { tokens?: unknown };
  expect(r.tokens).toBeTruthy();
  const s = (await list()).find((x) => !before.has(x._id))!._id as Id<"authSessions">, as = w.t.withIdentity({ subject: `${u}|${s}` });
  if (device) await as.mutation(api.security.seenDevice, device);
  return { s, as, u };
}
const wrong = (w: W, email = H) => expect(w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signIn", email, password: "not the password" } })).rejects.toThrow(/don't match/);
const all = (w: W) => w.t.run((ctx) => ctx.db.query("signInLog").collect());
const MAC = { deviceKey: "mac-app-key-000000001", label: "Mac app · Studio", app: true }, PHONE = { deviceKey: "iphone-key-0000000001", label: "iPhone app · Phone", app: true }, WEB = { deviceKey: "chrome-key-0000000001", label: "Mac · Chrome" };
type As = Awaited<ReturnType<typeof signIn>>["as"];
const mine = async (as: As, limit?: number) => await as.query(api.signInLog.mine, limit ? { limit } : {}) as { rows: Row[]; more: boolean; team: boolean };

describe("T5.1: what happened, on that login's list only", () => {
  test("three devices and a wrong password: four lines, newest first", async () => {
    const w = await start();
    await signIn(w, H, PHONE); later(60_000);
    await signIn(w, H, MAC); later(60_000);
    const web = await signIn(w, H, WEB); later(60_000);
    await wrong(w); await settle(w);
    const l = await mine(web.as);
    expect(l.rows.map((r) => [r.kind, r.device, r.isNew, !!r.current])).toEqual([
      ["wrong", null, false, false], ["in", "Mac · Chrome", true, true], ["in", "Mac app · Studio", true, false], ["in", "iPhone app · Phone", false, false], // the first ever isn't news
    ]);
    expect(l.team).toBe(true);
    expect((await w.t.withIdentity(await w.t.run(async (ctx) => { const o = (await ctx.db.query("users").collect()).find((u) => u.role === "client")!; const s = await ctx.db.insert("authSessions", { userId: o._id, expirationTime: Date.now() + 1e9 }); return { subject: `${o._id}|${s}` }; })).query(api.signInLog.mine, {}) as { rows: Row[] }).rows).toEqual([]);
  });
  test("a device it knows isn't new; one that never says is a line without a name", async () => {
    const w = await start();
    const a = await signIn(w, H, WEB); await a.as.action(api.auth.signOut, {}); later(60_000);
    const b = await signIn(w, H, WEB); later(60_000);
    await signIn(w); 
    expect((await mine(b.as)).rows[0]).toMatchObject({ kind: "in", device: null, naming: true });
    later(200_000);
    expect((await mine(b.as)).rows.map((r) => [r.kind, r.device, r.by, r.isNew, !!r.naming])).toEqual([["in", null, null, false, false], ["in", "Mac · Chrome", null, false, false], ["out", "Mac · Chrome", "you", false, false], ["in", "Mac · Chrome", null, false, false]]);
  });
  test("signing out still ends the session, and one device signing another out says so", async () => {
    const w = await start();
    const a = await signIn(w, H, WEB), b = await signIn(w, H, PHONE); later(1000);
    await b.as.mutation(api.security.signOutDevice, { sessionId: a.s });
    expect((await mine(b.as)).rows[0]).toMatchObject({ kind: "out", by: "device", device: "Mac · Chrome" });
    await b.as.action(api.auth.signOut, {});
    expect(await w.t.run((ctx) => ctx.db.get(b.s))).toBeNull();
    expect(await w.t.run(async (ctx) => (await ctx.db.query("authRefreshTokens").collect()).filter((x) => x.sessionId === b.s).length)).toBe(0);
    await expect(mine(b.as)).rejects.toThrow();
    await w.t.action(api.auth.signOut, {}); // nobody signed in: nothing to say, and no error
  });
  test("a password change and a reset with an emailed code", async () => {
    const w = await start();
    const a = await signIn(w, H, WEB); later(1000);
    expect(await a.as.action(api.security.changePassword, { current: "wrong password", next: "another long password" })).toEqual({ error: "wrong" });
    await settle(w); later(1000);
    expect(await a.as.action(api.security.changePassword, { current: PW, next: "another long password" })).toEqual({ ok: true });
    expect((await mine(a.as)).rows.map((r) => [r.kind, r.device, r.count])).toEqual([["password", "Mac · Chrome", 1], ["wrong", null, 1], ["in", "Mac · Chrome", 1]]);
    later(1000);
    await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "reset", email: H } });
    const code = /\b(\d{6})\b/.exec(mails.at(-1)!.text)![1];
    await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "reset-verification", email: H, code, newPassword: "a third long password" } });
    expect((await all(w)).filter((r) => r.kind === "password").map((r) => r.by ?? null)).toEqual([null, "reset"]);
  });
  test("the sign-up form with someone's email and a wrong password is a wrong password", async () => {
    const w = await start();
    await expect(w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email: H, password: "not the password" } })).rejects.toThrow();
    await settle(w);
    expect((await all(w)).map((r) => [r.kind, r.count])).toEqual([["wrong", 1]]);
  });
  test("a line that can't be written doesn't stop a sign-in or a sign-out", async () => {
    const w = await start();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const spy = vi.spyOn(await import("../convex/lib/twoStep"), "mustStep").mockRejectedValue(new Error("broken"));
    const a = await signIn(w);
    expect(spy).toHaveBeenCalled(); spy.mockRestore();
    expect(await all(w)).toEqual([]); // no line, but they're in
    await a.as.action(api.auth.signOut, {});
    expect(await w.t.run((ctx) => ctx.db.get(a.s))).toBeNull();
  });
});

describe("the second step", () => {
  test("a right password that never gives it says so, and passing it finishes the line", async () => {
    const w = await start();
    const a = await signIn(w, H, WEB);
    await a.as.mutation(api.secondStep.sendCode, {}); await settle(w);
    const sent = /\b(\d{6})\b/.exec(mails.filter((m) => /code/i.test(m.text)).at(-1)!.text)![1];
    await a.as.mutation(api.secondStep.checkCode, { code: sent });
    const { key } = await a.as.mutation(api.twoStep.startApp, {}) as { key: string };
    await a.as.mutation(api.twoStep.confirmApp, { code: await totpCode(key, counterAt(Date.now())) });
    await a.as.mutation(api.twoStep.newCodes, {});
    expect((await mine(a.as)).rows.map((r) => [r.kind, r.step])).toEqual([["in", null]]); // setting it up isn't a sign-in
    later(120_000);
    const b = await signIn(w);
    await expect(mine(b.as)).rejects.toThrow(/Not allowed/); // owing: nothing to read, nobody to sign out
    await expect(b.as.mutation(api.signInLog.signOutOthers, {})).rejects.toThrow(/Not allowed/);
    expect((await mine(a.as)).rows[0]).toMatchObject({ kind: "in", step: "waiting", device: null });
    later(1000);
    for (let i = 0; i < 2; i++) await b.as.mutation(api.twoStep.enter, { code: "000000" });
    later(1000);
    expect(await b.as.mutation(api.twoStep.enter, { code: await totpCode(key, counterAt(Date.now())) })).toMatchObject({ ok: true });
    await b.as.mutation(api.security.seenDevice, PHONE);
    expect((await mine(b.as)).rows.map((r) => [r.kind, r.step, r.device, r.count])).toEqual([["stepWrong", null, null, 2], ["in", "app", "iPhone app · Phone", 1], ["in", null, "Mac · Chrome", 1]]);
  });
});

describe("two-step sign-in turned off while a sign-in waits (independent review M1)", () => {
  const waiting = async (w: W) => {
    const a = await signIn(w, H, WEB);
    await w.t.run((ctx) => ctx.db.insert("twoStep", { userId: a.u, fails: 0, updatedAt: 0, onAt: 1 } as never));
    await w.t.run((ctx) => ctx.db.insert("stepDoors", { userId: a.u, sessionId: a.s, at: 1 }));
    later(60_000);
    const b = await signIn(w);
    expect((await mine(a.as)).rows[0]).toMatchObject({ step: "waiting" });
    return { a, b };
  };
  test("off for everyone, or for this login: the line stops saying they didn't get in", async () => {
    const w = await start(), { a, b } = await waiting(w);
    process.env.SECOND_STEP_OFF = "1";
    try { expect((await mine(a.as)).rows[0]).toMatchObject({ kind: "in", step: null }); } finally { delete process.env.SECOND_STEP_OFF; }
    expect((await mine(a.as)).rows[0]).toMatchObject({ step: "waiting" });
    await w.t.run((ctx) => ctx.db.insert("secondSteps", { userId: a.u, sessionId: a.s, by: a.s, method: "app", at: Date.now(), tries: 0, updatedAt: 0 } as never));
    await a.as.mutation(api.twoStep.turnOff, {});
    expect((await all(w)).at(-1)!.step).toBeUndefined();
    await b.as.action(api.auth.signOut, {}); later(1000);
    expect((await mine(a.as)).rows.find((r) => r.kind === "in" && !r.current)).toMatchObject({ step: null }); // still true once they've left
  });
  test("one that never got in goes on saying so after it ends", async () => {
    const w = await start(), { a, b } = await waiting(w);
    await a.as.mutation(api.security.signOutDevice, { sessionId: b.s });
    expect((await mine(a.as)).rows.find((r) => r.kind === "in" && !r.current)).toMatchObject({ step: "waiting" });
  });
});

describe("T5.2: nobody else's", () => {
  test("the owner sees their team's sign-ins to this business, and nothing more of theirs", async () => {
    const w = await start();
    const m = await w.t.run(async (ctx) => {
      const biz = (await ctx.db.query("memberships").collect()).find((x) => x.role === "owner")!.businessId, other = await ctx.db.insert("businesses", { name: "Other Films", slug: "other-films", createdAt: 0 } as never);
      const mk = async (email: string, name: string) => { const u = await ctx.db.insert("users", { email, name, role: "team", emailVerificationTime: 1 } as never); await ctx.db.insert("memberships", { businessId: biz, userId: u, email, role: "team", teamRole: "producer", createdAt: Date.now() } as never); return u; };
      const pat = await mk("pat@crew.example", "Pat Crew");
      await ctx.db.insert("signInLog", { userId: pat, kind: "in", at: Date.now(), since: Date.now(), device: "Their other job's laptop", opened: [{ businessId: other, at: Date.now() }] });
      return { biz, pat };
    });
    await password(w, "pat@crew.example");
    later(1000);
    await wrong(w, "pat@crew.example"); await settle(w);
    const pat = await signIn(w, "pat@crew.example", PHONE), me = await signIn(w, H, WEB);
    const t = await me.as.query(api.signInLog.team, {}) as { rows: Array<Record<string, unknown>>; people: number };
    expect(t.rows).toEqual([{ _id: expect.any(String), at: expect.any(Number), who: "Pat Crew", role: "Producer", device: "iPhone app · Phone", isNew: false }]);
    await expect(pat.as.query(api.signInLog.team, {})).rejects.toThrow();
    expect((await mine(pat.as)).team).toBe(false);
    expect((await mine(me.as)).rows.every((r) => r.device === "Mac · Chrome")).toBe(true);
    // Off the team: their sign-ins are no longer this owner's to see.
    await w.t.run(async (ctx) => { const x = (await ctx.db.query("memberships").collect()).find((y) => y.userId === m.pat)!; await ctx.db.patch(x._id, { revokedAt: Date.now() }); });
    expect((await me.as.query(api.signInLog.team, {}) as { rows: unknown[] }).rows).toEqual([]);
  });
  test("an email with no login leaves no trace, and the same job behind", async () => {
    const w = await start();
    const jobs = () => w.t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.name.includes("wrongNoted")).map((j) => j.args[0]));
    await wrong(w, "nobody@nowhere.example"); await wrong(w);
    const got = await jobs();
    expect(got).toEqual([{ userId: null }, { userId: await idOf(w, H) }]);
    await settle(w);
    expect((await all(w)).map((r) => r.kind)).toEqual(["wrong"]);
  });
});

describe("T5.3: 200 wrong passwords", () => {
  test("one line a day, with when they started and stopped, however slowly they come", async () => {
    const w = await start(), u = await idOf(w, H), { internal } = await import("../convex/_generated/api");
    const from = Date.now();
    for (let i = 0; i < 200; i++) { await w.t.mutation(internal.signInLog.wrongNoted, { userId: u }); later(1000); }
    expect((await all(w)).map((r) => [r.kind, r.count, r.since, r.at])).toEqual([["wrong", 200, from, from + 199_000]]);
    for (let i = 0; i < 23; i++) { later(3_660_000); await w.t.mutation(internal.signInLog.wrongNoted, { userId: u }); }
    expect((await all(w)).map((r) => r.count)).toEqual([223]);
    later(3_660_000);
    await w.t.mutation(internal.signInLog.wrongNoted, { userId: u });
    expect((await all(w)).map((r) => r.count)).toEqual([223, 1]);
    await w.t.run(async (ctx) => { const r = (await ctx.db.query("signInLog").collect())[1]!; await ctx.db.patch(r._id, { count: 1000 }); });
    await w.t.mutation(internal.signInLog.wrongNoted, { userId: u });
    expect((await all(w))[1]!.count).toBe(1000);
  });
});

describe("T5.4: Sign out everywhere else", () => {
  test("every other device is out at once, this one stays; pages go with what opened them", async () => {
    const w = await start();
    const web = await signIn(w, H, WEB), phone = await signIn(w, H, PHONE), quiet = await signIn(w), mac = await signIn(w, H, MAC);
    const page = async (parent: Id<"authSessions">, usedAt: number) => w.t.run(async (ctx) => { const c = await ctx.db.insert("authSessions", { userId: web.u, expirationTime: Date.now() + 1e9 }); await ctx.db.insert("appHandoffs", { userId: web.u, parentSessionId: parent, childSessionId: c, codeHash: `h${usedAt}`, createdAt: 0, expiresAt: 0, usedAt } as never); return c; });
    const mine1 = await page(mac.s, 1), mine2 = await page(mac.s, 2), theirs = await page(phone.s, 3);
    later(1000);
    const here = w.t.withIdentity({ subject: `${web.u}|${mine1}` });
    expect(await here.mutation(api.signInLog.signOutOthers, {})).toEqual({ count: 4, more: false });
    const live = await w.t.run(async (ctx) => { const o: Record<string, boolean> = {}; for (const [k, s] of Object.entries({ web: web.s, phone: phone.s, quiet: quiet.s, mac: mac.s, mine1, mine2, theirs })) o[k] = !!(await ctx.db.get(s)); return o; });
    expect(live).toEqual({ web: false, phone: false, quiet: false, mac: true, mine1: true, mine2: false, theirs: false });
    await expect(mine(web.as)).rejects.toThrow();
    expect((await mine(here as As)).rows[0]).toMatchObject({ kind: "out", by: "others", count: 4 }); // the three above, and the one this practice login starts with
    expect(await here.mutation(api.signInLog.signOutOthers, {})).toEqual({ count: 0, more: false });
    expect((await all(w)).filter((r) => r.by === "others")).toHaveLength(1);
  });
  test("what hung off the ended ones goes too, however much; another browser's page counts as the device it is", async () => {
    const w = await start(), a = await signIn(w, H, WEB), b = await signIn(w, H, PHONE);
    const other = await w.t.run(async (ctx) => {
      for (let i = 0; i < 4500; i++) await ctx.db.insert("authRefreshTokens", { sessionId: b.s, expirationTime: 1 });
      const c = await ctx.db.insert("authSessions", { userId: a.u, expirationTime: Date.now() + 1e9 });
      await ctx.db.insert("appHandoffs", { userId: a.u, parentSessionId: a.s, childSessionId: c, codeHash: "x", createdAt: 0, expiresAt: 0, usedAt: 1 });
      await ctx.db.insert("sessionDevices", { userId: a.u, sessionId: c, deviceKey: "copied-key-0000000001", label: "Windows PC · Firefox", firstSeen: 0, lastSeen: 0 });
      for (const s of await ctx.db.query("authSessions").collect()) if (s.userId === a.u && s._id !== a.s && s._id !== b.s && s._id !== c) await ctx.db.delete(s._id);
      return c;
    });
    later(1000);
    expect(await a.as.mutation(api.signInLog.signOutOthers, {})).toEqual({ count: 2, more: false });
    expect(await w.t.run(async (ctx) => [await ctx.db.get(b.s), await ctx.db.get(other)])).toEqual([null, null]);
    await settle(w);
    const left = await w.t.run(async (ctx) => ({ tokens: (await ctx.db.query("authRefreshTokens").collect()).filter((x) => x.sessionId !== a.s).length, ties: (await ctx.db.query("appHandoffs").collect()).length, devices: (await ctx.db.query("sessionDevices").collect()).filter((d) => d.userId === a.u).map((d) => d.sessionId) }));
    expect(left).toEqual({ tokens: 0, ties: 0, devices: [a.s] });
  });
  test("more than one round's worth all go", async () => {
    const w = await start(), a = await signIn(w, H, WEB);
    await w.t.run(async (ctx) => { for (let i = 0; i < 1100; i++) await ctx.db.insert("authSessions", { userId: a.u, expirationTime: Date.now() + 1e9 }); });
    later(1000);
    expect(await a.as.mutation(api.signInLog.signOutOthers, {})).toMatchObject({ more: true }); await settle(w);
    expect((await mine(a.as)).rows[0]).toMatchObject({ by: "others", count: null });
    expect(await w.t.run(async (ctx) => (await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", a.u)).collect()).map((s) => s._id))).toEqual([a.s]);
  });
});

test("90 days, then gone; the page takes a page at a time", async () => {
  const w = await start(), u = await idOf(w, H), day = 86_400_000, { internal } = await import("../convex/_generated/api");
  await w.t.run(async (ctx) => { for (let i = 0; i < 95; i++) await ctx.db.insert("signInLog", { userId: u, kind: "in", at: Date.now() - i * day - 1000, since: Date.now() - i * day - 1000, device: "x" }); });
  const a = await signIn(w, H, WEB);
  expect(await mine(a.as)).toMatchObject({ more: true });
  expect((await mine(a.as)).rows).toHaveLength(20);
  expect((await mine(a.as, 300)).rows).toHaveLength(91);
  expect(await w.t.mutation(internal.signInLog.purge, {})).toBe(5);
  expect(await all(w)).toHaveLength(91);
});

test("the words on the page", () => {
  const now = new Date(2026, 11, 23, 15, 0).getTime(), at = new Date(2026, 11, 23, 14, 5).getTime();
  vi.setSystemTime(now);
  expect(whenText(at, now)).toBe("Today, 2:05 PM");
  expect(whenText(at - 86_400_000, now)).toBe("Yesterday, 2:05 PM");
  const line = (x: Partial<Row>) => { const t = lineText({ _id: "x", kind: "in", at, since: at, count: 1, many: false, device: "Mac · Chrome", isNew: false, step: null, by: null, current: false, naming: false, ...x } as never); return [t.title, t.meta, t.chip?.text]; };
  expect(line({})).toEqual(["Signed in", "Mac · Chrome · Today, 2:05 PM", undefined]);
  expect(line({ isNew: true, step: "app" })).toEqual(["Signed in", "Mac · Chrome · Today, 2:05 PM · Passed with the authenticator app", "New device"]);
  expect(line({ step: "waiting", device: null })[0]).toBe("Right password, no second step");
  expect(line({ kind: "wrong", device: null, count: 12, since: at - 600_000 })).toEqual(["Wrong password, 12 times", "Today, 1:55 PM to 2:05 PM", undefined]);
  expect(line({ kind: "out", by: "others", device: null, count: 3 })).toEqual(["Signed out everywhere else", "3 devices · Today, 2:05 PM", undefined]);
  expect(line({ device: null })[1]).toMatch(/^A device that didn't say which it is/);
});
