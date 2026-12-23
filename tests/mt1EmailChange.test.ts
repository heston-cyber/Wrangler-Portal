// MT1 re-review (Dec 22): changing the sign-in email works for every kind of login. The person's records follow the new
// address in every business they're in, and the old address opens nothing. A vendor's (and a client-and-vendor login's on
// its vendor side) stayed behind: the job that moves them ran for no business. And the iPhone alert's own steps accept
// the business push.send carries.
import { generateKeyPairSync } from "node:crypto";
import { EventEmitter } from "node:events";
import { Scrypt } from "lucia";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world } from "./payHarness";

const apple: { path: string; body: string }[] = [];
vi.mock("node:http2", () => {
  const connect = () => ({
    on: () => undefined, close: () => undefined,
    request: (h: Record<string, string>) => {
      const req = new EventEmitter() as EventEmitter & { setTimeout: () => void; close: () => void; end: (b: string) => void };
      req.setTimeout = () => undefined; req.close = () => undefined;
      req.end = (body) => { apple.push({ path: h[":path"], body }); queueMicrotask(() => { req.emit("response", { ":status": 200 }); req.emit("end"); }); };
      return req;
    },
  });
  return { default: { connect }, connect };
});

const api = anyApi as any;
const PW = "longenoughpassword", OLD = "jordan@crew.example", NEW = "jordan.new@crew.example";
type W = Awaited<ReturnType<typeof world>>;
type Sent = { to: string; subject: string; text: string };
let mails: Sent[] = [];
beforeAll(() => { process.env.SITE_URL = "https://app.wranglerportal.com"; process.env.RESEND_API_KEY = "re_test"; process.env.EMAIL_ONLY_TO = ""; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); for (const k of ["APNS_KEY_ID", "APNS_TEAM_ID", "APNS_KEY", "APNS_TOPIC"]) delete process.env[k]; });

const stub = () => { mails = []; vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  if (String(url) !== "https://api.resend.com/emails") return new Response("{}", { status: 500 });
  const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], subject: b.subject, text: b.text });
  return new Response(JSON.stringify({ id: "em" }), { status: 200 });
})); };
/** Runs every scheduled job, and fails if one of them failed (a job's error is otherwise only in its history). */
const settle = async (w: W) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); await w.t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers();
  const bad = await w.t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.state.kind === "failed").map((f) => f.name));
  expect(bad).toEqual([]);
};
const bizB = (w: W) => w.t.run(async (ctx) => (await ctx.db.query("businesses").collect()).find((b) => b.slug === "other")!._id);

/** A login with a password, live memberships, and a vendor record in each business named in `vendorOf`. */
async function person(w: W, o: { role: "vendor" | "client"; vendorOf: Id<"businesses">[]; clientOf?: Id<"businesses">[] }) {
  const secret = await new Scrypt().hash(PW);
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email: OLD, name: "Jordan Ellis", role: o.role });
    await ctx.db.insert("authAccounts", { userId: u, provider: "password", providerAccountId: OLD, secret } as never);
    for (const b of o.vendorOf) {
      await ctx.db.insert("memberships", { businessId: b, email: OLD, userId: u, role: "vendor", createdAt: 0 });
      await ctx.db.insert("vendors", { businessId: b, name: "Jordan Ellis", email: OLD, roles: ["Editor"], rates: [], invitedAt: 1, joinedAt: 2, createdAt: 0, updatedAt: 0 } as never);
    }
    for (const b of o.clientOf ?? []) {
      await ctx.db.insert("memberships", { businessId: b, email: OLD, userId: u, role: "client", createdAt: 0 });
      await ctx.db.insert("invites", { businessId: b, email: OLD, createdAt: 0, acceptedAt: 0, userId: u });
    }
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return w.t.withIdentity({ subject: sub });
}
/** The whole change, as the page does it: password, emailed code, confirm, and the jobs that follow. */
async function change(w: W, as: { action: any; mutation: any }, next = NEW) {
  await as.action(api.security.startEmailChange, { newEmail: next, current: PW });
  await settle(w);
  const code = /\b(\d{6})\b/.exec(mails.find((m) => m.to === next)!.text)![1];
  expect(await as.mutation(api.security.confirmEmailChange, { code })).toEqual({ ok: true, email: next });
  await settle(w);
}
const left = (w: W, email: string) => w.t.run(async (ctx) => {
  const n = async (t: "vendors" | "invites" | "memberships") => (await ctx.db.query(t).withIndex("by_email", (q: any) => q.eq("email", email)).collect()).length;
  return { vendors: await n("vendors"), invites: await n("invites"), memberships: await n("memberships") };
});

