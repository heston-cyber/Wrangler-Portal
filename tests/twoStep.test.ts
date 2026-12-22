// Two-step sign-in (MF, Dec 22): the tests of the plan Heston approved (MF-T1 … T10). T1's list is every function of the
// access matrix. What a second step is, passkeys and the emailed first code: secondStep.test.ts.
import { liveIosDevices } from "../convex/lib/appPush";
import { sha256Hex } from "../convex/lib/hash";
import { convexTest } from "convex-test";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { counterAt, totpCode } from "../convex/lib/totp";
import { argsFor, call, modules, publicFunctions, setup } from "./matrix";

const FROM = "2020-01-01", DAY = 86_400_000;
beforeAll(async () => {
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://example.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.PLATFORM_ADMINS = "admin@x.example";
  const { generateKeyPairSync } = await import("node:crypto");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.JWT_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.JWKS = JSON.stringify({ keys: [{ use: "sig", alg: "RS256", ...pair.publicKey.export({ format: "jwk" }) }] });
});
let mails: Array<{ to: string; subject: string; text: string }> = [];
beforeEach(() => {
  mails = [];
  vi.stubGlobal("fetch", async (u: unknown, i?: { body?: string }) => {
    if (!String(u).includes("resend")) return new Response("{}", { status: 500 });
    const m = JSON.parse(i?.body ?? "{}"); mails.push({ to: String(m.to), subject: m.subject, text: m.text });
    return new Response(JSON.stringify({ id: "m" }), { status: 200 });
  });
  process.env.SECOND_STEP_FROM = FROM; delete process.env.SECOND_STEP_OFF;
});
afterEach(() => { delete process.env.SECOND_STEP_FROM; delete process.env.SECOND_STEP_OFF; vi.useRealTimers(); }); // fetch stays stubbed: an email still on its way must not go looking for the real one

type T = ReturnType<typeof convexTest>;
/** Two businesses. Olive owns the first and is a client of the second; Omar owns the second; Tess works for the first only,
 *  Theo for both; Cleo is a client, Val a vendor; Ada is the platform's admin. */
async function world() {
  const t = convexTest(schema, modules);
  const w = await t.run(async (ctx) => {
    const one = await ctx.db.insert("businesses", { slug: "one", name: "One Films", createdAt: 0 }), two = await ctx.db.insert("businesses", { slug: "two", name: "Two Films", createdAt: 0 });
    const mk = async (name: string, role: "owner" | "team" | "client" | "vendor" | "admin", places: Array<[Id<"businesses">, "owner" | "team" | "client" | "vendor"]>) => {
      const email = `${name}@x.example`, u = await ctx.db.insert("users", { email, name, role, emailVerificationTime: 0 });
      const m = [];
      for (const [businessId, r] of places) m.push(await ctx.db.insert("memberships", { businessId, email, userId: u, role: r, ...(r === "team" ? { teamRole: "producer" as const } : {}), createdAt: m.length }));
      return { u, m, email, sub: `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 30 * DAY })}` };
    };
    return { one, two, olive: await mk("olive", "owner", [[one, "owner"], [two, "client"]]), omar: await mk("omar", "owner", [[two, "owner"]]), tess: await mk("tess", "team", [[one, "team"]]), theo: await mk("theo", "team", [[one, "team"], [two, "team"]]), cleo: await mk("cleo", "client", [[one, "client"]]), val: await mk("val", "vendor", [[one, "vendor"]]), ada: await mk("admin", "admin", []) };
  });
  const as = (p: { sub: string }) => t.withIdentity({ subject: p.sub });
  const again = async (p: { u: Id<"users"> }) => ({ u: p.u, sub: `${p.u}|${await t.run((ctx) => ctx.db.insert("authSessions", { userId: p.u, expirationTime: Date.now() + 30 * DAY }))}` });
  return { t, w, as, again };
}
/** As the emailed first code would leave it (secondStep.test.ts checks the email itself). */
const proveByEmail = (t: T, p: { u: Id<"users">; sub: string }) => t.run(async (ctx) => {
  const sessionId = p.sub.split("|")[1] as Id<"authSessions">, r = await ctx.db.query("secondSteps").withIndex("by_session", (q) => q.eq("sessionId", sessionId)).unique();
  if (r) await ctx.db.patch(r._id, { method: "email", at: Date.now() }); else await ctx.db.insert("secondSteps", { userId: p.u, sessionId, method: "email", at: Date.now(), tries: 0, updatedAt: Date.now() });
});
/** Sets up an authenticator app and turns two-step sign-in on. */
async function turnOn(t: T, p: { u: Id<"users">; sub: string }) {
  const me = t.withIdentity({ subject: p.sub });
  await proveByEmail(t, p);
  const { key } = await me.mutation(api.twoStep.startApp, {});
  expect(await me.mutation(api.twoStep.confirmApp, { code: await totpCode(key, counterAt(Date.now())) })).toEqual({ ok: true });
  const { codes } = await me.mutation(api.twoStep.newCodes, {});
  return { key, codes };
}
const next = async (key: string, by = 1) => totpCode(key, counterAt(Date.now()) + by); // the code for the window after the one used
const later = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + ms); };

