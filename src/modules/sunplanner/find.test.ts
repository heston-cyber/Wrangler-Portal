import { describe, expect, it } from "vitest";
import { onMap, placeOnMap, pointIn } from "./find";
import { readPlace } from "./engine/place";

describe("a typed point", () => {
  it.each(["35.4676, -97.5164", "35.4676 -97.5164", " 35.4676° N, 97.5164° W ", "97.5164 W, 35.4676 N"])("reads %s", (t) => expect(pointIn(t)).toEqual({ lat: 35.4676, lng: -97.5164 }));
  it("reads degrees, minutes and seconds", () => {
    const p = pointIn(`33°51'31"S 151°12'32"E`)!;
    expect(p.lat).toBeCloseTo(-33.8586, 4); expect(p.lng).toBeCloseTo(151.2089, 4);
  });
  it.each(["", "3022 Paseo", "100 23", "95.1, 10.2", "10.5, 200.5", "35.4 N, 97.5", "35.4 N, 97.5 S", "2829 N Walker Ave, 73103"])("leaves %s for the address search", (t) => expect(pointIn(t)).toBeNull());
});

const box = (x: number, n?: string) => ({ b: 0, s: 5, h: 5, p: [[x, 0], [x + 9, 0], [x + 9, 9], [x, 9]], n });
const w = readPlace({ lat: 35.5, lng: -97.5, half: 400, grid: 2, ground: [0, 0, 0, 0], land: [], roads: [{ c: "residential", n: "North Café Street", p: [[0, 0], [5, 5], [9, 9]] }, { c: "residential", n: "North Café Street", p: [[0, 0], [1, 1]] }] }, [box(0, "The Paseo Café"), box(20, "Café Central"), box(40)], []);

describe("names on the map", () => {
  it("finds buildings and streets once each, whatever the accents, best start first", () => expect(onMap(w, "cafe").map((m) => [m.name, m.kind])).toEqual([["Café Central", "Building"], ["The Paseo Café", "Building"], ["North Café Street", "Street"]]));
  it("gives the middle of what it found", () => expect(onMap(w, "north")[0]).toMatchObject({ x: 5, y: 5 }));
  it("finds nothing for nothing", () => expect([onMap(w, " "), onMap(w, "zzz")]).toEqual([[], []]));
});

describe("a point on the map", () => {
  it("is where it should be, and says when it is off the map", () => {
    const a = placeOnMap(w, { lat: 35.501, lng: -97.501 });
    expect(a.x).toBeCloseTo(-90.6, 0); expect(a.y).toBeCloseTo(111.2, 0); expect(a.on).toBe(true);
    expect(placeOnMap(w, { lat: 35.51, lng: -97.5 }).on).toBe(false);
    expect(placeOnMap({ lat: 0, lng: 179.999, half: 400 }, { lat: 0, lng: -179.999 }).on).toBe(true);
  });
});
