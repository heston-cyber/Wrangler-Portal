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
import { clickableAt, glowBox, glowShape, HoverGlow } from "../src/ui/HoverGlow";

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

describe("the highlight fits where it stands (C-198, Dec 28: Heston, \"the hovering box crosses over lines\")", () => {
  /** Lay out a page by hand: [selector, left, top, width, height]. */
  const lay = (html: string, at: Array<[string, number, number, number, number]>) => {
    document.body.innerHTML = html;
    for (const [sel, left, top, width, height] of at) (document.querySelector(sel) as HTMLElement).getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) });
    return (sel: string) => { const g = glowShape(document.querySelector(sel) as HTMLElement)!; return { box: [g.left, g.top, g.width, g.height], corners: g.corners }; };
  };
  it("G6 a row's link takes the row's shape, with its arrow and its ... beside it (the Delivery menu)", () => {
    const at = lay(`<div id="row" style="border-radius:7px"><button id="arrow">v</button><a id="link" href="/x">Flagship film</a><button id="more">...</button></div>`,
      [["#row", 8, 100, 228, 30], ["#arrow", 22, 100, 20, 30], ["#link", 42, 100, 166, 30], ["#more", 208, 102, 26, 26]]);
    expect(at("#link")).toEqual({ box: [8, 100, 228, 30], corners: "7px" });
    const small = at("#arrow").box; // the arrow keeps its own box, inside the row
    expect(small[1]).toBeGreaterThanOrEqual(100); expect(small[1] + small[3]).toBeLessThanOrEqual(130);
  });
  it("G7 a button over a whole tile takes the tile's edge and corners (the Logo button)", () => {
    const at = lay(`<div id="tile" style="border-radius:18px"><button id="b" style="padding:0;border:0;background:none">Logo</button></div>`, [["#tile", 50, 50, 84, 84], ["#b", 50, 50, 84, 84]]);
    expect(at("#b")).toEqual({ box: [50, 50, 84, 84], corners: "18px" });
  });
  it("G8 two halves of one pill stay halves", () => {
    const at = lay(`<div id="pill" style="border-radius:9px"><button id="a" style="padding:0;border:0;background:none">One</button><button id="b">Two</button></div>`, [["#pill", 0, 50, 200, 30], ["#a", 0, 50, 100, 30], ["#b", 100, 50, 100, 30]]);
    expect(at("#a").box[2]).toBeLessThan(120);
    const icons = lay(`<div id="pill" style="border-radius:9px"><button id="a" style="padding:0;border:0;background:none">1</button><button id="b">2</button></div>`, [["#pill", 0, 50, 68, 32], ["#a", 2, 52, 32, 28], ["#b", 34, 52, 32, 28]]);
    expect(icons("#a").box[2]).toBeLessThan(45); // icons as small as a row's arrow, too
  });
  it("G9 words between two dividers keep their room at the sides and stop at the lines", () => {
    const at = lay(`<div id="up" style="border-bottom:1px solid red"></div><div id="row"><a id="a" href="/x">Words</a></div><div id="down" style="border-top:1px solid red"></div>`,
      [["#up", 0, 60, 300, 40], ["#row", 0, 100, 300, 20], ["#a", 40, 101, 60, 18], ["#down", 0, 120, 300, 40]]);
    expect(at("#a").box).toEqual([34, 100, 72, 20]);
  });
  it("G10 a row in a card stays inside its line, off its own divider, and follows the card's corner", () => {
    const at = lay(`<div id="card" style="border:1px solid red;border-radius:16px"><a id="a" href="/x" style="padding:10px 12px;border-bottom:1px solid red">Row</a></div>`, [["#card", 0, 0, 400, 200], ["#a", 1, 1, 398, 40]]);
    const g = at("#a");
    expect(g.box).toEqual([1, 1, 398, 40]);
    expect(g.corners).toBe("15px 15px 10px 10px");
  });
  it("G11 a row half scrolled away is lit only where it shows, and not at all once it's gone", () => {
    lay(`<div id="list" style="overflow-y:auto"><a id="a" href="/x" style="padding:8px">Row</a></div>`, [["#list", 0, 100, 300, 200], ["#a", 0, 80, 300, 40]]);
    const g = glowShape(document.querySelector("#a") as HTMLElement)!;
    expect([g.top, g.height]).toEqual([100, 20]);
    lay(`<div id="list" style="overflow-y:auto"><a id="a" href="/x">Row</a></div>`, [["#list", 0, 100, 300, 200], ["#a", 0, 20, 300, 40]]);
    expect(glowShape(document.querySelector("#a") as HTMLElement)).toBeNull();
  });
  it("G12 a row half under a bar that stays put is lit only below it", () => {
    const from = document.elementFromPoint;
    lay(`<div id="bar" style="position:sticky"><i id="in">Sort</i></div><a id="a" href="/x" style="padding:8px">Row</a>`, [["#bar", 0, 0, 300, 50], ["#a", 0, 30, 300, 40]]);
    document.elementFromPoint = (_x, y) => document.querySelector(y < 50 ? "#in" : "#a");
    try { const g = glowShape(document.querySelector("#a") as HTMLElement)!; expect([g.top, g.height]).toEqual([50, 20]); } finally { document.elementFromPoint = from; }
  });
});

describe("right-click on the Dashboard", () => {
  const home = readFileSync("src/modules/home/OwnerHome.tsx", "utf8");
  it("D1 Needs you rows, clients, activity rows and tiles all open a menu, with their own actions", () => {
    const need = home.slice(home.indexOf("function NeedRow("), home.indexOf("/** Phase 5b step 5 (D143): a shoot someone moved"));
    expect(need.match(/<ListRow (?!menu=\{menu\})/g)).toBeNull(); // every row in NeedRow carries the menu
    expect(need).toContain('{ key: "remind", label: n.made ? "Email it" : "Remind"');
    expect(need).toMatch(/key: "cancel", label: "Cancel signing…", danger: true[\s\S]{0,200}form: \{ title:/); // asks first
    expect(need).toContain('label: "Start the contract"');
    expect(home).toContain('{ key: "rename", label: "Rename…"');
    expect(home).toContain('{ key: "person", label: "Add a person…"');
    expect(readFileSync("src/ui/wp.tsx", "utf8")).toContain("<a {...linkProps(to)} {...hold} className={cls}"); // activity rows (InboxItem)
    expect(readFileSync("src/modules/overviews/Tile.tsx", "utf8")).toContain('<div className="pov-stat prod-tile" {...hold}>');
  });
});
