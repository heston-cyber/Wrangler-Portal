// MT3 (Heston, Dec 22: "Approved, all recommendations"): one login, many businesses. T3.1 one login with four roles in four
// businesses; T3.2 someone in two businesses gets nothing of the one they're not in; T3.3 a save from a page of another
// business is refused; T3.5 invites wait for a yes (and can be declined, sent again, left); T3.7 "new" counts, and each
// device keeps its own place. The website's own switching is checked in the browser.
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { anyApi, makeFunctionReference } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { argsFor, call, modules, publicFunctions, setup } from "./matrix";
import { business, person, type Biz, type Role } from "./helpers/places";
import { liveTeamInvite, syncClientMemberships } from "../convex/lib/business";
import { NO_PLACE } from "../src/lib/place";
import { BUSINESS_TABLES } from "../convex/lib/tenancy";

const api = anyApi;
beforeAll(() => {
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.CONVEX_SITE_URL = "https://x.convex.site";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const stubMail = (to: string[] = []) => { vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { if (String(url) === "https://api.resend.com/emails") { to.push(JSON.parse(String(init?.body)).to[0]); return new Response(JSON.stringify({ id: "em" })); } return new Response("{}", { status: 500 }); })); return to; };

const names = (o: { projects?: Array<{ name: string }> } | null) => (o?.projects ?? []).map((p) => p.name);
const MOVED = /another business now/;

