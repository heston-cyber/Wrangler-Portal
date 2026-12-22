// @vitest-environment jsdom
// C-120 to C-124 (Dec 22, "change the Mac app calendar design to match this one closer. Keep the mobile design the way it
// is"): the calendar on a computer.
//   DC1 rows: a bar keeps one row across its days; what doesn't fit is counted, and no bar is cut in half
//   DC2 a day's timed events: later ones lie on top, ones that start together share the width, nothing overflows the day
//   DC3 what's a bar, what's over (an open task never is), how times read
//   DC4 a second time zone: read from the shared setting, its hours right, half hours and clock changes included
//   DC5 month: 6 weeks, today, a bar over its days, "N more" opens the day, a dashed invite, a click adds
//   DC6 week: day heads, the strip folds, the now-line, events placed by the hour, the second zone's hours
//   DC7 left panel: calendars under their account, Default, hidden ones; WP's own layers stay
//   DC9 year: twelve months, today marked once, a month and a day open; a phone shows Month instead
//   DC8 phones keep their own calendar and never draw this one
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { barPieces, clockRange, dayLine, fitRows, isBar, isPast, layerDay, packDays, secondZone, spanTitle, zoneClock, zoneName, type Item } from "../src/modules/production/calendarModel";

const calls: Array<{ name: string; args: any }> = [];
let prefs: Record<string, unknown> = {};
vi.mock("convex/react", () => ({
  useQuery: (ref: any) => (getFunctionName(ref) === "prefs:mine" ? prefs : undefined),
  useMutation: (ref: any) => async (args: any) => { calls.push({ name: getFunctionName(ref), args }); },
  useAction: () => async () => ({}),
}));
import { CalPanel, DeskMonth, DeskWeek, DeskYear } from "../src/modules/production/DeskCalendar";

// Just enough to draw a part and press things in it.
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, host: HTMLElement;
const cleanup = () => { act(() => root?.unmount()); root = null; host?.remove(); };
function render(el: React.ReactElement) { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); act(() => root!.render(el)); return host; }
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
/** The one button (or switch, menu item) whose name matches. */
function button(name: string | RegExp): HTMLElement {
  const all = [...document.querySelectorAll<HTMLElement>("button, a")].filter((b) => { const n = b.getAttribute("aria-label") ?? b.textContent ?? ""; return typeof name === "string" ? n === name : name.test(n); });
  expect(all, String(name)).toHaveLength(1);
  return all[0];
}
const titled = (t: string) => document.querySelector<HTMLElement>(`[title^="${t}"]`)!;

const it0 = (key: string, date: string, x: Partial<Item> = {}): Item => ({ key, kind: "event", title: key, date, endDate: date, start: null, end: null, color: 0, where: null, source: "Google", guests: [], canDrag: true, ref: {}, ...x });
const at = (key: string, date: string, start: string, end: string, x: Partial<Item> = {}) => it0(key, date, { start, end, ...x });
const WEEK = ["2026-12-20", "2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-22T21:44:00Z")); // 3:44 PM Central
  (globalThis as any).ResizeObserver ??= class { observe() {} disconnect() {} };
  calls.length = 0; prefs = {};
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("DC1 rows", () => {
  it("a bar takes one row all the way across; timed events fill the first free one, a shoot first", () => {
    const p = packDays([at("call", WEEK[2], "09:00", "10:00"), it0("trip", WEEK[1], { endDate: WEEK[4] }), at("shoot", WEEK[2], "13:00", "18:00", { kind: "shoot" }), it0("carry", "2026-12-18", { endDate: WEEK[1] })], WEEK);
    const row = Object.fromEntries(p.map((x) => [x.item.key, [x.from, x.to, x.row, x.startsHere, x.endsHere]]));
    expect(row).toEqual({ carry: [0, 1, 0, false, true], trip: [1, 4, 1, true, true], shoot: [2, 2, 0, true, true], call: [2, 2, 2, true, true] });
  });
  it("counts what doesn't fit, on every day it runs", () => {
    const p = packDays([it0("a", WEEK[0], { endDate: WEEK[6] }), it0("b", WEEK[0], { endDate: WEEK[2] }), it0("c", WEEK[2], { endDate: WEEK[3] }), it0("d", WEEK[2])], WEEK);
    expect(fitRows(p, 7, 4).more).toEqual([0, 0, 0, 0, 0, 0, 0]);
    const { shown, more } = fitRows(p, 7, 2);
    expect(shown.map((x) => x.item.key)).toEqual(["a"]); // b would need the row that "N more" takes on the 22nd
    expect(more).toEqual([1, 1, 3, 1, 0, 0, 0]);
  });
  it("a project's bar names it once and marks each of its dates", () => {
    const x = it0("p", "2026-12-18", { kind: "project", endDate: WEEK[5], marks: [{ label: "Rough cut", date: WEEK[3] }, { label: "Final", date: WEEK[5] }] });
    expect(barPieces(packDays([x], WEEK)[0], WEEK)).toEqual([{ from: 0, len: 3, name: true, mark: null }, { from: 3, len: 2, name: false, mark: "Rough cut" }, { from: 5, len: 1, name: false, mark: "Final" }]);
  });
});

