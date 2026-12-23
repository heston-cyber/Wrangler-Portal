// MT4 step 1 (Heston, Dec 22: "looks good"): pausing a business. T4.4: its staff, clients, vendors, guests and links get
// nothing and change nothing, whatever function they call, and it sends no email. T4.5: a client or vendor can still get the
// papers they signed and their receipts, unless everyone was shut out. T4.6: turned back on, it's all there. T4.13: this file
// calls every public function, so a new one is checked the day it's written.
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { BUSINESS_TABLES } from "../convex/lib/tenancy";
import { deliverOnce } from "../convex/invoiceReminders";
import { sendEmail } from "../convex/lib/email";
import { PAUSED } from "../convex/lib/paused";
import { argsFor, call, publicFunctions, setup as matrix } from "./matrix";
import { business, person } from "./helpers/places";

const api = anyApi;
/** The matrix, with its owner and client as people of its business (as sign-up leaves them). */
async function setup() {
  const m = await matrix();
  await m.t.run(async (ctx) => {
    for (const [sub, role] of [[m.ids.ownerSub, "owner"], [(m.ids as unknown as { clientSub: string }).clientSub, "client"]] as const) {
      const u = (await ctx.db.get(sub.split("|")[0] as Id<"users">))!;
      if (!(await ctx.db.query("memberships").collect()).some((x) => x.email === u.email)) await ctx.db.insert("memberships", { businessId: m.ids.businessId, email: u.email!, userId: u._id, role, createdAt: 0 });
    }
  });
  return m;
}
type S = Awaited<ReturnType<typeof setup>>;
const ADMIN = "admin@platform.example";
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "nobody@x.example"; // the matrix's records belong to its business (tests/helpers/legacyWorld.ts)
  process.env.PLATFORM_ADMINS = ADMIN;
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://x.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
  process.env.DROPBOX_APP_KEY = "k"; process.env.DROPBOX_APP_SECRET = "s";
  process.env.BUNNY_STREAM_LIBRARY_ID = "1"; process.env.BUNNY_STREAM_API_KEY = "b";
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

