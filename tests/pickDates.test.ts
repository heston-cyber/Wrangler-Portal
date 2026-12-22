// C-092 (Dec 22): the shared date and time pickers read what people type, and C-090/C-091's menus turn a time on
// someone's own clock into the studio's. PD-T1 to PD-T6.
import { afterEach, describe, expect, it, vi } from "vitest";
import { addDay, addMonth, boxDay, dayText, monthDays, readDay, readTime, timeList, timeText } from "../src/lib/pickDates";
import { beforesLeft, centralNote, stillAhead, toCentral, toMine } from "../src/lib/myTime";

const today = "2026-12-22";
afterEach(() => vi.useRealTimers());

describe("C-092 pickers", () => {
  it("PD-T1 a day as people type it", () => {
    for (const s of ["12/23", "12/23/26", "12-23-2026", "Dec 23", "december 23rd", "23 Dec", "Wed, Dec 23, 2026", "2026-12-23", "tomorrow"]) expect(readDay(s, today), s).toBe("2026-12-23");
    expect(readDay("today", today)).toBe(today);
    expect(readDay("1/4", today)).toBe("2027-01-04"); // the nearest one, not eleven months ago
    expect(readDay("11/30", today)).toBe("2026-11-30");
    for (const s of ["", "2/30", "13/1", "soon", "de 3", "2026-02-30"]) expect(readDay(s, today), s).toBeNull();
    expect(readDay(dayText("2028-02-29"), today)).toBe("2028-02-29"); // what the box shows reads back as itself
  });
  it("PD-T1b the box leaves the year out only when it reads back as the same day", () => {
    expect(boxDay("2026-12-23", today)).toBe("Wed, Dec 23");
    expect(boxDay("2027-01-04", today)).toBe("Mon, Jan 4");
    expect(boxDay("2026-01-05", today)).toBe("Mon, Jan 5, 2026"); // "Jan 5" would mean next month
    expect(boxDay("", today)).toBe("");
    for (let i = -500; i < 900; i += 7) { const d = addDay(today, i); expect(readDay(boxDay(d, today), today)).toBe(d); }
  });
  it("PD-T2 a time as people type it", () => {
    const want: Record<string, string> = { "2:30 PM": "14:30", "230p": "14:30", "14:30": "14:30", "9": "09:00", "3": "15:00", "12": "12:00", "12am": "00:00", "12 p.m.": "12:00", noon: "12:00", midnight: "00:00", "7:05a": "07:05", "0730": "07:30" };
    for (const [s, t] of Object.entries(want)) expect(readTime(s), s).toBe(t);
    for (const s of ["", "25", "9:75", "13pm", "0am", "later"]) expect(readTime(s), s).toBeNull();
    for (const t of timeList(15)) expect(readTime(timeText(t)), t).toBe(t);
  });
  it("PD-T3 the month: six weeks from a Sunday, and month steps that stay in the month", () => {
    const m = monthDays("2026-12-22");
    expect(m).toHaveLength(42);
    expect([m[0], m[2], m[41]]).toEqual(["2026-11-29", "2026-12-01", "2027-01-09"]);
    expect(addMonth("2026-12-31", 2)).toBe("2027-02-28");
    expect(addMonth("2026-01-15", -1)).toBe("2025-12-15");
    expect(addDay("2027-03-14", 1)).toBe("2027-03-15"); // over a clock change
  });
  it("PD-T4 the list keeps a time that falls between its steps", () => {
    expect(timeList(15)).toHaveLength(96);
    expect(timeList(15, "09:07")).toContain("09:07");
    expect(timeList(15, "09:07").indexOf("09:07")).toBe(37);
  });
  it("PD-T5 a time on someone's own clock is saved as the studio's and shown back as theirs", () => {
    expect(toCentral("2026-12-23", "09:00", "America/New_York")).toEqual({ day: "2026-12-23", time: "08:00", zone: "America/New_York" });
    expect(toCentral("2026-12-23", "00:30", "Europe/London")).toMatchObject({ day: "2026-12-22", time: "18:30" });
    expect(toMine("2026-12-23", "08:00", "America/New_York")).toEqual({ day: "2026-12-23", time: "09:00" });
    expect(toCentral("2026-12-23", "09:00", "America/Chicago")).toMatchObject({ day: "2026-12-23", time: "09:00" });
    expect(centralNote(Date.now(), "America/Chicago")).toBe("");
    expect(centralNote(Date.now(), "America/New_York")).toBe(" Central");
  });
  it("PD-T6 only what's still to come is offered", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-22T19:35:00Z")); // 1:35 PM Central
    expect(stillAhead(today, "12:00", "America/Chicago")).toBe(false);
    expect(stillAhead(today, "17:00", "America/Chicago")).toBe(true);
    expect(beforesLeft(today, "14:00").map((b) => b.before)).toEqual([15]); // 25 minutes away
    expect(beforesLeft(today, "15:00", [30]).map((b) => b.before)).toEqual([15, 60]);
    expect(beforesLeft(today, null)).toEqual([]);
  });
});
