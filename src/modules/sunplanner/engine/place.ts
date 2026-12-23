// A place's data: the ground, roads, buildings and trees worked out from the maps and the laser scan. It comes from
// outside the app, so it is checked once here, and a part that makes no sense is left out rather than drawn wrong.
export type P2 = [number, number];
export type P3 = [number, number, number];
export type Road = { c: string; n: string; p: P2[] };
export type Land = { c: string; n: string; p: P2[] };
/** `b` is the foot's height, `s` the height the map data gives (0 when unknown), `p` the outline, `f` the roof's faces, each an outline and its holes. */
export type RawBuilding = { b: number; s: number; h: number; p: P2[]; f: P3[][][]; n?: string; new?: 1 };
/** Also the middle, the reach from it and the highest point, so far buildings are passed over fast. */
export type Building = RawBuilding & { mid: P2; reach: number; top: number };
/** x, y, ground, top, underside, radius, share of the laser that got through, and how high the crown's edge is. */
export type Tree = { x: number; y: number; z: number; top: number; under: number; r: number; through: number; edge: number };
export type Place = { lat: number; lng: number; half: number; grid: number; ground: number[]; roads: Road[]; land: Land[]; buildings: Building[]; trees: Tree[] };

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const points = (v: unknown, size: number): v is number[][] => Array.isArray(v) && v.every((p) => Array.isArray(p) && p.length >= size && p.slice(0, size).every(num));
const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 120) : "");
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);

/** Throws when there is no usable ground. Leaves out single buildings, trees and roads that are broken. */
export function readPlace(map: unknown, buildings: unknown, trees: unknown): Place {
  const m = (map ?? {}) as Record<string, unknown>;
  const { lat, lng, half, grid, ground } = m;
  if (!num(lat) || !num(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error("This place has no position.");
  if (!num(half) || half <= 0 || !num(grid) || grid < 2 || !Array.isArray(ground) || ground.length !== grid * grid || !ground.every(num)) throw new Error("This place has no ground.");
  const lines = (v: unknown, least: number) => list(v).filter((r) => points(r.p, 2) && (r.p as P2[]).length >= least).map((r) => ({ c: text(r.c), n: text(r.n), p: r.p as P2[] }));
  return {
    lat, lng, half, grid, ground, roads: lines(m.roads, 2), land: lines(m.land, 3),
    buildings: list(buildings).flatMap((b) => readBuilding(b) ?? []),
    trees: (Array.isArray(trees) ? trees : []).flatMap((t) => readTree(t) ?? []),
  };
}

function readBuilding(b: Record<string, unknown>): Building | null {
  if (!num(b.b) || !points(b.p, 2) || b.p.length < 3) return null;
  const s = num(b.s) && b.s > 0 ? b.s : 0, p = b.p as P2[];
  const faces = (Array.isArray(b.f) ? b.f : []).filter((f): f is P3[][] => Array.isArray(f) && f.length > 0 && f.every((r) => points(r, 3) && r.length >= 3));
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const foot = b.b, block = foot + (s || 4), f = faces.length ? faces : [[p.map(([x, y]): P3 => [x, y, block])]];
  return {
    b: foot, s, h: num(b.h) ? b.h : s || 4, p, f, ...(text(b.n) && { n: text(b.n) }), ...(b.new ? { new: 1 as const } : {}),
    mid: [(x0 + x1) / 2, (y0 + y1) / 2], reach: Math.hypot(x1 - x0, y1 - y0) / 2 + 0.5, top: Math.max(block, ...f.flatMap((r) => r[0].map((q) => q[2]))),
  };
}

function readTree(t: unknown): Tree | null {
  if (!Array.isArray(t) || t.length < 7 || !t.slice(0, 7).every(num)) return null;
  const [x, y, z, top, low, r, through] = t as number[];
  if (r <= 0 || top <= 0) return null;
  const under = Math.min(Math.max(0, low), top - 0.6), edge = num(t[7]) ? t[7] : (top + under) / 2;
  return { x, y, z, top, under, r, through, edge: Math.min(Math.max(edge, under + 0.2), top - 0.3) };
}

/** The ground's height at a point; past the edge, the edge's. */
export function groundAt(w: Pick<Place, "grid" | "half" | "ground">, x: number, y: number): number {
  const n = w.grid, s = (2 * w.half) / (n - 1), at = (v: number) => Math.min(n - 1.001, Math.max(0, (v + w.half) / s)), i = at(x), j = at(y), a = Math.floor(i), b = Math.floor(j), g = w.ground;
  const row = (k: number) => g[k * n + a] + (g[k * n + a + 1] - g[k * n + a]) * (i - a);
  return (row(b) + (row(b + 1) - row(b)) * (j - b)) / 10;
}
