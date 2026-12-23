// C-174 (Heston, Dec 23): "I want everywhere in the app and Mac app that use a calendar view to use the calendar that we
// have already made as the main calendar ... By default, it will only have the Shoots calendar enabled ... but can operate
// the calendar the exact same way that you can in the main calendar view." Each part of WP opens the main calendar in its
// own place with only its own things on, and remembers what's switched on there for itself: the main calendar's choice
// never changes with it. The pure half; Calendar.tsx draws it.
import { PLATFORMS, type Platform } from "../../../convex/lib/posts";
import { placeKey } from "../../lib/place";

export type Part = "tasks" | "marketing" | "shoots";
export type Layers = { shoots: boolean; dates: boolean; tasks: boolean; projects: boolean; social?: boolean }; // social: Marketing's posts (MK3), off until turned on
/** What a part shows. cals: the Google and Apple calendars on there, by id; null until one is switched. */
export type PartShown = { layers: Layers; cals: string[] | null; platforms: Record<Platform, boolean> };
const NONE: Layers = { shoots: false, dates: false, tasks: false, projects: false, social: false };
const ALL_PLATFORMS = Object.fromEntries(PLATFORMS.map((p) => [p, true])) as Record<Platform, boolean>;
export const firstShown = (part: Part): PartShown => ({ layers: { ...NONE, [part === "marketing" ? "social" : part]: true }, cals: null, platforms: { ...ALL_PLATFORMS } });

/** What was saved, over what a first visit shows. Anything unreadable is a first visit. */
export function readShown(part: Part, raw: string | null): PartShown {
  const out = firstShown(part);
  try {
    const x = JSON.parse(raw ?? "{}") as { layers?: Record<string, unknown>; cals?: unknown; platforms?: Record<string, unknown> };
    for (const k of Object.keys(NONE) as Array<keyof Layers>) if (typeof x.layers?.[k] === "boolean") out.layers[k] = x.layers[k] as boolean;
    for (const p of PLATFORMS) if (typeof x.platforms?.[p] === "boolean") out.platforms[p] = x.platforms[p] as boolean;
    if (Array.isArray(x.cals)) out.cals = x.cals.filter((c): c is string => typeof c === "string");
  } catch { return firstShown(part); }
  return out;
}
/** Kept in this browser, for this business. */
export const shownKey = (part: Part) => placeKey(`wp.cal.${part}.shown`);
export const PARTS: Part[] = ["tasks", "marketing", "shoots"];
/** The calendars picked in a part, as this browser remembers them. */
export const shownIn = (part: Part): string[] => { try { return readShown(part, localStorage.getItem(shownKey(part))).cals ?? []; } catch { return []; } };
/** The calendars on in a part: what was picked there, or for Shoots the one shoots go on (Settings › Calendar). */
export const calsOf = (part: Part, s: PartShown, shootsGoOn: string | null): string[] => s.cals ?? (part === "shoots" && shootsGoOn ? [shootsGoOn] : []);

type Cal = { id: string; on: boolean };
/** The calendar's data as a part sees it: its own calendars on, and only their events. */
export function partData<D extends { conn: { calendars: Cal[] }; extra: { calendars: Cal[] }[]; events: { calendarId: string }[] }>(d: D, cals: string[]): D {
  const has = new Set(cals), set = <C extends Cal>(c: C): C => ({ ...c, on: has.has(c.id) });
  return { ...d, conn: { ...d.conn, calendars: d.conn.calendars.map(set) }, extra: d.extra.map((a) => ({ ...a, calendars: a.calendars.map(set) })), events: d.events.filter((e) => has.has(e.calendarId)) };
}
