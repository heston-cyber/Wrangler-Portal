// C-153, C-165: the parts of the Pictures page that aren't the server's: the menu item, who may open it, the small
// copy's size, and doing something to many pictures 20 at a time.
import { describe, expect, it } from "vitest";
import { AT_ONCE, fitWithin, inSteps, KIND_ICON } from "../src/lib/pictures";
import { STEP, TARGET_KINDS } from "../convex/lib/pictures";
import { canOpen, pathNeeds } from "../src/lib/teamAccess";
import { ownerItems, subIcon } from "../src/shell/Shell";
import { isDashboard, sectionOfPath } from "../src/lib/recent";
import { PERMS, type Perms } from "../convex/lib/perms";

const only = (...on: string[]) => Object.fromEntries(PERMS.map((p) => [p, on.includes(p)])) as Perms;

describe("Pictures page", () => {
  it("is in the menu under Production tools, below Shoots, and lights that up, not Shoots", () => {
    const main = ownerItems().main, tools = main.find((i) => i.label === "Production tools")!, shoots = main.find((i) => i.label === "Shoots")!;
    expect(main.indexOf(tools)).toBe(main.indexOf(shoots) + 1);
    expect(tools.to).toBe("/production/tools"); // its own dashboard
    expect(tools.layer!.map((x) => [x.label, x.to])).toEqual([["Pictures", "/production/pictures"], ["LUTs and recipes", "/production/looks"], ["Sun Planner", "/production/sun"]]);
    for (const p of ["/production/tools", "/production/pictures", "/production/pictures/abc", "/production/looks/rx-1", "/production/sun"]) { expect(tools.layerHas!(p), p).toBe(true); expect(shoots.match(p), p).toBe(false); expect(sectionOfPath(p), p).toBe("prodtools"); }
    expect(shoots.layer).toBeUndefined(); expect(shoots.match("/production/shoots/abc")).toBe(true);
    expect(tools.layer!.filter((x) => x.match("/production/pictures/abc")).map((x) => x.label)).toEqual(["Pictures"]);
    expect(subIcon("/production/pictures")).toBe("image");
  });
  it("opens for Shoots only, never for an Editor", () => {
    for (const p of ["/production/tools", "/production/pictures/abc"]) expect(pathNeeds(p), p).toEqual(["shoots"]);
    expect(isDashboard("/production/tools")).toBe(true);
    expect(canOpen("/production/tools", only("production", "projects"), true, "producer")).toBe(false);
    expect(canOpen("/production/pictures", only("shoots"), true, "producer")).toBe(true);
    expect(canOpen("/production/pictures", only("production", "projects"), true, "producer")).toBe(false);
    expect(canOpen("/production/pictures", only("shoots", "review"), true, "editor")).toBe(false);
  });
  it("sends many a few at a time, all of them, in order", async () => {
    expect(AT_ONCE).toBeLessThanOrEqual(STEP);
    const ids = Array.from({ length: 45 }, (_, i) => String(i)), calls: string[][] = [];
    await inSteps(ids, async (some) => { calls.push(some); });
    expect(calls.map((c) => c.length)).toEqual([20, 20, 5]);
    expect(calls.flat()).toEqual(ids);
    await expect(inSteps(ids, async (some) => { if (some.includes("20")) throw new Error("Folder's full"); })).rejects.toThrow("Folder's full");
  });
  it("makes small copies that keep their shape and never grow", () => {
    expect(fitWithin(4032, 3024, 480)).toEqual({ w: 480, h: 360 });
    expect(fitWithin(3024, 4032, 480)).toEqual({ w: 360, h: 480 });
    expect(fitWithin(300, 200, 480)).toEqual({ w: 300, h: 200 });
  });
  it("has an icon for everything a picture links to", () => { for (const k of TARGET_KINDS) expect(KIND_ICON[k]).toBeTruthy(); });
  it("draws the window everywhere a menu opens it", () => {
    const all = import.meta.glob("../src/modules/**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
    const uses = Object.entries(all).filter(([f, code]) => !f.includes("/pictures/") && code.includes("usePicturesWindow("));
    expect(uses.length).toBe(6);
    for (const [f, code] of uses) { expect(code, f).toContain("pictures.node}"); expect(code, f).toContain("pictures.open"); }
  });
});
