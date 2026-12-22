// @vitest-environment node
// Dec 21: on the desktop top bar the bell's panel opened at the left, under Search (Mac app test). It now opens under
// the bell, right edges lined up; in the sidebar it still opens beside the sidebar, as drawn.
import { describe, expect, test } from "vitest";
import { panelPlace } from "../src/modules/bell/BellButton";

const rect = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h, width: w, height: h, x: left, y: top });
const el = (r: ReturnType<typeof rect>, side?: ReturnType<typeof rect>) =>
  ({ getBoundingClientRect: () => r, closest: (s: string) => (s === ".wp-side" && side ? { getBoundingClientRect: () => side } : null) }) as unknown as HTMLElement;

describe("bell panel placement", () => {
  test("BP1 top bar: under the bell, right edge on the bell's right edge", () => {
    expect(panelPlace(el(rect(1360, 14, 32, 32)), 1440)).toEqual({ left: "auto", right: 48, top: 54, maxHeight: "calc(100vh - 70px)" });
  });
  test("BP2 a bell near the window's edge keeps 16px clear", () => {
    expect(panelPlace(el(rect(1430, 14, 32, 32)), 1440)?.right).toBe(16);
  });
  test("BP3 sidebar: beside the sidebar, as before", () => {
    expect(panelPlace(el(rect(200, 20, 32, 32), rect(0, 12, 268, 800)), 1440)).toEqual({ left: 262, top: 16 });
  });
  test("BP4 no bell yet: CSS default", () => { expect(panelPlace(null, 1440)).toBeUndefined(); });
});
