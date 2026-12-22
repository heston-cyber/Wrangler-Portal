// C-058 (Dec 19): iCalendar (RFC 5545) for Apple's calendars. Reads the VEVENTs of one calendar object (one .ics on
// the server: an event, or a repeating series with its changed occurrences) into the portal's spans, expanding repeats
// within a window, and writes one plain event back. Times become the business's wall clock (America/Chicago).
// Kept deliberately small: what Apple Calendar itself writes (DAILY / WEEKLY / MONTHLY / YEARLY with INTERVAL, COUNT,
// UNTIL, BYDAY, BYMONTHDAY, BYMONTH; EXDATE; RECURRENCE-ID overrides). Anything else in a rule still shows its first
// occurrence. A repeating series is shown, never changed, from the portal (readOnly).
import { TZ, addDays, isDay, local, zonedMs, type Span } from "./gcal";

export type IcsEvent = {
  uid: string; key: string; title: string; location?: string; description?: string; span: Span;
  recurring: boolean; invited?: boolean; waiting?: string[]; free?: boolean; visibility?: "public" | "private"; reminders?: number[]; guests: Array<{ email: string; name?: string }>;
  updated: number; cancelled?: boolean; zoomUrl?: string;
};
type Prop = { name: string; params: Record<string, string>; value: string };
type Comp = { type: string; props: Prop[]; kids: Comp[] };

export function unfold(text: string): string[] {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n[ \t]/g, "").split("\n").filter((l) => l.length);
}
function parseLine(line: string): Prop | null {
  // NAME;PARAM=a;PARAM="b:c":VALUE (a colon inside quotes is part of the parameter)
  let q = false, i = 0;
  for (; i < line.length; i++) { const c = line[i]; if (c === '"') q = !q; else if (c === ":" && !q) break; }
  if (i >= line.length) return null;
  const head = line.slice(0, i), value = line.slice(i + 1);
  const parts = head.match(/(?:[^;"]|"[^"]*")+/g) ?? [];
  const name = (parts[0] ?? "").toUpperCase();
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) { const eq = p.indexOf("="); if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, ""); }
  return { name, params, value };
}
export function parseIcs(text: string): Comp {
  if (text.length > 2_000_000) throw new Error("That calendar event is too big.");
  const root: Comp = { type: "ROOT", props: [], kids: [] };
  const stack = [root];
  for (const line of unfold(text)) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === "BEGIN") { const c: Comp = { type: p.value.toUpperCase(), props: [], kids: [] }; stack[stack.length - 1].kids.push(c); if (stack.length < 20) stack.push(c); continue; }
    if (p.name === "END") { if (stack.length > 1) stack.pop(); continue; }
    stack[stack.length - 1].props.push(p);
  }
  return root;
}
const textVal = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");
/** Review M4: a lone CR (or other control character) can't start a new line in what the portal writes. */
export const escapeText = (s: string) => s.replace(/\r\n?|[\u2028\u2029]/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
  .replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/([,;])/g, "\\$1");
const prop = (c: Comp, n: string) => c.props.find((p) => p.name === n);
const props = (c: Comp, n: string) => c.props.filter((p) => p.name === n);

