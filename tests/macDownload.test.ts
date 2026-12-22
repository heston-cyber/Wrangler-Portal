// WP for Mac's download (Heston, Dec 22: never open to everyone). D1: with nobody invited, nothing opens for anyone. D2: an
// invited person gets a link to one file, signed so the download server opens it for an hour. D3: someone new gets one
// email that also sets up their business. D4: removed, expired and closed all stop it. D5: "anyone with an account" still
// needs the account. D6: only the platform admin sees or changes the list, and it never says whose client someone is
// (D110). D7: the row follows an email change and goes with a deleted account.
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { Scrypt } from "lucia";
import { adminOf, world as plainWorld } from "./payHarness";

/** The usual world, with everyone's email confirmed, as a real login's is. */
async function world() {
  const w = await plainWorld();
  await w.t.run(async (ctx) => { for (const u of await ctx.db.query("users").collect()) await ctx.db.patch(u._id, { emailVerificationTime: 1 }); });
  return w;
}

const api = anyApi;
const KEY = "a-test-download-key-of-plenty-of-letters";
beforeAll(async () => {
  process.env.PLATFORM_ADMINS = "admin@platform.example";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://x.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
  process.env.DOWNLOAD_LINK_KEY = KEY;
  process.env.DOWNLOADS_CHANNEL = "live";
  const { generateKeyPairSync } = await import("node:crypto");
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.JWT_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.JWKS = JSON.stringify({ keys: [{ use: "sig", alg: "RS256", ...pair.publicKey.export({ format: "jwk" }) }] });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); process.env.DOWNLOAD_LINK_KEY = KEY; process.env.DOWNLOADS_CHANNEL = "live"; });

type W = Awaited<ReturnType<typeof world>>;
type Sent = { to: string; subject: string; text: string };
const DAY = 86_400_000;
const MAYA = "maya@harbor.example", SAM = "sam@northline.example", FILE = "WP 1.0.0.dmg";

/** The download server's own check (wrangler-portal-apps desktop/download-site/gate.mjs), done again here from its written
 *  contract with node's crypto, so a change on this side alone fails. */
async function opens(url: string, now = Date.now()) {
  const { createHmac } = await import("node:crypto");
  const u = new URL(url), e = u.searchParams.get("e") ?? "", s = u.searchParams.get("s") ?? "";
  if (u.origin !== "https://downloads.wranglerportal.com" || !/^\d{10}$/.test(e)) return null;
  const left = Number(e) - now / 1000, path = decodeURIComponent(u.pathname);
  if (left <= 0 || left > 3660) return null;
  return createHmac("sha256", KEY).update(`wp-download:v1\n${path}\n${e}`).digest("base64url") === s ? path : null;
}
/** Resend and the download server. `build: null` is a server with nothing to give, or its switch off. */
function stub(build: object | null = { version: "1.0.0", file: FILE, size: 123_000_000 }) {
  const mails: Sent[] = [], asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === "https://api.resend.com/emails") { const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], subject: b.subject, text: b.text }); return new Response(JSON.stringify({ id: "em" }), { status: 200 }); }
    if (url.startsWith("https://downloads.wranglerportal.com/")) { asked.push(url); return build && (await opens(url)) === "/desktop/live/current.json" ? new Response(JSON.stringify(build), { status: 200 }) : new Response("Not found", { status: 404 }); }
    return new Response("{}", { status: 500 });
  }));
  return { mails, asked };
}
const settle = async (w: W) => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
const tokenIn = (m: Sent) => /https:\/\/wranglerportal\.com\/get\/#i=([a-f0-9]{64})/.exec(m.text)![1];
const rows = (w: W) => w.t.run((ctx) => ctx.db.query("macDownloadPeople").collect());

