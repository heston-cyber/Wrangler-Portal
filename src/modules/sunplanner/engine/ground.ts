// The flat map that lies on the ground: land, roads, street names, and contour lines for the outdoor look.
import type { P2, Place } from "./place";

export type Look = "streets" | "outdoor" | "aerial";
export const LOOKS = {
  streets: { base: "#ebe6dc", road: "#ffffff", edge: "#cfc7b9", foot: "#ddd5c7", park: "#d3dcbf", water: "#a9cbdc", lot: "#e4ddd0", text: "#4a443c" },
  outdoor: { base: "#e4e6d2", road: "#fbf8ee", edge: "#bcb79d", foot: "#c79a62", park: "#b9cf9c", water: "#8fc0da", lot: "#dcdcc6", text: "#3d4230" },
};
/** The color past the map's edge. */
export const edgeColor = (look: Look) => (look === "aerial" ? "#8d877e" : LOOKS[look].base);
const WIDTH: Record<string, number> = { motorway: 16, primary: 15, secondary: 13, tertiary: 11, residential: 8, unclassified: 8, service: 4, tram: 2, rail: 2, pedestrian: 5, cycleway: 2, footway: 1.6, path: 1.6 };
const widthOf = (c: string) => WIDTH[c] ?? 6;
const SHORT: Array<[RegExp, string]> = [[/Northwest/, "NW"], [/Northeast/, "NE"], [/Southwest/, "SW"], [/Southeast/, "SE"], [/North /, "N "], [/South /, "S "], [/West /, "W "], [/East /, "E "], [/Street$/, "St"], [/Avenue$/, "Ave"], [/Boulevard$/, "Blvd"], [/Drive$/, "Dr"]];
export const shortName = (n: string) => SHORT.reduce((s, [a, b]) => s.replace(a, b), n);

export function paintGround(w: Place, look: Look, size: number, photo?: CanvasImageSource | null): HTMLCanvasElement {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const x = c.getContext("2d")!, k = size / (2 * w.half), P = (p: P2): P2 => [(p[0] + w.half) * k, (w.half - p[1]) * k], aerial = look === "aerial" && !!photo, L = LOOKS[look === "aerial" ? "streets" : look];
  const trace = (pts: P2[]) => { x.beginPath(); pts.forEach((p, i) => (i ? x.lineTo(...P(p)) : x.moveTo(...P(p)))); };
  x.fillStyle = L.base; x.fillRect(0, 0, size, size); x.lineJoin = x.lineCap = "round";
  if (aerial) { x.drawImage(photo, 0, 0, size, size); x.fillStyle = "rgba(255,240,215,.2)"; x.fillRect(0, 0, size, size); }
  else {
    for (const a of w.land) {
      const fill = a.c === "water" ? L.water : /park|grass|garden|pitch|playground|cemetery|flower|orchard|green/.test(a.c) ? L.park : /commercial|retail|industrial|brown|construction|school|college/.test(a.c) ? L.lot : null;
      if (fill) { trace(a.p); x.closePath(); x.fillStyle = fill; x.fill(); }
    }
    if (look === "outdoor") contours(w, x, P, k);
    const line = (p: P2[], width: number, color: string, dash: number[] = []) => { trace(p); x.setLineDash(dash); x.lineWidth = width * k; x.strokeStyle = color; x.stroke(); };
    const broad = w.roads.filter((r) => widthOf(r.c) >= 3).sort((a, b) => widthOf(a.c) - widthOf(b.c));
    for (const r of w.roads) if (widthOf(r.c) < 3) line(r.p, r.c === "rail" ? 1 : widthOf(r.c), r.c === "rail" ? "#9a9286" : L.foot, look === "outdoor" && /foot|path/.test(r.c) ? [3 * k, 3 * k] : []);
    for (const r of broad) line(r.p, widthOf(r.c) + 1.4, L.edge);
    for (const r of broad) line(r.p, widthOf(r.c), L.road);
  }
  x.setLineDash([]); names(w, x, P, k, aerial ? null : L.text);
  return c;
}

/** Street names along their streets, not too close to the same name. */
function names(w: Place, x: CanvasRenderingContext2D, P: (p: P2) => P2, k: number, color: string | null) {
  const said: Record<string, P2[]> = {}, big = w.half > 500, size = big ? 11 : 7;
  x.textAlign = "center"; x.textBaseline = "middle"; x.font = `600 ${size * k}px Inter, sans-serif`; x.lineWidth = size * k * 0.22;
  for (const r of w.roads.filter((q) => q.n && widthOf(q.c) > 5).sort((a, b) => b.p.length - a.p.length)) {
    const name = shortName(r.n), need = Math.min(name.length * size * 0.56, 70);
    for (let i = 1; i < r.p.length; i++) {
      const a = r.p[i - 1], b = r.p[i];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < need) continue;
      const m: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], near = (said[name] ??= []);
      if (near.some((q) => Math.hypot(q[0] - m[0], q[1] - m[1]) < (big ? 300 : 190))) continue;
      near.push(m);
      let way = Math.atan2(-(b[1] - a[1]), b[0] - a[0]);
      if (way > Math.PI / 2 || way <= -Math.PI / 2) way += Math.PI; // never upside down
      x.save(); x.translate(...P(m)); x.rotate(way);
      x.strokeStyle = color ? "rgba(255,255,255,.9)" : "rgba(0,0,0,.6)"; x.strokeText(name, 0, 0); x.fillStyle = color ?? "#fff"; x.fillText(name, 0, 0);
      x.restore(); break;
    }
  }
}

/** Lines of equal height, a meter apart, every fifth one stronger. */
function contours(w: Place, x: CanvasRenderingContext2D, P: (p: P2) => P2, k: number) {
  const n = w.grid, s = (2 * w.half) / (n - 1), at = (i: number, j: number) => w.ground[j * n + i] / 10;
  let lo = Infinity, hi = -Infinity;
  for (const g of w.ground) { lo = Math.min(lo, g / 10); hi = Math.max(hi, g / 10); }
  const step = Math.max(1, Math.ceil((hi - lo) / 60)); // steep country would take minutes to draw line by line
  x.strokeStyle = "rgba(140,105,60,.5)";
  for (let h = Math.ceil(lo / step) * step; h < hi; h += step) {
    x.beginPath(); x.lineWidth = ((h / step) % 5 ? 0.5 : 1.1) * k;
    for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
      const c: P2[] = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]], hit: P2[] = [];
      for (let e = 0; e < 4; e++) {
        const a = c[e], b = c[(e + 1) % 4], u = at(...a), v = at(...b);
        if ((u < h) !== (v < h)) { const f = (h - u) / (v - u); hit.push(P([(a[0] + (b[0] - a[0]) * f) * s - w.half, (a[1] + (b[1] - a[1]) * f) * s - w.half])); }
      }
      for (let e = 0; e + 1 < hit.length; e += 2) { x.moveTo(...hit[e]); x.lineTo(...hit[e + 1]); }
    }
    x.stroke();
  }
}
