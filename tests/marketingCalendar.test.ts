// Marketing › Calendar (MK3): T3.3 the switches and what they show, where a post sits, and what a drop means.
import { afterEach, describe, expect, test, vi } from "vitest";
import { FIRST, dayIn, daysOf, dropTime, isShown, linesOf, onOne, onThisDay, others, pageFor, planDrop, readShown, spot, stepFrom, timeOn, toneOf, weeksOf, whyNotThere } from "../src/modules/marketing/calendar/model";
import { placeKey, setPlace } from "../src/lib/place";
import type { Perms } from "../src/lib/teamAccess";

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

  test("the phone's day is always in the month on screen, and nothing links to a page the person can't open", () => {
    expect([dayIn("2026-12-24", "2026-12-01", now.date), dayIn("2026-12-24", "2027-01-01", now.date), dayIn("2027-01-09", "2026-12-01", now.date)]).toEqual(["2026-12-24", "2027-01-01", "2026-12-22"]);
    const shoot = { kind: "shoot", ref: { projectId: "p1" } }, task = { kind: "task", ref: { projectId: "p1" } }, event = { kind: "event", ref: { projectId: "p1" } };
    const open = (x: typeof shoot, ...on: (keyof Perms)[]) => pageFor(x, Object.fromEntries(["marketing", ...on].map((k) => [k, true])) as Perms, true, "producer");
    expect(open(shoot, "projects", "shoots")).toBe("/projects/p1");
    // Review alone opens a project's videos, not its page.
    expect([open(shoot, "review", "shoots"), open(shoot, "review", "production"), open(task, "review")]).toEqual(["/production/calendar", null, "/work"]);
    expect([open(event, "projects", "shoots"), open(event, "projects")]).toEqual(["/production/calendar", null]);
    expect(pageFor(shoot, {} as Perms, false)).toBe("/projects/p1"); // the owner
  });
});

describe("Marketing: Calendar's switches (MK3)", () => {
  test("T3.3 each switch is remembered, for one business at a time, and a first visit shows the posts alone", () => {
    expect(readShown(null)).toEqual(FIRST);
    expect(others(FIRST)).toBe(false);
    const mine = { ...FIRST, tiktok: false, shoots: true, cals: ["acct:a1:home"] };
    expect(readShown(JSON.stringify(mine))).toEqual(mine);
    expect(others(mine)).toBe(true);
    // Half-saved, older or broken: what can be read, over a first visit.
    expect(readShown('{"youtube":false,"cals":[1,"x"],"shoots":"yes"}')).toEqual({ ...FIRST, youtube: false, cals: ["x"] });
    for (const bad of ["", "nope", "[]", "3", "null"]) expect(readShown(bad)).toEqual(FIRST);
    setPlace("biz1", true); const one = placeKey("wp.mcal.shown");
    setPlace("biz2", true); expect(placeKey("wp.mcal.shown")).not.toBe(one);
  });

  test("T3.3 a post shows while one of its platforms is on, a line for each; one that goes nowhere yet shows with any", () => {
    const off = (...k: string[]) => ({ ...FIRST, ...Object.fromEntries(k.map((x) => [x, false])) });
    expect(linesOf(post(), FIRST)).toEqual(["instagram", "tiktok"]);
    expect(linesOf(post(), off("instagram"))).toEqual(["tiktok"]);
    expect([isShown(post(), off("instagram")), isShown(post(), off("instagram", "tiktok"))]).toEqual([true, false]);
    expect([isShown(post({ places: [] }), off("instagram", "tiktok")), isShown(post({ places: [] }), off("instagram", "tiktok", "youtube"))]).toEqual([true, false]);
    expect(linesOf(post({ places: [] }), FIRST)).toEqual([null]);
  });

  test("a posted post is on the day it went up; the rest in time order, the ones with no time first", () => {
    const up = post({ _id: "u", status: "posted", postedAt: Date.parse("2026-12-25T03:15:00Z") });
    expect(spot(up)).toEqual({ day: "2026-12-24", time: "21:15" });
    expect(onThisDay([up, post({ _id: "a" }), post({ _id: "n", time: null }), post({ _id: "x", day: "2026-12-25" })], "2026-12-24").map((p) => p._id)).toEqual(["n", "a", "u"]);
    const now = Date.now();
    expect([toneOf(post({ status: "scheduled", at: now + 1000 }), now), toneOf(post({ status: "scheduled", at: now - 1000 }), now), toneOf(post({ status: "scheduled", at: now - 6 * 60_000 }), now), toneOf(post({ status: "review", at: now - 1000 }), now)]).toEqual(["blue", "blue", "red", "orange"]); // MK4: at its minute WP is on it
    expect((["failed", "reminder", "sending"] as const).map((state) => toneOf(post({ status: "scheduled", at: now - 1000, sends: [{ state }] }), now))).toEqual(["red", "red", "blue"]);
    // A line for one platform is about that one: up on YouTube, failed on Instagram.
    const both = { ...post({ status: "scheduled", at: now - 1000 }), posted: ["youtube"] as const, sends: [{ platform: "instagram" as const, state: "failed" as const }] };
    expect((["youtube", "instagram"] as const).map((x) => toneOf(onOne(both, x), now))).toEqual(["gray", "red"]);
  });

  test("the days on screen: whole weeks of a month, a week, the rest of a month", () => {
    expect([weeksOf("2026-12-22").length, weeksOf("2026-12-22")[0], weeksOf("2026-12-22").at(-1)]).toEqual([35, "2026-11-29", "2027-01-02"]);
    expect(weeksOf("2026-02-10").length).toBe(28); // starts on a Sunday, four weeks
    expect(weeksOf("2026-08-10").length).toBe(42);
    expect(daysOf("week", "2026-12-22")).toEqual({ from: "2026-12-20", to: "2026-12-26" });
    expect(daysOf("agenda", "2026-12-22")).toEqual({ from: "2026-12-22", to: "2026-12-31" });
    expect([stepFrom("month", "2026-12-22", 1), stepFrom("week", "2026-12-22", -1), stepFrom("agenda", "2027-01-31", 1)]).toEqual(["2027-01-01", "2026-12-13", "2027-02-01"]);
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
