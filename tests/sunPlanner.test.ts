// C-168, Sun Planner: a view saved on the computer opens the same for the crew, another business never sees it, the map
// maker's key stays on the server, and its bad days get a plain line. The five server tests of the brief.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { gzipSync } from "node:zlib";
import { anyApi } from "convex/server";
import type { Id } from "../convex/_generated/dataModel";
import { world as base } from "./payHarness";
import { PERMS, type Perm } from "../convex/lib/perms";
import { MAX_VIEWS, askFor } from "../convex/lib/sunViews";
// @ts-expect-error plain JS Worker
import { snap } from "../infra/sunplanner/handle.js";
import { clock, dateAt, momentOf } from "../src/modules/sunplanner/sun";

const api = anyApi, KEY = "test-key-that-stays-here", MAKER = "https://areas.wranglerportal.com";
type W = Awaited<ReturnType<typeof world>>;
let asked: { url: string; auth: string | null }[] = [];
let maker: () => Response | Promise<Response>;
const map = () => new Response(gzipSync(JSON.stringify({ map: { lat: 35.4676, lng: -97.5164 } })), { headers: { "content-type": "application/gzip" } });

beforeEach(() => {
  asked = []; maker = map; process.env.SUNPLANNER_KEY = KEY;
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    asked.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
    if (String(url).startsWith(MAKER)) return maker();
    return new Response(JSON.stringify({ result: { addressMatches: /Robinson/.test(decodeURIComponent(String(url))) ? [{ matchedAddress: "1 N ROBINSON AVE", coordinates: { x: -97.516, y: 35.468 } }] : [] } }));
  });
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.SUNPLANNER_KEY; });

async function world() {
  const w = await base();
  return { ...w, ...(await w.t.run(async (ctx) => {
    const B = (await ctx.db.query("businesses").withIndex("by_slug", (q) => q.eq("slug", "other")).unique())!._id;
    const shootAt = (date: string, status = "scheduled") => ctx.db.insert("shoots", { businessId: w.A, projectId: w.p, date, call: "07:00", wrap: "18:30", location: "Lobby", prepare: [], crew: [], status, history: [], createdAt: 0, updatedAt: 0 } as never) as Promise<Id<"shoots">>;
    return { B, shoot: await shootAt("2030-01-02"), later: await shootAt("2030-03-01") };
  })) };
}
async function login(w: W, email: string, role: "team" | "vendor", member: Record<string, unknown>, biz: Id<"businesses"> = w.A) {
  const sub = await w.t.run(async (ctx) => {
    const u = await ctx.db.insert("users", { email, name: email.split("@")[0], role, emailVerificationTime: 0 });
    await ctx.db.insert("memberships", { businessId: biz, email, userId: u, role, createdAt: 1, ...member } as never);
    return `${u}|${await ctx.db.insert("authSessions", { userId: u, expirationTime: Date.now() + 3_600_000 })}`;
  });
  return w.t.withIdentity({ subject: sub });
}
const teamUser = (w: W, email: string, on: Perm[]) => login(w, email, "team", { teamRole: "producer", perms: Object.fromEntries(PERMS.map((x) => [x, on.includes(x)])) });
async function crew(w: W, email: string, status?: "offered" | "accepted" | "cancelled", biz: Id<"businesses"> = w.A) {
  const who = await login(w, email, "vendor", {}, biz);
  await w.t.run(async (ctx) => {
    const vendorId = await ctx.db.insert("vendors", { businessId: biz, name: email.split("@")[0]!, email, roles: [], rates: [], joinedAt: 1, createdAt: 0, updatedAt: 0 } as never) as Id<"vendors">;
    if (status) await ctx.db.insert("vendorBookings", { businessId: biz, vendorId, projectId: w.p, role: "Camera", start: "2030-01-01", end: "2030-01-03", rate: { cents: 1, unit: "day" }, status, offeredAt: 0, createdAt: 0, updatedAt: 0 });
  });
  return who;
}
const VIEW = {
  lat: 35.46831, lng: -97.51702, up: 1.6, about: "Sidewalk, north side", middle: { lat: 35.4676, lng: -97.5164 }, date: "2030-01-02", minute: 1005,
  camera: { x: 12.5, y: -40.25, dist: 310, az: 215, tilt: 42 }, layers: { look: "outdoor" as const, detailed: true, trees: true, seasons: false, path: true, beam: false, hold: true },
};
/** What's drawn, without who and when. */
const drawnOf = ({ name, lat, lng, up, about, middle, zone, date, minute, camera, layers, shoot }: any) => ({ name, lat, lng, up, about, middle, zone, date, minute, camera, layers, shoot });
const denied = /Not allowed|Sign in|vendor|booked/i;

