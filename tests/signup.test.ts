// MT4 steps 2 to 4 (Heston, Dec 22: "looks good"). T4.2 the forms are refused without a passed bot check. T4.3 five codes an
// hour to one address, and the site's ceiling. T4.7 a new business's starting limits. T4.8 a request, asked twice, invited,
// declined. T4.9 with sign-up closed nobody makes a business, whatever they call. T4.10 open: a business of their own.
// T4.11 the page says the same whether an email has a login or not. Blocked names.
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";
import { sendEmail } from "../convex/lib/email";
import { ALWAYS_A_DAY, ALL_MUST_A_DAY, EMAILS_A_DAY, OVER_ALL, OVER_ALWAYS, OVER_EMAILS, OVER_VIDEO, VIDEO_BYTES, alwaysKey, allMustKey, allNewKey, ALL_NEW_A_DAY } from "../convex/lib/newLimits";
import { takenName } from "../convex/lib/taken";
import { isTestSecret, turnstileKeys } from "../convex/lib/turnstile";
import { modules } from "./matrix";
import { business, person } from "./helpers/places";

const api = anyApi;
const ADMIN = "admin@platform.example", PW = "longenoughpassword";
beforeAll(async () => {
  delete process.env.ALLOWED_EMAILS;
  process.env.BUNNY_STREAM_LIBRARY_ID = "1"; process.env.BUNNY_STREAM_API_KEY = "b";
  process.env.PLATFORM_ADMINS = ADMIN;
  process.env.CONVEX_SITE_URL = "https://x.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
  const { generateKeyPairSync } = await import("node:crypto");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.JWT_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.JWKS = JSON.stringify({ keys: [{ use: "sig", alg: "RS256", ...pair.publicKey.export({ format: "jwk" }) }] });
});
beforeEach(() => {
  process.env.SITE_URL = "https://preview.wranglerportal.com";
  process.env.TURNSTILE_SITE_KEY = "site-key"; process.env.TURNSTILE_SECRET = "a-real-looking-secret";
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

type Mail = { to: string; subject: string; text: string; kind: string };
/** Resend, and Cloudflare: "good:<action>" passes once, for that form, on this site; anything else fails. */
function net(o: { host?: string } = {}) {
  const mails: Mail[] = [], used = new Set<string>();
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    const b = (() => { try { return JSON.parse(String(init?.body)); } catch { return {}; } })();
    if (String(url) === "https://api.resend.com/emails") { mails.push({ to: b.to[0], subject: b.subject, text: b.text, kind: b.tags?.[0]?.value ?? "" }); return new Response(JSON.stringify({ id: "em_1" })); }
    if (String(url).endsWith("/siteverify")) {
      const [, action] = /^good\d*:(\w+)$/.exec(b.response) ?? [], ok = !!action && !used.has(b.response);
      used.add(b.response);
      return new Response(JSON.stringify(ok ? { success: true, hostname: o.host ?? "preview.wranglerportal.com", action } : { success: false }));
    }
    return new Response("{}", { status: 500 });
  }));
  return mails;
}
let n = 0;
const good = (action: "request" | "create") => `good${++n}:${action}`;
const world = async (open = false) => {
  const t = convexTest(schema, modules);
  const sub = await t.run(async (ctx) => {
    if (open) await ctx.db.insert("signupMode", { key: "signup", open: true, at: 0, by: ADMIN });
    const u = await ctx.db.insert("users", { email: ADMIN, name: "Admin", role: "admin" });
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return { t: t as never as Parameters<typeof business>[0], admin: t.withIdentity({ subject: sub }) };
};
const settle = async (t: Parameters<typeof business>[0]) => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); await t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
const count = (t: Parameters<typeof business>[0], table: "businesses" | "users" | "accessRequests" | "signupStarts" | "businessInvites") => t.run(async (ctx) => (await ctx.db.query(table).collect()).length);
const SAM = { name: "Sam Ortiz", email: "Sam@Northline.example", business: "Northline Creative" };

describe("the bot check", () => {
  test("T4.2 both forms are refused with no check, a failed one, one used twice, another form's, or another site's", async () => {
    const { t } = await world(true), mails = net(), twice = good("request");
    await t.action(api.signup.request, { ...SAM, bot: twice });
    for (const bot of ["", "bad", twice, good("create")]) await expect(t.action(api.signup.request, { ...SAM, email: "x@y.example", bot })).rejects.toThrow(/check that you're a person/);
    for (const bot of ["", "bad", good("request")]) await expect(t.action(api.signup.start, { name: "Sam", email: "x@y.example", bot })).rejects.toThrow(/check that you're a person/);
    expect(await count(t, "accessRequests")).toBe(1);
    net({ host: "evil.example" });
    await expect(t.action(api.signup.request, { ...SAM, bot: good("request") })).rejects.toThrow(/check that you're a person/);
    expect(mails.filter((m) => m.kind === "code")).toEqual([]);
    expect(await count(t, "signupStarts")).toBe(0);
    await settle(t);
  });
  test("without its keys the forms are closed; Cloudflare's test keys never count on the live site", async () => {
    const { t } = await world(true);
    net();
    process.env.TURNSTILE_SECRET = "";
    expect((await t.query(api.signup.page, {})).siteKey).toBeNull();
    await expect(t.action(api.signup.request, { ...SAM, bot: good("request") })).rejects.toThrow(/person/);
    // With neither, only the preview has Cloudflare's test pair; the live site, the demo and a site with no address stay closed.
    process.env.TURNSTILE_SITE_KEY = "";
    expect(isTestSecret(turnstileKeys()!.secret)).toBe(true);
    for (const site of ["https://app.wranglerportal.com", "https://demo.wranglerportal.com", ""]) { process.env.SITE_URL = site; expect(turnstileKeys()).toBeNull(); }
    process.env.SITE_URL = "https://preview.wranglerportal.com"; process.env.TURNSTILE_SITE_KEY = "site-key";
    process.env.TURNSTILE_SECRET = "1x0000000000000000000000000000000AA";
    expect(isTestSecret(process.env.TURNSTILE_SECRET)).toBe(true);
    expect(turnstileKeys()).toBeTruthy();
    process.env.SITE_URL = "https://app.wranglerportal.com";
    expect(turnstileKeys()).toBeNull();
  });
});

describe("T4.8 Request an invite", { timeout: 60_000 }, () => {
  test("saved once, one email to the admin; asked again nothing changes; Invite sends the invite; Decline tells nobody", async () => {
    const { t, admin } = await world(), mails = net();
    expect(await t.action(api.signup.request, { ...SAM, does: "Editor", website: "northline.example", about: "Six clients", bot: good("request") })).toEqual({ ok: true });
    await settle(t);
    expect(mails[0].text).toContain("Northline Creative");
    expect(mails).toHaveLength(1);
    expect(await t.action(api.signup.request, { ...SAM, about: "Seven clients now", from: "demo", bot: good("request") })).toEqual({ ok: true });
    await settle(t);
    expect(mails).toHaveLength(1);
    let r = await admin.query(api.platform.requests, {});
    expect(r).toMatchObject({ waiting: 1, rows: [{ email: "sam@northline.example", about: "Six clients", status: "new" }] });
    const boss = t.withIdentity({ subject: (await business(t, "Beta Films")).bossSub });
    for (const as of [t, boss]) for (const f of [() => as.query(api.platform.requests, {}), () => as.mutation(api.platform.answerRequest, { requestId: r.rows[0]._id }), () => as.query(api.platform.signupState, {}), () => as.query(api.platform.limitsUsed, {})]) await expect(f()).rejects.toThrow(/Not allowed|Sign in first/);
    await admin.mutation(api.platform.answerRequest, { requestId: r.rows[0]._id, invite: { business: SAM.business, email: "sam@northline.example" } });
    await settle(t);
    expect(mails[1]).toMatchObject({ to: "sam@northline.example" });
    r = await admin.query(api.platform.requests, {});
    expect(r).toMatchObject({ waiting: 0, rows: [{ status: "invited", joined: false }] });
    // An answered one stays answered, and the form says the same.
    expect(await t.action(api.signup.request, { ...SAM, bot: good("request") })).toEqual({ ok: true });
    await settle(t);
    expect((await admin.query(api.platform.requests, {})).waiting).toBe(0);
    expect(mails).toHaveLength(2);
    await t.action(api.signup.request, { ...SAM, email: "no@else.example", bot: good("request") });
    await settle(t);
    const sent = mails.length, no = (await admin.query(api.platform.requests, {})).rows.find((x: { email: string }) => x.email === "no@else.example");
    await admin.mutation(api.platform.answerRequest, { requestId: no._id });
    await settle(t);
    expect(mails).toHaveLength(sent);
  });
});

describe("Create account", { timeout: 60_000 }, () => {
  const codeIn = (mails: Mail[], to: string) => /\b(\d{6})\b/.exec(mails.filter((m) => m.to === to && /code/i.test(m.subject)).pop()!.text)![1];
  const finish = (t: Parameters<typeof business>[0], email: string, code: string, name = "Sam Ortiz", password = PW) => t.action(api.auth.signIn, { provider: "new-account", params: { email, code, password, name } });

  test("T4.9 closed: no code, no account, no business, whatever is called", async () => {
    const { t } = await world(false), mails = net();
    const { subs } = await person(t, "robin@reyes.example", [[(await business(t, "Beta Films")).biz, "client"]]);
    const users = await count(t, "users");
    await expect(t.action(api.signup.start, { name: "Sam", email: SAM.email, bot: good("create") })).rejects.toThrow(/invite only/);
    // A sign-up begun while it was open can't be finished once it's closed.
    await t.run((ctx) => ctx.db.insert("signupStarts", { email: "sam@northline.example", codeHash: "x", tries: 0, at: Date.now(), expiresAt: Date.now() + 60_000 }));
    await expect(finish(t, "sam@northline.example", "123456")).rejects.toThrow(/invite only/);
    await expect(t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email: SAM.email, password: PW, emailVerified: true, name: "Sam" } })).rejects.toThrow(/hasn't been invited/);
    await expect(t.withIdentity({ subject: subs[0] }).mutation(api.signup.startMine, { business: "Mine" })).rejects.toThrow(/invite only/);
    expect([await count(t, "users"), await count(t, "businesses"), mails.length]).toEqual([users, 1, 0]);
    expect((await t.query(api.signup.page, {})).open).toBe(false);
  });

  test("T4.10 open: the code proves the email, then a new login with a new, empty business on starting limits; a wrong or used code doesn't", async () => {
    const { t } = await world(true), mails = net(), b = await business(t, "Beta Films");
    await t.action(api.signup.start, { name: "Sam Ortiz", email: SAM.email, bot: good("create") });
    expect([await count(t, "users"), await count(t, "businesses")]).toEqual([2, 1]); // nothing is made until the code comes back
    const email = "sam@northline.example", code = codeIn(mails, email), wrong = code === "111111" ? "222222" : "111111";
    await expect(finish(t, email, wrong)).rejects.toThrow(/didn't match/);
    const r = await finish(t, email, code) as { tokens?: unknown };
    expect(r.tokens).toBeTruthy();
    const made = await t.run(async (ctx) => {
      const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).unique())!;
      return { u, biz: (await ctx.db.query("businesses").collect()).filter((x) => x._id !== b.biz), m: (await ctx.db.query("memberships").collect()).filter((x) => x.email === email), sub: `${u._id}|${await ctx.db.insert("authSessions", { userId: u._id, expirationTime: Date.now() + 3_600_000 })}` };
    });
    expect(made.biz).toHaveLength(1);
    expect(made.biz[0]).toMatchObject({ name: "Sam's business", newLimits: true });
    expect(made.m).toMatchObject([{ role: "owner", businessId: made.biz[0]._id }]);
    expect(made.u.emailVerificationTime).toBeTruthy();
    const sam = t.withIdentity({ subject: made.sub });
    expect((await sam.query(api.library.overview, {})).projects).toEqual([]);
    expect(await sam.query(api.setup.state, {})).toBeTruthy(); // its setup opens
    await expect(finish(t, email, code)).rejects.toThrow(/didn't match/);
    // Five wrong tries use a code up.
    await t.action(api.signup.start, { name: "Ann", email: "ann@x.example", bot: good("create") });
    const c = codeIn(mails, "ann@x.example"), w = c === "111111" ? "222222" : "111111";
    for (let i = 0; i < 5; i++) await expect(finish(t, "ann@x.example", w)).rejects.toThrow(/didn't match/);
    await expect(finish(t, "ann@x.example", c)).rejects.toThrow(/didn't match/);
  });

  test("T4.11 the same answer whether the email has a login or not; only its own inbox learns which", async () => {
    const { t } = await world(true), mails = net();
    await person(t, "robin@reyes.example", [[(await business(t, "Beta Films")).biz, "client"]]);
    const answers = [];
    for (const email of ["robin@reyes.example", "new@x.example", ADMIN]) answers.push(await t.action(api.signup.start, { name: "Someone", email, bot: good("create") }));
    expect(answers).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(mails.map((m) => [m.to, /\b\d{6}\b/.test(m.text)])).toEqual([["robin@reyes.example", false], ["new@x.example", true], [ADMIN, false]]);
    const said = [];
    for (const email of ["robin@reyes.example", "never@x.example"]) said.push(await finish(t, email, "123456").catch((e: { data?: string; message: string }) => e.data ?? e.message));
    expect(said[0]).toBe(said[1]);
    // The sixth code in an hour is refused the same way for both.
    for (const email of ["robin@reyes.example", "new@x.example"]) {
      for (let i = 0; i < 4; i++) await t.action(api.signup.start, { name: "Someone", email, bot: good("create") });
      await expect(t.action(api.signup.start, { name: "Someone", email, bot: good("create") })).rejects.toThrow(/lot of codes/);
    }
  });

  test("T4.3 five codes an hour across sign-in and reset, and Create account's own five; the site's ceiling; someone with a login still gets in", async () => {
    const { t } = await world(true), mails = net(), b = await business(t, "Beta Films");
    // Maya is invited, makes her password (code 1), and asks for resets.
    await t.run((ctx) => ctx.db.insert("invites", { businessId: b.biz, email: "maya@harbor.example", createdAt: Date.now() }));
    await t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email: "maya@harbor.example", password: PW, name: "Maya" } });
    await t.action(api.auth.signIn, { provider: "password", params: { flow: "email-verification", email: "maya@harbor.example", code: codeIn(mails, "maya@harbor.example") } });
    const reset = () => t.action(api.auth.signIn, { provider: "password", params: { flow: "reset", email: "maya@harbor.example" } });
    for (let i = 0; i < 4; i++) await reset();
    const five = mails.length;
    await expect(reset()).rejects.toThrow(/lot of codes/);
    expect(mails).toHaveLength(five);
    const back = await t.action(api.auth.signIn, { provider: "password", params: { flow: "signIn", email: "maya@harbor.example", password: PW } }) as { tokens?: unknown };
    expect(back.tokens).toBeTruthy(); // a confirmed login needs no code, so it's never held up
    // Someone asking for resets of an address over and over doesn't stop it from making an account.
    expect(await t.action(api.signup.start, { name: "Maya", email: "maya@harbor.example", bot: good("create") })).toEqual({ ok: true });
    for (let i = 0; i < 60; i++) await t.mutation(internal.signup.begin, { email: `p${i}@x.example`, codeHash: "h" });
    await expect(t.action(api.signup.start, { name: "Late", email: "late@x.example", bot: good("create") })).rejects.toThrow(/signing up right now/);
  });

  test("Start a business, from the switcher: another of their own; this device moves to it; the old one is untouched; guests and the admin can't", async () => {
    const { t, admin } = await world(true);
    net();
    const b = await business(t, "Beta Films"), { subs } = await person(t, "robin@reyes.example", [[b.biz, "client"]]);
    const me = t.withIdentity({ subject: subs[0] });
    expect((await me.query(api.switcher.mine, {})).canStart).toBe(true);
    await expect(me.mutation(api.signup.startMine, { business: "Wrangler Productions" })).rejects.toThrow(/too close to ours/);
    await me.mutation(api.signup.startMine, { business: "Reyes Films" });
    expect((await me.query(api.switcher.mine, {})).places.map((p: { name: string; here: boolean }) => [p.name, p.here])).toEqual([["Beta Films", false], ["Reyes Films", true]]);
    expect((await me.query(api.users.me, {})).role).toBe("owner");
    await expect(admin.mutation(api.signup.startMine, { business: "Mine" })).rejects.toThrow(/Not allowed/);
    await expect(t.mutation(api.signup.startMine, { business: "Mine" })).rejects.toThrow(/Sign in first/);
  });

  test("the switch: only the admin, only with OPEN typed, never on the live site before the terms, and closing is one press", async () => {
    const { t, admin } = await world(false), boss = t.withIdentity({ subject: (await business(t, "Beta Films")).bossSub });
    await expect(boss.mutation(api.platform.setSignup, { open: true, typed: "OPEN" })).rejects.toThrow(/Not allowed/);
    await expect(admin.mutation(api.platform.setSignup, { open: true, typed: "ope" })).rejects.toThrow(/Type OPEN/);
    process.env.SITE_URL = "https://app.wranglerportal.com";
    await expect(admin.mutation(api.platform.setSignup, { open: true, typed: "OPEN" })).rejects.toThrow(/terms/);
    process.env.SITE_URL = "https://preview.wranglerportal.com";
    await admin.mutation(api.platform.setSignup, { open: true, typed: "open" });
    expect((await t.query(api.signup.page, {})).open).toBe(true);
    await admin.mutation(api.platform.setSignup, { open: false });
    expect((await t.query(api.signup.page, {})).open).toBe(false);
  });
});

describe("what the review found (Dec 22)", { timeout: 60_000 }, () => {
  const codes = (mails: Mail[], to: string) => mails.filter((m) => m.to === to).map((m) => /\b(\d{6})\b/.exec(m.text)?.[1]).filter(Boolean) as string[];
  const pw = (t: Parameters<typeof business>[0], params: Record<string, unknown>) => t.action(api.auth.signIn, { provider: "password", params: params as never });

  test("many resets at once: five codes go, and the last one still works; no code goes out by a side door", async () => {
    const { t } = await world(true), mails = net(), b = await business(t, "Beta Films"), email = "maya@harbor.example";
    await t.run((ctx) => ctx.db.insert("invites", { businessId: b.biz, email, createdAt: Date.now() }));
    await pw(t, { flow: "signUp", email, password: PW });
    // Her email isn't confirmed yet: a wrong password says only that, and uses no code up; the right one gets a code.
    for (let i = 0; i < 3; i++) await expect(pw(t, { flow: "signIn", email, password: "wrong-password" })).rejects.toThrow(/don't match/);
    await pw(t, { flow: "signIn", email, password: PW });
    expect(codes(mails, email)).toHaveLength(2);
    await pw(t, { flow: "email-verification", email, code: codes(mails, email).pop() });
    for (const flow of ["email-verification", "reset-verification"]) await expect(pw(t, { flow, email, newPassword: "anotherlongpassword" })).rejects.toThrow();
    for (const provider of ["resend-reset", "resend-verify"]) await expect(t.action(api.auth.signIn, { provider, params: { email } })).rejects.toThrow();
    const all = await Promise.allSettled(Array.from({ length: 8 }, () => pw(t, { flow: "reset", email })));
    expect(all.filter((x) => x.status === "fulfilled")).toHaveLength(3);
    expect(codes(mails, email)).toHaveLength(5);
    const newest = await Promise.allSettled(codes(mails, email).slice(2).map((code) => pw(t, { flow: "reset-verification", email, code, newPassword: "anotherlongpassword" })));
    expect(newest.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    // Used up, a sign-in never says so to someone who doesn't know the password, nor about an email with no login.
    const said = [];
    for (const e of [email, "no-login@x.example"]) { for (let i = 0; i < 6; i++) await t.mutation(internal.signup.takeCode, { email: e }); said.push(await pw(t, { flow: "signIn", email: e, password: "wrong-password" }).catch((x: { data?: string }) => x.data)); }
    expect(said).toEqual([said[0], said[0]]);
    expect(said[0]).toMatch(/don't match/);
  });

  test("the name, password and terms come from whoever has the code; an old unproved password for that email doesn't count", async () => {
    const { t } = await world(true), mails = net(), email = "gina@guest.example";
    // Gina opened a call sheet once; since then a stranger typed a password for her address without ever proving it.
    const { guest, biz } = await t.run(async (ctx) => {
      const guest = await ctx.db.insert("users", { email, role: "guest", name: "Gina" }), biz = await ctx.db.insert("businesses", { slug: "old", name: "Old", createdAt: 0 });
      await ctx.db.insert("authAccounts", { userId: guest, provider: "password", providerAccountId: email, secret: "strangers" });
      return { guest, biz };
    });
    await t.action(api.signup.start, { name: "Someone Else", email, bot: good("create") });
    const code = codes(mails, email).pop()!;
    const go = (name: string) => t.action(api.auth.signIn, { provider: "new-account", params: { email, code, password: PW, name } });
    await expect(go("Wrangler Support")).rejects.toThrow(/too close to ours/);
    await expect(go(" ")).rejects.toThrow(/Type your name/);
    expect((await go("Gina Reyes") as { tokens?: unknown }).tokens).toBeTruthy(); // refusing a name doesn't use the code up
    const now = await t.run(async (ctx) => ({ old: await ctx.db.get(guest), users: (await ctx.db.query("users").collect()).filter((u) => u.email === email), accounts: (await ctx.db.query("authAccounts").collect()).filter((a) => a.providerAccountId === email), made: (await ctx.db.query("businesses").collect()).filter((x) => x._id !== biz) }));
    expect(now.old).toBeNull();
    expect(now.users).toMatchObject([{ name: "Gina Reyes", role: "owner" }]);
    expect(now.accounts).toHaveLength(1);
    expect(now.accounts[0].userId).toBe(now.users[0]._id);
    expect(now.made).toMatchObject([{ name: "Gina's business", ownerName: "Gina Reyes" }]);
    expect((await pw(t, { flow: "signIn", email, password: PW }) as { tokens?: unknown }).tokens).toBeTruthy();
  });

  test("losing the bot check closes sign-up at every step, whatever the switch says", async () => {
    const { t } = await world(true), mails = net();
    await t.action(api.signup.start, { name: "Sam", email: "sam@x.example", bot: good("create") });
    const code = codes(mails, "sam@x.example").pop()!;
    const { subs } = await person(t, "robin@reyes.example", [[(await business(t, "Beta Films")).biz, "client"]]);
    process.env.TURNSTILE_SECRET = "";
    expect((await t.query(api.signup.page, {})).open).toBe(false);
    await expect(t.action(api.auth.signIn, { provider: "new-account", params: { email: "sam@x.example", code, password: PW, name: "Sam" } })).rejects.toThrow(/invite only/);
    await expect(t.withIdentity({ subject: subs[0] }).mutation(api.signup.startMine, { business: "Mine" })).rejects.toThrow(/invite only/);
  });

  test("one address asked for over and over never uses up everyone's sign-ups", async () => {
    const { t } = await world(true);
    for (let i = 0; i < 80; i++) await t.mutation(internal.signup.begin, { email: "same@x.example", codeHash: "h" });
    expect(await t.mutation(internal.signup.begin, { email: "other@x.example", codeHash: "h" })).toEqual({ has: false });
    await t.run(async (ctx) => { for (const r of await ctx.db.query("rateLimits").collect()) if (r.key.startsWith("codesNew:")) await ctx.db.delete(r._id); });
    for (let i = 0; i < 5; i++) expect(await t.mutation(internal.signup.begin, { email: "same@x.example", codeHash: "h" })).toEqual({ has: false });
    await t.run(async (ctx) => { for (const r of await ctx.db.query("rateLimits").collect()) if (r.key.startsWith("codesNew:")) await ctx.db.delete(r._id); });
    for (let i = 0; i < 5; i++) await t.mutation(internal.signup.begin, { email: "same@x.example", codeHash: "h" });
    await t.run(async (ctx) => { for (const r of await ctx.db.query("rateLimits").collect()) if (r.key.startsWith("codesNew:")) await ctx.db.delete(r._id); });
    expect(await t.mutation(internal.signup.begin, { email: "same@x.example", codeHash: "h" })).toMatchObject({ error: expect.stringMatching(/lot of codes/) }); // 15 in a day
  });

  test("a second business isn't a way around a pause or the starting limits", async () => {
    const { t } = await world(true);
    net();
    const b = await business(t, "Beta Films"), boss = t.withIdentity({ subject: b.bossSub });
    await t.run((ctx) => ctx.db.patch(b.biz, { newLimits: true }));
    await expect(boss.mutation(api.signup.startMine, { business: "Second" })).rejects.toThrow(/starting limits/);
    const p = await t.run((ctx) => ctx.db.insert("businessPauses", { businessId: b.biz, at: 1, by: ADMIN, reason: "Not paid" }));
    await expect(boss.mutation(api.signup.startMine, { business: "Second" })).rejects.toThrow(/paused/);
    await t.run(async (ctx) => { await ctx.db.delete(p); await ctx.db.patch(b.biz, { newLimits: undefined }); });
    await boss.mutation(api.signup.startMine, { business: "Second" });
  });

  test("a flood of requests: the admin gets five emails an hour, the rest wait on the tab; old ones are cleared", async () => {
    const { t, admin } = await world(), mails = net();
    for (let i = 0; i < 12; i++) await t.action(api.signup.request, { ...SAM, email: `r${i}@x.example`, bot: good("request") });
    await settle(t);
    expect(mails).toHaveLength(5);
    expect((await admin.query(api.platform.requests, {})).waiting).toBe(12);
    vi.useFakeTimers({ now: Date.now() + 181 * 86_400_000, toFake: ["Date"] });
    await t.mutation(internal.signup.purge, {});
    expect(await t.run(async (ctx) => [(await ctx.db.query("accessRequests").collect()).length, (await ctx.db.query("rateLimits").collect()).length])).toEqual([0, 0]);
  });

  test("an invite from the admin to someone partway through signing up is an invite like any other", async () => {
    const { t, admin } = await world(true);
    net();
    await t.run((ctx) => ctx.db.insert("businessInvites", { email: "sam@x.example", business: "Sam's business", self: true, createdAt: 1, sentAt: 1, expiresAt: 2 }));
    await admin.mutation(api.platform.invite, { business: "Northline", email: "sam@x.example" });
    expect((await admin.query(api.platform.overview, {})).rows).toMatchObject([{ kind: "invite", name: "Northline" }]);
    await settle(t);
  });

  test("a new business's codes and copies have a ceiling of their own, and all new businesses share one", async () => {
    const { t } = await world();
    net();
    const b = await business(t, "Beta Films"), other = await business(t, "Gamma Films");
    await t.run(async (ctx) => { for (const x of [b, other]) await ctx.db.patch(x.biz, { newLimits: true }); await ctx.db.insert("rateLimits", { key: alwaysKey(b.biz), count: ALWAYS_A_DAY - 1, hour: 0 }); });
    const send = (businessId: Id<"businesses">, tag: string, must = false) => sendEmail({ to: "maya@harbor.example", subject: "S", text: "x", tag, business: businessId, must }, { runMutation: (ref: never, args: never) => t.mutation(ref, args), runQuery: (ref: never, args: never) => t.query(ref, args) } as never);
    expect(await send(b.biz, "ws-code")).toBe("em_1");
    await expect(send(b.biz, "ws-code", true)).rejects.toThrow(OVER_ALWAYS);
    expect(await send(b.biz, "share")).toBe("em_1");
    await t.run(async (ctx) => { const r = (await ctx.db.query("rateLimits").collect()).find((x) => x.key === allNewKey())!; await ctx.db.patch(r._id, { count: ALL_NEW_A_DAY }); });
    expect(await send(other.biz, "share")).toBe("limit");
    // Ordinary email used up: codes still go, an invite is refused and says so, and the admin hears once.
    expect(await send(other.biz, "ws-code")).toBe("em_1");
    await expect(t.withIdentity({ subject: other.bossSub }).mutation(api.team.invite, { email: "ed@x.example", role: "editor" })).rejects.toThrow(OVER_ALL);
    const set = (key: string, count: number) => t.run(async (ctx) => { const r = (await ctx.db.query("rateLimits").collect()).find((x) => x.key === key)!; await ctx.db.patch(r._id, { count }); });
    const told = () => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((x) => /jobFailed/.test(x.name)).map((x) => String((x.args[0] as { error: string }).error)));
    expect(await told()).toEqual([]);
    await set(allNewKey(), ALL_NEW_A_DAY - 1);
    expect(await send(other.biz, "share")).toBe("em_1");
    expect(await send(other.biz, "share")).toBe("limit");
    expect(await told()).toEqual([expect.stringMatching(/1000 emails/)]);
    await set(allMustKey(), ALL_MUST_A_DAY);
    expect(await send(other.biz, "ws-code")).toBe("limit");
  });

  test("at the email limit an invite, an offer or a reminder is refused, not shown as sent; reminders stay due", async () => {
    const { t } = await world(), b = await business(t, "Beta Films"), boss = t.withIdentity({ subject: b.bossSub });
    net();
    const { personId, vendorId } = await t.run(async (ctx) => {
      await ctx.db.patch(b.biz, { newLimits: true });
      await ctx.db.insert("rateLimits", { key: `newMail:${b.biz}:d${Math.floor(Date.now() / 86_400_000)}`, count: EMAILS_A_DAY, hour: 0 });
      return { personId: await ctx.db.insert("clientPeople", { businessId: b.biz, clientId: b.client, email: "maya@harbor.example", role: "contact", createdAt: 0 }), vendorId: await ctx.db.insert("vendors", { businessId: b.biz, name: "J", email: "jordan@ellis.example", roles: [], rates: [], createdAt: 0, updatedAt: 0 }) };
    });
    for (const f of [() => boss.mutation(api.setup.firstClient, { company: "Harbor", name: "Maya", email: "maya@harbor.example" }), () => boss.mutation(api.clients.invitePerson, { personId }), () => boss.mutation(api.vendors.invite, { vendorId }), () => boss.mutation(api.team.invite, { email: "ed@x.example", role: "editor" }),
      () => boss.mutation(api.bookings.create, { vendorId, projectId: b.project, role: "Grip", start: "2030-01-01", end: "2030-01-01", cents: 100, unit: "day" })]) await expect(f()).rejects.toThrow(OVER_EMAILS);
    // A colleague someone asked for: approving waits too, and declining still works.
    const requestId = await t.run((ctx) => ctx.db.insert("colleagueRequests", { businessId: b.biz, clientId: b.client, email: "lee@harbor.example", by: "maya@harbor.example", status: "pending", at: 0 } as never)) as string;
    await expect(boss.mutation(api.clientOnboard.decide, { requestId, approve: true })).rejects.toThrow(OVER_EMAILS);
    await boss.mutation(api.clientOnboard.decide, { requestId, approve: false });
    expect(await t.run(async (ctx) => [(await ctx.db.query("teamInvites").collect()).length, (await ctx.db.query("vendorBookings").collect()).length, (await ctx.db.query("invites").collect()).length])).toEqual([0, 0, 0]);
  });

  test("uploads: a size is needed, ten at a time, asked again when the version is made; a file bigger than said is taken out", async () => {
    const { t } = await world(), b = await business(t, "Beta Films"), boss = t.withIdentity({ subject: b.bossSub });
    net();
    const videoId = await t.run(async (ctx) => { await ctx.db.patch(b.biz, { newLimits: true }); return await ctx.db.insert("videos", { businessId: b.biz, projectId: b.project, title: "V", createdAt: 0, updatedAt: 0 }); });
    await expect(boss.action(api.uploads.startUpload, { videoId, fileName: "b.mp4" })).rejects.toThrow(/size couldn't be read/);
    const make = (fileSize: number) => t.mutation(internal.library.insertVersion, { videoId, bunnyGuid: "g", fileName: "a.mp4", fileSize, asBusiness: b.biz } as never) as Promise<{ versionId: Id<"versions"> }>;
    const got = await Promise.allSettled(Array.from({ length: 12 }, () => make(1000)));
    if (got[0].status === "rejected") throw got[0].reason;
    expect(got.filter((x) => x.status === "fulfilled")).toHaveLength(10);
    await t.run(async (ctx) => { for (const x of await ctx.db.query("versions").collect()) await ctx.db.patch(x._id, { status: "ready" }); });
    await expect(make(VIDEO_BYTES)).rejects.toThrow(/20 GB/);
    const v = await t.run(async (ctx) => { const x = (await ctx.db.query("versions").first())!; await ctx.db.patch(x._id, { storageBytes: VIDEO_BYTES + 1 }); return x._id; });
    expect(await t.query(internal.limits.tooMuch, { versionId: v })).toMatch(/20 GB/);
    await t.run((ctx) => ctx.db.patch(b.biz, { newLimits: undefined }));
    expect(await t.query(internal.limits.tooMuch, { versionId: v })).toBeNull();
  });

  test("the 20 GB can't be talked down: what a browser says about an upload never takes a finished video out of the count", async () => {
    const { t } = await world(), b = await business(t, "Beta Films"), boss = t.withIdentity({ subject: b.bossSub });
    net();
    const ids = await t.run(async (ctx) => {
      await ctx.db.patch(b.biz, { newLimits: true });
      const videoId = await ctx.db.insert("videos", { businessId: b.biz, projectId: b.project, title: "V", createdAt: 0, updatedAt: 0 });
      const make = (number: number, x: object) => ctx.db.insert("versions", { businessId: b.biz, videoId, number, bunnyGuid: `g${number}`, fileName: "a.mp4", fileSize: 1000, startTimecode: "01:00:00:00", createdAt: 0, ...x } as never) as Promise<Id<"versions">>;
      return { ready: await make(1, { status: "ready" }), going: await make(2, { status: "uploading" }), out: await make(3, { status: "failed", takenOut: true }) };
    });
    for (const versionId of [ids.ready, ids.going]) await boss.action(api.uploads.uploadFailed, { versionId, error: OVER_VIDEO });
    expect(await t.run(async (ctx) => [(await ctx.db.get(ids.ready))!.status, (await ctx.db.get(ids.going))!.status])).toEqual(["ready", "failed"]);
    expect(await boss.query(api.limits.mine, {})).toMatchObject({ used: { bytes: 2000 } });
  });

  test("an upload that fails or is left behind: nothing stays at Bunny and nothing counts; one that did arrive counts by its real size", async () => {
    const { t } = await world(), b = await business(t, "Beta Films"), old = await business(t, "Old Films"), gone: string[] = [], status: Record<string, number> = { g2: 0, g3: 1 }, away = new Set(["g2"]);
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      const guid = /videos\/(\w+)$/.exec(String(url))?.[1];
      if (!guid) return new Response("{}", { status: 500 });
      if (guid === "g5") return new Response("{}", { status: 404 }); // never got there, or already gone
      if (init?.method === "DELETE") { gone.push(guid); return new Response("{}"); }
      if (away.has(guid)) return new Response("{}", { status: 503 });
      return new Response(JSON.stringify({ guid, status: status[guid] ?? 0, encodeProgress: 0, storageSize: 30e9 }));
    }));
    const ids = await t.run(async (ctx) => {
      await ctx.db.patch(b.biz, { newLimits: true });
      const make = async (x: typeof b, n: number) => {
        const videoId = await ctx.db.insert("videos", { businessId: x.biz, projectId: x.project, title: "V", createdAt: 0, updatedAt: 0 });
        return await ctx.db.insert("versions", { businessId: x.biz, videoId, number: 1, status: "uploading", bunnyGuid: `g${n}`, fileName: "a.mp4", fileSize: 1000, startTimecode: "01:00:00:00", createdAt: 0 } as never) as Id<"versions">;
      };
      return { failed: await make(b, 1), never: await make(b, 2), arrived: await make(b, 3), older: await make(old, 4), absent: await make(b, 5) };
    });
    const boss = t.withIdentity({ subject: b.bossSub }), used = async () => (await boss.query(api.limits.mine, {})).used.bytes;
    expect(await used()).toBe(4000);
    await t.action(internal.uploads.leftBehind, { versionId: ids.absent, asBusiness: b.biz } as never);
    expect([gone, await used()]).toEqual([[], 3000]);
    await boss.action(api.uploads.uploadFailed, { versionId: ids.failed, error: "The connection dropped." });
    await t.withIdentity({ subject: old.bossSub }).action(api.uploads.uploadFailed, { versionId: ids.older, error: "The connection dropped." });
    expect([gone, await used()]).toEqual([["g1"], 2000]); // an older business's stays as it always did
    await t.action(internal.uploads.leftBehind, { versionId: ids.never, asBusiness: b.biz } as never); // Bunny can't say: nothing is taken out on a guess
    expect([gone, await used()]).toEqual([["g1"], 2000]);
    away.clear();
    for (const versionId of [ids.failed, ids.never, ids.arrived]) await t.action(internal.uploads.leftBehind, { versionId, asBusiness: b.biz } as never);
    expect([gone, await used()]).toEqual([["g1", "g2"], 1000]);
    await t.action(internal.uploads.poll, { versionId: ids.arrived, asBusiness: b.biz } as never);
    expect(await used()).toBe(30e9);
  });

  test("a transcript that's killed gives its time back when it's tried again; one that worked keeps it", async () => {
    const { t } = await world(), b = await business(t, "Beta Films");
    net();
    const versionId = await t.run(async (ctx) => {
      await ctx.db.patch(b.biz, { newLimits: true });
      const videoId = await ctx.db.insert("videos", { businessId: b.biz, projectId: b.project, title: "V", createdAt: 0, updatedAt: 0 });
      return await ctx.db.insert("versions", { businessId: b.biz, videoId, number: 1, status: "ready", bunnyGuid: "g", fileName: "a.mp4", lengthSeconds: 3600, startTimecode: "01:00:00:00", createdAt: 0 } as never) as Id<"versions">;
    });
    const used = () => t.run(async (ctx) => (await ctx.db.get(b.biz))!.sentSeconds ?? 0);
    const go = async () => { expect(await t.mutation(internal.limits.takeHours, { versionId, asBusiness: b.biz } as never)).toBeNull(); await t.mutation(internal.transcripts.begin, { versionId, asBusiness: b.biz } as never); };
    await go();
    expect(await used()).toBe(3600);
    await t.run(async (ctx) => { const r = (await ctx.db.query("transcripts").first())!; expect([r.attempts, r.businessId]).toEqual([1, b.biz]); await ctx.db.patch(r._id, { updatedAt: 0 }); });
    expect(await t.mutation(internal.transcripts.sweepStuck, {})).toEqual({ retried: 1, failed: 0 });
    expect(await used()).toBe(0);
    await go();
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["{}"])));
    await t.mutation(internal.transcripts.finish, { versionId, storageId, wordCount: 1, segmentCount: 1, model: "m", asBusiness: b.biz } as never);
    await t.mutation(internal.limits.giveHours, { versionId, asBusiness: b.biz } as never); // nothing left to give
    expect(await used()).toBe(3600);
  });

  test("Dropbox imports going together are asked again when each version is made", async () => {
    const { t } = await world(), b = await business(t, "Beta Films");
    net();
    const { videoId, fileId } = await t.run(async (ctx) => {
      await ctx.db.patch(b.biz, { newLimits: true });
      const videoId = await ctx.db.insert("videos", { businessId: b.biz, projectId: b.project, title: "V", createdAt: 0, updatedAt: 0 });
      return { videoId, fileId: await ctx.db.insert("dropFiles", { businessId: b.biz, dbxId: "id:1", firstSeenAt: 0, pathLower: "/a/x.mov", pathDisplay: "/a/x.mov", rev: "1", size: 1, status: "importing", lastChangeAt: 0, checks: 0 } as never) as Id<"dropFiles"> };
    });
    const add = () => t.mutation(internal.dropbox.addVersion, { asBusiness: b.biz, fileId, videoId, bunnyGuid: "g", fileName: "x.mov", fileSize: VIDEO_BYTES * 0.6, dropboxPath: "/a/x.mov" } as never);
    await add();
    await expect(add()).rejects.toThrow(/20 GB/);
    await expect(t.mutation(internal.dropbox.addFileVersion, { asBusiness: b.biz, fileId, videoId, fileName: "y.mp4", fileSize: VIDEO_BYTES * 0.6, dropboxPath: "/a/y.mp4", frames: 10, fpsNum: 24, fpsDen: 1, width: 1920, height: 1080, seconds: 1 } as never)).rejects.toThrow(/20 GB/);
  });
});