describe("MT3: one login, many businesses", { timeout: 60_000 }, () => {
  test("T3.1 one login owns a business, works on a second's team, and is a client and a vendor of others: each place shows only itself", async () => {
    const { t } = await setup();
    const [a, b, c, d] = [await business(t, "Alpha Films"), await business(t, "Beta Films"), await business(t, "Gamma Films"), await business(t, "Delta Films")];
    const { ids, subs } = await person(t, "robin@reyes.example", [[a.biz, "owner"], [b.biz, "team"], [c.biz, "client"], [d.biz, "vendor"]]);
    const me = t.withIdentity({ subject: subs[0] });
    const sw = await me.query(api.switcher.mine, {});
    expect(sw.places.map((p: { name: string; role: string; here: boolean }) => [p.name, p.role, p.here])).toEqual([["Alpha Films", "Owner", true], ["Beta Films", "Producer", false], ["Gamma Films", "Client", false], ["Delta Films", "Vendor", false]]);
    // The owner of Alpha.
    expect(names(await me.query(api.library.overview, {}))).toEqual(["Alpha Films project"]);
    // Beta's producer: its projects, not its owner's pages.
    await me.mutation(api.switcher.go, { to: ids[1] });
    expect(names(await me.query(api.library.overview, {}))).toEqual(["Beta Films project"]);
    await expect(me.query(api.team.page, {})).rejects.toThrow(/Not allowed/);
    await expect(me.query(api.auditLog.list, {})).rejects.toThrow(/Not allowed/);
    // Gamma's client: no owner's or team's page at all.
    await me.mutation(api.switcher.go, { to: ids[2] });
    expect((await me.query(api.users.me, {})).role).toBe("client");
    await expect(me.query(api.library.overview, {})).rejects.toThrow(/Not allowed/);
    await expect(me.query(api.vendorPortal.home, {})).rejects.toThrow(/Not allowed/);
    await me.query(api.inbox.mine, {});
    // Delta's vendor.
    await me.mutation(api.switcher.go, { to: ids[3] });
    expect(JSON.stringify(await me.query(api.vendorPortal.home, {}))).not.toMatch(/Alpha|Beta|Gamma/);
    await expect(me.query(api.inbox.mine, {})).rejects.toThrow(/Not allowed/);
    // A link that names a business goes there too; a business they aren't in, or another person's place, goes nowhere.
    expect(await me.mutation(api.switcher.go, { to: a.biz })).toMatchObject({ here: ids[0], kind: "owner" });
    const other = await person(t, "sasha@else.example", [[b.biz, "client"]]);
    for (const to of [other.ids[0], (await business(t, "Omega Films")).biz, "nope"]) await expect(me.mutation(api.switcher.go, { to })).rejects.toThrow(/isn't on your login/);
    // What they make belongs to the business they're in.
    await me.mutation(api.switcher.go, { to: ids[1] });
    const p = await me.mutation(api.library.createProject, { name: "Made in Beta" });
    expect((await t.run((ctx) => ctx.db.get(p as Id<"projects">)))!.businessId).toBe(b.biz);
  });

  test.each(["owner", "team", "client", "vendor"] as const)("T3.2 in two businesses at once, %s of the other one: from this one, no function gives or changes anything of it", async (inA) => {
    for (const inB of ["owner", "team", "client", "vendor"] as const) {
      const { t, ids } = await setup();
      stubMail();
      const a = ids.businessId;
      // The matrix's records are A's; the person is in A as well as in B, and is on B now.
      const b = await business(t, "Beta Films");
      const { ids: places, subs } = await person(t, "robin@reyes.example", [[a, inA], [b.biz, inB]]);
      await t.run(async (ctx) => { for (const table of BUSINESS_TABLES) for (const r of await ctx.db.query(table as never).collect() as Array<{ _id: never; businessId?: Biz }>) if (!r.businessId) await ctx.db.patch(r._id, { businessId: a } as never); });
      const me = t.withIdentity({ subject: subs[0] });
      await me.mutation(api.switcher.go, { to: places[1] });
      const rows = () => t.run(async (ctx) => {
        const m = new Map<string, string>();
        for (const table of BUSINESS_TABLES) for (const r of await ctx.db.query(table as never).collect() as Array<{ _id: string; businessId?: Biz }>) if (r.businessId === a) m.set(`${table}:${r._id}`, JSON.stringify(r));
        return [...m];
      }).then((m) => new Map(m));
      const before = await rows();
      const aIds = [...Object.entries(ids).filter(([k]) => !/Sub$/.test(k) && k !== "storageId").map(([, v]) => String(v))];
      const table = argsFor(ids), leaks: string[] = [];
      for (const f of publicFunctions()) {
        if (/^(switcher|accountDeletion|yourData)\./.test(f.key)) continue; // the switcher lists their businesses; deleting has its own tests
        let out: unknown;
        try { out = await call(me, f.ref, table[f.key], ""); } catch { continue; }
        // A vendor of both: the vendor side lists the businesses they work for, by name (the "Working for" list, since Phase 6).
        const named = inA === "vendor" && inB === "vendor" && ["vendorPortal.businesses", "vendorOnboard.state"].includes(f.key);
        const json = JSON.stringify(out ?? null), hit = aIds.find((id) => json.includes(id) && !(named && id === a));
        if (hit) leaks.push(`${inA} of A, on B as its ${inB}: ${f.key} returned A's ${hit}`);
        if (f.key === "users.switchSide") await me.mutation(api.switcher.go, { to: places[1] });
      }
      expect(leaks).toEqual([]);
      const after = await rows();
      // A vendor of both also keeps their own record with each: every such call names the business it's for.
      const own = (k: string) => inA === "vendor" && inB === "vendor" && k.startsWith("vendors:") && (JSON.parse(before.get(k)!) as { email?: string }).email === "robin@reyes.example";
      expect([...before.keys()].filter((k) => before.get(k) !== after.get(k) && !own(k)).map((k) => `${inA}/${inB} ${k}`)).toEqual([]);
      const ownNew = (k: string) => inA === "vendor" && inB === "vendor" && k.startsWith("emailPrefs:") && (JSON.parse(after.get(k)!) as { email?: string }).email === "robin@reyes.example"; // (their alert switches with each)
      expect([...after.keys()].filter((k) => !before.has(k) && !ownNew(k)).map((k) => `${inA}/${inB} new ${k}`)).toEqual([]);
    }
  });

  test("T3.3 a save or an action sent by a page of another business is refused, and changes nothing", async () => {
    const { t } = await setup();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const { ids, subs } = await person(t, "robin@reyes.example", [[a.biz, "owner"], [b.biz, "owner"]]);
    const me = t.withIdentity({ subject: subs[0] });
    await me.mutation(api.library.createProject, { name: "Fine", place: ids[0] });
    await me.mutation(api.switcher.go, { to: ids[1] }); // in another tab
    const count = () => t.run(async (ctx) => (await ctx.db.query("projects").collect()).length);
    const n = await count();
    await expect(me.mutation(api.library.createProject, { name: "Wrong place", place: ids[0] })).rejects.toThrow(MOVED);
    await expect(me.mutation(api.library.createProject, { name: "Wrong place", place: "nope" })).rejects.toThrow(MOVED);
    await expect(me.action(api.portalKeys.createKey, { place: ids[0] })).rejects.toThrow(MOVED);
    expect(await count()).toBe(n);
    expect(await t.run(async (ctx) => (await ctx.db.query("portalKeys").collect()).filter((k) => k.businessId === a.biz || k.businessId === b.biz).length)).toBe(0);
    // From the page that's right, both go through, to the business it shows.
    await me.action(api.portalKeys.createKey, { place: ids[1] });
    expect(await t.run(async (ctx) => (await ctx.db.query("portalKeys").collect()).filter((k) => k.businessId === b.biz).length)).toBe(1);
  });

  test("T3.3 an action works the same with the page's place as without it: what it runs takes the business it's given", async () => {
    const { t, ids } = await setup();
    stubMail();
    await t.run(async (ctx) => { for (const table of BUSINESS_TABLES) for (const r of await ctx.db.query(table as never).collect() as Array<{ _id: never; businessId?: Biz }>) if (!r.businessId) await ctx.db.patch(r._id, { businessId: ids.businessId } as never); });
    const b = await business(t, "Beta Films");
    const { ids: places, subs } = await person(t, "robin@reyes.example", [[ids.businessId, "owner"], [b.biz, "owner"]]);
    const me = t.withIdentity({ subject: subs[0] });
    const table: Record<string, unknown> = { ...argsFor(ids), "wpBilling.choose": { kind: "multi", every: "month" }, "wpBilling.manage": { what: "card" } }, wrong: string[] = [];
    let ran = 0;
    for (const [path, load] of Object.entries(modules)) {
      const file = path.replace("../convex/", "").replace(/\.ts$/, "");
      if (file.includes("_generated") || file.includes(".test") || file === "auth") continue;
      for (const [name, f] of Object.entries((await load()) as Record<string, { isPublic?: boolean; isAction?: boolean }>)) {
        const key = `${file.replace(/\//g, ".")}.${name}`;
        if (!f?.isPublic || !f.isAction || NO_PLACE.has(key)) continue;
        ran++;
        try { await me.action(makeFunctionReference<"action">(`${file}:${name}`), { ...(table[key] ?? {}), place: places[0] } as never); }
        catch (e) { if (/asBusiness|Validator error|Unexpected field|Already acting/.test(String(e))) wrong.push(`${key}: ${String(e).slice(0, 160)}`); }
      }
    }
    expect(ran).toBeGreaterThan(30);
    expect(wrong).toEqual([]);
  });

  test("T3.3 every public save and action takes the page's place; the few that don't are about the person, not a business", async () => {
    const without: string[] = [];
    for (const [path, load] of Object.entries(modules)) {
      const file = path.replace("../convex/", "").replace(/\.ts$/, "");
      if (file.includes("_generated") || file.includes(".test")) continue;
      for (const [name, f] of Object.entries((await load()) as Record<string, { isPublic?: boolean; isMutation?: boolean; isAction?: boolean; exportArgs?: () => string }>)) {
        if (!f?.isPublic || !(f.isMutation || f.isAction)) continue;
        const args = JSON.parse(f.exportArgs!()) as { type: string; value?: Record<string, unknown> };
        if (args.type !== "object" || !("place" in (args.value ?? {}))) without.push(`${file}.${name}`);
      }
    }
    // The website leaves `place` off exactly these (src/lib/place.ts), so a new one has to be put there on purpose.
    expect(without.filter((k) => !k.startsWith("auth.")).sort()).toEqual([...NO_PLACE].sort());
  });

  test("T3.5 an invite waits for a yes: nothing opens before it, only the person invited can answer, no is remembered until it's sent again", async () => {
    const { t } = await setup();
    const sentTo = stubMail();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films"), c = await business(t, "Gamma Films");
    const { ids, subs } = await person(t, "robin@reyes.example", [[a.biz, "owner"]], 2);
    const [me, phone] = subs.map((s) => t.withIdentity({ subject: s }));
    const beta = t.withIdentity({ subject: b.bossSub }), gamma = t.withIdentity({ subject: c.bossSub });
    await beta.mutation(api.team.invite, { email: "Robin@Reyes.example", role: "producer" });
    await gamma.mutation(api.clients.invite, { email: "robin@reyes.example" });
    const waiting = (await me.query(api.switcher.mine, {})).invites;
    expect(waiting.map((i: { name: string; kind: string; role: string }) => [i.name, i.kind, i.role])).toEqual([["Beta Films", "team", "Producer"], ["Gamma Films", "client", "Client"]]);
    expect((await me.query(api.switcher.mine, {})).places).toHaveLength(1);
    await expect(me.mutation(api.switcher.go, { to: b.biz })).rejects.toThrow(/isn't on your login/);
    // Someone else holding the id gets nowhere.
    const sasha = t.withIdentity({ subject: (await person(t, "sasha@else.example", [[a.biz, "client"]])).subs[0] });
    for (const f of [api.switcher.accept, api.switcher.decline]) await expect(sasha.mutation(f, { invite: waiting[0].id })).rejects.toThrow(/isn't open any more/);
    // Yes: this device goes there; the phone stays where it was; it can't be answered twice.
    expect(await me.mutation(api.switcher.accept, { invite: waiting[0].id })).toMatchObject({ kind: "team" });
    expect(names(await me.query(api.library.overview, {}))).toEqual(["Beta Films project"]);
    expect(names(await phone.query(api.library.overview, {}))).toEqual(["Alpha Films project"]);
    await expect(me.mutation(api.switcher.accept, { invite: waiting[0].id })).rejects.toThrow(/isn't open any more/);
    // No: gone here, seen as declined there, and back when it's sent again.
    await me.mutation(api.switcher.decline, { invite: waiting[1].id });
    expect((await me.query(api.switcher.mine, {})).invites).toEqual([]);
    await expect(me.mutation(api.switcher.accept, { invite: waiting[1].id })).rejects.toThrow(/isn't open any more/);
    await gamma.mutation(api.clients.invite, { email: "robin@reyes.example" });
    expect((await me.query(api.switcher.mine, {})).invites).toHaveLength(1);
    // An invite that ran out isn't offered.
    await t.run((ctx) => ctx.db.patch(waiting[1].id as Id<"invites">, { expiresAt: Date.now() - 1 }));
    expect((await me.query(api.switcher.mine, {})).invites).toEqual([]);
    // Leaving: the place goes, the device lands in one they still have, and the only owner can't leave.
    await t.run(async (ctx) => { for (const m of await ctx.db.query("memberships").collect()) if (m.businessId === a.biz && m.email.startsWith("boss@")) await ctx.db.patch(m._id, { revokedAt: 1 }); });
    const here = (await me.query(api.switcher.mine, {})).places;
    await expect(me.mutation(api.switcher.leave, { from: ids[0] })).rejects.toThrow(/only owner/);
    await expect(sasha.mutation(api.switcher.leave, { from: here[1].id })).rejects.toThrow(/isn't on your login/);
    await me.mutation(api.switcher.leave, { from: here[1].id });
    expect(names(await me.query(api.library.overview, {}))).toEqual(["Alpha Films project"]);
    await expect(me.mutation(api.switcher.go, { to: here[1].id })).rejects.toThrow(/isn't on your login/);
    expect(sentTo).toBeDefined();
  });

  test("T3.5 a review link shared with a login that hasn't joined asks them to join, then opens; its business is told nothing", async () => {
    const { t } = await setup();
    stubMail();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const { subs } = await person(t, "robin@reyes.example", [[a.biz, "owner"]]);
    const me = t.withIdentity({ subject: subs[0] }), beta = t.withIdentity({ subject: b.bossSub });
    const made = await beta.mutation(api.shares.create, { target: { kind: "project", projectId: b.project }, access: "view", who: "invited", emails: ["robin@reyes.example"], allVersions: true, downloads: false, emailNewVersions: false });
    const token = made.token as string;
    const gate = await me.query(api.shares.open, { token });
    expect(gate).toMatchObject({ state: "join", from: "Beta Films" });
    expect(JSON.stringify(gate)).not.toContain("Beta Films project"); // not what was shared, before they join
    const list = (await beta.query(api.clients.listInvites, {})) as Array<{ email: string; acceptedAt: number | null; lastSignInAt: number | null }>;
    expect(list.find((i) => i.email === "robin@reyes.example")).toMatchObject({ acceptedAt: null, lastSignInAt: null, name: null });
    await me.mutation(api.switcher.accept, { invite: (gate as { invite: string }).invite });
    expect(await me.query(api.shares.open, { token })).toMatchObject({ state: "ok", label: expect.any(String) });
  });

  test("T3.7 the other businesses show how much is new; each device keeps its own place; a removed place lets go", async () => {
    const { t } = await setup();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const { user, ids, subs } = await person(t, "robin@reyes.example", [[a.biz, "owner"], [b.biz, "client"]], 2);
    const [laptop, phone] = subs.map((s) => t.withIdentity({ subject: s }));
    await t.run(async (ctx) => {
      for (let i = 0; i < 3; i++) await ctx.db.insert("bellItems", { businessId: a.biz, userId: user, kind: "notes", title: "x", key: `k${i}`, at: i, ...(i ? {} : { readAt: 1 }) });
      await ctx.db.insert("inboxItems", { businessId: b.biz, clientId: b.client, email: "robin@reyes.example", kind: "note", title: "Hello", text: "x", source: { module: "inbox", id: "n" }, key: "n", createdAt: 0 });
    });
    const fresh = async (who: typeof laptop) => Object.fromEntries((await who.query(api.switcher.mine, {})).places.map((p: { name: string; fresh: number }) => [p.name, p.fresh]));
    expect(await fresh(laptop)).toEqual({ "Alpha Films": 0, "Beta Films": 1 }); // the one they're in has its own bell
    await laptop.mutation(api.switcher.go, { to: ids[1] });
    expect(await fresh(laptop)).toEqual({ "Alpha Films": 2, "Beta Films": 0 });
    expect(await fresh(phone)).toEqual({ "Alpha Films": 0, "Beta Films": 1 });
    // Beta takes them off: the laptop is back in Alpha, by itself.
    await t.run((ctx) => ctx.db.patch(ids[1], { revokedAt: Date.now() }));
    expect((await laptop.query(api.switcher.mine, {})).here).toBe(ids[0]);
    expect(names(await laptop.query(api.library.overview, {}))).toEqual(["Alpha Films project"]);
    // Nobody signed out has a switcher.
    expect(await t.query(api.switcher.mine, {})).toBeNull();
    await expect(t.mutation(api.switcher.go, { to: ids[0] })).rejects.toThrow(/Sign in first/);
  });

  test("a login left with no business: an invite that was waiting still can be answered, and sending it again opens it at once", async () => {
    const { t } = await setup();
    stubMail();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const { ids, subs } = await person(t, "robin@reyes.example", [[a.biz, "team"]]);
    const me = t.withIdentity({ subject: subs[0] }), boss = t.withIdentity({ subject: b.bossSub });
    await boss.mutation(api.clients.invite, { email: "robin@reyes.example" });
    await t.run(async (ctx) => { await ctx.db.patch(ids[0], { revokedAt: 1 }); }); // Alpha takes them off its team
    expect(await me.query(api.users.me, {})).toMatchObject({ role: null });
    expect((await me.query(api.switcher.mine, {})).invites).toMatchObject([{ kind: "client", name: "Beta Films" }]);
    await boss.mutation(api.clients.invite, { email: "robin@reyes.example" });
    expect(await me.query(api.users.me, {})).toMatchObject({ role: "client" });
    expect((await me.query(api.switcher.mine, {})).places).toMatchObject([{ name: "Beta Films", here: true }]);
  });

  test("security check L1: a vendor put back on the list has the business back, and none of their devices moves there", async () => {
    const { t } = await setup();
    stubMail();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const robin = await person(t, "robin@reyes.example", [[b.biz, "vendor"], [a.biz, "client"]]);
    const me = t.withIdentity({ subject: robin.subs[0] }), boss = t.withIdentity({ subject: b.bossSub });
    const [vendorId] = await t.run(async (ctx) => (await ctx.db.query("vendors").collect()).filter((v) => v.businessId === b.biz).map((v) => v._id));
    await boss.mutation(api.vendors.archive, { vendorId, archived: true });
    const at = async () => (await me.query(api.switcher.mine, {})).places.filter((p: { here: boolean }) => p.here).map((p: { name: string }) => p.name);
    expect(await at()).toEqual(["Alpha Films"]);
    await boss.mutation(api.vendors.archive, { vendorId, archived: false });
    expect((await me.query(api.switcher.mine, {})).places).toHaveLength(2);
    expect(await at()).toEqual(["Alpha Films"]);
    // Someone who left isn't put back: that takes a new invite.
    await me.mutation(api.switcher.leave, { from: (await me.query(api.switcher.mine, {})).places.find((p: { name: string }) => p.name === "Beta Films").id });
    for (const archived of [true, false]) await boss.mutation(api.vendors.archive, { vendorId, archived });
    expect(await me.query(api.switcher.mine, {})).toMatchObject({ places: [{ name: "Alpha Films" }], invites: [] });
  });

  test("review M1: a device whose saved place has ended is held where it fell back to, when a vendor is restored or another device accepts an invite", async () => {
    const { t } = await setup();
    stubMail();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const at = async (me: { query: (f: never, a: never) => Promise<unknown> }) => ((await me.query(api.switcher.mine as never, {} as never)) as { places: { here: boolean; name: string }[] }).places.filter((p) => p.here).map((p) => p.name);
    // Restored: Robin had used the switcher on this device and was in Beta when Beta took them off its list.
    const robin = await person(t, "robin@reyes.example", [[b.biz, "vendor"], [a.biz, "client"]]);
    const me = t.withIdentity({ subject: robin.subs[0] }), boss = t.withIdentity({ subject: b.bossSub });
    const [vendorId] = await t.run(async (ctx) => (await ctx.db.query("vendors").collect()).filter((v) => v.businessId === b.biz).map((v) => v._id));
    await me.mutation(api.switcher.go, { to: robin.ids[1] });
    await me.mutation(api.switcher.go, { to: robin.ids[0] });
    await boss.mutation(api.vendors.archive, { vendorId, archived: true });
    expect(await at(me as never)).toEqual(["Alpha Films"]);
    await boss.mutation(api.vendors.archive, { vendorId, archived: false });
    expect(await at(me as never)).toEqual(["Alpha Films"]);
    // An invite accepted on one device: the other's saved place had ended, and it stays in Alpha.
    const kim = await person(t, "kim@two.example", [[a.biz, "client"], [b.biz, "client"]], 2);
    const [d1, d2] = kim.subs.map((s) => t.withIdentity({ subject: s }));
    await d2.mutation(api.switcher.go, { to: kim.ids[1] });
    await d1.mutation(api.switcher.go, { to: kim.ids[0] });
    await d1.mutation(api.switcher.leave, { from: kim.ids[1] });
    expect(await at(d2 as never)).toEqual(["Alpha Films"]);
    const invite = await t.run((ctx) => ctx.db.insert("businessInvites", { email: "kim@two.example", business: "Kim Co", createdAt: Date.now(), sentAt: Date.now(), expiresAt: Date.now() + 86_400_000 } as never));
    await d1.mutation(api.switcher.accept, { invite });
    expect(await at(d1 as never)).toEqual(["Kim Co"]);
    expect(await at(d2 as never)).toEqual(["Alpha Films"]);
  });

  test("security check L2: only an owner of the platform's own business can take a reserved name", async () => {
    const { t } = await setup();
    const a = await business(t, "Alpha Films"), own = await business(t, "Platform Films");
    await t.run((ctx) => ctx.db.patch(own.biz, { protected: true }));
    const other = t.withIdentity({ subject: (await person(t, "sam@solo.example", [[a.biz, "owner"]])).subs[0] });
    const client = t.withIdentity({ subject: (await person(t, "kim@solo.example", [[a.biz, "owner"], [own.biz, "client"]])).subs[0] });
    const boss = t.withIdentity({ subject: own.bossSub });
    for (const who of [other, client]) await expect(who.mutation(api.users.setName, { name: "Claude" })).rejects.toThrow(/taken/);
    for (const name of ["Cl\u200baude", "Cl\u0430ude", " cLAUDE "]) await expect(other.mutation(api.users.setName, { name })).rejects.toThrow(/taken/); // (invisible and lookalike letters don't get around it)
    await other.mutation(api.users.setName, { name: "Sam S" });
    await boss.mutation(api.users.setName, { name: "Claude" });
  });

  test("security check L3: a business being deleted takes nobody in: its invites stop waiting, and signing in again opens nothing", async () => {
    const { t } = await setup();
    stubMail();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const robin = await person(t, "robin@reyes.example", [[a.biz, "owner"]]), kim = await person(t, "kim@none.example", []);
    const me = t.withIdentity({ subject: robin.subs[0] }), boss = t.withIdentity({ subject: b.bossSub });
    await boss.mutation(api.team.invite, { email: "robin@reyes.example", role: "producer" });
    await boss.mutation(api.clients.invite, { email: "robin@reyes.example" });
    const [invite] = (await me.query(api.switcher.mine, {})).invites;
    const run = await t.run(async (ctx) => {
      for (const email of ["kim@none.example"]) await ctx.db.insert("invites", { businessId: b.biz, email, createdAt: 0, acceptedAt: 1, userId: kim.user });
      return await ctx.db.insert("businessDeletions", { businessId: b.biz, name: "Beta Films", ownerEmail: "x@x.example", requestedBy: "x", requestedAt: 1, deleteAt: 2, status: "scheduled" });
    });
    expect((await me.query(api.switcher.mine, {})).invites).toHaveLength(2); // only scheduled: it can still be cancelled
    await t.run((ctx) => ctx.db.patch(run, { status: "running" }));
    expect((await me.query(api.switcher.mine, {})).invites).toEqual([]);
    await expect(me.mutation(api.switcher.accept, { invite: invite.id })).rejects.toThrow(/isn't open any more/);
    expect(await t.run((ctx) => syncClientMemberships(ctx as never, "kim@none.example", kim.user))).toBe(0);
    expect(await t.run((ctx) => liveTeamInvite(ctx as never, "robin@reyes.example"))).toBeNull();
  });

  test("security check L4: when a co-owner leaves, the keys that act as the business stop, and its activity says so; a team member leaving stops none", async () => {
    const { t } = await setup();
    const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
    const robin = await person(t, "robin@reyes.example", [[a.biz, "owner"], [b.biz, "owner"]]), sam = await person(t, "sam@solo.example", [[b.biz, "team"]]);
    await t.run(async (ctx) => {
      for (const businessId of [a.biz, b.biz]) {
        for (const table of ["connectorKeys", "wsConnectorKeys"] as const) await ctx.db.insert(table, { businessId, hash: `${table}${businessId}`, prefix: "p", label: "x", createdAt: 1 });
        await ctx.db.insert("sheetKeys", { businessId, hash: `s${businessId}`, prefix: "p", createdAt: 1 });
      }
    });
    const live = () => t.run(async (ctx) => [...await ctx.db.query("connectorKeys").collect(), ...await ctx.db.query("wsConnectorKeys").collect(), ...await ctx.db.query("sheetKeys").collect()].filter((k) => (k.businessId === a.biz || k.businessId === b.biz) && !("revokedAt" in k && k.revokedAt)).map((k) => (k.businessId === a.biz ? "A" : "B")).join(""));
    await t.withIdentity({ subject: sam.subs[0] }).mutation(api.switcher.leave, { from: sam.ids[0] });
    expect(await live()).toBe("ABABAB");
    await t.withIdentity({ subject: robin.subs[0] }).mutation(api.switcher.leave, { from: robin.ids[1] });
    expect(await live()).toBe("AAA");
    const said = () => t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((x) => x.businessId === b.biz && x.text.startsWith("stopped the business's")).length);
    expect(await said()).toBe(1);
    // Deleting their login ends an owner's place too.
    const kim = await person(t, "kim@owns.example", [[a.biz, "owner"]]);
    await t.withIdentity({ subject: kim.subs[0] }).mutation(api.accountDeletion.deleteMine, { typed: "DELETE" });
    expect(await live()).toBe("");
  });

  test("someone whose last business took them off reaches nothing of one whose invite they declined or let run out", async () => {
    for (const how of ["declined", "ran out"]) {
      const { t } = await setup();
      stubMail();
      const a = await business(t, "Alpha Films"), b = await business(t, "Beta Films");
      const maya = await person(t, "maya@harbor.example", []);
      const me = t.withIdentity({ subject: maya.subs[0] });
      await t.run(async (ctx) => {
        await ctx.db.insert("invites", { businessId: b.biz, email: "maya@harbor.example", createdAt: 0, ...(how === "declined" ? { declinedAt: 1 } : { expiresAt: 1 }) });
        await ctx.db.insert("clientPeople", { businessId: b.biz, clientId: b.client, email: "maya@harbor.example", role: "contact", createdAt: 0 });
        await ctx.db.insert("inboxItems", { businessId: b.biz, clientId: b.client, email: "maya@harbor.example", kind: "note", title: "Beta note", text: "x", source: { module: "inbox", id: "n" }, key: "n", createdAt: 0 });
        await ctx.db.patch(maya.user, { role: "client" });
        await ctx.db.insert("memberships", { businessId: a.biz, email: "maya@harbor.example", userId: maya.user, role: "client", createdAt: 5, revokedAt: 6 });
        await ctx.db.insert("invites", { businessId: a.biz, email: "maya@harbor.example", createdAt: 5, acceptedAt: 5, revokedAt: 6, userId: maya.user });
      });
      const rows = async () => JSON.stringify(await t.run(async (ctx) => { const out: unknown[] = []; for (const table of BUSINESS_TABLES) for (const r of await ctx.db.query(table as never).collect() as Array<{ businessId?: Biz }>) if (r.businessId === b.biz || r.businessId === a.biz) out.push(r); return out; }));
      const before = await rows(), leaks: string[] = [];
      const table = argsFor({ ...(await setup()).ids, businessId: b.biz, project: b.project, projectId: b.project, clientId: b.client } as never);
      for (const f of publicFunctions()) {
        if (/^(switcher|accountDeletion|yourData)\./.test(f.key)) continue;
        let out: unknown;
        try { out = await call(me, f.ref, table[f.key], ""); } catch { continue; }
        const json = JSON.stringify(out ?? null);
        if ([b.biz, b.project, b.client, a.biz, a.project, a.client, "Beta"].some((x) => json.includes(x))) leaks.push(`${how}: ${f.key}`);
      }
      expect(leaks).toEqual([]);
      expect(await rows()).toBe(before);
    }
  });
});
