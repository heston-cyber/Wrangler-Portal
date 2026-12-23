import { describe, expect, it } from "vitest";
import { between, keepIn, pan, twoFingers, twoOf, type Cam } from "./camera";
import { evergreen, leafDays, leafOn, meetsCrown } from "./crown";
import { lightAt, lightThrough, wayTo, type Choice } from "./light";
import { groundAt, readPlace, type P2, type P3, type Place } from "./place";
import { solidOf } from "./solid";
import { momentOf, sunAt, sunDay } from "../sun";

const RAD = Math.PI / 180, OKC = { lat: 35.4676, lng: -97.5164 }, TZ = "America/Chicago";
const flat = (n = 5) => Array.from({ length: n * n }, () => 0);
const place = (buildings: unknown = [], trees: unknown = [], more: object = {}) => readPlace({ ...OKC, half: 100, grid: 5, ground: flat(), roads: [], land: [], ...more }, buildings, trees);
const square = (x: number, y: number, r: number): P2[] => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]];
const roofOf = (p: P2[], z: number | ((x: number, y: number) => number)): P3[] => p.map(([x, y]) => [x, y, typeof z === "number" ? z : z(x, y)]);
const box = (x: number, y: number, r: number, h: number, more: object = {}) => ({ b: 0, s: h, h, p: square(x, y, r), f: [[roofOf(square(x, y, r), h)]], ...more });
/** x, y, ground, top, underside, radius, share let through, edge. */
const oak = (x: number, y: number, through = 0.6) => [x, y, 0, 12, 3, 4, through, 6];
const SUMMER: Choice = { trees: true, seasons: true, doy: 180 }, WINTER: Choice = { ...SUMMER, doy: 15 };
const at = (w: Place, x: number, y: number, az: number, high: number, pick = SUMMER, up = 0) => lightAt(w, solidOf(w.buildings, true), [x, y, 0], { az, high }, pick, up);

describe("a place's data", () => {
  it("refuses a place with no position or no ground", () => {
    expect(() => readPlace(null, [], [])).toThrow("position");
    expect(() => readPlace({ ...OKC, lat: 95, half: 1, grid: 2, ground: [0, 0, 0, 0] }, [], [])).toThrow("position");
    expect(() => place([], [], { ground: [1, 2] })).toThrow("ground");
    expect(() => place([], [], { ground: flat().map(() => NaN) })).toThrow("ground");
  });
  it("leaves out only the broken parts", () => {
    const w = place([box(0, 0, 5, 10), { b: 0, p: [[0, 0]] }, null, { b: "x", p: square(0, 0, 3) }], [oak(20, 0), [1, 2], [0, 0, 0, 5, 1, 0, 1], "tree"], { roads: [{ c: "primary", n: "A", p: [[0, 0], [1, 1]] }, { c: "primary", p: [[0, 0]] }, { p: "x" }] });
    expect([w.buildings.length, w.trees.length, w.roads.length]).toEqual([1, 1, 1]);
  });
  it("gives a building with no scanned roof a flat one, 4 m up when its height is unknown", () => {
    const [known, unknown] = place([{ b: 2, s: 9, p: square(0, 0, 5), f: [] }, { b: 2, s: 0, p: square(30, 0, 5) }]).buildings;
    expect([known.f[0][0][0][2], known.top]).toEqual([11, 11]);
    expect([unknown.f[0][0][0][2], unknown.top]).toEqual([6, 6]);
  });
  it("reads a tree's edge, and guesses the middle for older data without one", () => {
    const [a, b] = place([], [oak(0, 0), oak(0, 0).slice(0, 7)]).trees;
    expect([a.edge, b.edge]).toEqual([6, 7.5]);
  });
  it("reads the ground between its points, and the edge past the edge", () => {
    const w = place([], [], { ground: Array.from({ length: 25 }, (_, i) => (i % 5) * 100) }); // tenths: up 10 m every 50 m east
    expect(groundAt(w, -100, 0)).toBeCloseTo(0); expect(groundAt(w, -25, 13)).toBeCloseTo(15); expect(groundAt(w, 500, 0)).toBeCloseTo(40, 1);
  });
});

