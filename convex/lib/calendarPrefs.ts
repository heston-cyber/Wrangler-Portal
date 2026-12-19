// Dec 19 (Heston's calendar round, C-041..C-048): the calendar's own settings, saved to the account in prefs "calendar"
// (the iPhone app's Calendar settings, also under the main Settings). Checked here so a bad save can't land.
//   open: "last" (the view he last had open) or a view to always open in; weekStart 0 (Sunday) or 1 (Monday);
//   weekNumbers, h24 (24-hour clock), speedy (quick-add), declined (show declined events): on or off;
//   duration: a new event's length in minutes; zones: second time zones; calendar: the calendar new events go on.
const VIEW = /^[a-z0-9-]{1,16}$/;
const ZONE = /^[A-Za-z]+(\/[A-Za-z0-9_+-]+){0,2}$|^UTC$/;
const BOOL = ["weekNumbers", "h24", "speedy", "declined"] as const;
export const CALENDAR_PREF_KEYS = ["open", "weekStart", "weekNumbers", "h24", "duration", "speedy", "zones", "declined", "calendar"] as const;

/** True when `v` is { open?, weekStart?, weekNumbers?, h24?, duration?, speedy?, zones?, declined?, calendar? }, each well-formed. */
export function calendarPrefsOk(v: unknown): boolean {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => !(CALENDAR_PREF_KEYS as readonly string[]).includes(k))) return false;
  if (o.open !== undefined && (typeof o.open !== "string" || !VIEW.test(o.open))) return false;
  if (o.weekStart !== undefined && o.weekStart !== 0 && o.weekStart !== 1) return false;
  for (const k of BOOL) if (o[k] !== undefined && typeof o[k] !== "boolean") return false;
  if (o.duration !== undefined && (typeof o.duration !== "number" || !Number.isInteger(o.duration) || o.duration < 5 || o.duration > 1440)) return false;
  if (o.zones !== undefined && (!Array.isArray(o.zones) || o.zones.length > 3 || o.zones.some((z) => typeof z !== "string" || z.length > 40 || !ZONE.test(z)))) return false;
  if (o.calendar !== undefined && o.calendar !== null && (typeof o.calendar !== "string" || o.calendar.length > 200 || /[\u0000-\u001f<>]/.test(o.calendar))) return false;
  return true;
}
