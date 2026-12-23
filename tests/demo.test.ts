// D212 (Heston, Dec 4): demo mode and demo links, on the demo deployment (DEMO_MODE=1, D218).
//   DM1 isolation: each side of demo copy 1 calls every public function with a real business's records (the access
//       matrix's business) and gets nothing of it, changes nothing of it, and sees nothing of copy 2; the real owner sees
//       nothing of either copy
//   DM3 links: make, welcome (first name only), sides and visits counted, Add 14 days, End now (signed out, copy cleared,
//       "ended"), day 14, a made-up token goes nowhere; /demo-admin needs the secret; the live portal has no demo
//   DM4 Start over: a fresh copy; the link and its logins keep working; the old copy is cleared; other copies untouched
//   DM5 a demo login is never the platform admin and reaches nothing once its link ends
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { argsFor, call, publicFunctions, setup } from "./matrix";
import { BUSINESS_TABLES } from "../convex/lib/tenancy";
import { DAY } from "../convex/lib/demo";

const api = anyApi;
const internal = anyApi;
const SECRET = "s".repeat(40);
vi.setConfig({ testTimeout: 60_000 });
beforeAll(() => {
  process.env.DEMO_MODE = "1";
  process.env.DEMO_ADMIN_SECRET = SECRET;
  process.env.SITE_URL = "https://demo.wranglerportal.com";
  process.env.SIGN_SITE_URL = "https://demo.wranglerportal.com/x"; // as demo.yml sets it
});
afterAll(() => { delete process.env.DEMO_MODE; delete process.env.DEMO_ADMIN_SECRET; delete process.env.SIGN_SITE_URL; });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

type T = Awaited<ReturnType<typeof setup>>["t"];
const settle = async (t: T) => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); await t.finishAllScheduledFunctions(vi.runAllTimers); vi.useRealTimers(); };

/** A link with its copy made, and a signed-in identity for each side. */
async function link(t: T, name = "Sam Ortega") {
  // The shared sample cut (the demo deploy uploads the real ones).
  await t.run(async (ctx) => {
    if (await ctx.db.query("demoAssets").first()) return;
    const storageId = await ctx.storage.store(new Blob([new Uint8Array(64)], { type: "video/mp4" }));
    await ctx.db.insert("demoAssets", { key: "a1", storageId, url: "https://demo-assets.example/a1.mp4", frames: 1440, fpsNum: 24, fpsDen: 1, width: 1280, height: 534, bytes: 64, createdAt: 0 });
  });
  const row = await t.mutation(internal.demo.adminCreate, { name, email: "sam@example.com", note: "met at the expo" });
  await settle(t);
  const token = row.link.split("/d/")[1] as string;
  const as = async (side: "owner" | "client" | "vendor") => {
    const r = await t.mutation(internal.demo.signInAs, { token, side });
    expect(r).toHaveProperty("userId");
    const sub = await t.run(async (ctx) => `${r.userId}|${await ctx.db.insert("authSessions", { userId: r.userId, expirationTime: Date.now() + 3_600_000 })}`);
    return t.withIdentity({ subject: sub });
  };
  const l = () => t.run(async (ctx) => (await ctx.db.query("demoLinks").collect()).find((x) => x.token === token)!);
  return { row, token, as, l };
}
const rowsOf = (t: T, biz: Id<"businesses"> | undefined, isDefault = false) => t.run(async (ctx) => {
  const out: Record<string, unknown[]> = {};
  for (const table of BUSINESS_TABLES) {
    const rows = (await ctx.db.query(table as never).collect()) as Array<{ businessId?: string }>;
    out[table] = rows.filter((r) => r.businessId === biz || (isDefault && r.businessId === undefined));
  }
  return out;
});
const count = (snap: Record<string, unknown[]>) => Object.values(snap).reduce((n, r) => n + r.length, 0);

