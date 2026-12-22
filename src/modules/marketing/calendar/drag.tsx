// Dragging on Marketing › Calendar (MK3), with a mouse or pen: a post from a day or from Unscheduled onto another day, or
// onto an hour of the week. A finger opens the post instead (the page still scrolls), and "Pick a date" and the post's
// own page do the same by hand. Any element with data-cal-day takes a drop; with data-cal-hour too, the height in it is
// the time (that many pixels an hour, from midnight).
import { useEffect, useRef, useState } from "react";
import { nowLocal, snap15, toHHMM } from "../../production/calendarModel";
import { whyNotThere } from "./model";
import type { Row } from "../planner/parts";

export type Drop = { day: string; time: string | null; timed: boolean };
export type Dragging = { post: Row; tray: boolean; x: number; y: number; over: Drop | null; no: string | null };
type Held = { post: Row; tray: boolean; x0: number; y0: number; grab: number; moved: boolean };

/** Where the pointer is, as a day and (over the hours) a time. `grab`: how far down its block it was picked up. */
function dropAt(x: number, y: number, grab: number): Drop | null {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-cal-day]");
  if (!el) return null;
  const hour = Number(el.dataset.calHour ?? 0);
  const time = hour ? toHHMM(Math.max(0, Math.min(23 * 60 + 45, snap15(((y - grab - el.getBoundingClientRect().top) / hour) * 60)))) : null;
  return { day: el.dataset.calDay!, time, timed: hour > 0 };
}

/** The browser follows a drag's last pointerup with a click, at once. That one opens nothing; the next click is the person's
 *  own (the toast's Undo, often), so this doesn't wait around for it. */
function noClickNow() {
  const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); };
  window.addEventListener("click", stop, true);
  setTimeout(() => window.removeEventListener("click", stop, true), 30);
}

export function useCalendarDrag(onDrop: (post: Row, tray: boolean, to: Drop) => void) {
  const [dr, setDr] = useState<Dragging | null>(null);
  const held = useRef<Held | null>(null), last = useRef<Dragging | null>(null), done = useRef(onDrop);
  done.current = onDrop;
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!on) return;
    const at = { x: 0, y: 0 };
    const see = (d: Dragging | null) => { last.current = d; setDr(d); };
    const look = () => {
      const h = held.current!;
      const over = dropAt(at.x, at.y, h.grab);
      const no = over && whyNotThere(h.tray ? { status: "scheduled" } : h.post, { day: over.day, time: over.time ?? (h.tray ? null : h.post.time) }, nowLocal());
      see({ post: h.post, tray: h.tray, ...at, over, no });
    };
    const move = (e: PointerEvent) => {
      const h = held.current!;
      at.x = e.clientX; at.y = e.clientY;
      if (!h.moved && Math.hypot(at.x - h.x0, at.y - h.y0) < 5) return;
      h.moved = true;
      look();
    };
    const end = () => { held.current = null; see(null); setOn(false); };
    const up = () => {
      const h = held.current!, d = last.current;
      if (h.moved) noClickNow(); // letting go over a post isn't a click on it
      end();
      if (h.moved && d?.over) done.current(h.post, h.tray, d.over);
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
    return () => { clearInterval(roll); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", end); window.removeEventListener("keydown", key, true); window.removeEventListener("blur", end); };
  }, [on]);
  const grab = (post: Row, tray = false) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || e.pointerType === "touch" || e.metaKey || e.ctrlKey || e.shiftKey || post.status === "posted") return;
    if ((e.target as HTMLElement).closest("button")) return; // "Pick a date" on the card
    held.current = { post, tray, x0: e.clientX, y0: e.clientY, grab: tray ? 0 : e.clientY - e.currentTarget.getBoundingClientRect().top, moved: false };
    setOn(true);
  };
  return { dr, grab };
}
