// MT3 (Heston, Dec 22): T3.8, alerts and emails for someone in several businesses: each names its business and opens there,
// another business's bell doesn't show it, switches and menus are kept per business, and the app icon counts them all.
// T3.7, leaving for good: deleting the login or changing its email reaches every business they're in, and only those.
import { EventEmitter } from "node:events";
import { generateKeyPairSync } from "node:crypto";
import { Scrypt } from "lucia";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import { linksIn, pathIn } from "../convex/lib/linkIn";
import { postToInbox } from "../convex/lib/inbox";
import { setup } from "./matrix";
import { business, person, type T } from "./helpers/places";

const apple: Array<Record<string, any>> = [];
vi.mock("node:http2", () => {
  const connect = () => ({
    on: () => undefined, close: () => undefined,
    request: () => {
      const req = new EventEmitter() as EventEmitter & { setTimeout: () => void; close: () => void; end: (b: string) => void };
      req.setTimeout = () => undefined; req.close = () => undefined;
      req.end = (body) => { apple.push(JSON.parse(body)); queueMicrotask(() => { req.emit("response", { ":status": 200 }); req.emit("end"); }); };
      return req;
    },
  });
  return { default: { connect }, connect };
});

const api = anyApi as any;
const SITE = "https://app.wranglerportal.com", ROBIN = "robin@reyes.example";
let mails: Array<{ to: string; subject: string; text: string; html: string }> = [];
beforeAll(() => { process.env.SITE_URL = SITE; process.env.CONVEX_SITE_URL = "https://x.convex.site"; process.env.RESEND_API_KEY = "re_test"; process.env.EMAIL_ONLY_TO = ""; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); apple.length = 0; for (const k of ["APNS_KEY_ID", "APNS_TEAM_ID", "APNS_KEY", "APNS_TOPIC"]) delete process.env[k]; });
const stub = () => { mails = []; vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  if (String(url) !== "https://api.resend.com/emails") return new Response("{}", { status: 500 });
  const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], subject: b.subject, text: b.text, html: b.html });
  return new Response(JSON.stringify({ id: "em" }), { status: 200 });
})); };
const settle = async (t: T) => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); await t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };
const appleKeys = () => Object.assign(process.env, { APNS_KEY_ID: "k", APNS_TEAM_ID: "t", APNS_TOPIC: "x", APNS_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
const phone = (t: T, sub: string) => t.withIdentity({ subject: sub }).mutation(api.appDevices.registerDevice, { platform: "ios", token: "a".repeat(64), appVersion: "1.0" });

describe("MT3: alerts and emails for someone in several businesses", { timeout: 60_000 }, () => {
  test("T3.8 an alert from another business names it, says where it opens, and stays out of this one's bell", async () => {
    const { t } = await setup();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films"), c = await business(t, "Gamma Films");
    const { user, ids, subs } = await person(t, ROBIN, [[a.biz, "owner"], [b.biz, "owner"], [c.biz, "client"]]);
    const me = t.withIdentity({ subject: subs[0] });
    await phone(t, subs[0]); appleKeys(); stub();
    await t.mutation(api.bell.post, { businessId: b.biz, kind: "payments", title: "Harbor paid $500", link: "/payments", key: "k1" });
    await t.mutation(api.bell.post, { businessId: a.biz, kind: "payments", title: "Northline paid $900", link: "/payments", key: "k2" });
    await t.run((ctx) => postToInbox(ctx as never, { businessId: c.biz, email: ROBIN, kind: "note", title: "Your cut is up", text: "x", source: { module: "inbox", id: "n" }, key: "n1" }));
    await settle(t);
    const of = (text: string) => apple.find((x) => x.aps.alert.body === text)!;
    expect(of("Harbor paid $500")).toMatchObject({ aps: { alert: { title: "Beta Films · Payments" }, badge: 3 }, url: "/payments", in: b.biz });
    expect(of("Northline paid $900")).toMatchObject({ aps: { badge: 3 }, in: a.biz });
    expect(of("Your cut is up")).toMatchObject({ aps: { alert: { title: "Gamma Films" }, badge: 3 }, url: "/inbox", in: c.biz });
    // In Alpha: its own bell only. The link's business is where it opens.
    expect((await me.query(api.bell.feed, {})).rows.map((r: { title: string }) => r.title)).toEqual(["Northline paid $900"]);
    expect(await me.query(api.bell.unread, {})).toBe(1);
    expect(await me.mutation(api.switcher.go, { to: b.biz })).toEqual({ here: ids[1], kind: "owner" });
    expect((await me.query(api.bell.feed, {})).rows.map((r: { title: string }) => r.title)).toEqual(["Harbor paid $500"]);
    await me.mutation(api.bell.markAllRead, {});
    expect(await t.query(api.appDevices.alertFor, { userId: user })).toEqual({ badge: 2, several: true }); // Alpha's and Gamma's are still new
    // A business they no longer have counts for nothing.
    await t.run((ctx) => ctx.db.patch(ids[2], { revokedAt: 1 }));
    expect(await t.query(api.appDevices.alertFor, { userId: user })).toEqual({ badge: 1, several: true });
  });

  test("T3.8 an invite nobody has answered yet puts nothing on their phone; someone with one business gets alerts as before", async () => {
    const { t } = await setup();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const { subs } = await person(t, ROBIN, [[a.biz, "owner"]]);
    await phone(t, subs[0]); appleKeys(); stub();
    await t.withIdentity({ subject: b.bossSub }).mutation(api.clients.invite, { email: ROBIN });
    await t.run((ctx) => postToInbox(ctx as never, { businessId: b.biz, email: ROBIN, kind: "note", title: "Welcome", text: "x", source: { module: "inbox", id: "n" }, key: "n1" }));
    await t.mutation(api.bell.post, { businessId: a.biz, kind: "payments", title: "Northline paid $900", link: "/payments", key: "k2" });
    await settle(t);
    expect(apple).toHaveLength(1);
    expect(apple[0]).toMatchObject({ aps: { badge: 1 }, url: "/payments" });
    expect(apple[0]).not.toHaveProperty("in");
  });

  test("bell switches and the menu are each business's own; until one is changed there, the old choice counts", async () => {
    const { t } = await setup();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const { user, ids, subs } = await person(t, ROBIN, [[a.biz, "owner"], [b.biz, "owner"]]);
    const me = t.withIdentity({ subject: subs[0] });
    await t.run(async (ctx) => { await ctx.db.insert("alertPrefs", { userId: user, bellOff: ["uploads"], phoneOn: [] }); await ctx.db.patch(user, { tools: { off: ["leads"] } }); });
    const state = async () => { const p = (await me.query(api.bell.prefs, {})).kinds as Array<{ kind: string; bell: boolean; phone: boolean }>; return { bellOff: p.filter((k) => !k.bell).map((k) => k.kind), phoneOn: p.filter((k) => k.phone).map((k) => k.kind), tools: (await me.query(api.users.me, {})).tools }; };
    const before = await state();
    expect(before).toMatchObject({ bellOff: ["uploads"], phoneOn: [] });
    await me.mutation(api.bell.setPref, { kind: "payments", bell: false });
    await me.mutation(api.users.setTools, { tools: { ...before.tools, order: [...before.tools.order].reverse() } });
    const alpha = await state();
    expect(new Set(alpha.bellOff)).toEqual(new Set(["uploads", "payments"]));
    expect(alpha.tools).not.toEqual(before.tools);
    await me.mutation(api.switcher.go, { to: ids[1] });
    expect(await state()).toEqual(before);
    await me.mutation(api.bell.phoneAllOff, {});
    await me.mutation(api.switcher.go, { to: ids[0] });
    expect(await state()).toEqual(alpha);
    // And the bell follows them: a payment in Alpha stays out, one in Beta comes in.
    for (const [businessId, key] of [[a.biz, "p1"], [b.biz, "p2"]]) await t.mutation(api.bell.post, { businessId, kind: "payments", title: "Paid", key });
    expect(await t.run(async (ctx) => (await ctx.db.query("bellItems").collect()).filter((r) => r.userId === user).map((r) => r.businessId))).toEqual([b.biz]);
  });

  test("an email's portal links say which business, only to someone in several; private links never change", async () => {
    const { t } = await setup(); stub();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    await person(t, ROBIN, [[a.biz, "owner"], [b.biz, "team"]]);
    const body = `Open it: ${SITE}/tasks?task=9.\n\nOr the link ${SITE}/i/abcdefghijklmnopqrst`;
    const { sendEmail } = await import("../convex/lib/email");
    const ctx = (businessId: string) => ({ runMutation: t.mutation, runQuery: (f: never, x: never) => t.query(f, x), asBusiness: businessId });
    await sendEmail({ to: ROBIN, subject: "s", text: body }, ctx(b.biz) as never);
    await sendEmail({ to: "boss@alpha.example", subject: "s", text: body }, ctx(a.biz) as never);
    expect(mails[0].text).toBe(`Open it: ${SITE}/tasks?task=9&in=${b.biz}.\n\nOr the link ${SITE}/i/abcdefghijklmnopqrst`);
    expect(mails[0].html).toContain(`href="${SITE}/tasks?task=9&amp;in=${b.biz}`);
    expect(mails[1].text).toBe(body);
    for (const p of ["/s/tok", "/pk/tok", "/x/tok", "/team/join/tok", "/?invited=a@b.co&side=client", "/?in=other", "/q/tok"]) expect(pathIn(p, "B")).toBe(p);
    expect(pathIn("/", "B")).toBe("/?in=B");
    expect(pathIn("/projects/1?tab=delivery#files", "B")).toBe("/projects/1?tab=delivery&in=B#files");
    expect(pathIn("/settings/your-data", "B")).toBe("/settings/your-data?in=B"); // starts like a link page, isn't one
    expect(linksIn("See https://elsewhere.example/tasks", SITE, "B")).toBe("See https://elsewhere.example/tasks");
  });
});

describe("MT3: one login leaves, or changes its email", { timeout: 60_000 }, () => {
  test("T3.7 deleting the login takes it out of every business it's in; an only owner is stopped and told which", async () => {
    const { t } = await setup(); stub();
    const [a, b, c] = [await business(t, "Alpha Films"), await business(t, "Beta Films"), await business(t, "Gamma Films")];
    const { user, ids, subs } = await person(t, ROBIN, [[a.biz, "owner"], [b.biz, "team"], [c.biz, "vendor"]]);
    await t.run(async (ctx) => { for (const m of await ctx.db.query("memberships").collect()) if (m.businessId === a.biz && m.userId !== user) await ctx.db.patch(m._id, { revokedAt: 1 }); });
    const me = t.withIdentity({ subject: subs[0] });
    await me.mutation(api.switcher.go, { to: ids[1] }); // in Beta, where they're only on the team
    expect(await me.query(api.accountDeletion.preview, {})).toMatchObject({ blocked: "onlyOwner", ownerOf: ["Alpha Films"], businesses: ["Alpha Films", "Beta Films", "Gamma Films"] });
    await expect(me.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" })).rejects.toThrow(/only owner of Alpha Films/);
    // Alpha gets another owner: now they can go.
    await t.run(async (ctx) => { for (const m of await ctx.db.query("memberships").collect()) if (m.businessId === a.biz && m.userId !== user) await ctx.db.patch(m._id, { revokedAt: undefined }); });
    expect(await me.mutation(api.accountDeletion.deleteMine, { typed: "DELETE" })).toEqual({ ok: true });
    await settle(t);
    const left = await t.run(async (ctx) => ({
      places: (await ctx.db.query("sessionPlaces").collect()).length, members: (await ctx.db.query("memberships").collect()).filter((m) => m.email === ROBIN).length,
      heard: (await ctx.db.query("auditLog").collect()).filter((l) => l.text === "deleted their portal account").map((l) => l.businessId), others: (await ctx.db.query("memberships").collect()).filter((m) => m.email.startsWith("boss@")).length,
    }));
    expect(left).toMatchObject({ places: 0, members: 0, others: 3 });
    expect(new Set(left.heard)).toEqual(new Set([a.biz, b.biz, c.biz]));
  });

  test("T3.7 a new sign-in email follows them everywhere they are, with this device's place kept", async () => {
    const { t } = await setup(); stub();
    const [a, b, c, d] = [await business(t, "Alpha Films"), await business(t, "Beta Films"), await business(t, "Gamma Films"), await business(t, "Delta Films")];
    const { user, ids, subs } = await person(t, ROBIN, [[a.biz, "owner"], [b.biz, "team"], [c.biz, "client"]]);
    const secret = await new Scrypt().hash("longenoughpassword");
    await t.run((ctx) => ctx.db.insert("authAccounts", { userId: user, provider: "password", providerAccountId: ROBIN, secret } as never));
    const me = t.withIdentity({ subject: subs[0] }), next = "robin.new@reyes.example";
    await me.mutation(api.switcher.go, { to: ids[2] }); // as a client of Gamma
    await me.action(api.security.startEmailChange, { newEmail: next, current: "longenoughpassword" });
    await settle(t);
    const code = /\b(\d{6})\b/.exec(mails.find((m) => m.to === next)!.text)![1];
    expect(await me.mutation(api.security.confirmEmailChange, { code })).toEqual({ ok: true, email: next });
    await settle(t);
    const sw = await me.query(api.switcher.mine, {});
    expect(sw.here).toBe(ids[2]);
    expect(sw.places.map((p: { name: string }) => p.name)).toEqual(["Alpha Films", "Beta Films", "Gamma Films"]);
    const lines = await t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((l) => l.text.includes("changed their sign-in email")).map((l) => [l.businessId, l.role]));
    expect(lines).toEqual([[a.biz, "Owner"], [b.biz, "Producer"]]); // the businesses they work in; Delta, which they never joined, none
    expect(lines.some(([x]) => x === d.biz)).toBe(false);
  });
});
