// Nov 21 (Heston: "a site-wide animation that follows my mouse ... a gray highlight box of whatever I am hovering on
// ... that shows me that it's a button"; approved 11:05, "glide between"). One soft gray rounded rectangle sits over
// whatever can be clicked under the mouse and glides to the next one as the mouse moves. Nothing that can't be clicked
// gets it, so a look-alike that isn't a button stays plain. Mouse and trackpad only (never on a phone); no gliding
// with Reduce Motion on; text fields and Stripe's card form (an iframe) are left alone.
import { useEffect, useRef } from "react";

/** What counts as clickable. */
export const CLICKABLE = [
  "a[href]", "button:not(:disabled)", "summary", "label[for]",
  "[role=button]:not([aria-disabled=true])", "[role=link]", "[role=menuitem]", "[role=menuitemradio]", "[role=menuitemcheckbox]",
  "[role=tab]", "[role=option]", "[role=switch]", "[role=checkbox]", "[role=radio]",
  "input[type=checkbox]", "input[type=radio]", "[data-glow]",
].join(",");
/** Never: typing places, things that ask not to, and anything inside them. */
const SKIP = "input:not([type=checkbox]):not([type=radio]), textarea, select, [contenteditable=true], iframe, [data-no-glow]";

/** The clickable element under the pointer, or null. A huge one (a whole card that's a link) is skipped: a box the size
 *  of the page tells you nothing. */
export function clickableAt(el: Element | null, view = { w: 1280, h: 800 }): HTMLElement | null {
  if (!el || el.closest(SKIP)) return null;
  const c = el.closest(CLICKABLE) as HTMLElement | null;
  if (!c) return null;
  const r = c.getBoundingClientRect();
  if (r.width < 4 || r.height < 4 || r.width * r.height > view.w * view.h * 0.5) return null;
  return c;
}

const n = (v: string | undefined) => parseFloat(v ?? "") || 0;
const filled = (c: string | undefined) => !/^(transparent|rgba\(.*, 0\))$/.test(c || "transparent");

type Box = { left: number; top: number; width: number; height: number };
type Look = Pick<CSSStyleDeclaration, "paddingTop" | "paddingRight" | "paddingBottom" | "paddingLeft" | "borderTopWidth" | "borderBottomWidth" | "backgroundColor"> & { borderRadius?: string };
/** Room the box always leaves around the words or icon, and its smallest size. */
export const GLOW_PAD = { x: 6, y: 4, min: 24 };

/** Dec 17 (Heston: "the selector boxes all need to be checked to size properly"): the box drawn for a clickable thing.
 *  Something that already looks like a box (a background or a border) gets its own outline. Anything else is sized to
 *  what it shows: an underline tab's room for its underline (padding only at the bottom) isn't boxed, words never touch
 *  the edges (6px each side, 4px above and below), and a small icon still gets a 24px box. */
export function glowBox(r: Box, s: Look, shown?: Box | null): Box {
  const boxed = filled(s.backgroundColor) || (n(s.borderTopWidth) > 0 && n(s.borderBottomWidth) > 0);
  // Something round (a picture, a round icon button) stays its own circle.
  if (boxed || n(s.borderRadius ?? "") >= Math.min(r.width, r.height) / 2) return r;
  const pt = n(s.paddingTop) + n(s.borderTopWidth), pb = n(s.paddingBottom) + n(s.borderBottomWidth), pl = n(s.paddingLeft), pr = n(s.paddingRight);
  // The content (words, icon): what's inside the padding, or closer in when it's known to be.
  const c = { l: r.left + pl, t: r.top + pt, r: r.left + r.width - pr, b: r.top + r.height - pb };
  if (shown) { c.l = Math.max(c.l, shown.left); c.t = Math.max(c.t, shown.top); c.r = Math.min(c.r, shown.left + shown.width); c.b = Math.min(c.b, shown.top + shown.height); }
  let l = Math.min(r.left, c.l - GLOW_PAD.x), rt = Math.max(r.left + r.width, c.r + GLOW_PAD.x);
  // Padding on one side only (an underline tab) is room for something else: box the content, evenly.
  let t = Math.abs(pt - pb) > 2 ? c.t - GLOW_PAD.y : Math.min(r.top, c.t - GLOW_PAD.y);
  let b = Math.abs(pt - pb) > 2 ? c.b + GLOW_PAD.y : Math.max(r.top + r.height, c.b + GLOW_PAD.y);
  if (rt - l < GLOW_PAD.min) { const m = (l + rt) / 2; l = m - GLOW_PAD.min / 2; rt = m + GLOW_PAD.min / 2; }
  if (b - t < GLOW_PAD.min) { const m = (t + b) / 2; t = m - GLOW_PAD.min / 2; b = m + GLOW_PAD.min / 2; }
  return { left: l, top: t, width: rt - l, height: b - t };
}

