// Dec 18 (Fable re-check L6): a sign-in that never says which device it is, driven end to end through the real
// password sign-in (auth.signIn → beforeSessionCreation → silentSignins row → check-in or the two-minute check).
import { Scrypt } from "lucia";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";

const api = anyApi;
const H = "heston@wranglerproductions.com";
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
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

type W = Awaited<ReturnType<typeof world>>;
type Sent = { to: string; text: string };
const stubMail = (mails: Sent[]) => vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url === "https://api.resend.com/emails") { const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], text: b.text }); return new Response(JSON.stringify({ id: "em" }), { status: 200 }); }
  return new Response("{}", { status: 500 });
}));
const PW = "longenoughpassword";
const settle = (w: W) => w.t.finishAllScheduledFunctions(vi.runAllTimers);
const fake = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const KNOWN = { deviceKey: "laptop-key-000000001", label: "Mac · Chrome" };

async function start() {
  const w = await world();
  const mails: Sent[] = [];
  stubMail(mails);
  const secret = await new Scrypt().hash(PW);
  await w.t.run(async (ctx) => {
    const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", H)).unique())!;
    await ctx.db.patch(u._id, { emailVerificationTime: 1 });
    await ctx.db.insert("authAccounts", { userId: u._id, provider: "password", providerAccountId: H, secret, emailVerified: H } as never);
  });
  // The laptop the owner always uses has checked in: later sign-ins are news.
  await w.heston.mutation(api.security.seenDevice, KNOWN);
  later(600_000);
  return { w, mails };
}
const userOf = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", H)).unique())!._id);
async function signIn(w: W) {
  const u = await userOf(w);
  const list = () => w.t.run(async (ctx) => await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", u)).collect());
  const before = new Set((await list()).map((s) => s._id));
  const r = await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signIn", email: H, password: PW } }) as { tokens?: unknown };
  expect(r.tokens).toBeTruthy();
  const s = (await list()).find((x) => !before.has(x._id))!;
  return { sessionId: s._id as Id<"authSessions">, as: w.t.withIdentity({ subject: `${u}|${s._id}` }) };
}
const silentLines = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((l) => l.text.includes("didn't say")));
const rows = (w: W) => w.t.run(async (ctx) => await ctx.db.query("silentSignins").collect());
const silentMails = (mails: Sent[]) => mails.filter((m) => m.text.includes("didn't say which it is"));