describe("buildings as triangles", () => {
  const area = (t: number[], i: number) => { const u = [t[i + 3] - t[i], t[i + 5] - t[i + 2]], v = [t[i + 6] - t[i], t[i + 8] - t[i + 2]]; return Math.abs(u[0] * v[1] - u[1] * v[0]) / 2; };
  const roofArea = (s: ReturnType<typeof solidOf>) => s.roof.reduce((sum, r, k) => sum + (r ? area(s.tris, k * 9) : 0), 0);
  it("covers the roof exactly, whichever way round the outline goes, and leaves a courtyard open", () => {
    const ring = square(0, 0, 10), hole = square(0, 0, 4);
    for (const p of [ring, [...ring].reverse()]) for (const h of [hole, [...hole].reverse()]) expect(roofArea(solidOf(place([{ b: 0, s: 6, p, f: [[roofOf(p, 6), roofOf(h, 6)]] }]).buildings, true))).toBeCloseTo(400 - 64, 6);
  });
  it("keeps each roof corner at its own height", () => {
    const p = square(0, 0, 10).reverse(), slope = (x: number) => 8 + x / 5, s = solidOf(place([{ b: 0, s: 6, p, f: [[roofOf(p, slope)]] }]).buildings, true);
    s.roof.forEach((roof, k) => { if (roof) for (let j = 0; j < 9; j += 3) expect(s.tris[k * 9 + j + 1]).toBeCloseTo(slope(s.tris[k * 9 + j])); });
  });
  it("faces roofs up", () => {
    const s = solidOf(place([box(0, 0, 5, 7), { ...box(30, 0, 5, 7), f: [[roofOf(square(30, 0, 5).reverse(), 7)]] }]).buildings, true), t = s.tris;
    s.roof.forEach((roof, k) => { const i = k * 9; if (roof) expect((t[i + 5] - t[i + 2]) * (t[i + 6] - t[i]) - (t[i + 3] - t[i]) * (t[i + 8] - t[i + 2])).toBeGreaterThan(0); });
  });
  it("draws plain blocks at the map's height", () => {
    const s = solidOf(place([box(0, 0, 5, 7, { s: 5, f: [[roofOf(square(0, 0, 5), 7)]] })]).buildings, false);
    expect(Math.max(...s.tris.filter((_, i) => i % 3 === 1))).toBe(5); expect(s.at).toEqual([0, s.tris.length]);
  });
});

describe("the light on a spot", () => {
  it("points to the sun", () => {
    const south = wayTo({ az: 180, high: 45 }), east = wayTo({ az: 90, high: 0 });
    expect(south.z).toBeCloseTo(Math.SQRT1_2); expect(south.y).toBeCloseTo(Math.SQRT1_2); expect(east.x).toBeCloseTo(1);
  });
  it.each([[180, 45], [180, 20], [135, 30], [270, 12], [40, 60]])("ends a wall's shadow at height over tan(sun): sun from %i°, %i° up", (az, high) => {
    // A thin 10 m post at the middle; its shadow runs straight away from the sun.
    const w = place([box(0, 0, 0.2, 10)]), long = 10 / Math.tan(high * RAD), out = (d: number) => at(w, -Math.sin(az * RAD) * d, -Math.cos(az * RAD) * d, az, high);
    expect(out(long - 0.4)).toBe("shade"); expect(out(long + 0.4)).toBe("sun");
    expect(at(w, Math.sin(az * RAD) * 3, Math.cos(az * RAD) * 3, az, high)).toBe("sun"); // the sunny side
  });
  it("counts from chest height unless told otherwise", () => {
    const w = place([box(0, 0, 0.2, 10)]), s = solidOf(w.buildings, true);
    expect(lightAt(w, s, [0, 9.5, 0], { az: 180, high: 45 }, SUMMER, 0)).toBe("shade"); expect(lightAt(w, s, [0, 9.5, 0], { az: 180, high: 45 }, SUMMER)).toBe("sun");
  });
  it("shines into a courtyard at noon and not in the evening", () => {
    const p = square(0, 0, 10), w = place([{ b: 0, s: 6, p, f: [[roofOf(p, 6), roofOf(square(0, 0, 5), 6)]] }]);
    expect(at(w, 0, 0, 180, 70)).toBe("sun"); expect(at(w, 0, 0, 180, 30)).toBe("shade");
  });
  it("is dark with the sun down", () => expect(at(place(), 0, 0, 90, -2)).toBe("shade"));
  it("gives the same answer as walking the way in small steps", () => {
    let seed = 7; const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const boxes = Array.from({ length: 12 }, () => ({ x: r() * 120 - 60, y: r() * 120 - 60, r: 3 + r() * 6, h: 4 + r() * 20 })), w = place(boxes.map((b) => box(b.x, b.y, b.r, b.h))), solid = solidOf(w.buildings, true);
    let odd = 0, shade = 0;
    for (let i = 0; i < 400; i++) {
      const x = r() * 140 - 70, y = r() * 140 - 70, sun = { az: r() * 360, high: 5 + r() * 70 }, d = wayTo(sun);
      let dark = false; for (let s = 0.05; s < 300 && !dark; s += 0.05) { const px = x + d.x * s, py = y - d.z * s, pz = 1.4 + d.y * s; if (pz > 24) break; dark = boxes.some((b) => Math.abs(px - b.x) < b.r && Math.abs(py - b.y) < b.r && pz < b.h); }
      if (dark) shade++; if ((lightAt(w, solid, [x, y, 0], sun, SUMMER) === "shade") !== dark) odd++;
    }
    expect(shade).toBeGreaterThan(80); expect(odd).toBeLessThanOrEqual(2); // a step can jump over a corner
  });
});

