// A second step (Dec 22): the emailed code, and Face ID or a passkey checked for real against a made-up device that signs
// the way WebAuthn's own does. What a bank connection asks of it is budgetBank.test.ts's (TB.8).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { lockForRelease } from "../convex/handBack";
import { PROOF, requireSecondStep } from "../convex/lib/secondStep";
import { world } from "./payHarness";

const api = anyApi, ORIGIN = "https://app.wranglerportal.com";
type W = Awaited<ReturnType<typeof world>>;
type Who = W["heston"];
let mails: Array<{ to: string; subject: string; text: string }> = [];
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-07-01T17:00:00Z") });
  Object.assign(process.env, { SITE_URL: ORIGIN, RESEND_API_KEY: "re_test" });
  mails = [];
  vi.stubGlobal("fetch", vi.fn(async (_u: unknown, init?: RequestInit) => { const b = JSON.parse(String(init?.body ?? "{}")); mails.push({ to: [b.to].flat()[0], subject: b.subject, text: String(b.text ?? b.html) }); return new Response(JSON.stringify({ id: "em" }), { status: 200 }); }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete process.env.RESEND_API_KEY; });

const settle = (w: W) => w.t.finishAllScheduledFunctions(vi.runAllTimers);
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const state = (who: Who) => who.query(api.secondStep.state, {});
const enter = (who: Who, code: string) => who.mutation(api.secondStep.checkCode, { code });
async function code(w: W, who: Who) { mails = []; await who.mutation(api.secondStep.sendCode, {}); await settle(w); return mails.filter((m) => m.subject === "Your code to confirm it's you").map((m) => /\b(\d{6})\b/.exec(m.text)?.[1]).filter(Boolean).at(-1)!; }
const other = (c: string) => String((Number(c) + 1) % 1_000_000).padStart(6, "0");

// ---------- a made-up device ----------
const enc = new TextEncoder(), b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const cat = (...p: Array<Uint8Array | number[]>) => Uint8Array.from(p.flatMap((x) => [...x])), sha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource));
const bytes = (b: Uint8Array) => (b.length < 24 ? cat([0x40 + b.length], b) : b.length < 256 ? cat([0x58, b.length], b) : cat([0x59, b.length >> 8, b.length & 255], b)), str = (s: string) => cat([0x60 + s.length], enc.encode(s));
const der = (n: Uint8Array) => { let i = 0; while (i < n.length - 1 && !n[i]) i++; const x = n[i] & 0x80 ? cat([0], n.slice(i)) : n.slice(i); return cat([2, x.length], x); };
async function device(rp = "wranglerportal.com") {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair, jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const id = crypto.getRandomValues(new Uint8Array(16)), head = async (flags: number, n: number) => cat(await sha(enc.encode(rp)), [flags, 0, 0, 0, n]);
  const client = (type: string, challenge: string, origin: string) => enc.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  let n = 0;
  return {
    id: b64(id),
    async create(o: { challenge: string }, origin = ORIGIN) {
      const cose = cat([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21], bytes(unb(jwk.x!)), [0x22], bytes(unb(jwk.y!)));
      const auth = cat(await head(0x45, 0), new Uint8Array(16), [0, id.length], id, cose);
      return { id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(client("webauthn.create", o.challenge, origin)), attestationObject: b64(cat([0xa3], str("fmt"), str("none"), str("attStmt"), [0xa0], str("authData"), bytes(auth))), transports: ["internal"] } };
    },
    async get(o: { challenge: string }, { origin = ORIGIN, seen = true } = {}) {
      const data = client("webauthn.get", o.challenge, origin), auth = await head(seen ? 0x05 : 0x01, ++n);
      const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, cat(auth, await sha(data)) as BufferSource)), rs = cat(der(raw.slice(0, 32)), der(raw.slice(32)));
      return { id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(data), authenticatorData: b64(auth), signature: b64(cat([0x30, rs.length], rs)) } };
    },
  };
}
type Device = Awaited<ReturnType<typeof device>>;
const options = (who: Who) => who.action(api.passkeys.stepOptions, { origin: ORIGIN });
const answer = (who: Who, response: unknown) => who.action(api.passkeys.step, { origin: ORIGIN, response });
const add = async (who: Who, d: Device) => who.action(api.passkeys.register, { origin: ORIGIN, response: await d.create(await who.action(api.passkeys.registerOptions, { origin: ORIGIN })), device: "Mac" });