// Dec 28 (C-198, Heston: "the hovering box crosses over lines"): the box also has to fit where it stands. A row's link or
// a tile's button takes the shape of the row or tile it fills; anything else keeps its room around the words, but stops
// at the nearest line: the edge of what it sits in, a divider, or the box next to it.

const inside = (b: Box, s: CSSStyleDeclaration): Box => {
  const l = n(s.borderLeftWidth), t = n(s.borderTopWidth);
  return { left: b.left + l, top: b.top + t, width: b.width - l - n(s.borderRightWidth), height: b.height - t - n(s.borderBottomWidth) };
};
const round = (s: CSSStyleDeclaration) => n(s.borderTopLeftRadius) > 0 && n(s.borderBottomRightRadius) > 0;
const bordered = (s: CSSStyleDeclaration) => n(s.borderTopWidth) > 0 && n(s.borderBottomWidth) > 0 && n(s.borderLeftWidth) > 0 && n(s.borderRightWidth) > 0;
/** It draws a whole shape (corners count: many rows only fill in once the mouse is on them). */
const shaped = (s: CSSStyleDeclaration) => round(s) || filled(s.backgroundColor) || bordered(s);
const lined = (s: CSSStyleDeclaration) => shaped(s) || n(s.borderTopWidth) > 0 || n(s.borderBottomWidth) > 0 || n(s.borderLeftWidth) > 0 || n(s.borderRightWidth) > 0;

/** Does the button fill this row or tile, with at most small buttons (an arrow, "...") beside it? */
function fills(el: HTMLElement, r: Box, frame: HTMLElement, f: Box, view: { w: number; h: number }) {
  if (r.width < f.width * 0.4 || r.height < f.height * 0.85 || f.width * f.height > view.w * view.h * 0.5) return false;
  const small = Math.min(Math.max(44, f.width * 0.25), r.width / 1.5); // two of a size are two choices, not one row
  return [...frame.querySelectorAll<HTMLElement>(CLICKABLE)].every((o) => o === el || el.contains(o) || o.contains(el) || o.getBoundingClientRect().width <= small);
}

/** Where the words and icons inside something really are; null when it holds nothing (a see-through button over a card). */
function shownIn(el: HTMLElement): Box | null | undefined {
  const range = document.createRange();
  if (!range.getBoundingClientRect) return undefined;
  let of: Element = el; // a link round one block shows what's in the block
  for (let i = 0; i < 4 && of.childNodes.length === 1 && of.firstElementChild?.childNodes.length && !(of.firstElementChild instanceof SVGElement); i++) of = of.firstElementChild;
  range.selectNodeContents(of);
  const b = range.getBoundingClientRect();
  return b.width && b.height ? b : null;
}

/** The bar that stays put over this point (a sticky row of controls, a floating bar), when it isn't what holds `el`. */
function barOver(el: HTMLElement, x: number, y: number): Box | null {
  for (let at = document.elementFromPoint?.(x, y) ?? null; at && !at.contains(el) && !el.contains(at); at = at.parentElement) if (/sticky|fixed/.test(getComputedStyle(at).position)) return at.getBoundingClientRect();
  return null;
}