describe("trees", () => {
  const w = place([], [oak(0, 0)]), pine = place([], [oak(0, 0, 0.05)]);
  it("shade in summer, thin branches in winter, nothing when switched off", () => {
    expect(at(w, 0, 0, 180, 65)).toBe("shade"); expect(at(w, 0, 0, 180, 65, WINTER)).toBe("branches"); expect(at(w, 0, 0, 180, 65, { ...WINTER, seasons: false })).toBe("shade"); expect(at(w, 0, 0, 180, 65, { ...SUMMER, trees: false })).toBe("sun");
  });
  it("evergreens keep their shade all year", () => { expect(evergreen(pine.trees[0])).toBe(true); expect(at(pine, 0, 0, 180, 65, WINTER)).toBe("shade"); });
  it("let low sun in under the crown", () => { expect(at(w, 0, 3, 180, 5, SUMMER, 1.4)).toBe("sun"); });
  it("have the crown's own shape: a tall dome over a shallow bowl", () => {
    const t = w.trees[0], level = (h: number, side: number) => meetsCrown(t, { x: side, y: h, z: 50 }, { x: 0, y: 0, z: -1 }, 1);
    expect(level(6, 3.95)).toBe(true); expect(level(11, 0)).toBe(true); expect(level(11, 3)).toBe(false); expect(level(12.1, 0)).toBe(false); expect(level(3.2, 0)).toBe(true); expect(level(2.9, 0)).toBe(false); expect(level(4, 3.5)).toBe(false);
  });
  it("don't shade what is behind the way to the sun", () => expect(at(w, 0, -20, 180, 30)).toBe("sun"));
});

describe("the season's leaves", () => {
  const t = place([], [oak(3, 4)]).trees[0], on = (doy: number, lat: number) => leafOn(t, doy, lat).leaf;
  it("in Oklahoma City are out by late April and gone by early December", () => expect([on(80, 35.5), on(112, 35.5), on(300, 35.5), on(337, 35.5)]).toEqual([false, true, true, false]));
  it("come later and go sooner farther north", () => { const a = leafDays(35)!, b = leafDays(45)!; expect(b.opens).toBeGreaterThan(a.opens + 30); expect(b.drops).toBeLessThan(a.drops - 20); });
  it("turn round south of the equator, and stay on near it", () => { expect([on(15, -34), on(200, -34)]).toEqual([true, false]); expect(on(15, 5)).toBe(true); expect(on(15, 61)).toBe(false); });
});

describe("a spot's day", () => {
  it("joins into stretches that fill the day with no gap", () => {
    const w = place([box(0, -15, 8, 12)]), day = sunDay(w, "2026-12-23", TZ), s = lightThrough(w, solidOf(w.buildings, true), [0, 5, 0], day.sunrise!, day.sunset!, WINTER);
    expect(s[0].from).toBe(day.sunrise); expect(s.at(-1)!.to).toBe(day.sunset);
    s.slice(1).forEach((x, i) => { expect(x.from).toBe(s[i].to); expect(x.light).not.toBe(s[i].light); });
    // South of the spot stands the building, so it is dark in the middle of the day and lit at both ends.
    expect(s.map((x) => x.light)).toEqual(["sun", "shade", "sun"]);
    const noon = momentOf("2026-12-23", 12 * 60 + 30, TZ); expect(s[1].from).toBeLessThan(noon); expect(s[1].to).toBeGreaterThan(noon); expect(sunAt(w, noon).high).toBeCloseTo(31.1, 0);
  });
});

describe("the view", () => {
  const c: Cam = { x: 0, y: 0, dist: 200, az: 0, tilt: 0 };
  it("follows the finger, whichever way the map is turned", () => {
    expect(pan(c, 100, 0, 800).x).toBeLessThan(0); expect(pan(c, 0, 100, 800).y).toBeGreaterThan(0); expect(pan({ ...c, az: 90 }, 0, 100, 800).x).toBeGreaterThan(0);
  });
  it("tells a lean from a zoom and a turn", () => {
    const two = (x1: number, y1: number, x2: number, y2: number) => twoOf({ x: x1, y: y1 }, { x: x2, y: y2 }), was = two(100, 300, 200, 300), lean = twoFingers({ ...c, tilt: 40 }, was, two(100, 270, 200, 270), 800), zoom = twoFingers(c, was, two(50, 300, 250, 300), 800), turned = twoFingers(c, two(100, 300, 300, 300), two(110, 265, 290, 335), 800);
    expect([lean.tilt, lean.dist]).toEqual([50.5, 200]); expect([zoom.tilt, zoom.dist]).toEqual([0, 100]); expect(turned.az).toBeCloseTo(-21.25, 1); expect(turned.tilt).toBe(0);
  });
  it("stays over the map and turns the short way", () => {
    expect(keepIn({ x: 999, y: -999, dist: 1, az: -10, tilt: 99 }, 100)).toEqual({ x: 96, y: -96, dist: 45, az: 350, tilt: 80 });
    expect(between({ ...c, az: 350 }, { ...c, az: 10 }, 1).az).toBeCloseTo(370); expect(between(c, { ...c, dist: 100 }, 0)).toEqual(c);
  });
});
