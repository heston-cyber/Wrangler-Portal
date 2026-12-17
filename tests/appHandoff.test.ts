// App build N2 (Dec 17): the app's page hand-off (convex/appHandoff.ts, the "app-handoff" provider in auth.ts). A portal
// page opens inside the iPhone app signed in as the same login, with a 60-second one-time code; the app ends every
// page it opened when it signs out. AH-T1..AH-T39.
import { convexTest } from "convex-test";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { lockForRelease } from "../convex/handBack";
import { sha256Hex } from "../convex/lib/hash";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { HANDOFF_ERROR, MAX_OPEN_CODES, MAX_PAGES, PAGE_DAYS } from "../convex/appHandoff";
import { handoffCode, inAppShell, safeAppPath } from "../src/lib/inApp";

const modules = import.meta.glob("../convex/**/*.ts");

beforeAll(async () => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://handsome-hummingbird-11.convex.site";
  // Convex Auth mints a JWT once a sign-in is accepted; a throwaway RSA pair made here, never a real key.
  const { generateKeyPairSync } = await import("node:crypto");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.JWT_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.JWKS = JSON.stringify({ keys: [{ use: "sig", alg: "RS256", ...pair.publicKey.export({ format: "jwk" }) }] });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const biz = await ctx.db.insert("businesses", { slug: "wrangler", name: "Wrangler Productions", createdAt: 0 });
    const mk = async (email: string, role: "client" | "guest" | "owner") => {
      const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role, emailVerificationTime: 0 });
      if (role === "client") await ctx.db.insert("memberships", { businessId: biz, email, userId: u, role: "client", createdAt: 0 });
      const s = await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 30 * 86_400_000 });
      return { u, s, sub: `${u}|${s}` };
    };
    return { maya: await mk("maya@harbor.example", "client"), priya: await mk("priya@northline.example", "client"), gail: await mk("gail@x.example", "guest"), biz };
  });
  return { t, ids };
}
type T = Awaited<ReturnType<typeof setup>>["t"];
const sessionsOf = (t: T, u: Id<"users">) => t.run(async (ctx) => (await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", u)).collect()).sort((a, b) => a._creationTime - b._creationTime));
/** Open a page the way the app's web view does: sign in with the code. The server makes the page's session, tied. */
async function openPage(t: T, u: Id<"users">, code: string) {
  const before = new Set((await sessionsOf(t, u)).map((s) => s._id));
  const r = await t.action(api.auth.signIn, { provider: "app-handoff", params: { code } }) as { tokens?: unknown };
  expect(r.tokens).toBeTruthy();
  const child = (await sessionsOf(t, u)).find((s) => !before.has(s._id))!;
  expect(child).toBeTruthy();
  return { child: child._id, sub: `${u}|${child._id}` };
}
const lockOn = (t: T, ids: Awaited<ReturnType<typeof setup>>["ids"], sessionId: Id<"authSessions">) => t.run(async (ctx) => {
  const projectId = await ctx.db.insert("projects", { businessId: ids.biz, name: "P", createdAt: 0 } as never);
  const shootId = await ctx.db.insert("shoots", { businessId: ids.biz, projectId, date: "2030-01-01", call: "07:00", location: "X", prepare: [], crew: [], status: "scheduled", history: [], createdAt: 0, updatedAt: 0 } as never);
  const buildId = await ctx.db.insert("wsBuilds", { businessId: ids.biz, title: "R", blocks: [], fields: {}, style: {}, signers: [], createdAt: 0, updatedAt: 0 } as never);
  const releaseId = await ctx.db.insert("releases", { businessId: ids.biz, shootId, projectId, kind: "talent", name: "R", email: "r@x.example", shotIds: [], buildId, createdAt: 0, updatedAt: 0 } as never);
  return await ctx.db.insert("sessionLocks", { sessionId, userId: ids.maya.u, releaseId, tries: 0, at: 0 });
});

describe("app page hand-off", () => {
  test("AH-T1: start gives a 256-bit code that lasts 60 seconds; only its SHA-256 is kept", async () => {
    const { t, ids } = await setup();
    const { code } = await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appHandoff.start, {});
    expect(code).toMatch(/^[0-9a-f]{64}$/);
    const rows = await t.run((ctx) => ctx.db.query("appHandoffs").collect());
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(code);
    expect(rows[0]).toMatchObject({ userId: ids.maya.u, parentSessionId: ids.maya.s });
    expect(rows[0].expiresAt - rows[0].createdAt).toBe(60_000);
  });

  test("AH-T2: the code signs in a new page session for the same login, once, tied to the app by the server", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const { code } = await app.mutation(api.appHandoff.start, {});
    const { child, sub } = await openPage(t, ids.maya.u, code);
    expect(child).not.toBe(ids.maya.s);
    const row = (await t.run((ctx) => ctx.db.query("appHandoffs").collect()))[0];
    expect(row.childSessionId).toBe(child); // tied in the same step; nothing the page does or doesn't do changes it
    const s = await t.run((ctx) => ctx.db.get(child));
    expect(s!.expirationTime - Date.now()).toBeLessThanOrEqual(PAGE_DAYS * 86_400_000);
    // Spent: a second sign-in with the same code is refused, with the one generic answer.
    await expect(t.action(api.auth.signIn, { provider: "app-handoff", params: { code } })).rejects.toThrow(HANDOFF_ERROR);
    expect(await t.withIdentity({ subject: sub }).query(api.users.me, {})).toMatchObject({ email: "maya@harbor.example", role: "client" });
  });

  test("AH-T3: a wrong, malformed or expired code opens nothing", async () => {
    const { t, ids } = await setup();
    const { code } = await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appHandoff.start, {});
    for (const bad of ["", "nope", "f".repeat(64), code.toUpperCase(), `${code} `])
      await expect(t.action(api.auth.signIn, { provider: "app-handoff", params: { code: bad } })).rejects.toThrow(HANDOFF_ERROR);
    await t.run(async (ctx) => { for (const h of await ctx.db.query("appHandoffs").collect()) await ctx.db.patch(h._id, { expiresAt: Date.now() - 1 }); });
    await expect(t.action(api.auth.signIn, { provider: "app-handoff", params: { code } })).rejects.toThrow(HANDOFF_ERROR);
    expect(await sessionsOf(t, ids.maya.u)).toHaveLength(1); // still only the app's own
  });

  test("AH-T4: a code only ever signs in the login that asked; another login can't end someone else's pages", async () => {
    const { t, ids } = await setup();
    const { code } = await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appHandoff.start, {});
    await openPage(t, ids.maya.u, code);
    expect(await sessionsOf(t, ids.priya.u)).toHaveLength(1); // nothing new for Priya
    await t.withIdentity({ subject: ids.priya.sub }).mutation(api.appHandoff.endPages, {});
    expect(await sessionsOf(t, ids.maya.u)).toHaveLength(2);
  });

  test("AH-T5: the app session must still be signed in and not handed over", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const { code } = await app.mutation(api.appHandoff.start, {});
    const lock = await lockOn(t, ids, ids.maya.s);
    await expect(t.action(api.auth.signIn, { provider: "app-handoff", params: { code } })).rejects.toThrow(HANDOFF_ERROR);
    await expect(app.mutation(api.appHandoff.start, {})).rejects.toThrow(/Not allowed/);
    await t.run((ctx) => ctx.db.delete(lock));
    const { code: c2 } = await app.mutation(api.appHandoff.start, {});
    await t.run((ctx) => ctx.db.delete(ids.maya.s)); // signed out on the server
    await expect(t.action(api.auth.signIn, { provider: "app-handoff", params: { code: c2 } })).rejects.toThrow(HANDOFF_ERROR);
    await expect(app.mutation(api.appHandoff.start, {})).rejects.toThrow(/Sign in first/);
  });

  test("AH-T6: signed out and call-sheet guests are refused; a code for a login that lost its email opens nothing", async () => {
    const { t, ids } = await setup();
    for (const f of [api.appHandoff.start, api.appHandoff.endPages]) await expect(t.mutation(f, {})).rejects.toThrow(/Sign in first/);
    const g = t.withIdentity({ subject: ids.gail.sub });
    for (const f of [api.appHandoff.start, api.appHandoff.endPages]) await expect(g.mutation(f, {})).rejects.toThrow(/Not allowed/);
    const { code } = await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appHandoff.start, {});
    await t.run((ctx) => ctx.db.patch(ids.maya.u, { email: undefined }));
    await expect(t.action(api.auth.signIn, { provider: "app-handoff", params: { code } })).rejects.toThrow(HANDOFF_ERROR);
  });

  test("AH-T7: endPages ends every page the app opened (sessions and refresh tokens), and nothing else", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const own = await t.run((ctx) => ctx.db.insert("authSessions", { userId: ids.maya.u, expirationTime: Date.now() + 86_400_000 })); // a browser of hers
    const a = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    const b = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    const refresh = await t.run((ctx) => ctx.db.query("authRefreshTokens").collect());
    expect(refresh.some((r) => r.sessionId === a.child) && refresh.some((r) => r.sessionId === b.child)).toBe(true);
    await app.mutation(api.appHandoff.endPages, {});
    expect((await sessionsOf(t, ids.maya.u)).map((s) => s._id).sort()).toEqual([ids.maya.s, own].sort());
    expect((await t.run((ctx) => ctx.db.query("authRefreshTokens").collect())).filter((r) => r.sessionId === a.child || r.sessionId === b.child)).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("appHandoffs").collect())).toEqual([]);
  });

  test("AH-T8: at most 5 open codes per app session; a page can't open pages, whatever it does (review M2)", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    for (let i = 0; i < MAX_OPEN_CODES; i++) await app.mutation(api.appHandoff.start, {});
    await expect(app.mutation(api.appHandoff.start, {})).rejects.toThrow(/Too many pages/);
    await t.run(async (ctx) => { for (const h of await ctx.db.query("appHandoffs").collect()) await ctx.db.delete(h._id); });
    const p = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    const page = t.withIdentity({ subject: p.sub });
    await expect(page.mutation(api.appHandoff.start, {})).rejects.toThrow(/Not allowed/);
    await expect(page.mutation(api.appDevices.registerDevice, { platform: "ios", token: "a".repeat(64), appVersion: "1.0" })).rejects.toThrow(/Not allowed/);
  });

  test("AH-T9: an app keeps its newest 20 pages; the oldest ends when another opens", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const pages: Array<Id<"authSessions">> = [];
    for (let i = 0; i <= MAX_PAGES; i++) pages.push((await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code)).child);
    const live = new Set((await sessionsOf(t, ids.maya.u)).map((s) => s._id));
    expect(live.has(pages[0])).toBe(false);
    expect(pages.slice(1).every((p) => live.has(p))).toBe(true);
    expect(live.has(ids.maya.s)).toBe(true);
  }, 60_000);

  test("AH-T10: a hand-over lock on a page locks the app and its other pages, and the reverse (review H1)", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const a = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    const b = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    const lock = await lockOn(t, ids, a.child);
    for (const sub of [ids.maya.sub, b.sub]) expect((await t.withIdentity({ subject: sub }).query(api.users.me, {}))?.locked).toBeTruthy();
    await expect(app.mutation(api.appHandoff.start, {})).rejects.toThrow(/Not allowed/);
    await t.run((ctx) => ctx.db.delete(lock));
    expect((await app.query(api.users.me, {}))?.locked).toBeNull();
    await lockOn(t, ids, ids.maya.s);
    for (const sub of [a.sub, b.sub]) expect((await t.withIdentity({ subject: sub }).query(api.users.me, {}))?.locked).toBeTruthy();
  });

  test("AH-T11: signing the app out on the server ends its pages (review H2)", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const a = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    // The app's session simply gone (signed out, expired): the page stops answering at once.
    const b = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    void b;
    await t.run((ctx) => ctx.db.patch(ids.maya.s, { expirationTime: Date.now() - 1 }));
    expect(await t.withIdentity({ subject: a.sub }).query(api.users.me, {})).toMatchObject({ allowed: false, ended: true });
    await t.run((ctx) => ctx.db.patch(ids.maya.s, { expirationTime: Date.now() + 86_400_000 }));
    // Settings › Security › Sign out this device, from another of her sessions: the app and every page go.
    const laptop = await t.run((ctx) => ctx.db.insert("authSessions", { userId: ids.maya.u, expirationTime: Date.now() + 86_400_000 }));
    await t.run((ctx) => ctx.db.insert("sessionDevices", { userId: ids.maya.u, sessionId: ids.maya.s, deviceKey: "phone", label: "iPhone", firstSeen: 0, lastSeen: 0 } as never));
    await t.withIdentity({ subject: `${ids.maya.u}|${laptop}` }).mutation(api.security.signOutDevice, { sessionId: ids.maya.s });
    expect((await sessionsOf(t, ids.maya.u)).map((s) => s._id)).toEqual([laptop]);
  });

  test("AH-T12: Delete my account removes the app's codes and pages", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    await app.mutation(api.appHandoff.start, {});
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ id: "em" }), { status: 200 }));
    await app.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
    expect(await t.run((ctx) => ctx.db.query("appHandoffs").collect())).toEqual([]);
  });

  test("AH-T14: handed over in a page, the lock sits on the app itself: it outlives the page, the sweep and Sign out of pages; no alert to that phone (re-check M-A, M-B)", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    await app.mutation(api.appDevices.registerDevice, { platform: "ios", token: "e".repeat(64), appVersion: "1.0" });
    const a = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    const pepper = process.env.HANDBACK_PEPPER || process.env.JWT_PRIVATE_KEY || "";
    const releaseLock = await lockOn(t, ids, a.child); // a release row to hand over for
    const releaseId = await t.run(async (ctx) => { const l = (await ctx.db.get(releaseLock))!; await ctx.db.delete(releaseLock); return l.releaseId; });
    await t.run(async (ctx) => { await ctx.db.insert("handBack", { userId: ids.maya.u, pinSalt: "s", pinHash: "h", pinKey: (await sha256Hex(`wp-handback-key:${pepper}`)).slice(0, 12), passkeys: [], updatedAt: 0 }); });
    await t.withIdentity({ subject: a.sub }).run(async (ctx) => { await lockForRelease(ctx as never, ids.maya.u, releaseId); });
    expect((await t.run((ctx) => ctx.db.query("sessionLocks").collect())).map((l) => l.sessionId)).toEqual([ids.maya.s]);
    expect(await t.query(internal.appDevices.iosOf, { userId: ids.maya.u })).toEqual([]);
    // Ending the pages (the app's sign-out stopping half way) leaves the app locked.
    await app.mutation(api.appHandoff.endPages, {});
    expect((await app.query(api.users.me, {}))?.locked).toBeTruthy();
    await expect(app.mutation(api.appHandoff.start, {})).rejects.toThrow(/Not allowed/);
    // The sweep only clears locks whose own (app) session has ended.
    vi.useFakeTimers({ now: Date.now() + 4 * 3_600_000, toFake: ["Date"] });
    await t.run(async (ctx) => { await ctx.db.patch(ids.maya.s, { expirationTime: Date.now() + 86_400_000 }); });
    expect(await t.mutation(internal.handBack.sweep, {})).toBe(0);
    expect((await app.query(api.users.me, {}))?.locked).toBeTruthy();
  });

  test("AH-T15: the code comes from the iPhone app itself, once; links can't reach the hand-off page (re-check L1)", () => {
    for (const bad of ["/app-handoff", "/app-handoff#code=" + "a".repeat(64), "/APP-HANDOFF?x", "/app-handoff/"]) expect(safeAppPath(bad)).toBe("/");
    expect(safeAppPath("/app-handoffs-guide")).toBe("/app-handoffs-guide");
    const code = "c".repeat(64);
    vi.stubGlobal("window", { wranglerApp: { v: 1, handoff: code } });
    expect(handoffCode()).toBe(code);
    expect(handoffCode()).toBe(""); // read once
    vi.stubGlobal("window", { wranglerDesktop: { v: 1, handoff: code } });
    expect(handoffCode()).toBe(""); // the desktop app doesn't use the hand-off
    vi.stubGlobal("window", { wranglerApp: { v: 1, handoff: "zz" } });
    expect(handoffCode()).toBe("");
  });

  test("AH-T16 (final check): unlock with the PIN from a page or the app; wrong tries share one count; five wrong end the app and every page", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const a = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    const b = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    const pepper = process.env.HANDBACK_PEPPER || process.env.JWT_PRIVATE_KEY || "";
    const pinHash = await sha256Hex(`wp-handback:${await sha256Hex(pepper)}:salt:2580`);
    await t.run(async (ctx) => { await ctx.db.insert("handBack", { userId: ids.maya.u, pinSalt: "salt", pinHash, pinKey: (await sha256Hex(`wp-handback-key:${pepper}`)).slice(0, 12), passkeys: [], updatedAt: 0 }); });
    const tmp = await lockOn(t, ids, a.child);
    const releaseId = await t.run(async (ctx) => { const l = (await ctx.db.get(tmp))!; await ctx.db.delete(tmp); return l.releaseId; });
    const handOver = () => t.withIdentity({ subject: a.sub }).run(async (ctx) => { await lockForRelease(ctx as never, ids.maya.u, releaseId); });
    await handOver();
    expect(await t.withIdentity({ subject: b.sub }).mutation(api.handBack.unlockWithPin, { pin: "0000" })).toEqual({ ok: false, left: 4 });
    expect(await app.mutation(api.handBack.unlockWithPin, { pin: "1111" })).toEqual({ ok: false, left: 3 });
    expect(await t.withIdentity({ subject: a.sub }).mutation(api.handBack.unlockWithPin, { pin: "2580" })).toEqual({ ok: true });
    for (const sub of [ids.maya.sub, a.sub, b.sub]) expect((await t.withIdentity({ subject: sub }).query(api.users.me, {}))?.locked).toBeNull();
    // Again, then five wrong: the app, both pages and the tie rows end.
    await handOver();
    for (let i = 0; i < 4; i++) await app.mutation(api.handBack.unlockWithPin, { pin: "0000" });
    expect(await t.withIdentity({ subject: b.sub }).mutation(api.handBack.unlockWithPin, { pin: "0000" })).toEqual({ ok: false, signedOut: true });
    expect(await sessionsOf(t, ids.maya.u)).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("appHandoffs").collect())).toEqual([]);
  });

  test("AH-T17 (final check): a password or email change in a page keeps the app's family; an Inbox note can't link to the hand-off page", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const a = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    expect(new Set(await t.query(internal.security.familyMembers, { sessionId: a.child }))).toEqual(new Set([ids.maya.s, a.child]));
    expect(await t.query(internal.security.familyMembers, { sessionId: ids.priya.s })).toEqual([ids.priya.s]);
    const owner = await t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner", emailVerificationTime: 0 });
      await ctx.db.insert("memberships", { businessId: ids.biz, email: "heston@wranglerproductions.com", userId: u, role: "owner", createdAt: 0 });
      const s = await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 86_400_000 });
      const clientId = await ctx.db.insert("clients", { businessId: ids.biz, name: "Harbor", createdAt: 0 } as never);
      return { sub: `${u}|${s}`, clientId };
    });
    process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
    for (const link of ["/app-handoff#to=/inbox", "https://app.wranglerportal.com/app-handoff", "/APP-HANDOFF"])
      await expect(t.withIdentity({ subject: owner.sub }).mutation(api.inbox.saveNote, { clientId: owner.clientId, title: "x", text: "", link })).rejects.toThrow(/link/);
  });

  test("AH-T13: the page only goes to this site's own pages, and only inside the apps (review M1)", () => {
    expect(safeAppPath("/inbox")).toBe("/inbox");
    expect(safeAppPath("/review/abc?version=2#n")).toBe("/review/abc?version=2#n");
    for (const bad of [null, "", "inbox", "//evil.example", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "/a b", " /inbox"])
      expect(safeAppPath(bad)).toBe("/");
    vi.stubGlobal("window", {});
    expect(inAppShell()).toBe(false);
    vi.stubGlobal("window", { wranglerApp: { v: 1 } });
    expect(inAppShell()).toBe(true);
    vi.stubGlobal("window", { wranglerDesktop: { v: 1 } });
    expect(inAppShell()).toBe(true);
  });
});