describe("DM1 a demo copy reaches nothing else", () => {
  test("each side of copy 1 gets nothing of the real business or of copy 2, and changes nothing of either", async () => {
    const { t, ids } = await setup();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 })); // nothing external may be reached
    const real = await t.run(async (ctx) => (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "wrangler")).unique())?._id);
    const one = await link(t, "Sam Ortega"), two = await link(t, "Priya Shah");
    const twoBiz = (await two.l()).businessId!;
    const realBefore = await rowsOf(t, real, true), twoBefore = await rowsOf(t, twoBiz);
    expect(count(twoBefore)).toBeGreaterThan(5); // copy 2 has its sample
    const twoIds = Object.values(twoBefore).flat().map((r) => String((r as { _id: string })._id));
    const realIds = Object.entries(ids).filter(([k]) => !/Sub$/.test(k) && k !== "storageId").map(([, v]) => String(v));
    const table = argsFor(ids);
    const leaks: string[] = [];
    for (const side of ["owner", "client", "vendor"] as const) {
      const who = await one.as(side);
      for (const f of publicFunctions()) {
        if (f.key === "demo.startOver") continue; // DM4 (it replaces copy 1 itself, by design)
        let out: unknown;
        try { out = await call(who, f.ref, table[f.key], ""); } catch { continue; }
        const json = JSON.stringify(out ?? null);
        const hit = realIds.find((id) => json.includes(id)) ?? twoIds.find((id) => json.includes(id));
        if (hit) leaks.push(`${side}: ${f.key} returned ${hit}`);
      }
    }
    expect(leaks).toEqual([]);
    const changed = (a: Record<string, unknown[]>, b: Record<string, unknown[]>) => Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    expect(changed(realBefore, await rowsOf(t, real, true))).toEqual([]);
    expect(changed(twoBefore, await rowsOf(t, twoBiz))).toEqual([]);
    // The real owner sees nothing of either copy.
    const owner = t.withIdentity({ subject: ids.ownerSub });
    const oneIds = Object.values(await rowsOf(t, (await one.l()).businessId)).flat().map((r) => String((r as { _id: string })._id));
    for (const f of publicFunctions()) {
      let out: unknown;
      try { out = await call(owner, f.ref, table[f.key], ""); } catch { continue; }
      const json = JSON.stringify(out ?? null);
      const hit = [...oneIds, ...twoIds].find((id) => json.includes(id));
      if (hit) leaks.push(`real owner: ${f.key} returned ${hit}`);
    }
    expect(leaks).toEqual([]);
  }, 240_000);
});

describe("DM3 demo links", () => {
  test("make, welcome, sides and visits, Add 14 days, End now, a made-up token", async () => {
    const { t } = await setup();
    const one = await link(t);
    expect(one.row).toMatchObject({ name: "Sam Ortega", email: "sam@example.com", note: "met at the expo", ended: false, visits: 0, sides: [] });
    expect(one.row.link).toMatch(/^https:\/\/demo\.wranglerportal\.com\/d\/[A-Za-z0-9]{24}$/);
    expect(one.row.endsAt - one.row.createdAt).toBe(14 * DAY);
    expect(await t.query(api.demo.welcome, { token: one.token })).toEqual({ state: "open", name: "Sam" }); // first name only
    expect(await t.query(api.demo.welcome, { token: "madeupmadeupmadeupmadeup" })).toEqual({ state: "missing" });
    const owner = await one.as("owner");
    await one.as("client"); // same sitting: one visit
    expect(await owner.query(api.demo.me, {})).toMatchObject({ side: "owner", business: "Juniper & Ash Films", names: { owner: "Casey Morgan", client: "Maya Brooks", vendor: "Jordan Ellis" }, ended: false });
    let rows = await t.query(internal.demo.adminList, {});
    expect(rows[0]).toMatchObject({ visits: 1, sides: ["owner", "client"] });
    expect(rows[0].firstOpenedAt).toBeTruthy();
    // Add 14 days
    const ext = await t.mutation(internal.demo.adminExtend, { id: rows[0].id });
    expect(ext.endsAt - one.row.endsAt).toBeGreaterThanOrEqual(14 * DAY);
    // End now: signed out, the copy cleared, the logins gone; the link says it has ended
    const biz = (await one.l()).businessId!;
    const users = (await one.l()).users!;
    await t.run(async (ctx) => { await ctx.db.insert("myApps", { userId: users.owner, app: "mac", openedAt: 1 }); });
    const ended = await t.mutation(internal.demo.adminEnd, { id: rows[0].id });
    expect(ended).toMatchObject({ ended: true });
    await settle(t);
    expect(await t.query(api.demo.welcome, { token: one.token })).toEqual({ state: "ended" });
    expect(count(await rowsOf(t, biz))).toBe(0);
    expect(await t.run((ctx) => ctx.db.get(biz))).toBeNull();
    for (const u of Object.values(users)) expect(await t.run((ctx) => ctx.db.get(u as Id<"users">))).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("myApps").collect())).toEqual([]);
    expect(await owner.query(api.users.me, {})).toBeNull();
    expect(await t.mutation(internal.demo.signInAs, { token: one.token, side: "owner" })).toEqual({ error: "This demo has ended." });
    await expect(t.mutation(internal.demo.adminExtend, { id: rows[0].id })).rejects.toThrow(/has ended/);
    rows = await t.query(internal.demo.adminList, {});
    expect(rows[0]).toMatchObject({ ended: true, visits: 1, sides: ["owner", "client"] }); // the list keeps what happened
  });

  test("day 14: the daily job ends links that ran out, and only those", async () => {
    const { t } = await setup();
    const a = await link(t, "Sam"), b = await link(t, "Priya");
    const aId = (await a.l())._id;
    await t.run(async (ctx) => { await ctx.db.patch(aId, { endsAt: Date.now() - 1 }); });
    expect(await t.query(api.demo.welcome, { token: a.token })).toEqual({ state: "ended" }); // ended at once, before the job
    expect(await t.mutation(internal.demo.expire, {})).toBe(1);
    await settle(t);
    expect((await a.l()).endedAt).toBeTruthy();
    expect((await b.l()).endedAt).toBeUndefined();
    expect(await t.query(api.demo.welcome, { token: b.token })).toMatchObject({ state: "open" });
  });

  test("/demo-admin needs the secret; with it, it lists and makes links", async () => {
    const { t } = await setup();
    const post = (body: unknown, auth?: string) => t.fetch("/demo-admin", { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify(body) });
    expect((await post({ op: "list" })).status).toBe(401);
    expect((await post({ op: "list" }, "s".repeat(39) + "t")).status).toBe(401);
    const made = await (await post({ op: "create", name: "Leo Park" }, SECRET)).json();
    expect(made.link).toMatchObject({ name: "Leo Park", ended: false });
    expect((await (await post({ op: "list" }, SECRET)).json()).links).toHaveLength(1);
    expect(await (await post({ op: "create", name: "  " }, SECRET)).json()).toEqual({ error: "Say who it's for." });
  });

  test("the live portal has no demo: without DEMO_MODE nothing answers", async () => {
    const { t } = await setup();
    const one = await link(t);
    delete process.env.DEMO_MODE;
    try {
      expect(await t.query(api.demo.welcome, { token: one.token })).toEqual({ state: "missing" });
      expect(await t.query(internal.demo.checkLink, { token: one.token })).toEqual({ error: "This link doesn't go anywhere." });
      expect(await t.mutation(internal.demo.signInAs, { token: one.token, side: "owner" })).toEqual({ error: "This link doesn't go anywhere." });
      expect((await t.fetch("/demo-admin", { method: "POST", headers: { authorization: `Bearer ${SECRET}` }, body: "{}" })).status).toBe(404);
      expect(await t.mutation(internal.demo.expire, {})).toBe(0);
    } finally { process.env.DEMO_MODE = "1"; }
  });
});

