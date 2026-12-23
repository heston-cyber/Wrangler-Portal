// C-168: what a saved Sun Planner view holds (schema.ts keeps it, sunPlanner.ts takes it).
import { v } from "convex/values";

export const point = v.object({ lat: v.number(), lng: v.number() });
/** How the map is looked at: `x` and `y` in meters east and north of `middle`, as the engine's own camera. */
export const camera = v.object({ x: v.number(), y: v.number(), dist: v.number(), az: v.number(), tilt: v.number() });
export const layers = v.object({ look: v.union(v.literal("streets"), v.literal("outdoor"), v.literal("aerial")), detailed: v.boolean(), trees: v.boolean(), seasons: v.boolean(), path: v.boolean(), beam: v.boolean(), hold: v.boolean() });
/** What's drawn. `lat`, `lng`: the spot, `up` meters over the area's ground (a roof). `middle`: the middle of the area it
 *  was drawn on, which is what brings the same area back. `minute`: the time there, in minutes after midnight. */
export const drawn = { lat: v.number(), lng: v.number(), up: v.number(), about: v.optional(v.string()), middle: point, date: v.string(), minute: v.number(), camera, layers };
