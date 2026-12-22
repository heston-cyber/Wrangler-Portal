// MT2 (Dec 22): which day a moment falls on, in a time zone. A list asks this for every row, and Intl is slow (Convex
// stops a page after one second of our own work), so Intl is asked only once per day and zone: for how far the zone is
// from UTC. A day the clocks change on asks Intl for each moment.
const ask = new Map<string, Intl.DateTimeFormat>();
const formatter = (tz: string) => {
  let f = ask.get(tz);
  if (!f) ask.set(tz, (f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })));
  return f;
};
const DAY = 86_400_000;
/** How far the zone's clock is ahead of UTC at a moment, in milliseconds. */
function ahead(ms: number, tz: string): number {
  const p = Object.fromEntries(formatter(tz).formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
const whole = new Map<string, number | null>(); // zone and UTC day -> its distance, or null when it changes that day

/** "YYYY-MM-DD" for a moment in a time zone. Throws for a zone that doesn't exist, as Intl does. */
export function dayOf(ms: number, tz: string): string {
  const d = Math.floor(ms / DAY), key = `${tz} ${d}`;
  let off = whole.get(key);
  if (off === undefined) {
    const from = ahead(d * DAY, tz);
    whole.set(key, (off = from === ahead((d + 1) * DAY, tz) ? from : null));
  }
  return new Date(ms + (off ?? ahead(ms, tz))).toISOString().slice(0, 10);
}
