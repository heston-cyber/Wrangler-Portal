// @vitest-environment node
// The hand-back passkey end to end (Dec 22, when @simplewebauthn went from 9 to 14): a made-up phone adds a passkey and
// unlocks with it. passkeys.ts runs in Node on Convex, so this file does too. The saved form is pinned: a key already
// saved must keep working when the library changes, or its owner is left with only their PIN.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import schema from "../convex/schema";
import { business, person } from "./helpers/places";
const api = anyApi, modules = import.meta.glob("../convex/**/*.ts");
const ORIGIN = "https://app.wranglerportal.com", RP = "wranglerportal.com";
const was = process.env.SITE_URL;
beforeAll(() => { process.env.SITE_URL = ORIGIN; });
afterAll(() => { if (was === undefined) delete process.env.SITE_URL; else process.env.SITE_URL = was; });

// One fixed key (the published example in RFC 7515, never a real one), so what's saved for it can be compared letter for letter.
const PRIV = createPrivateKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU", y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0", d: "jpsQnnGQmL-YBIffH1136cspYG6-0iY7X1fCE9-E9LI" } });
const pub = createPublicKey(PRIV).export({ format: "jwk" });
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url"), raw = (s: string) => Buffer.from(s, "base64url");
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest();
/** A stranger's key, made fresh. */
const OTHER = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey, OTHER_ID = Buffer.from("a stranger's passkey");
const ID = Buffer.from("a passkey made for the tests"), count = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
/** An ES384 key as a phone would send it: a kind WP doesn't offer. */
const es384 = () => { const k = generateKeyPairSync("ec", { namedCurve: "P-384" }).publicKey.export({ format: "jwk" }); return Buffer.concat([Buffer.from("a501020338222002215830", "hex"), raw(k.x!), Buffer.from("225830", "hex"), raw(k.y!)]); };
const COSE = Buffer.concat([Buffer.from("a5010203262001215820", "hex"), raw(pub.x!), Buffer.from("225820", "hex"), raw(pub.y!)]);
const SAVED = { id: b64(ID), publicKey: b64(COSE), counter: 0 };
const VERIFIED = 0x05, NOT_VERIFIED = 0x01; // present and checked (Face ID or the passcode); only present
const client = (type: string, challenge: string, origin = ORIGIN) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

/** The phone's answer when a passkey is added. */
function made(challenge: string, o: { origin?: string; flags?: number; rp?: string; key?: Buffer } = {}) {
  const auth = Buffer.concat([sha(o.rp ?? RP), Buffer.from([(o.flags ?? VERIFIED) | 0x40]), count(0), Buffer.alloc(16), Buffer.from([0, ID.length]), ID, o.key ?? COSE]);
  const cbor = Buffer.concat([Buffer.from([0xa3, 0x63]), Buffer.from("fmt"), Buffer.from([0x64]), Buffer.from("none"), Buffer.from([0x67]), Buffer.from("attStmt"), Buffer.from([0xa0, 0x68]), Buffer.from("authData"), Buffer.from([0x58, auth.length]), auth]);
  return { id: b64(ID), rawId: b64(ID), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(client("webauthn.create", challenge, o.origin)), attestationObject: b64(cbor), transports: ["internal"] } };
}
/** The phone's answer when it unlocks. */
function answered(challenge: string, n: number, o: { origin?: string; flags?: number; rp?: string; by?: KeyObject; id?: Buffer } = {}) {
  const auth = Buffer.concat([sha(o.rp ?? RP), Buffer.from([o.flags ?? VERIFIED]), count(n)]), said = client("webauthn.get", challenge, o.origin);
  return { id: b64(o.id ?? ID), rawId: b64(o.id ?? ID), type: "public-key", clientExtensionResults: {}, response: { clientDataJSON: b64(said), authenticatorData: b64(auth), signature: b64(sign("sha256", Buffer.concat([auth, sha(said)]), o.by ?? PRIV)) } };
}

