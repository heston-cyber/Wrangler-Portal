// A tree's crown: a dome from its edge up to its top, and a shallower bowl from the edge down to its underside. The dome is
// fitted to each tree's own laser points; one ball round the middle made crowns too tall at the edge and their shadows too
// long (checked against five dated aerial photos, step 1).
import type { Tree } from "./place";

type V = { x: number; y: number; z: number };

/** Does a ray from `o` along `d` (scene axes) pass through the crown? `fill` under 1 trims the thin outer twigs. */
export function meetsCrown(t: Tree, o: V, d: V, fill = 0.92): boolean {
  const mid = t.z + t.edge, half = (high: number, side: 1 | -1) => {
    const ax = (o.x - t.x) / t.r, ay = (o.y - mid) / high, az = (o.z + t.y) / t.r, dx = d.x / t.r, dy = d.y / high, dz = d.z / t.r;
    const A = dx * dx + dy * dy + dz * dz, B = ax * dx + ay * dy + az * dz, C = ax * ax + ay * ay + az * az - fill * fill, q = B * B - A * C;
    if (q < 0) return false;
    let a = Math.max(0, (-B - Math.sqrt(q)) / A), b = (-B + Math.sqrt(q)) / A;
    // Only the part of the way on this half's side of the edge counts.
    const cut = Math.abs(dy) > 1e-9 ? -ay / dy : null;
    if (cut === null) { if (ay * side < 0) return false; } else if (dy * side > 0) a = Math.max(a, cut); else b = Math.min(b, cut);
    return a < b;
  };
  return half(Math.max(0.3, t.top - t.edge), 1) || half(Math.max(0.2, t.edge - t.under), -1);
}

/** Few pulses reach the ground through an evergreen in winter. A guess from the scan, not a survey. */
export const evergreen = (t: Tree) => t.through < 0.2;

const MIDDLE = 35.5; // Oklahoma City, where the dates below were set
/**
 * The days of the year leaves open and drop, by how far from the equator: about four days later in spring and three days
 * earlier in autumn for each degree. South of the equator the year turns round. Null near the equator: always in leaf.
 */
export function leafDays(lat: number): { opens: number; drops: number } | null {
  const far = Math.abs(lat);
  if (far < 24) return null;
  const opens = Math.min(170, Math.max(45, 92 + (far - MIDDLE) * 4)), drops = Math.max(255, Math.min(345, 308 - (far - MIDDLE) * 3));
  return { opens, drops };
}
export type Leaf = { leaf: boolean; /** 0 evergreen, 1 summer, 1.5 new leaves, 2 to 3 autumn color. */ tint: number };
export function leafOn(t: Tree, doy: number, lat: number, seasons = true): Leaf {
  if (evergreen(t)) return { leaf: true, tint: 0 };
  const days = leafDays(lat);
  if (!seasons || !days) return { leaf: true, tint: 1 };
  const d = lat < 0 ? ((doy + 182 - 1) % 365) + 1 : doy, own = (((t.x * 7.3 + t.y * 3.1) % 1) + 1) % 1; // no two trees turn on the same day
  if (d < days.opens + own * 16 || d > days.drops + own * 24) return { leaf: false, tint: 1 };
  const turning = days.drops - 20;
  return { leaf: true, tint: d > turning ? 2 + Math.min(1, (d - turning) / 20) * own : d < days.opens + 23 ? 1.5 : 1 };
}
