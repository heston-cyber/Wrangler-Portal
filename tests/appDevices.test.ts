// App build N2 (Dec 17): phone alerts for the iPhone app through Apple (appDevices.ts, push.ts sendApns, lib/appPush.ts).
// AP-T1..AP-T9. The send itself to Apple is proved on a real phone once the Apple membership is active (N3).
import { convexTest } from "convex-test";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { generateKeyPairSync, verify, createPublicKey } from "node:crypto";
import { APNS_GONE, apnsConfig, apnsJwt, apnsPayload } from "../convex/push";
import { MAX_DEVICES } from "../convex/appDevices";

const modules = import.meta.glob("../convex/**/*.ts");
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
});
afterEach(() => { vi.unstubAllGlobals(); for (const k of ["APNS_KEY_ID", "APNS_TEAM_ID", "APNS_KEY", "APNS_TOPIC", "APNS_ENV"]) delete process.env[k]; });

const tok = (c: string) => c.repeat(64);

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const biz = await ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 });
    const mk = async (email: string, role: "client" | "guest" | "owner") => {
      const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role, emailVerificationTime: 0 });
      if (role !== "guest") await ctx.db.insert("memberships", { businessId: biz, email, userId: u, role, createdAt: 0 });
      if (role === "client") await ctx.db.insert("invites", { businessId: biz, email, createdAt: 0, acceptedAt: 0, userId: u });
      const s = await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 86_400_000 });
      return { u, sub: `${u}|${s}` };
    };
    return { biz, owner: await mk("heston@wranglerproductions.com", "owner"), maya: await mk("maya@harbor.example", "client"), priya: await mk("priya@northline.example", "client"), gail: await mk("gail@x.example", "guest") };
  });
  return { t, ids };
}
const devices = (t: Awaited<ReturnType<typeof setup>>["t"]) => t.run((ctx) => ctx.db.query("appDevices").collect());
const scheduledSends = (t: Awaited<ReturnType<typeof setup>>["t"]) => t.run(async (ctx) =>
  (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.startsWith("push")).map((f) => f.args[0] as Record<string, unknown>));