/** An iCalendar date or date-time as { day } (all day) or a moment in ms. */
type When = { day: string } | { ms: number };
function whenOf(p: Prop | undefined): When | null {
  if (!p) return null;
  const v = p.value.trim();
  const d = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (d || p.params.VALUE === "DATE") { const m = /^(\d{4})(\d{2})(\d{2})/.exec(v); return m ? { day: `${m[1]}-${m[2]}-${m[3]}` } : null; }
  const t = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v);
  if (!t) return null;
  const wall = `${t[1]}-${t[2]}-${t[3]}T${t[4]}:${t[5]}:${t[6]}`;
  if (t[7]) return { ms: Date.parse(`${wall}Z`) };
  return { ms: zonedMs(wall, zoneOk(p.params.TZID) ?? TZ) };
}
const zones = new Map<string, string | null>();
function zoneOk(z?: string): string | null {
  if (!z) return null;
  if (zones.has(z)) return zones.get(z)!;
  const name = z.replace(/^\/[^/]*\//, ""); // "/mozilla.org/20050126_1/America/Chicago" style
  let ok: string | null = null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: name }); ok = name; } catch { /* not a zone */ }
  if (zones.size < 200) zones.set(z, ok);
  return ok;
}
const DUR = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;
export function durationMs(v: string): number | null {
  const m = DUR.exec(v.trim());
  if (!m) return null;
  const n = (((+(m[2] ?? 0) * 7 + +(m[3] ?? 0)) * 24 + +(m[4] ?? 0)) * 60 + +(m[5] ?? 0)) * 60_000 + +(m[6] ?? 0) * 1000;
  return m[1] === "-" ? -n : n;
}
function spanOf(start: When, end: When | null, durMs: number | null): Span | null {
  if ("day" in start) {
    let last = start.day;
    if (end && "day" in end) last = addDays(end.day, -1);
    else if (durMs) last = addDays(start.day, Math.max(1, Math.round(durMs / 86_400_000)) - 1);
    return { date: start.day, endDate: last < start.day ? start.day : last };
  }
  const s = local(start.ms);
  const em = end && "ms" in end ? end.ms : durMs != null ? start.ms + durMs : start.ms;
  const e = local(em);
  if (e.time === "00:00" && e.date > s.date) return { date: s.date, endDate: addDays(e.date, -1), start: s.time, end: "23:59" };
  return { date: s.date, endDate: e.date < s.date ? s.date : e.date, start: s.time, end: e.time };
}
const keyOf = (w: When) => ("day" in w ? w.day : new Date(w.ms).toISOString().slice(0, 16));

// ---------- repeats ----------

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
type Rule = { freq: string; interval: number; count?: number; until?: When | null; byday?: Array<{ n: number; d: number }>; bymonthday?: number[]; bymonth?: number[] };
function ruleFrom(v: string): Rule | null {
  const o: Record<string, string> = {};
  for (const kv of v.replace(/^RRULE:/i, "").split(";")) { const [k, x] = kv.split("="); if (k && x) o[k.toUpperCase()] = x.toUpperCase(); }
  if (!/^(DAILY|WEEKLY|MONTHLY|YEARLY)$/.test(o.FREQ ?? "")) return null;
  // Review M3: lists are de-duplicated and capped, so a hostile rule can't make a sync run for minutes.
  const byday = o.BYDAY ? o.BYDAY.split(",").slice(0, 60).map((x) => { const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/.exec(x); return m ? { n: m[1] ? +m[1] : 0, d: DAYS.indexOf(m[2]) } : null; }).filter((x): x is { n: number; d: number } => !!x).filter((x, i, a) => a.findIndex((y) => y.n === x.n && y.d === x.d) === i).slice(0, 14) : undefined;
  return {
    freq: o.FREQ, interval: Math.max(1, Math.min(999, +(o.INTERVAL ?? 1) || 1)), count: o.COUNT ? Math.min(5000, +o.COUNT || 0) : undefined,
    until: o.UNTIL ? whenOf({ name: "UNTIL", params: {}, value: o.UNTIL }) : undefined,
    byday, bymonthday: o.BYMONTHDAY ? [...new Set(o.BYMONTHDAY.split(",").slice(0, 100).map(Number).filter((n) => n && Math.abs(n) <= 31))].slice(0, 31) : undefined,
    bymonth: o.BYMONTH ? [...new Set(o.BYMONTH.split(",").slice(0, 40).map(Number).filter((n) => n >= 1 && n <= 12))] : undefined,
  };
}
/** The occurrence starts (as wall-clock days, plus the series' time of day) of a rule, from `keepFrom` up to `toDay`.
 *  Max 1,000 kept; earlier ones still count towards COUNT. */