describe("DC2 overlaps", () => {
  const D = WEEK[3];
  it("lies a later one over an earlier one, and says how much of it still shows", () => {
    const [a, b] = layerDay([at("a", D, "10:00", "12:30"), at("b", D, "11:00", "12:00")], D);
    expect(a).toMatchObject({ left: 0, width: 1, clear: 60 });
    expect(b.left).toBeGreaterThan(0); expect(b.left + b.width).toBeCloseTo(1); expect(b.z).toBeGreaterThan(a.z);
  });
  it("shares the width between ones that start together, and never leaves the day", () => {
    const out = layerDay([at("a", D, "14:00", "15:30"), at("b", D, "14:00", "15:00"), at("c", D, "14:15", "15:00"), at("d", D, "15:45", "16:00")], D);
    const by = Object.fromEntries(out.map((x) => [x.item.key, x]));
    expect(by.a.left).toBe(0); expect(by.b.left).toBeCloseTo(1 / 3); expect(by.c.left).toBeCloseTo(2 / 3);
    expect(by.a.left + by.a.width * by.a.text).toBeLessThanOrEqual(by.b.left + 0.001); // its words end where the next one starts
    for (const x of out) expect(x.left + x.width).toBeLessThanOrEqual(1.0001);
    expect(by.d).toMatchObject({ left: 0, width: 1 }); // no overlap: the whole width again
  });
  it("splits one that runs past midnight between its two days", () => {
    const x = at("late", D, "22:00", "02:00", { endDate: WEEK[4] });
    expect(isBar(x)).toBe(false);
    expect(layerDay([x], D)[0]).toMatchObject({ top: 1320, bottom: 1440 }); expect(layerDay([x], WEEK[4])[0]).toMatchObject({ top: 0, bottom: 120 });
  });
});

describe("DC3 bars, past, words", () => {
  it("reads right", () => {
    const now = { date: WEEK[2], min: 15 * 60 + 44 };
    expect(isBar(it0("x", WEEK[1]))).toBe(true); expect(isBar(at("x", WEEK[1], "09:00", "09:00", { endDate: WEEK[2] }))).toBe(true); expect(isBar(at("x", WEEK[1], "09:00", "10:00"))).toBe(false);
    expect(isPast(at("x", WEEK[2], "14:00", "15:00"), now)).toBe(true); expect(isPast(at("x", WEEK[2], "15:00", "16:00"), now)).toBe(false);
    expect(isPast(it0("x", WEEK[2]), now)).toBe(false); expect(isPast(it0("x", WEEK[1]), now)).toBe(true);
    expect(isPast(it0("x", WEEK[1], { kind: "task" }), now)).toBe(false);
    expect(clockRange("10:00", "11:30")).toBe("10 – 11:30 AM"); expect(clockRange("10:00", "12:30")).toBe("10 AM – 12:30 PM");
    expect(dayLine(WEEK[2])).toEqual({ name: "Tue", num: 22 });
    expect(spanTitle("2026-12-20", "2026-12-26")).toBe("December 2026"); expect(spanTitle("2026-12-27", "2027-01-02")).toBe("December 2026 – January 2027");
  });
});

