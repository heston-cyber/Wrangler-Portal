// Marketing › Calendar (MK3): T3.3 the switches and what they show, where a post sits, and what a drop means.
import { afterEach, describe, expect, test, vi } from "vitest";
import { dropTime, isShown, planDrop, spot, timeOn, toneOf, whyNotThere } from "../src/modules/marketing/calendar/model";
import { calsOf, firstShown, partData, readShown, shownKey } from "../src/modules/production/calendarParts";
import { setPlace } from "../src/lib/place";

const post = (o: Record<string, unknown> = {}) => ({ _id: "p", title: "Post", status: "approved", day: "2026-12-24", time: "10:00", at: null, postedAt: null, places: [{ platform: "instagram" }, { platform: "tiktok" }], ...o }) as any;
afterEach(() => { setPlace(null, false); vi.useRealTimers(); });

describe("Marketing: dropping a post on the Calendar (MK3)", () => {
  const now = { date: "2026-12-22", min: 15 * 60 };
  const plan = (o: Record<string, unknown>, tray: boolean, to: any) => planDrop(post(o), tray, { time: null, ...to }, now);

  test("T3.1 to another day: its time stays, and Undo puts back the day and time it had", () => {
    expect(plan({ status: "scheduled" }, false, { day: "2026-12-26" })).toEqual({ save: { day: "2026-12-26", time: "10:00" }, undo: { day: "2026-12-24", time: "10:00" } });
    expect(plan({ status: "review" }, false, { day: "2026-12-26", time: "14:15" })).toEqual({ save: { day: "2026-12-26", time: "14:15" }, undo: { day: "2026-12-24", time: "10:00" } });
    expect(plan({ time: null }, false, { day: "2026-12-26" })).toEqual({ save: { day: "2026-12-26", time: null }, undo: { day: "2026-12-24", time: null } });
    expect(plan({}, false, { day: "2026-12-24" })).toEqual({ stay: true });
    // One that was late can move on, but there's no going back to a time that has passed.
    expect(plan({ status: "scheduled", day: "2026-12-22", time: "09:00" }, false, { day: "2026-12-23" })).toEqual({ save: { day: "2026-12-23", time: "09:00" }, undo: null });
    expect(plan({ status: "scheduled" }, false, { day: "2026-12-22" })).toEqual({ no: "That time has passed. Pick a later one." });
  });

  test("T3.2 from Unscheduled: the hour dropped on, else the time it had, else noon; Undo keeps the time it had", () => {
    const tray = (o: Record<string, unknown>, to: any) => plan({ day: null, ...o }, true, to);
    expect(tray({ time: "18:00" }, { day: "2026-12-26" })).toEqual({ save: { day: "2026-12-26", time: "18:00" }, undo: { day: null, time: "18:00" } });
    expect(tray({ time: null }, { day: "2026-12-26" })).toEqual({ save: { day: "2026-12-26", time: "12:00" }, undo: { day: null, time: null } });
    expect(tray({ time: "18:00" }, { day: "2026-12-26", time: "09:30" })).toMatchObject({ save: { time: "09:30" } });
    expect(tray({ time: "09:00" }, { day: "2026-12-22" })).toMatchObject({ save: { day: "2026-12-22", time: "15:30" } }); // nine has passed today
    expect(tray({ time: null }, { day: "2026-12-22", time: "14:00" })).toEqual({ no: "That time has passed. Pick a later one." });
    expect(planDrop(post({ day: null, time: null }), true, { day: "2026-12-22", time: null }, { ...now, min: 23 * 60 + 50 })).toEqual({ no: "It's too late today. Pick another day." });
  });

  test("T3.2 Pick a date starts at the time the post had, when that still fits the day", () => {
    expect([timeOn({ time: "18:00" }, "2026-12-26", now), timeOn({ time: "18:00" }, "2026-12-22", now), timeOn({ time: "09:00" }, "2026-12-22", now), timeOn({ time: null }, "2026-12-26", now)]).toEqual(["18:00", "18:00", "15:30", "12:00"]);
  });

  test("the week's No time row takes only a post without one", () => {
    expect(plan({}, false, { day: "2026-12-26", loose: true })).toEqual({ no: "It has a time. Drop it on an hour." });
    expect(plan({ time: null }, false, { day: "2026-12-26", loose: true })).toMatchObject({ save: { day: "2026-12-26", time: null } });
  });

});

