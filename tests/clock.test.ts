// Dec 17: shoot call times on the Dashboard ("Call 6:NaN AM" for a call saved without minutes).
import { describe, expect, test } from "vitest";
import { clock } from "../src/modules/projects/Shoots";

describe("call time", () => {
  test("hours and minutes, hours alone, and anything else as written", () => {
    expect(clock("07:30")).toBe("7:30 AM");
    expect(clock("00:05")).toBe("12:05 AM");
    expect(clock("12:00")).toBe("12:00 PM");
    expect(clock("18:45")).toBe("6:45 PM");
    expect(clock("6")).toBe("6:00 AM");
    expect(clock("06")).toBe("6:00 AM");
    expect(clock("TBD")).toBe("TBD");
    expect(clock("25:00")).toBe("25:00");
    expect(clock("")).toBe("");
  });
});
