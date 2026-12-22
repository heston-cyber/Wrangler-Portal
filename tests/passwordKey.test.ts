// Dec 22: signing in with a password ran out of time on the live site (lib/passwordKey.ts). The check is now WebAssembly.
// These hold what must not change: passwords made before still work, wrong ones are still refused and counted, a stored
// key is not a way in.
import { Scrypt } from "lucia";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { ConvexError } from "convex/values";
import { passwordCrypto, storedForm } from "../convex/lib/passwordKey";
import { world } from "./payHarness";

const api = anyApi, H = "heston@wranglerproductions.com", PW = "longenoughpässword", NEXT = "anotherlongpassword";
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
afterEach(() => { vi.unstubAllGlobals(); });

async function start() {
  const w = await world(), codes: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_u: unknown, init?: RequestInit) => { const m = /\b(\d{6})\b/.exec(String(JSON.parse(String(init?.body ?? "{}")).text ?? "")); if (m) codes.push(m[1]); return new Response(JSON.stringify({ id: "em" }), { status: 200 }); }));
  const secret = await new Scrypt().hash(PW); // exactly as the library stored it before
  const userId = await w.t.run(async (ctx) => {
    const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", H)).unique())!;
    await ctx.db.patch(u._id, { emailVerificationTime: 1 });
    await ctx.db.insert("authAccounts", { userId: u._id, provider: "password", providerAccountId: H, secret, emailVerified: H } as never);
    return u._id;
  });
  const go = (params: Record<string, unknown>) => w.t.action(api.auth.signIn, { provider: "password", params }) as Promise<{ tokens?: unknown }>;
  const signIn = (password: string, email = H) => go({ flow: "signIn", email, password });
  const stored = () => w.t.run(async (ctx) => (await ctx.db.query("authAccounts").collect()).find((a) => a.providerAccountId === H)!.secret!);
  const no = async (p: Promise<unknown>) => { const e = await p.then(() => null, (x) => x); expect(e).toBeInstanceOf(ConvexError); expect(String(e.data)).toMatch(/don't match/); };
  return { w, codes, secret, userId, go, signIn, stored, no };
}

describe("the password check (Dec 22)", () => {
  test("PK1 the key is the library's own, byte for byte", async () => {
    for (const p of [PW, "e\u0301clair au chocolat", "🎬 long enough 🎬", "x".repeat(300)]) {
      const h = await new Scrypt().hash(p);
      expect(await storedForm(p, h.split(":")[0])).toBe(h);
      expect(await new Scrypt().verify(await storedForm(p, "aa".repeat(16)), p)).toBe(true);
    }
  });

  test("PK2 a password made before still signs in, in any case of the email; wrong ones and unknown emails get the same words", async () => {
    const s = await start();
    expect((await s.signIn(PW)).tokens).toBeTruthy();
    expect((await s.signIn(PW, `  ${H.toUpperCase()} `)).tokens).toBeTruthy();
    await s.no(s.signIn("notthepassword"));
    await s.no(s.signIn(PW, "nobody@else.com"));
    await s.no(s.signIn(""));
    await expect(s.signIn("x".repeat(1001))).rejects.toThrow(/1,000/);
    await expect(s.signIn(PW, "not an email")).rejects.toThrow(/valid email/);
    await expect(s.signIn("x".repeat(1001))).rejects.toThrow(/1,000/);
  });

  test("PK3 the stored key is not a way in, and what isn't a stored password never matches", async () => {
    const s = await start();
    for (const p of [s.secret, s.secret.split(":")[1]]) await s.no(s.signIn(p));
    expect(await passwordCrypto.verifySecret(PW, s.secret)).toBe(true);
    for (const bad of ["", ":", s.secret.slice(0, -1), `${s.secret}0`, `${s.secret}:x`, s.secret.split(":")[0], `:${s.secret.split(":")[1]}`]) expect(await passwordCrypto.verifySecret(PW, bad), bad).toBe(false);
    expect(await passwordCrypto.verifySecret("", s.secret)).toBe(false);
    const a = await passwordCrypto.hashSecret(PW), b = await passwordCrypto.hashSecret(PW);
    expect(a).not.toBe(b); expect(await new Scrypt().verify(a, PW)).toBe(true); // the library reads ours, so going back is safe
  });

  test("PK4 five wrong tries still rest the account, even for the right password", async () => {
    const s = await start();
    for (let i = 0; i < 5; i++) await s.no(s.signIn("notthepassword"));
    await s.no(s.signIn(PW));
  });

  test("PK5 a fault on our side isn't called a wrong password", async () => {
    const s = await start(), key = process.env.JWT_PRIVATE_KEY;
    delete process.env.JWT_PRIVATE_KEY;
    try { const e = await s.signIn(PW).then(() => null, (x) => x); expect(e).toBeTruthy(); expect(e).not.toBeInstanceOf(ConvexError); }
    finally { process.env.JWT_PRIVATE_KEY = key; }
  });

  test("PK6 a reset sets a new password: the new one signs in, the old one doesn't, a short one is refused", async () => {
    const s = await start();
    await s.go({ flow: "reset", email: H });
    const code = s.codes.at(-1)!;
    await expect(s.go({ flow: "reset-verification", email: H, code, newPassword: "short" })).rejects.toThrow(/10 characters/);
    expect((await s.go({ flow: "reset-verification", email: H, code, newPassword: NEXT })).tokens).toBeTruthy();
    const now = await s.stored();
    expect(now).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
    expect(now.split(":")[0]).not.toBe(s.secret.split(":")[0]); // its own salt
    expect(await new Scrypt().verify(now, NEXT)).toBe(true);
    expect((await s.signIn(NEXT)).tokens).toBeTruthy();
    await s.no(s.signIn(PW));
  });

  test("PK7 signing up: a short password is refused; an email that has a login isn't taken over; an owner's right password goes on", async () => {
    const s = await start();
    await expect(s.go({ flow: "signUp", email: H, password: "short" })).rejects.toThrow(/10 characters/);
    await expect(s.go({ flow: "signUp", email: H, password: NEXT })).rejects.toThrow();
    expect(await s.stored()).toBe(s.secret);
    expect((await s.go({ flow: "signUp", email: H, password: PW })).tokens).toBeTruthy();
    await expect(s.go({ flow: "signUp", email: "stranger@else.com", password: NEXT })).rejects.toThrow();
  });

  test("PK8 changing the password and the email from Account still ask for the current one", async () => {
    const s = await start();
    const { tokens } = await s.signIn(PW); expect(tokens).toBeTruthy();
    const sid = await s.w.t.run(async (ctx) => (await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", s.userId)).first())!._id);
    const me = s.w.t.withIdentity({ subject: `${s.userId}|${sid}` });
    expect(await me.action(api.security.changePassword, { current: s.secret, next: NEXT })).toEqual({ error: "wrong" });
    expect(await me.action(api.security.startEmailChange, { newEmail: "new@wranglerproductions.com", current: "notthepassword" })).toEqual({ error: "wrong" });
    await expect(me.action(api.security.changePassword, { current: PW, next: "x".repeat(1001) })).rejects.toThrow(/1,000/);
    expect(await me.action(api.security.changePassword, { current: PW, next: NEXT })).toEqual({ ok: true });
    expect((await s.signIn(NEXT)).tokens).toBeTruthy();
  });
});
