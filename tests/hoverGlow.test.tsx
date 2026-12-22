// @vitest-environment jsdom
// Nov 21 (Heston, approved 11:05): the gliding hover highlight, and right-click on everything on the Dashboard.
//   G1 only clickable things get the highlight: buttons, links, rows, tabs, menu items; not text fields, not plain text,
//      not disabled buttons, not something that only looks like a button, not anything marked data-no-glow
//   G2 the highlight is mounted once for the whole site, glides (with Reduce Motion it only fades), and never shows on
//      a touch screen
//   D1 every kind of Dashboard item opens a menu: Needs you rows (with Remind and Cancel signing on a contract, Start
//      the contract on an accepted proposal), clients (Rename, Add a person), activity rows and the tiles
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { clickableAt, glowBox, HoverGlow } from "../src/ui/HoverGlow";

const box = (el: Element, w = 120, h = 36) => { (el as HTMLElement).getBoundingClientRect = () => ({ width: w, height: h, left: 0, top: 0, right: w, bottom: h, x: 0, y: 0, toJSON: () => ({}) }); return el; };
const make = (html: string) => { document.body.innerHTML = html; document.querySelectorAll("*").forEach((e) => box(e)); return (sel: string) => document.querySelector(sel)!; };

describe("the hover highlight", () => {
  it("G1 lights up clickable things only", () => {
    const q = make(`
      <button id="b"><span id="inner">Save</span></button>
      <a id="a" href="/x">Open</a>
      <a id="nohref">Not a link</a>
      <div id="tab" role="tab">Tab</div>
      <div id="mi" role="menuitem">Item</div>
      <button id="off" disabled>Off</button>
      <input id="text" />
      <textarea id="area"></textarea>
      <div id="looks" class="btn">Looks like a button</div>
      <p id="p">Plain words</p>
      <button id="skip" data-no-glow>Skip</button>
      <label><input id="check" type="checkbox" /></label>`);
    const at = (s: string) => clickableAt(q(s))?.id ?? null;
    expect(at("#b")).toBe("b");
    expect(at("#inner")).toBe("b"); // anywhere inside it
    expect(at("#a")).toBe("a");
    expect(at("#tab")).toBe("tab");
    expect(at("#mi")).toBe("mi");
    expect(at("#check")).toBe("check");
    for (const s of ["#nohref", "#off", "#text", "#area", "#looks", "#p", "#skip"]) expect(at(s), s).toBeNull();
  });
  it("G1b a whole card that's one big link isn't boxed (more than half the screen)", () => {
    const q = make(`<a id="big" href="/x">Huge</a>`);
    box(q("#big"), 1200, 700);
    expect(clickableAt(q("#big"), { w: 1280, h: 800 })).toBeNull();
  });
  it("G2 one highlight for the whole site: mouse only, glides, fades only with Reduce Motion", () => {
    expect(readFileSync("src/main.tsx", "utf8")).toContain("<HoverGlow />");
    const src = readFileSync("src/ui/HoverGlow.tsx", "utf8");
    expect(src).toContain('matchMedia?.("(hover: hover) and (pointer: fine)")');
    expect(src).toContain('e.pointerType !== "mouse" && e.pointerType !== "pen"');
    const css = readFileSync("src/portal.css", "utf8");
    expect(css).toMatch(/\.wp-hoverglow \{[^}]*transition: transform 160ms/);
    expect(css).toContain("@media (prefers-reduced-motion: reduce) { .wp-hoverglow { transition: opacity 80ms linear; } }");
    expect(css).toContain("@media (hover: none), (pointer: coarse) { .wp-hoverglow { display: none; } }");
    expect(css).toMatch(/\.wp-hoverglow \{[^}]*pointer-events: none/);
  });
});

