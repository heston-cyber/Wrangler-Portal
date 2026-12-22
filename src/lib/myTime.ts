// C-090, C-091 (Dec 22): reminders are saved in the studio's time (Central) and picked and shown in this person's own.
// For anyone in Central time the two are the same.
import { BEFORES, CENTRAL, beforeLabel, centralMs, clock, wallIn, zonedMs } from "../../convex/lib/tasks";

export const myZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || CENTRAL; } catch { return CENTRAL; } };
/** A day and time on this person's clock, as the server saves it. */
export function toCentral(day: string, time: string, zone = myZone()): { day: string; time: string; zone: string } {
  return { ...wallIn(zonedMs(day, time, zone), CENTRAL), zone };
}
/** A saved day and time (Central) on this person's clock. */
export const toMine = (day: string, time: string, zone = myZone()) => (zone === CENTRAL ? { day, time } : wallIn(centralMs(day, time), zone));
/** Still to come, for a day and time on this person's clock. */
export const stillAhead = (day: string, time: string, zone = myZone()) => zonedMs(day, time, zone) > Date.now();
/** "Central" beside a studio time, for someone whose clock reads differently. */
export const centralNote = (now = Date.now(), zone = myZone()) => { const a = wallIn(now, zone), b = wallIn(now, CENTRAL); return a.day === b.day && a.time === b.time ? "" : " Central"; };
/** A studio time as shown: "2:00 PM", or "2:00 PM Central" away from it. */
export const studioClock = (time: string) => `${clock(time)}${centralNote()}`;
/** The "before" reminders that can still be set for a day and time (Central), without the ones already on. */
export const beforesLeft = (day: string | null, time: string | null, have: number[] = [], now = Date.now()) =>
  (day && time ? BEFORES.filter((m) => !have.includes(m) && centralMs(day, time) - m * 60_000 > now).map((m) => ({ before: m, label: beforeLabel(m) })) : []);