describe("DM4 Start over", () => {
  test("a fresh copy; the link and its logins keep working; the old copy is cleared; other copies untouched", async () => {
    const { t } = await setup();
    const one = await link(t, "Sam"), two = await link(t, "Priya");
    const client = await one.as("client");
    const owner = await one.as("owner");
    const oldBiz = (await one.l()).businessId!;
    const projects = await owner.query(api.library.overview, {});
    const p = projects.projects[0];
    await owner.mutation(api.library.renameProject, { projectId: p._id, name: "Changed by Sam" });
    const twoBefore = await rowsOf(t, (await two.l()).businessId);
    await client.mutation(api.demo.startOver, {});
    await settle(t);
    const now = await one.l();
    expect(now.businessId).toBeTruthy();
    expect(now.businessId).not.toBe(oldBiz);
    expect(now.startOvers).toBe(1);
    expect(await t.run((ctx) => ctx.db.get(oldBiz))).toBeNull(); // cleared
    const fresh = await owner.query(api.library.overview, {});
    expect(fresh.projects.map((x: { name: string }) => x.name)).not.toContain("Changed by Sam");
    expect(fresh.projects.map((x: { name: string }) => x.name)).toContain(p.name);
    expect(await client.query(api.demo.me, {})).toMatchObject({ side: "client", ended: false });
    expect(JSON.stringify(await rowsOf(t, (await two.l()).businessId))).toBe(JSON.stringify(twoBefore));
  });
});

describe("DM5 a demo login", () => {
  test("is never the platform admin, asks for an invite without emailing, and reaches nothing once the link ends", async () => {
    const { t } = await setup();
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (u: string | URL | Request) => { sent.push(String(u instanceof Request ? u.url : u)); return new Response("{}", { status: 500 }); });
    const one = await link(t);
    const owner = await one.as("owner");
    expect(await owner.query(api.platform.me, {})).toEqual({ admin: false });
    await expect(owner.action(api.demoAdmin.list, {})).rejects.toThrow(/Not allowed/);
    await owner.mutation(api.demo.askInvite, {});
    expect((await t.query(internal.demo.adminList, {}))[0].askedInviteAt).toBeTruthy();
    expect(sent).toEqual([]);
    await t.mutation(internal.demo.adminEnd, { id: (await one.l())._id });
    await settle(t);
    expect(await owner.query(api.demo.me, {})).toBeNull();
    await expect(owner.mutation(api.demo.startOver, {})).rejects.toThrow(/Not allowed/);
    await expect(owner.query(api.library.overview, {})).rejects.toThrow(/Not allowed|Sign in/);
  });
});

