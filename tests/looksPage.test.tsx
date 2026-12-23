// @vitest-environment jsdom
// C-166: the parts of the LUTs and recipes page that aren't the server's: the menu item, who may open it, a picked file's
// checks, what a save keeps, a LUT that's gone, and the curve.
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("convex/react", () => ({ useQuery: () => undefined, useMutation: () => async () => undefined, useAction: () => async () => undefined }));
import { PERMS, type Perms } from "../convex/lib/perms";
import { MAX_LUT_BYTES, goodLookKey } from "../convex/lib/looks";
import { MAX_FILE, PORTRAIT, cubesFrom, madeFor, newId, readCube, readRecipe, writeRecipe, type LutRow } from "../src/lib/look/library";
import { PLAIN, missing, sameRecipe } from "../src/lib/look/recipe";
import { canOpen, pathNeeds } from "../src/lib/teamAccess";
import { Curve } from "../src/modules/looks/RecipeEditor";
import { ownerItems, subIcon } from "../src/shell/Shell";

const only = (...on: string[]) => Object.fromEntries(PERMS.map((p) => [p, on.includes(p)])) as Perms;
const CUBE = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
const file = (name: string, text: string, size?: number) => { const f = new File([text], name); if (size) Object.defineProperty(f, "size", { value: size }); return f; };
const row = (id: string, url: string | null): LutRow => ({ id, name: "Print", made: null, points: 2, size: 90, at: 1, url, by: "Heston", mine: true }) as LutRow;

describe("LUTs and recipes page", () => {
  it("is in the menu under Production tools, for those who have Shoots", () => {
    const tools = ownerItems().main.find((i) => i.label === "Production tools")!;
    expect(tools.layerHas!("/production/looks/rx-abc")).toBe(true);
    expect(tools.layer!.filter((x) => x.match("/production/looks/rx-abc")).map((x) => x.label)).toEqual(["LUTs and recipes"]);
    expect(subIcon("/production/looks")).toBe("palette");
    expect(pathNeeds("/production/looks/new")).toEqual(["shoots"]);
    expect(canOpen("/production/looks", only("shoots"), true, "producer")).toBe(true);
    expect(canOpen("/production/looks", only("production", "projects"), true, "producer")).toBe(false);
    expect(canOpen("/production/looks", only("shoots", "review"), true, "editor")).toBe(false);
  });
  it("says plainly what's wrong with a file, and never sends a broken one", async () => {
    expect(await readCube(file("Warm print.CUBE", CUBE))).toEqual({ name: "Warm print", points: 2 });
    await expect(readCube(file("still.jpg", "x"))).rejects.toThrow("still.jpg isn't a .cube file.");
    await expect(readCube(file("big.cube", CUBE, MAX_FILE + 1))).rejects.toThrow("big.cube is too large. WP keeps LUTs up to 60 MB.");
    await expect(readCube(file("cut.cube", CUBE.slice(0, 40)))).rejects.toThrow(/^cut\.cube: .+/);
    await expect(readCube(file("empty.cube", ""))).rejects.toThrow(/^empty\.cube: .+/);
    expect(MAX_FILE).toBe(MAX_LUT_BYTES);
  });
  it("ships the test portrait in full 4K, with a small one for the start", () => {
    const size = (url: string) => { // width and height from the JPEG's frame header
      const b = readFileSync(`public${url}`);
      for (let i = 2; i < b.length; i += 2 + b.readUInt16BE(i + 2)) if (b[i] === 0xff && (b[i + 1] === 0xc0 || b[i + 1] === 0xc2)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
      return null;
    };
    expect(size(PORTRAIT.url)).toEqual([3840, 2560]);
    expect(size(PORTRAIT.small)).toEqual([480, 320]);
    expect(readFileSync(`public${PORTRAIT.url}`).includes("Exif")).toBe(false); // no camera or place data goes out with it
  });
  it("makes ids the server takes", () => { for (const k of ["rx-", "lut-"] as const) expect(goodLookKey(newId(k))).toBe(true); });
  it("keeps what a newer phone wrote, and the name of a LUT that's gone", () => {
    const before = JSON.stringify({ ...PLAIN, lut: "lut-gone0001", halation: 12 }), r = readRecipe(before);
    expect(r.lut).toBe("lut-gone0001"); expect(missing(r, cubesFrom([]))).toBe(true);
    const after = JSON.parse(writeRecipe({ ...r, warm: 9 }, before));
    expect(after).toMatchObject({ halation: 12, warm: 9, lut: "lut-gone0001" });
    expect(sameRecipe(readRecipe("not json"), PLAIN)).toBe(true);
  });
  it("shows a recipe without a LUT that's gone or can't be read, and says so", async () => {
    const r = { ...PLAIN, lut: "lut-one00001", log: "709" as const };
    expect(await madeFor(r, {}, [])).toEqual({ made: { main: null, base: null }, without: true });
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
    expect((await madeFor(r, {}, [row("lut-one00001", "https://x.example/1")])).without).toBe(true);
    vi.stubGlobal("fetch", async () => new Response(CUBE));
    const ok = await madeFor(r, {}, [row("lut-one00001", "https://x.example/2")]);
    expect(ok.without).toBe(false); expect(ok.made.main!.size).toBe(2);
    expect((await madeFor(r, { lut: true }, [])).without).toBe(false); // switched off: nothing is missed
    vi.unstubAllGlobals();
  });
});

describe("The curve", () => {
  let root: ReturnType<typeof createRoot> | null = null, box: HTMLDivElement;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  afterEach(() => { act(() => root?.unmount()); box.remove(); });
  const show = (curve: number[]) => {
    box = document.createElement("div"); document.body.append(box); root = createRoot(box);
    let now = curve; const draw = () => act(() => root!.render(<Curve curve={now} onChange={(c) => { now = c; draw(); }} />)); draw();
    const svg = box.querySelector("svg")!; svg.setPointerCapture = () => undefined; svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 170 }) as DOMRect;
    const fire = (type: string, x: number, y: number) => act(() => { svg.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })); });
    return { fire, at: () => now };
  };
  it("moves only the point that was pressed, up or down, wherever the pointer goes", () => {
    const c = show([0, 25, 50, 75, 100]);
    c.fire("pointermove", 160, 20); expect(c.at()).toEqual([0, 25, 50, 75, 100]); // nothing is held yet
    c.fire("pointerdown", 160, 85); c.fire("pointermove", 300, 85 - 28.4); expect(c.at()).toEqual([0, 25, 70, 75, 100]);
    c.fire("pointermove", 10, -500); expect(c.at()).toEqual([0, 25, 100, 75, 100]);
    c.fire("pointerup", 10, -500); c.fire("pointermove", 10, 85); expect(c.at()).toEqual([0, 25, 100, 75, 100]);
  });
  it("moves with the arrow keys", () => {
    const c = show([0, 25, 50, 75, 100]), point = box.querySelectorAll("circle")[1]!;
    for (const key of ["ArrowUp", "PageDown"]) act(() => { point.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    expect(c.at()).toEqual([0, 16, 50, 75, 100]);
  });
});
