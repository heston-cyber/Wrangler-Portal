// Marketing › Calendar (MK3): T3.3 the switches and what they show, where a post sits, and what a drop means.
import { afterEach, describe, expect, test, vi } from "vitest";
import { FIRST, daysOf, dropTime, isShown, linesOf, onThisDay, others, readShown, spot, stepFrom, toneOf, weeksOf, whyNotThere } from "../src/modules/marketing/calendar/model";
import { placeKey, setPlace } from "../src/lib/place";

const post = (o: Record<string, unknown> = {}) => ({ _id: "p", title: "Post", status: "approved", day: "2026-12-24", time: "10:00", at: null, postedAt: null, places: [{ platform: "instagram" }, { platform: "tiktok" }], ...o }) as any;
afterEach(() => { setPlace(null, false); vi.useRealTimers(); });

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
    expect([toneOf(post({ status: "scheduled", at: now + 1000 }), now), toneOf(post({ status: "scheduled", at: now - 1000 }), now), toneOf(post({ status: "review", at: now - 1000 }), now)]).toEqual(["blue", "red", "orange"]);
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