describe("DM2 nothing leaves the demo", () => {
  test("every function as each side of a demo copy (with every record kind), then every job: no outside call is made", async () => {
    const { t, ids } = await setup();
    // The access matrix's business, made a demo copy: its owner, its client and its vendor are the copy's three logins.
    const user = (sub: string) => sub.split("|")[0] as Id<"users">;
    await t.run(async (ctx) => {
      const biz = (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "wrangler")).unique())!._id;
      const linkId = await ctx.db.insert("demoLinks", { token: "matrixmatrixmatrixmatrix", tag: "mtx", name: "Matrix", createdAt: Date.now(), endsAt: Date.now() + 14 * DAY, visits: 1, sides: [], businessId: biz,
        users: { owner: user(ids.ownerSub), client: user(ids.clientSub), vendor: user(ids.vendorSub) } });
      await ctx.db.patch(biz, { demo: { linkId } });
      // Its owner by membership (the demo deployment has no ALLOWED_EMAILS).
      const owner = (await ctx.db.get(user(ids.ownerSub)))!;
      // MT1: a record with no business is nobody's, so the matrix's records are made this copy's (as a demo copy's are).
      const { BUSINESS_TABLES } = await import("../convex/lib/tenancy");
      for (const table of BUSINESS_TABLES) for (const r of await ctx.db.query(table as never).collect() as Array<{ _id: never; businessId?: unknown }>) if (r.businessId === undefined) await ctx.db.patch(r._id, { businessId: biz } as never);
      await ctx.db.insert("memberships", { businessId: biz, email: owner.email!, userId: owner._id, role: "owner", createdAt: 0 });
    });
    const asOwner = t.withIdentity({ subject: ids.ownerSub });
    expect((await asOwner.query(api.users.me, {}))?.role).toBe("owner"); // the sweep really runs as the owner
    expect((await asOwner.query(api.library.overview, {})).projects.length).toBeGreaterThan(0);
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (u: string | URL | Request) => { calls.push(String(u instanceof Request ? u.url : u)); return new Response("{}", { status: 500 }); });
    const table = argsFor(ids);
    const hits: string[] = [];
    for (const [side, sub] of [["owner", ids.ownerSub], ["client", ids.clientSub], ["vendor", ids.vendorSub]] as const) {
      const who = t.withIdentity({ subject: sub });
      for (const f of publicFunctions()) {
        if (f.key === "demo.startOver") continue;
        const before = calls.length;
        try { await call(who, f.ref, table[f.key], ""); } catch { /* refused or failed: fine */ }
        try { await settle(t); } catch { /* a job that failed: fine, as long as it reached nothing */ }
        // Reading a public font for the doc builder sends nothing and is allowed (lib/demo.ts); everything else counts.
        const out = calls.slice(before).filter((u) => !/^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(u));
        if (out.length) hits.push(`${side}: ${f.key} → ${[...new Set(out.map((u) => { try { return new URL(u).host; } catch { return u; } }))].join(", ")}`);
      }
    }
    expect(hits).toEqual([]);
  }, 600_000);
});