describe("silent sign-ins, end to end", () => {
  test("SS-T1: a password sign-in that checks in is cleared and its row removed; one that never does is told once, then its row goes", async () => {
    fake();
    const { w, mails } = await start();
    const honest = await signIn(w);
    await honest.as.mutation(api.security.seenDevice, { deviceKey: "firefox-key-000000001", label: "Firefox on Windows" });
    expect((await rows(w)).map((r) => ({ cleared: r.cleared, s: r.sessionId }))).toEqual([{ cleared: true, s: honest.sessionId }]);
    await settle(w);
    expect(await silentLines(w)).toHaveLength(0);
    expect(await rows(w)).toHaveLength(0); // re-check L4: nothing kept after the two-minute check
    const quiet = await signIn(w);
    await settle(w);
    const lines = await silentLines(w);
    expect(lines.map((l) => l.text)).toEqual(["signed in from a device that didn't say which it is"]);
    expect(silentMails(mails).map((m) => m.to)).toEqual([H]);
    expect(quiet.sessionId).toBeTruthy();
    // Re-check N4: the told row is gone too, with no later sign-in needed.
    expect(await rows(w)).toHaveLength(0);
  }, 30_000);

  test("SS-T2: same millisecond: the owner's check-in clears its own row and the silent one is told (re-check L1)", async () => {
    fake();
    const { w, mails } = await start();
    const quiet = await signIn(w); // the clock doesn't move between these two
    const honest = await signIn(w);
    expect(quiet.sessionId).not.toBe(honest.sessionId);
    await honest.as.mutation(api.security.seenDevice, { deviceKey: "firefox-key-000000002", label: "Firefox on Windows" });
    const r = await rows(w);
    expect(r.filter((x) => x.cleared).map((x) => x.sessionId)).toEqual([honest.sessionId]);
    await settle(w);
    expect(await silentLines(w)).toHaveLength(1);
    expect(silentMails(mails)).toHaveLength(1);
  }, 30_000);

  test("SS-T3: a burst of silent sign-ins: an Activity line each, one email (re-check L2); both same-millisecond rows are looked at", async () => {
    fake();
    const { w, mails } = await start();
    await signIn(w);
    await signIn(w); // same millisecond
    later(200);
    await signIn(w);
    await settle(w);
    expect(await silentLines(w)).toHaveLength(3);
    expect(silentMails(mails)).toHaveLength(1);
  }, 30_000);

  test("SS-T5: sign-ins spaced just under ten minutes still mail every ten minutes; a live one after an 'ended' one is mailed (re-check N3)", async () => {
    fake();
    const { w, mails } = await start();
    for (let i = 0; i < 4; i++) { await signIn(w); await settle(w); later(540_000 - 120_000); }
    expect(await silentLines(w)).toHaveLength(4);
    expect(silentMails(mails)).toHaveLength(2); // 0 and ~18 minutes; the ones at ~9 and ~27 fall in a window
    later(700_000);
    // Signed in and out, then signed in again and staying, inside one window: both emails go.
    const gone = await signIn(w);
    await w.t.run(async (ctx) => { await ctx.db.delete(gone.sessionId); });
    later(1_000);
    await signIn(w);
    await settle(w);
    const last = silentMails(mails).slice(-2).map((m) => m.text.includes("already ended"));
    expect(last).toEqual([true, false]);
  }, 30_000);

  test("SS-T6: claims out of order: the owner reloading a page after their own row is gone doesn't clear a silent one (re-check N1)", async () => {
    fake();
    const { w, mails } = await start();
    const quiet = await signIn(w);
    const honest = await signIn(w);
    await honest.as.mutation(api.security.seenDevice, { deviceKey: "firefox-key-000000003", label: "Firefox on Windows" });
    const r = await rows(w);
    const own = r.find((x) => x.cleared)!;
    const silent = r.find((x) => !x.cleared)!;
    expect(silent).toBeTruthy();
    const { internal } = await import("../convex/_generated/api");
    await w.t.mutation(internal.security.silentClaim, { rowId: own._id }); // the owner's check runs first
    await honest.as.mutation(api.security.seenDevice, { deviceKey: "firefox-key-000000003", label: "Firefox on Windows" }); // a reload
    await w.t.mutation(internal.security.silentClaim, { rowId: silent._id });
    expect(await silentLines(w)).toHaveLength(1);
    await settle(w);
    expect(silentMails(mails)).toHaveLength(1);
    expect(quiet.sessionId).toBeTruthy();
  }, 30_000);

  test("SS-T4: a session that already has a device row isn't told (re-check L3); the demo notes no sign-ins (L5)", async () => {
    fake();
    const { w } = await start();
    const s = await signIn(w);
    // Listed some other way than its own check-in (an app page made the row for it).
    const u = await userOf(w);
    await w.t.run(async (ctx) => { await ctx.db.insert("sessionDevices", { userId: u, sessionId: s.sessionId, deviceKey: `app:${s.sessionId}`, label: "iPhone app · Phone", firstSeen: Date.now(), lastSeen: Date.now() }); });
    await settle(w);
    expect(await silentLines(w)).toHaveLength(0);
    const { DEMO_FORBIDDEN_ENV, isDemoDeployment } = await import("../convex/lib/demo");
    const { silentStart } = await import("../convex/lib/silent");
    const saved = [...DEMO_FORBIDDEN_ENV, "DEMO_MODE"].map((k) => [k, process.env[k]] as const);
    for (const k of DEMO_FORBIDDEN_ENV) delete process.env[k];
    process.env.DEMO_MODE = "1";
    try {
      expect(isDemoDeployment()).toBe(true);
      const n = (await rows(w)).length;
      await w.t.run(async (ctx) => { await silentStart(ctx as never, u); });
      expect(await rows(w)).toHaveLength(n);
    } finally {
      for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  }, 30_000);
});