describe("MT1 re-review: changing the sign-in email", () => {
  test("a vendor of two businesses: both records follow, the portal still opens, the old address can't sign up", async () => {
    const w = await world(); stub();
    const B = await bizB(w);
    const v = await person(w, { role: "vendor", vendorOf: [w.A, B] });
    expect((await v.query(api.vendorPortal.businesses, {})).list).toHaveLength(2);
    await change(w, v);
    expect(await left(w, OLD)).toEqual({ vendors: 0, invites: 0, memberships: 0 });
    expect(await left(w, NEW)).toEqual({ vendors: 2, invites: 0, memberships: 2 });
    expect((await v.query(api.vendorPortal.businesses, {})).list).toHaveLength(2);
    expect(await v.query(api.vendorPortal.home, { businessId: B })).toBeTruthy();
    expect(await w.t.query(api.clients.canSignUp, { email: OLD })).toMatchObject({ ok: false, reason: "notInvited" });
    expect(mails.some((m) => m.to === OLD && m.subject === "The email you sign in with was changed")).toBe(true);
  }, 30_000);

  test("a client-and-vendor login on its vendor side: both sides follow", async () => {
    const w = await world(); stub();
    const v = await person(w, { role: "vendor", vendorOf: [w.A], clientOf: [w.A] });
    await change(w, v);
    expect(await left(w, OLD)).toEqual({ vendors: 0, invites: 0, memberships: 0 });
    expect(await left(w, NEW)).toEqual({ vendors: 1, invites: 1, memberships: 2 });
    expect((await v.query(api.vendorPortal.businesses, {})).list).toHaveLength(1);
    expect(await w.t.query(api.clients.canSignUp, { email: OLD })).toMatchObject({ ok: false, reason: "notInvited" });
  }, 30_000);

  test("a client of two businesses can change it, and both follow", async () => {
    const w = await world(); stub();
    const c = await person(w, { role: "client", vendorOf: [], clientOf: [w.A, await bizB(w)] });
    await change(w, c);
    expect(await left(w, OLD)).toEqual({ vendors: 0, invites: 0, memberships: 0 });
    expect(await left(w, NEW)).toEqual({ vendors: 0, invites: 2, memberships: 2 });
  }, 30_000);

  test("an owner's change is in their own business's Activity, and nobody else's records move", async () => {
    const w = await world(); stub();
    await person(w, { role: "vendor", vendorOf: [w.A] });
    const secret = await new Scrypt().hash(PW);
    await w.t.run(async (ctx) => { const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "boss@other.example")).unique())!; await ctx.db.insert("authAccounts", { userId: u._id, provider: "password", providerAccountId: "boss@other.example", secret } as never); });
    await change(w, w.boss, "boss.new@other.example");
    const B = await bizB(w);
    const lines = await w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((l) => l.text.includes("changed their sign-in email")));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ businessId: B, who: "Boss", role: "Owner" });
    expect(await left(w, OLD)).toEqual({ vendors: 1, invites: 0, memberships: 1 });
  }, 30_000);
});