async function world() {
  const t = convexTest(schema, modules);
  const b = await business(t, "Alpha Films"), { subs } = await person(t, "mal@alpha.example", [[b.biz, "owner"]]);
  const me = t.withIdentity({ subject: subs[0] }), [userId, sessionId] = subs[0].split("|");
  const keys = () => t.run(async (ctx) => (await ctx.db.query("handBack").collect())[0]?.passkeys ?? []);
  const locked = () => t.run(async (ctx) => (await ctx.db.query("sessionLocks").collect()).length > 0);
  /** As if the phone was handed over for a release. */
  const lock = () => t.run(async (ctx) => {
    const buildId = await ctx.db.insert("wsBuilds", { title: "Talent release", blocks: { type: "doc", content: [] }, fields: {}, signers: [], style: {}, createdAt: 0, updatedAt: 0 } as never);
    const releaseId = await ctx.db.insert("releases", { businessId: b.biz, projectId: b.project, kind: "talent", name: "Riley Quinn", email: "riley@quinn.example", shotIds: [], buildId, createdAt: 0, updatedAt: 0 } as never);
    await ctx.db.insert("sessionLocks", { sessionId, userId, releaseId, tries: 0, at: Date.now() } as never);
  });
  const save = (key: object) => t.run(async (ctx) => { await ctx.db.insert("handBack", { userId, passkeys: [{ ...key, transports: ["internal"], device: "iPhone", at: 1 }], updatedAt: 1 } as never); });
  return { t, me, userId, keys, locked, lock, save };
}