describe("names that would look like us", () => {
  test("refused however they're spelled, at setup and in Settings; ordinary ones are fine; ours keeps its own", async () => {
    for (const x of ["Wrangler Portal", "WRANGLER-PRODUCTIONS", "W r a n g l e r p o r t a l", "Wrang1er Producti0ns", "Ｗrangler Portal", "Wránglér Productions", "Hill Creative LLC", "WP", "The WranglerPortal Team"]) expect([x, takenName(x)]).toEqual([x, true]);
    for (const x of ["Wrangler Review", "Wrangler Support", "The Wrangler Billing Team", "VVrangler Portal", "Wranɡler Portaɭ Production", "Wrangler Slgn", "WP Support", "wp billing", "Hi11 Creative", "Hill Creative Films", "Heston Hill", "Hest0n Hi!l's business", "Wrangler",
      "Heston J. Hill", "Hill, Heston", "The Hill Creative", "Hills Creative", "Wrangler LLC", "Wrangler Inc", "Wrangler Client Portal", "Wrangler Customer Support", "Wrangler Prod", "Ꮃrangler Portal", "Wrangller Portal", "WP Portal", "My Wrangler Portal",
      "Wrangler Support Center", "Wrangler Billing Department", "Wrangler Security Alerts", "Wrangler Service Desk", "Official Wrangler Productions", "Team Wrangler Productions", "Heston Hill Support", "Hill Creative Billing", "Wrangler Customer Care", "Wrangler Verification"]) expect([x, takenName(x)]).toEqual([x, true]);
    for (const x of ["Northline Creative", "Hillside Films", "Wrangler Ranch Weddings", "WPA Films", "Portal Pictures", "Uphill Creative", "Wes Wrangler", "Heston Blum",
      "Cheston Hill", "Heston Hillard", "Hill Creative Arts", "Cat Wrangler Productions", "Wrangler Apparel", "Wrangler Apple Farm", "Wrangler Services LLC", "Wrangler Signs & Graphics", "Wrangler Accounting", "Code Wrangler Apps", "WP Apps", "HL Creative", "Hi Creative", "WP Video", "Wrangler Video", "Wrangler Service"]) expect([x, takenName(x)]).toEqual([x, false]);
    // Long made-up names are read as fast as any (a pattern that doubled its work each letter took 39 seconds for one of these).
    const from = performance.now();
    for (const x of [`wrangler${"signs".repeat(30)}x`, `wrangler${"㎱".repeat(150)}`, `heston${"s".repeat(150)}`]) takenName(x);
    expect(performance.now() - from).toBeLessThan(500);
    const { t } = await world(), b = await business(t, "Beta Films"), boss = t.withIdentity({ subject: b.bossSub });
    for (const a of [{ name: "Wrangler Productions" }, { ownerName: "Wrangler Support" }, { ownerName: "Heston Hill" }, { legalName: "Hill Creative LLC" }, { emailFromName: "WranglerPortal" }]) await expect(boss.mutation(api.business.updateSettings, a)).rejects.toThrow(/too close to ours/);
    await expect(boss.mutation(api.users.setName, { name: "Wrangler Support" })).rejects.toThrow(/taken/); // a person's name, too
    await boss.mutation(api.business.updateSettings, { name: "Beta Pictures" });
    await t.run((ctx) => ctx.db.patch(b.biz, { protected: true, name: "Wrangler Productions" } as never));
    await boss.mutation(api.business.updateSettings, { emailFromName: "Wrangler Productions" });
  });
});