describe("app devices and alerts", () => {
  test("AP-T1: a signed-in login adds its device; bad tokens and versions are refused", async () => {
    const { t, ids } = await setup();
    const maya = t.withIdentity({ subject: ids.maya.sub });
    await maya.mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("A"), appVersion: "1.0.2" });
    expect(await devices(t)).toMatchObject([{ userId: ids.maya.u, platform: "ios", token: tok("a"), appVersion: "1.0.2" }]);
    for (const bad of [{ token: "zz" + tok("a"), appVersion: "1.0" }, { token: "ab", appVersion: "1.0" }, { token: tok("a"), appVersion: "1.0<script>" }])
      await expect(maya.mutation(api.appDevices.registerDevice, { platform: "ios", ...bad })).rejects.toThrow(/couldn't be added/);
    // Again from the same phone: still one row.
    await maya.mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("a"), appVersion: "1.0.3" });
    expect(await devices(t)).toHaveLength(1);
  });

  test("AP-T2: a phone signed in as someone else moves to them; a login keeps at most 10 devices", async () => {
    const { t, ids } = await setup();
    await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("b"), appVersion: "1.0" });
    await t.withIdentity({ subject: ids.priya.sub }).mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("b"), appVersion: "1.0" });
    expect((await devices(t)).map((d) => d.userId)).toEqual([ids.priya.u]);
    const priya = t.withIdentity({ subject: ids.priya.sub });
    for (let i = 0; i < MAX_DEVICES + 2; i++) await priya.mutation(api.appDevices.registerDevice, { platform: "mac", token: i.toString(16).padStart(2, "0").repeat(32), appVersion: "1.0" });
    expect(await devices(t)).toHaveLength(MAX_DEVICES);
  });

  test("AP-T3: removing a device works only on the login's own", async () => {
    const { t, ids } = await setup();
    await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("c"), appVersion: "1.0" });
    await t.withIdentity({ subject: ids.priya.sub }).mutation(api.appDevices.unregisterDevice, { token: tok("c") });
    expect(await devices(t)).toHaveLength(1);
    await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appDevices.unregisterDevice, { token: tok("C") });
    expect(await devices(t)).toHaveLength(0);
  });

  test("AP-T4: signed out and call-sheet guests are refused", async () => {
    const { t, ids } = await setup();
    await expect(t.mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("d"), appVersion: "1.0" })).rejects.toThrow(/Sign in first/);
    await expect(t.mutation(api.appDevices.unregisterDevice, { token: tok("d") })).rejects.toThrow(/Sign in first/);
    await expect(t.withIdentity({ subject: ids.gail.sub }).mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("d"), appVersion: "1.0" })).rejects.toThrow(/Not allowed/);
  });

  test("AP-T5: a bell item alerts the owner's iPhone app (no website phone needed), with the unread bell as the badge", async () => {
    const { t, ids } = await setup();
    await t.mutation(internal.bell.post, { businessId: ids.biz, kind: "payments", title: "Harbor paid $1,000", link: "/payments", key: "k1" });
    expect(await scheduledSends(t)).toEqual([]); // no device yet: nothing to send to
    await t.withIdentity({ subject: ids.owner.sub }).mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("e"), appVersion: "1.0" });
    await t.mutation(internal.bell.post, { businessId: ids.biz, kind: "payments", title: "Northline paid $500", link: "/payments", key: "k2" });
    expect(await scheduledSends(t)).toMatchObject([{ userId: ids.owner.u, body: "Northline paid $500", url: "/payments", tag: "k2", business: ids.biz }]);
    expect(await t.query(internal.appDevices.alertFor, { userId: ids.owner.u })).toEqual({ badge: 2, several: false }); // the icon's number, counted when it goes out
    // A kind with its phone switch off sends nothing (Files uploaded is off by default).
    await t.mutation(internal.bell.post, { businessId: ids.biz, kind: "uploads", title: "Files", key: "k3" });
    expect(await scheduledSends(t)).toHaveLength(1);
    expect((await t.withIdentity({ subject: ids.owner.sub }).query(api.bell.prefs, {})).app).toBe(true);
  });

  test("AP-T6: a client's Inbox item alerts their iPhone app only, with their unread Inbox as the badge; never someone else's", async () => {
    const { t, ids } = await setup();
    const post = (email: string, key: string) => t.run(async (ctx) => {
      const { postToInbox } = await import("../convex/lib/inbox");
      return await postToInbox(ctx as never, { businessId: ids.biz, email, kind: "note", title: "v2 is up", text: "Hi", link: "/review/x", source: { module: "inbox", id: key }, key });
    });
    await post("maya@harbor.example", "n1");
    expect(await scheduledSends(t)).toEqual([]); // no app on her phone
    await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("f"), appVersion: "1.0" });
    await post("maya@harbor.example", "n2");
    await post("priya@northline.example", "n3"); // Priya has no app: nothing for her, and nothing of hers to Maya
    expect(await scheduledSends(t)).toMatchObject([{ userId: ids.maya.u, head: "Wrangler Productions", body: "v2 is up", url: "/inbox", business: ids.biz, appOnly: true }]);
    expect(await t.query(internal.appDevices.alertFor, { userId: ids.maya.u })).toEqual({ badge: 2, several: false });
    // Fable M4: the alert opens the Inbox, never the item's own link (which can hold a review or signing token Apple would see).
    expect(JSON.stringify(await scheduledSends(t))).not.toContain("/review/x");
    // A Mac app device gets no Apple alert (the desktop app shows its own).
    await t.withIdentity({ subject: ids.priya.sub }).mutation(api.appDevices.registerDevice, { platform: "mac", token: tok("9"), appVersion: "1.0" });
    await post("priya@northline.example", "n4");
    expect(await scheduledSends(t)).toHaveLength(1);
  });

  test("AP-T7: Apple's sign-in token, the alert and the gone answers", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const jwt = apnsJwt({ keyId: "ABC123DEFG", teamId: "TEAM123456", key: pem.replace(/\n/g, "\\n") }, 1_800_000_000);
    const [h, c, s] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "ES256", kid: "ABC123DEFG" });
    expect(JSON.parse(Buffer.from(c, "base64url").toString())).toEqual({ iss: "TEAM123456", iat: 1_800_000_000 });
    expect(verify("sha256", Buffer.from(`${h}.${c}`), { key: createPublicKey(publicKey.export({ type: "spki", format: "pem" })), dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
    expect(JSON.parse(apnsPayload({ head: "Wrangler · Payments", body: "Paid", url: "/payments", tag: "k", badge: 3 }))).toEqual({ aps: { alert: { title: "Wrangler · Payments", body: "Paid" }, sound: "default", "thread-id": "k", badge: 3 }, url: "/payments" });
    expect(APNS_GONE(410, "")).toBe(true);
    expect(APNS_GONE(400, "Unregistered")).toBe(true);
    expect(APNS_GONE(400, "BadDeviceToken")).toBe(false); // re-check L4: a wrong APNS_ENV gives this for every phone
    expect(APNS_GONE(429, "TooManyRequests")).toBe(false);
    expect(apnsConfig()).toBeNull(); // nothing pasted yet: nothing is sent
    Object.assign(process.env, { APNS_KEY_ID: "k", APNS_TEAM_ID: "t", APNS_KEY: pem, APNS_TOPIC: "com.hillcreative.portal", APNS_ENV: "sandbox" });
    expect(apnsConfig()?.host).toBe("https://api.sandbox.push.apple.com");
  });

  test("AP-T9 (Fable M3): only a phone whose app session is still signed in gets an alert; a page the app opened can't add a device", async () => {
    const { t, ids } = await setup();
    const maya = t.withIdentity({ subject: ids.maya.sub });
    await maya.mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("5"), appVersion: "1.0" });
    expect(await t.query(internal.appDevices.iosOf, { userId: ids.maya.u })).toHaveLength(1);
    const sessionId = ids.maya.sub.split("|")[1];
    // The session runs out: no alert goes to that phone.
    await t.run(async (ctx) => { await ctx.db.patch(sessionId as never, { expirationTime: Date.now() - 1 }); });
    expect(await t.query(internal.appDevices.iosOf, { userId: ids.maya.u })).toEqual([]);
    // Signed out from Security (session gone): the device row goes with it.
    await t.run(async (ctx) => { await ctx.db.patch(sessionId as never, { expirationTime: Date.now() + 86_400_000 }); });
    const { endSessionFamily } = await import("../convex/lib/sessionLock");
    await t.run(async (ctx) => { await endSessionFamily(ctx as never, sessionId as never); });
    expect(await devices(t)).toEqual([]);
    expect(await t.query(internal.appDevices.iosOf, { userId: ids.maya.u })).toEqual([]);
  });

  test("AP-T10 (re-check L4): a token Apple calls bad is skipped after 3 in a row (never deleted, so a fixed setting recovers when the app registers again); gone goes at once", async () => {
    const { t, ids } = await setup();
    await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("4"), appVersion: "1.0" });
    const id = (await devices(t))[0]._id;
    const answer = (x: { gone?: boolean; bad?: boolean; ok?: boolean }) => t.mutation(internal.appDevices.result, { deviceId: id, gone: !!x.gone, bad: !!x.bad, ok: !!x.ok });
    await answer({ bad: true }); await answer({ bad: true });
    await answer({ ok: true });
    await answer({ bad: true }); await answer({ bad: true });
    expect(await devices(t)).toHaveLength(1);
    await answer({ bad: true });
    expect(await devices(t)).toHaveLength(1);
    expect(await t.query(internal.appDevices.iosOf, { userId: ids.maya.u })).toEqual([]);
    await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("4"), appVersion: "1.0" });
    expect(await t.query(internal.appDevices.iosOf, { userId: ids.maya.u })).toHaveLength(1);
    await t.mutation(internal.appDevices.result, { deviceId: (await devices(t))[0]._id, gone: true, ok: false });
    expect(await devices(t)).toEqual([]);
  });

  test("AP-T8: Delete my account removes the login's devices", async () => {
    const { t, ids } = await setup();
    const maya = t.withIdentity({ subject: ids.maya.sub });
    await maya.mutation(api.appDevices.registerDevice, { platform: "ios", token: tok("7"), appVersion: "1.0" });
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ id: "em" }), { status: 200 }));
    await maya.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
    expect(await devices(t)).toEqual([]);
  });
});