type Mail = { to: string; subject: string; kind: string };
const net = (mails: Mail[] = []) => {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    if (String(url) === "https://api.resend.com/emails") { const b = JSON.parse(String(init?.body)); mails.push({ to: b.to[0], subject: b.subject, kind: b.tags?.[0]?.value ?? "" }); return new Response(JSON.stringify({ id: "em_1" })); }
    return new Response("{}", { status: 500 });
  }));
  return mails;
};
const admin = async ({ t }: S) => {
  const sub = await t.run(async (ctx) => { const u = await ctx.db.insert("users", { email: ADMIN, name: "Admin", role: "admin" }); return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`; });
  return t.withIdentity({ subject: sub });
};
const pauseRow = (s: S, businessId: Id<"businesses">, hard = false) => s.t.run((ctx) => ctx.db.insert("businessPauses", { businessId, at: Date.now(), by: ADMIN, reason: "Not paid", ...(hard ? { hard: true } : {}) }));

/** Every link of the matrix's business, with its real token: the calls someone holding one makes. */
async function links({ t, ids }: S): Promise<Record<string, Record<string, unknown>>> {
  await t.run(async (ctx) => {
    await ctx.db.patch(ids.invoiceId, { payToken: "matrixpaytoken0123456789", status: "open", number: "X-0001", sentAt: 1 } as never);
    await ctx.db.patch(ids.quoteId, { linkToken: "matrixquotelink012345678", status: "sent", sentAt: 1 } as never);
    await ctx.db.patch(ids.proposalId, { linkToken: "matrixproplink0123456789", status: "sent", sentAt: 1 } as never);
    await ctx.db.patch((ids as unknown as { deliveryId: Id<"deliveries"> }).deliveryId, { state: "published", publishedAt: 1 } as never);
    for (const g of await ctx.db.query("guestPasses").collect()) await ctx.db.patch(g._id, { sentAt: 1, date: "2030-01-02" });
    await ctx.db.patch(ids.briefingId, { linkToken: "matrixbrieflink012345678", status: "sent", sentAt: 1 } as never);
  });
  const inv = { token: "matrixpaytoken0123456789" }, sub = { token: "subtokensubtoken01" }, q = { token: "matrixquotelink012345678" }, p = { token: "matrixproplink0123456789" }, b = { token: "matrixbrieflink012345678" };
  const lead = { token: "matrixleadthreadtoken0123" }, c = { token: ids.callToken }, dl = { token: "matrixdeliverypage012345" }, g = { token: "matrixinvitedtoken01234567" };
  return {
    "shares.open": { token: "tok" }, "shares.touch": { token: "tok", kind: "opened" }, "shares.unlock": { token: "tok", passcode: "x" },
    "invoicePay.page": inv, "invoicePay.markViewed": inv, "invoicePay.start": inv, "invoicePay.refresh": inv,
    "subscriptions.page": sub, "subscriptions.setupStart": sub,
    "quotes.page": q, "quotes.markViewed": q, "proposals.page": p, "proposals.markViewed": p, "briefings.page": b, "briefings.opened": b, "briefings.markRead": b,
    "messages.leadPage": lead, "messages.leadSend": { ...lead, text: "Hello there" }, "messages.leadRead": lead, "messages.leadUploadUrl": lead,
    "calls.page": { slug: "wrangler" }, "calls.manage": c, "calls.cancel": c,
    "delivery.shared": dl, "deliveryLinks.opened": dl, "deliveryLinks.comments": { ...dl, assetId: ids.deliveryAssetId }, "deliveryLinks.comment": { ...dl, assetId: ids.deliveryAssetId, name: "N", text: "Hi" },
    "creative.sharedDoc": { token: "nope-nope-nope-nope" }, "creative.sharedKit": { token: "matrixkittoken0123456789" }, "canvas.shared": { token: "matrixcanvasperson012345" }, "canvas.sharedSave": { token: "matrixcanvasperson012345", items: [{ id: "x" }], rev: 0 }, "canvas.opened": { token: "matrixcanvasperson012345" },
    "guests.intro": g, "guests.sheet": g, "guests.opened": g, "guests.sendCode": g,
  };
}

const snapshot = ({ t }: S, biz: string) => t.run(async (ctx) => {
  const out: Record<string, string> = {};
  for (const table of BUSINESS_TABLES) out[table] = JSON.stringify(((await ctx.db.query(table as never).collect()) as Array<{ businessId?: string }>).filter((r) => r.businessId === biz || r.businessId === undefined));
  return out;
});
/** What may answer someone of a paused business, and never with a record of it: the switcher names it (its places are the login's own), and Delete my account names it to its own people. */
const NAMES_IT = new Set(["switcher.mine", "accountDeletion.preview"]);

describe("T4.4 a paused business", { timeout: 60_000 }, () => {
  test("its links answer before it's paused (so the next test means something)", async () => {
    const s = await setup(), real = await links(s);
    net();
    const works: string[] = [];
    for (const k of ["shares.open", "invoicePay.page", "subscriptions.page", "quotes.page", "proposals.page", "messages.leadPage", "calls.manage", "delivery.shared", "creative.sharedKit", "canvas.shared", "guests.intro"]) {
      const f = publicFunctions().find((x) => x.key === k)!;
      const out = JSON.stringify(await call(s.t, f.ref, real[k], "").catch((e: Error) => `failed: ${e.message}`));
      if (out && out !== "null" && !/failed|"missing"/.test(out)) works.push(k); else works.push(`${k}: ${out?.slice(0, 80)}`);
    }
    expect(works).toEqual(["shares.open", "invoicePay.page", "subscriptions.page", "quotes.page", "proposals.page", "messages.leadPage", "calls.manage", "delivery.shared", "creative.sharedKit", "canvas.shared", "guests.intro"]);
  });

  for (const who of ["owner", "producer", "editor", "bookkeeper", "client", "vendor", "guest", "nobody"] as const) {
    test(`${who}: no function gives anything of it or changes anything of it`, async () => {
      const s = await setup(), { t, ids } = s, real = await links(s);
      net();
      const subs = { owner: ids.ownerSub, producer: ids.producerSub, editor: ids.editorSub, bookkeeper: ids.bookkeeperSub, client: ids.clientSub, vendor: (ids as unknown as { vendorSub: string }).vendorSub, guest: (ids as unknown as { guestSub: string }).guestSub };
      await pauseRow(s, ids.businessId);
      const as = who === "nobody" ? t : t.withIdentity({ subject: subs[who] });
      const before = await snapshot(s, ids.businessId), table = argsFor(ids);
      const recs = Object.entries(ids).filter(([k]) => !/Sub$|Token$/.test(k) && k !== "storageId" && k !== "businessId").map(([, v]) => String(v));
      const leaks: string[] = [];
      for (const f of publicFunctions()) for (const args of [table[f.key], real[f.key]]) {
        if (!args) continue;
        let out: unknown;
        try { out = await call(as, f.ref, args, ""); } catch { continue; }
        const json = JSON.stringify(out ?? null), hit = recs.find((id) => json.includes(id) && !(f.key === "switcher.mine" && (out as { places: Array<{ id: string }> }).places.some((x) => x.id === id))) ?? (!NAMES_IT.has(f.key) && f.key !== "users.me" && /Wrangler Productions/.test(json) ? "its name" : undefined);
        if (hit) leaks.push(`${f.key} returned ${hit}`);
      }
      expect(leaks).toEqual([]);
      const after = await snapshot(s, ids.businessId);
      expect(Object.keys(before).filter((k) => before[k] !== after[k])).toEqual([]);
      const me = await as.query(api.users.me, {});
      if (who === "owner" || who === "client" || who === "vendor" || who === "producer") {
        expect(me).toMatchObject({ role: null, allowed: false, team: null, paused: { name: "Wrangler Productions", papers: who === "client" || who === "vendor" } });
        await expect(as.query(api.library.overview, {})).rejects.toThrow(PAUSED); // the page is told why
      }
    });
  }

  test("a signed-in owner of another business gets nothing through its links either, and keeps working in their own", async () => {
    const s = await setup(), { t, ids } = s, real = await links(s);
    net();
    const b = await business(t, "Beta Films");
    await pauseRow(s, ids.businessId);
    const boss = t.withIdentity({ subject: b.bossSub });
    const got: string[] = [];
    for (const [k, args] of Object.entries(real)) { const f = publicFunctions().find((x) => x.key === k)!; const out = await call(boss, f.ref, args, "").catch(() => null); if (/Harbor|Wrangler Productions|"title":"V"/.test(JSON.stringify(out ?? null))) got.push(k); }
    expect(got).toEqual([]);
    expect(JSON.stringify(await boss.query(api.library.overview, {}))).toContain("Beta Films project");
    await boss.mutation(api.library.createProject, { name: "Still working" });
  });

  test("someone in two businesses can leave the paused one's page for the other, and come back to it", async () => {
    const s = await setup(), { t } = s;
    const [a, b] = [await business(t, "Alpha Films"), await business(t, "Beta Films")];
    const { ids, subs } = await person(t, "robin@reyes.example", [[a.biz, "owner"], [b.biz, "client"]]);
    await pauseRow(s, a.biz);
    const me = t.withIdentity({ subject: subs[0] });
    expect((await me.query(api.users.me, {})).paused).toMatchObject({ name: "Alpha Films", kind: "owner" });
    await expect(me.query(api.library.overview, {})).rejects.toThrow(PAUSED);
    await me.mutation(api.switcher.go, { to: ids[1] });
    expect(await me.query(api.users.me, {})).toMatchObject({ role: "client" });
    await me.query(api.inbox.mine, {});
    await me.mutation(api.switcher.go, { to: ids[0] });
    expect((await me.query(api.users.me, {})).paused).toBeTruthy();
  });

  test("someone whose business is paused still looks after their own login: devices, password, email, two-step; none of it touches the business", async () => {
    const s = await setup(), { t } = s;
    const a = await business(t, "Alpha Films"), { subs } = await person(t, "robin@reyes.example", [[a.biz, "owner"]], 3);
    await pauseRow(s, a.biz);
    const [me, phone] = subs.map((x) => t.withIdentity({ subject: x })), lines = () => t.run(async (ctx) => (await ctx.db.query("auditEvents").collect()).length), before = await lines();
    const st = await me.query(api.security.state, {});
    expect(st).toMatchObject({ email: "robin@reyes.example" });
    expect(await me.mutation(api.security.signOutDevice, { sessionId: subs[1].split("|")[1], place: "the page's own" } as never)).toEqual({ ok: true });
    expect((await phone.query(api.users.me, {}))?.role ?? null).toBeNull();
    await me.mutation(api.security.seenDevice, { deviceKey: "abcdefghijklmnopqrstuvwx", label: "Mac · Safari" });
    await me.mutation((await import("../convex/_generated/api")).internal.security.startEmailChangeCore, { newEmail: "robin@new.example" });
    expect((await me.query(api.security.state, {})).pending).toMatchObject({ newEmail: "robin@new.example" });
    await me.mutation(api.security.cancelEmailChange, {});
    expect((await me.query(api.security.state, {})).pending).toBeNull();
    expect(await me.query(api.twoStep.mine, {})).toMatchObject({ on: false });
    expect(await lines()).toBe(before);
    await expect(me.query(api.library.overview, {})).rejects.toThrow(PAUSED);
    // A sign-in that ended, or one handed over, still gets nothing.
    await expect(t.withIdentity({ subject: subs[1] }).query(api.security.state, {})).rejects.toThrow();
  });

  test("the doors outside the pages: the connector, the video register's feed, a signing link and a link's preview card", async () => {
    const s = await setup(), { t, ids } = s;
    net();
    const owner = t.withIdentity({ subject: ids.ownerSub });
    const key = (await owner.action(api.portalKeys.createKey, {})).key as string;
    const ask = () => t.fetch("/portal-mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "find_videos", arguments: {} } }) });
    expect((await ask()).status).toBe(200);
    await pauseRow(s, ids.businessId);
    const r = await ask();
    expect(r.status).toBe(403);
    expect(await r.text()).toContain("paused");
    await expect(owner.action(api.portalKeys.createKey, {})).rejects.toThrow(PAUSED);
    const card = await (await t.fetch("/og/s/tok", { method: "GET" })).text();
    expect(card).not.toContain("Wrangler Productions");
  });
});

describe("T4.4 and T4.6: its email", { timeout: 60_000 }, () => {
  test("nothing of its goes out while it's paused, whatever kind; its people's own sign-in codes do; another business's goes", async () => {
    const s = await setup(), { t, ids } = s, mails = net();
    const b = await business(t, "Beta Films");
    await pauseRow(s, ids.businessId);
    const go = (businessId: Id<"businesses">, tag: string, must = false) => sendEmail({ to: "maya@harbor.example", subject: tag, text: "x", tag, business: businessId, must }, { runMutation: (ref: never, args: never) => t.mutation(ref, args), runQuery: (ref: never, args: never) => t.query(ref, args) } as never);
    for (const tag of ["invoice", "receipt", "ws-copy", "ws-code", "share", "reminder"]) expect(await go(ids.businessId, tag)).toBe("paused");
    await expect(go(ids.businessId, "ws-code", true)).rejects.toThrow(PAUSED); // a send that must happen says why it didn't
    expect(mails).toEqual([]);
    expect(await go(ids.businessId, "code")).toBe("em_1");
    expect(await go(b.biz, "invoice")).toBe("em_1");
    expect(mails.map((m) => m.kind)).toEqual(["code", "invoice"]);
  });

  test("an email that came due while it was paused isn't sent late: the same reminder is already spoken for", async () => {
    const s = await setup(), { t, ids } = s, mails = net();
    const p = await pauseRow(s, ids.businessId);
    const m = { from: "x@x.example", subject: "Your invoice is due", text: "t", html: "h" };
    const go = () => deliverOnce({ runMutation: (ref: never, args: never) => t.mutation(ref, args), runQuery: (ref: never, args: never) => t.query(ref, args) } as never, "inv:1:due", "invoice_due", "maya@harbor.example", m, "x@x.example", ids.businessId);
    expect(await go()).toBe("paused");
    await t.run((ctx) => ctx.db.patch(p, { endedAt: Date.now() }));
    expect(await go()).toBe("already");
    expect(mails).toEqual([]);
  });

  test("every job that goes through the businesses runs with one paused, and sends nothing of its", async () => {
    const s = await setup(), { t, ids } = s, mails = net();
    await links(s);
    await t.run(async (ctx) => { // due today, and long overdue
      await ctx.db.patch(ids.invoiceId, { dueDate: "2020-01-01", billTo: { name: "A", email: "maya@harbor.example" } } as never);
      await ctx.db.patch(ids.fileRequestId, { due: "2020-01-02", remind: true } as never);
      await ctx.db.patch(ids.followUpId, { due: "2020-01-01" });
    });
    await pauseRow(s, ids.businessId);
    const jobs = readFileSync("convex/crons.ts", "utf8").match(/internal\.\w+\.\w+/g)!.map((j) => j.split(".").slice(1) as [string, string]);
    expect(jobs.length).toBeGreaterThan(20);
    const { internal } = await import("../convex/_generated/api");
    const before = await snapshot(s, ids.businessId);
    for (const [m, f] of jobs) { try { await call(t, (internal as never as Record<string, Record<string, unknown>>)[m][f], {}, ""); } catch { /* a job that needs a service that isn't here */ } }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await t.finishAllScheduledFunctions(vi.runAllTimers).catch(() => undefined);
    vi.useRealTimers();
    expect(mails).toEqual([]);
    const after = await snapshot(s, ids.businessId);
    // Old activity, bell items and expired exports are still tidied up while it's paused; nothing else of it moves.
    expect(Object.keys(before).filter((k) => before[k] !== after[k] && !["auditLog", "bellItems", "dataExports", "businessDeletions", "calls"].includes(k))).toEqual([]);
  });
});

describe("the admin's button", { timeout: 60_000 }, () => {
  test("only the platform admin; never the platform's own business; a reason is needed; T4.6 turned back on, it's all there", async () => {
    const s = await setup(), { t, ids } = s, a = await admin(s);
    net();
    const b = await business(t, "Beta Films"), boss = t.withIdentity({ subject: b.bossSub });
    for (const as of [t, boss, t.withIdentity({ subject: ids.ownerSub }), t.withIdentity({ subject: ids.producerSub })]) await expect(as.mutation(api.platform.pause, { businessId: b.biz, reason: "Because", hard: false })).rejects.toThrow(/Not allowed|Sign in first/);
    await expect(a.mutation(api.platform.pause, { businessId: b.biz, reason: " ", hard: false })).rejects.toThrow(/Say why/);
    await t.run((ctx) => ctx.db.patch(ids.businessId, { protected: true } as never));
    await expect(a.mutation(api.platform.pause, { businessId: ids.businessId, reason: "Because", hard: false })).rejects.toThrow(/can't be paused/);
    const before = await snapshot(s, b.biz);
    await a.mutation(api.platform.pause, { businessId: b.biz, reason: "Not paid", hard: false });
    await expect(boss.query(api.library.overview, {})).rejects.toThrow(PAUSED);
    await expect(boss.mutation(api.platform.unpause, { businessId: b.biz })).rejects.toThrow(/Not allowed|paused/);
    const row = (await a.query(api.platform.overview, {})).rows.find((r: { _id: string }) => r._id === b.biz);
    expect(row.paused).toMatchObject({ reason: "Not paid", hard: false });
    await a.mutation(api.platform.pause, { businessId: b.biz, reason: "Still not paid", hard: true }); // pressed again: the same pause, changed
    expect(await t.run(async (ctx) => (await ctx.db.query("businessPauses").collect()).length)).toBe(1);
    await a.mutation(api.platform.unpause, { businessId: b.biz });
    expect(JSON.stringify(await boss.query(api.library.overview, {}))).toContain("Beta Films project");
    expect(await snapshot(s, b.biz)).toEqual(before);
    expect((await boss.query(api.users.me, {})).role).toBe("owner");
  });
});

describe("what the review found (Dec 22)", { timeout: 60_000 }, () => {
  test("a Marketing packet's client link closes with it, and opens again after", async () => {
    const s = await setup(), { t } = s, b = await business(t, "Beta Films"), token = "pausedpackettoken0123456";
    await t.run((ctx) => ctx.db.insert("mktPackets", { businessId: b.biz, name: "Spring look", about: "", items: [], share: { token, on: true }, rev: 1, createdAt: 0, updatedAt: 0 }));
    const page = () => t.query(api.mktPackets.shared, { token }).then((x: unknown) => JSON.stringify(x), (e: Error) => e.message);
    expect(await page()).toContain("Spring look");
    const p = await pauseRow(s, b.biz);
    expect(await page()).not.toContain("Spring look");
    await t.run((ctx) => ctx.db.patch(p, { endedAt: 1 }));
    expect(await page()).toContain("Spring look");
  });
  test("a vendor whose own business is paused can still work for another one they name, and reaches nothing of the paused one", async () => {
    const s = await setup(), { t, ids } = s, mails = net();
    const b = await business(t, "Beta Films");
    const { subs } = await person(t, "jo@crew.example", [[ids.businessId, "vendor"], [b.biz, "vendor"]]);
    const jo = t.withIdentity({ subject: subs[0] });
    const { offer, gone } = await t.run(async (ctx) => {
      const mine = (await ctx.db.query("vendors").collect()).filter((x) => x.email === "jo@crew.example");
      const book = (businessId: Id<"businesses">, projectId: Id<"projects">) => ctx.db.insert("vendorBookings", { businessId, vendorId: mine.find((x) => x.businessId === businessId)!._id, projectId, role: "Grip", start: "2030-01-01", end: "2030-01-01", rate: { cents: 100, unit: "day" }, status: "offered", offeredAt: 1, createdBy: "B", createdAt: 0, updatedAt: 0 } as never);
      return { offer: await book(b.biz, b.project), gone: await book(ids.businessId, ids.projectId) };
    });
    await pauseRow(s, ids.businessId);
    // Naming none, or the paused one: refused, and told why.
    for (const args of [{}, { businessId: ids.businessId }]) await expect(jo.query(api.vendorPortal.home, args)).rejects.toThrow(PAUSED);
    // Naming the other one: its own work, and nothing of the paused one, whichever function.
    expect(JSON.stringify(await jo.query(api.vendorPortal.home, { businessId: b.biz }))).toContain("Beta Films project");
    await jo.mutation(api.vendorPortal.accept, { bookingId: offer, businessId: b.biz }).catch(() => jo.mutation(api.vendorPortal.accept, { bookingId: offer }));
    expect(await t.run(async (ctx) => (await ctx.db.get(offer as Id<"vendorBookings">))!.status)).toBe("accepted");
    await expect(jo.mutation(api.vendorPortal.accept, { bookingId: gone })).rejects.toThrow();
    // What they can name: the other one only. A call sheet it sent them opens, whichever business this device is in.
    expect((await jo.query(api.vendorPortal.businesses, {})).list.map((x: { name: string }) => x.name)).toEqual(["Beta Films"]);
    const sheet = await t.run(async (ctx) => {
      const k = (await ctx.db.get(offer as Id<"vendorBookings">))!;
      const shootId = await ctx.db.insert("shoots", { businessId: b.biz, projectId: b.project, date: "2030-01-01", call: "08:00", location: "Here", prepare: [], crew: [{ name: "Jo", role: "Grip", vendorId: k.vendorId, bookingId: k._id }], status: "scheduled", history: [], createdAt: 0, updatedAt: 0 } as never);
      return await ctx.db.insert("callSheets", { businessId: b.biz, shootId, projectId: b.project, how: "blank", status: "sent", sentAt: 1, sent: { title: "T", page: {}, fields: [], style: {}, at: 1, round: 0 }, recipients: [{ id: `crew:${k._id}`, kind: "crew", name: "Jo", email: "jo@crew.example", vendorId: k.vendorId, bookingId: k._id, on: true, sentAt: 1, addedAt: 1 }], history: [], createdAt: 0, updatedAt: 0 } as never) as Id<"callSheets">;
    });
    await jo.mutation(api.vendorPortal.openCallSheet, { callSheetId: sheet });
    expect(await t.run(async (ctx) => (await ctx.db.get(sheet))!.recipients[0].openedAt)).toBeTruthy();
    const before = await snapshot(s, ids.businessId), table = argsFor(ids), leaks: string[] = [];
    const recs = Object.entries(ids).filter(([k]) => !/Sub$|Token$/.test(k) && k !== "storageId" && k !== "businessId").map(([, v]) => String(v));
    for (const f of publicFunctions()) for (const args of [table[f.key], { ...table[f.key], businessId: b.biz }]) {
      let out: unknown;
      try { out = await call(jo, f.ref, args, ""); } catch { continue; }
      const json = JSON.stringify(out ?? null), hit = recs.find((id) => json.includes(id)) ?? (!NAMES_IT.has(f.key) && f.key !== "users.me" && /Wrangler Productions/.test(json) ? "its name" : undefined);
      if (hit) leaks.push(`${f.key} returned ${hit}`);
    }
    expect(leaks).toEqual([]);
    const after = await snapshot(s, ids.businessId);
    expect(Object.keys(before).filter((k) => before[k] !== after[k])).toEqual([]);
    void mails;
  });
  test("a call that names no business never lands in one of their others: a vendor in a paused one, who is also a client elsewhere", async () => {
    const s = await setup(), { t, ids } = s, b = await business(t, "Beta Films"), c = await business(t, "Gamma Films");
    net();
    const { subs } = await person(t, "jo@crew.example", [[ids.businessId, "vendor"], [b.biz, "vendor"], [c.biz, "client"]]), jo = t.withIdentity({ subject: subs[0] });
    await t.run(async (ctx) => {
      await ctx.db.insert("invoices", { businessId: c.biz, projectId: c.project, clientId: c.client, kind: "other", title: "T", number: "C-1", billTo: { name: "Jo", email: "jo@crew.example" }, lines: [], dueDate: "2030-01-01", status: "open", payToken: "paytokenC0123456789", sentAt: 1, totalCents: 100, amountPaidCents: 0, amountRemainingCents: 100, history: [], createdAt: 0, updatedAt: 0 } as never);
    });
    await pauseRow(s, ids.businessId);
    for (const f of [api.invoicePay.mine, api.subscriptions.mine]) expect(await jo.query(f, {}).catch((e: Error) => /paused/.test(e.message) ? [] : e)).toEqual([]);
    const own = new Set(["switcher.mine", "users.me", "accountDeletion.preview"]); // these say which places are theirs
    const words = /Gamma|C-1|paytokenC/, table = argsFor(ids), leaks: string[] = [];
    for (const f of publicFunctions()) { const out = await call(jo, f.ref, table[f.key], "").catch(() => null); if (!own.has(f.key) && words.test(JSON.stringify(out ?? null))) leaks.push(f.key); }
    expect(leaks).toEqual([]);
  });

  test("a deletion its owner asked for waits while it's paused; turned back on, they get the reminder and another week", async () => {
    const s = await setup(), { t } = s, a = await admin(s), mails = net(), DAY = 86_400_000;
    const { internal } = await import("../convex/_generated/api");
    const b = await business(t, "Beta Films");
    const deletionId = await t.run((ctx) => ctx.db.insert("businessDeletions", { businessId: b.biz, name: "Beta Films", ownerEmail: "boss@beta.example", requestedBy: "Boss", requestedAt: Date.now() - 31 * DAY, deleteAt: Date.now() - DAY, status: "scheduled", jobs: [] }));
    await a.mutation(api.platform.pause, { businessId: b.biz, reason: "Not paid", hard: false });
    expect((await a.query(api.platform.overview, {})).rows.find((r: { _id: string }) => r._id === b.biz).deleting).toBeTruthy();
    await t.action(internal.yourData.sendDeletionMail, { deletionId, reminder: true, asBusiness: b.biz });
    await t.action(internal.yourData.runDeletion, { deletionId, asBusiness: b.biz });
    expect(await t.run(async (ctx) => [(await ctx.db.get(b.biz))?.name, (await ctx.db.get(deletionId))!.status])).toEqual(["Beta Films", "scheduled"]);
    expect(mails).toEqual([]);
    await a.mutation(api.platform.unpause, { businessId: b.biz });
    const d = await t.run((ctx) => ctx.db.get(deletionId));
    expect(Math.round((d!.deleteAt - Date.now()) / DAY)).toBe(7);
    expect(d!.jobs).toHaveLength(1);
    await t.action(internal.yourData.sendDeletionMail, { deletionId, reminder: true, asBusiness: b.biz });
    expect(mails.map((m) => m.to)).toEqual(["boss@beta.example"]);
    await t.withIdentity({ subject: b.bossSub }).mutation(api.yourData.cancelDeletion, {}); // and can stop it
    expect(await t.run(async (ctx) => (await ctx.db.get(deletionId))!.status)).not.toBe("scheduled");
  });

  test("an invite to a paused business isn't offered until it's back; the bell and Channels say why they're shut", async () => {
    const s = await setup(), { t } = s;
    net();
    const [a, b] = [await business(t, "Alpha Films"), await business(t, "Beta Films")];
    const { subs } = await person(t, "robin@reyes.example", [[a.biz, "client"]]);
    await t.run((ctx) => ctx.db.insert("teamInvites", { businessId: b.biz, email: "robin@reyes.example", teamRole: "editor", tokenHash: "x", invitedBy: "B", createdAt: 1, sentAt: 1, expiresAt: Date.now() + 1e9 } as never));
    const me = t.withIdentity({ subject: subs[0] }), waiting = async () => JSON.stringify(await me.query(api.switcher.mine, {})).includes("Beta Films");
    expect(await waiting()).toBe(true);
    const p = await pauseRow(s, b.biz);
    expect(await waiting()).toBe(false);
    await t.run((ctx) => ctx.db.patch(p, { endedAt: 1 }));
    expect(await waiting()).toBe(true);
    await pauseRow(s, a.biz);
    await expect(me.query(api.channels.list, {})).rejects.toThrow(PAUSED);
    await pauseRow(s, b.biz);
    await expect(t.withIdentity({ subject: b.bossSub }).query(api.bell.feed, {})).rejects.toThrow(PAUSED);
  });
});

describe("T4.5 what a client or vendor of a paused business can still get", { timeout: 60_000 }, () => {
  async function papers() {
    const s = await setup(), { t } = s;
    const b = await business(t, "Beta Films");
    const cli = await person(t, "maya@harbor.example", [[b.biz, "client"]]), ven = await person(t, "jordan@ellis.example", [[b.biz, "vendor"]]), other = await person(t, "sam@else.example", [[b.biz, "vendor"]]);
    const made = await t.run(async (ctx) => {
      const file = await ctx.storage.store(new Blob(["pdf"]));
      const doc = async (number: number, title: string, emails: string[], status: "completed" | "sent") => {
        const d = await ctx.db.insert("wsDocuments", { businessId: b.biz, number, title, status, currentVersion: 1, sentVersion: 1, createdAt: 0, updatedAt: 0, ...(status === "completed" ? { completedAt: 5, final: { fileId: file, fileName: `${title}.pdf`, sha256: "0", bytes: 3, at: 5 } } : {}) } as never);
        for (const e of emails) await ctx.db.insert("wsSignings", { businessId: b.biz, documentId: d, versionNumber: 1, email: e, name: e, signerKey: "client", order: 1, token: `h${number}${e}`, status: status === "completed" ? "signed" : "sent" } as never);
        return d;
      };
      const agreement = await doc(1, "Agreement", ["maya@harbor.example"], "completed"), nda = await doc(2, "NDA", ["jordan@ellis.example"], "completed"), open = await doc(3, "Not finished", ["maya@harbor.example"], "sent");
      const inv = (n: string, status: "paid" | "open") => ctx.db.insert("invoices", { businessId: b.biz, projectId: b.project, clientId: b.client, kind: "other", title: "T", number: n, billTo: { name: "Maya", email: "maya@harbor.example" }, lines: [], dueDate: "2030-01-01", status, payToken: `paytoken${n}0123456789`, sentAt: 1, paidAt: status === "paid" ? 5 : undefined, totalCents: 100, amountPaidCents: status === "paid" ? 100 : 0, amountRemainingCents: 0, history: [], createdAt: 0, updatedAt: 0 } as never);
      await inv("B-0001", "paid"); await inv("B-0002", "open");
      return { agreement, nda, open };
    });
    return { ...s, b, made, maya: t.withIdentity({ subject: cli.subs[0] }), jordan: t.withIdentity({ subject: ven.subs[0] }), sam: t.withIdentity({ subject: other.subs[0] }), boss: t.withIdentity({ subject: b.bossSub }) };
  }

  test("their own signed papers and receipts, and nobody else's; staff get none", async () => {
    const w = await papers();
    expect(await w.maya.query(api.pausedPapers.mine, {})).toBeNull(); // not paused: the ordinary pages do this
    await pauseRow(w, w.b.biz);
    const m = await w.maya.query(api.pausedPapers.mine, {});
    expect(m.signed.map((d: { title: string }) => d.title)).toEqual(["Agreement"]);
    expect(m.receipts.map((r: { number: string }) => r.number)).toEqual(["B-0001"]);
    expect((await w.maya.query(api.pausedPapers.signedCopy, { documentId: w.made.agreement }))).toMatchObject({ fileName: "Agreement.pdf" });
    for (const documentId of [w.made.nda, w.made.open]) await expect(w.maya.query(api.pausedPapers.signedCopy, { documentId })).rejects.toThrow(/Not allowed/);
    const j = await w.jordan.query(api.pausedPapers.mine, {});
    expect([j.signed.map((d: { title: string }) => d.title), j.receipts]).toEqual([["NDA"], []]);
    expect((await w.sam.query(api.pausedPapers.mine, {})).signed).toEqual([]);
    for (const as of [w.boss, w.t]) { expect(await as.query(api.pausedPapers.mine, {})).toBeNull(); await expect(as.query(api.pausedPapers.signedCopy, { documentId: w.made.agreement })).rejects.toThrow(/Not allowed/); }
    expect((await w.boss.query(api.users.me, {})).paused.papers).toBe(false);
  });

  test("shut everyone out: not even those", async () => {
    const w = await papers();
    await pauseRow(w, w.b.biz, true);
    expect((await w.maya.query(api.users.me, {})).paused).toMatchObject({ papers: false });
    expect(await w.maya.query(api.pausedPapers.mine, {})).toBeNull();
    await expect(w.maya.query(api.pausedPapers.signedCopy, { documentId: w.made.agreement })).rejects.toThrow(/Not allowed/);
  });
});
