// @vitest-environment node
// Dec 21 (iPhone build 12 check): the shoot page showed "Call 6:NaN AM" for a call saved as "6". Every call-time
// formatter now reads "6", "06", "6:30" and "06:30", and shows anything else as written.
import { describe, expect, test } from "vitest";
import { clock as shotClock, hm } from "../src/modules/production/shotTime";
import { clock as calClock, tiny, toMin } from "../src/modules/production/calendarModel";
import { readFileSync } from "node:fs";

describe("call times", () => {
  test("CT1 times without minutes", () => {
    for (const f of [shotClock, calClock]) { expect(f("6")).toBe("6:00 AM"); expect(f("06")).toBe("6:00 AM"); expect(f("18")).toBe("6:00 PM"); }
    expect(tiny("6")).toBe("6a"); expect(toMin("6")).toBe(360);
    // The sample business's shoot was saved as "6:30 AM" (demoSeed): read it, don't print "6:NaN AM".
    for (const f of [shotClock, calClock]) { expect(f("6:30 AM")).toBe("6:30 AM"); expect(f("6:30 pm")).toBe("6:30 PM"); expect(f("12 AM")).toBe("12:00 AM"); }
    expect(toMin("6:30 PM")).toBe(1110);
  });
  test("CT2 ordinary times unchanged", () => {
    for (const f of [shotClock, calClock]) { expect(f("06:30")).toBe("6:30 AM"); expect(f("6:30")).toBe("6:30 AM"); expect(f("00:00")).toBe("12:00 AM"); expect(f("12:15")).toBe("12:15 PM"); }
    expect(calClock("09:00", true)).toBe("9 AM"); expect(tiny("12:30")).toBe("12:30p"); expect(toMin("06:30")).toBe(390);
  });
  test("CT3 never NaN: anything else is shown as written", () => {
    for (const f of [shotClock, calClock]) { expect(f("TBD")).toBe("TBD"); expect(f("25:00")).toBe("25:00"); expect(f("13 PM")).toBe("13 PM"); expect(f("")).toBe(""); expect(f("6")).not.toMatch(/NaN/); }
    expect(hm("6:7")).toEqual([6, 7]); expect(hm("x")).toBeNull();
  });
  test("CT5 the sample business's shoot is saved as HH:MM", () => {
    expect(readFileSync("convex/lib/demoSeed.ts", "utf8")).not.toMatch(/call: "\d{1,2}:\d{2} [AP]M"/);
  });
  test("CT4 the shoots list uses the same helper", () => {
    expect(readFileSync("src/modules/projects/Shoots.tsx", "utf8")).toMatch(/import \{ clock \} from "\.\.\/production\/shotTime";\nexport \{ clock \};/);
  });
});
