// Dragging on Marketing › Calendar (MK3), with a mouse or pen: a post from Unscheduled onto a day of the calendar, or onto
// an hour of the week. A finger opens the post instead (the page still scrolls), and "Pick a date" does the same by hand.
// Any element with data-cal-day takes a drop; with data-cal-hour too, the height in it is the time (that many pixels an
// hour, from midnight). The one under the pointer gets data-cal-over.
import { useEffect, useRef, useState } from "react";
import { nowLocal, snap15, toHHMM } from "../../production/calendarModel";
import { planDrop, type To } from "./model";
import type { Row } from "../planner/parts";

export type Dragging = { post: Row; x: number; y: number; over: To | null; no: string | null };
type Held = { post: Row; x0: number; y0: number; moved: boolean };

/** The day under the pointer, also when something on it is on top. */
const dayUnder = (x: number, y: number) => document.elementsFromPoint(x, y).map((e) => e.closest<HTMLElement>("[data-cal-day]")).find((e) => !!e) ?? null;
/** Where that is, as a day and (over the hours) a time. */
function dropAt(el: HTMLElement | null, y: number): To | null {
  if (!el) return null;
  const hour = Number(el.dataset.calHour ?? 0);
  const time = hour ? toHHMM(Math.max(0, Math.min(23 * 60 + 45, snap15(((y - el.getBoundingClientRect().top) / hour) * 60)))) : null;
  return { day: el.dataset.calDay!, time, loose: el.dataset.calLoose !== undefined };
}

/** The browser follows a drag's last pointerup with a click, at once. That one opens nothing; the next click is the person's
 *  own (the toast's Undo, often), so this doesn't wait around for it. */
function noClickNow() {
  const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
  window.addEventListener("click", stop, true);
  setTimeout(() => window.removeEventListener("click", stop, true), 30);
}

export function useCalendarDrag(onDrop: (post: Row, to: To) => void) {
  const [dr, setDr] = useState<Dragging | null>(null);
  const held = useRef<Held | null>(null), last = useRef<Dragging | null>(null), done = useRef(onDrop);
  done.current = onDrop;
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    const at = { x: 0, y: 0 };
    let lit: HTMLElement | null = null;
    const light = (el: HTMLElement | null) => { if (el === lit) return; lit?.removeAttribute("data-cal-over"); el?.setAttribute("data-cal-over", ""); lit = el; };
    const see = (d: Dragging | null) => { last.current = d; setDr(d); };
    const look = () => {
      const h = held.current!;
      const el = dayUnder(at.x, at.y), over = dropAt(el, at.y);
      const plan = over && planDrop(h.post, true, over, nowLocal()), no = plan && "no" in plan ? plan.no : null;
      light(no ? null : el);
      see({ post: h.post, ...at, over, no });
    };
    const move = (e: PointerEvent) => {
      const h = held.current!;
      at.x = e.clientX; at.y = e.clientY;
      if (!h.moved && Math.hypot(at.x - h.x0, at.y - h.y0) < 5) return;
      h.moved = true;
      look();
    };
    const end = () => { held.current = null; light(null); see(null); setOn(false); };
    const up = () => {
      const h = held.current!, d = last.current;
      if (h.moved) noClickNow(); // letting go over a post isn't a click on it
      end();
      if (h.moved && d?.over) done.current(h.post, d.over);
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (held.current?.moved) window.addEventListener("pointerup", noClickNow, { once: true, capture: true }); end(); } };
    // Near the top or bottom of the hours, they scroll by themselves.
    const roll = setInterval(() => {
      if (!held.current?.moved) return;
      const box = document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>("[data-cal-scroll]"), r = box?.getBoundingClientRect();
      const by = !r ? 0 : at.y < r.top + 36 ? -10 : at.y > r.bottom - 36 ? 10 : 0;
      if (by) { box!.scrollTop += by; look(); }
    }, 30);
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", end); window.addEventListener("keydown", key, true); window.addEventListener("blur", end);
    return () => { light(null); clearInterval(roll); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", end); window.removeEventListener("keydown", key, true); window.removeEventListener("blur", end); };
  }, [on]);
  const grab = (post: Row) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || e.pointerType === "touch" || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if ((e.target as HTMLElement).closest("button")) return; // "Pick a date" on the card
    held.current = { post, x0: e.clientX, y0: e.clientY, moved: false };
    setOn(true);
  };
  return { dr, grab };
}