describe("DC4 a second time zone", () => {
  it("reads the setting the iPhone app shares, and its hours", () => {
    expect(secondZone({ zones: ["America/New_York"] })).toBe("America/New_York");
    for (const bad of [undefined, null, {}, { zones: [] }, { zones: ["Not/AZone"] }, { zones: "x" }, { zones: [5] }]) expect(secondZone(bad)).toBeNull();
    expect(zoneName("America/Chicago", WEEK[2])).toBe("CST"); expect(zoneName("America/Chicago", "2026-07-01")).toBe("CDT");
    expect(zoneClock("America/New_York", WEEK[2], 9 * 60)).toBe("10 AM"); expect(zoneClock("America/Los_Angeles", WEEK[2], 60)).toBe("11 PM");
    expect(zoneClock("Asia/Kolkata", WEEK[2], 9 * 60)).toBe("8:30 PM");
    expect(zoneClock("Europe/London", "2027-03-20", 9 * 60)).toBe("2 PM"); expect(zoneClock("Europe/London", "2027-04-01", 9 * 60)).toBe("3 PM"); // the US clocks change first
  });
  it("the + adds one and keeps the setting's other parts", async () => {
    prefs = { calendar: { calendar: "home" } };
    week([]);
    click(button("Add a second time zone"));
    click(button(/^Pacific/));
    expect(calls).toEqual([{ name: "prefs:set", args: { key: "calendar", value: { calendar: "home", zones: ["America/Los_Angeles"] } } }]);
  });
});

const fns = () => ({ onOpen: vi.fn(), onAdd: vi.fn(), onDrop: vi.fn(), onDay: vi.fn() });
describe("DC5 month", () => {
  it("draws six weeks, bars across days, and what's hidden", () => {
    const f = fns();
    const many = Array.from({ length: 7 }, (_, i) => at(`m${i}`, WEEK[4], `${10 + i}:00`, `${10 + i}:30`));
    const container = render(<DeskMonth anchor="2026-12-22" today="2026-12-22" selected={null} items={[it0("trip", WEEK[1], { endDate: WEEK[3] }), at("invite", WEEK[5], "09:00", "10:00", { unanswered: true }), at("gone", WEEK[0], "09:00", "10:00"), ...many]} {...f} />);
    expect(container.querySelectorAll(".cdm-week")).toHaveLength(6); expect(container.querySelectorAll(".cdm-day")).toHaveLength(42);
    expect(container.querySelector(".num.today")!.textContent).toBe("22");
    const trip = container.querySelector<HTMLElement>(".cd-item.bar")!;
    expect(trip.className).toMatch(/\bbs\b.*\bbe\b/); expect(parseFloat(trip.style.width)).toBeCloseTo(300 / 7, 3); expect(parseFloat(trip.style.left)).toBeCloseTo(100 / 7, 3);
    expect(button(/invite.*not answered yet/).className).toContain("ask");
    expect(button(/gone/).className).toContain("past");
    click(button(/more on Thu Dec 24/)); expect(f.onDay).toHaveBeenCalledWith(WEEK[4]);
    click(container.querySelectorAll(".cdm-day")[0]); expect(f.onAdd).toHaveBeenCalledWith("2026-11-29");
    click(trip); expect(f.onOpen.mock.calls[0][0].key).toBe("trip");
  });
});