/** The highlight for something: its place, its size and its four corners. Null when it's scrolled out of sight. */
export function glowShape(el: HTMLElement, view = { w: 1280, h: 800 }): (Box & { corners: string }) | null {
  // A switch is a see-through checkbox over the track people see.
  const track = el.parentElement?.classList.contains("wp-toggle") ? el.parentElement.querySelector<HTMLElement>(".track") : null;
  if (track && track !== el) return glowShape(track, view);
  const s = getComputedStyle(el), own = el.getBoundingClientRect();
  const ownRound = !!s.borderRadius && !/^0(px|%)?$/.test(s.borderRadius);
  const shown = shownIn(el);
  let corners = ownRound ? s.borderRadius : "";
  let box: Box = shown === null ? own : glowBox(own, s, shown);
  const same = Math.abs(box.left - own.left) + Math.abs(box.top - own.top) + Math.abs(box.width - own.width) + Math.abs(box.height - own.height) < 0.1;
  const itself = box === own || (same && ownRound); // it has its own outline: nothing around it changes that
  // A line of its own on one side only (a row's divider) stays outside the highlight.
  if (box === own && !bordered(s)) box = inside(own, s);

  // Outward from it, to the first thing that draws a shape around it.
  const limit = (b: Box) => { // never past `b`, but never smaller than the thing itself
    const l = Math.max(box.left, Math.min(own.left, b.left)), t = Math.max(box.top, Math.min(own.top, b.top));
    const rt = Math.min(box.left + box.width, Math.max(own.left + own.width, b.left + b.width)), bt = Math.min(box.top + box.height, Math.max(own.top + own.height, b.top + b.height));
    box = { left: l, top: t, width: rt - l, height: bt - t };
  };
  const curves: Array<[Box, CSSStyleDeclaration]> = [];
  for (let at = el, i = 0; i < 6; i++) {
    if (!itself) for (const [near, after] of [[at.previousElementSibling, false], [at.nextElementSibling, true]] as const) {
      if (!near) continue;
      const ns = getComputedStyle(near), b = near.getBoundingClientRect();
      if (!b.width && !b.height) continue;
      const whole = shaped(ns);
      if (after && (whole || n(ns.borderTopWidth) > 0) && b.top >= own.top + own.height - 1) limit({ left: -1e5, top: -1e5, width: 2e5, height: b.top + 1e5 });
      else if (!after && (whole || n(ns.borderBottomWidth) > 0) && b.top + b.height <= own.top + 1) limit({ left: -1e5, top: b.top + b.height, width: 2e5, height: 2e5 });
      else if (after && (whole || n(ns.borderLeftWidth) > 0) && b.left >= own.left + own.width - 1) limit({ left: -1e5, top: -1e5, width: b.left + 1e5, height: 2e5 });
      else if (!after && (whole || n(ns.borderRightWidth) > 0) && b.left + b.width <= own.left + 1) limit({ left: b.left + b.width, top: -1e5, width: 2e5, height: 2e5 });
    }
    const up = at.parentElement;
    if (!up || up === document.body) break;
    at = up;
    const us = getComputedStyle(up);
    if (us.display === "contents" || !lined(us)) continue;
    const f = up.getBoundingClientRect(), room = inside(f, us);
    if (!itself) {
      if (shaped(us) && fills(el, own, up, room, view)) { box = f; corners = us.borderRadius; break; }
      limit(room);
    }
    curves.push([f, us]);
    if (shaped(us)) break;
  }

  // What's scrolled under the edge of its list doesn't get highlighted there.
  for (let at: HTMLElement | null = el, free = false; at && at !== document.body; at = at.parentElement) {
    const as = getComputedStyle(at);
    if (at !== el && !(free && as.position === "static")) {
      free = false;
      if (/auto|scroll/.test(as.overflowX + as.overflowY)) {
        const b = inside(at.getBoundingClientRect(), as);
        const l = Math.max(box.left, b.left), t = Math.max(box.top, b.top), rt = Math.min(box.left + box.width, b.left + b.width), bt = Math.min(box.top + box.height, b.top + b.height);
        if (rt - l < 4 || bt - t < 4) return null;
        if (l !== box.left || t !== box.top || rt !== box.left + box.width || bt !== box.top + box.height) box = { left: l, top: t, width: rt - l, height: bt - t };
      }
    }
    if (as.position === "fixed") break;
    if (as.position === "absolute") free = true;
  }

  // Nor what's gone under a bar that stays put.
  const mid = box.left + box.width / 2, over = barOver(el, mid, box.top + 1), under = barOver(el, mid, box.top + box.height - 1);
  if (over || under) {
    const t = over ? Math.max(box.top, over.top + over.height) : box.top, b = under ? Math.min(box.top + box.height, under.top) : box.top + box.height;
    if (b - t < 4) return null;
    box = { ...box, top: t, height: b - t };
  }

  if (!corners || /^0(px|%)?$/.test(corners)) {
    // A soft default, rounder where it sits in the corner of something rounder (the last row of a card).
    const soft = box.height <= 30 ? 8 : 10;
    const corner = (right: boolean, low: boolean) => curves.reduce((most, [f, fs]) => {
      const dx = right ? f.left + f.width - box.left - box.width : box.left - f.left, dy = low ? f.top + f.height - box.top - box.height : box.top - f.top;
      return Math.max(most, n(low ? (right ? fs.borderBottomRightRadius : fs.borderBottomLeftRadius) : right ? fs.borderTopRightRadius : fs.borderTopLeftRadius) - Math.max(0, dx, dy));
    }, soft);
    corners = [corner(false, false), corner(true, false), corner(true, true), corner(false, true)].map((x) => `${x}px`).join(" ");
  }
  return { left: box.left, top: box.top, width: box.width, height: box.height, corners };
}