describe("MF-T1: a password alone opens nothing", () => {
  // What a sign-in that owes its second step may still use: finding that out, passing it, leaving, and the page the app opens for it.
  const DOOR = new Set(["users.me", "secondStep.state", "secondStep.sendCode", "secondStep.checkCode", "passkeys.stepOptions", "passkeys.step", "passkeys.registerOptions", "passkeys.register", "twoStep.mine", "twoStep.startApp", "twoStep.confirmApp", "twoStep.newCodes", "twoStep.keptCodes", "twoStep.enter",
    "twoStep.removeApp", "twoStep.removeKey", "twoStep.turnOff", "appHandoff.start", "appHandoff.endPages", "appDevices.unregisterDevice"]);
  for (const who of ["ownerSub", "producerSub", "editorSub", "bookkeeperSub"] as const) test(`${who}: every function answers as it does signed out`, async () => {
    const one = await setup(), two = await setup();
    // The matrix's owner gets its owner membership from its email elsewhere; here it is given one.
    await one.t.run(async (ctx) => { const u = ctx.db.normalizeId("users", one.ids.ownerSub.split("|")[0]!)!; const me = (await ctx.db.get(u))!; if (!(await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", me.email!)).first())) await ctx.db.insert("memberships", { businessId: one.ids.businessId, email: me.email!, userId: u, role: "owner", createdAt: 0 }); });
    const table = argsFor(one.ids), open = argsFor(two.ids);
    const owing = one.t.withIdentity({ subject: one.ids[who] });
    expect(await owing.query(api.users.me, {})).toMatchObject({ role: null, allowed: false, step: "setup" });
    const said = async (as: unknown, f: { ref: unknown }, args: Record<string, unknown>) => {
      try { return { r: JSON.stringify(await call(as as never, f.ref, args, "")) ?? "null" }; }
      catch (e) { return { e: String((e as { data?: unknown }).data ?? (e as Error).message).split("\n")[0]! }; }
    };
    const bad: string[] = [];
    for (const f of publicFunctions()) {
      if (DOOR.has(f.key)) continue;
      const mine = await said(owing, f, table[f.key]!), out = await said(two.t, f, open[f.key]!);
      const refused = "e" in mine && /Sign in first|Not allowed|Confirm it's you first|^That file isn't available\.$/.test(mine.e!);
      // Not refused: then only what a visitor with no login gets from the same call (ids and times differ between the two).
      const plain = (s: string) => s.replace(/"[^"]*;[a-zA-Z_]+"/g, "id").replace(/\d{10,}/g, "n").replace(/[0-9a-f]{24,}/g, "t");
      if (!refused && !("r" in mine && "r" in out && plain(mine.r!) === plain(out.r!)) && !("e" in mine && "e" in out && plain(mine.e!) === plain(out.e!))) bad.push(`${f.key}: ${JSON.stringify(mine).slice(0, 160)} | signed out: ${JSON.stringify(out).slice(0, 120)}`);
    }
    expect(bad).toEqual([]);
  }, 60_000);

  test("the platform's admin too, and passing opens the pages", async () => {
    const { t, w, as } = await world();
    await expect(as(w.ada).query(api.platform.overview, {})).rejects.toThrow(/Not allowed/);
    expect(await as(w.ada).query(api.users.me, {})).toMatchObject({ role: null, step: "setup" });
    await turnOn(t, w.ada);
    expect(await as(w.ada).query(api.users.me, {})).toMatchObject({ role: "admin" });
    expect(await as(w.ada).query(api.platform.overview, {})).toBeTruthy();
  });
});

/** Runs what was scheduled (the emails), and settles. */
const settle = async (t: T) => { for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 5)); await t.finishInProgressScheduledFunctions(); } };
const door = (t: T, p: { u: Id<"users"> }) => t.run((ctx) => ctx.db.query("stepDoors").withIndex("by_user", (q) => q.eq("userId", p.u)).collect());

describe("who is asked (MF-T5, T8, T10)", () => {
  test("clients, vendors and guests are never asked; nor is anyone before the date, or with it switched off", async () => {
    const { w, as } = await world();
    expect(await as(w.cleo).query(api.users.me, {})).toMatchObject({ role: "client" });
    expect(await as(w.val).query(api.users.me, {})).toMatchObject({ role: "vendor" });
    for (const p of [w.olive, w.tess, w.ada]) expect(await as(p).query(api.users.me, {})).toMatchObject({ step: "setup" });
    process.env.SECOND_STEP_FROM = "2999-01-01";
    expect(await as(w.olive).query(api.users.me, {})).toMatchObject({ role: "owner" });
    expect((await as(w.olive).query(api.twoStep.mine, {})).required).toMatchObject({ now: false });
    expect((await as(w.cleo).query(api.twoStep.mine, {})).required).toBeNull();
    delete process.env.SECOND_STEP_FROM;
    expect(await as(w.olive).query(api.users.me, {})).toMatchObject({ role: "owner" });
    process.env.SECOND_STEP_FROM = "not a date"; // typed wrong: it holds rather than quietly not asking
    expect(await as(w.olive).query(api.users.me, {})).toMatchObject({ step: "setup" });
    process.env.SECOND_STEP_OFF = "1";
    expect(await as(w.olive).query(api.users.me, {})).toMatchObject({ role: "owner" });
  });

  test("T5: an owner of one business and client of another is asked once, and switching business doesn't get around it", async () => {
    const { t, w, as, again } = await world();
    const { key } = await turnOn(t, w.olive);
    const phone = await again(w.olive);
    await expect(as(phone).mutation(api.switcher.go, { placeId: w.olive.m[1]! } as never)).rejects.toThrow();
    expect(await as(phone).query(api.users.me, {})).toMatchObject({ step: "ask", role: null });
    expect(await as(phone).mutation(api.twoStep.enter, { code: await next(key) })).toEqual({ ok: true });
    expect(await as(phone).query(api.users.me, {})).toMatchObject({ role: "owner" });
    await t.run((ctx) => ctx.db.insert("sessionPlaces", { sessionId: phone.sub.split("|")[1] as Id<"authSessions">, userId: w.olive.u, membershipId: w.olive.m[1]!, at: 0 }));
    expect(await as(phone).query(api.users.me, {})).toMatchObject({ role: "client" });
  });

  test("a client who turns it on is asked, whatever the date says; turning it off lets them in with a password again", async () => {
    const { t, w, as, again } = await world();
    delete process.env.SECOND_STEP_FROM;
    await turnOn(t, w.cleo);
    const phone = await again(w.cleo);
    expect(await as(phone).query(api.users.me, {})).toMatchObject({ step: "ask" });
    await as(w.cleo).mutation(api.twoStep.turnOff, {});
    expect(await as(phone).query(api.users.me, {})).toMatchObject({ role: "client" });
    expect(await as(w.cleo).query(api.twoStep.mine, {})).toMatchObject({ on: false, app: null, codes: null });
  });

  test("T10: the date taken away again: everyone who was only required gets in with a password, and nothing of theirs is lost", async () => {
    const { t, w, as, again } = await world();
    delete process.env.SECOND_STEP_FROM;
    expect(await as(await again(w.omar)).query(api.users.me, {})).toMatchObject({ role: "owner" });
    process.env.SECOND_STEP_FROM = FROM;
    await turnOn(t, w.omar);
    process.env.SECOND_STEP_OFF = "1";
    expect(await as(await again(w.omar)).query(api.users.me, {})).toMatchObject({ role: "owner" });
    delete process.env.SECOND_STEP_OFF;
    expect(await as(w.omar).query(api.twoStep.mine, {})).toMatchObject({ on: true, codes: { left: 10 } });
  });
});

describe("codes (MF-T3)", () => {
  test("a code works once, an old one never, and one from another login's app not at all", async () => {
    const { t, w, as, again } = await world();
    const { key } = await turnOn(t, w.olive), { key: other } = await turnOn(t, w.omar);
    const phone = await again(w.olive), used = await totpCode(key, counterAt(Date.now()));
    expect(await as(phone).mutation(api.twoStep.enter, { code: used })).toEqual({ ok: false, left: 4 }); // it proved the app a moment ago
    const code = await next(key);
    expect(await as(phone).mutation(api.twoStep.enter, { code })).toEqual({ ok: true });
    const mac = await again(w.olive);
    expect(await as(mac).mutation(api.twoStep.enter, { code })).toMatchObject({ ok: false });
    expect(await as(mac).mutation(api.twoStep.enter, { code: await totpCode(key, counterAt(Date.now()) - 4) })).toMatchObject({ ok: false });
    expect(await as(mac).mutation(api.twoStep.enter, { code: await next(other) })).toMatchObject({ ok: false });
    expect(await as(mac).query(api.users.me, {})).toMatchObject({ step: "ask" });
  });

  test("five wrong ones start a 15-minute wait that even the right code can't skip; the person is emailed; then it opens", async () => {
    const { t, w, as, again } = await world();
    const { key, codes } = await turnOn(t, w.olive);
    const phone = await again(w.olive), mac = await again(w.olive);
    for (const left of [4, 3]) expect(await as(phone).mutation(api.twoStep.enter, { code: "000000" })).toEqual({ ok: false, left });
    for (const left of [2, 1]) expect(await as(mac).mutation(api.twoStep.enter, { code: "AAAA-AAAA-AAAA" })).toEqual({ ok: false, left }); // counted for the login, not the device
    const r = await as(mac).mutation(api.twoStep.enter, { code: "000000" }) as { until: number };
    expect(Math.round((r.until - Date.now()) / 60_000)).toBe(15);
    expect(await as(phone).mutation(api.twoStep.enter, { code: await next(key) })).toMatchObject({ ok: false, until: r.until });
    expect(await as(phone).mutation(api.twoStep.enter, { code: codes[0]! })).toMatchObject({ ok: false, until: r.until });
    await settle(t);
    expect(mails.some((m) => m.to.includes("olive") && /Entered five wrong codes/.test(m.text))).toBe(true);
    later(16 * 60_000);
    expect(await as(phone).mutation(api.twoStep.enter, { code: await totpCode(key, counterAt(Date.now())) })).toEqual({ ok: true });
  });

  test("after 25 wrong ones in a row, each wait is two hours", async () => {
    const { t, w, as, again } = await world();
    await turnOn(t, w.olive);
    await t.run(async (ctx) => { const r = (await ctx.db.query("twoStep").first())!; await ctx.db.patch(r._id, { fails: 24 }); });
    const r = await as(await again(w.olive)).mutation(api.twoStep.enter, { code: "000000" }) as { until: number };
    expect(Math.round((r.until - Date.now()) / 60_000)).toBe(120);
  });

  test("something that isn't a code isn't counted; keys and codes are never in the database as they are", async () => {
    const { t, w, as, again } = await world();
    const { key, codes } = await turnOn(t, w.olive);
    const phone = await again(w.olive);
    expect(await as(phone).mutation(api.twoStep.enter, { code: "12345" })).toEqual({ ok: false, form: true });
    const all = await t.run(async (ctx) => JSON.stringify([await ctx.db.query("twoStep").collect(), await ctx.db.query("secondSteps").collect(), await ctx.db.query("auditLog").collect()]));
    for (const s of [key, ...codes, ...codes.map((c) => c.replace(/-/g, ""))]) expect(all).not.toContain(s);
    expect(JSON.stringify(await as(phone).query(api.twoStep.mine, {}))).not.toContain(key);
  });
});

describe("setting it up, and taking it off", () => {
  test("the first way needs the emailed code; after that the inbox and the password together change nothing (MF-T2)", async () => {
    const { t, w, as, again } = await world();
    await expect(as(w.olive).mutation(api.twoStep.startApp, {})).rejects.toThrow(/Confirm it's you/);
    await turnOn(t, w.olive);
    // Someone who holds the inbox: "Forgot my password" signs them in. They still owe the step, get no code by email, and an
    // emailed code wouldn't count if they had one.
    const thief = await again(w.olive);
    await expect(as(thief).mutation(api.secondStep.sendCode, {})).rejects.toThrow(/only works before/);
    await proveByEmail(t, thief);
    await expect(as(thief).mutation(api.twoStep.startApp, {})).rejects.toThrow(/Confirm it's you/);
    await expect(as(thief).mutation(api.twoStep.newCodes, {})).rejects.toThrow(/Confirm it's you/);
    await expect(as(thief).mutation(api.twoStep.turnOff, {})).rejects.toThrow(/Confirm it's you/);
    await expect(t.withIdentity({ subject: thief.sub }).query(internal.handBack.forRegister, {})).rejects.toThrow(/Not allowed/);
    expect(await as(thief).query(api.users.me, {})).toMatchObject({ step: "ask", role: null });
    await settle(t);
  });

  test("the last way can't be taken off by someone who has to have one; taking off a spare asks every other device again", async () => {
    const { t, w, as, again } = await world();
    const { key } = await turnOn(t, w.olive), phone = await again(w.olive);
    await as(phone).mutation(api.twoStep.enter, { code: await next(key) });
    await expect(as(w.olive).mutation(api.twoStep.removeApp, {})).rejects.toThrow(/at least one/);
    await expect(as(w.olive).mutation(api.twoStep.turnOff, {})).rejects.toThrow(/at least one/);
    await t.withIdentity({ subject: w.olive.sub }).mutation(internal.handBack.addPasskey, { id: "k1", publicKey: "p", counter: 0, device: "Mac" });
    expect(await door(t, w.olive)).toHaveLength(2);
    await as(w.olive).mutation(api.twoStep.removeApp, {});
    expect(await as(w.olive).query(api.twoStep.mine, {})).toMatchObject({ on: true, app: null, passkeys: [{ id: "k1" }] });
    expect(await as(w.olive).query(api.users.me, {})).toMatchObject({ role: "owner" });
    expect(await as(phone).query(api.users.me, {})).toMatchObject({ step: "ask" });
    await expect(as(w.olive).mutation(api.twoStep.removeKey, { id: "k1" })).rejects.toThrow(/at least one/);
    await expect(as(w.olive).mutation(api.handBack.removePasskey, { id: "k1" })).rejects.toThrow(/Settings › Security/);
  });

  test("a square left open for over 15 minutes is no use, and new recovery codes end the old ones", async () => {
    const { t, w, as, again } = await world();
    const { codes, key } = await turnOn(t, w.olive);
    const { codes: fresh } = await as(w.olive).mutation(api.twoStep.newCodes, {});
    expect(new Set([...codes, ...fresh]).size).toBe(20);
    const phone = await again(w.olive);
    expect(await as(phone).mutation(api.twoStep.enter, { code: codes[0]! })).toMatchObject({ ok: false });
    expect(await as(phone).mutation(api.twoStep.enter, { code: fresh[0]!.toLowerCase().replace(/-/g, " ") })).toEqual({ ok: true, left: 9 });
    const { key: k2 } = await as(phone).mutation(api.twoStep.startApp, {});
    later(16 * 60_000);
    await as(phone).mutation(api.twoStep.enter, { code: await totpCode(key, counterAt(Date.now())) });
    expect(await as(phone).mutation(api.twoStep.confirmApp, { code: await totpCode(k2, counterAt(Date.now())) })).toEqual({ error: "expired" });
  });
});

describe("the app and its pages (MF-T6), and asking again (MF-T9)", () => {
  test("T6: the app may open the page that asks; passing there passes for the app, and the next page isn't asked", async () => {
    const { t, w, as, again } = await world();
    const { key } = await turnOn(t, w.olive), app = await again(w.olive);
    const open = async () => {
      const { code } = await as(app).mutation(api.appHandoff.start, {});
      const r = await t.mutation(internal.appHandoff.redeem, { code }) as { sessionId: string };
      return { sub: `${w.olive.u}|${r.sessionId}` };
    };
    const page = await open();
    expect(await as(page).query(api.users.me, {})).toMatchObject({ step: "ask" });
    await expect(as(app).mutation(api.appDevices.registerDevice, { platform: "ios", token: "a".repeat(64), appVersion: "1.0" })).rejects.toThrow(/Not allowed/);
    expect(await as(page).mutation(api.twoStep.enter, { code: await next(key) })).toEqual({ ok: true });
    expect(await as(app).query(api.users.me, {})).toMatchObject({ role: "owner" });
    expect(await as(await open()).query(api.users.me, {})).toMatchObject({ role: "owner" });
    expect(await door(t, w.olive)).toHaveLength(2); // the first device's and the app's, not one for each page
  });

  test("T9: risky actions ask again once the last check is over ten minutes old; someone without two-step isn't asked", async () => {
    const { t, w, as } = await world();
    const { key } = await turnOn(t, w.olive), me = as(w.olive);
    await me.mutation(api.team.setPerm, { membershipId: w.tess.m[0]!, perm: "docs", on: false });
    later(11 * 60_000);
    expect(await me.query(api.users.me, {})).toMatchObject({ role: "owner" }); // still in
    for (const [f, a] of [[api.team.invite, { email: "new@x.example", role: "editor" }], [api.team.setRole, { membershipId: w.tess.m[0]!, role: "editor" }], [api.yourData.requestExport, {}], [api.yourData.scheduleDeletion, { typedName: "One Films" }], [api.accountDeletion.deleteMine, { typed: "x" }], [api.twoStep.resetMember, { membershipId: w.tess.m[0]! }], [api.twoStep.removeApp, {}]] as const)
      await expect(me.mutation(f as never, a as never), String(a)).rejects.toThrow(/Confirm it's you first|deleted|business/i);
    for (const [f, a] of [[api.portalKeys.createKey, {}], [api.security.changePassword, { current: "x", next: "yyyyyyyyyyyy" }], [api.security.startEmailChange, { newEmail: "n@x.example", current: "x" }]] as const)
      await expect(me.action(f as never, a as never)).rejects.toThrow(/Confirm it's you first/);
    await me.mutation(api.twoStep.enter, { code: await totpCode(key, counterAt(Date.now())) });
    expect(await me.action(api.portalKeys.createKey, {})).toHaveProperty("key");
    delete process.env.SECOND_STEP_FROM;
    expect(await as(w.omar).action(api.portalKeys.createKey, {})).toHaveProperty("key");
  });

  test("review 9, 10: putting someone on a project, and finishing an email change, ask again too", async () => {
    const { t, w, as } = await world();
    await turnOn(t, w.olive);
    const projectId = await t.run(async (ctx) => ctx.db.insert("projects", { businessId: w.one, name: "P", createdAt: 0 } as never));
    later(11 * 60_000);
    await expect(as(w.olive).mutation(api.team.assign, { projectId, userIds: [w.tess.u] })).rejects.toThrow(/Confirm it's you first/);
    await expect(as(w.olive).mutation(api.security.confirmEmailChange, { code: "123456" })).rejects.toThrow(/Confirm it's you first/);
  });

  test("review 3: a secret of its own; replacing the sign-in key then changes nothing, and losing both is said, not counted as wrong codes", async () => {
    const { t, w, as, again } = await world(), was = process.env.JWT_PRIVATE_KEY;
    try {
      const old = await turnOn(t, w.olive); // before the site had one
      process.env.TWO_STEP_KEY = "k".repeat(40);
      const now = await turnOn(t, w.tess);
      expect(await as(await again(w.olive)).mutation(api.twoStep.enter, { code: await next(old.key) })).toEqual({ ok: true });
      expect(await as(await again(w.olive)).mutation(api.twoStep.enter, { code: old.codes[0]! })).toEqual({ ok: true, left: 9 });
      process.env.JWT_PRIVATE_KEY = "z".repeat(40);
      expect(await as(await again(w.tess)).mutation(api.twoStep.enter, { code: await next(now.key) })).toEqual({ ok: true });
      expect(await as(await again(w.tess)).mutation(api.twoStep.enter, { code: now.codes[0]! })).toEqual({ ok: true, left: 9 });
      process.env.TWO_STEP_KEY = "q".repeat(40); // olive's authenticator had moved to the site's own secret when it was used
      const lost = await again(w.olive);
      for (let i = 0; i < 6; i++) expect(await as(lost).mutation(api.twoStep.enter, { code: i % 2 ? old.codes[1]! : "123456" })).toEqual({ ok: false, lost: true });
      expect((await as(lost).query(api.twoStep.mine, {})).waitUntil).toBeNull();
    } finally { process.env.JWT_PRIVATE_KEY = was; delete process.env.TWO_STEP_KEY; }
    await settle(t);
  });

  test("review 1, 2, 4, 5: the join link sees nobody at the door; codes are asked about until kept; a phone at the door hears nothing; a half set-up member can be reset", async () => {
    const { t, w, as, again } = await world();
    const { key } = await turnOn(t, w.olive);
    expect((await as(w.olive).query(api.twoStep.mine, {})).codes).toMatchObject({ kept: false });
    await as(w.olive).mutation(api.twoStep.keptCodes, {});
    expect((await as(w.olive).query(api.twoStep.mine, {})).codes).toMatchObject({ kept: true });
    const token = "j".repeat(43);
    await t.run(async (ctx) => { await ctx.db.insert("teamInvites", { businessId: w.two, email: w.olive.email, teamRole: "editor", tokenHash: await sha256Hex(`team-invite:${token}`), invitedBy: "Omar", createdAt: Date.now(), sentAt: Date.now(), expiresAt: Date.now() + DAY } as never); });
    const phone = await again(w.olive), sessionId = phone.sub.split("|")[1] as Id<"authSessions">;
    await t.run(async (ctx) => { await ctx.db.insert("appDevices", { userId: w.olive.u, sessionId, platform: "ios", token: "t", lastSeenAt: 0, appVersion: "1" }); });
    const hears = () => t.run(async (ctx) => (await liveIosDevices(ctx as never, w.olive.u)).length);
    expect((await as(phone).query(api.team.joinPage, { token }) as { invite: unknown }).invite).toBeNull();
    expect(await hears()).toBe(0);
    await as(phone).mutation(api.twoStep.enter, { code: await next(key) });
    expect((await as(phone).query(api.team.joinPage, { token }) as { invite: unknown }).invite).toBeTruthy();
    expect(await hears()).toBe(1);
    await proveByEmail(t, w.tess);
    const half = await as(w.tess).mutation(api.twoStep.startApp, {});
    await as(w.tess).mutation(api.twoStep.confirmApp, { code: await totpCode(half.key, counterAt(Date.now())) }); // and left before the codes
    expect(await as(w.olive).query(api.team.member, { membershipId: w.tess.m[0]! })).toMatchObject({ twoStep: true });
    await settle(t);
  });

  test("security M1, L5: a reset someone talked support into shows on every device that's still in, and any of them stops it; one whose email never went clears itself", async () => {
    const { t, w, as, again } = await world();
    await turnOn(t, w.ada); await turnOn(t, w.olive);
    const door = await again(w.olive);
    await as(w.ada).mutation(api.twoStep.adminReset, { email: w.olive.email });
    expect((await as(w.olive).query(api.twoStep.mine, {})).resetDue).toBeTruthy();
    expect(await as(door).query(api.twoStep.mine, {})).toMatchObject({ resetDue: null, codes: null, app: null, passkeys: [] }); // L2: whoever only has the password isn't told
    await expect(as(door).mutation(api.twoStep.stopMine, {})).rejects.toThrow(/Not allowed/);
    await as(w.olive).mutation(api.twoStep.stopMine, {});
    expect((await as(w.olive).query(api.twoStep.mine, {})).resetDue).toBeNull();
    const due = Date.now() - 1000;
    await t.run(async (ctx) => { const r = (await ctx.db.query("twoStep").withIndex("by_user", (q) => q.eq("userId", w.olive.u)).unique())!; await ctx.db.patch(r._id, { resetDue: due, resetHash: undefined }); });
    await t.mutation(internal.twoStep.runReset, { userId: w.olive.u, due });
    expect(await as(w.olive).query(api.twoStep.mine, {})).toMatchObject({ resetDue: null, on: true, app: { at: expect.any(Number) } });
    await settle(t);
  });

  test("security M3, L7: another page of the same sign-in can't use the ten minutes, though the door is open to it; the hand-back PIN asks too", async () => {
    const { t, w, as, again } = await world();
    const { key } = await turnOn(t, w.olive), app = await again(w.olive);
    await as(app).mutation(api.twoStep.enter, { code: await next(key) });
    const { code } = await as(app).mutation(api.appHandoff.start, {}), r = await t.mutation(internal.appHandoff.redeem, { code }) as { sessionId: string }, page = { sub: `${w.olive.u}|${r.sessionId}` };
    expect(await as(page).query(api.users.me, {})).toMatchObject({ role: "owner" });
    expect(await as(page).query(api.secondStep.state, {})).toMatchObject({ passed: false, proved: false });
    for (const [f, a] of [[api.twoStep.startApp, {}], [api.twoStep.newCodes, {}], [api.handBack.setPin, { pin: "1234" }]] as const) await expect(as(page).mutation(f as never, a as never)).rejects.toThrow(/Confirm it's you/);
    await expect(t.withIdentity({ subject: page.sub }).query(internal.handBack.forRegister, {})).rejects.toThrow(/Confirm it's you/); // a passkey hands a phone back too
    expect(await as(app).mutation(api.twoStep.startApp, {})).toHaveProperty("key");
  });

  test("second look, 2: a browser's alerts stop when its sign-in ends, runs out or is handed over, two-step or not", async () => {
    const { t, w, as } = await world(), hears = async () => (await t.query(internal.bell.subsOf, { userId: w.tess.u })).length, s = w.tess.sub.split("|")[1] as never;
    delete process.env.SECOND_STEP_FROM;
    await as(w.tess).mutation(api.bell.subscribe, { endpoint: "https://push.example/bbbbbbbbbbbb", p256dh: "p", auth: "a", label: "Mac" });
    expect(await hears()).toBe(1);
    const lock = await t.run(async (ctx) => {
      const buildId = await ctx.db.insert("wsBuilds", { businessId: w.one, title: "R", blocks: [], fields: {}, style: {}, signers: [], createdAt: 0, updatedAt: 0 } as never);
      const releaseId = await ctx.db.insert("releases", { businessId: w.one, kind: "talent", name: "R", email: "r@x.example", shotIds: [], buildId, createdAt: 0, updatedAt: 0 } as never);
      return ctx.db.insert("sessionLocks", { sessionId: s, userId: w.tess.u, releaseId, tries: 0, at: Date.now() } as never);
    });
    expect(await hears()).toBe(0);
    await t.run(async (ctx) => ctx.db.delete(lock)); expect(await hears()).toBe(1);
    await t.run(async (ctx) => ctx.db.patch(s, { expirationTime: Date.now() - 1 } as never));
    expect(await hears()).toBe(0);
    await t.run(async (ctx) => ctx.db.delete(s));
    expect(await hears()).toBe(0);
  });

  test("security M4, L4: a browser's alerts stop at the door and after a reset; an authenticator from before the site had its own secret moves to it", async () => {
    const { t, w, as, again } = await world(), was = process.env.JWT_PRIVATE_KEY;
    const { key } = await turnOn(t, w.olive), hears = async () => (await t.query(internal.bell.subsOf, { userId: w.olive.u })).length;
    await as(w.olive).mutation(api.bell.subscribe, { endpoint: "https://push.example/aaaaaaaaaaaa", p256dh: "p", auth: "a", label: "Mac" });
    expect(await hears()).toBe(1);
    await t.run(async (ctx) => { for (const d of await ctx.db.query("stepDoors").collect()) await ctx.db.delete(d._id); });
    expect(await hears()).toBe(0);
    try {
      process.env.TWO_STEP_KEY = "short";
      const phone = await again(w.olive);
      expect(await as(phone).mutation(api.twoStep.enter, { code: await next(key) })).toEqual({ ok: true });
      await expect(as(phone).mutation(api.twoStep.newCodes, {})).rejects.toThrow(/isn't set up on this site yet/);
      process.env.TWO_STEP_KEY = "k".repeat(40);
      later(60_000);
      expect(await as(phone).mutation(api.twoStep.enter, { code: await next(key, 0) })).toEqual({ ok: true });
      process.env.JWT_PRIVATE_KEY = "z".repeat(40);
      later(60_000);
      expect(await as(await again(w.olive)).mutation(api.twoStep.enter, { code: await next(key, 0) })).toEqual({ ok: true });
      await as(phone).mutation(api.bell.here, { endpoint: "https://push.example/aaaaaaaaaaaa" });
      expect(await hears()).toBe(1);
      await t.mutation(internal.twoStep.emergencyReset, { email: w.olive.email });
      expect(await t.run(async (ctx) => (await ctx.db.query("pushSubs").collect()).length)).toBe(0);
    } finally { process.env.JWT_PRIVATE_KEY = was; delete process.env.TWO_STEP_KEY; }
    await settle(t);
  });

  test("signing out ends the pass with the sign-in, and the daily sweep clears passes older than a sign-in can be", async () => {
    const { t, w, as } = await world();
    await turnOn(t, w.olive);
    const { endSessionFamily } = await import("../convex/lib/sessionLock");
    await t.run((ctx) => endSessionFamily(ctx as never, w.olive.sub.split("|")[1] as Id<"authSessions">));
    expect(await door(t, w.olive)).toHaveLength(0);
    expect(await as(w.olive).query(api.users.me, {})).toMatchObject({ ended: true });
    await t.run((ctx) => ctx.db.insert("stepDoors", { userId: w.omar.u, sessionId: w.omar.sub.split("|")[1] as Id<"authSessions">, at: Date.now() - 32 * DAY }));
    await t.mutation(internal.secondStep.sweep, {});
    expect(await door(t, w.omar)).toHaveLength(0);
  });
});

describe("getting back in (MF-T4)", () => {
  test("a new phone: a recovery code opens it once, says how many are left, and tells the person", async () => {
    const { t, w, as, again } = await world();
    const { codes } = await turnOn(t, w.olive), phone = await again(w.olive);
    expect(await as(phone).mutation(api.twoStep.enter, { code: codes[3]! })).toEqual({ ok: true, left: 9 });
    expect(await as(await again(w.olive)).mutation(api.twoStep.enter, { code: codes[3]! })).toMatchObject({ ok: false });
    await as(phone).mutation(api.twoStep.startApp, {}); // and it's enough to set up the new phone's app
    await settle(t);
    expect(mails.some((m) => /recovery code to sign in \(9 left\)/.test(m.text))).toBe(true);
    const log = await t.run((ctx) => ctx.db.query("auditLog").collect());
    expect(log.filter((l) => /recovery code/.test(l.text)).map((l) => l.businessId)).toEqual([w.one]); // the business they own, not the one they're a client of
  });

  test("a team member who lost everything: their owner resets it, and they set it up afresh", async () => {
    const { t, w, as, again } = await world();
    await turnOn(t, w.olive); await turnOn(t, w.tess);
    await as(w.olive).mutation(api.twoStep.resetMember, { membershipId: w.tess.m[0]! });
    expect(await as(w.tess).query(api.users.me, {})).toMatchObject({ step: "setup" }); // their old devices too
    const phone = await again(w.tess);
    await turnOn(t, phone);
    expect(await as(phone).query(api.users.me, {})).toMatchObject({ role: "team" });
    await settle(t);
    expect(mails.filter((m) => m.to.includes("tess") && /Reset two-step sign-in/.test(m.text))).toHaveLength(1);
  });

  test("an owner can't reset someone who is also in another business, someone else's team, themselves, or a client", async () => {
    const { t, w, as } = await world();
    for (const p of [w.olive, w.omar, w.theo, w.cleo]) await turnOn(t, p);
    for (const id of [w.theo.m[0]!, w.omar.m[0]!, w.theo.m[1]!, w.olive.m[0]!, w.cleo.m[0]!]) await expect(as(w.olive).mutation(api.twoStep.resetMember, { membershipId: id })).rejects.toThrow(/can't be reset from here|isn't on your team/);
    await expect(as(w.theo).mutation(api.twoStep.resetMember, { membershipId: w.tess.m[0]! })).rejects.toThrow(/Not allowed/);
    expect(await as(w.theo).query(api.users.me, {})).toMatchObject({ role: "team" });
  });

  test("an owner who lost everything: the admin's reset waits a day, the person is told at once, then it's done", async () => {
    vi.useFakeTimers();
    const { t, w, as } = await world();
    await turnOn(t, w.ada); await turnOn(t, w.olive);
    await expect(as(w.olive).mutation(api.twoStep.adminReset, { email: w.omar.email })).rejects.toThrow(/Not allowed/);
    const { due } = await as(w.ada).mutation(api.twoStep.adminReset, { email: " Olive@x.example " });
    expect(due - Date.now()).toBe(DAY);
    await vi.advanceTimersByTimeAsync(1000); await t.finishInProgressScheduledFunctions();
    expect(await as(w.ada).query(api.twoStep.adminLook, { email: w.olive.email })).toMatchObject({ owns: true, resetDue: due });
    expect(mails.find((m) => m.to.includes("olive") && /asked WP support to reset/.test(m.text))?.text).toMatch(/\?keep=[0-9a-f]{64}/);
    await vi.advanceTimersByTimeAsync(DAY - 60_000); await t.finishInProgressScheduledFunctions();
    expect(await as(w.olive).query(api.users.me, {})).toMatchObject({ role: "owner" });
    await vi.advanceTimersByTimeAsync(120_000); await t.finishInProgressScheduledFunctions();
    expect(await as(w.olive).query(api.users.me, {})).toMatchObject({ step: "setup" });
  });

  test("the emailed link stops it, so does signing in with a second step, and a wrong link does nothing", async () => {
    vi.useFakeTimers();
    const { t, w, as } = await world();
    await turnOn(t, w.ada); const { key } = await turnOn(t, w.olive);
    const ask = async () => { mails = []; await as(w.ada).mutation(api.twoStep.enter, { code: "x" }); await as(w.ada).mutation(api.twoStep.adminReset, { email: w.olive.email }); await vi.advanceTimersByTimeAsync(1000); await t.finishInProgressScheduledFunctions(); return /keep=([0-9a-f]{64})/.exec(mails.find((m) => /asked WP support/.test(m.text))!.text)![1]!; };
    const token = await ask();
    expect(await t.mutation(api.twoStep.stopReset, { token: "0".repeat(64) })).toEqual({ stopped: false });
    expect(await t.mutation(api.twoStep.stopReset, { token })).toEqual({ stopped: true });
    expect(await t.mutation(api.twoStep.stopReset, { token })).toEqual({ stopped: false });
    await vi.advanceTimersByTimeAsync(1000);
    await ask();
    expect(await as(w.olive).mutation(api.twoStep.enter, { code: await next(key) })).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(2 * DAY); await t.finishInProgressScheduledFunctions();
    expect(await as(w.olive).query(api.users.me, {})).toMatchObject({ role: "owner" });
    expect((await as(w.olive).query(api.twoStep.mine, {})).app).toBeTruthy();
  });

  test("if the email about it can't go, the reset doesn't either; and nobody resets the admin's own login from a page", async () => {
    vi.useFakeTimers();
    const { t, w, as } = await world();
    await turnOn(t, w.ada); await turnOn(t, w.olive);
    await vi.advanceTimersByTimeAsync(1000); await t.finishInProgressScheduledFunctions();
    vi.stubGlobal("fetch", async () => new Response("no", { status: 422 }));
    await expect(as(w.ada).mutation(api.twoStep.adminReset, { email: w.ada.email })).rejects.toThrow(/No login/);
    await as(w.ada).mutation(api.twoStep.adminReset, { email: w.olive.email });
    await vi.advanceTimersByTimeAsync(1000); await t.finishInProgressScheduledFunctions().catch(() => null);
    expect((await as(w.olive).query(api.twoStep.mine, {})).resetDue).toBeNull();
    expect(await t.mutation(internal.twoStep.emergencyReset, { email: w.ada.email })).toMatch(/^Done/);
    expect(await as(w.ada).query(api.users.me, {})).toMatchObject({ step: "setup" });
  });
});
