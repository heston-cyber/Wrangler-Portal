// C-094: in the Mac app, rows crossed on the way to an open side menu don't take it away.
import { describe, expect, it } from "vitest";
import { headingFor } from "../src/ui/deskMenus";
const box = { left: 200, right: 360, top: 90, bottom: 210 }, mirrored = { left: -160, right: 0, top: 90, bottom: 210 };
describe("the way to a side menu (C-094)", () => {
  it("DM-T1 heading to it, up or down, on either side, counts", () => {
    expect(headingFor({ x: 100, y: 100 }, { x: 130, y: 115 }, box)).toBe(true);
    expect(headingFor({ x: 100, y: 200 }, { x: 130, y: 190 }, box)).toBe(true);
    expect(headingFor({ x: 100, y: 100 }, { x: 70, y: 115 }, mirrored)).toBe(true);
  });
  it("DM-T2 straight down the rows, away from it, or standing still doesn't", () => {
    expect(headingFor({ x: 100, y: 100 }, { x: 101, y: 126 }, box)).toBe(false);
    expect(headingFor({ x: 100, y: 100 }, { x: 70, y: 105 }, box)).toBe(false);
    expect(headingFor({ x: 100, y: 100 }, { x: 100, y: 101 }, box)).toBe(false);
  });
});
