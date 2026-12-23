// Where the map is looked at from, and what fingers and the mouse do to it. No screen in here, so it can be tested.
import { turn } from "../sun";

/** The point looked at (east, north), how far away, the way it looks, and the lean from straight down. */
export type Cam = { x: number; y: number; dist: number; az: number; tilt: number };
const RAD = Math.PI / 180, clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
export const LENS = 38; // degrees, top to bottom

export function keepIn(c: Cam, half: number): Cam {
  const m = half * 0.96;
  return { x: clamp(c.x, -m, m), y: clamp(c.y, -m, m), dist: clamp(c.dist, 45, half * 3.2), az: turn(c.az), tilt: clamp(c.tilt, 0, 80) };
}
/** The map follows the finger. */
export function pan(c: Cam, dx: number, dy: number, screen: number): Cam {
  const k = (2 * c.dist * Math.tan((LENS / 2) * RAD)) / screen, a = c.az * RAD, ahead = (dy * k) / Math.max(0.35, Math.cos(c.tilt * RAD)), side = -dx * k;
  return { ...c, x: c.x + Math.cos(a) * side + Math.sin(a) * ahead, y: c.y - Math.sin(a) * side + Math.cos(a) * ahead };
}
export type Two = { x: number; y: number; apart: number; angle: number };
export const twoOf = (a: { x: number; y: number }, b: { x: number; y: number }): Two => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, apart: Math.hypot(a.x - b.x, a.y - b.y), angle: Math.atan2(b.y - a.y, b.x - a.x) / RAD });
/** Two fingers up or down together lean the map. Anything else zooms, turns and moves it. */
export function twoFingers(c: Cam, was: Two, now: Two, screen: number): Cam {
  const dy = now.y - was.y;
  if (Math.abs(dy) > 2 * Math.abs(now.apart - was.apart) && Math.abs(dy) > 2 * Math.abs(now.x - was.x)) return { ...c, tilt: c.tilt - dy * 0.35 };
  const turned = ((now.angle - was.angle + 540) % 360) - 180;
  return pan({ ...c, dist: (c.dist * was.apart) / Math.max(20, now.apart), az: c.az - turned }, now.x - was.x, dy, screen);
}
/** Part of the way from one view to another, turning the short way. */
export function between(a: Cam, b: Cam, k: number): Cam {
  const e = 1 - (1 - clamp(k, 0, 1)) ** 3, m = (u: number, v: number) => u + (v - u) * e, d = ((((b.az - a.az + 540) % 360) + 360) % 360) - 180;
  return { x: m(a.x, b.x), y: m(a.y, b.y), dist: m(a.dist, b.dist), az: a.az + d * e, tilt: m(a.tilt, b.tilt) };
}
