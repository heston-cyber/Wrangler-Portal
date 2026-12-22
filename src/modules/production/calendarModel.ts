// Phase 5b step 5 (Nov 3, D143): Production › Calendar's pure parts: days and weeks, what goes on each day, times,
// laying out a day's timed events side by side, and the drag rules (15-minute snap, when to ask before moving).
import { hm } from "./shotTime";
export const TZ = "America/Chicago";
export const SNAP = 15;

export const addDays = (ymd: string, n: number) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
export const dow = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();
export const startOfWeek = (ymd: string) => addDays(ymd, -dow(ymd));
export const monthOf = (ymd: string) => ymd.slice(0, 7);
export const firstOfMonth = (ymd: string) => `${ymd.slice(0, 7)}-01`;
export function addMonths(ymd: string, n: number) {
  const d = new Date(`${firstOfMonth(ymd)}T12:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
/** The 6 weeks a month view shows (Sunday first). */
export function monthGrid(ymd: string): string[] {
  const start = startOfWeek(firstOfMonth(ymd));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

const fmt = (ymd: string, o: Intl.DateTimeFormatOptions) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...o });
export const monthTitle = (ymd: string) => fmt(ymd, { month: "long", year: "numeric" });
export const dayShort = (ymd: string) => fmt(ymd, { weekday: "short", month: "short", day: "numeric" }).replace(",", ""); // "Thu Nov 5"
export const dayHead = (ymd: string) => fmt(ymd, { weekday: "short", month: "short", day: "numeric" }).replace(",", "").toUpperCase(); // "TUE NOV 3"
export const weekday = (ymd: string) => fmt(ymd, { weekday: "short" }).toUpperCase();
export const dayNum = (ymd: string) => Number(ymd.slice(8));
export function weekTitle(start: string) {
  const end = addDays(start, 6);
  const a = fmt(start, { month: "short", day: "numeric" }), y = end.slice(0, 4);
  return monthOf(start) === monthOf(end) ? `${a} – ${dayNum(end)}, ${y}` : `${a} – ${fmt(end, { month: "short", day: "numeric" })}, ${y}`;
}

export const toMin = (hhmm: string) => { const v = hm(hhmm); return v ? v[0] * 60 + v[1] : 0; };
export const toHHMM = (m: number) => { const x = Math.max(0, Math.min(24 * 60 - 1, Math.round(m))); return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
export const snap15 = (m: number) => Math.round(m / SNAP) * SNAP;
/** "9:00 AM", or "9 AM" when short. */
export function clock(hhmm: string, short = false) {
  const v = hm(hhmm);
  if (!v) return (hhmm ?? "").trim();
  const [h, m] = v;
  const hh = ((h + 11) % 12) + 1, ap = h < 12 ? "AM" : "PM";
  return short && m === 0 ? `${hh} ${ap}` : `${hh}:${String(m).padStart(2, "0")} ${ap}`;
}
/** "10a", "5p", "12:30p": the month view's time prefix. */
export function tiny(hhmm: string) {
  const v = hm(hhmm);
  if (!v) return (hhmm ?? "").trim();
  const [h, m] = v;
  return `${((h + 11) % 12) + 1}${m ? `:${String(m).padStart(2, "0")}` : ""}${h < 12 ? "a" : "p"}`;
}
export const nowLocal = () => {
  const d = new Date();
  return { date: d.toLocaleDateString("en-CA", { timeZone: TZ }), min: toMin(d.toLocaleTimeString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).replace(/^24/, "00")) };
};

// ---------- one list of things on the calendar ----------

export type Layer = "shoots" | "dates";
export type Item = {
  key: string;
  kind: "shoot" | "date" | "event" | "task" | "project" | "post"; // post: a social post (MK3; opens in Marketing › Planner). task: D248 step 8 (opens the task; never on Google). project: R2 (a bar, opens the project)
  title: string;
  date: string; endDate: string;
  start: string | null; end: string | null;   // null: all day
  color: number | "shoot" | "date" | "task" | `p-${string}`; // p-<tone>: a project bar, coloured by its stage
  prio?: "high" | "medium" | "low" | "none";      // a task's priority ring
  where: string | null;
  source: string;                             // "Portal", or the Google Calendar's name
  guests: string[];
  people?: number;                            // a shoot: the client's people who are asked to confirm again when it moves
  canDrag: boolean;
  unanswered?: boolean;                       // C-123: an invite not answered yet (a dashed outline)
  hasEnd?: boolean;                           // a shoot with a wrap time (without one, its end is call + 2 hours)
  marks?: Array<{ label: string; date: string }>; // a project bar's key dates
  ref: { eventId?: string; shootId?: string; projectId?: string; label?: string; taskId?: string; postId?: string };
};

/** Does dropping it somewhere else ask first? Only when it has guests Google could email. */
export const moveNeedsAsk = (x: { guests: string[] }) => x.guests.length > 0;

export const onDay = (x: Pick<Item, "date" | "endDate">, ymd: string) => x.date <= ymd && x.endDate >= ymd;
/** The key date a project bar marks on this day, if any. */
export const markOn = (x: Pick<Item, "marks">, ymd: string) => x.marks?.find((m) => m.date === ymd) ?? null;
export const sortItems = (a: Item, b: Item) => (a.kind === "project" ? 0 : 1) - (b.kind === "project" ? 0 : 1) || (a.start === null ? -1 : 0) - (b.start === null ? -1 : 0) || (a.start ?? "").localeCompare(b.start ?? "") || a.title.localeCompare(b.title);

/** A day's timed items, side by side where they overlap: column and how many columns its group has
 *  (Marketing's calendar; this one layers them, layerDay below). */
export function layoutDay(items: Item[], day: string): Array<{ item: Item; top: number; bottom: number; col: number; cols: number }> {
  const timed = items.filter((x) => x.start !== null && onDay(x, day)).map((x) => {
    const top = x.date < day ? 0 : toMin(x.start!);
    const bottom = x.endDate > day ? 24 * 60 : Math.max(top + 20, toMin(x.end ?? x.start!));
    return { item: x, top, bottom, col: 0, cols: 1 };
  }).sort((a, b) => a.top - b.top || b.bottom - a.bottom);
  let group: typeof timed = [];
  let groupEnd = -1;
  const close = () => { const n = Math.max(1, ...group.map((g) => g.col + 1)); for (const g of group) g.cols = n; group = []; };
  for (const t of timed) {
    if (t.top >= groupEnd) { close(); groupEnd = -1; }
    const used = new Set(group.filter((g) => g.bottom > t.top).map((g) => g.col));
    let c = 0;
    while (used.has(c)) c++;
    t.col = c;
    group.push(t);
    groupEnd = Math.max(groupEnd, t.bottom);
  }
  close();
  return timed;
}

// ---------- the calendar on a computer (C-120 to C-124, Heston, Dec 22) ----------

export const colorVar = (c: Item["color"]) => (typeof c === "string" && c.startsWith("p-") ? `var(--tag-${c.slice(2)}-fg)` : c === "shoot" ? "var(--cal-shoot)" : c === "date" ? "var(--cal-date)" : c === "task" ? "var(--border-heavy)" : `var(--cal-${Number(c) % 8})`);
/** C-017 (Dec 19): in the iPhone app a held event opens its menu (Open, Copy, Share) with this line to copy. */
export const holdAttrs = (x: Item) => ({ "data-hold-item": x.title, "data-hold-copy": [x.title, x.start ? `${dayShort(x.date)}, ${clock(x.start)}` : dayShort(x.date), x.where].filter(Boolean).join(" · ") });

/** "Sun 20": a day's name and date on one line. */
export const dayLine = (ymd: string) => ({ name: fmt(ymd, { weekday: "short" }), num: dayNum(ymd) });
export const monthName = (ymd: string) => fmt(ymd, { month: "long" });
/** The big title: the month on screen, or both when the days run into the next one. */
export function spanTitle(from: string, to: string) {
  if (monthOf(from) === monthOf(to)) return monthTitle(from);
  return from.slice(0, 4) === to.slice(0, 4) ? `${monthName(from)} – ${monthTitle(to)}` : `${monthTitle(from)} – ${monthTitle(to)}`;
}
/** "7:30 – 11 AM", "11 AM – 12 PM": a block's time, with AM or PM once when both are the same. */
export function clockRange(a: string, b: string | null) {
  const from = clock(a, true);
  if (!b || b === a) return from;
  const to = clock(b, true);
  return from.slice(-2) === to.slice(-2) ? `${from.slice(0, -3)} – ${to}` : `${from} – ${to}`;
}

/** Drawn as a bar across its days: all day, or a full 24 hours or more. (A shorter event past midnight stays on the hours.) */
export const isBar = (x: Pick<Item, "date" | "endDate" | "start" | "end">) =>
  !x.start || (x.endDate !== x.date && daysBetween(x.date, x.endDate) * 1440 + toMin(x.end ?? x.start) - toMin(x.start) >= 1440);
/** Over already: it's drawn faded. A task isn't, since an open one still has to be done. */
export const isPast = (x: Item, now: { date: string; min: number }) =>
  x.kind !== "task" && (x.endDate < now.date || (!isBar(x) && x.endDate === now.date && toMin(x.end ?? x.start!) <= now.min));

export type Placed = { item: Item; from: number; to: number; row: number; startsHere: boolean; endsHere: boolean };
// A shoot goes over the other timed ones, so a full day never hides it behind "N more".
const rank = (x: Item) => (x.kind === "project" ? 1 : x.kind === "date" ? 2 : x.kind === "task" ? 3 : isBar(x) ? 0 : x.kind === "shoot" ? 4 : 5);
/** A stretch of days as rows: bars first (one row each, all the way across), then the timed ones in the first free row. */
export function packDays(items: Item[], days: string[]): Placed[] {
  const first = days[0], last = days[days.length - 1];
  const idx = new Map(days.map((d, i) => [d, i]));
  const list = items.filter((x) => x.date <= last && x.endDate >= first).map((x) => {
    const from = x.date < first ? 0 : idx.get(x.date)!;
    return { item: x, from, to: !isBar(x) ? from : x.endDate > last ? days.length - 1 : idx.get(x.endDate)!, row: 0, startsHere: x.date >= first, endsHere: x.endDate <= last };
  }).sort((a, b) => rank(a.item) - rank(b.item) || (isBar(a.item) ? a.from - b.from || (b.to - b.from) - (a.to - a.from) : (a.item.start ?? "").localeCompare(b.item.start ?? "")) || a.item.title.localeCompare(b.item.title));
  const taken: boolean[][] = [];
  for (const p of list) {
    const free = (r: number) => { for (let c = p.from; c <= p.to; c++) if (taken[r]?.[c]) return false; return true; };
    while (!free(p.row)) p.row++;
    for (let c = p.from; c <= p.to; c++) (taken[p.row] ??= [])[c] = true;
  }
  return list;
}
/** What fits in `slots` rows. A day with more gives up its last row to "N more"; a bar is shown on all its days or none. */
export function fitRows(placed: Placed[], days: number, slots: number): { shown: Placed[]; more: number[] } {
  const on = (p: Placed, c: number) => p.from <= c && p.to >= c;
  const over = Array.from({ length: days }, (_, c) => placed.some((p) => on(p, c) && p.row >= slots));
  const shown = placed.filter((p) => p.row < slots - 1 || (p.row < slots && !over.slice(p.from, p.to + 1).some(Boolean)));
  const kept = new Set(shown);
  return { shown, more: Array.from({ length: days }, (_, c) => placed.filter((p) => on(p, c) && !kept.has(p)).length) };
}
/** A project bar in pieces: its name from where it starts, then each key date from its own day on. */
export function barPieces(p: Placed, days: string[]): Array<{ from: number; len: number; name: boolean; mark: string | null }> {
  const at: Array<{ from: number; name: boolean; mark: string | null }> = [];
  for (let c = p.from; c <= p.to; c++) { const m = markOn(p.item, days[c]); if (m || c === p.from) at.push({ from: c, name: c === p.from, mark: m?.label ?? null }); }
  return at.map((x, i) => ({ ...x, len: (at[i + 1]?.from ?? p.to + 1) - x.from }));
}

const BAND = 30;    // events starting this close together share the width; later ones lie on top
const SEEN = 22;    // the least a block takes up on screen, in minutes
const STEP = 0.06;  // how far a block on top is set in from the one under it
export type Layered = { item: Item; top: number; bottom: number; left: number; width: number; text: number; clear: number; z: number };
/** A day's timed events, layered: one that starts later lies over the one under it, set in a little; ones that start
 *  together stand side by side, each running under the next. left, width: parts of the day's width. text: how much of
 *  the block's own width its words can use before the next one covers it; clear: how many minutes down, before one that
 *  starts later does. */
export function layerDay(items: Item[], day: string): Layered[] {
  const all = items.filter((x) => !isBar(x) && onDay(x, day)).map((x) => {
    const top = Math.min(1440 - SEEN, x.date < day ? 0 : toMin(x.start!));
    return { item: x, top, bottom: x.endDate > day ? 1440 : Math.max(top + SEEN, toMin(x.end ?? x.start!)), depth: 0, col: 0 };
  }).sort((a, b) => a.top - b.top || b.bottom - a.bottom || a.item.title.localeCompare(b.item.title));
  type T = (typeof all)[number];
  const out: Layered[] = [];
  const done: T[] = [];
  for (let i = 0; i < all.length;) {
    // the band: this one, and the next ones that start within half an hour and overlap one already in it
    const band: T[] = [all[i++]];
    while (i < all.length && all[i].top - band[0].top < BAND && band.some((b) => b.bottom > all[i].top)) band.push(all[i++]);
    const under = done.filter((d) => band.some((b) => d.bottom > b.top));
    const depth = under.length ? Math.min(5, Math.max(...under.map((d) => d.depth)) + 1) : 0;
    const cols: T[][] = [];
    for (const t of band) { let c = 0; while (cols[c]?.some((o) => o.bottom > t.top)) c++; (cols[c] ??= []).push(t); t.col = c; t.depth = depth; }
    const left0 = depth * STEP, w = (1 - left0) / cols.length;
    for (const t of band) {
      const left = left0 + t.col * w;
      const covered = cols.slice(t.col + 1).some((c) => c.some((o) => o.top < t.bottom && o.bottom > t.top));
      const width = Math.min(1 - left, covered ? w * 1.5 : 1 - left);
      out.push({ item: t.item, top: t.top, bottom: t.bottom, left, width, text: covered ? w / width : 1, clear: t.bottom - t.top, z: out.length + 1 });
    }
    for (const u of out) if (u.top < band[0].top && u.bottom > band[0].top) u.clear = Math.min(u.clear, band[0].top - u.top);
    done.push(...band);
  }
  return out;
}

// ---------- a second time zone (C-124) ----------

/** The ones to choose from; the iPhone app's own list is part of it. Saved in prefs "calendar" as zones, which both use. */
export const ZONES: Array<[string, string]> = [
  ["America/New_York", "Eastern"], ["America/Denver", "Mountain"], ["America/Los_Angeles", "Pacific"], ["America/Anchorage", "Alaska"], ["Pacific/Honolulu", "Hawaii"],
  ["Europe/London", "London"], ["Europe/Paris", "Paris, Berlin, Rome"], ["Africa/Nairobi", "Nairobi"], ["Asia/Dubai", "Dubai"], ["Asia/Kolkata", "India"], ["Asia/Tokyo", "Tokyo"], ["Australia/Sydney", "Sydney"], ["UTC", "UTC"],
];
const noon = (ymd: string) => new Date(`${ymd}T18:00:00Z`);
/** "CST", "GMT+1": a zone's short name on a day (it changes with the clocks). */
export function zoneName(zone: string, ymd: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" }).formatToParts(noon(ymd)).find((p) => p.type === "timeZoneName")?.value ?? zone;
}
function offset(zone: string, at: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - at.getTime()) / 60_000);
}
/** The time in another zone when it's `min` minutes into the day here. */
export function zoneClock(zone: string, ymd: string, min: number) {
  const at = noon(ymd);
  return clock(toHHMM((((min + offset(zone, at) - offset(TZ, at)) % 1440) + 1440) % 1440), true);
}
/** The second zone from the saved settings: the first that isn't the calendar's own. */
export function secondZone(prefs: unknown): string | null {
  const z = prefs && typeof prefs === "object" ? (prefs as { zones?: unknown }).zones : null;
  const pick = Array.isArray(z) ? z.find((x): x is string => typeof x === "string" && x !== TZ) ?? null : null;
  if (!pick) return null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: pick }); return pick; } catch { return null; }
}