describe("a second step", () => {
  test("the code: to their own email, only its hash kept, right once, gone after 5 wrong ones or 10 minutes", async () => {
    const w = await world(), c = await code(w, w.heston);
    expect(mails.map((m) => m.to)).toEqual([(await state(w.heston)).email]);
    const kept = await w.t.run(async (ctx) => JSON.stringify([await ctx.db.query("secondSteps").collect(), await ctx.db.system.query("_scheduled_functions").collect()]));
    expect([kept.includes(c), kept.includes("secondStep:codeMail")]).toEqual([false, true]);
    expect((await w.t.run((ctx) => ctx.db.query("emailLog").collect())).every((r) => !r.businessId)).toBe(true); // no business's log has it
    await expect(w.heston.mutation(api.secondStep.sendCode, {})).rejects.toThrow(/on its way/);
    expect(await enter(w.maya, c)).toEqual({ error: "expired" }); // someone else's code is nothing to her
    expect(await enter(w.heston, other(c))).toEqual({ error: "wrong" });
    expect(await enter(w.heston, c)).toEqual({ ok: true });
    expect(await state(w.heston)).toMatchObject({ passed: false, proved: true, passkey: false }); // proof for setting up, not a second step
    expect(await enter(w.heston, c)).toEqual({ error: "expired" }); // once
    later(60_000);
    const two = await code(w, w.heston);
    for (let i = 0; i < 4; i++) expect(await enter(w.heston, other(two))).toEqual({ error: "wrong" });
    expect(await enter(w.heston, other(two))).toEqual({ error: "tooMany" });
    expect(await enter(w.heston, two)).toEqual({ error: "expired" });
    later(60_000);
    const three = await code(w, w.heston);
    later(10 * 60_000);
    expect(await enter(w.heston, three)).toEqual({ error: "expired" });
    expect((await state(w.heston)).proved).toBe(false); // and the proof ran out too
    for (let i = 0; i < 7; i++) { later(60_000); await w.heston.mutation(api.secondStep.sendCode, {}); }
    later(60_000);
    await expect(w.heston.mutation(api.secondStep.sendCode, {})).rejects.toThrow(/one day/);
    await settle(w);
  });

  test("Face ID set up right after a code counts from then on; one added without it only hands a phone back", async () => {
    const w = await world(), plain = await device(), d = await device();
    await add(w.heston, plain); // an owner at an open computer, nothing proved
    expect(await state(w.heston)).toMatchObject({ passed: false, passkey: false });
    await expect(options(w.heston)).rejects.toThrow(/isn't set up/);
    expect(await enter(w.heston, await code(w, w.heston))).toEqual({ ok: true });
    await add(w.heston, d);
    expect(await state(w.heston)).toMatchObject({ passed: true, passkey: true }); // setting it up was one
    later(11 * 60_000);
    expect(await state(w.heston)).toMatchObject({ passed: false, passkey: true });
    const o = await options(w.heston), good = await d.get(o);
    expect(o.allowCredentials.map((k: { id: string }) => k.id)).toEqual([d.id]);
    expect(await answer(w.heston, good)).toEqual({ ok: true });
    expect((await state(w.heston)).passed).toBe(true);
    await expect(answer(w.heston, good)).rejects.toThrow(/took too long/); // the same answer again
    // From the first one on, the inbox alone is never enough again: no code is sent, and one that was isn't proof.
    await expect(w.heston.mutation(api.secondStep.sendCode, {})).rejects.toThrow(/only works before/);
    later(11 * 60_000);
    await add(w.heston, await device());
    expect(await state(w.heston)).toMatchObject({ passed: false, proved: false }); // that one only hands a phone back
  });

  test("a pass isn't stretched: adding more keys never restarts its ten minutes, and nothing takes a key's place", async () => {
    const w = await world(), d = await device(), more = await device();
    await enter(w.heston, await code(w, w.heston)); await add(w.heston, d);
    later(9 * 60_000);
    await add(w.heston, more); // still inside them: it counts, and that's all
    expect((await options(w.heston)).allowCredentials).toHaveLength(2);
    later(2 * 60_000);
    expect(await state(w.heston)).toMatchObject({ passed: false, proved: false });
    // The owner's own hand-back page, with nothing proved: it can't take the place of one that counts, nor take it off.
    await expect(add(w.heston, d)).rejects.toThrow(/set up already/);
    await expect(w.heston.mutation(api.handBack.removePasskey, { id: d.id })).rejects.toThrow(/Settings › Security/);
    await expect(w.heston.mutation(api.secondStep.sendCode, {})).rejects.toThrow(/only works before/);
    expect((await options(w.heston)).allowCredentials).toHaveLength(2);
    await settle(w);
  });

  test("a device that already hands the phone back can be set up to count, and running out of time says so", async () => {
    const w = await world(), plain = await device(), d = await device(), begin = (step?: true) => w.heston.action(api.passkeys.registerOptions, { origin: ORIGIN, ...(step ? { step } : {}) });
    await add(w.heston, plain);
    expect((await begin()).excludeCredentials.map((k: { id: string }) => k.id)).toEqual([plain.id]);
    await expect(begin(true)).rejects.toThrow(/Confirm it's you/); // meant to count, so not added as one that doesn't
    await enter(w.heston, await code(w, w.heston));
    const slow = await d.create(await begin(true));
    later(10 * 60_000 - 1);
    later(2);
    await expect(w.heston.action(api.passkeys.register, { origin: ORIGIN, response: slow, device: "Mac" })).rejects.toThrow(/Confirm it's you/);
    expect(await state(w.heston)).toMatchObject({ passkey: false });
    await enter(w.heston, await code(w, w.heston));
    const o = await begin(true);
    expect(o.excludeCredentials).toEqual([]); // the device isn't told to refuse
    await w.heston.action(api.passkeys.register, { origin: ORIGIN, response: await d.create(o), device: "Mac" });
    expect(await state(w.heston)).toMatchObject({ passed: true, passkey: true });
    expect((await begin(true)).excludeCredentials.map((k: { id: string }) => k.id)).toEqual([d.id]);
    await settle(w);
  });

  test("a wrong answer never passes: another key, another site, nobody looked at, a stale one, a key taken off", async () => {
    const w = await world(), d = await device(), plain = await device();
    await add(w.heston, plain);
    await enter(w.heston, await code(w, w.heston)); await add(w.heston, d);
    later(11 * 60_000);
    const no = async (make: (o: { challenge: string }) => Promise<unknown>) => expect(await answer(w.heston, await make(await options(w.heston)))).toEqual({ ok: false });
    await no(async (o) => plain.get(o));                                           // a key that only hands a phone back
    await no(async (o) => ({ ...(await (await device()).get(o)), id: d.id, rawId: d.id })); // someone else's, saying it's this one
    await no(async (o) => d.get(o, { origin: "https://evil.example" }));
    await no(async (o) => d.get(o, { seen: false }));                               // no face, finger or passcode
    await no(async () => d.get({ challenge: b64(new Uint8Array(32)) }));
    await no(async () => ({}));
    const slow = await d.get(await options(w.heston));
    later(5 * 60_000);
    await expect(answer(w.heston, slow)).rejects.toThrow(/took too long/);
    await expect(w.heston.mutation(api.twoStep.removeKey, { id: d.id })).rejects.toThrow(/Confirm it's you/);
    expect(await answer(w.heston, await d.get(await options(w.heston)))).toEqual({ ok: true });
    const gone = await d.get(await options(w.heston));
    await w.heston.mutation(api.twoStep.removeKey, { id: d.id });
    expect(await answer(w.heston, gone)).toEqual({ ok: false });
    expect(await state(w.heston)).toMatchObject({ passkey: false });
    await settle(w);
  });

  test("it's this sign-in's alone: not another device's, not another person's, and not a phone that's handed over", async () => {
    const w = await world(), d = await device(), need = (who: Who, methods?: typeof PROOF) => who.run(async (ctx) => { await requireSecondStep(ctx as never, undefined, methods); return true; });
    const userId = await w.t.run(async (ctx) => (await ctx.db.query("memberships").collect()).find((m) => m.role === "owner" && m.businessId === w.A)!.userId!);
    const second = w.t.withIdentity({ subject: await w.t.run(async (ctx) => `${userId}|${await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 3_600_000 })}`) }) as unknown as Who;
    await enter(w.heston, await code(w, w.heston));
    await expect(need(w.heston)).rejects.toThrow(/Confirm it's you/);
    expect(await need(w.heston, PROOF)).toBe(true);
    await add(w.heston, d);
    expect(await need(w.heston)).toBe(true);
    for (const who of [second, w.maya, w.boss]) await expect(need(who as Who)).rejects.toThrow(/Confirm it's you/);
    await expect(need(w.t as never)).rejects.toThrow(/Sign in first/);
    await expect(options(w.maya)).rejects.toThrow(/isn't set up/);
    // A client who proved who they are can set one up too; without that, only an owner adds a passkey.
    await expect(w.maya.action(api.passkeys.registerOptions, { origin: ORIGIN })).rejects.toThrow(/Not allowed/);
    await enter(w.maya, await code(w, w.maya)); await add(w.maya, await device());
    expect(await state(w.maya)).toMatchObject({ passed: true, passkey: true });
    // Handed over for a release: what passed a moment ago is no use to whoever holds the phone.
    await w.t.run(async (ctx) => {
      const { sessionId } = (await ctx.db.query("secondSteps").collect()).find((r) => r.userId === userId && r.method === "passkey")!;
      const buildId = await ctx.db.insert("wsBuilds", { businessId: w.A, title: "R", blocks: [], fields: {}, style: {}, signers: [], createdAt: 0, updatedAt: 0 } as never);
      const releaseId = await ctx.db.insert("releases", { businessId: w.A, kind: "talent", name: "R", email: "r@x.example", shotIds: [], buildId, createdAt: 0, updatedAt: 0 });
      await ctx.db.insert("sessionLocks", { sessionId, userId, releaseId, tries: 0, at: Date.now() });
    });
    await expect(need(w.heston)).rejects.toThrow(/Not allowed/);
    await expect(state(w.heston)).rejects.toThrow(/Not allowed/);
  });

  test("an owner's login from before logins had a role can pass one too; handing the phone over drops a pass", async () => {
    const w = await world(), d = await device();
    await w.t.run(async (ctx) => { for (const u of await ctx.db.query("users").collect()) if (u.role === "owner") await ctx.db.patch(u._id, { role: undefined }); });
    await enter(w.heston, await code(w, w.heston)); await add(w.heston, d);
    expect((await state(w.heston)).until).toBe(Date.now() + 10 * 60_000);
    await w.heston.mutation(api.handBack.setPin, { pin: "2580" });
    const { userId, releaseId } = await w.t.run(async (ctx) => {
      const buildId = await ctx.db.insert("wsBuilds", { businessId: w.A, title: "R", blocks: [], fields: {}, style: {}, signers: [], createdAt: 0, updatedAt: 0 } as never);
      return { userId: (await ctx.db.query("secondSteps").first())!.userId, releaseId: await ctx.db.insert("releases", { businessId: w.A, kind: "talent", name: "R", email: "r@x.example", shotIds: [], buildId, createdAt: 0, updatedAt: 0 }) };
    });
    await w.heston.run((ctx) => lockForRelease(ctx as never, userId, releaseId));
    expect(await w.heston.mutation(api.handBack.unlockWithPin, { pin: "2580" })).toEqual({ ok: true });
    expect(await state(w.heston)).toMatchObject({ passed: false, until: null, passkey: true });
  });

  test("rows go a day after their last use", async () => {
    const w = await world(), { internal } = await import("../convex/_generated/api");
    await enter(w.heston, await code(w, w.heston));
    expect(await w.t.mutation(internal.secondStep.sweep, {})).toBe(0);
    later(25 * 3_600_000);
    expect(await w.t.mutation(internal.secondStep.sweep, {})).toBe(1);
  });
});
