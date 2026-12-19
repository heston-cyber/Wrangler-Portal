// C-024 (Dec 19, Heston's app changes): one bright red, #E10600, everywhere. Buttons may darken to #C70500 on hover.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { brandVars } from "../src/lib/brand";

const cssFiles = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? cssFiles(p) : p.endsWith(".css") ? [p] : [];
});
const reddish = (r: number, g: number, b: number) => r > 170 && g < 90 && b < 90;

describe("one red (C-024)", () => {
  test("OR-T1: no red in the site's CSS other than #E10600 (and #C70500 for hover)", () => {
    const bad: string[] = [];
    for (const f of cssFiles("src")) {
      readFileSync(f, "utf8").split("\n").forEach((line, i) => {
        for (const m of line.matchAll(/(?<![\w-])#([0-9a-fA-F]{6})\b/g)) {
          const h = m[1].toLowerCase();
          const [r, g, b] = [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16));
          if (reddish(r, g, b) && h !== "e10600" && h !== "c70500") bad.push(`${f}:${i + 1} #${h}`);
        }
        for (const m of line.matchAll(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/g)) {
          const [r, g, b] = [m[1], m[2], m[3]].map(Number);
          if (reddish(r, g, b) && !(r === 225 && g === 6 && b === 0)) bad.push(`${f}:${i + 1} ${m[0]}`);
        }
      });
    }
    expect(bad).toEqual([]);
  });
  test("OR-T2: the red text and tints in the new look: #E10600 in light and dark, no pink or brown tint", () => {
    const css = readFileSync("src/newlook.css", "utf8");
    expect(css).not.toMatch(/#ff6b61|#fdeaea|#3a1c1a/i);
    expect((css.match(/--text-accent: #e10600/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });
  test("OR-T3: Wrangler's saved red (old #FF0000 or #E10600) uses the theme; another business keeps its own accent", () => {
    expect(brandVars({ name: "W", accent: "#FF0000", background: null, logoUrl: null })).toEqual({});
    expect(brandVars({ name: "W", accent: "#e10600", background: null, logoUrl: null })).toEqual({});
    expect(brandVars({ name: "J", accent: "#4B7BE5", background: null, logoUrl: null })["--accent"]).toBe("#4B7BE5");
  });
});