describe("DM6 money in the demo, with no Stripe", () => {
  test("the owner sends an invoice (a demo number, a notice, no Stripe); Maya pretends to pay hers; both sides see it paid", async () => {
    const { t } = await setup();
    const sent: string[] = [];
    vi.stubGlobal("fetch", async (u: string | URL | Request) => { sent.push(String(u instanceof Request ? u.url : u)); return new Response("{}", { status: 500 }); });
    const one = await link(t);
    const owner = await one.as("owner"), client = await one.as("client");
    const biz = (await one.l()).businessId!;
    const invs = await t.run(async (ctx) => (await ctx.db.query("invoices").collect()).filter((i) => i.businessId === biz));
    expect(invs.map((i) => i.status).sort()).toEqual(["draft", "open", "open", "paid"]);
    // Send the draft to Leo at Fern & Field.
    const draft = invs.find((i) => i.status === "draft")!;
    const r = await owner.action(api.invoices.send, { invoiceId: draft._id });
    expect(r.number).toMatch(/^JNPRSH-\d{4}$/);
    await settle(t);
    const after = await t.run((ctx) => ctx.db.get(draft._id));
    expect(after).toMatchObject({ status: "open", number: r.number });
    const notes = await owner.query(api.demo.notices, { since: 0 });
    expect(notes.map((n: { text: string }) => n.text).join(" | ")).toMatch(new RegExp(`email “.*${r.number}.*” to Leo Park`));
    // Maya pays hers on her Pay page.
    const mine = invs.find((i) => i.status === "open" && i.billTo.name === "Maya Brooks")!;
    await client.action(api.demo.pretendPaid, { token: mine.payToken! });
    await settle(t);
    expect(await t.run((ctx) => ctx.db.get(mine._id))).toMatchObject({ status: "paid", amountRemainingCents: 0 });
    expect((await owner.query(api.demo.notices, { since: 0 })).some((n: { text: string; see: string | null }) => /Maya Brooks/.test(n.text))).toBe(true); // her receipt
    expect(sent.filter((u) => !/fonts\.(googleapis|gstatic)\.com/.test(u))).toEqual([]); // nothing reached Stripe, email or anyone
    // Off a demo copy, Pretend she paid does nothing.
    await expect(client.action(api.demo.pretendPaid, { token: "nosuchtokennosuchtoken" })).rejects.toThrow(/isn't here/);
  });
});

describe("DM8 the demo deployment never holds a key", () => {
  test("the demo deploy refuses a deployment holding any key on the list, and the list matches the code's", async () => {
    const { readFileSync } = await import("node:fs");
    const { DEMO_FORBIDDEN_ENV } = await import("../convex/lib/demo");
    const wf = readFileSync(".github/workflows/demo.yml", "utf8");
    const listed = (/FORBIDDEN="([^"]+)"/.exec(wf)?.[1] ?? "").split(/\s+/).filter(Boolean);
    expect([...listed].sort()).toEqual([...DEMO_FORBIDDEN_ENV].sort());
    expect(wf).toContain('[ -z "$bad" ] || { echo "Refused: the demo deployment holds keys it must never have');
    expect(wf).toContain('case "$CONVEX_DEPLOY_KEY" in prod:*) ;; *) echo "Refused');
    expect(wf).toContain("npx convex env set DEMO_MODE 1");
    expect(wf).toContain('npx convex env set SIGN_SITE_URL "https://demo.wranglerportal.com/x"'); // signing stays on the demo site
    expect(wf.indexOf("Refused: the demo deployment holds keys")).toBeLessThan(wf.indexOf("npx convex deploy")); // checked before anything deploys
    // Every key the backend reads that sends or reaches something outside is on the list.
    for (const k of ["RESEND_API_KEY", "STRIPE_PLATFORM_KEY", "BUNNY_STREAM_API_KEY", "DROPBOX_APP_SECRET", "ELEVENLABS_API_KEY", "ALLOWED_EMAILS"]) expect(DEMO_FORBIDDEN_ENV).toContain(k);
  });

  test("on the demo deployment, any outside call is refused before it leaves, with the visitor's line", async () => {
    const { installDemoFetchGuard } = await import("../convex/lib/demo");
    const reached: string[] = [];
    const g = globalThis as unknown as { fetch: typeof fetch; __demoGuard?: boolean };
    const before = g.fetch;
    g.fetch = (async (u: string) => { reached.push(String(u)); return new Response("{}"); }) as unknown as typeof fetch;
    delete g.__demoGuard;
    try {
      installDemoFetchGuard();
      await expect(fetch("https://api.stripe.com/v1/customers")).rejects.toThrow(/In your own portal, this would go to Stripe/);
      await expect(fetch("https://api.resend.com/emails")).rejects.toThrow(/go to email/);
      await expect(fetch("https://video.bunnycdn.com/library/1/videos")).rejects.toThrow(/video host/);
      await fetch("https://fonts.googleapis.com/css2?family=Inter"); // a public font: read only
      expect(reached).toEqual(["https://fonts.googleapis.com/css2?family=Inter"]);
    } finally { g.fetch = before; delete g.__demoGuard; }
  });
});