function occurrences(startDay: string, r: Rule, toDay: string, untilDay: string | null, keepFrom = startDay): string[] {
  const out: string[] = [];
  let seen = 0, work = 0;
  const dow = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();
  const ymd = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m - 1, d, 12)); return t.getUTCMonth() === m - 1 ? t.toISOString().slice(0, 10) : null; };
  const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0, 12)).getUTCDate();
  const push = (d: string) => {
    if (d < startDay) return true;
    if ((untilDay && d > untilDay) || d > toDay) return false;
    if (r.count && seen >= r.count) return false;
    seen++;
    if (d >= keepFrom) out.push(d);
    return out.length < 1000;
  };
  const [sy, sm, sd] = startDay.split("-").map(Number);
  for (let i = 0; i < 6000; i++) {
    let cands: string[] = [];
    if (r.freq === "DAILY") { cands = [addDays(startDay, i * r.interval)]; if (r.bymonth) cands = cands.filter((d) => r.bymonth!.includes(+d.slice(5, 7))); }
    else if (r.freq === "WEEKLY") {
      const wk = addDays(startDay, i * 7 * r.interval - dow(startDay));
      const ds = r.byday?.length ? r.byday.map((b) => b.d) : [dow(startDay)];
      cands = [...new Set(ds)].sort().map((d) => addDays(wk, d));
    } else if (r.freq === "MONTHLY") {
      const t = (sm - 1) + i * r.interval, y = sy + Math.floor(t / 12), m = (t % 12) + 1;
      if (r.bymonth && !r.bymonth.includes(m)) continue;
      cands = monthDays(y, m, r, sd, ymd, lastDay);
    } else {
      const y = sy + i * r.interval;
      const months = r.bymonth ?? [sm];
      for (const m of months) cands.push(...(r.byday || r.bymonthday ? monthDays(y, m, r, sd, ymd, lastDay) : [ymd(y, m, sd)].filter((x): x is string => !!x)));
    }
    cands = [...new Set(cands)];
    work += cands.length + 1;
    if (work > 50_000) return out; // review M3: bounded work per object
    cands.sort();
    for (const d of cands) if (!push(d)) return out;
    const lastCand = cands[cands.length - 1];
    if (lastCand && lastCand > toDay) return out;
    if (!cands.length && i > 600 && r.freq !== "DAILY") return out;
  }
  return out;
}
function monthDays(y: number, m: number, r: Rule, sd: number, ymd: (y: number, m: number, d: number) => string | null, lastDay: (y: number, m: number) => number): string[] {
  const n = lastDay(y, m);
  if (r.bymonthday?.length) return r.bymonthday.map((d) => ymd(y, m, d > 0 ? d : n + d + 1)).filter((x): x is string => !!x);
  if (r.byday?.length) {
    const out: string[] = [];
    for (const b of r.byday) {
      const days = Array.from({ length: n }, (_, k) => k + 1).filter((d) => new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay() === b.d);
      const pick = b.n === 0 ? days : b.n > 0 ? [days[b.n - 1]] : [days[days.length + b.n]];
      for (const d of pick) if (d) { const s = ymd(y, m, d); if (s) out.push(s); }
    }
    return out;
  }
  const s = ymd(y, m, sd);
  return s ? [s] : [];
}

// ---------- reading ----------

function eventOf(c: Comp, start: When, end: When | null, durMs: number | null, key: string, recurring: boolean): IcsEvent | null {
  const span = spanOf(start, end, durMs);
  if (!span || !isDay(span.date)) return null;
  const uid = prop(c, "UID")?.value.trim() ?? "";
  if (uid.length > 255) return null; // review M3: an oversized UID would become an over-sized row
  const cls = prop(c, "CLASS")?.value.toUpperCase();
  const reminders = c.kids.filter((k) => k.type === "VALARM").map((a) => durationMs(prop(a, "TRIGGER")?.value ?? "")).filter((n): n is number => n != null && n <= 0).map((n) => Math.round(-n / 60_000)).filter((m) => m <= 40320).slice(0, 5);
  const description = prop(c, "DESCRIPTION") ? textVal(prop(c, "DESCRIPTION")!.value).slice(0, 8000) : undefined;
  const url = prop(c, "URL")?.value.trim();
  const stamp = whenOf(prop(c, "LAST-MODIFIED")) ?? whenOf(prop(c, "DTSTAMP"));
  return {
    uid, key, recurring, span,
    title: textVal(prop(c, "SUMMARY")?.value ?? "").slice(0, 200) || "(No title)",
    ...(prop(c, "LOCATION") ? { location: textVal(prop(c, "LOCATION")!.value).slice(0, 300) } : {}),
    ...(description ? { description } : {}),
    ...(prop(c, "TRANSP")?.value.toUpperCase() === "TRANSPARENT" ? { free: true } : {}),
    ...(cls === "PRIVATE" || cls === "CONFIDENTIAL" ? { visibility: "private" as const } : cls === "PUBLIC" ? { visibility: "public" as const } : {}),
    ...(reminders.length ? { reminders } : {}),
    guests: props(c, "ATTENDEE").map((a) => ({ email: a.value.replace(/^mailto:/i, "").trim().toLowerCase(), ...(a.params.CN ? { name: a.params.CN.slice(0, 80) } : {}) })).filter((g) => g.email.length <= 200 && /^[^\s@]+@[^\s@]+$/.test(g.email)).slice(0, 60),
    updated: stamp && "ms" in stamp ? stamp.ms : 0,
    ...(prop(c, "ORGANIZER") || prop(c, "ATTENDEE") ? { invited: true } : {}),
    // C-123: who hasn't answered the invite yet (only whether this account is one of them is kept)
    waiting: props(c, "ATTENDEE").filter((a) => a.params.PARTSTAT?.toUpperCase() === "NEEDS-ACTION").map((a) => a.value.replace(/^mailto:/i, "").trim().toLowerCase()),
    ...(prop(c, "STATUS")?.value.toUpperCase() === "CANCELLED" ? { cancelled: true } : {}),
    ...(url && /^https:\/\/([\w-]+\.)*zoom\.us\/\S+$/.test(url) && url.length <= 300 ? { zoomUrl: url } : {}),
  };
}