describe("T4.7 a new business's starting limits", { timeout: 60_000 }, () => {
  test("50 emails a day, codes and copies and receipts still go; 20 GB; 3 hours; lifting works; an older business has none", async () => {
    const { t, admin } = await world(), mails = net(), b = await business(t, "Beta Films"), old = await business(t, "Old Films");
    await t.run((ctx) => ctx.db.patch(b.biz, { newLimits: true }));
    const boss = t.withIdentity({ subject: b.bossSub }), oldBoss = t.withIdentity({ subject: old.bossSub });
    const ctx = { runMutation: (ref: never, args: never) => t.mutation(ref, args), runQuery: (ref: never, args: never) => t.query(ref, args) } as never;
    const send = (businessId: Id<"businesses">, tag: string, must = false) => sendEmail({ to: "maya@harbor.example", subject: "S", text: "x", tag, business: businessId, must }, ctx);
    for (let i = 0; i < EMAILS_A_DAY; i++) expect(await send(b.biz, "share")).toBe("em_1");
    expect(await send(b.biz, "share")).toBe("limit");
    await expect(send(b.biz, "ws-sign", true)).rejects.toThrow(OVER_EMAILS);
    for (const tag of ["ws-code", "ws-copy", "receipt", "guest-code", "code"]) expect(await send(b.biz, tag)).toBe("em_1");
    expect(await send(old.biz, "share")).toBe("em_1");
    expect(mails).toHaveLength(EMAILS_A_DAY + 6);
    const { videoId, versionId } = await t.run(async (c) => {
      const videoId = await c.db.insert("videos", { businessId: b.biz, projectId: b.project, title: "V", createdAt: 0, updatedAt: 0 });
      const versionId = await c.db.insert("versions", { businessId: b.biz, videoId, number: 1, status: "ready", bunnyGuid: "g1", fileName: "a.mp4", fileSize: VIDEO_BYTES - 1000, lengthSeconds: 2 * 3600, startTimecode: "01:00:00:00", createdAt: 0 } as never);
      await c.db.insert("transcripts", { businessId: b.biz, versionId, status: "done", attempts: 1, updatedAt: 0 } as never);
      return { videoId, versionId };
    });
    expect(await boss.query(api.limits.mine, {})).toMatchObject({ used: { emails: 50, bytes: VIDEO_BYTES - 1000, seconds: 0 }, max: { emails: 50 } });
    expect(await oldBoss.query(api.limits.mine, {})).toBeNull();
    await expect(boss.action(api.uploads.startUpload, { videoId, fileName: "b.mp4", fileSize: 5000 })).rejects.toThrow(/20 GB/);
    // Hours are a running total of what was sent: together they can't pass 3, and what failed is given back.
    await t.run((c) => c.db.patch(b.biz, { sentSeconds: 7200 }));
    const next = (s?: number) => t.run((c) => c.db.insert("versions", { businessId: b.biz, videoId, number: 2, status: "ready", bunnyGuid: "g2", fileName: "c.mp4", ...(s ? { lengthSeconds: s } : {}), startTimecode: "01:00:00:00", createdAt: 0 } as never));
    const take = (id: unknown) => t.mutation(internal.limits.takeHours, { versionId: id as Id<"versions">, asBusiness: b.biz } as never), hour = await next(3600);
    expect(await take(await next(3601))).toMatch(/3 hours/);
    expect(await take(hour)).toBeNull();
    for (const id of [hour, versionId, await next()]) expect(await take(id)).toMatch(/3 hours/); // again counts again; an unknown length is half an hour
    await t.mutation(internal.limits.giveHours, { versionId: hour as Id<"versions">, asBusiness: b.biz } as never);
    expect(await take(await next())).toBeNull();
    expect(await boss.query(api.limits.mine, {})).toMatchObject({ used: { seconds: 9000 } });
    expect((await admin.query(api.platform.limitsUsed, {}))[b.biz]).toMatchObject({ emails: 50 });
    await expect(boss.mutation(api.platform.trust, { businessId: b.biz })).rejects.toThrow(/Not allowed/);
    await admin.mutation(api.platform.trust, { businessId: b.biz });
    expect(await send(b.biz, "share")).toBe("em_1");
    expect(await boss.query(api.limits.mine, {})).toBeNull();
  });
});