function week(items: Item[], over: Record<string, unknown> = {}) {
  const f = { ...fns(), setFolded: vi.fn() };
  return { ...f, container: render(<DeskWeek start={WEEK[0]} n={7} today={WEEK[2]} selected={null} folded={false} items={items} {...f} {...over} />) };
}
describe("DC6 week", () => {
  it("draws the days, the now-line and events by the hour", () => {
    const { container, onOpen, onDay } = week([at("edit", WEEK[2], "16:00", "17:00"), at("early", WEEK[2], "09:00", "10:00"), it0("trip", WEEK[1], { endDate: WEEK[3] })]);
    expect(container.querySelector(".cdw-dh.today")!.textContent).toBe("Tue22");
    expect(container.querySelector(".cdw-hours em")!.textContent).toBe("3:44 PM");
    expect(parseFloat(container.querySelector<HTMLElement>(".cdw-now")!.style.top)).toBeCloseTo(((15 * 60 + 44) / 60) * 50, 2); // jsdom rounds to a thousandth
    const ev = titled("edit"); expect(ev.style.top).toBe("801px"); expect(ev.style.height).toBe("48px"); expect(ev.textContent).toBe("edit4 – 5 PM");
    expect(titled("early").className).toContain("past"); expect(ev.className).not.toContain("past");
    click(ev); expect(onOpen.mock.calls[0][0].key).toBe("edit");
    click(button("Fri Dec 25: see the day")); expect(onDay).toHaveBeenCalledWith(WEEK[5]);
    expect(container.querySelector(".cdw-fold")).toBeNull(); // one row: nothing to fold
  });
  it("folds a tall all-day strip to three rows and says what's under it", () => {
    const bars = ["a", "b", "c", "d", "e"].map((k) => it0(k, WEEK[2]));
    const open = week(bars); expect(open.container.querySelectorAll(".cd-item")).toHaveLength(5);
    click(button("Fold the all-day events")); expect(open.setFolded).toHaveBeenCalledWith(true); cleanup();
    const shut = week(bars, { folded: true }); expect(shut.container.querySelectorAll(".cd-item")).toHaveLength(2);
    click(button("3 more on Tue Dec 22")); expect(shut.setFolded).toHaveBeenCalledWith(false);
  });
  it("shows the second zone's hours beside Central", () => {
    prefs = { calendar: { zones: ["America/New_York"] } };
    const { container } = week([]);
    expect(container.querySelector(".cdw-zones")!.textContent).toBe("ESTCST");
    expect(container.querySelector(".cdw-hours span:nth-child(9)")!.textContent).toBe("10 AM9 AM");
  });
  it("another week has no now-line", () => { expect(week([], { start: "2026-12-27" }).container.querySelector(".cdw-now, .cdw-hours em")).toBeNull(); });
});

