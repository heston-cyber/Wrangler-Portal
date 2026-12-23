// Where the sun is and what it does to a day (PT4a), worked out on the phone with NOAA's solar equations: no internet, no
// service. Pure and tested against two independent calculators (sun.test.ts). Directions are degrees clockwise from true
// north; heights are degrees above the horizon. Times are epoch milliseconds, and a day is the place's own day.
const RAD = Math.PI / 180, MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const sin = (d: number) => Math.sin(d * RAD), cos = (d: number) => Math.cos(d * RAD), tan = (d: number) => Math.tan(d * RAD);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const turn = (d: number) => ((d % 360) + 360) % 360;
/** From one direction to another the short way: -180 to 180, right is plus. */
export const between = (from: number, to: number) => { const d = turn(to - from); return d > 180 ? d - 360 : d; };

export type Point = { lat: number; lng: number };
/** `high` is where the sun appears (the air bends its light up); `true` is where it is. */
export type SunAt = { az: number; high: number; true: number };

/** How far the air lifts the sun, in degrees (NOAA's fit). */
function lift(h: number): number {
  if (h > 85) return 0;
  const t = tan(h);
  if (h > 5) return (58.1 / t - 0.07 / t ** 3 + 0.000086 / t ** 5) / 3600;
  if (h > -0.575) return (1735 + h * (-518.2 + h * (103.4 + h * (-12.79 + h * 0.711)))) / 3600;
  return -20.772 / t / 3600;
}

export function sunAt({ lat, lng }: Point, ms: number): SunAt {
  const T = (ms / DAY + 2440587.5 - 2451545) / 36525;
  const L = turn(280.46646 + T * (36000.76983 + T * 0.0003032)), M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T)) + sin(2 * M) * (0.019993 - 0.000101 * T) + sin(3 * M) * 0.000289;
  const node = 125.04 - 1934.136 * T, long = L + C - 0.00569 - 0.00478 * sin(node);
  const tilt = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60 + 0.00256 * cos(node);
  const decl = Math.asin(sin(tilt) * sin(long)) / RAD, y = tan(tilt / 2) ** 2;
  const eq = (4 / RAD) * (y * sin(2 * L) - 2 * e * sin(M) + 4 * e * y * sin(M) * cos(2 * L) - 0.5 * y * y * sin(4 * L) - 1.25 * e * e * sin(2 * M));
  const hour = turn((ms % DAY) / MIN / 4 + eq / 4 + lng) - 180; // from the sun's highest, west plus
  const high = Math.asin(clamp(sin(lat) * sin(decl) + cos(lat) * cos(decl) * cos(hour), -1, 1)) / RAD;
  const az = turn(Math.atan2(sin(hour), cos(hour) * sin(lat) - tan(decl) * cos(lat)) / RAD + 180);
  return { az, high: high + lift(high), true: high };
}

