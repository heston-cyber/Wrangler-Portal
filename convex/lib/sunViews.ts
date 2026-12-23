// C-168, Sun Planner: what a saved view is, and getting an area from WP's map maker (infra/sunplanner). Shared by the
// team's side (sunPlanner.ts) and the crew's (vendorSun.ts). Nothing here logs a spot, and no answer says why the map
// maker refused: its address has the spot in it, and its key is in the request.
import { ConvexError, v, type Infer } from "convex/values";
import zoneAt from "@photostructure/tz-lookup";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { label } from "./bookingRows";
import { drawn } from "./sunShape";

type Ctx = QueryCtx | MutationCtx;
export const MAX_VIEWS = 500, GONE = "That view isn't here any more.";
const MAKER = "https://areas.wranglerportal.com/area", WAIT_MS = 180_000, MAX_BYTES = 12_000_000;

const all = v.object(drawn);
export type Drawn = Infer<typeof all>;

const within = (n: number, a: number, b: number) => Number.isFinite(n) && n >= a && n <= b;
export const onEarth = (p: { lat: number; lng: number }) => within(p.lat, -84, 84) && within(p.lng, -180, 180); // the map maker's own limits
export const words = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** The place's time zone, from a table that comes with WP: nothing is asked of anyone. */
export const zoneOf = (p: { lat: number; lng: number }): string => zoneAt(p.lat, p.lng);

export function cleanDrawn(a: Drawn) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(a.date) ? new Date(`${a.date}T12:00:00Z`) : null, c = a.camera;
  const good = onEarth(a) && onEarth(a.middle) && Math.abs(a.lat - a.middle.lat) < 0.02 // the spot is on the area
    && Math.abs(((a.lng - a.middle.lng + 540) % 360) - 180) * Math.cos((a.lat * Math.PI) / 180) < 0.02 && within(a.up, -1000, 1000)
    && !!day && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(a.date) && within(a.minute, 0, 1439.999)
    && within(c.x, -2000, 2000) && within(c.y, -2000, 2000) && within(c.dist, 1, 10_000) && within(c.az, -720, 720) && within(c.tilt, 0, 90);
  if (!good) throw new ConvexError("That view can't be saved.");
  return { lat: a.lat, lng: a.lng, up: a.up, about: words(a.about, 120) || undefined, middle: a.middle, date: a.date, minute: Math.floor(a.minute), camera: c, layers: a.layers, zone: zoneOf(a) };
}

export async function shootLine(ctx: Ctx, s: Doc<"shoots">) {
  const p = s.projectId ? await ctx.db.get("projects", s.projectId) : null;
  return { id: s._id, name: p ? label(p) : "Shoot on its own", date: s.date, call: s.call, wrap: s.wrap ?? null };
}
/** A view as a page or a phone gets it. */
export const showView = (x: Doc<"sunViews">, shoot: Awaited<ReturnType<typeof shootLine>> | null) => ({
  id: x._id, name: x.name, lat: x.lat, lng: x.lng, up: x.up, about: x.about ?? null, middle: x.middle, zone: x.zone, date: x.date, minute: x.minute,
  camera: x.camera, layers: x.layers, shoot, by: x.by, changedBy: x.lastBy ?? x.by, at: x.at,
});

const again = "The map maker isn't answering. Try again in a minute.";
/** The area a spot is on, as the map maker's own gzip file. */
export async function fetchArea(p: { lat: number; lng: number }, f: typeof fetch = fetch): Promise<ArrayBuffer> {
  const key = process.env.SUNPLANNER_KEY?.trim();
  if (!key) throw new ConvexError("Sun Planner isn't set up yet.");
  let status = 0, file: ArrayBuffer | null = null;
  try {
    // Never follow a redirect: the key would go wherever it pointed.
    const r = await f(`${MAKER}?lat=${p.lat}&lng=${p.lng}`, { headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(WAIT_MS) });
    status = r.status;
    if (r.ok) file = await r.arrayBuffer();
  } catch { throw new ConvexError(again); } // what went wrong would name the spot
  if (status === 401) throw new ConvexError("Sun Planner's key doesn't match the map maker's.");
  if (status === 400) throw new ConvexError("There's no map for that place.");
  if (!file) throw new ConvexError(status === 502 ? "This area couldn't be made just now. Try again in a minute." : again);
  const h = new Uint8Array(file, 0, Math.min(2, file.byteLength));
  if (h[0] !== 0x1f || h[1] !== 0x8b || file.byteLength > MAX_BYTES) throw new ConvexError(again);
  return file;
}
