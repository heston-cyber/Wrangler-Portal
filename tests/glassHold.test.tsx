// @vitest-environment jsdom
// Dec 19 (C-026, C-017 widened): hold menus inside the iPhone app are Apple's glass menu.
//   GH1 the hold and the slide onto a row ask the app for its taps (window.wranglerApp.haptic); a browser vibrates
//   GH2 the menu opens beside the held item: below when it fits, else above, never over it (scrolls when neither fits)
//   GH3 hold, slide, release: the row the finger slid onto is picked (with a tap); letting go where it started picks nothing
//   GH4 inside the app the item menu is the glass menu, with anything red last after a line; in a browser it isn't
//   GH5 in the app, a page's links (cards, tiles, rows) can be held for Open, Share, Copy link; bars and menus can't
//   GH6 the site's "no glass" rule doesn't take the blur off this menu
//   GH7 every other item in the app holds too: files (Open, Save), calendar events and messages (Open, Copy, Share),
//       review notes (their own actions, Delete last and asking first), rows that open by a tap, unpaid invoices
//   GH8 C-064 (Dec 19): the menu keeps clear of the app's tab bar (or tells the app to hide it), is Apple-sized, keeps
//       the page still while open and closes on a page change; C-065: the hold takes Apple's time (the app's holdMs)
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GlassMenu, MenuItem, MenuSep } from "../src/ui/kit";
import { ItemMenuHost, appHoldTarget, linkHoldTarget, linkHoldTitle, openItemMenu } from "../src/ui/hold";
import { hapticHold, hapticSelect } from "../src/lib/haptic";
import { holdMs } from "../src/lib/inApp";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }; // the browser's sheet uses it
type W = Window & { wranglerApp?: { v: number; haptic?: (k: string) => void; bottom?: number; holdMs?: unknown; menu?: (o: boolean) => void } };
const haps: string[] = [];
let host: HTMLDivElement; let root: ReturnType<typeof createRoot> | null = null;
beforeEach(() => {
  haps.length = 0;
  (window as W).wranglerApp = { v: 1, haptic: (k) => haps.push(k) };
  Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  host = document.createElement("div"); document.body.appendChild(host);
});
afterEach(() => { act(() => root?.unmount()); root = null; host.remove(); document.body.innerHTML = ""; delete (window as W).wranglerApp; });
const render = (el: React.ReactElement) => act(() => { root = createRoot(host); root.render(el); });
const rectOf = (x: number, y: number, w: number, h: number) => ({ left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, x, y, toJSON() {} }) as DOMRect;
/** The menu measures 250 x h; the held item sits where the test puts it. */
function sizeMenu(h: number) {
  const orig = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) { return this.classList.contains("gm") ? rectOf(0, 0, 250, h) : orig.call(this); };
  return () => { HTMLElement.prototype.getBoundingClientRect = orig; };
}
const menuBox = () => { const m = document.querySelector<HTMLElement>(".menu.gm")!; return { top: parseFloat(m.style.top), left: parseFloat(m.style.left), max: m.style.maxHeight }; };