// ---------- the place's own clock
const formats = new Map<string, Intl.DateTimeFormat>();
function parts(tz: string, ms: number): Record<string, number> {
  let f = formats.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: false, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }); formats.set(tz, f); }
  const all = f.formatToParts(ms), out = Object.fromEntries(all.map((p) => [p.type, Number(p.value)]));
  // An engine that writes a 12-hour clock all the same says which half of the day it is.
  const half = all.find((p) => p.type === "dayPeriod")?.value;
  return half ? { ...out, hour: (out.hour % 12) + (/^p/i.test(half) ? 12 : 0) } : out;
}
/** How far the place's clock is ahead of UTC at that moment. */
function ahead(tz: string, ms: number): number {
  const p = parts(tz, ms);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
/** The moment a clock there shows this time on this day ("2026-12-24"). A time the clocks skip gives the one after. */
export function momentOf(date: string, minutes: number, tz: string): number {
  const wall = Date.parse(`${date}T00:00:00Z`) + minutes * MIN, first = wall - ahead(tz, wall);
  return wall - ahead(tz, first);
}
export const dateAt = (ms: number, tz: string) => { const p = parts(tz, ms); return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`; };
export const minutesAt = (ms: number, tz: string) => { const p = parts(tz, ms); return (p.hour % 24) * 60 + p.minute + p.second / 60; };
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);

let h24 = false;
/** Every time after this is written the 24-hour way, or not (a setting of the phone, C-108). */
export const setClock24 = (v: boolean) => { h24 = v; };
/** "4:48 PM", or "16:48", to the nearest minute, on the place's clock. */
export function clock(ms: number | null, tz: string): string {
  if (ms === null) return "–";
  const m = Math.floor(minutesAt(Math.round(ms / MIN) * MIN, tz)), h = Math.floor(m / 60);
  return h24 ? `${h}:${String(m % 60).padStart(2, "0")}` : `${h % 12 || 12}:${String(m % 60).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
/** A whole hour: "4 PM" or "16:00". */
const hourWord = (h: number) => (h24 ? `${h}:00` : `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`);
/** "4:59 – 5:37 PM": AM or PM once when both are the same. */
export function span(s: Span | null, tz: string): string {
  if (!s) return "None";
  const a = clock(s[0], tz), b = clock(s[1], tz);
  return `${!h24 && a.slice(-2) === b.slice(-2) ? a.slice(0, -3) : a} – ${b}`;
}
const ZONES: Record<string, string> = { "America/New_York": "Eastern time", "America/Detroit": "Eastern time", "America/Chicago": "Central time", "America/Denver": "Mountain time", "America/Boise": "Mountain time", "America/Phoenix": "Arizona time", "America/Los_Angeles": "Pacific time", "America/Anchorage": "Alaska time", "Pacific/Honolulu": "Hawaii time" };
/** "Central time", or the zone's city where it has no everyday name here. */
export const zoneName = (tz: string) => ZONES[tz] ?? `${(tz.split("/").pop() ?? tz).replace(/_/g, " ")} time`;

// ---------- a day
export type Span = [number, number];
export type SunDay = {
  date: string; from: number; to: number; /** The sun never sets, never rises, or does both. */ kind: "usual" | "up" | "down";
  dawn: number | null; sunrise: number | null; sunset: number | null; dusk: number | null;
  golden: [Span | null, Span | null]; blue: [Span | null, Span | null]; highest: { at: number; high: number }; /** Milliseconds of daylight. */ daylight: number;
};
// Sunrise and sunset: the sun's edge on the horizon, with the air's usual bending (NOAA). Golden hour: from there to 6
// degrees up. Blue hour: from there to 6 degrees under, when civil twilight ends.
const EDGE = -0.833, GOLDEN = 6, BLUE = -6;

export function sunDay(p: Point, date: string, tz: string): SunDay {
  const from = momentOf(date, 0, tz), to = momentOf(addDays(date, 1), 0, tz), at = (ms: number) => sunAt(p, ms).true;
  const STEP = 10 * MIN, rows: Array<[number, number]> = [];
  for (let t = from; t < to; t += STEP) rows.push([t, at(t)]);
  rows.push([to, at(to)]);
  // The highest moment: the best step, then narrowed down.
  let best = rows.reduce((m, r) => (r[1] > m[1] ? r : m))[0], lo = Math.max(from, best - STEP), hi = Math.min(to, best + STEP);
  while (hi - lo > 1000) { const a = lo + (hi - lo) / 3, b = hi - (hi - lo) / 3; if (at(a) < at(b)) lo = a; else hi = b; }
  best = (lo + hi) / 2;
  const cross = (h: number, rising: boolean): number | null => {
    for (let i = 1; i < rows.length; i++) {
      const [t0, h0] = rows[i - 1], [t1, h1] = rows[i];
      if (rising ? !(h0 < h && h1 >= h) : !(h0 >= h && h1 < h)) continue;
      let a = t0, b = t1;
      while (b - a > 500) { const m = (a + b) / 2; if ((at(m) >= h) === rising) b = m; else a = m; }
      return (a + b) / 2;
    }
    return null;
  };
  const dawn = cross(BLUE, true), sunrise = cross(EDGE, true), sunset = cross(EDGE, false), dusk = cross(BLUE, false), up6 = cross(GOLDEN, true), down6 = cross(GOLDEN, false);
  const high = at(best), pair = (a: number | null, b: number | null): Span | null => (a !== null && b !== null && a < b ? [a, b] : null);
  // Low winter sun that never reaches 6 degrees is golden all day: both halves meet at its highest.
  const low = high > EDGE && high < GOLDEN;
  const day = rows.slice(1).reduce((n, r, i) => n + (r[1] >= EDGE && rows[i][1] >= EDGE ? r[0] - rows[i][0] : 0), 0);
  return {
    date, from, to, kind: sunrise === null && sunset === null ? (high > EDGE ? "up" : "down") : "usual",
    dawn, sunrise, sunset, dusk, golden: [pair(sunrise, low ? best : up6), pair(low ? best : down6, sunset)], blue: [pair(dawn, sunrise), pair(sunset, dusk)],
    highest: { at: best, high: high + lift(high) }, daylight: sunrise !== null && sunset !== null && sunset > sunrise ? sunset - sunrise : day,
  };
}
export const daylightWords = (ms: number) => { const m = Math.round(ms / MIN), h = Math.floor(m / 60); return h && m % 60 ? `${h} h ${m % 60} min` : h ? `${h} h` : `${m} min`; };

/** The part of the day it is, for the time slider's ticks. */
export type Part = "night" | "blue" | "golden" | "day";
export function partOf(d: SunDay, at: number): Part {
  const inside = (s: Span | null) => !!s && at >= s[0] && at <= s[1];
  if (inside(d.golden[0]) || inside(d.golden[1])) return "golden";
  if (inside(d.blue[0]) || inside(d.blue[1])) return "blue";
  if (d.kind !== "usual") return d.kind === "up" ? "day" : "night";
  return d.sunrise !== null && d.sunset !== null && (d.sunrise < d.sunset ? at > d.sunrise && at < d.sunset : at > d.sunrise || at < d.sunset) ? "day" : "night";
}
/** Where the slider's color changes, as shares of the whole day: night, the turn at blue hour, golden hour, daylight. */
export function shades(d: SunDay): Array<{ at: number; part: Part }> {
  const share = (t: number) => clamp((t - d.from) / (d.to - d.from), 0, 1), mid = (s: Span) => (s[0] + s[1]) / 2, out: Array<{ at: number; part: Part }> = [{ at: 0, part: partOf(d, d.from) }];
  const add = (t: number | null, part: Part) => { if (t !== null) out.push({ at: share(t), part }); };
  add(d.dawn, "night"); if (d.blue[0]) add(mid(d.blue[0]), "blue"); if (d.golden[0]) { add(mid(d.golden[0]), "golden"); add(d.golden[0][1], "day"); }
  if (d.golden[1]) { add(d.golden[1][0], "day"); add(mid(d.golden[1]), "golden"); } if (d.blue[1]) add(mid(d.blue[1]), "blue"); add(d.dusk, "night");
  out.push({ at: 1, part: partOf(d, d.to - 1000) });
  return out.sort((a, b) => a.at - b.at);
}

// ---------- words
const EIGHT = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"], LONG = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
export const compass8 = (az: number) => EIGHT[Math.round(turn(az) / 45) % 8];
export const compassLong = (az: number) => LONG[Math.round(turn(az) / 45) % 8];
const deg = (v: number) => Math.round(turn(v)) % 360;
/** "SW 215°". */
export const heading = (az: number) => `${compass8(az)} ${deg(az)}°`;
/** "8° high · 235° SW", or that it's down. */
export function sunWords(s: SunAt): string { return s.true <= EDGE ? "Below the horizon" : `${Math.max(0, Math.round(s.high))}° high · ${deg(s.az)}° ${compass8(s.az)}`; }
export const isUp = (s: SunAt) => s.true > EDGE;

// ---------- the path across the sky
export type PathPoint = { az: number; high: number; golden: boolean };
export type Mark = { az: number; high: number; label: string };
/** The sun's way from rise to set, every few minutes, and a mark on each whole hour it is up. */
export function sunPath(p: Point, d: SunDay, tz: string): { path: PathPoint[]; hours: Mark[] } {
  if (d.kind === "down") return { path: [], hours: [] };
  const a = d.sunrise ?? d.from, b = d.sunset !== null && d.sunset > a ? d.sunset : d.to, inside = (t: number, s: Span | null) => !!s && t >= s[0] && t <= s[1];
  const n = Math.max(2, Math.ceil((b - a) / (6 * MIN))), path: PathPoint[] = [];
  for (let i = 0; i <= n; i++) { const t = a + ((b - a) * i) / n, s = sunAt(p, t); path.push({ az: s.az, high: s.high, golden: inside(t, d.golden[0]) || inside(t, d.golden[1]) }); }
  const hours: Mark[] = [];
  for (let m = 0; m < 24; m++) {
    const t = momentOf(d.date, m * 60, tz);
    if (t > a && t < b) { const s = sunAt(p, t); hours.push({ az: s.az, high: s.high, label: hourWord(m) }); }
  }
  return { path, hours };
}

// ---------- shadows
export type Kind = "person" | "stand" | "box";
/** Sizes in inches. */
export type StandIn = { id: string; kind: Kind; height: number; width: number };
export const KINDS: ReadonlyArray<{ key: Kind; label: string; height: number; width: number; heights: number[] }> = [
  { key: "person", label: "Person", height: 70, width: 20, heights: [60, 62, 64, 66, 68, 70, 72, 74, 76] },
  { key: "stand", label: "C-stand", height: 120, width: 6, heights: [60, 84, 96, 120, 126, 144] },
  { key: "box", label: "Box", height: 48, width: 48, heights: [12, 24, 36, 48, 72, 96, 120, 144] },
];
export const WIDTHS = [12, 24, 36, 48, 72, 96, 120, 144];
/** 5′10″, 4′. */
export const feetInches = (inches: number) => { const f = Math.floor(inches / 12), i = Math.round(inches % 12); return f && i ? `${f}′${i}″` : f ? `${f}′` : `${i}″`; };
export const standInName = (s: StandIn) => (s.kind === "person" ? `Stand-in ${feetInches(s.height)}` : s.kind === "stand" ? `C-stand ${feetInches(s.height)}` : `Box ${feetInches(s.width)} × ${feetInches(s.height)}`);

/** How long a shadow is for each unit of height, and where it points. null: no direct sun. */
export function shadowOf(s: SunAt): { ratio: number; az: number } | null {
  return !isUp(s) || s.high <= 0 ? null : { ratio: 1 / tan(Math.max(0.05, s.high)), az: turn(s.az + 180) };
}
/** Stand-ins as the native views take them, in meters. `when`: the time beside each shadow's length. */
export const bodiesOf = (all: readonly StandIn[], shadow: { ratio: number } | null, when: string) => all.map((x) => ({ id: x.id, kind: x.kind, height: x.height * 0.0254, width: x.width * 0.0254, label: standInName(x), shadowLabel: shadow ? `${when} · ${feet(x.height * shadow.ratio)}` : "" }));
/** "Shadow 9 ft to the NE". */
export const shadowWords = (s: StandIn, sun: SunAt) => { const c = shadowOf(sun); return c ? `Shadow ${feet(s.height * c.ratio)} to the ${compass8(c.az)}` : "No direct sun"; };
/** "40 ft", "4½ ft": no closer than it can be true. */
export function feet(inches: number): string {
  const f = inches / 12;
  if (f >= 1000) return "Over 1,000 ft";
  if (f >= 100) return `${Math.round(f / 10) * 10} ft`;
  if (f >= 10) return `${Math.round(f)} ft`;
  const h = Math.round(f * 2) / 2, w = Math.floor(h);
  return h === 0 ? "Under ½ ft" : `${w || ""}${h > w ? "½" : ""} ft`;
}
/** The light on someone the camera is looking at: the sun ahead of the camera is behind them. */
export function lightOn(s: SunAt, camera: number): string {
  if (!isUp(s)) return "No direct sun";
  if (s.high > 65) return "Top light";
  const d = between(camera, s.az), off = Math.abs(d), side = d > 0 ? "right" : "left";
  if (off < 12) return "Back light";
  if (off > 168) return "Front light";
  return `${off < 60 ? "Back" : off <= 120 ? "Side" : "Front"} light, ${side}`;
}

// ---------- pointing the phone
/** What to do to bring the sun into the middle; null when it is there. `to` is where the camera points. `near`, `tall`:
 *  how far off still counts, sideways (as far as the compass may be out) and in height (which the phone knows well). */
export function guide(to: { az: number; high: number }, s: { az: number; high: number }, near = 3, tall = near): string | null {
  // Sideways degrees shrink as the sun climbs, so they are weighed at the sun's height.
  const across = between(to.az, s.az) * cos(clamp(s.high, 0, 80)), up = s.high - to.high;
  if (Math.hypot(across / near, up / tall) < 1) return null;
  const much = (v: number) => (Math.abs(v) < 15 ? " a little" : "");
  return Math.abs(across) / near >= Math.abs(up) / tall ? `Turn ${across > 0 ? "right" : "left"}${much(across)}` : `Tilt ${up > 0 ? "up" : "down"}${much(up)}`;
}

/** Miles between two points on the ground. */
export function miles(a: Point, b: Point): number {
  const h = sin((b.lat - a.lat) / 2) ** 2 + cos(a.lat) * cos(b.lat) * sin((b.lng - a.lng) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(clamp(h, 0, 1)));
}

/** The day as text, for the share sheet. */
export function timesText(place: string, title: string, d: SunDay, tz: string): string {
  return [`Sun times · ${place}`, title, "", ...timeRows(d, tz).map((r) => `${r.label}: ${r.value}`), "", `Times are ${zoneName(tz)}.`].join("\n");
}
export function timeRows(d: SunDay, tz: string): Array<{ label: string; value: string }> {
  const top = { label: "Sun highest", value: d.highest.high > 0 ? `${clock(d.highest.at, tz)} · ${Math.round(d.highest.high)}°` : "Below the horizon" };
  if (d.kind !== "usual") return [{ label: "Sunrise and sunset", value: d.kind === "up" ? "Up all day" : "Down all day" }, top, { label: "Daylight", value: daylightWords(d.daylight) }];
  return [
    { label: "Sunrise", value: clock(d.sunrise, tz) }, { label: "Morning golden hour", value: span(d.golden[0], tz) }, top,
    { label: "Evening golden hour", value: span(d.golden[1], tz) }, { label: "Sunset", value: clock(d.sunset, tz) }, { label: "Blue hour", value: span(d.blue[1], tz) },
    { label: "Daylight", value: daylightWords(d.daylight) },
  ];
}
