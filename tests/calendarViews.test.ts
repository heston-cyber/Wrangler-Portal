// M1 (Mac parity, C-044 + C-059 on the desktop, Dec 19): the desktop calendar's time views and making an event by dragging.
//   CV1 Week, 3 days, 2 days and Day share one time grid, with as many columns as days
//   CV2 dragging over empty time opens the new-event panel with that range; a plain click still opens an hour
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const cal = readFileSync("src/modules/production/Calendar.tsx", "utf8");
const css = readFileSync("src/portal.css", "utf8");

describe("CV1 time views", () => {
  it("each view is a number of days on the one time grid", () => {
    expect(cal).toContain('const SPAN: Partial<Record<View, number>> = { week: 7, "3day": 3, "2day": 2, "1day": 1 };');
    expect(cal).toMatch(/span \? <WeekGrid start=\{view === "week" \? startOfWeek\(anchor\) : anchor\} n=\{span\}/);
    expect(cal).toContain('style={{ "--cal-n": n } as React.CSSProperties}');
    for (const sel of [".cal-whead { grid-template-columns: 56px repeat(var(--cal-n, 7),", ".cal-adcols { display: grid; grid-template-columns: repeat(var(--cal-n, 7),", ".cal-wcols { position: relative; display: grid; grid-template-columns: repeat(var(--cal-n, 7),"]) expect(css).toContain(sel);
    // the arrows step by as many days as the view shows
    expect(cal).toContain('addDays(view === "week" ? startOfWeek(anchor) : anchor, (span ?? 7) * n)');
  });
});

describe("CV2 drag to create", () => {
  it("a drag gives its range, a click an hour", () => {
    const up = cal.slice(cal.indexOf("const mkUp = () =>"), cal.indexOf("onAdd(m.day, toHHMM(s), toHHMM(e));") + 40);
    expect(up).toContain("if (!m.moved) { onAdd(m.day, toHHMM(Math.min(23 * 60, Math.floor(m.m0 / 15) * 15))); return; }");
    expect(cal).toContain("setForm({ init: { date, endDate: date, ...(start ? { start, end: end ?? toHHMM(");
    expect(cal).toContain("onPointerDown={mkDown(day)} onPointerMove={mkMove} onPointerUp={mkUp}");
  });
});