describe("DC7 left panel", () => {
  const d: any = {
    today: WEEK[2], conn: { state: "ok", email: "studio@example.com", picked: "main", calendars: [{ id: "main", name: "Studio", color: 7, on: true, writable: true }, { id: "own", name: "Personal", color: 4, on: false, writable: true }] },
    extra: [{ id: "a1", provider: "apple", email: "sample@icloud.example", mine: true, disconnected: false, calendars: [{ id: "home", name: "Home", color: 2, on: true, writable: true }] }],
  };
  const layers = { shoots: true, dates: true, projects: true, tasks: false };
  const panel = (setLayers = vi.fn()) => { render(<CalPanel d={d} anchor="2026-12-22" shown={{ from: WEEK[0], to: WEEK[6] }} today={WEEK[2]} layers={layers} setLayers={setLayers} onPick={vi.fn()} onFold={vi.fn()} />); return setLayers; };
  it("lists calendars under their account, the default and the hidden ones", () => {
    panel();
    const row = (n: string) => button(`Show ${n}`);
    expect([...document.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["WP", "studio@example.com", "sample@icloud.example · Apple"]);
    expect(row("Studio").textContent).toContain("Default"); expect(row("Home").textContent).not.toContain("Default");
    expect(row("Personal").getAttribute("aria-checked")).toBe("false"); expect(row("Personal").className).toContain("hid");
    click(row("Personal")); click(row("Home"));
    expect(calls).toEqual([{ name: "calendarSync:setShown", args: { calendarId: "own", on: true } }, { name: "calendarAccounts:setCalendar", args: { calendarId: "home", on: false } }]);
    expect(document.querySelectorAll(".cdp-days .lit")).toHaveLength(7); expect(document.querySelector(".cdp-days .today")!.textContent).toBe("22");
  });
  it("follows the default chosen on this account, and keeps WP's own layers", () => {
    prefs = { calendar: { calendar: "home" } };
    const set = panel();
    expect(button("Show Home").textContent).toContain("Default");
    for (const n of ["Shoots", "Edit dates", "Projects", "Tasks"]) expect(button(`Show ${n}`)).toBeTruthy();
    click(button("Show Tasks")); expect(set).toHaveBeenCalledWith({ ...layers, tasks: true });
  });
});

describe("DC8 phones", () => {
  it("return their own page before anything of the computer's is drawn", () => {
    const cal = readFileSync("src/modules/production/Calendar.tsx", "utf8");
    const page = cal.slice(cal.indexOf("export default function CalendarPage()"));
    const phone = page.slice(page.indexOf("if (narrow) return ("), page.indexOf("// ----- computers"));
    expect(phone).toContain("<PhoneMonth"); expect(phone).toContain("<Agenda"); expect(phone).toContain("<SyncCard");
    expect(phone).not.toMatch(/Desk(Month|Week)|CalPanel|className="[^"]*\bcd[kmwp]?-/);
    // and its styles name only the computer's own classes
    const css = readFileSync("src/modules/production/calendar.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const m of css.matchAll(/(?:^|\})\s*([^{}@]+)\{/g)) for (const sel of m[1].split(/,(?![^(]*\))/)) if (!/^\s*(from|to)\s*$/.test(sel)) expect(sel).toMatch(/\.cd/);
  });
});

describe("DC9 year (Heston, Dec 22: \"calendar still needs a year view\")", () => {
  it("shows the year's twelve months, every day once, and marks today", () => {
    const h = render(<DeskYear anchor="2026-05-14" today="2026-12-22" onMonth={() => {}} onDay={() => {}} />);
    expect([...h.querySelectorAll("section")].map((m) => m.getAttribute("aria-label"))).toEqual(["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((m) => `${m} 2026`));
    expect(h.querySelectorAll(".cdp-days button")).toHaveLength(365);
    expect([...h.querySelectorAll("[aria-current]")].map((d) => d.getAttribute("aria-label"))).toEqual(["Tue Dec 22"]);
    // January 1, 2026 is a Thursday: four empty places before it (Sunday first)
    expect([...h.querySelector("section .cdp-days")!.children].slice(7, 12).map((x) => x.textContent)).toEqual(["", "", "", "", "1"]);
  });
  it("a leap year has its 29th, and another year marks no today", () => {
    const h = render(<DeskYear anchor="2028-01-01" today="2026-12-22" onMonth={() => {}} onDay={() => {}} />);
    expect(h.querySelectorAll(".cdp-days button")).toHaveLength(366);
    expect(h.querySelectorAll("[aria-current], .now")).toHaveLength(0);
  });
  it("a month's name opens the month, a day opens the day", () => {
    const opened: string[] = [];
    render(<DeskYear anchor="2026-12-22" today="2026-12-22" onMonth={(m) => opened.push(`month ${m}`)} onDay={(d) => opened.push(`day ${d}`)} />);
    click(button("March")); click(button("Fri Jul 10"));
    expect(opened).toEqual(["month 2026-03-01", "day 2026-07-10"]);
  });
  it("is in the view menu, steps a year at a time, and a phone shows Month instead", () => {
    const cal = readFileSync("src/modules/production/Calendar.tsx", "utf8");
    expect(cal).toContain('["month", "Month"], ["year", "Year"], ["agenda", "Agenda"]');
    expect(cal).toContain('view === "year" ? addMonths(anchor, 12 * n)');
    expect(cal).toContain('const view = narrow && viewAs === "year" ? "month" : viewAs;');
  });
});