/** The events of one calendar object between two days (the business's wall clock, inclusive). */
export function eventsOf(text: string, fromDay: string, toDay: string): IcsEvent[] {
  const root = parseIcs(text);
  const cal = root.kids.find((k) => k.type === "VCALENDAR") ?? root;
  const vevents = cal.kids.filter((k) => k.type === "VEVENT").slice(0, 2000); // second review M-A: bounded per object
  const overrides = new Map<string, Comp>();
  let master: Comp | null = null;
  for (const e of vevents) {
    const rid = whenOf(prop(e, "RECURRENCE-ID"));
    if (rid) overrides.set(keyOf(rid), e); else if (!master) master = e;
  }
  const out: IcsEvent[] = [];
  const take = (e: IcsEvent | null) => { if (e && !e.cancelled && e.span.endDate >= fromDay && e.span.date <= toDay) out.push(e); };
  if (!master) {
    // Only changed occurrences of a series kept elsewhere: each on its own.
    for (const [k, e] of overrides) { if (out.length >= 500) break; const s = whenOf(prop(e, "DTSTART")); if (s) take(eventOf(e, s, whenOf(prop(e, "DTEND")), durationMs(prop(e, "DURATION")?.value ?? ""), `${prop(e, "UID")?.value ?? ""}#${k}`, true)); }
    return out;
  }
  const start = whenOf(prop(master, "DTSTART"));
  if (!start) return out;
  const end = whenOf(prop(master, "DTEND"));
  const dur = durationMs(prop(master, "DURATION")?.value ?? "");
  const uid = prop(master, "UID")?.value.trim() ?? "";
  if (uid.length > 255) return out; // review M3
  const rr = prop(master, "RRULE");
  const rule = rr ? ruleFrom(rr.value) : null;
  if (!rule) { take(eventOf(master, start, end, dur, uid, false)); return out; }
  // A series: each occurrence keeps the first one's time of day and length.
  const len = end ? ("ms" in end && "ms" in start ? end.ms - start.ms : "day" in end && "day" in start ? Date.parse(`${end.day}T12:00:00Z`) - Date.parse(`${start.day}T12:00:00Z`) : null) : dur;
  const ex = new Set(props(master, "EXDATE").slice(0, 200).flatMap((p) => p.value.split(",").slice(0, 2000).map((v) => ({ p, v }))).slice(0, 2000).map(({ p, v }) => whenOf({ ...p, value: v })).filter((w): w is When => !!w).map(keyOf));
  const startDay = "day" in start ? start.day : local(start.ms).date;
  const untilDay = rule.until ? ("day" in rule.until ? rule.until.day : local(rule.until.ms).date) : null;
  const wallTime = "ms" in start ? (() => { const tz = zoneOk(prop(master!, "DTSTART")!.params.TZID) ?? TZ; const p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(start.ms)); return { tz, p }; })() : null;
  for (const day of occurrences(startDay, rule, addDays(toDay, 1), untilDay, addDays(fromDay, -62))) {
    let s: When;
    if (!wallTime) s = { day };
    else {
      // The occurrence's day in the series' own zone, at the series' time of day there.
      const zday = "ms" in start ? new Date(start.ms).toLocaleDateString("en-CA", { timeZone: wallTime.tz }) : day;
      const shift = Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${startDay}T12:00:00Z`)) / 86_400_000);
      s = { ms: zonedMs(`${addDays(zday, shift)}T${wallTime.p}`, wallTime.tz) };
    }
    const k = keyOf(s);
    if (ex.has(k)) continue;
    const o = overrides.get(k);
    if (o) { const os = whenOf(prop(o, "DTSTART")) ?? s; take(eventOf(o, os, whenOf(prop(o, "DTEND")), durationMs(prop(o, "DURATION")?.value ?? ""), `${uid}#${k}`, true)); continue; }
    const e = len != null ? ("ms" in s ? { ms: s.ms + len } : { day: addDays(s.day, Math.round(len / 86_400_000)) }) : null;
    take(eventOf(master, s, e, null, `${uid}#${k}`, true));
  }
  return out;
}

