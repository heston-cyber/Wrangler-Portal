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

// M2 (C-045, C-046, C-048): the event panel has the iPhone's fields and ⋯ menu; settings open from the calendar; the
// Agenda and Day get the week strip.
//   CV3 the event panel sends the extras the website keeps (PR 80), in the iPhone's order
//   CV4 the calendar's ⋯ opens Calendar settings; the week strip sits over the Agenda and Day
describe("CV3 event panel", () => {
  it("has the iPhone's fields, in its order, and sends the extras", () => {
    const from = cal.indexOf("function EventForm(");
    const f = cal.slice(from, cal.indexOf("const [confirm, confirmNode] = useConfirm();", from));
    const order = ["Title</span>", "Date</span>", "All day", "Repeat</span>", "Guests</span>", "Conferencing</span>", "Where</span>", "Notes</span>", "Calendar</span>", "Show as</span>", "Visibility</span>", "Alert</span>"];
    const at = order.map((x) => f.indexOf(x));
    expect(at.every((x) => x > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(f).toContain('reminders: reminder >= 0 ? [reminder] : [], busy: busyFree,');
    expect(f).toContain('ev?.conference ? { conference: "none" as const }'); // None takes a call link off an edit
    expect(f).toContain('kind === "apple" ? [] : kind === "google" ? ["meet"] : ["meet", ...(zoomOn && repeat === REPEATS[0] ? ["zoom"] : [])]');
    expect(f).toContain("guests: noGuests ? [] : emails");
    expect(cal).toContain('{edit && <MenuItem danger onSelect={() => void del()}>Delete event</MenuItem>}');
  });
});
describe("CV4 settings and week strip", () => {
  it("is reachable from the calendar", () => {
    expect(cal).toContain('<MenuItem onSelect={() => navigate("/settings/calendar")}>Calendar settings</MenuItem>');
    expect(cal).toContain("<WeekStrip anchor={anchor} today={today} onPick={setAnchor} /><Agenda");
    expect(cal).toContain("<WeekStrip anchor={anchor} today={today} onPick={setAnchor} /><WeekGrid start={anchor} n={1}");
  });
});

// M3 (C-062): Manage calendars from the calendar's Calendars button.
//   CV5 grouped by account; a row shows or hides (main: setShown, added: calendarAccounts.setCalendar, only its owner);
//       the square sets the default for new events in prefs "calendar", which the event panel then picks
describe("CV5 manage calendars", () => {
  it("shows, hides and sets the default", () => {
    const m = cal.slice(cal.indexOf("function ManageCalendars("), cal.indexOf("function useReconnect("));
    expect(cal).toContain('<Button onClick={() => setManage(true)}>Calendars</Button>');
    expect(m).toContain("r.main ? setShown({ calendarId: r.id, on: !r.on }) : setExtra({ calendarId: r.id, on: !r.on })");
    expect(m).toContain("can: !a.disconnected && !!a.mine");
    expect(m).toContain('setPref({ key: "calendar", value: { ...calPrefs, calendar: r.id } })');
    expect(m).toContain("if (!r.writable)");
    expect(cal).toContain('if (!ev && !calTouched && typeof prefCal === "string" && cals.some((c) => c.id === prefCal)) setCalendarId(prefCal);');
  });
});
