// Buildings as triangles: every roof face stands on its own walls. The drawing and the sun test use the same triangles, so
// what a person sees and what they are told can't differ. Triangles are in the scene's axes: x east, y up, z south.
import { ShapeUtils, Vector2 } from "three";
import type { Building, P3 } from "./place";

export type Solid = { /** Nine numbers a triangle. */ tris: number[]; /** Where each building starts, and the end. */ at: number[]; /** For each triangle: is it roof? */ roof: boolean[]; /** Six numbers a roof edge. */ lines: number[] };

/** `detailed` uses the roofs from the scan; without it each building is a plain block of the map's height. */
export function solidOf(buildings: Building[], detailed: boolean): Solid {
  const out: Solid = { tris: [], at: [0], roof: [], lines: [] };
  for (const b of buildings) {
    // Walls go a meter into the ground, so a slope never shows a gap.
    if (detailed) for (const f of b.f) prism(out, f, b.b - 1);
    else prism(out, [b.p.map(([x, y]): P3 => [x, y, b.b + (b.s || 4)])], b.b - 1);
    out.at.push(out.tris.length);
  }
  return out;
}

function prism(out: Solid, rings: P3[][], foot: number) {
  const flat = rings.map((r) => r.map((p) => new Vector2(p[0], p[1]))), all = rings.flat();
  const put = (p: P3, z: number) => out.tris.push(p[0], z, -p[1]);
  // Every roof triangle is turned to face up, whichever way round the outline came.
  for (const [a, b, c] of ShapeUtils.triangulateShape(flat[0], flat.slice(1))) {
    const [p, q, r] = [all[a], all[b], all[c]], up = (q[0] - p[0]) * (r[1] - p[1]) > (q[1] - p[1]) * (r[0] - p[0]);
    for (const v of up ? [p, q, r] : [p, r, q]) put(v, v[2]);
    out.roof.push(true);
  }
  for (const r of rings) r.forEach((p, i) => {
    const q = r[(i + 1) % r.length];
    put(p, foot); put(q, foot); put(q, q[2]); put(p, foot); put(q, q[2]); put(p, p[2]);
    out.roof.push(false, false);
    out.lines.push(p[0], p[2] + 0.04, -p[1], q[0], q[2] + 0.04, -q[1]);
  });
}
