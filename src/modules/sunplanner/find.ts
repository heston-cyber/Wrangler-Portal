// What a person typed in Sun Planner's search: a point, something on this map, or an address to look up. The address itself
// goes through the server's Census lookup (convex/lib/weather.ts), which only knows US street addresses.
import type { Place } from "./engine/place";

export type Point = { lat: number; lng: number };
export type Match = { name: string; kind: "Building" | "Street"; x: number; y: number };

const NUMBER = String.raw`([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*([NSEW])?`;
const PAIR = new RegExp(String.raw`^\s*${NUMBER}\s*[,\s]\s*${NUMBER}\s*$`, "i");
const DMS = String.raw`(\d{1,3})\s*°\s*(\d{1,2})\s*['′’]\s*(?:(\d{1,2}(?:\.\d+)?)\s*(?:["″”]|''))?\s*`;
const DMS_PAIR = new RegExp(String.raw`^\s*${DMS}([NS])[,\s]*${DMS}([EW])\s*$`, "i");

/** "35.4676, -97.5164", "35.4676° N, 97.5164° W" or 35°28'3"N 97°30'59"W. Null when it isn't a point on Earth. */
export function pointIn(text: string): Point | null {
  const d = text.match(DMS_PAIR);
  if (d) {
    const deg = (i: number) => Number(d[i]) + Number(d[i + 1]) / 60 + Number(d[i + 2] ?? 0) / 3600;
    return onEarth(deg(1) * (/s/i.test(d[4]) ? -1 : 1), deg(5) * (/w/i.test(d[8]) ? -1 : 1));
  }
  const m = text.match(PAIR);
  if (!m) return null;
  const [a, aSide, b, bSide] = [Number(m[1]), m[2]?.toUpperCase(), Number(m[3]), m[4]?.toUpperCase()];
  if (!aSide !== !bSide) return null;
  // Two whole numbers with no letters are more likely the start of an address, such as "100 23".
  if (!aSide) return m[1].includes(".") || m[3].includes(".") || text.includes(",") ? onEarth(a, b) : null;
  const up = "NS".includes(aSide), signed = (v: number, side: string) => Math.abs(v) * ("SW".includes(side) ? -1 : 1);
  if (up === "NS".includes(bSide!)) return null;
  return up ? onEarth(signed(a, aSide), signed(b, bSide!)) : onEarth(signed(b, bSide!), signed(a, aSide));
}
const onEarth = (lat: number, lng: number): Point | null => (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null);

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Buildings and streets on the map whose name has the words typed. A name that starts with them comes first. */
export function onMap(w: Place, text: string, most = 7): Match[] {
  const q = plain(text.trim()), seen = new Set<string>(), out: Array<Match & { first: boolean }> = [];
  if (!q) return [];
  const add = (name: string | undefined, kind: Match["kind"], [x, y]: [number, number]) => {
    if (!name || seen.has(name)) return;
    const n = plain(name);
    if (n.includes(q)) { seen.add(name); out.push({ name, kind, x, y, first: n.startsWith(q) }); }
  };
  for (const b of w.buildings) add(b.n, "Building", b.mid);
  for (const r of w.roads) add(r.n, "Street", r.p[r.p.length >> 1]);
  return out.sort((a, b) => Number(b.first) - Number(a.first)).slice(0, most).map(({ first: _, ...m }) => m);
}

/** Where a point is on this map, in meters from its middle, and whether it is on it at all. */
export function placeOnMap(w: Pick<Place, "lat" | "lng" | "half">, p: Point): { x: number; y: number; on: boolean } {
  const wide = ((p.lng - w.lng + 540) % 360) - 180, x = wide * 111_320 * Math.cos((w.lat * Math.PI) / 180), y = (p.lat - w.lat) * 111_195;
  return { x, y, on: Math.max(Math.abs(x), Math.abs(y)) < w.half * 0.96 };
}