describe("WP for Mac's download", () => {
  test("D1 closed from the start: nobody gets the page's version, a link or an email, whoever they are", async () => {
    const w = await world(), admin = await adminOf(w), { mails, asked } = stub();
    expect(await w.t.query(api.macDownload.state, {})).toEqual({ open: false, anyone: false, me: null });
    for (const who of [w.heston, w.boss, w.maya, admin]) {
      expect((await who.query(api.macDownload.state, {})).me.may).toBe("closed");
      for (const f of ["newest", "start"]) await expect(who.action(api.macDownload[f], {})).rejects.toThrow(/isn't open/);
      await expect(who.mutation(api.macDownload.emailMe, {})).rejects.toThrow(/isn't open/);
    }
    for (const f of ["newest", "start"]) await expect(w.t.action(api.macDownload[f], {})).rejects.toThrow(/Sign in first/);
    // Not even an invite goes out while it's closed.
    await expect(admin.mutation(api.macDownload.invite, { email: MAYA })).rejects.toThrow(/closed/);
    await settle(w);
    expect([mails, asked]).toEqual([[], []]);
  });

  test("D2 invited: the email's link says whose it is; the person signs in and gets one file for one hour; nobody else does", async () => {
    const w = await world(), admin = await adminOf(w), { mails } = stub();
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    await admin.mutation(api.macDownload.invite, { email: " Maya@Harbor.example ", note: "The Mac app I told you about." });
    await settle(w);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: MAYA, subject: "Heston Hill invited you to WP for Mac" });
    expect(mails[0].text).toContain("“The Mac app I told you about.”");
    expect(mails[0].text).toContain("Sign in with the account you already have");
    expect(mails[0].text).not.toMatch(/also sets up/);
    expect(await w.t.run((ctx) => ctx.db.query("businessInvites").collect())).toEqual([]); // they have an account: no business is made
    // The link: whose it is, for that token only. The database holds its hash.
    const token = tokenIn(mails[0]);
    expect(await w.t.query(api.macDownload.invited, { token })).toEqual({ state: "ok", email: MAYA, have: true });
    // The database holds its hash, and so do the email log and the job history.
    const kept = await w.t.run(async (ctx) => JSON.stringify([await ctx.db.query("macDownloadPeople").collect(), await ctx.db.query("emailLog").collect(), await ctx.db.system.query("_scheduled_functions").collect()]));
    expect(kept).toContain("mac-download:");
    expect(kept).not.toContain(token);
    for (const bad of [token.slice(1) + (token[0] === "a" ? "b" : "a"), "0".repeat(64), "", MAYA]) expect(await w.t.query(api.macDownload.invited, { token: bad })).toEqual({ state: "missing" });
    // The link alone opens nothing: signed out is refused, and so is anyone signed in as somebody else.
    await expect(w.t.action(api.macDownload.start, {})).rejects.toThrow(/Sign in first/);
    for (const who of [w.heston, w.boss]) {
      expect((await who.query(api.macDownload.state, {})).me.may).toBe("notInvited");
      for (const f of ["newest", "start"]) await expect(who.action(api.macDownload[f], {})).rejects.toThrow(/isn't on the list/);
    }
    // Maya.
    expect(await w.maya.query(api.macDownload.state, {})).toMatchObject({ open: true, anyone: false, me: { email: MAYA, may: "yes" } });
    expect(await w.maya.action(api.macDownload.newest, {})).toEqual({ version: "1.0.0", size: 123_000_000 });
    const { url, version } = await w.maya.action(api.macDownload.start, {});
    expect(version).toBe("1.0.0");
    expect(await opens(url)).toBe(`/desktop/live/${FILE}`);
    expect(await opens(url, Date.now() + 3_601_000)).toBeNull(); // an hour on
    expect(await opens(url.replace("1.0.0", "1.0.1"))).toBeNull(); // another file
    expect(await opens(url.slice(0, -1) + (url.endsWith("A") ? "B" : "A"))).toBeNull(); // one character changed
    expect((await admin.query(api.macDownload.people, {})).rows).toMatchObject([{ email: MAYA, status: "downloaded", lastVersion: "1.0.0" }]);
    // From a phone: the page's link, to their own address.
    await w.maya.mutation(api.macDownload.emailMe, {});
    await settle(w);
    expect(mails[1]).toMatchObject({ to: MAYA, subject: "Your link to WP for Mac" });
    expect(mails[1].text).toContain("https://wranglerportal.com/get/");
    // At most three of those a day.
    for (let i = 0; i < 2; i++) await w.maya.mutation(api.macDownload.emailMe, {});
    await expect(w.maya.mutation(api.macDownload.emailMe, {})).rejects.toThrow();
    await settle(w);
  });

  test("D3 someone new: one email, which also sets up their business; they make the account and download", async () => {
    const w = await world(), admin = await adminOf(w), { mails } = stub();
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    expect(await admin.query(api.macDownload.lookup, { email: SAM })).toEqual({ kind: "new" });
    await expect(admin.mutation(api.macDownload.invite, { email: SAM })).rejects.toThrow(/business's name/);
    expect(await rows(w)).toEqual([]);
    await admin.mutation(api.macDownload.invite, { email: SAM, business: "Northline Creative" });
    await settle(w);
    expect(mails.map((m) => m.subject)).toEqual(["Heston Hill invited you to WP for Mac"]); // not the business invite's email too
    expect(mails[0].text).toContain("The invite also sets up WP for Northline Creative.");
    expect(await w.t.query(api.macDownload.invited, { token: tokenIn(mails[0]) })).toEqual({ state: "ok", email: SAM, have: false });
    expect(await admin.query(api.macDownload.lookup, { email: SAM })).toEqual({ kind: "waiting" });
    await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email: SAM, password: "longenoughpassword", name: "Sam Ortiz" } });
    const code = /\b(\d{6})\b/.exec(mails.filter((m) => /is your WranglerPortal code/.test(m.subject)).pop()!.text)![1];
    await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "email-verification", email: SAM, code } });
    const sub = await w.t.run(async (ctx) => { const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", SAM)).unique())!; return `${u._id}|${await ctx.db.insert("authSessions", { userId: u._id, expirationTime: Date.now() + 3_600_000 })}`; });
    const sam = w.t.withIdentity({ subject: sub });
    expect((await sam.query(api.business.settings, {})).name).toBe("Northline Creative");
    expect(await opens((await sam.action(api.macDownload.start, {})).url)).toBe(`/desktop/live/${FILE}`);
    expect((await admin.query(api.macDownload.people, {})).rows).toMatchObject([{ email: SAM, name: "Sam Ortiz", business: "Northline Creative", joined: true, status: "downloaded" }]);
  });

  test("D4 fourteen days, Send again, Remove and Nobody", async () => {
    const w = await world(), admin = await adminOf(w), { mails } = stub();
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    const { id } = await admin.mutation(api.macDownload.invite, { email: MAYA });
    const { id: samId } = await admin.mutation(api.macDownload.invite, { email: SAM, business: "Northline Creative" });
    await settle(w);
    const first = tokenIn(mails.find((m) => m.to === MAYA)!);
    const t0 = Date.now();
    vi.useFakeTimers({ now: t0 + 14 * DAY + 1000, toFake: ["Date"] });
    // (her sign-in is renewed, so only the invite has run out)
    await w.t.run(async (ctx) => { for (const s of await ctx.db.query("authSessions").collect()) await ctx.db.patch(s._id, { expirationTime: Date.now() + DAY }); });
    expect((await w.maya.query(api.macDownload.state, {})).me.may).toBe("expired");
    expect(await w.t.query(api.macDownload.invited, { token: first })).toEqual({ state: "expired" });
    await expect(w.maya.action(api.macDownload.start, {})).rejects.toThrow(/expired/);
    await admin.mutation(api.macDownload.resend, { id });
    const at = Date.now();
    vi.useRealTimers();
    await settle(w);
    vi.useFakeTimers({ now: at, toFake: ["Date"] });
    expect((await w.maya.action(api.macDownload.start, {})).version).toBe("1.0.0");
    const second = tokenIn(mails.filter((m) => m.to === MAYA).pop()!);
    expect(await w.t.query(api.macDownload.invited, { token: first })).toEqual({ state: "missing" }); // the older email's link is replaced
    expect(await w.t.query(api.macDownload.invited, { token: second })).toMatchObject({ state: "ok" });
    // Downloaded once: no end date (a new Mac later), until it's removed.
    vi.setSystemTime(at + 30 * DAY);
    await w.t.run(async (ctx) => { for (const s of await ctx.db.query("authSessions").collect()) await ctx.db.patch(s._id, { expirationTime: Date.now() + DAY }); });
    expect((await w.maya.query(api.macDownload.state, {})).me.may).toBe("yes");
    expect(await w.t.query(api.macDownload.invited, { token: second })).toEqual({ state: "expired" }); // the emailed link still ends
    await admin.mutation(api.macDownload.resend, { id });
    vi.useRealTimers(); await settle(w); vi.useFakeTimers({ now: at + 30 * DAY, toFake: ["Date"] });
    const third = tokenIn(mails.filter((m) => m.to === MAYA).pop()!);
    expect(await w.t.query(api.macDownload.invited, { token: third })).toMatchObject({ state: "ok" });
    // Nobody: closed for people on the list too, and open again when it's switched back.
    await admin.mutation(api.macDownload.setMode, { mode: "closed" });
    await expect(w.maya.action(api.macDownload.start, {})).rejects.toThrow(/isn't open/);
    expect(await w.t.query(api.macDownload.invited, { token: third })).toEqual({ state: "missing" });
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    expect((await w.maya.query(api.macDownload.state, {})).me.may).toBe("yes");
    await admin.mutation(api.macDownload.remove, { id });
    await expect(w.maya.action(api.macDownload.start, {})).rejects.toThrow(/isn't on the list/);
    expect(await w.t.query(api.macDownload.invited, { token: third })).toEqual({ state: "missing" });
    // Invited again after Remove: it starts over, so the end date in the email holds.
    await admin.mutation(api.macDownload.resend, { id });
    vi.setSystemTime(at + 45 * DAY);
    await w.t.run(async (ctx) => { for (const x of await ctx.db.query("authSessions").collect()) await ctx.db.patch(x._id, { expirationTime: Date.now() + DAY }); });
    expect((await w.maya.query(api.macDownload.state, {})).me.may).toBe("expired");
    // Removing someone new cancels the business invite that came with it.
    await admin.mutation(api.macDownload.remove, { id: samId });
    expect(await w.t.run((ctx) => ctx.db.query("businessInvites").collect())).toMatchObject([{ email: SAM, revokedAt: expect.any(Number) }]);
    expect(await w.t.query(api.clients.canSignUp, { email: SAM })).toEqual({ ok: false, reason: "notInvited" });
    vi.useRealTimers();
  });

  test("D4b removed before the email goes: no email; removed while it asks the server: no link", async () => {
    const w = await world(), admin = await adminOf(w), { mails } = stub();
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    const { id } = await admin.mutation(api.macDownload.invite, { email: MAYA });
    await admin.mutation(api.macDownload.remove, { id });
    await settle(w);
    expect(mails).toEqual([]);
    await admin.mutation(api.macDownload.resend, { id });
    await admin.mutation(api.macDownload.setMode, { mode: "closed" }); // closed before the email goes: none either
    await settle(w);
    expect(mails).toEqual([]);
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    await admin.mutation(api.macDownload.resend, { id });
    await settle(w);
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => { await admin.mutation(api.macDownload.remove, { id }); return real(u, i); });
    await expect(w.maya.action(api.macDownload.start, {})).rejects.toThrow(/isn't on the list/);
  });

  test("D4c a business invite sent on its own is never this list's to rename or cancel; one cancelled there isn't brought back", async () => {
    const w = await world(), admin = await adminOf(w), { mails } = stub();
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    const open = async () => (await w.t.run((ctx) => ctx.db.query("businessInvites").collect())).filter((b) => !b.revokedAt).map((b) => b.business);
    // The Mac invite first, then Invite a business to the same person.
    const { id } = await admin.mutation(api.macDownload.invite, { email: SAM, business: "Northline" });
    await new Promise((r) => setTimeout(r, 3));
    await admin.mutation(api.platform.invite, { business: "Northline Studio", email: SAM });
    await admin.mutation(api.macDownload.resend, { id });
    expect(await open()).toEqual(["Northline Studio"]);
    await admin.mutation(api.macDownload.remove, { id });
    expect(await open()).toEqual(["Northline Studio"]);
    expect(await w.t.query(api.clients.canSignUp, { email: SAM })).toMatchObject({ ok: true });
    // Its own invite: cancelled on Businesses, it stays cancelled, and Send again says so. Removed here, Invite again brings it back.
    const lee = "lee@park.example";
    const { id: leeId } = await admin.mutation(api.macDownload.invite, { email: lee, business: "Park Studio" });
    const inv = (await w.t.run((ctx) => ctx.db.query("businessInvites").collect())).find((b) => b.email === lee)!;
    await admin.mutation(api.platform.revoke, { inviteId: inv._id });
    await expect(admin.mutation(api.macDownload.resend, { id: leeId })).rejects.toThrow(/invite to WP has ended/);
    await admin.mutation(api.macDownload.invite, { email: lee, business: "Park Films" });
    expect(await open()).toEqual(["Northline Studio", "Park Films"]);
    await admin.mutation(api.macDownload.remove, { id: leeId });
    expect(await open()).toEqual(["Northline Studio"]);
    await admin.mutation(api.macDownload.resend, { id: leeId });
    expect(await open()).toEqual(["Northline Studio", "Park Films"]);
    await settle(w);
    expect(mails.filter((m) => m.to === lee).pop()!.text).toContain("sets up WP for Park Films");
  });

  test("D4d someone who began signing up and never confirmed is still new: Send again renews their business invite", async () => {
    const w = await world(), admin = await adminOf(w), { mails } = stub();
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    const { id } = await admin.mutation(api.macDownload.invite, { email: SAM, business: "Northline Creative" });
    await w.t.action(api.auth.signIn, { provider: "password", params: { flow: "signUp", email: SAM, password: "longenoughpassword" } });
    await settle(w);
    await w.t.run(async (ctx) => { for (const b of await ctx.db.query("businessInvites").collect()) await ctx.db.patch(b._id, { expiresAt: 1 }); });
    expect(await w.t.query(api.clients.canSignUp, { email: SAM })).toMatchObject({ ok: false });
    expect(await admin.query(api.macDownload.lookup, { email: SAM })).toEqual({ kind: "new" });
    await admin.mutation(api.macDownload.resend, { id });
    await settle(w);
    expect(await w.t.query(api.clients.canSignUp, { email: SAM })).toMatchObject({ ok: true });
    const last = mails.filter((m) => m.to === SAM).pop()!;
    expect(last.text).toContain("you'll create your account");
    expect(await w.t.query(api.macDownload.invited, { token: tokenIn(last) })).toEqual({ state: "ok", email: SAM, have: false });
  });

  test("D5b the oldest logins have no side written on them: one a business has is an account like any other, invited or not", async () => {
    const w = await world(), admin = await adminOf(w);
    stub();
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    const older = w.hestonSub.split("|")[0] as never, email = (await w.t.run((ctx) => ctx.db.get(older)) as { email: string }).email;
    await w.t.run((ctx) => ctx.db.patch(older, { role: undefined } as never));
    expect((await w.heston.query(api.macDownload.state, {})).me).toMatchObject({ email, may: "notInvited" });
    await expect(w.heston.action(api.macDownload.start, {})).rejects.toThrow(/isn't on the list/);
    await admin.mutation(api.macDownload.invite, { email });
    expect((await w.heston.query(api.macDownload.state, {})).me).toMatchObject({ email, may: "yes" });
    expect(await opens((await w.heston.action(api.macDownload.start, {})).url)).toBe(`/desktop/live/${FILE}`);
    // Every business has let them go: nobody's login again.
    await w.t.run(async (ctx) => { for (const m of await ctx.db.query("memberships").withIndex("by_email", (q) => q.eq("email", email)).collect()) await ctx.db.patch(m._id, { revokedAt: Date.now() }); });
    expect((await w.heston.query(api.macDownload.state, {})).me).toBeNull();
    await expect(w.heston.action(api.macDownload.start, {})).rejects.toThrow(/Sign in first/);
  });

  test("D5 anyone with a WP account: every side may, signed out may not, a removed person still may not", async () => {
    const w = await world(), admin = await adminOf(w);
    stub();
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    const { id } = await admin.mutation(api.macDownload.invite, { email: MAYA });
    await admin.mutation(api.macDownload.setMode, { mode: "accounts" });
    await admin.mutation(api.macDownload.remove, { id });
    expect(await w.t.query(api.macDownload.state, {})).toEqual({ open: true, anyone: true, me: null });
    await expect(w.t.action(api.macDownload.start, {})).rejects.toThrow(/Sign in first/);
    for (const who of [w.heston, w.boss, w.sam, admin]) expect(await opens((await who.action(api.macDownload.start, {})).url)).toBe(`/desktop/live/${FILE}`);
    await expect(w.maya.action(api.macDownload.start, {})).rejects.toThrow(/isn't on the list/);
    // A call-sheet guest's sign-in and a login with no side aren't accounts; a sign-in ended on the server is over.
    for (const role of ["guest", undefined] as const) {
      const sub = await w.t.run(async (ctx) => { const u = await ctx.db.insert("users", { email: `${role}@x.example`, ...(role ? { role } : {}) }); return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + DAY })}`; });
      await expect(w.t.withIdentity({ subject: sub }).action(api.macDownload.start, {})).rejects.toThrow(/Sign in first/);
    }
    await w.t.run((ctx) => ctx.db.delete(w.bossSub.split("|")[1] as never));
    await expect(w.boss.action(api.macDownload.start, {})).rejects.toThrow(/Sign in first/);
    // A phone handed over for a release: not on that sign-in, nor on another of theirs (the product site's is its own).
    const [uid, sid] = w.hestonSub.split("|");
    const second = await w.t.run((ctx) => ctx.db.insert("authSessions", { userId: uid as never, expirationTime: Date.now() + DAY }));
    const lock = await w.t.run(async (ctx) => {
      const biz = { businessId: w.A, createdAt: 0, updatedAt: 0 };
      const shootId = await ctx.db.insert("shoots", { ...biz, projectId: w.p, date: "2030-01-01", call: "07:00", location: "X", prepare: [], crew: [], status: "scheduled", history: [] } as never);
      const buildId = await ctx.db.insert("wsBuilds", { ...biz, title: "R", blocks: [], fields: {}, style: {}, signers: [] } as never);
      const releaseId = await ctx.db.insert("releases", { ...biz, shootId, projectId: w.p, kind: "talent", name: "R", email: "r@x.example", shotIds: [], buildId } as never);
      return await ctx.db.insert("sessionLocks", { sessionId: sid, userId: uid, releaseId, tries: 0, at: Date.now() } as never);
    });
    for (const x of [w.heston, w.t.withIdentity({ subject: `${uid}|${second}` })]) {
      expect((await x.query(api.macDownload.state, {})).me).toBeNull();
      await expect(x.action(api.macDownload.start, {})).rejects.toThrow(/Sign in first/);
    }
    await w.t.run((ctx) => ctx.db.delete(lock as never));
    // Thirty an hour (one was used above).
    for (let i = 0; i < 29; i++) await w.heston.action(api.macDownload.start, {});
    await expect(w.heston.action(api.macDownload.start, {})).rejects.toThrow();
  });

  test("D5b nothing to give, no key or an odd answer: no link, and never an unsigned one", async () => {
    const w = await world(), admin = await adminOf(w);
    await admin.mutation(api.macDownload.setMode, { mode: "accounts" });
    stub(null);
    expect(await w.heston.action(api.macDownload.newest, {})).toBeNull();
    await expect(w.heston.action(api.macDownload.start, {})).rejects.toThrow(/nothing to download yet/);
    for (const file of ["../secret.dmg", "a/b.dmg", "latest-mac.yml", 5]) { stub({ version: "1.0.0", file, size: 1 }); await expect(w.heston.action(api.macDownload.start, {})).rejects.toThrow(); }
    stub();
    for (const k of ["", "short"]) { process.env.DOWNLOAD_LINK_KEY = k; await expect(w.heston.action(api.macDownload.start, {})).rejects.toThrow(); }
    process.env.DOWNLOAD_LINK_KEY = KEY;
    for (const c of ["", "Live"]) { process.env.DOWNLOADS_CHANNEL = c; await expect(w.heston.action(api.macDownload.start, {})).rejects.toThrow(); } // a copy that isn't told which builds
  });

  test("D6 the list is the platform admin's only, and never says whose client someone is", async () => {
    const w = await world(), admin = await adminOf(w);
    stub();
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    const { id } = await admin.mutation(api.macDownload.invite, { email: MAYA });
    // One of each side on the list: a business's owner, a vendor and a team member of somebody's.
    const other = await w.t.run(async (ctx) => (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "other")).unique())!._id);
    const side = async (email: string, role: "vendor" | "team") => w.t.run(async (ctx) => { const u = await ctx.db.insert("users", { email, name: `Secret ${role}`, role, emailVerificationTime: 1 }); await ctx.db.insert("memberships", { businessId: other, email, userId: u, role, createdAt: 1 }); });
    await side("vee@crew.example", "vendor"); await side("tee@crew.example", "team");
    const boss = await w.t.run(async (ctx) => (await ctx.db.get(w.bossSub.split("|")[0] as never) as unknown as { email: string }).email);
    for (const email of [boss, "vee@crew.example", "tee@crew.example"]) await admin.mutation(api.macDownload.invite, { email });
    for (const who of [w.heston, w.boss, w.maya, w.t]) {
      await expect(who.query(api.macDownload.people, {})).rejects.toThrow();
      await expect(who.query(api.macDownload.lookup, { email: MAYA })).rejects.toThrow();
      await expect(who.mutation(api.macDownload.setMode, { mode: "accounts" })).rejects.toThrow();
      await expect(who.mutation(api.macDownload.invite, { email: "x@sneaky.example", business: "Sneaky" })).rejects.toThrow();
      await expect(who.mutation(api.macDownload.resend, { id })).rejects.toThrow();
      await expect(who.mutation(api.macDownload.remove, { id })).rejects.toThrow();
    }
    const list = await admin.query(api.macDownload.people, {});
    expect(list.mode).toBe("invited");
    expect(list.rows.find((r: { email: string }) => r.email === MAYA)).toMatchObject({ name: null, business: null, joined: true, status: "invited" });
    for (const email of ["vee@crew.example", "tee@crew.example"]) expect(list.rows.find((r: { email: string }) => r.email === email)).toMatchObject({ name: null, business: null, joined: true });
    expect(list.rows.find((r: { email: string }) => r.email === boss)).toMatchObject({ business: "Other Films" });
    expect(JSON.stringify(list)).not.toMatch(/Harbor Coffee|Maya Brooks|Secret|linkHash|client|vendor|team/);
    // An email a business invited, as each side: only that an invite is waiting.
    await w.heston.mutation(api.clients.invite, { email: "c@wait.example", name: "C" });
    await w.heston.mutation(api.vendors.add, { name: "V", email: "v@wait.example", roles: ["Editor"], rates: [], invite: true });
    await w.t.run((ctx) => ctx.db.insert("teamInvites", { businessId: w.A, email: "t@wait.example", teamRole: "editor", createdAt: Date.now(), sentAt: Date.now(), expiresAt: Date.now() + DAY, tokenHash: "x", invitedBy: "Boss" } as never));
    for (const x of ["c", "v", "t"]) expect(await admin.query(api.macDownload.lookup, { email: `${x}@wait.example` })).toEqual({ kind: "waiting" });
    // They have a way in already, so no business is made for them.
    await admin.mutation(api.macDownload.invite, { email: "c@wait.example" });
    expect(await w.t.run((ctx) => ctx.db.query("businessInvites").collect())).toEqual([]);
    expect(await admin.query(api.macDownload.lookup, { email: MAYA })).toEqual({ kind: "account" });
    expect(await admin.query(api.macDownload.lookup, { email: "admin@platform.example" })).toEqual({ kind: "admin" });
    expect(await admin.query(api.macDownload.lookup, { email: "nope" })).toEqual({ kind: "invalid" });
    await settle(w);
  });

  test("D7 their place follows an email change, and goes when they delete their account", async () => {
    const w = await world(), admin = await adminOf(w), { mails } = stub();
    await admin.mutation(api.macDownload.setMode, { mode: "invited" });
    await admin.mutation(api.macDownload.invite, { email: MAYA });
    await settle(w);
    const secret = await new Scrypt().hash("longenoughpassword");
    await w.t.run(async (ctx) => { const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", MAYA)).unique())!; await ctx.db.insert("authAccounts", { userId: u._id, provider: "password", providerAccountId: MAYA, secret, emailVerified: MAYA }); });
    const next = "maya.new@harbor.example";
    await w.maya.action(api.security.startEmailChange, { newEmail: next, current: "longenoughpassword" });
    await settle(w);
    const code = /\b(\d{6})\b/.exec(mails.find((m) => m.to === next)!.text)![1];
    expect(await w.maya.mutation(api.security.confirmEmailChange, { code })).toMatchObject({ ok: true });
    await settle(w);
    expect(await rows(w)).toMatchObject([{ email: next }]);
    expect(await w.t.query(api.macDownload.invited, { token: tokenIn(mails[0]) })).toEqual({ state: "missing" }); // the old address's email never tells the new one
    expect(await w.maya.query(api.macDownload.state, {})).toMatchObject({ me: { email: next, may: "yes" } });
    expect(await w.maya.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" })).toMatchObject({ ok: true });
    await settle(w);
    expect(await rows(w)).toEqual([]);
  });
});
