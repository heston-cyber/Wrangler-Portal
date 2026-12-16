// Icon pass (Heston Dec 16): one icon family (his Figma set, "custom made to look like masking points"), four sizes, no typed glyphs for icons.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, f.name);
    if (f.isDirectory()) walk(p, out); else if (/\.(tsx?|css)$/.test(f.name)) out.push(p);
  }
  return out;
}
const files = walk("src");
const iconSrc = readFileSync("src/ui/Icon.tsx", "utf8");
const names = [...iconSrc.slice(iconSrc.indexOf("export type IconName"), iconSrc.indexOf("export const ICON_NAMES")).matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]);
const svgs = readdirSync("src/assets/icons").filter((f) => f.endsWith(".svg")).map((f) => f.slice(0, -4));

describe("icon pass: one set, four sizes", () => {
  it("I1 lucide-react is gone: not in package.json, no import, no .lucide class", () => {
    expect(readFileSync("package.json", "utf8")).not.toContain("lucide");
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/lucide/i);
  });
  it("I2 every icon name in the IconName type has an SVG file and every SVG file is a name", () => {
    expect([...names].sort()).toEqual([...svgs].sort());
  });
  it("I3 every icon is drawn the set's way: currentColor strokes, and a 24 px viewBox", () => {
    for (const n of svgs) {
      const svg = readFileSync(`src/assets/icons/${n}.svg`, "utf8");
      expect(svg, n).toMatch(/viewBox="[-\d. ]+ 24 24"/);
      expect(svg, n).toContain('stroke="currentColor"');
      expect(svg, n).not.toMatch(/#FF0000|#ff0000|filter=/);
    }
  });
  it("I4 an icon is one of four sizes (14, 16, 20, 24): the type allows nothing else, and no page passes another number", () => {
    expect(iconSrc).toContain("export type IconSize = 14 | 16 | 20 | 24;");
    for (const f of files.filter((x) => x.endsWith(".tsx") && !x.startsWith("src/dev"))) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/<Icon [^>]*?size=\{(\d+)\}/g)) expect([14, 16, 20, 24], `${f}: size ${m[1]}`).toContain(Number(m[1]));
      for (const m of src.matchAll(/iconSize=\{(\d+)\}/g)) expect([14, 16, 20, 24], `${f}: iconSize ${m[1]}`).toContain(Number(m[1]));
    }
  });
  it("I5 the phone tab bar draws its icons at 20, as S9 does", () => {
    const shell = readFileSync("src/shell/Shell.tsx", "utf8");
    expect(shell).not.toMatch(/<Icon name=\{it\.icon\} size=\{24\}/);
    expect([...shell.matchAll(/<Icon name=\{it\.icon\} size=\{(\d+)\}/g)].map((m) => m[1]).every((s) => s === "20")).toBe(true);
  });
  it("I6 ticks, arrows and plus signs that are icons are icons, not typed characters", () => {
    for (const f of ["src/ui/kit.tsx", "src/modules/production/ShotChecklist.tsx", "src/modules/production/shotBlock.tsx"]) expect(readFileSync(f, "utf8"), f).not.toContain("\"✓\"");
    expect(readFileSync("src/modules/team/TeamSettings.tsx", "utf8")).not.toContain("← Back");
    expect(readFileSync("src/modules/docs/builder/Builder.tsx", "utf8")).not.toContain("<span>+ Content</span>");
  });
  it("I7 a phone's small controls keep their drawn size and get a 44 x 44 touch area", () => {
    expect(readFileSync("src/newlook.css", "utf8")).toMatch(/\.icon-btn::after[\s\S]*width: max\(100%, 44px\); height: max\(100%, 44px\)/);
  });
});
