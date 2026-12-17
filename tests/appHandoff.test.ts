// App build N2 (Dec 17): the app's page hand-off (convex/appHandoff.ts, the "app-handoff" provider in auth.ts). A portal
// page opens inside the iPhone or Mac app signed in as the same login, with a 60-second one-time code; the app ends every
// page it opened when it signs out. AH-T1..AH-T12.
import { convexTest } from "convex-test";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import schema from "../convex/schema";
import type { Id } from "../convex/_generated/dataModel";
import { CHILD_WINDOW_MS, HANDOFF_ERROR, MAX_OPEN_CODES, MAX_PAGES } from "../convex/appHandoff";
import { safeAppPath } from "../src/lib/inApp";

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
/** Open a page the way the app's web view does: sign in with the code, then the new web session (its newest) ties itself. */
async function openPage(t: T, u: Id<"users">, code: string) {
  const before = new Set((await sessionsOf(t, u)).map((s) => s._id));
  const r = await t.action(api.auth.signIn, { provider: "app-handoff", params: { code } }) as { tokens?: unknown };
  expect(r.tokens).toBeTruthy();
  const child = (await sessionsOf(t, u)).find((s) => !before.has(s._id))!;
  expect(child).toBeTruthy();
  return { child: child._id, sub: `${u}|${child._id}` };
}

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

  test("AH-T2: the code signs in a new web session for the same login, once; the page ties itself to the app", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const { code } = await app.mutation(api.appHandoff.start, {});
    const { child, sub } = await openPage(t, ids.maya.u, code);
    expect(child).not.toBe(ids.maya.s);
    // Spent: a second sign-in with the same code is refused, with the one generic answer.
    await expect(t.action(api.auth.signIn, { provider: "app-handoff", params: { code } })).rejects.toThrow(HANDOFF_ERROR);
    const page = t.withIdentity({ subject: sub });
    expect(await page.query(api.users.me, {})).toMatchObject({ email: "maya@harbor.example" });
    expect(await page.mutation(api.appHandoff.attach, { code })).toBe(true);
    expect(await page.mutation(api.appHandoff.attach, { code })).toBe(true); // asking again is fine
    expect(await app.mutation(api.appHandoff.attach, { code })).toBe(false); // never the app's own session
    expect((await t.run((ctx) => ctx.db.query("appHandoffs").collect()))[0].childSessionId).toBe(child);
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

  test("AH-T4: a code only ever signs in the login that asked; another login can't tie someone else's page", async () => {
    const { t, ids } = await setup();
    const { code } = await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appHandoff.start, {});
    const { sub } = await openPage(t, ids.maya.u, code);
    expect(await sessionsOf(t, ids.priya.u)).toHaveLength(1); // nothing new for Priya
    expect(await t.withIdentity({ subject: ids.priya.sub }).mutation(api.appHandoff.attach, { code })).toBe(false);
    expect(await t.withIdentity({ subject: sub }).mutation(api.appHandoff.attach, { code })).toBe(true);
    // Priya's endPages ends none of Maya's pages.
    await t.withIdentity({ subject: ids.priya.sub }).mutation(api.appHandoff.endPages, {});
    expect(await sessionsOf(t, ids.maya.u)).toHaveLength(2);
  });

  test("AH-T5: the app session must still be signed in and not handed over", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const { code } = await app.mutation(api.appHandoff.start, {});
    const releaseId = await t.run(async (ctx) => {
      const projectId = await ctx.db.insert("projects", { businessId: ids.biz, name: "P", createdAt: 0 } as never);
      const shootId = await ctx.db.insert("shoots", { businessId: ids.biz, projectId, date: "2030-01-01", call: "07:00", location: "X", prepare: [], crew: [], status: "scheduled", history: [], createdAt: 0, updatedAt: 0 } as never);
      const buildId = await ctx.db.insert("wsBuilds", { businessId: ids.biz, title: "R", blocks: [], fields: {}, style: {}, signers: [], createdAt: 0, updatedAt: 0 } as never);
      return await ctx.db.insert("releases", { businessId: ids.biz, shootId, projectId, kind: "talent", name: "R", email: "r@x.example", shotIds: [], buildId, createdAt: 0, updatedAt: 0 } as never);
    });
    await t.run((ctx) => ctx.db.insert("sessionLocks", { sessionId: ids.maya.s, userId: ids.maya.u, releaseId, tries: 0, at: 0 }));
    await expect(t.action(api.auth.signIn, { provider: "app-handoff", params: { code } })).rejects.toThrow(HANDOFF_ERROR);
    await expect(app.mutation(api.appHandoff.start, {})).rejects.toThrow(/Not allowed/);
    // Signed out on the server: its codes open nothing.
    await t.run(async (ctx) => { for (const l of await ctx.db.query("sessionLocks").collect()) await ctx.db.delete(l._id); });
    const { code: c2 } = await app.mutation(api.appHandoff.start, {});
    await t.run((ctx) => ctx.db.delete(ids.maya.s));
    await expect(t.action(api.auth.signIn, { provider: "app-handoff", params: { code: c2 } })).rejects.toThrow(HANDOFF_ERROR);
    await expect(app.mutation(api.appHandoff.start, {})).rejects.toThrow(/Sign in first/);
  });

  test("AH-T6: signed out and call-sheet guests are refused", async () => {
    const { t, ids } = await setup();
    for (const f of [api.appHandoff.start, api.appHandoff.endPages]) await expect(t.mutation(f, {})).rejects.toThrow(/Sign in first/);
    await expect(t.mutation(api.appHandoff.attach, { code: "0".repeat(64) })).rejects.toThrow(/Sign in first/);
    const g = t.withIdentity({ subject: ids.gail.sub });
    for (const f of [api.appHandoff.start, api.appHandoff.endPages]) await expect(g.mutation(f, {})).rejects.toThrow(/Not allowed/);
    // A code made for a login that has since become a guest (or lost its email) opens nothing.
    const { code } = await t.withIdentity({ subject: ids.maya.sub }).mutation(api.appHandoff.start, {});
    await t.run((ctx) => ctx.db.patch(ids.maya.u, { email: undefined }));
    await expect(t.action(api.auth.signIn, { provider: "app-handoff", params: { code } })).rejects.toThrow(HANDOFF_ERROR);
  });

  test("AH-T7: endPages ends every page the app opened (sessions and refresh tokens), and nothing else", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    // An older web session of Maya's of her own (a browser on her computer) must stay.
    const own = await t.run((ctx) => ctx.db.insert("authSessions", { userId: ids.maya.u, expirationTime: Date.now() + 86_400_000 }));
    const a = await openPage(t, ids.maya.u, (await app.mutation(api.appHandoff.start, {})).code);
    const { code: cB } = await app.mutation(api.appHandoff.start, {});
    const b = await openPage(t, ids.maya.u, cB);
    expect(await t.withIdentity({ subject: b.sub }).mutation(api.appHandoff.attach, { code: cB })).toBe(true);
    // Page A was closed before it could tie itself: spent, not tied. endPages still finds it by its person and time.
    const refresh = await t.run((ctx) => ctx.db.query("authRefreshTokens").collect());
    expect(refresh.some((r) => r.sessionId === a.child) && refresh.some((r) => r.sessionId === b.child)).toBe(true);
    await app.mutation(api.appHandoff.endPages, {});
    const left = (await sessionsOf(t, ids.maya.u)).map((s) => s._id);
    expect(left.sort()).toEqual([ids.maya.s, own].sort());
    const tokens = await t.run((ctx) => ctx.db.query("authRefreshTokens").collect());
    expect(tokens.filter((r) => r.sessionId === a.child || r.sessionId === b.child)).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("appHandoffs").collect())).toEqual([]);
    expect(CHILD_WINDOW_MS).toBeLessThanOrEqual(15_000);
  });

  test("AH-T8: at most 5 open codes per app session; a page can't open more pages", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    for (let i = 0; i < MAX_OPEN_CODES; i++) await app.mutation(api.appHandoff.start, {});
    await expect(app.mutation(api.appHandoff.start, {})).rejects.toThrow(/Too many pages/);
    // Spent ones don't count: open one page and ask again.
    await t.run(async (ctx) => { for (const h of await ctx.db.query("appHandoffs").collect()) await ctx.db.delete(h._id); });
    const { code } = await app.mutation(api.appHandoff.start, {});
    const p = await openPage(t, ids.maya.u, code);
    const page = t.withIdentity({ subject: p.sub });
    expect(await page.mutation(api.appHandoff.attach, { code })).toBe(true);
    await expect(page.mutation(api.appHandoff.start, {})).rejects.toThrow(/Not allowed/);
  });

  test("AH-T9: an app keeps its newest 20 pages; the oldest ends when another is tied", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const pages: Array<Id<"authSessions">> = [];
    for (let i = 0; i <= MAX_PAGES; i++) {
      const { code } = await app.mutation(api.appHandoff.start, {});
      const p = await openPage(t, ids.maya.u, code);
      expect(await t.withIdentity({ subject: p.sub }).mutation(api.appHandoff.attach, { code })).toBe(true);
      pages.push(p.child);
    }
    const live = new Set((await sessionsOf(t, ids.maya.u)).map((s) => s._id));
    expect(live.has(pages[0])).toBe(false); // the oldest ended
    expect(pages.slice(1).every((p) => live.has(p))).toBe(true);
    expect(live.has(ids.maya.s)).toBe(true);
  }, 60_000);

  test("AH-T10: a session made outside the code's window isn't tied to it", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    const { code } = await app.mutation(api.appHandoff.start, {});
    await openPage(t, ids.maya.u, code);
    // Another web session of Maya's, from before the code was spent (an older sign-in in the same web view).
    const h = (await t.run((ctx) => ctx.db.query("appHandoffs").collect()))[0];
    const older = await t.run(async (ctx) => {
      const s = await ctx.db.insert("authSessions", { userId: ids.maya.u, expirationTime: Date.now() + 86_400_000 });
      await ctx.db.patch(h._id, { usedAt: Date.now() + 1000 }); // the code counts as spent after this session began
      return s;
    });
    expect(await t.withIdentity({ subject: `${ids.maya.u}|${older}` }).mutation(api.appHandoff.attach, { code })).toBe(false);
  });

  test("AH-T11: Delete my account removes the app's codes and pages", async () => {
    const { t, ids } = await setup();
    const app = t.withIdentity({ subject: ids.maya.sub });
    await app.mutation(api.appHandoff.start, {});
    expect(await t.run((ctx) => ctx.db.query("appHandoffs").collect())).toHaveLength(1);
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ id: "em" }), { status: 200 }));
    await app.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
    expect(await t.run((ctx) => ctx.db.query("appHandoffs").collect())).toEqual([]);
  });

  test("AH-T12: the page only goes to this site's own pages", () => {
    expect(safeAppPath("/inbox")).toBe("/inbox");
    expect(safeAppPath("/review/abc?version=2#n")).toBe("/review/abc?version=2#n");
    for (const bad of [null, "", "inbox", "//evil.example", "/\\evil.example", "https://evil.example", "javascript:alert(1)", "/a b", " /inbox"])
      expect(safeAppPath(bad)).toBe("/");
  });
});