describe("Sun Planner (C-168): the server", () => {
  test("S1 a saved view opens the same for the owner, a teammate and the crew booked on its shoot", async () => {
    const w = await world(), mate = await teamUser(w, "mate@x.example", ["shoots"]), gaffer = await crew(w, "gaffer@x.example", "accepted");
    const { id } = await w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "  Wide  shot ", shootId: w.shoot });
    const [mine] = await w.heston.query(api.sunPlanner.views, {}), [theirs] = await mate.query(api.sunPlanner.views, { shootId: w.shoot }), [crews] = await gaffer.query(api.vendorSun.views, {});
    expect(mine).toMatchObject({ id, ...VIEW, name: "Wide shot", zone: "America/Chicago", mine: true, shoot: { id: w.shoot, date: "2030-01-02", call: "07:00" } });
    expect(theirs.mine).toBe(false);
    expect(drawnOf(theirs)).toEqual(drawnOf(mine)); expect(drawnOf(crews)).toEqual(drawnOf(mine));
    // and on the same map: each asks for the view's own area
    await mate.action(api.sunPlanner.area, theirs.middle);
    const got = await gaffer.action(api.vendorSun.area, { viewId: id });
    expect(got.zone).toBe("America/Chicago"); expect(new Uint8Array(got.file).slice(0, 2)).toEqual(new Uint8Array([0x1f, 0x8b]));
    expect(asked).toHaveLength(2); expect(asked[0]!.url).toBe(asked[1]!.url);
  });

  test("S2 nobody else gets a view or a map: other businesses, clients, strangers, no switch, crew not booked", async () => {
    const w = await world(), { id } = await w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "Wide", shootId: w.shoot });
    const loose = await w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "On no shoot" }), off = await w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "Another day", shootId: w.later });
    // the owner of another business: nothing listed, nothing changed, nothing opened
    expect(await w.boss.query(api.sunPlanner.views, {})).toEqual([]);
    expect(await w.boss.query(api.sunPlanner.views, { shootId: w.shoot }).catch(() => [])).toEqual([]);
    expect(await w.boss.query(api.sunPlanner.shoot, { shootId: w.shoot }).catch(() => null)).toBeNull();
    for (const go of [() => w.boss.mutation(api.sunPlanner.saveView, { ...VIEW, id, name: "Mine now" }), () => w.boss.mutation(api.sunPlanner.renameView, { id, name: "Mine now" }), () => w.boss.mutation(api.sunPlanner.saveView, { ...VIEW, name: "On theirs", shootId: w.shoot })]) await expect(go()).rejects.toThrow();
    await w.boss.mutation(api.sunPlanner.deleteView, { id }).catch(() => null);
    // no login, a client, a teammate without Shoots
    const typist = await teamUser(w, "typist@x.example", ["docs", "projects"]);
    for (const who of [w.t, w.maya, typist]) {
      await expect(who.query(api.sunPlanner.views, {})).rejects.toThrow(denied); await expect(who.action(api.sunPlanner.area, { lat: 35, lng: -97 })).rejects.toThrow(denied);
      await expect(who.action(api.sunPlanner.find, { text: "1 N Robinson" })).rejects.toThrow(denied); await expect(who.mutation(api.sunPlanner.saveView, { ...VIEW, name: "x" })).rejects.toThrow(denied);
      await expect(who.action(api.vendorSun.area, { viewId: id })).rejects.toThrow(denied);
    }
    // crew: offered, cancelled, never booked, or another business's vendor
    for (const [email, status, biz] of [["offered@x.example", "offered"], ["dropped@x.example", "cancelled"], ["idle@x.example", undefined], ["theirs@other.example", "accepted", w.B]] as const) {
      const who = await crew(w, email, status, biz);
      expect((await who.query(api.vendorSun.views, {})).map((x: any) => x.id), email).toEqual([]);
      await expect(who.action(api.vendorSun.area, { viewId: id }), email).rejects.toThrow();
    }
    // booked crew: only that shoot's, never the team's functions
    const gaffer = await crew(w, "gaffer@x.example", "accepted");
    expect((await gaffer.query(api.vendorSun.views, {})).map((x: any) => x.id)).toEqual([id]);
    for (const viewId of [loose.id, off.id, "nope"]) await expect(gaffer.action(api.vendorSun.area, { viewId })).rejects.toThrow(/once you're booked on it/);
    await expect(gaffer.action(api.sunPlanner.area, { lat: 35, lng: -97 })).rejects.toThrow(denied); await expect(gaffer.query(api.sunPlanner.views, {})).rejects.toThrow(denied);
    expect(asked).toEqual([]); // not one of them reached the map maker or the address search
    expect((await w.heston.query(api.sunPlanner.views, {})).map((x: any) => x.name).sort()).toEqual(["Another day", "On no shoot", "Wide"]);
    // the shoot is called off: its views leave the crew's list
    await w.t.run((ctx) => ctx.db.patch(w.shoot, { status: "cancelled" } as never));
    expect(await gaffer.query(api.vendorSun.views, {})).toEqual([]);
  });

  test("S3 a view keeps its place's own time, whatever the browser's, on the day the clocks change too", async () => {
    const w = await world();
    for (const [lat, lng, zone] of [[33.4484, -112.074, "America/Phoenix"], [-33.8688, 151.2093, "Australia/Sydney"], [40.7128, -74.006, "America/New_York"]] as const) {
      const { id } = await w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, lat, lng, middle: { lat, lng }, date: "2027-03-14", minute: 630, name: zone });
      const x = (await w.heston.query(api.sunPlanner.views, {})).find((v: any) => v.id === id);
      expect([x.zone, x.date, x.minute]).toEqual([zone, "2027-03-14", 630]);
      const at = momentOf(x.date, x.minute, x.zone); // US clocks go forward that morning
      expect(dateAt(at, x.zone)).toBe("2027-03-14"); expect(clock(at, x.zone)).toMatch(/^10:30/);
    }
  });

  test("S4 the map maker's key and address are in no answer and no error, and each bad day has a plain line", async () => {
    const w = await world(), go = () => w.heston.action(api.sunPlanner.area, { lat: 35.4676, lng: -97.5164 }), said: string[] = [];
    const ok = await go();
    expect(asked[0]!.auth).toBe(`Bearer ${KEY}`); expect(asked[0]!.url).not.toContain(KEY);
    expect(JSON.stringify(ok.zone) + Buffer.from(ok.file).toString("latin1")).not.toContain(KEY);
    for (const [bad, line] of [
      [() => { throw new TypeError(`fetch failed ${MAKER} ${KEY}`); }, /isn't answering/], [() => new Response(`bad ${KEY}`, { status: 400 }), /no map for that place/], [() => new Response(KEY, { status: 401 }), /key doesn't match/],
      [() => new Response(KEY, { status: 502 }), /couldn't be made just now/], [() => new Response(`<html>${KEY}</html>`), /isn't answering/], [() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } }), /./],
    ] as const) { maker = bad as () => Response; const e = await go().then(() => null, (x: Error & { data?: unknown }) => `${x.message} ${JSON.stringify(x.data ?? "")}`); expect(e).toMatch(line); said.push(e!); }
    delete process.env.SUNPLANNER_KEY; maker = map; const n = asked.length;
    await expect(go()).rejects.toThrow(/isn't set up yet/); expect(asked).toHaveLength(n);
    expect(said.join()).not.toContain(KEY); expect(said.join()).not.toContain("areas.wranglerportal.com");
    // nothing that's kept has the spot someone only looked at
    const kept = await w.t.run(async (ctx) => JSON.stringify([await ctx.db.query("auditLog").collect(), await ctx.db.query("sunViews").collect()]));
    expect(kept).not.toMatch(/35\.46/);
  });

  test("S5 limits: areas an hour for a business, places off the map, views and what's in one", async () => {
    const w = await world(), mate = await teamUser(w, "mate@x.example", ["shoots"]);
    for (const at of [{ lat: 89, lng: 0 }, { lat: Number.NaN, lng: 0 }, { lat: 10, lng: 500 }]) await expect(w.heston.action(api.sunPlanner.area, at)).rejects.toThrow(/no map for that place/);
    expect(asked).toEqual([]);
    for (let i = 0; i < 57; i++) await (i % 2 ? mate : w.heston).action(api.sunPlanner.area, { lat: 35, lng: -97 });
    await expect(mate.action(api.sunPlanner.area, { lat: 35, lng: -97 })).rejects.toThrow(); // the 61st, counting the three above
    await w.boss.action(api.sunPlanner.area, { lat: 35, lng: -97 }); // another business has its own
    for (const bad of [{ lat: 91 }, { minute: 1500 }, { date: "tomorrow" }, { date: "2030-02-31" }, { up: Number.POSITIVE_INFINITY }]) await expect(w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "Bad", ...bad }), JSON.stringify(bad)).rejects.toThrow();
    const x = await w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "n".repeat(300), about: "a".repeat(900) });
    const kept = (await w.heston.query(api.sunPlanner.views, {})).find((v: any) => v.id === x.id);
    expect(kept.name).toHaveLength(80); expect(kept.about.length).toBeLessThan(301);
    await w.t.run(async (ctx) => { const { _id, _creationTime, ...one } = (await ctx.db.query("sunViews").first())!; for (let i = 1; i < MAX_VIEWS; i++) await ctx.db.insert("sunViews", one); });
    await expect(w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "One more" })).rejects.toThrow(/Up to 500 saved views/);
    await w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, id: x.id, name: "Changed" }); // one that's there still saves
  });

  test("S6 anyone on the team may change a view, Activity says whose; only its maker or the owner deletes it", async () => {
    const w = await world(), a = await teamUser(w, "ana@x.example", ["shoots"]), b = await teamUser(w, "ben@x.example", ["shoots"]);
    const { id } = await a.mutation(api.sunPlanner.saveView, { ...VIEW, name: "Porch", shootId: w.shoot });
    await b.mutation(api.sunPlanner.saveView, { ...VIEW, id, name: "Porch, later", minute: 1080 }); // the shoot isn't named: it stays
    expect((await a.query(api.sunPlanner.views, {}))[0]).toMatchObject({ name: "Porch, later", minute: 1080, by: "ana", changedBy: "ben", mine: true, shoot: { id: w.shoot } });
    await b.mutation(api.sunPlanner.renameView, { id, shootId: null });
    expect((await a.query(api.sunPlanner.views, {}))[0].shoot).toBeNull();
    await expect(b.mutation(api.sunPlanner.deleteView, { id })).rejects.toThrow(/views you saved/);
    await a.mutation(api.sunPlanner.deleteView, { id });
    expect(await a.query(api.sunPlanner.views, {})).toEqual([]);
    await a.mutation(api.sunPlanner.deleteView, { id }); // twice is fine
    await expect(a.mutation(api.sunPlanner.renameView, { id, name: "x" })).rejects.toThrow(/isn't here any more/);
    const own = await b.mutation(api.sunPlanner.saveView, { ...VIEW, name: "Ben's" }); await w.heston.mutation(api.sunPlanner.deleteView, { id: own.id });
    const log = await w.t.run(async (ctx) => (await ctx.db.query("auditLog").collect()).filter((x) => x.link === "/production/sun").map((x) => x.text));
    expect(log).toContain(`Changed ana's Sun Planner view "Porch"`); expect(log.join()).not.toMatch(/35\.|97\.|Sidewalk/);
  });

  test("S7 opened from a shoot it brings its day, its hours and its places; an address finds a point, or says there's none", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      const place = (name: string, more: object) => ctx.db.insert("places", { businessId: w.A, name, address: "1 N Robinson Ave", tags: [], photos: [], createdAt: 0, updatedAt: 0, ...more } as never) as Promise<Id<"places">>;
      for (const p of [await place("Parking", {}), await place("Lobby", { lat: 35.468, lng: -97.516 })]) await ctx.db.insert("placeLinks", { businessId: w.A, placeId: p, shootId: w.shoot, createdAt: 0 } as never);
    });
    const s = await w.heston.query(api.sunPlanner.shoot, { shootId: w.shoot });
    expect(s).toMatchObject({ id: w.shoot, date: "2030-01-02", call: "07:00", location: "Lobby", places: [{ name: "Lobby", lat: 35.468, lng: -97.516, main: true }, { name: "Parking", lat: null, main: false }] });
    expect(await w.heston.query(api.sunPlanner.shoot, { shootId: "nope" })).toBeNull();
    expect(await w.heston.action(api.sunPlanner.find, { text: "1 N Robinson Ave, Oklahoma City" })).toEqual({ lat: 35.468, lng: -97.516 });
    expect(await w.heston.action(api.sunPlanner.find, { text: "Nowhere at all" })).toBeNull();
  });

  test("S8 the shoots a view can be saved to: this business's scheduled ones from yesterday on, the next one first", async () => {
    const w = await world(), day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const [soon] = await w.t.run(async (ctx) => {
      const one = (date: string, more: object = {}) => ctx.db.insert("shoots", { businessId: w.A, projectId: w.p, date, call: "07:00", location: "Lobby", prepare: [], crew: [], status: "scheduled", history: [], createdAt: 0, updatedAt: 0, ...more } as never) as Promise<Id<"shoots">>;
      return [await one(day(3)), await one(day(-9)), await one(day(4), { status: "cancelled" })] as const;
    });
    expect((await w.heston.query(api.sunPlanner.shoots, {})).map((s: any) => s.id)).toEqual([soon, w.shoot, w.later]);
    expect((await w.heston.query(api.sunPlanner.shoots, {}))[1]).toMatchObject({ date: "2030-01-02", call: "07:00", wrap: "18:30" });
    expect(await w.boss.query(api.sunPlanner.shoots, {})).toEqual([]);
    for (const who of [w.t, w.maya, await teamUser(w, "typist@x.example", ["docs", "projects"]), await crew(w, "gaffer@x.example", "accepted")]) await expect(who.query(api.sunPlanner.shoots, {})).rejects.toThrow(denied);
  });

  test("S9 crew of two businesses open a view of either, whichever one their device is in", async () => {
    const w = await world(), who = await crew(w, "both@x.example", "accepted"), { id } = await w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "Wide", shootId: w.shoot });
    await w.t.run(async (ctx) => { // the same login works for the other business too, and is in it now
      const u = (await ctx.db.query("users").withIndex("email", (q) => q.eq("email", "both@x.example")).unique())!;
      const other = await ctx.db.insert("memberships", { businessId: w.B, email: u.email!, userId: u._id, role: "vendor", createdAt: 2 } as never);
      await ctx.db.insert("vendors", { businessId: w.B, name: "both", email: u.email!, roles: [], rates: [], joinedAt: 1, createdAt: 0, updatedAt: 0 } as never);
      await ctx.db.patch(u._id, { lastPlace: other } as never);
    });
    expect((await who.query(api.vendorSun.views, { businessId: w.A })).map((x: any) => x.id)).toEqual([id]);
    expect((await who.action(api.vendorSun.area, { viewId: id, businessId: w.A })).zone).toBe("America/Chicago");
    // naming the other business doesn't open this one's, and theirs has nothing of ours
    expect(await who.query(api.vendorSun.views, { businessId: w.B })).toEqual([]);
    const stranger = await crew(w, "theirs@other.example", "accepted", w.B);
    for (const businessId of [w.A, w.B]) await expect(stranger.action(api.vendorSun.area, { viewId: id, businessId })).rejects.toThrow();
  });

  test("S10 the crew aren't told who saved a view, and the map maker is asked for the map, not the spot", async () => {
    const w = await world(), gaffer = await crew(w, "gaffer@x.example", "accepted");
    await w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "Wide", shootId: w.shoot });
    const [x] = await gaffer.query(api.vendorSun.views, {});
    expect(Object.keys(x)).not.toContain("by"); expect(Object.keys(x)).not.toContain("changedBy"); expect(JSON.stringify(x)).not.toMatch(/heston/i);
    await w.heston.action(api.sunPlanner.area, { lat: 35.4683127, lng: -97.5170244 });
    const u = new URL(asked[0]!.url); expect([u.searchParams.get("lat"), u.searchParams.get("lng")].map(Number)).toEqual(askFor(35.4683127, -97.5170244)); expect(asked[0]!.url).not.toMatch(/35\.4683|97\.5170/);
    // it's the very map the spot itself would give, right on the lines between two rows too
    for (let i = 0; i < 4000; i++) { const lat = Math.sin(i * 12.9898) * 83.9, lng = Math.sin(i * 78.233) * 179.9; for (const y of [lat, Math.floor(lat) + 0.4998, Math.floor(lat) + 0.5, Math.floor(lat) + 0.5003]) if (Math.abs(y) < 84) expect(snap(...askFor(y, lng)), `${y}, ${lng}`).toEqual(snap(y, lng)); }
  });

  test("S11 a spot must be on its own map, and the demo asks nobody outside", async () => {
    const w = await world(), save = (lat: number) => w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "x", lat });
    await save(VIEW.middle.lat + 0.0036); await expect(save(VIEW.middle.lat + 0.018)).rejects.toThrow(/can't be saved/);
    process.env.DEMO_MODE = "1";
    try {
      await expect(w.heston.action(api.sunPlanner.area, VIEW.middle)).rejects.toThrow(/isn't in the demo/); await expect(w.heston.action(api.sunPlanner.find, { text: "1 N Robinson Ave" })).rejects.toThrow(/isn't in the demo/);
    } finally { delete process.env.DEMO_MODE; }
    expect(asked).toEqual([]);
  });

  test("S12 the crew's maps count apart from the team's hour, and a business has a day's limit", async () => {
    const w = await world(), gaffer = await crew(w, "gaffer@x.example", "accepted"), { id } = await w.heston.mutation(api.sunPlanner.saveView, { ...VIEW, name: "Wide", shootId: w.shoot });
    for (let i = 0; i < 40; i++) await gaffer.action(api.vendorSun.area, { viewId: id });
    await expect(gaffer.action(api.vendorSun.area, { viewId: id })).rejects.toThrow(/one hour/);
    await w.heston.action(api.sunPlanner.area, VIEW.middle); // the crew can't use up the team's
    await w.t.run(async (ctx) => { const row = (await ctx.db.query("rateLimits").collect()).find((r) => r.key.startsWith("sunDay:"))!; expect(row.count).toBe(41); await ctx.db.patch(row._id, { count: 400 }); });
    await expect(w.heston.action(api.sunPlanner.area, VIEW.middle)).rejects.toThrow(/one day/);
    await w.boss.action(api.sunPlanner.area, VIEW.middle);
  });
});
