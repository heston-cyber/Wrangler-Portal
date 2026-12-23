// Settings › Downloads keeps track of WP's own apps (Heston, Dec 23).
//   MA1 a started Mac download is kept for that login alone, with its version; opening the app adds when and which version
//   MA2 what was there before this was kept still counts: the invite list's download, and an iPhone app in Signed-in devices
//   MA3 the TestFlight address goes only to someone who has the iPhone app, until an address for everyone is set (Apple's only)
//   MA4 signed out, a guest and a handed-over phone get nothing and keep nothing; a browser or a made-up version adds nothing
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { adminOf, world } from "./payHarness";

const api = anyApi, MAYA = "maya@harbor.example", TESTFLIGHT = "https://beta.itunes.apple.com/v1/app/6849289675";
beforeAll(() => { process.env.PLATFORM_ADMINS = "admin@platform.example"; process.env.DOWNLOAD_LINK_KEY = "a-test-download-key-of-plenty-of-letters"; process.env.DOWNLOADS_CHANNEL = "live"; process.env.RESEND_API_KEY = "re_test"; });
afterEach(() => { vi.unstubAllGlobals(); delete process.env.IPHONE_APP_URL; });

async function open() {
  const w = await world();
  await w.t.run(async (ctx) => { for (const u of await ctx.db.query("users").collect()) await ctx.db.patch(u._id, { emailVerificationTime: 1 }); });
  const admin = await adminOf(w);
  await admin.mutation(api.macDownload.setMode, { mode: "accounts" });
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ version: "1.2.0", file: "WP 1.2.0.dmg", size: 5 })));
  const rows = () => w.t.run((ctx) => ctx.db.query("myApps").collect());
  const idOf = (email: string) => w.t.run(async (ctx) => (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", email)).first())!._id);
  /** A signed-in device row, as security.seenDevice writes it. */
  const device = async (email: string, label: string, app?: true) => {
    const userId = await idOf(email);
    await w.t.run(async (ctx) => {
      const sessionId = await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 1e9 });
      await ctx.db.insert("sessionDevices", { userId, sessionId, deviceKey: "k".repeat(20), label, firstSeen: 5, lastSeen: 7, ...(app ? { app } : {}) });
    });
  };
  return { ...w, admin, rows, idOf, device };
}
const NOTHING = { mac: { may: true, downloadedAt: null, version: null, openedAt: null, openedVersion: null }, iphone: { url: null, openedAt: null } };

