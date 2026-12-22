// C-094 (Heston, Dec 22): how menus behave inside the Mac app. Pointing at a menu's button opens it, and it goes when the
// pointer leaves; a click on the button or in the menu keeps it open; a press outside only closes it, and nothing under
// that press reacts. A side menu isn't lost on the way to it. The website and the phone keep their own behaviour.
import { inDesktopApp } from "../lib/inApp";

type Pt = { x: number; y: number; at: number };
const trail: Pt[] = [];
let following = false;
/** Where the pointer has been in the last fifth of a second (the Mac app only). */
export function followPointer() {
  if (following || !inDesktopApp()) return;
  following = true;
  window.addEventListener("pointermove", (e) => {
    trail.push({ x: e.clientX, y: e.clientY, at: e.timeStamp });
    while (trail.length > 2 && e.timeStamp - trail[1].at > 90) trail.shift();
  }, { capture: true, passive: true });
}

const side = (a: { x: number; y: number }, b: { x: number; y: number }, p: { x: number; y: number }) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
/** Going from `from` to `to`, is the pointer on its way to that box? (Inside the triangle to the box's nearer side.) */
export function headingFor(from: { x: number; y: number }, to: { x: number; y: number }, box: { left: number; right: number; top: number; bottom: number }): boolean {
  if (Math.hypot(to.x - from.x, to.y - from.y) < 2) return false;
  const x = box.left >= from.x ? box.left : box.right <= from.x ? box.right : null;
  if (x === null) return true; // already over it
  const a = { x, y: box.top - 10 }, b = { x, y: box.bottom + 10 };
  const s = [side(from, a, to), side(a, b, to), side(b, from, to)];
  return s.every((v) => v >= 0) || s.every((v) => v <= 0);
}
export const onItsWay = (el: Element | null): boolean => !!el && trail.length > 1 && headingFor(trail[0], trail[trail.length - 1], el.getBoundingClientRect());

/** A menu that was clicked open (or a right-click menu) is up: pointing at another button doesn't open that one. */
export const menuPinned = () => !!document.querySelector(".menu[data-pinned]");

const PRESS = ["mousedown", "pointerup", "mouseup", "click", "auxclick", "dblclick", "contextmenu"] as const;
/** The whole press ends here: the first one outside a menu only closes it. Call it from a window "pointerdown" capture. */
export function swallowPress(e: PointerEvent) {
  const stop = (x: Event) => { x.preventDefault(); x.stopPropagation(); };
  const eat = (x: Event) => { stop(x); if (x.type === "pointerup") window.setTimeout(done, 0); }; // its click comes before any timer
  const done = () => { for (const t of PRESS) window.removeEventListener(t, eat, true); window.removeEventListener("pointercancel", done, true); window.removeEventListener("blur", done); };
  stop(e);
  for (const t of PRESS) window.addEventListener(t, eat, true);
  window.addEventListener("pointercancel", done, true); window.addEventListener("blur", done);
}