describe("C-026 glass hold menu (inside the iPhone app)", () => {
  it("GH1 asks the app for its taps; a browser vibrates", () => {
    hapticHold(); hapticSelect();
    expect(haps).toEqual(["hold", "select"]);
    delete (window as W).wranglerApp;
    const vib = vi.fn(); Object.defineProperty(navigator, "vibrate", { value: vib, configurable: true });
    hapticHold();
    expect(vib).toHaveBeenCalled();
  });

  it("GH2 opens beside the held item: below, above, never over it", () => {
    const undo = sizeMenu(200);
    try {
      const held = document.createElement("a"); document.body.appendChild(held);
      held.getBoundingClientRect = () => rectOf(16, 100, 200, 50);
      render(<GlassMenu anchor={{ x: 30, y: 120 }} held={held} onClose={() => {}}><MenuItem>Open</MenuItem></GlassMenu>);
      expect(menuBox().top).toBe(160);                         // under it (100 + 50 + 10)
      expect(menuBox().left).toBe(16);                         // lined up with its left edge
      expect(held.classList.contains("gm-held")).toBe(true);
      act(() => root!.unmount()); root = null;
      held.getBoundingClientRect = () => rectOf(180, 700, 200, 60);
      render(<GlassMenu anchor={{ x: 200, y: 720 }} held={held} onClose={() => {}}><MenuItem>Open</MenuItem></GlassMenu>);
      expect(menuBox().top).toBe(700 - 10 - 200);              // above it
      expect(menuBox().left).toBe(380 - 250);                  // lined up with its right edge (right half of the screen)
      act(() => root!.unmount()); root = null;
      undo(); const undo2 = sizeMenu(500);
      held.getBoundingClientRect = () => rectOf(16, 380, 358, 60);
      render(<GlassMenu anchor={{ x: 30, y: 400 }} held={held} onClose={() => {}}><MenuItem>Open</MenuItem></GlassMenu>);
      const b = menuBox();
      expect(b.max).not.toBe("");                              // scrolls inside
      const bottom = b.top + parseFloat(b.max);
      expect(bottom <= 380 || b.top >= 440).toBe(true);        // and never covers the item
      undo2();
    } finally { HTMLElement.prototype.getBoundingClientRect = HTMLElement.prototype.getBoundingClientRect; }
  });

  it("GH3 slide onto a row and let go picks it; letting go where the hold began picks nothing", () => {
    const picked: string[] = [];
    render(<GlassMenu anchor={{ x: 30, y: 120 }} drag onClose={() => {}}><MenuItem onSelect={() => picked.push("open")}>Open</MenuItem><MenuItem danger onSelect={() => picked.push("delete")}>Delete</MenuItem></GlassMenu>);
    const rows = [...document.querySelectorAll<HTMLButtonElement>(".menu.gm .mitem")];
    let under: Element | null = document.body;
    (document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () => under;
    const ev = (type: string) => window.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: 50, clientY: 50 }), { pointerId: 1 }));
    act(() => { ev("pointerup"); });                              // let go where the hold began
    expect(picked).toEqual([]);
    act(() => root!.unmount()); root = null;
    render(<GlassMenu anchor={{ x: 30, y: 120 }} drag onClose={() => {}}><MenuItem onSelect={() => picked.push("open")}>Open</MenuItem><MenuItem danger onSelect={() => picked.push("delete")}>Delete</MenuItem></GlassMenu>);
    const rows2 = [...document.querySelectorAll<HTMLButtonElement>(".menu.gm .mitem")];
    expect(rows2).toHaveLength(2); expect(rows).toHaveLength(2);
    under = rows2[0];
    act(() => { ev("pointermove"); });
    expect(rows2[0].classList.contains("hot")).toBe(true);
    expect(haps).toContain("select");
    act(() => { ev("pointerup"); });
    expect(picked).toEqual(["open"]);
  });

  it("GH4 the item menu is the glass menu in the app, red actions last after a line; not in a browser", () => {
    render(<ItemMenuHost />);
    const held = document.createElement("div"); document.body.appendChild(held);
    act(() => openItemMenu({ id: "v1", title: "Brand Film", href: "/review/v1", actions: [
      { key: "del", label: "Delete video", danger: true, run: () => {} },
      { key: "ren", label: "Rename", run: () => {} },
    ] }, { x: 20, y: 20 }, null, held, true));
    const m = document.querySelector(".menu.gm")!;
    expect(m).not.toBeNull();
    const kids = [...m.children].map((c) => (c.classList.contains("sep") ? "|" : c.textContent!.trim()));
    expect(kids).toEqual(["Open", "Share", "Copy link", "|", "Rename", "|", "Delete video"]);
    expect(m.querySelector(".mitem.danger")!.textContent).toBe("Delete video");
    expect(haps).toEqual([]);                                   // the hold's tap comes from the hold, not from opening
    act(() => root!.unmount()); root = null;
    delete (window as W).wranglerApp;
    render(<ItemMenuHost />);
    act(() => openItemMenu({ id: "v1", title: "Brand Film", href: "/review/v1" }, { x: 20, y: 20 }));
    expect(document.querySelector(".menu.gm")).toBeNull();
  });

  it("GH5 page links can be held in the app; bars, menus and outside links can't", () => {
    document.body.innerHTML = `
      <div class="wp-page">
        <a id="card" href="/payments/invoices"><span class="tt">Invoices</span><svg></svg></a>
        <a id="own" data-hold="" href="/review/v1">Brand Film</a>
        <a id="ext" href="https://example.com">Example</a>
        <div class="menu"><a id="inmenu" href="/x">x</a></div>
      </div>
      <nav class="wp-tabbar"><a id="tab" href="/">Dashboard</a></nav>
      <a id="outside" href="/clients">Clients</a>`;
    const $ = (id: string) => document.getElementById(id)!;
    expect(linkHoldTarget($("card").querySelector("svg"))).toBe($("card"));
    for (const id of ["own", "ext", "inmenu", "tab", "outside"]) expect(linkHoldTarget($(id)), id).toBeNull();
    expect(linkHoldTitle($("card"))).toBe("Invoices");
    const hold = readFileSync("src/ui/hold.tsx", "utf8");
    expect(hold).toMatch(/useAppLinkHold\(\);/);
    expect(hold).toMatch(/if \(!inIphoneApp\(\)\) return;/);
  });

  it("GH6 the glass menu keeps its blur", () => {
    const css = readFileSync("src/newlook.css", "utf8");
    expect(css).toMatch(/\*, \*::before, \*::after \{ backdrop-filter: none !important;/);   // the site's rule stays
    expect(css).toMatch(/\.gm-veil \{[^}]*backdrop-filter: blur\(10px\) !important/);
    expect(css).toMatch(/\.menu\.gm \{[^}]*backdrop-filter: blur\(30px\) saturate\(180%\) !important/);
    expect(css).toMatch(/\.menu\.gm \.mitem\.danger[^{]*\{ color: #E10600; \}/);
  });

  it("GH7 files, events, messages, notes and tap rows can be held in the app", () => {
    document.body.innerHTML = `
      <div class="wp-page">
        <a id="file" href="https://files.example/x.pdf" download="Call sheet.pdf" target="_blank">Call sheet.pdf · 1 MB</a>
        <a id="ext" href="https://example.com">Example</a>
        <button id="ev" data-hold-item="Brand shoot" data-hold-copy="Brand shoot · Mon 12 Jan, 7:00 AM · Studio">Brand shoot</button>
        <button id="drag" class="grab" data-hold-item="Moving" data-hold-copy="x">Moving</button>
        <div id="msg" data-hold-item="Maya, 9:41 AM" data-hold-copy="Looks great!"><p id="msgp">Looks great!</p>
          <a id="att" href="https://files.example/y.png" target="_blank">y.png</a></div>
        <div id="bare" data-hold-item="Nothing"></div>
      </div>`;
    const $ = (id: string) => document.getElementById(id)!;
    const keys = (id: string) => appHoldTarget($(id))?.spec.actions?.map((a) => a.key);
    expect(keys("file")).toEqual(["open", "save"]);
    expect(appHoldTarget($("file"))!.spec).toMatchObject({ title: "Call sheet.pdf", noShare: true });
    expect(appHoldTarget($("ext"))).toBeNull();
    expect(keys("ev")).toEqual(["open", "copy", "share"]);
    expect(appHoldTarget($("drag"))).toBeNull();
    expect(appHoldTarget($("msgp"))!.el).toBe($("msg"));
    expect(keys("msgp")).toEqual(["copy", "share"]);
    expect(keys("att")).toEqual(["open"]);
    expect(appHoldTarget($("bare"))).toBeNull();
    const clicked = vi.fn(); $("ev").addEventListener("click", clicked);
    void appHoldTarget($("ev"))!.spec.actions![0].run();
    expect(clicked).toHaveBeenCalled();
    const src = (f: string) => readFileSync(f, "utf8");
    expect(src("src/modules/production/Calendar.tsx").match(/\{\.\.\.holdAttrs\(x\)\}/g)?.length).toBe(1); // the phone's day list
    expect(src("src/modules/production/DeskCalendar.tsx").match(/\{\.\.\.\(draft \? \{\} : holdAttrs\(x\)\)\}/g)?.length).toBe(2); // a computer's rows and timed blocks
    expect(src("src/modules/messages/Messages.tsx")).toMatch(/"data-hold-copy": m\.text/);
    const notes = src("src/modules/review/notes/NotesPanel.tsx");
    expect(notes).toMatch(/useAppHold\(\{ id: n\._id/);
    expect(notes).toMatch(/key: "delete"[^\n]*danger: true, confirm:/);
    expect(src("src/ui/wp.tsx")).toMatch(/appOpen\(title, label, onClick\)/);
    expect(src("src/modules/payments/ClientInvoices.tsx")).toMatch(/TO_PAY\.includes\(s\) && inIphoneApp\(\)/);
  });

  it("GH8 C-064/C-065: clear of the app's tab bar, Apple-sized, page held still, closes on a page change, Apple's hold time", () => {
    const held = document.createElement("a"); document.body.appendChild(held);
    held.getBoundingClientRect = () => rectOf(16, 380, 358, 60);
    let undo = sizeMenu(300);
    // an app build that says nothing: its tab bar's usual 108 px at the bottom isn't room (800 - 108 - 12 - 450 = 230),
    // so a 300-tall menu goes above the item
    render(<GlassMenu anchor={{ x: 30, y: 400 }} held={held} onClose={() => {}}><MenuItem>Open</MenuItem></GlassMenu>);
    expect(menuBox().top).toBe(380 - 10 - 300);
    act(() => root!.unmount()); root = null;
    // the app says its bar covers only 20 px: now it fits below (800 - 20 - 12 - 450 = 318)
    (window as W).wranglerApp!.bottom = 20;
    render(<GlassMenu anchor={{ x: 30, y: 400 }} held={held} onClose={() => {}}><MenuItem>Open</MenuItem></GlassMenu>);
    expect(menuBox().top).toBe(450);
    act(() => root!.unmount()); root = null;
    undo(); undo = sizeMenu(300);
    // an app that hides its bar while a menu is open: told on open and on close, and the whole height is room
    const said: boolean[] = [];
    (window as W).wranglerApp = { v: 1, haptic: (k) => haps.push(k), bottom: 300, menu: (o) => said.push(o) };
    const closed = vi.fn();
    render(<GlassMenu anchor={{ x: 30, y: 400 }} held={held} onClose={closed}><MenuItem>Open</MenuItem></GlassMenu>);
    expect(menuBox().top).toBe(450);                                      // below (300 of 338): the bar is hidden meanwhile
    expect(said).toEqual([true]);
    // the page stays still: no scrolling outside the menu, and html and body don't scroll
    expect(document.documentElement.style.overflow).toBe("hidden");
    expect(document.body.style.overflow).toBe("hidden");
    const outside = new Event("touchmove", { bubbles: true, cancelable: true });
    act(() => { host.dispatchEvent(outside); });
    expect(outside.defaultPrevented).toBe(true);
    // moving to another page closes it
    act(() => { window.dispatchEvent(new Event("wr:navigate")); });
    expect(closed).toHaveBeenCalled();
    act(() => root!.unmount()); root = null;
    expect(said).toEqual([true, false]);                                  // always paired
    expect(document.documentElement.style.overflow).toBe("");
    expect(document.body.style.overflow).toBe("");
    undo();
    // C-065: Apple's hold time: the app's when it says, else 500 ms; nonsense is ignored
    expect(holdMs()).toBe(500);
    (window as W).wranglerApp!.holdMs = 450; expect(holdMs()).toBe(450);
    (window as W).wranglerApp!.holdMs = 99999; expect(holdMs()).toBe(500);
    delete (window as W).wranglerApp; expect(holdMs()).toBe(500);
    // Apple's size: about 250 wide, 44-high rows of 17 px text on one line
    const css = readFileSync("src/newlook.css", "utf8");
    expect(css).toMatch(/\.menu\.gm \{[^}]*max-width: min\(250px/);
    expect(css).toMatch(/\.menu\.gm \.mitem \{[^}]*min-height: 44px[^}]*font: 400 17px/);
    expect(css).toMatch(/\.menu\.gm \.mitem > span \{[^}]*white-space: nowrap/);
    // placed by its own size, not its box mid-animation (it opens at scale .86, which placed it 14% short)
    expect(readFileSync("src/ui/kit.tsx", "utf8")).toContain("height: el.offsetHeight || el.getBoundingClientRect().height");
    expect(css).toMatch(/html\.in-app \.selbar\.hold-bar \{ bottom: calc\(10px \+ var\(--wr-app-bottom/);
  });
});
