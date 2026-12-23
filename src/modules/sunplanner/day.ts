// A day at a place, as Sun Planner's slider and lists show it.
import { clock, daylightWords, momentOf, shades, span, sunAt, sunDay, type Point, type Span, type SunDay } from "./sun";

const MIN = 60_000;
export type Marks = { /** The shoot's day. */ date: string; call: string; wrap: string | null };
export type Day = SunDay & { /** What the slider covers. */ start: number; end: number; twilight: [number | null, number | null, number | null, number | null] };
export const COLORS = { night: "#17204a", blue: "#3f6fe0", golden: "#ffa63d", day: "#ffe7b0" } as const;

export const dayOfYear = (date: string) => Math.round((Date.parse(date) - Date.parse(`${date.slice(0, 4)}-01-01`)) / 86_400_000) + 1;
export const daysIn = (year: string) => dayOfYear(`${year}-12-31`);
export const dayWords = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const minutesOf = (hm: string) => { const m = /^(\d{1,2}):(\d{2})/.exec(hm); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

/** When the sun passes a height. Null: it doesn't that day. */
function passes(p: Point, d: SunDay, high: number, rising: boolean): number | null {
  let was: number | null = null;
  for (let t = d.from; t <= d.to; t += 5 * MIN) {
    const v = sunAt(p, t).true;
    if (was !== null && (rising ? was < high && v >= high : was >= high && v < high)) return t - ((v - high) / (v - was)) * 5 * MIN;
    was = v;
  }
  return null;
}
/** The shoot's call and wrap on this day, or none on another. A wrap after midnight is left out: it's on the next day. */
export function marksOn(marks: Marks | null | undefined, date: string, zone: string): Array<{ label: string; at: number }> {
  if (!marks || marks.date !== date) return [];
  const call = minutesOf(marks.call), wrap = marks.wrap ? minutesOf(marks.wrap) : null, out = [];
  if (call !== null) out.push({ label: "Call", at: momentOf(date, call, zone) });
  if (wrap !== null && (call === null || wrap > call)) out.push({ label: "Wrap", at: momentOf(date, wrap, zone) });
  return out;
}
export function dayAt(p: Point, date: string, zone: string, marks?: Marks | null): Day {
  const d = sunDay(p, date, zone), on = marksOn(marks, date, zone).map((m) => m.at);
  return { ...d, start: Math.min(d.dawn ?? d.from, ...on), end: Math.max(d.dusk ?? d.to, ...on), twilight: [passes(p, d, -18, true), passes(p, d, -12, true), passes(p, d, -12, false), passes(p, d, -18, false)] };
}
/** The slider's track: the color of the light through the day. */
export function track(d: Day): string {
  const at = (t: number) => ((t - d.start) / (d.end - d.start)) * 100;
  const stops = shades(d).map((s) => [at(d.from + s.at * (d.to - d.from)), COLORS[s.part]] as const);
  return `linear-gradient(90deg, ${stops.map(([k, c]) => `${c} ${k.toFixed(1)}%`).join(", ")})`;
}
/** The day's times, in the order they happen. `now`: it's going on at this moment. */
export function times(d: Day, zone: string, now: number): Array<{ title: string; rows: Array<{ label: string; value: string; now?: boolean }> }> {
  const at = (label: string, t: number | null) => ({ label, value: clock(t, zone) }), over = (label: string, s: Span | null) => ({ label, value: span(s, zone), now: !!s && now >= s[0] && now <= s[1] }), [a, b, c, e] = d.twilight;
  return [
    { title: "Morning", rows: [at("First light (astronomical)", a), at("Nautical dawn", b), at("Civil dawn", d.dawn), over("Blue hour", d.blue[0]), at("Sunrise", d.sunrise), over("Golden hour", d.golden[0])] },
    { title: "Midday", rows: [at("Sun at its highest", d.highest.at), { label: "Daylight", value: daylightWords(d.daylight) }] },
    { title: "Evening", rows: [over("Golden hour", d.golden[1]), at("Sunset", d.sunset), over("Blue hour", d.blue[1]), at("Civil dusk", d.dusk), at("Nautical dusk", c), at("Last light (astronomical)", e)] },
  ];
}