describe("MT1 re-review: a client of two businesses", () => {
  test("share access, a team invite and email switches follow the new address too", async () => {
    const w = await world(); stub();
    const c = await person(w, { role: "client", vendorOf: [], clientOf: [w.A] });
    await w.t.run(async (ctx) => {
      const u = (await ctx.db.query("users").first())!._id;
      const shareId = await ctx.db.insert("shares", { businessId: w.A, token: "tok-proj-2", kind: "project", projectId: w.p, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: true, createdAt: 0, createdBy: u });
      await ctx.db.insert("shareMembers", { businessId: w.A, shareId, email: OLD, addedAt: 0 });
      await ctx.db.insert("teamInvites", { businessId: await ctx.db.query("businesses").collect().then((b) => b[1]._id), email: OLD, teamRole: "editor", tokenHash: "h", invitedBy: "Boss", createdAt: 0, sentAt: 0, expiresAt: 1 });
      await ctx.db.insert("emailPrefs", { businessId: w.A, email: OLD, key: "k", updatedAt: 0 });
    });
    await change(w, c);
    const at = (email: string) => w.t.run(async (ctx) => Promise.all((["shareMembers", "teamInvites", "emailPrefs"] as const).map(async (t) => (await ctx.db.query(t).withIndex("by_email", (q: any) => q.eq("email", email)).collect()).length)));
    expect(await at(OLD)).toEqual([0, 0, 0]);
    expect(await at(NEW)).toEqual([1, 1, 1]);
  }, 30_000);

  test("two email changes in a row, before any job runs: the records are under the last address", async () => {
    const w = await world(); stub();
    const c = await person(w, { role: "client", vendorOf: [w.A], clientOf: [w.A, await bizB(w)] });
    for (const next of ["one@crew.example", NEW]) {
      await c.action(api.security.startEmailChange, { newEmail: next, current: PW });
      const userId = await w.t.run(async (ctx) => (await ctx.db.query("emailChanges").collect())[0].userId);
      const at = await w.t.run(async (ctx) => (await ctx.db.query("emailChanges").collect())[0].sentAt);
      await w.t.action(api.security.codeMail, { userId, to: next, at }); // only the code's own job
      const code = /\b(\d{6})\b/.exec(mails.find((m) => m.to === next)!.text)![1];
      expect(await c.mutation(api.security.confirmEmailChange, { code })).toEqual({ ok: true, email: next });
    }
    expect(await left(w, NEW)).toEqual({ vendors: 1, invites: 2, memberships: 3 });
    for (const e of [OLD, "one@crew.example"]) expect(await left(w, e)).toEqual({ vendors: 0, invites: 0, memberships: 0 });
    await settle(w);
  }, 30_000);

  test("their password changes even when the email about it can't be sent, and Site watch hears of it", async () => {
    const w = await world();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 500 })));
    const c = await person(w, { role: "client", vendorOf: [], clientOf: [w.A, await bizB(w)] });
    expect(await c.action(api.security.changePassword, { current: PW, next: "brandnewpassword1" })).toEqual({ ok: true });
    await settle(w);
    const after = await w.t.run(async (ctx) => ({ log: (await ctx.db.query("emailLog").collect()).length, seen: (await ctx.db.query("siteWatchFindings").collect()).map((r) => r.key) }));
    expect(after).toEqual({ log: 0, seen: ["email:password_changed"] });
  }, 30_000);

  test("a file they upload to a request belongs to the request's business", async () => {
    const w = await world();
    const B = await bizB(w);
    const requestId = await w.t.run(async (ctx) => {
      const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "maya@harbor.example")).unique())!._id;
      await ctx.db.insert("memberships", { businessId: B, email: "maya@harbor.example", userId: u, role: "client", createdAt: 0 });
      const shareId = await ctx.db.insert("shares", { businessId: w.A, token: "tok-proj-1", kind: "project", projectId: w.p, access: "comment", who: "invited", allVersions: true, downloads: false, emailNewVersions: true, createdAt: 0, createdBy: u });
      await ctx.db.insert("shareMembers", { businessId: w.A, shareId, email: "maya@harbor.example", addedAt: 0 });
      return await ctx.db.insert("fileRequests", { businessId: w.A, projectId: w.p, title: "Logo files", due: "2027-01-15", remind: false, files: [], folder: "/x", status: "open", history: [], createdAt: 0, updatedAt: 0 } as never);
    });
    const r = await w.maya.mutation(api.fileRequests.openUpload, { requestId, name: "logo.png", size: 10, mode: "direct" });
    expect(r.businessId).toBe(w.A);
    expect(await w.t.run(async (ctx) => ((await ctx.db.get(r.uploadId as Id<"fileUploads">))!.businessId))).toBe(w.A);
  });
});

