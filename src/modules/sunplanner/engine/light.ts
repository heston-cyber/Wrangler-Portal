// Is a spot in the sun? One straight line from the spot to the sun, tested against every wall, roof and tree on the way.
import { leafOn, meetsCrown } from "./crown";
import type { Place } from "./place";
import type { Solid } from "./solid";
import { sunAt, type SunAt } from "../sun";

const RAD = Math.PI / 180, MIN = 60_000;
export type Light = "sun" | "branches" | "shade";
export type Stretch = { light: Light; from: number; to: number };
/** A spot: east, north and the height of what it stands on. */
export type Spot = [number, number, number];
export type Choice = { trees: boolean; seasons: boolean; /** Day of the year, for the leaves. */ doy: number };
type V = { x: number; y: number; z: number };

/** The way to the sun, in the scene's axes. */
export const wayTo = (s: Pick<SunAt, "az" | "high">): V => ({ x: Math.sin(s.az * RAD) * Math.cos(s.high * RAD), y: Math.sin(s.high * RAD), z: -Math.cos(s.az * RAD) * Math.cos(s.high * RAD) });
/** The sun is up from when its top edge shows, with its middle still this far under the horizon. */
const LOWEST = -0.45;
/** Chest height: what the light on a person is about. */
export const CHEST = 1.4;

function hits(o: V, d: V, t: number[], i: number): boolean { // Möller and Trumbore
  const ax = t[i], ay = t[i + 1], az = t[i + 2], e1x = t[i + 3] - ax, e1y = t[i + 4] - ay, e1z = t[i + 5] - az, e2x = t[i + 6] - ax, e2y = t[i + 7] - ay, e2z = t[i + 8] - az;
  const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x, det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-9) return false;
  const tx = o.x - ax, ty = o.y - ay, tz = o.z - az, u = (tx * px + ty * py + tz * pz) / det;
  if (u < 0 || u > 1) return false;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x, v = (d.x * qx + d.y * qy + d.z * qz) / det;
  return v >= 0 && u + v <= 1 && (e2x * qx + e2y * qy + e2z * qz) / det > 0.05;
}

/** The light on a spot with the sun there. `up` is how far over the ground it is looked at. */
export function lightAt(w: Place, solid: Solid, spot: Spot, sun: Pick<SunAt, "az" | "high">, pick: Choice, up = CHEST): Light {
  if (sun.high < LOWEST) return "shade";
  const d = wayTo({ az: sun.az, high: Math.max(sun.high, 0.1) }), o = { x: spot[0], y: spot[2] + up, z: -spot[1] }, flat = Math.hypot(d.x, d.z) || 1e-6;
  for (let k = 0; k < w.buildings.length; k++) {
    const b = w.buildings[k], ox = b.mid[0] - o.x, oz = -b.mid[1] - o.z, along = (ox * d.x + oz * d.z) / flat, off = Math.abs(ox * d.z - oz * d.x) / flat;
    if (off > b.reach || along < -b.reach || o.y + ((along - b.reach) / flat) * d.y > b.top) continue;
    for (let i = solid.at[k]; i < solid.at[k + 1]; i += 9) if (hits(o, d, solid.tris, i)) return "shade";
  }
  let thin = false;
  if (pick.trees) for (const t of w.trees) {
    if (!meetsCrown(t, o, d)) continue;
    if (leafOn(t, pick.doy, w.lat, pick.seasons).leaf) return "shade";
    thin = true;
  }
  return thin ? "branches" : "sun";
}

/** The spot's light from one moment to another, in stretches, worked out every `step` minutes. */
export function lightThrough(w: Place, solid: Solid, spot: Spot, from: number, to: number, pick: Choice, step = 5): Stretch[] {
  const out: Stretch[] = [];
  for (let t = from; t < to; t += step * MIN) {
    const end = Math.min(to, t + step * MIN), light = lightAt(w, solid, spot, sunAt(w, (t + end) / 2), pick), last = out.at(-1);
    if (last?.light === light) last.to = end; else out.push({ light, from: t, to: end });
  }
  return out;
}
