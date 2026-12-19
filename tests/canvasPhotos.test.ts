// Dec 19: canvas photos and board size.
//   CP6 (C-034) a photo's box keeps its own shape, never grows past its own size, fits 90% of the open part of the view and 1600 at most
//   CP7 (C-034) the photo's size is read from the picked file (not the board's file list, which lags the upload), and a
//       photo is never cropped on the board
//   CP8 (C-035) the board is twice as wide and tall (8000 x 6000), the server keeps items out there, and you can zoom out
//       twice as far
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { photoBox } from "../src/modules/creative/photoBox";
import { BOARD, cleanItems } from "../convex/lib/canvas";

describe("canvas photos and board size", () => {
  it("CP6 a photo keeps its shape and fits the view", () => {
    // Heston's iPhone screenshot (1320 x 2868) in a phone view's open part at 80% (334 x 300 px = 418 x 375 board units).
    const tall = photoBox(1320, 2868, 418, 375);
    expect(tall.h).toBeLessThanOrEqual(375 * 0.9 + 1);
    expect(tall.w / tall.h).toBeCloseTo(1320 / 2868, 2);
    // A wide photo on a desktop view at 50%.
    const wide = photoBox(4032, 3024, 2400, 1600);
    expect(Math.max(wide.w, wide.h)).toBeLessThanOrEqual(1600);
    expect(wide.w / wide.h).toBeCloseTo(4 / 3, 2);
    // A small picture is never blown up.
    expect(photoBox(120, 80, 2000, 2000)).toEqual({ w: 120, h: 80 });
    // No size known: the old placeholder box.
    expect(photoBox(0, 0, 500, 500)).toEqual({ w: 400, h: 300 });
  });

  it("CP7 the size comes from the picked file and photos are never cropped", () => {
    const src = readFileSync("src/modules/creative/Canvas.tsx", "utf8");
    expect(src).toMatch(/URL\.createObjectURL\(file\)/);
    expect(src).toMatch(/place\(r, f\.name, [^)]*\), f\)|place\(r, f\.name, .*, f\);/);
    expect(src).toMatch(/photoBox\(/);
    const css = readFileSync("src/portal.css", "utf8");
    expect(css).toMatch(/\.cv-image img \{[^}]*object-fit: contain/);
  });

  it("CP8 the board is twice as big and the server keeps items out there", () => {
    expect(BOARD).toEqual({ w: 8000, h: 6000 });
    const [it] = cleanItems([{ id: "a", type: "box", x: 7000, y: 5500, w: 3000, h: 2000, z: 1 }], new Set());
    expect(it.x).toBe(7000);
    expect(it.y).toBe(5500);
    expect(it.w).toBe(3000);
    const src = readFileSync("src/modules/creative/Canvas.tsx", "utf8");
    expect(src).toMatch(/Math\.max\(0\.125, z\)/);
  });
});