test("a passkey is added, saved in the same form as always, and offered with the same kinds of key", async () => {
  const w = await world();
  const opts = await w.me.action(api.passkeys.registerOptions, { origin: ORIGIN });
  expect(opts).toMatchObject({ rp: { id: RP }, attestation: "none", authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required" }, excludeCredentials: [] });
  expect(raw(opts.user.id).toString()).toBe(w.userId); // the same name on the phone for the same person, never a made-up one
  expect(opts.pubKeyCredParams.map((p: { alg: number }) => p.alg)).toEqual([-8, -7, -257]);
  expect(await w.me.action(api.passkeys.register, { origin: ORIGIN, response: made(opts.challenge), device: "iPhone" })).toEqual({ ok: true });
  expect(await w.keys()).toEqual([{ ...SAVED, transports: ["internal"], device: "iPhone", at: expect.any(Number) }]);
  // It's named the next time, so the same phone isn't added twice.
  expect((await w.me.action(api.passkeys.registerOptions, { origin: ORIGIN })).excludeCredentials).toEqual([{ id: SAVED.id, type: "public-key", transports: ["internal"] }]);
});

test("a key already saved unlocks a handed-over phone, once per challenge, and its count is kept", async () => {
  const w = await world();
  await w.save(SAVED); await w.lock();
  const opts = await w.me.action(api.passkeys.unlockOptions, { origin: ORIGIN });
  expect(opts).toMatchObject({ rpId: RP, userVerification: "required", allowCredentials: [{ id: SAVED.id, type: "public-key", transports: ["internal"] }] });
  const answer = answered(opts.challenge, 7);
  expect(await w.me.action(api.passkeys.unlock, { origin: ORIGIN, response: answer })).toEqual({ ok: true });
  expect(await w.locked()).toBe(false);
  expect((await w.keys())[0]).toMatchObject({ ...SAVED, counter: 7 });
  await w.lock();
  await expect(w.me.action(api.passkeys.unlock, { origin: ORIGIN, response: answer })).rejects.toThrow(/took too long/);
  expect(await w.locked()).toBe(true);
});

test("anything wrong with the answer leaves the phone locked", async () => {
  const w = await world();
  await w.save({ ...SAVED, counter: 5 }); await w.lock();
  const challenge = async () => (await w.me.action(api.passkeys.unlockOptions, { origin: ORIGIN })).challenge as string;
  const signedByOther = (c: string) => { const a = answered(c, 9), s = raw(a.response.signature); s[s.length - 1] ^= 1; return { ...a, response: { ...a.response, signature: b64(s) } }; };
  const wrong: Record<string, (c: string) => object> = {
    "another site's answer": (c) => answered(c, 9, { origin: "https://evil.example" }),
    "a key for another site": (c) => answered(c, 9, { rp: "evil.example" }),
    "nobody checked (no Face ID or passcode)": (c) => answered(c, 9, { flags: NOT_VERIFIED }),
    "another challenge": () => answered(b64("not the challenge that was given"), 9),
    "a count that stood still (a copied key)": (c) => answered(c, 5),
    "a count that went backwards": (c) => answered(c, 4),
    "a changed signature": signedByOther,
    "a stranger's key": (c) => answered(c, 9, { by: OTHER, id: OTHER_ID }),
    "a key that isn't on their list": (c) => answered(c, 9, { id: OTHER_ID }),
    "a stranger's key under the owner's key's name": (c) => answered(c, 9, { by: OTHER }),
    "nothing at all": () => ({}),
  };
  const opened: string[] = [];
  for (const [why, answer] of Object.entries(wrong)) {
    if ((await w.me.action(api.passkeys.unlock, { origin: ORIGIN, response: answer(await challenge()) })).ok || !(await w.locked())) opened.push(why);
  }
  expect(opened).toEqual([]);
  expect((await w.keys())[0]).toMatchObject({ counter: 5 });
  // The right one still works afterwards.
  expect(await w.me.action(api.passkeys.unlock, { origin: ORIGIN, response: answered(await challenge(), 6) })).toEqual({ ok: true });
});

test("a passkey made for another site, another challenge, of a kind not offered, or with nobody checked isn't saved", async () => {
  const w = await world();
  for (const answer of [(c: string) => made(c, { origin: "https://evil.example" }), (c: string) => made(c, { rp: "evil.example" }), (c: string) => made(c, { key: es384() }), (c: string) => made(c, { flags: NOT_VERIFIED }), () => made(b64("not the challenge that was given")), () => ({})]) {
    const { challenge } = await w.me.action(api.passkeys.registerOptions, { origin: ORIGIN });
    await expect(w.me.action(api.passkeys.register, { origin: ORIGIN, response: answer(challenge), device: "iPhone" })).rejects.toThrow(/didn't check out/);
  }
  expect(await w.keys()).toEqual([]);
});

test("MT4: a device in a paused business still signs in with its passkey, and the phone it was handed over on comes back", async () => {
  const { t, me, keys, locked, lock, save, userId } = await world();
  const b = await business(t, "Beta Films");
  await save({ ...SAVED, proved: true });
  await t.run(async (ctx) => {
    for (const m of await ctx.db.query("memberships").collect()) if (m.userId === userId) await ctx.db.insert("businessPauses", { businessId: m.businessId, at: 1, by: "a@b.example", reason: "Not paid" });
    await ctx.db.insert("memberships", { businessId: b.biz, email: "mal@alpha.example", userId, role: "client", createdAt: 9 } as never);
    await ctx.db.insert("twoStep", { userId, onAt: 1, fails: 0, updatedAt: 1 } as never); // two-step is on: this sign-in owes its second step
  });
  expect(await me.query(api.users.me, {})).toMatchObject({ role: null, step: "ask" });
  const o = await me.action(api.passkeys.stepOptions, { origin: ORIGIN, place: "a page's own" });
  expect(await me.action(api.passkeys.step, { origin: ORIGIN, response: answered(o.challenge, 1) })).toEqual({ ok: true });
  expect(await me.query(api.users.me, {})).toMatchObject({ paused: { name: "Alpha Films", kind: "owner" } });
  const mine = await me.query(api.switcher.mine, {});
  expect(mine.places).toHaveLength(2); // and they can go to the other one
  await lock();
  const u = await me.action(api.passkeys.unlockOptions, { origin: ORIGIN });
  expect(await me.action(api.passkeys.unlock, { origin: ORIGIN, response: answered(u.challenge, 2) })).toEqual({ ok: true });
  expect([await locked(), (await keys())[0].counter]).toEqual([false, 2]);
});
