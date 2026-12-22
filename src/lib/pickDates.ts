// C-092 (Dec 22): what the shared date and time pickers (ui/pickers.tsx) read and write. A day is "2026-12-23" and a
// time is "14:30", the same values the browser's own boxes gave, so nothing that uses them changed.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const p2 = (n: number) => String(n).padStart(2, "0");

export const isoDay = (y: number, m: number, d: number) => `${String(y).padStart(4, "0")}-${p2(m)}-${p2(d)}`;
const at = (day: string) => new Date(`${day}T12:00:00Z`);
export const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(at(s).getTime()) && at(s).toISOString().slice(0, 10) === s;
export const isTime = (s: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
export const addDay = (day: string, n: number) => { const d = at(day); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** The same day of another month (its last day, when that month is shorter). */
export function addMonth(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1, 12)), last = new Date(Date.UTC(y, m + n, 0, 12)).getUTCDate();
  return isoDay(first.getUTCFullYear(), first.getUTCMonth() + 1, Math.min(d, last));
}
export const monthName = (day: string) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
/** Six weeks, from the Sunday on or before the 1st. */
export function monthDays(day: string): string[] {
  const first = `${day.slice(0, 7)}-01`, start = addDay(first, -at(first).getUTCDay());
  return Array.from({ length: 42 }, (_, i) => addDay(start, i));
}
/** Today on this person's own clock. */
export const localToday = () => { const d = new Date(); return isoDay(d.getFullYear(), d.getMonth() + 1, d.getDate()); };

/** "Wed, Dec 23, 2026". */
export const dayText = (day: string) => (isDay(day) ? `${DAYS[at(day).getUTCDay()]}, ${MONTHS[Number(day.slice(5, 7)) - 1].slice(0, 3)} ${Number(day.slice(8))}, ${day.slice(0, 4)}` : "");
/** A day as the box shows it: without the year when it would be read back as the same day ("Wed, Dec 23"). */
export const boxDay = (day: string, today: string) => { const full = dayText(day), short = full.slice(0, -6); return full && readDay(short, today) === day ? short : full; };
/** "2:30 PM". */
export const timeText = (t: string) => { if (!isTime(t)) return ""; const [h, m] = t.split(":").map(Number); return `${((h + 11) % 12) + 1}:${p2(m)} ${h < 12 ? "AM" : "PM"}`; };

/** A day as people type it: 12/23, 12/23/26, Dec 23, 23 December 2027, 2026-12-23, today, tomorrow. With no year, the
 *  year that puts it nearest to today. null when it isn't a day. */
export function readDay(text: string, today: string): string | null {
  const s = text.trim().toLowerCase().replace(/^(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?,?\s+/, "").replace(/(\d)(st|nd|rd|th)\b/, "$1");
  if (s === "today") return today;
  if (s === "tomorrow") return addDay(today, 1);
  if (isDay(s)) return s;
  let y: number | null = null, m = 0, d = 0;
  let x = /^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/.exec(s);
  if (x) { m = Number(x[1]); d = Number(x[2]); if (x[3]) y = Number(x[3]); }
  else {
    const month = (w: string) => (w.length >= 3 ? MONTHS.findIndex((n) => n.toLowerCase().startsWith(w)) + 1 : 0);
    x = /^([a-z]+)\.?\s+(\d{1,2})(?:,?\s+(\d{2}|\d{4}))?$/.exec(s);
    if (x) { m = month(x[1]); d = Number(x[2]); if (x[3]) y = Number(x[3]); }
    else if ((x = /^(\d{1,2})\s+([a-z]+)\.?(?:,?\s+(\d{2}|\d{4}))?$/.exec(s))) { m = month(x[2]); d = Number(x[1]); if (x[3]) y = Number(x[3]); }
    else return null;
  }
  if (!m) return null;
  if (y !== null) { const day = isoDay(y < 100 ? 2000 + y : y, m, d); return isDay(day) ? day : null; }
  const now = Number(today.slice(0, 4));
  const near = [now - 1, now, now + 1].map((yy) => isoDay(yy, m, d)).filter(isDay)
    .sort((a, b) => Math.abs(+at(a) - +at(today)) - Math.abs(+at(b) - +at(today)));
  return near[0] ?? null;
}

/** A time as people type it: 2:30 PM, 230p, 14:30, 9, noon. With no AM or PM, 1 to 6 is the afternoon (nobody types
 *  "3" for 3 in the morning); 24-hour times are read as they are. null when it isn't a time. */
export function readTime(text: string): string | null {
  const s = text.trim().toLowerCase().replace(/[\s.]/g, "");
  if (s === "noon") return "12:00";
  if (s === "midnight") return "00:00";
  const x = /^(\d{1,2})(?::?(\d{2}))?(a|p|am|pm)?$/.exec(s);
  if (!x) return null;
  let h = Number(x[1]);
  const m = Number(x[2] ?? 0), half = x[3]?.[0];
  if (m > 59 || h > 23 || (half && (h < 1 || h > 12))) return null;
  if (half) h = (h % 12) + (half === "p" ? 12 : 0);
  else if (h >= 1 && h <= 6 && x[1].length === 1) h += 12;
  return `${p2(h)}:${p2(m)}`;
}

/** The times in the list, `step` minutes apart, with the one picked among them when it falls between. */
export function timeList(step: number, picked?: string): string[] {
  const out = Array.from({ length: Math.ceil(1440 / step) }, (_, i) => `${p2(Math.floor((i * step) / 60))}:${p2((i * step) % 60)}`);
  if (picked && isTime(picked) && !out.includes(picked)) out.push(picked);
  return out.sort();
}