export function HoverGlow() {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const fine = window.matchMedia?.("(hover: hover) and (pointer: fine)");
    if (!fine?.matches || !box.current) return;
    const b = box.current;
    let target: HTMLElement | null = null;
    let frame = 0;
    let lastX = 0, lastY = 0;
    const place = () => {
      frame = 0;
      const next = clickableAt(document.elementFromPoint(lastX, lastY), { w: innerWidth, h: innerHeight });
      if (!next) { target = null; b.dataset.on = ""; return; }
      const first = !b.dataset.on;
      target = next;
      const r = glowShape(next, { w: innerWidth, h: innerHeight });
      if (!r) { b.dataset.on = ""; return; }
      b.style.borderRadius = r.corners;
      // Appearing from nothing: jump there, then fade in (gliding in from the last place would look like a slide).
      if (first) b.dataset.jump = "1";
      b.style.transform = `translate(${r.left}px, ${r.top}px)`;
      b.style.width = `${r.width}px`;
      b.style.height = `${r.height}px`;
      b.dataset.on = "1";
      if (first) requestAnimationFrame(() => { delete b.dataset.jump; });
    };
    const ask = () => { if (!frame) frame = requestAnimationFrame(place); };
    const move = (e: PointerEvent) => { if (e.pointerType !== "mouse" && e.pointerType !== "pen") return; lastX = e.clientX; lastY = e.clientY; ask(); };
    const leave = () => { target = null; b.dataset.on = ""; };
    const follow = () => { if (target) ask(); }; // scrolling or resizing moves what's under the mouse
    // A press or a key can take away what's under a mouse that hasn't moved (a dialog closes, a video opens over the
    // page): look again once that's done, so the highlight isn't left on its own.
    let looks: number[] = [];
    const again = () => { looks.forEach(clearTimeout); looks = target ? [120, 450].map((ms) => window.setTimeout(follow, ms)) : []; };
    window.addEventListener("click", again, { passive: true, capture: true });
    window.addEventListener("keyup", again, { passive: true, capture: true });
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("scroll", follow, { passive: true, capture: true });
    window.addEventListener("resize", follow, { passive: true });
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("blur", leave);
    return () => {
      looks.forEach(clearTimeout);
      window.removeEventListener("click", again, { capture: true });
      window.removeEventListener("keyup", again, { capture: true });
      window.removeEventListener("pointermove", move);
      window.removeEventListener("scroll", follow, { capture: true });
      window.removeEventListener("resize", follow);
      document.documentElement.removeEventListener("pointerleave", leave);
      window.removeEventListener("blur", leave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return <div ref={box} className="wp-hoverglow" aria-hidden="true" />;
}
