// The area a spot is on, as the page and the crew's page use it: the map maker's gzip file opened and checked, what the
// map was made from, and the place's time zone.
import { readPlace, type Place } from "./engine/place";
import { placeOnMap, type Point } from "./find";

/** `scan`: the laser scan the roofs and trees came from; null means plain blocks. `summer`: flown with the leaves on.
 *  `fresh`: buildings newer than the scan. `unknown`: buildings nobody has given a height. */
export type Source = { scan: string | null; date: string | null; summer: boolean; fresh: number; unknown: number };
export type Area = { w: Place; source: Source; zone: string };

export const JUNK = "This map didn't arrive whole. Try again.";
const count = (v: unknown) => (typeof v === "number" && v > 0 ? Math.round(v) : 0), words = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 80) : null);

/** The zone when this browser knows it, or the whole hours from the longitude: an older browser throws on a new name. */
export function zoneHere(zone: string, lng: number): string {
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return zone; } catch { const h = Math.round(lng / 15); return h ? `Etc/GMT${h > 0 ? "-" : "+"}${Math.abs(h)}` : "UTC"; }
}

export async function openArea({ zone, file }: { zone: string; file: ArrayBuffer }): Promise<Area> {
  try {
    const text = await new Response(new Response(file).body!.pipeThrough(new DecompressionStream("gzip"))).text(), d = JSON.parse(text) as Record<string, unknown>, s = (d.source ?? {}) as Record<string, unknown>;
    const w = readPlace(d.map, d.buildings, d.trees), date = words(s.date);
    return { w, zone: zoneHere(zone, w.lng), source: { scan: words(s.scan), date: date && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : null, summer: s.summer === true, fresh: count(s.new), unknown: count(s.unknown) } };
  } catch { throw new Error(JUNK); }
}

// The last few areas stay here, so going back to one doesn't ask the server again.
const kept: Area[] = [];
export function keep(a: Area) { const i = kept.findIndex((x) => same(x.w, a.w)); if (i >= 0) kept.splice(i, 1); kept.unshift(a); kept.length = Math.min(kept.length, 4); return a; }
export const same = (a: Point, b: Point) => Math.abs(a.lat - b.lat) < 1e-5 && Math.abs(a.lng - b.lng) < 1e-5;
/** An area that's here already: this very one (`middle`), or one with the spot well inside it. */
export const keptArea = (p: Point, middle = false): Area | null => kept.find((x) => { if (middle) return same(x.w, p); const at = placeOnMap(x.w, p); return Math.max(Math.abs(at.x), Math.abs(at.y)) < x.w.half * 0.6; }) ?? null;
/** For another sign-in or business: nothing carries over. */
export const forget = () => { kept.length = 0; };

const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
/** What the map was made from, and how far to trust it. */
export function aboutArea({ source: s }: Area): string[] {
  const n = (k: number, one: string, many: string) => (k === 1 ? one : many.replace("#", String(k)));
  if (!s.scan) return ["Plain blocks: no laser scan here yet. Heights are rough.", ...(s.unknown ? [n(s.unknown, "One building has no known height and is drawn 13 ft tall.", "# buildings have no known height and are drawn 13 ft tall.")] : [])];
  return [
    `Roofs and trees from a laser scan${s.date ? ` flown ${day(s.date)}` : ""}. Tree shadows can be a few feet off, more where the scan is old.`,
    ...(s.summer ? ["The scan was flown in summer, so evergreens can't be told apart here: all trees go bare in winter."] : []),
    ...(s.fresh ? [n(s.fresh, "One building is newer than the scan, so its height is rough.", "# buildings are newer than the scan, so their heights are rough.")] : []),
  ];
}
