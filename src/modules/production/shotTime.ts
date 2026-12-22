// Shot lists: time and day labels shared by the pages, the block and the PDF.
/** "07:30", "7:30", "6", "06" or "6:30 AM" → [hours, minutes]; null when it isn't a time. Dec 21: the sample business's
 *  shoot was saved as "6:30 AM" and showed "Call 6:NaN AM" on the shoot page. */
export function hm(t: string | null | undefined): [number, number] | null {
  const x = /^\s*(\d{1,2})(?::(\d{1,2}))?\s*([ap])?\.?m?\.?\s*$/i.exec(t ?? "");
  if (!x) return null;
  let h = Number(x[1]);
  const m = Number(x[2] ?? 0), ap = x[3]?.toLowerCase();
  if (ap) { if (h < 1 || h > 12) return null; h = (h % 12) + (ap === "p" ? 12 : 0); }
  return h > 23 || m > 59 ? null : [h, m];
}
/** "07:30" → "7:30 AM"; anything that isn't a time is shown as written. */
export function clock(t: string) {
  const v = hm(t);
  if (!v) return (t ?? "").trim();
  const [h, m] = v;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
/** A setup's window: "7:30–8:30 AM" (one AM/PM when both share it), "7:30 AM", or "". */
export function windowOf(start: string | null, end: string | null) {
  if (!start) return "";
  if (!end) return clock(start);
  const a = clock(start), b = clock(end);
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)}–${b}` : `${a}–${b}`;
}
/** "2026-11-16" → "Mon 11/16". */
export const shortDay = (ymd: string) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  return `${d.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short" })} ${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
};
