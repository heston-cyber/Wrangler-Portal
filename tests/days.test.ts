// MT2: the quick "which day is it there" (convex/lib/days.ts) says what Intl says, in every kind of zone, around each clock change.
import { expect, test } from "vitest";
import { dayOf } from "../convex/lib/days";

test("dayOf gives Intl's own day", () => {
  const wrong: string[] = [];
  for (const tz of ["America/Chicago", "America/New_York", "UTC", "Asia/Kolkata", "Australia/Lord_Howe", "Pacific/Apia", "America/St_Johns", "Europe/London"]) {
    const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    const check = (ms: number) => { if (dayOf(ms, tz) !== f.format(new Date(ms))) wrong.push(`${tz} ${new Date(ms).toISOString()}: ${dayOf(ms, tz)}, not ${f.format(new Date(ms))}`); };
    for (let ms = Date.UTC(2025, 11, 30), end = Date.UTC(2027, 0, 3); ms < end; ms += 47 * 60_000 + 13_001) check(ms);
    for (const ms of [0, 1, Date.UTC(2011, 11, 30, 9, 59, 59, 999), Date.UTC(2011, 11, 30, 10), Date.UTC(1999, 11, 31, 23, 59, 59, 999)]) check(ms); // (Apia skipped a day)
  }
  expect(wrong).toEqual([]);
  expect(() => dayOf(0, "Nowhere/Here")).toThrow(RangeError);
});