describe("pages the app opens are one device", () => {
  test("AH-T18: an owner's app opening three pages records one device and sends one new-device email, not three", async () => {
    const { t } = await setup();
    const owner = await t.run(async (ctx) => {
      const biz = (await ctx.db.query("businesses").first())!._id;
      const u = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner", emailVerificationTime: 0 });
      await ctx.db.insert("memberships", { businessId: biz, email: "heston@wranglerproductions.com", userId: u, role: "owner", createdAt: 0 });
      const app = await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 30 * 86_400_000 });
      const desk = await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 30 * 86_400_000 });
      // The owner's laptop, seen before: so a new device is worth telling them about.
      await ctx.db.insert("sessionDevices", { userId: u, sessionId: desk, deviceKey: "laptop-key-000000001", label: "Chrome on Mac", firstSeen: 0, lastSeen: 0 });
      return { u, sub: `${u}|${app}` };
    });
    const mails = () => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("deviceMail")).length);
    // Mac test N7-T3 (Dec 17): the app checks itself in when it opens, before any page. That is its one email.
    await t.withIdentity({ subject: owner.sub }).mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Heston's iPhone", app: true });
    expect(await mails()).toBe(1);
    const pages = [];
    for (let i = 0; i < 3; i++) {
      const { code } = await t.withIdentity({ subject: owner.sub }).mutation(api.appHandoff.start, {});
      pages.push(await openPage(t, owner.u, code));
    }
    // Each page's web view is a fresh browser: a new device key every time.
    for (const [i, p] of pages.entries()) await t.withIdentity({ subject: p.sub }).mutation(api.security.seenDevice, { deviceKey: `app-page-key-${i}-00000000`, label: "Safari on iPhone" });
    expect(await mails()).toBe(1);
    const rows = await t.run((ctx) => ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", owner.u)).collect());
    expect(rows).toHaveLength(2); // the laptop and the app
    expect(rows.find((r) => r.app)?.label).toBe("iPhone app · Heston's iPhone");
    // A real second browser (not one of the app's pages) is still a new device.
    const other = await t.run(async (ctx) => `${owner.u}|${await ctx.db.insert("authSessions", { userId: owner.u, expirationTime: Date.now() + 86_400_000 })}`);
    await t.withIdentity({ subject: other }).mutation(api.security.seenDevice, { deviceKey: "another-browser-0001", label: "Firefox on Windows" });
    expect(await mails()).toBe(2);
  });

  // Fable review of AH-T18 (Dec 17): the one row hangs on the app's own session, never on a page.
  async function ownerApp(t: T, laptop = true) {
    return t.run(async (ctx) => {
      const biz = (await ctx.db.query("businesses").first())!._id;
      const u = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner", emailVerificationTime: 0 });
      await ctx.db.insert("memberships", { businessId: biz, email: "heston@wranglerproductions.com", userId: u, role: "owner", createdAt: 0 });
      const app = await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 30 * 86_400_000 });
      const desk = await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 30 * 86_400_000 });
      if (laptop) await ctx.db.insert("sessionDevices", { userId: u, sessionId: desk, deviceKey: "laptop-key-000000001", label: "Chrome on Mac", firstSeen: 0, lastSeen: 0 });
      return { u, app, desk, sub: `${u}|${app}`, deskSub: `${u}|${desk}` };
    });
  }
  const mailsIn = (t: T) => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("deviceMail")).length);
  const page = async (t: T, o: { u: Id<"users">; sub: string }, i: number) => {
    const { code } = await t.withIdentity({ subject: o.sub }).mutation(api.appHandoff.start, {});
    const p = await openPage(t, o.u, code);
    await t.withIdentity({ subject: p.sub }).mutation(api.security.seenDevice, { deviceKey: `app-page-key-${i}-00000000`, label: "Safari on iPhone" });
    return p;
  };

  test("AH-T19: more pages than the app keeps (the oldest are ended) still send just the one email", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    for (let i = 0; i < MAX_PAGES + 2; i++) await page(t, o, i);
    expect(await mailsIn(t)).toBe(1);
  });

  test("AH-T20: a browser session used as the 'app' (it has its own browser row) gets each page announced, as before", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    await page(t, { u: o.u, sub: o.deskSub }, 0);
    await page(t, { u: o.u, sub: o.deskSub }, 1);
    expect(await mailsIn(t)).toBe(2);
  });

  test("AH-T21: from a page, the app is 'This device', can't be signed out from the list, and Activity names it", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    await page(t, o, 0);
    const b = await page(t, o, 1);
    const me = t.withIdentity({ subject: b.sub });
    const st = await me.query(api.security.state, {});
    expect(st.devices.find((d: { sessionId: string }) => d.sessionId === o.app)).toMatchObject({ label: "Safari on iPhone", current: true });
    await expect(me.mutation(api.security.signOutDevice, { sessionId: o.app })).rejects.toThrow(/Use Sign out/);
    const lines = await t.run((ctx) => ctx.db.query("auditLog").collect());
    expect(lines.filter((l) => l.kind === "signin").map((l) => l.device)).toEqual(["Safari on iPhone"]);
  });

  test("AH-T22: the first page ending on its own leaves the app listed; signing the app out from the laptop ends it and its pages", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    const a = await page(t, o, 0);
    const b = await page(t, o, 1);
    await t.run((ctx) => ctx.db.delete(a.child));
    await t.withIdentity({ subject: b.sub }).mutation(api.security.seenDevice, { deviceKey: "app-page-key-9-00000000", label: "Safari on iPhone" });
    const desk = t.withIdentity({ subject: o.deskSub });
    expect((await desk.query(api.security.state, {})).devices.map((d: { label: string }) => d.label).sort()).toEqual(["Chrome on Mac", "Safari on iPhone"]);
    expect(await mailsIn(t)).toBe(1);
    await desk.mutation(api.security.signOutDevice, { sessionId: o.app });
    expect(await t.run((ctx) => ctx.db.get(b.child))).toBeNull();
    expect((await desk.query(api.security.state, {})).devices.map((d: { label: string }) => d.label)).toEqual(["Chrome on Mac"]);
  });
  test("AH-T23: a row made as a browser's is never turned into the app's later (Fable M-B); its pages are announced, and from a page the rest of the family has no Sign out", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    const app = t.withIdentity({ subject: o.sub });
    await app.mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Heston's iPhone" });
    await app.mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Heston's iPhone", app: true });
    expect((await t.run((ctx) => ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", o.app)).unique()))?.app).toBeUndefined();
    const p = await page(t, o, 0);
    expect(await mailsIn(t)).toBe(2); // the app's own sign-in and the page, as for any browser that opens pages (AH-T20)
    const st = await t.withIdentity({ subject: p.sub }).query(api.security.state, {});
    expect(st.devices.filter((d: { current: boolean }) => d.current).map((d: { sessionId: string }) => d.sessionId)).toEqual([p.child]);
    expect(st.devices.find((d: { sessionId: string }) => d.sessionId === o.app)).toMatchObject({ current: false, family: true });
    expect(st.devices.find((d: { sessionId: string }) => d.sessionId === o.desk)?.family).toBeUndefined();
  });

  test("AH-T24: a page that checks in before the app takes the app's name when the app checks in; no second email", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    await page(t, o, 0);
    await t.withIdentity({ subject: o.sub }).mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Heston's iPhone", app: true });
    expect(await mailsIn(t)).toBe(1);
    const rows = await t.run((ctx) => ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", o.u)).collect());
    expect(rows.map((r) => r.label).sort()).toEqual(["Chrome on Mac", "iPhone app · Heston's iPhone"]);
    // Renamed once only, and the phone is known when it signs in again: no second email.
    await t.withIdentity({ subject: o.sub }).mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "Something else", app: true });
    expect((await t.run((ctx) => ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", o.app)).unique()))?.label).toBe("iPhone app · Heston's iPhone");
    const again = await t.run(async (ctx) => `${o.u}|${await ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 })}`);
    await t.withIdentity({ subject: again }).mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Heston's iPhone", app: true });
    expect(await mailsIn(t)).toBe(1);
  });

  test("AH-T26: a flagged check-in with another key doesn't turn a browser's row into the app; its pages are still announced (Fable L1)", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    await t.withIdentity({ subject: o.deskSub }).mutation(api.security.seenDevice, { deviceKey: "made-up-key-000000001", label: "x", app: true });
    const desk = await t.run((ctx) => ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", o.desk)).unique());
    expect(desk?.app).toBeUndefined();
    await page(t, { u: o.u, sub: o.deskSub }, 0);
    expect(await mailsIn(t)).toBe(1);
  });

  test("AH-T25: a page saying it is the app gets no app row of its own; a browser root without the flag still has its pages announced", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    // The laptop (a browser) opened two pages: each announced, as in AH-T20, even if a page claims to be the app.
    const { code } = await t.withIdentity({ subject: o.deskSub }).mutation(api.appHandoff.start, {});
    const p = await openPage(t, o.u, code);
    await t.withIdentity({ subject: p.sub }).mutation(api.security.seenDevice, { deviceKey: "app-page-key-0-00000000", label: "Safari on iPhone", app: true });
    const rows = await t.run((ctx) => ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", o.u)).collect());
    expect(rows.filter((r) => r.app)).toHaveLength(0);
    expect(await mailsIn(t)).toBe(1);
  });
  // Dec 17: the three older points from the Fable review of PR 64 (M1, L3, L4).
  test("AH-T27: a sign-in that never checks in is listed and can be signed out; a page of a listed app is not listed apart (Fable M1)", async () => {
    const { t, ids } = await setup();
    const o = await ownerApp(t);
    await t.withIdentity({ subject: o.sub }).mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Owner's iPhone", app: true });
    const silent = await t.run((ctx) => ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 }));
    await page(t, o, 0); // the app's page: folded into the app's row
    const desk = t.withIdentity({ subject: o.deskSub });
    const st = await desk.query(api.security.state, {});
    const unnamed = st.devices.filter((d: { unnamed?: boolean }) => d.unnamed);
    expect(unnamed.map((d: { sessionId: string }) => d.sessionId)).toEqual([silent]);
    expect(st.devices).toHaveLength(3); // the laptop, the app, the silent sign-in
    // Another login can't sign it out; the owner can, and the app carries on.
    await expect(t.withIdentity({ subject: ids.priya.sub }).mutation(api.security.signOutDevice, { sessionId: silent })).rejects.toThrow(/isn't yours/);
    await desk.mutation(api.security.signOutDevice, { sessionId: silent });
    expect(await t.run((ctx) => ctx.db.get(silent))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(o.app))).not.toBeNull();
  });

  test("AH-T28: the laptop signs out a page it opened (a device of its own) and stays signed in; the page shows one 'This device' (Fable L3)", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    const p = await page(t, { u: o.u, sub: o.deskSub }, 0); // announced as its own device (AH-T20)
    const fromPage = await t.withIdentity({ subject: p.sub }).query(api.security.state, {});
    expect(fromPage.devices.filter((d: { current: boolean }) => d.current).map((d: { sessionId: string }) => d.sessionId)).toEqual([p.child]);
    // From the page, the laptop that opened it is the caller's own family: refused.
    await expect(t.withIdentity({ subject: p.sub }).mutation(api.security.signOutDevice, { sessionId: o.desk })).rejects.toThrow(/Use Sign out/);
    const desk = t.withIdentity({ subject: o.deskSub });
    // From the laptop, its page has a Sign out (not marked as the laptop's own family): Fable re-check M-1.
    expect((await desk.query(api.security.state, {})).devices.find((d: { sessionId: string }) => d.sessionId === p.child)?.family).toBeUndefined();
    await desk.mutation(api.security.signOutDevice, { sessionId: p.child });
    expect(await t.run((ctx) => ctx.db.get(p.child))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(o.desk))).not.toBeNull();
    // (The app session ownerApp made never checked in, so it is listed unnamed: AH-T27.)
    expect((await desk.query(api.security.state, {})).devices.filter((d: { unnamed?: boolean }) => !d.unnamed).map((d: { label: string }) => d.label)).toEqual(["Chrome on Mac"]);
  });

  test("AH-T29: signing out such a page from a third device ends only the page, not the laptop; the app's row still takes its pages with it", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    const p = await page(t, { u: o.u, sub: o.deskSub }, 0);
    const third = await t.run(async (ctx) => `${o.u}|${await ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 })}`);
    await t.withIdentity({ subject: third }).mutation(api.security.signOutDevice, { sessionId: p.child });
    expect(await t.run((ctx) => ctx.db.get(p.child))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(o.desk))).not.toBeNull();
    const a = await page(t, o, 1);
    await t.withIdentity({ subject: third }).mutation(api.security.signOutDevice, { sessionId: o.app });
    expect(await t.run((ctx) => ctx.db.get(a.child))).toBeNull();
  });

  test("AH-T30: browsers that keep no storage are never taken for one seen before (Fable L4)", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    for (let i = 0; i < 2; i++) {
      const s = await t.run(async (ctx) => `${o.u}|${await ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 })}`);
      await t.withIdentity({ subject: s }).mutation(api.security.seenDevice, { deviceKey: "nostorage00000000", label: "Safari on iPhone" });
    }
    expect(await mailsIn(t)).toBe(2);
  });
  test("AH-T31: the list reads the newest live sign-ins: 200 expired ones don't hide a new silent one (Fable M-A); dead rows and ended pages aren't listed (L-B)", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    await t.withIdentity({ subject: o.sub }).mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Phone", app: true });
    const { silent, deadRow } = await t.run(async (ctx) => {
      for (let i = 0; i < 205; i++) await ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() - 1000 });
      const deadRow = await ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() - 1000 });
      await ctx.db.insert("sessionDevices", { userId: o.u, sessionId: deadRow, deviceKey: "old-browser-key-0000001", label: "Old Firefox", firstSeen: 0, lastSeen: 0 });
      const silent = await ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 });
      return { silent, deadRow };
    });
    // A browser root that opened a page and was then signed out: its page no longer answers, so it isn't listed.
    const b = await t.run(async (ctx) => ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 }));
    const bp = await page(t, { u: o.u, sub: `${o.u}|${b}` }, 0);
    await t.run(async (ctx) => { await ctx.db.delete(b); for (const d of await ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", bp.child)).collect()) await ctx.db.delete(d._id); });
    const st = await t.withIdentity({ subject: o.deskSub }).query(api.security.state, {});
    const ids = st.devices.map((d: { sessionId: string }) => d.sessionId);
    expect(ids).toContain(silent);
    expect(ids).not.toContain(deadRow);
    expect(ids).not.toContain(bp.child);
    expect(st.more).toBe(false);
  });

  test("AH-T32: a password or email change keeps only the caller and, in a page, its app; the app's other pages end (Fable M-B)", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    const a = await page(t, o, 0);
    const b = await page(t, o, 1);
    const keep = await t.query(internal.security.keepOnChange, { sessionId: a.child });
    expect(new Set(keep)).toEqual(new Set([a.child, o.app]));
    expect(keep).not.toContain(b.child);
    expect(await t.query(internal.security.keepOnChange, { sessionId: o.desk })).toEqual([o.desk]);
  });

  test("AH-T33: ending a page that carries a hand-over lock ends its whole family, so the lock isn't lost (Fable L-A)", async () => {
    const { t, ids } = await setup();
    const o = await ownerApp(t);
    const p = await page(t, { u: o.u, sub: o.deskSub }, 0);
    await lockOn(t, ids, p.child);
    const third = await t.run(async (ctx) => `${o.u}|${await ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 })}`);
    await t.withIdentity({ subject: third }).mutation(api.security.signOutDevice, { sessionId: p.child });
    expect(await t.run((ctx) => ctx.db.get(p.child))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(o.desk))).toBeNull();
  });
  test("AH-T34: a browser whose page checked in first becomes a browser again when it checks in itself (Fable re-check L-1); a page of an ended root isn't listed even with its own row (L-2)", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    const p = await page(t, { u: o.u, sub: o.deskSub }, 0); // desk already has a browser row: announced as its own
    // A fresh browser session that opens a page before checking in.
    const b = await t.run(async (ctx) => ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 }));
    const bSub = `${o.u}|${b}`;
    await page(t, { u: o.u, sub: bSub }, 1);
    expect((await t.run((ctx) => ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", b)).unique()))?.app).toBe(true);
    await t.withIdentity({ subject: bSub }).mutation(api.security.seenDevice, { deviceKey: "browser-key-b-0000001", label: "Firefox on Windows" });
    const row = await t.run((ctx) => ctx.db.query("sessionDevices").withIndex("by_session", (q) => q.eq("sessionId", b)).unique());
    expect(row).toMatchObject({ deviceKey: "browser-key-b-0000001", label: "Firefox on Windows" });
    expect(row?.app).toBeUndefined();
    const before = await mailsIn(t);
    await page(t, { u: o.u, sub: bSub }, 2);
    expect(await mailsIn(t)).toBe(before + 1);
    // The laptop ends (its session gone): its page's own row is no longer listed.
    await t.run((ctx) => ctx.db.delete(o.desk));
    const st = await t.withIdentity({ subject: bSub }).query(api.security.state, {});
    expect(st.devices.map((d: { sessionId: string }) => d.sessionId)).not.toContain(p.child);
  });

  test("AH-T35: the app signing out its pages while one carries a hand-over lock ends the app too (Fable re-check L-4)", async () => {
    const { t, ids } = await setup();
    const o = await ownerApp(t);
    const p = await page(t, o, 0);
    await lockOn(t, ids, p.child);
    await t.withIdentity({ subject: o.sub }).mutation(api.appHandoff.endPages, {});
    expect(await t.run((ctx) => ctx.db.get(p.child))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(o.app))).toBeNull();
  });
  // Fable review M-C (Dec 17, Heston "onward"): a sign-in that never says which device it is is told anyway.
  const silentLines = (t: T) => t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((l) => l.text.includes("didn't say")));
  const silentMails = (t: T) => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("silentMail")).length);
  test("AH-T36: a sign-in with no device row two minutes on gets one Activity line (in its own business) and one email 47; checked-in, app pages and clients don't", async () => {
    const { t, ids } = await setup();
    const o = await ownerApp(t);
    await t.withIdentity({ subject: o.sub }).mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Phone", app: true });
    // Every new session schedules the check (here, a page the app opens).
    const sched = () => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.includes("silentClaim")).length);
    const before = await sched();
    const p = await page(t, o, 0);
    expect(await sched()).toBe(before + 1);
    await t.mutation(internal.security.silentClaim, { userId: o.u, since: (await t.run((ctx) => ctx.db.get(p.child)))!._creationTime, page: true });
    expect(await silentLines(t)).toHaveLength(0); // the app's page is the app
    const silent = await t.run((ctx) => ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 }));
    const at = (await t.run((ctx) => ctx.db.get(silent)))!._creationTime;
    await t.mutation(internal.security.silentClaim, { userId: o.u, since: at });
    await t.mutation(internal.security.silentClaim, { userId: o.u, since: at }); // told once
    const lines = await silentLines(t);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind: "signin", userId: o.u, device: "One that didn't say which device it is", role: "Owner", businessId: ids.biz });
    expect(await silentMails(t)).toBe(1);
    // One that checks in within the two minutes is told by seenDevice instead.
    const honest = await t.run((ctx) => ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 }));
    await t.withIdentity({ subject: `${o.u}|${honest}` }).mutation(api.security.seenDevice, { deviceKey: "firefox-key-000000001", label: "Firefox on Windows" });
    await t.mutation(internal.security.silentClaim, { userId: o.u, since: (await t.run((ctx) => ctx.db.get(honest)))!._creationTime });
    expect(await silentLines(t)).toHaveLength(1);
    // A client gets no email 47.
    const cs = await t.run((ctx) => ctx.db.insert("authSessions", { userId: ids.maya.u, expirationTime: Date.now() + 86_400_000 }));
    await t.mutation(internal.security.silentClaim, { userId: ids.maya.u, since: (await t.run((ctx) => ctx.db.get(cs)))!._creationTime });
    expect(await silentLines(t)).toHaveLength(1);
  });

  test("AH-T38: a silent sign-in ended before the two minutes is still told; a page that ended isn't (review M2)", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    // Clear of ownerApp's own sessions (made moments ago, never checked in).
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + 10_000);
    const since = Date.now();
    const gone = await t.run((ctx) => ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 }));
    await t.run((ctx) => ctx.db.delete(gone)); // replaced by signing in again, or signed out
    await t.mutation(internal.security.silentClaim, { userId: o.u, since, page: true });
    expect(await silentLines(t)).toHaveLength(0);
    await t.mutation(internal.security.silentClaim, { userId: o.u, since });
    await t.mutation(internal.security.silentClaim, { userId: o.u, since });
    expect(await silentLines(t)).toHaveLength(1);
    expect(await silentMails(t)).toBe(1);
    // An honest browser that checked in and signed out within the two minutes isn't told.
    const since2 = Date.now() + 10_000;
    vi.setSystemTime(since2);
    try {
      const b = await t.run((ctx) => ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 }));
      await t.withIdentity({ subject: `${o.u}|${b}` }).mutation(api.security.seenDevice, { deviceKey: "laptop-key-000000001", label: "Chrome on Mac" });
      await t.run((ctx) => ctx.db.delete(b));
      await t.mutation(internal.security.silentClaim, { userId: o.u, since: since2 });
      expect(await silentLines(t)).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  test("AH-T39: signing the listed devices out first doesn't make a silent sign-in 'first-ever'; signing a device out is in Activity; other business's owner is filed there (review M3, M1)", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    const desk = t.withIdentity({ subject: o.deskSub });
    await desk.mutation(api.security.seenDevice, { deviceKey: "laptop-key-000000001", label: "Chrome on Mac" }); // here-path: no new row
    await t.withIdentity({ subject: o.sub }).mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Phone", app: true });
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + 10_000);
    try {
    // The laptop's earlier check-in made the row before seenDeviceAt existed: a fresh check-in elsewhere sets it.
    const s2 = await t.run((ctx) => ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 }));
    await t.withIdentity({ subject: `${o.u}|${s2}` }).mutation(api.security.seenDevice, { deviceKey: "safari-key-0000000001", label: "Safari on Mac" });
    expect((await t.run((ctx) => ctx.db.get(o.u)))?.seenDeviceAt).toBeTruthy();
    const silent = await t.run((ctx) => ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 }));
    const as = t.withIdentity({ subject: `${o.u}|${silent}` });
    await as.mutation(api.security.signOutDevice, { sessionId: o.desk });
    await as.mutation(api.security.signOutDevice, { sessionId: s2 });
    await as.mutation(api.security.signOutDevice, { sessionId: o.app });
    expect(await t.run((ctx) => ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", o.u)).collect())).toHaveLength(0);
    const outs = await t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((l) => l.text.startsWith("signed out a device")));
    expect(outs).toHaveLength(3);
    await t.mutation(internal.security.silentClaim, { userId: o.u, since: (await t.run((ctx) => ctx.db.get(silent)))!._creationTime });
    expect(await silentLines(t)).toHaveLength(1);
    // Another business's owner: the line is in their business, not the first one.
    const other = await t.run(async (ctx) => {
      const biz = await ctx.db.insert("businesses", { slug: "other", name: "Other Films", createdAt: 0 });
      const u = await ctx.db.insert("users", { email: "boss@other.example", name: "Boss", role: "owner", emailVerificationTime: 0, seenDeviceAt: 1 });
      await ctx.db.insert("memberships", { businessId: biz, email: "boss@other.example", userId: u, role: "owner", createdAt: 0 });
      const s = await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 86_400_000 });
      return { biz, u, at: (await ctx.db.get(s))!._creationTime };
    });
    await t.mutation(internal.security.silentClaim, { userId: other.u, since: other.at });
    const theirs = (await silentLines(t)).filter((l) => l.userId === other.u);
    expect(theirs.map((l) => l.businessId)).toEqual([other.biz]);
    } finally { vi.useRealTimers(); }
  });

  test("AH-T37: a device that signs in again replaces its signed-out rows (no pile of hidden rows), and is still known (no new email)", async () => {
    const { t } = await setup();
    const o = await ownerApp(t);
    await t.withIdentity({ subject: o.sub }).mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Phone", app: true });
    for (let i = 0; i < 3; i++) {
      await t.run(async (ctx) => { for (const s of await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", o.u)).collect()) if (s._id !== o.desk) await ctx.db.delete(s._id); });
      const s = await t.run((ctx) => ctx.db.insert("authSessions", { userId: o.u, expirationTime: Date.now() + 86_400_000 }));
      await t.withIdentity({ subject: `${o.u}|${s}` }).mutation(api.security.seenDevice, { deviceKey: "keychain-key-0000000001", label: "iPhone app · Phone", app: true });
    }
    const rows = await t.run((ctx) => ctx.db.query("sessionDevices").withIndex("by_user", (q) => q.eq("userId", o.u)).collect());
    expect(rows.map((r) => r.label).sort()).toEqual(["Chrome on Mac", "iPhone app · Phone"]);
    expect(await mailsIn(t)).toBe(1);
  });
});