describe("the highlight after a press", () => {
  it("G2b goes when the press takes away what was under the mouse (Dec 22)", async () => {
    const frames = globalThis.requestAnimationFrame, media = window.matchMedia, from = document.elementFromPoint;
    vi.useFakeTimers();
    globalThis.requestAnimationFrame = ((f: FrameRequestCallback) => setTimeout(() => f(0), 0)) as never;
    window.matchMedia = (() => ({ matches: true })) as never;
    document.body.innerHTML = `<div id="root"></div><button id="gone">Row in a dialog</button>`;
    const btn = box(document.querySelector("#gone")!);
    let under: Element | null = btn;
    document.elementFromPoint = () => under;
    const root = createRoot(document.querySelector("#root")!);
    try {
      act(() => root.render(createElement(HoverGlow)));
      const glow = document.querySelector<HTMLElement>(".wp-hoverglow")!;
      window.dispatchEvent(Object.assign(new Event("pointermove"), { pointerType: "mouse", clientX: 5, clientY: 5 }));
      vi.advanceTimersByTime(20);
      expect(glow.dataset.on).toBe("1");
      btn.dispatchEvent(new Event("click", { bubbles: true }));
      under = document.body; btn.remove();
      vi.advanceTimersByTime(600);
      expect(glow.dataset.on).toBe("");
    } finally {
      act(() => root.unmount());
      vi.useRealTimers(); globalThis.requestAnimationFrame = frames; window.matchMedia = media; document.elementFromPoint = from;
    }
  });
});

describe("the highlight's size (Dec 17: Heston, \"the selector boxes all need to be checked to size properly\")", () => {
  const look = (p: [number, number, number, number], bg = "rgba(0, 0, 0, 0)", bt = 0, bb = 0) =>
    ({ paddingTop: `${p[0]}px`, paddingRight: `${p[1]}px`, paddingBottom: `${p[2]}px`, paddingLeft: `${p[3]}px`, borderTopWidth: `${bt}px`, borderBottomWidth: `${bb}px`, backgroundColor: bg }) as CSSStyleDeclaration;
  it("G3 a button with its own background or border keeps its own outline", () => {
    const r = { left: 10, top: 10, width: 120, height: 34 };
    expect(glowBox(r, look([0, 14, 0, 14], "rgb(40, 40, 40)"))).toBe(r);
    expect(glowBox(r, look([0, 14, 0, 14], "rgba(0, 0, 0, 0)", 1, 1))).toBe(r);
    const pic = { left: 280, top: 80, width: 56, height: 56 };
    expect(glowBox(pic, { ...look([0, 0, 0, 0]), borderRadius: "999px" } as CSSStyleDeclaration)).toBe(pic); // a round picture stays round
  });
  it("G4 an underline tab (padding only below, for the underline) is boxed around its words, evenly, clear of the line", () => {
    // Client page tabs: 20px of words, 12px of room for the 2px underline below.
    const g = glowBox({ left: 893, top: 324, width: 55, height: 34 }, look([0, 0, 12, 0], "rgba(0, 0, 0, 0)", 0, 2));
    expect(g).toEqual({ left: 887, top: 320, width: 67, height: 28 });
    expect(g.top + g.height).toBeLessThan(324 + 34 - 2); // ends above the underline
  });
  it("G5 plain words never touch the box's edges; a small icon still gets 24px; a padded row keeps its size", () => {
    expect(glowBox({ left: 100, top: 50, width: 66, height: 18 }, look([0, 0, 0, 0]))).toEqual({ left: 94, top: 46, width: 78, height: 26 });
    expect(glowBox({ left: 100, top: 50, width: 16, height: 16 }, look([0, 0, 0, 0]))).toEqual({ left: 94, top: 46, width: 28, height: 24 });
    const row = { left: 8, top: 100, width: 223, height: 28 };
    expect(glowBox(row, look([4, 8, 4, 28]))).toEqual({ left: 8, top: 100, width: 223, height: 28 });
  });
});

describe("right-click on the Dashboard", () => {
  const home = readFileSync("src/modules/home/OwnerHome.tsx", "utf8");
  it("D1 Needs you rows, clients, activity rows and tiles all open a menu, with their own actions", () => {
    const need = home.slice(home.indexOf("function NeedRow("), home.indexOf("/** Phase 5b step 5 (D143): a shoot someone moved"));
    expect(need.match(/<ListRow (?!menu=\{menu\})/g)).toBeNull(); // every row in NeedRow carries the menu
    expect(need).toContain('{ key: "remind", label: "Remind"');
    expect(need).toMatch(/key: "cancel", label: "Cancel signing…", danger: true[\s\S]{0,200}form: \{ title:/); // asks first
    expect(need).toContain('label: "Start the contract"');
    expect(home).toContain('{ key: "rename", label: "Rename…"');
    expect(home).toContain('{ key: "person", label: "Add a person…"');
    expect(readFileSync("src/ui/wp.tsx", "utf8")).toContain("<a {...linkProps(to)} {...hold} className={cls}"); // activity rows (InboxItem)
    expect(readFileSync("src/modules/overviews/Tile.tsx", "utf8")).toContain('<div className="pov-stat prod-tile" {...hold}>');
  });
});
