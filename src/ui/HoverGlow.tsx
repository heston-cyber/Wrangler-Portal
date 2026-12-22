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

type Box = { left: number; top: number; width: number; height: number };
type Look = Pick<CSSStyleDeclaration, "paddingTop" | "paddingRight" | "paddingBottom" | "paddingLeft" | "borderTopWidth" | "borderBottomWidth" | "backgroundColor"> & { borderRadius?: string };
/** Room the box always leaves around the words or icon, and its smallest size. */
export const GLOW_PAD = { x: 6, y: 4, min: 24 };

/** Dec 17 (Heston: "the selector boxes all need to be checked to size properly"): the box drawn for a clickable thing.
 *  Something that already looks like a box (a background or a border) gets its own outline. Anything else is sized to
 *  what it shows: an underline tab's room for its underline (padding only at the bottom) isn't boxed, words never touch
 *  the edges (6px each side, 4px above and below), and a small icon still gets a 24px box. */
export function glowBox(r: Box, s: Look): Box {
  const n = (v: string) => parseFloat(v) || 0;
  const boxed = !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(s.backgroundColor || "transparent") || (n(s.borderTopWidth) > 0 && n(s.borderBottomWidth) > 0);
  // Something round (a picture, a round icon button) stays its own circle.
  if (boxed || n(s.borderRadius ?? "") >= Math.min(r.width, r.height) / 2) return r;
  const pt = n(s.paddingTop) + n(s.borderTopWidth), pb = n(s.paddingBottom) + n(s.borderBottomWidth), pl = n(s.paddingLeft), pr = n(s.paddingRight);
  // The content (words, icon) inside the padding.
  const c = { l: r.left + pl, t: r.top + pt, r: r.left + r.width - pr, b: r.top + r.height - pb };
  let l = Math.min(r.left, c.l - GLOW_PAD.x), rt = Math.max(r.left + r.width, c.r + GLOW_PAD.x);
  // Padding on one side only (an underline tab) is room for something else: box the content, evenly.
  let t = Math.abs(pt - pb) > 2 ? c.t - GLOW_PAD.y : Math.min(r.top, c.t - GLOW_PAD.y);
  let b = Math.abs(pt - pb) > 2 ? c.b + GLOW_PAD.y : Math.max(r.top + r.height, c.b + GLOW_PAD.y);
  if (rt - l < GLOW_PAD.min) { const m = (l + rt) / 2; l = m - GLOW_PAD.min / 2; rt = m + GLOW_PAD.min / 2; }
  if (b - t < GLOW_PAD.min) { const m = (t + b) / 2; t = m - GLOW_PAD.min / 2; b = m + GLOW_PAD.min / 2; }
  return { left: l, top: t, width: rt - l, height: b - t };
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
      const cs = getComputedStyle(next);
      const r = glowBox(next.getBoundingClientRect(), cs);
      // Its own corners when it has them (a round picture stays round), else a soft default.
      const radius = cs.borderRadius;
      b.style.borderRadius = radius && radius !== "0px" ? radius : r.height <= 30 ? "8px" : "10px";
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