describe("DM9 the sample's contracts, brief and vendor invoice", () => {
  test("a copy holds its own signed agreement (stamped copy made by Sign), a change order out to Maya, an unread brief and an invoice to approve", async () => {
    const { t } = await setup();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const one = await link(t);
    const biz = (await one.l()).businessId!;
    const docs = await t.run(async (ctx) => (await ctx.db.query("wsDocuments").collect()).filter((d) => d.businessId === biz));
    expect(docs.map((d) => [d.number, d.status]).sort()).toEqual([[11, "completed"], [12, "sent"]]);
    const signed = docs.find((d) => d.number === 11)!;
    expect(signed.final?.fileId).toBeTruthy(); // Sign's own finish step made the stamped copy
    const { verifyChain } = await import("../convex/lib/wsAudit");
    for (const d of docs) {
      const evs = await t.run((ctx) => ctx.db.query("wsEvents").withIndex("by_document", (q) => q.eq("documentId", d._id)).collect());
      expect(await verifyChain(evs)).toMatchObject({ ok: true });
    }
    // Maya: one to sign (on the demo site, under the demo bar), one signed with its copy.
    const maya = await one.as("client");
    const mine = await maya.query(api.documents.mine, {});
    expect(mine.toSign).toHaveLength(1);
    expect(mine.toSign[0].signUrl).toMatch(/^https:\/\/demo\.wranglerportal\.com\/x\/[A-Za-z0-9]{24}$/);
    expect(mine.signed.map((s: { hasCopy: boolean }) => s.hasCopy)).toEqual([true]);
    // Jordan: the edit brief, unread; Riley's invoice waits for Casey.
    const jordan = await one.as("vendor");
    const briefs = await jordan.query(api.vendorPortal.briefings, { businessId: biz });
    expect(JSON.stringify(briefs)).toContain("Edit brief");
    expect(await t.run(async (ctx) => (await ctx.db.query("vendorInvoices").collect()).filter((x) => x.businessId === biz).map((x) => x.status))).toEqual(["sent"]);
    // The builder and the owner's signature are Juniper & Ash's, never the real business's.
    const casey = await one.as("owner");
    expect(JSON.stringify(await casey.query(api.builder.getProfile, {}))).toContain("Juniper & Ash Films LLC");
  });

  test("Maya signs the change order through Sign's own steps; the code shows in the demo bar, and the draft invoice is the stand-in's", async () => {
    const { t } = await setup();
    const reached: string[] = [];
    vi.stubGlobal("fetch", async (u: string) => { reached.push(String(u)); return new Response("{}", { status: 500 }); });
    {
      const one = await link(t);
      const biz = (await one.l()).businessId!;
      const maya = await one.as("client");
      const token = (await maya.query(api.documents.mine, {})).toSign[0].signUrl.split("/x/")[1] as string;
      const call = async (op: string, body: Record<string, unknown>) => {
        const r = await t.fetch(`/ws/${op}`, { method: "POST", headers: { "content-type": "application/json", "user-agent": "demo test", origin: "https://demo.wranglerportal.com" }, body: JSON.stringify({ token, ...body }) });
        return { status: r.status, cors: r.headers.get("access-control-allow-origin"), body: (await r.json()) as Record<string, any> };
      };
      expect((await call("open", {})).cors).toBe("https://demo.wranglerportal.com");
      expect((await call("code", {})).body).toMatchObject({ sent: true });
      const code = await t.run(async (ctx) => (await ctx.db.query("demoNotices").collect()).filter((n) => n.businessId === biz).map((n) => /the code (\d{6})/.exec(n.text)?.[1]).find(Boolean));
      expect(code).toMatch(/^\d{6}$/);
      const session = (await call("verify", { code })).body.session as string;
      expect(session).toBeTruthy();
      expect((await call("consent", { session, agreed: true })).body.ok).toBe(true);
      await call("viewed", { session, page: 0 });
      const png = (await import("../convex/lib/demoDocs")).scribblePng(5);
      const b64 = Buffer.from(png).toString("base64");
      expect((await call("adopt", { session, name: "Maya Brooks", method: "drawn", signature: b64, initials: b64 })).status).toBe(200);
      expect((await call("sign", { session, agreed: true })).body).toMatchObject({ ok: true, complete: true });
      await settle(t);
      const d = await t.run(async (ctx) => (await ctx.db.query("wsDocuments").collect()).find((x) => x.businessId === biz && x.number === 12)!);
      expect(d.status).toBe("completed");
      expect(d.final?.fileId).toBeTruthy();
      expect(d.invoice).toMatchObject({ status: "created", amountCents: 25_000 });
      const inv = await t.run(async (ctx) => (await ctx.db.query("invoices").collect()).filter((x) => x.businessId === biz && x.totalCents === 25_000));
      expect(inv).toHaveLength(1);
      expect(inv[0].status).toBe("draft");
      expect(reached.filter((u) => !/fonts\.(googleapis|gstatic)\.com/.test(u))).toEqual([]); // nothing left the demo
    }
  });

  test("nothing in a copy names the real business or its owner", async () => {
    const { t } = await setup();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const one = await link(t);
    const biz = (await one.l()).businessId!;
    // Sign's own key for "the owner signs" is the constant "heston" (OWNER_KEY): never shown, so it's left out here.
    const json = (JSON.stringify(await rowsOf(t, biz)) + JSON.stringify(await t.run((ctx) => ctx.db.get(biz)))).replaceAll('"heston"', '"OWNER_KEY"');
    for (const bad of [/Heston/i, /Wrangler Productions/i, /Hill Creative/i, /wranglerproductions\.com/i, /Oklahoma/i]) expect(json).not.toMatch(bad);
  });
});