describe("MA what a login has of WP's own apps", () => {
  test("MA1 the Mac app: downloaded, then opened, for that login alone", async () => {
    const w = await open();
    expect(await w.maya.query(api.myApps.mine, {})).toEqual(NOTHING);
    await w.maya.action(api.macDownload.start, {});
    const got = await w.maya.query(api.myApps.mine, {});
    expect(got.mac).toMatchObject({ version: "1.2.0", openedAt: null });
    expect(Date.now() - got.mac.downloadedAt).toBeLessThan(60_000);
    await w.maya.mutation(api.myApps.opened, { version: "1.2.0" });
    await w.maya.mutation(api.myApps.opened, { version: "1.2.0" });
    await w.maya.mutation(api.myApps.opened, { version: "1.3.0" });
    expect((await w.maya.query(api.myApps.mine, {})).mac).toMatchObject({ version: "1.2.0", openedVersion: "1.3.0" });
    expect(await w.rows()).toHaveLength(1);
    expect(await w.heston.query(api.myApps.mine, {})).toEqual(NOTHING); // nobody else's page says anything of it
  });
  test("MA1 opened again within 6 hours isn't written again; later, or as another version, it is", async () => {
    const w = await open(), at = async () => (await w.rows())[0].openedAt!;
    const back = async (ms: number) => { const [r] = await w.rows(); await w.t.run((ctx) => ctx.db.patch(r._id, { openedAt: Date.now() - ms })); return await at(); };
    await w.maya.mutation(api.myApps.opened, { version: "1.2.0" });
    const lately = await back(5 * 3_600_000);
    await w.maya.mutation(api.myApps.opened, { version: "1.2.0" });
    expect(await at()).toBe(lately);
    await w.maya.mutation(api.myApps.opened, { version: "1.3.0" });
    expect(await at()).toBeGreaterThan(lately);
    const long = await back(7 * 3_600_000);
    await w.maya.mutation(api.myApps.opened, { version: "1.3.0" });
    expect(await at()).toBeGreaterThan(long);
  });
  test("MA1 taken off the list, or signed out, while the file was looked up: no link, nothing kept", async () => {
    const w = await open(), id = await w.idOf(MAYA);
    vi.stubGlobal("fetch", async () => {
      await w.t.run((ctx) => ctx.db.patch(id, { role: "guest" }));
      return new Response(JSON.stringify({ version: "1.2.0", file: "WP 1.2.0.dmg", size: 5 }));
    });
    await expect(w.maya.action(api.macDownload.start, {})).rejects.toThrow(/Sign in first/);
    expect(await w.rows()).toEqual([]);
  });
  test("MA2 what was there before still counts", async () => {
    const w = await open();
    await w.t.run(async (ctx) => { await ctx.db.insert("macDownloadPeople", { email: MAYA, createdAt: 1, sentAt: 1, expiresAt: 2, firstAt: 3, lastAt: 4, lastVersion: "0.1.18" }); });
    await w.device(MAYA, "iPhone app · Maya's iPhone", true);
    expect(await w.maya.query(api.myApps.mine, {})).toMatchObject({ mac: { downloadedAt: 4, version: "0.1.18" }, iphone: { url: TESTFLIGHT, openedAt: 7 } });
  });
  test("MA2 the iPhone app's own check-in is kept, and stays after that phone is signed out", async () => {
    const w = await open();
    await w.maya.mutation(api.security.seenDevice, { deviceKey: "a".repeat(20), label: "Mac · Chrome" });
    await w.maya.mutation(api.security.seenDevice, { deviceKey: "c".repeat(20), label: "iPhone app · only a name" }); // without the app's own flag
    expect((await w.maya.query(api.myApps.mine, {})).iphone).toEqual({ url: null, openedAt: null });
    await w.maya.mutation(api.security.seenDevice, { deviceKey: "b".repeat(20), label: "iPhone app · Maya's iPhone", app: true });
    await w.t.run(async (ctx) => { for (const d of await ctx.db.query("sessionDevices").collect()) await ctx.db.delete(d._id); });
    const { iphone } = await w.maya.query(api.myApps.mine, {});
    expect(iphone.url).toBe(TESTFLIGHT);
    expect(Date.now() - iphone.openedAt).toBeLessThan(60_000);
  });
  test("MA3 the iPhone address: only for who has it, until there's one for everyone", async () => {
    const w = await open();
    await w.device(MAYA, "iPhone · Safari"); await w.device(MAYA, "iPhone app · made up in a browser");
    expect((await w.maya.query(api.myApps.mine, {})).iphone).toEqual({ url: null, openedAt: null });
    for (const bad of ["https://evil.example/app", "https://apps.apple.com.evil.example/x", "http://apps.apple.com/app/id1", "javascript:alert(1)"]) {
      process.env.IPHONE_APP_URL = bad;
      expect((await w.maya.query(api.myApps.mine, {})).iphone.url).toBeNull();
    }
    process.env.IPHONE_APP_URL = "https://testflight.apple.com/join/AbC123";
    expect((await w.maya.query(api.myApps.mine, {})).iphone).toEqual({ url: "https://testflight.apple.com/join/AbC123", openedAt: null });
  });
  test("MA4 nobody, a guest and a handed-over phone: nothing", async () => {
    const w = await open();
    expect(await w.t.query(api.myApps.mine, {})).toBeNull();
    await expect(w.t.mutation(api.myApps.opened, { version: "1.0.0" })).rejects.toThrow(/Sign in first/);
    await w.maya.mutation(api.myApps.opened, { version: "<b>1</b>" });
    expect(await w.rows()).toEqual([]);
    const id = await w.idOf(MAYA);
    await w.t.run(async (ctx) => { await ctx.db.patch(id, { role: "guest" }); });
    expect(await w.maya.query(api.myApps.mine, {})).toBeNull();
    await expect(w.maya.mutation(api.myApps.opened, { version: "1.0.0" })).rejects.toThrow(/Sign in first/);
    await w.t.run(async (ctx) => {
      await ctx.db.patch(id, { role: "client" });
      const sessionId = await ctx.db.insert("authSessions", { userId: id, expirationTime: Date.now() + 1e9 });
      const releaseId = await ctx.db.insert("releases", { kind: "talent", name: "Riley", email: "riley@x.example", shotIds: [], buildId: await ctx.db.insert("wsBuilds", { title: "R", blocks: [], fields: {}, style: {}, signers: [], createdAt: 0, updatedAt: 0 }), createdAt: 0, updatedAt: 0 });
      await ctx.db.insert("sessionLocks", { userId: id, sessionId, releaseId, at: 1, tries: 0 });
    });
    expect(await w.maya.query(api.myApps.mine, {})).toBeNull();
  });
});