// ---------- writing ----------

const pad = (n: number) => String(n).padStart(2, "0");
const utcStamp = (ms: number) => { const d = new Date(ms); return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`; };
const dayVal = (ymd: string) => ymd.replace(/-/g, "");
/** Folds a content line at 75 octets (RFC 5545 3.1). */
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let cur = "", n = 0;
  for (const ch of line) {
    const b = new TextEncoder().encode(ch).length;
    if (n + b > (out.length ? 74 : 75)) { out.push(cur); cur = ""; n = 0; }
    cur += ch; n += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}
export type IcsOut = {
  uid: string; title: string; location?: string; description?: string; span: Span; free?: boolean; visibility?: "public" | "private";
  reminders?: number[]; rrule?: string; guests?: string[]; organizer?: string; url?: string;
};
/** One plain event as a calendar object (times in America/Chicago, with its zone written out). */
export function buildIcs(e: IcsOut, now = Date.now()): string {
  const L: string[] = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Wrangler Portal//Calendar//EN", "CALSCALE:GREGORIAN"];
  if (e.span.start) L.push("BEGIN:VTIMEZONE", "TZID:America/Chicago", "BEGIN:DAYLIGHT", "TZOFFSETFROM:-0600", "TZOFFSETTO:-0500", "TZNAME:CDT", "DTSTART:19700308T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "END:DAYLIGHT", "BEGIN:STANDARD", "TZOFFSETFROM:-0500", "TZOFFSETTO:-0600", "TZNAME:CST", "DTSTART:19701101T020000", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU", "END:STANDARD", "END:VTIMEZONE");
  L.push("BEGIN:VEVENT", `UID:${e.uid}`, `DTSTAMP:${utcStamp(now)}`, `LAST-MODIFIED:${utcStamp(now)}`, `SUMMARY:${escapeText(e.title)}`);
  if (e.span.start) {
    L.push(`DTSTART;TZID=America/Chicago:${dayVal(e.span.date)}T${e.span.start.replace(":", "")}00`);
    const endT = e.span.end === "23:59" ? null : e.span.end ?? e.span.start;
    L.push(endT ? `DTEND;TZID=America/Chicago:${dayVal(e.span.endDate)}T${endT.replace(":", "")}00` : `DTEND;TZID=America/Chicago:${dayVal(addDays(e.span.endDate, 1))}T000000`);
  } else L.push(`DTSTART;VALUE=DATE:${dayVal(e.span.date)}`, `DTEND;VALUE=DATE:${dayVal(addDays(e.span.endDate, 1))}`);
  if (e.location) L.push(`LOCATION:${escapeText(e.location)}`);
  if (e.description) L.push(`DESCRIPTION:${escapeText(e.description)}`);
  if (e.url) L.push(`URL:${e.url}`);
  if (e.free) L.push("TRANSP:TRANSPARENT"); else L.push("TRANSP:OPAQUE");
  if (e.visibility) L.push(`CLASS:${e.visibility === "private" ? "PRIVATE" : "PUBLIC"}`);
  if (e.rrule) L.push(`RRULE:${e.rrule}`);
  if (e.guests?.length && e.organizer) {
    L.push(`ORGANIZER:mailto:${e.organizer}`);
    for (const g of e.guests) L.push(`ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${g}`);
  }
  L.push("END:VEVENT");
  for (const m of e.reminders ?? []) {
    L.splice(L.length - 1, 0, "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Reminder", `TRIGGER:-PT${m}M`, "END:VALARM");
  }
  L.push("END:VCALENDAR");
  return L.map(fold).join("\r\n") + "\r\n";
}