// C-174 (Heston, Dec 23): Tasks, Marketing and Shoots open the main calendar in place, each with only its own things on.
describe("C-174: a part's own switches", () => {
  test("each part opens with only its own things on, and remembers them for itself, one business at a time", () => {
    const on = (p: "tasks" | "marketing" | "shoots") => Object.entries(firstShown(p).layers).filter(([, v]) => v).map(([k]) => k);
    expect([on("tasks"), on("marketing"), on("shoots")]).toEqual([["tasks"], ["social"], ["shoots"]]);
    expect(readShown("tasks", null)).toEqual(firstShown("tasks"));
    const mine = { layers: { ...firstShown("marketing").layers, shoots: true }, cals: ["acct:a1:home"], platforms: { ...firstShown("marketing").platforms, tiktok: false } };
    expect(readShown("marketing", JSON.stringify(mine))).toEqual(mine);
    // Half-saved, older or broken: what can be read, over a first visit.
    expect(readShown("shoots", '{"layers":{"tasks":true,"dates":"yes"},"cals":[1,"x"]}')).toEqual({ ...firstShown("shoots"), layers: { ...firstShown("shoots").layers, tasks: true }, cals: ["x"] });
    for (const bad of ["", "nope", "[]", "3", "null"]) expect(readShown("tasks", bad)).toEqual(firstShown("tasks"));
    setPlace("biz1", true); const one = shownKey("tasks");
    setPlace("biz2", true); expect(shownKey("tasks")).not.toBe(one);
    expect(new Set((["tasks", "marketing", "shoots"] as const).map(shownKey)).size).toBe(3);
    expect(shownKey("tasks")).not.toContain("wp.cal.layers"); // the main calendar's own
  });

  test("Shoots starts with the calendar shoots go on; the others with none; what was picked wins", () => {
    expect([calsOf("shoots", firstShown("shoots"), "work"), calsOf("shoots", firstShown("shoots"), null), calsOf("tasks", firstShown("tasks"), "work"), calsOf("marketing", firstShown("marketing"), "work")]).toEqual([["work"], [], [], []]);
    expect(calsOf("shoots", { ...firstShown("shoots"), cals: [] }, "work")).toEqual([]); // turned off there
  });

  test("a part sees its own calendars on, and only their events; the main calendar's answer isn't changed", () => {
    const d = { conn: { calendars: [{ id: "work", on: false }, { id: "home", on: true }] }, extra: [{ calendars: [{ id: "acct:1:x", on: true }] }], events: [{ calendarId: "work", n: 1 }, { calendarId: "home", n: 2 }, { calendarId: "acct:1:x", n: 3 }] };
    const was = JSON.stringify(d), out = partData(d, ["work"]);
    expect(out.conn.calendars.map((c) => c.on)).toEqual([true, false]);
    expect(out.extra[0]!.calendars[0]!.on).toBe(false);
    expect(out.events).toEqual([{ calendarId: "work", n: 1 }]);
    expect(JSON.stringify(d)).toBe(was);
  });
});

describe("Marketing: posts on the calendar (MK3)", () => {
  test("T3.3 a post shows while one of its platforms is on; one that goes nowhere yet shows with any", () => {
    const off = (...k: string[]) => ({ instagram: true, tiktok: true, youtube: true, ...Object.fromEntries(k.map((x) => [x, false])) });
    expect([isShown(post(), off("instagram")), isShown(post(), off("instagram", "tiktok"))]).toEqual([true, false]);
    expect([isShown(post({ places: [] }), off("instagram", "tiktok")), isShown(post({ places: [] }), off("instagram", "tiktok", "youtube"))]).toEqual([true, false]);
  });

  test("a posted post is on the day it went up, and its colour says where it stands", () => {
    const up = post({ _id: "u", status: "posted", postedAt: Date.parse("2026-12-25T03:15:00Z") });
    expect(spot(up)).toEqual({ day: "2026-12-24", time: "21:15" });
    const now = Date.now();
    expect([toneOf(post({ status: "scheduled", at: now + 1000 }), now), toneOf(post({ status: "scheduled", at: now - 1000 }), now), toneOf(post({ status: "scheduled", at: now - 6 * 60_000 }), now), toneOf(post({ status: "review", at: now - 1000 }), now)]).toEqual(["blue", "blue", "red", "orange"]); // MK4: at its minute WP is on it
    expect((["failed", "reminder", "sending"] as const).map((state) => toneOf(post({ status: "scheduled", at: now - 1000, sends: [{ state }] }), now))).toEqual(["red", "red", "blue"]);
  });

  test("a drop: noon, or later today; never on a day or for a time that has passed", () => {
    const at = (h: number, m = 0) => ({ date: "2026-12-22", min: h * 60 + m });
    expect(dropTime("2026-12-24", at(23, 50))).toBe("12:00");
    expect([dropTime("2026-12-22", at(8)), dropTime("2026-12-22", at(11, 44)), dropTime("2026-12-22", at(11, 45)), dropTime("2026-12-22", at(15, 20)), dropTime("2026-12-22", at(23, 40))]).toEqual(["12:00", "12:00", "12:00", "16:00", null]);
    const no = (status: string, day: string, time: string | null) => whyNotThere(post({ status }), { day, time }, at(15));
    expect(no("drafting", "2026-12-21", "10:00")).toMatch(/day has passed/);
    expect(no("scheduled", "2026-12-22", "14:00")).toMatch(/time has passed/);
    expect(no("posted", "2026-12-24", "14:00")).toMatch(/stays on its day/);
    expect([no("drafting", "2026-12-22", "14:00"), no("scheduled", "2026-12-22", "16:00"), no("scheduled", "2026-12-23", null)]).toEqual([null, null, null]);
  });
});