describe("MT1 re-review: the iPhone alert, run for a business", () => {
  test("an alert carrying its business (or none) reaches Apple", async () => {
    const w = await world(); stub();
    const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    Object.assign(process.env, { APNS_KEY_ID: "ABC123DEFG", APNS_TEAM_ID: "TEAM123456", APNS_KEY: key, APNS_TOPIC: "com.hillcreative.portal" });
    await w.heston.mutation(api.appDevices.registerDevice, { platform: "ios", token: "e".repeat(64), appVersion: "1.0" });
    const [userId] = w.hestonSub.split("|");
    for (const asBusiness of [w.A, "none"]) expect(await w.t.action(api.push.send, { asBusiness, userId, head: "Wrangler", body: "Paid", url: "/payments", tag: "k" })).toBe(1);
    expect(apple.map((a) => a.path)).toEqual([`/3/device/${"e".repeat(64)}`, `/3/device/${"e".repeat(64)}`]);
    expect(await w.t.run(async (ctx) => (await ctx.db.query("apnsTokens").collect()).map((r) => Object.keys(r).sort()))).toEqual([["_creationTime", "_id", "issuedAt", "jwt", "keyId"]]);
  });

  // Business-scoped code passes its business along to whatever it runs, and Convex refuses an argument a function doesn't
  // name. So a plain internal function (from _generated/server) names it too, unless only plain code runs it: those are
  // listed here with what runs them, and a new one has to be thought about.
  test("every plain internal function names asBusiness, or is run only by plain code", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const PLAIN_ONLY = new Set([
      "appHandoff.redeem", "demo.checkLink", "demo.signInAs", "guests.redeem", // auth.ts (sign-in)
      "demo.adminCreate", "demo.adminEnd", "demo.adminExtend", "demo.adminList", "demo.attachCopy", "demo.clearStep", "demo.expire", "demo.makeCopy", "demo.payAmounts", // demo.ts's own plain functions, crons, auth.ts
      "demoAssets.cuts", "demoAssets.list", "demoAssets.save", // demo.ts and demoAssets.ts
      "guests.dropCode", "guests.issueCode", // guests.ts's plain action
      "security.startEmailChangeCore", // security.startEmailChange, a plain action
      "signup.takeCode", "signup.redeem", // MT4: auth.ts (codes and Create account)
      "signup.begin", "signup.purge", "signup.requestRow", "signup.saveRequest", "signup.tellAdmin", // MT4: signup.ts's own plain actions, crons
      "twoStep.setReset", "twoStep.runReset", "twoStep.emergencyReset", // about a login, no business: twoStep.adminReset (plain), its jobs, and the Convex dashboard
      "signInLog.leaving", "signInLog.passwordReset", "signInLog.wrongPassword", "signInLog.wrongPasskey", // MT5: about a login: auth.ts, security.ts's and passkeys.ts's plain actions
      "signInLog.clearEnded", "signInLog.countOne", "signInLog.moreOthers", "signInLog.purge", "signInLog.wrongNoted", // signInLog.ts's own plain functions, crons
      "wpBilling.apply", "wpBilling.billOfCustomer", "wpBilling.door", "wpBilling.note", "wpBilling.row", "wpBilling.startRead", "wpBilling.tick", // MT5 step 4: wpBilling.ts's own plain actions and webhook, crons
      "wpBilling.sync", "wpBilling.endAtStripe", // MT5: they read or end one customer at Stripe; yourData.ts and lib/wpBill.ts start them
    ]);
    const plain: string[] = [], missing: string[] = [];
    for (const f of (readdirSync("convex", { recursive: true }) as string[]).filter((x) => x.endsWith(".ts") && !x.startsWith("_generated"))) {
      const src = readFileSync(`convex/${f}`, "utf8");
      const makers = [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"[./]+_generated\/server"/g)].flatMap((m) => m[1].split(","))
        .map((x) => x.trim().split(/\s+as\s+/)).filter(([a]) => /^internal(Query|Mutation|Action)$/.test(a)).map(([a, b]) => b ?? a);
      for (const p of makers) for (const m of src.matchAll(new RegExp(`export const (\\w+)[^=\\n]*=\\s*${p}\\b`, "g"))) {
        if (f === "lib/functions.ts") continue; // the guard's own wrappers
        const name = `${f.slice(0, -3)}.${m[1]}`, args = src.slice(m.index!).split(/\bhandler\b/)[0];
        plain.push(name);
        if (!/asBusinessArg|runArgs/.test(args) && !PLAIN_ONLY.has(name)) missing.push(name);
      }
    }
    expect(plain.length).toBeGreaterThan(20); // it still finds them
    expect(missing).toEqual([]);
  });
});