describe("DM10 the independent review's fixes", () => {
  test("H1: DEMO_MODE beside any live key is not the demo: sending and Stripe refuse loudly, the demo sign-in and admin stay shut", async () => {
    const { isDemoDeployment, demoConflict } = await import("../convex/lib/demo");
    const { sendEmail } = await import("../convex/lib/email");
    const { stripeCall } = await import("../convex/lib/stripeApi");
    expect(isDemoDeployment()).toBe(true);
    for (const key of ["RESEND_API_KEY", "ALLOWED_EMAILS", "STRIPE_PLATFORM_KEY"]) {
      process.env[key] = "live-value";
      try {
        expect(isDemoDeployment()).toBe(false);
        expect(demoConflict()).toBe(true);
        await expect(sendEmail({ to: "someone@example.com", subject: "Hi", text: "Hi" })).rejects.toThrow(/Refused: DEMO_MODE is set on a deployment that holds live keys/);
        await expect(stripeCall("POST", "customers", {})).rejects.toThrow(/Refused: DEMO_MODE/);
        const { t } = await setup();
        expect(await t.query(api.demo.welcome, { token: "madeupmadeupmadeupmadeup" })).toEqual({ state: "missing" });
        const r = await t.fetch("/demo-admin", { method: "POST", headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" }, body: JSON.stringify({ op: "list" }) });
        expect(r.status).toBe(404);
      } finally { delete process.env[key]; }
    }
    expect(isDemoDeployment()).toBe(true);
  });

  test("M2: the demo deploy only runs against the pinned demo deployment, stops on an unreadable settings list, allows only its own settings; live refuses DEMO_MODE", async () => {
    const { readFileSync } = await import("node:fs");
    const wf = readFileSync(".github/workflows/demo.yml", "utf8");
    expect(wf).toContain("set -euo pipefail");
    expect(wf).toContain("DEMO_DEPLOYMENT: ${{ vars.DEMO_CONVEX_DEPLOYMENT }}");
    expect(wf).toContain('[ "$name" = "$DEMO_DEPLOYMENT" ] || { echo "Refused');
    expect(wf).toContain('list="$(npx convex env list --names-only)" || { echo "Refused');
    expect(wf).not.toContain("env list 2>/dev/null");
    expect(/ALLOWED="([^"]+)"/.exec(wf)?.[1].split(" ").sort()).toEqual(["DEMO_ADMIN_SECRET", "DEMO_MODE", "JWKS", "JWT_PRIVATE_KEY", "SIGN_SITE_URL", "SITE_URL"]);
    expect(wf.indexOf("Refused: the demo deployment holds settings it shouldn't")).toBeLessThan(wf.indexOf("npx convex env set DEMO_MODE 1"));
    const live = readFileSync(".github/workflows/deploy.yml", "utf8");
    expect(live).toContain('case " $before " in *" DEMO_MODE "*)');
    expect(live.indexOf('*" DEMO_MODE "*')).toBeLessThan(live.indexOf("npx convex deploy"));
  });

  test("M3 and M4: no phone alerts, W-9s or tax numbers in a demo copy", async () => {
    const { t } = await setup();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const one = await link(t);
    const biz = (await one.l()).businessId!;
    const owner = await one.as("owner"), vendor = await one.as("vendor");
    await expect(owner.mutation(api.bell.subscribe, { endpoint: "https://attacker.example/push/abcdef", p256dh: "x".repeat(80), auth: "y".repeat(20), label: "My phone" })).rejects.toThrow(/Phone alerts are off in the demo/);
    await expect(owner.action(api.push.ensureKey, {})).rejects.toThrow(/Phone alerts are off in the demo/);
    expect(await t.action(internal.push.send, { userId: (await one.l()).users!.owner, head: "h", body: "b", url: "/", tag: "x" })).toBe(0);
    await expect(vendor.mutation(api.vendorPortal.w9UploadUrl, { businessId: biz })).rejects.toThrow(/doesn't take W-9s/);
    const sid = await t.run((ctx) => ctx.storage.store(new Blob([new Uint8Array(10)], { type: "application/pdf" })));
    await expect(vendor.mutation(api.vendorPortal.setW9, { businessId: biz, storageId: sid, name: "W-9.pdf" })).rejects.toThrow(/doesn't take W-9s/);
    await expect(owner.action(api.taxId.set, { ein: "12-3456789" })).rejects.toThrow(/doesn't keep tax numbers/);
    expect(await t.run(async (ctx) => (await ctx.db.query("pushSubs").collect()).length)).toBe(0);
  });

  test("L5, L6, L7: tags are unique and long; Start over is limited; ended links end in batches by the hour", async () => {
    const { t } = await setup();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const a = await link(t, "A"), b = await link(t, "B");
    const [la, lb] = [await a.l(), await b.l()];
    expect(la.tag).toMatch(/^[a-z2-9]{10}$/);
    expect(la.tag).not.toBe(lb.tag);
    // Start over: five in an hour, then "try again later"
    const client = await a.as("client");
    for (let i = 0; i < 5; i++) { await client.mutation(api.demo.startOver, {}); await settle(t); }
    await expect(client.mutation(api.demo.startOver, {})).rejects.toThrow(/started over a few times in the last hour/);
    // Seven links past their days: the hourly job ends them all, a few per run
    const more = [];
    for (let i = 0; i < 7; i++) more.push(await link(t, `P${i}`));
    await t.run(async (ctx) => { for (const l of await ctx.db.query("demoLinks").collect()) await ctx.db.patch(l._id, { endsAt: Date.now() - 1000 }); });
    await t.mutation(internal.demo.expire, {});
    await settle(t);
    const links = await t.run((ctx) => ctx.db.query("demoLinks").collect());
    expect(links.every((l) => l.endedAt && !l.businessId && !l.users)).toBe(true);
  });

  test("L9: the demo deployment's catch-all business has no real name (MT1: there's no catch-all business at all)", async () => {
    const mod = await import("../convex/lib/business");
    expect("ensureDefaultBusiness" in mod || "defaultBusiness" in mod).toBe(false);
    const { convexTest } = await import("convex-test");
    const schema = (await import("../convex/schema")).default;
    const t = convexTest(schema, import.meta.glob("../convex/**/*.ts"));
    expect(await t.run(async (ctx) => (await ctx.db.query("businesses").collect()).length)).toBe(0);
  });
});

describe("DM11 the re-review's fixes", () => {
  test("a login keeps only its newest sessions, so ending a link stays small", async () => {
    const { t } = await setup();
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 500 }));
    const one = await link(t);
    for (let i = 0; i < 25; i++) await one.as("owner");
    const owner = (await one.l()).users!.owner;
    const n = await t.run(async (ctx) => (await ctx.db.query("authSessions").withIndex("userId", (q) => q.eq("userId", owner)).collect()).length);
    expect(n).toBeLessThanOrEqual(11); // ten kept, plus the one the last sign-in made
  });

  test("the workflows read setting names only, and a failing setting stops the demo deploy", async () => {
    const { readFileSync } = await import("node:fs");
    const wf = readFileSync(".github/workflows/demo.yml", "utf8"), live = readFileSync(".github/workflows/deploy.yml", "utf8");
    for (const f of [wf, live]) expect(f.match(/npx convex env list(?! --names-only)/g) ?? []).toEqual([]);
    expect(wf).not.toMatch(/convex env set [^\n]*&& /);
    expect(live).toContain('before="$(npx convex env list --names-only)" || {');
  });
});

// Dec 16: the demo's client had no shared cut (the sample made no shares), so every "Review" button was empty. The sample now
// shares the Spring launch project with Maya and puts the cut-ready item in her Inbox, pointing at that share.
describe("DM12 the demo client has a cut to review", () => {
  test("Maya sees the hero film on her shares, her Inbox link opens that share, and it is cleared with the copy", async () => {
    const { t } = await setup();
    const one = await link(t);
    const client = await one.as("client");
    const biz = (await one.l()).businessId!;
    const shares = await client.query(api.shares.mine, {});
    expect(shares).toHaveLength(1);
    expect(JSON.stringify(shares)).toContain("Spring launch");
    const item = await t.run(async (ctx) => (await ctx.db.query("inboxItems").collect()).find((i) => i.businessId === biz && i.kind === "cut_ready")!);
    const share = await t.run(async (ctx) => (await ctx.db.query("shares").collect()).find((s) => s.businessId === biz)!);
    expect(share).toMatchObject({ kind: "project", who: "invited", access: "comment", downloads: false, emailNewVersions: false });
    expect(item.link).toMatch(new RegExp(`^/s/${share.token}/v/[a-z0-9]+\\?version=2$`));
    expect(item.email).toBe(await t.run(async (ctx) => (await ctx.db.query("shareMembers").collect()).find((m) => m.businessId === biz)!.email));
    // another demo copy's client does not see this copy's share
    const two = await link(t, "Priya Shah");
    expect(await (await two.as("client")).query(api.shares.mine, {})).toHaveLength(1); // its own, not copy 1's
    expect((await two.l()).businessId).not.toBe(biz);
    // End now clears the share and its member with the copy
    const rows = await t.mutation(internal.demo.adminEnd, { id: (await t.query(internal.demo.adminList, {})).find((r: { name: string }) => r.name === "Sam Ortega")!.id });
    expect(rows).toMatchObject({ ended: true });
    await settle(t);
    expect(await t.run(async (ctx) => (await ctx.db.query("shares").collect()).filter((s) => s.businessId === biz).length)).toBe(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("shareMembers").collect()).filter((m) => m.businessId === biz).length)).toBe(0);
  });
});
