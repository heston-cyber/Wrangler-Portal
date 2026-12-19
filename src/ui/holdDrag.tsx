// Hold to pick up (Heston, Dec 15: "I should also be able to hold down these cards and drag them and drop them" and
// "The same with any to-do list item, task, or project. I want to be able to hold down on items or tasks to edit, move them").
//
// One gesture for cards and rows that can move:
// - On a phone, hold about half a second: the item lifts (a small buzz where the phone allows). Move the finger and it's
//   a drag: the item follows, where it would land lights up (a column, a day, a list, or a line between rows), and the
//   board scrolls sideways (the page up and down) when the finger nears an edge. Let go to drop it. Let go without
//   moving and its options open instead (the same sheet as D170's hold menu). Scrolling before the hold finishes
//   still just scrolls, and the tap that ends a hold doesn't also open the item.
// - On a computer, press and move the mouse to drag (no hold); right-click (or the menu key) opens the options.
//
// A page wraps the movable things in <DragScope group onDrop>, marks each place things can land with dropZone(), and
// spreads useHoldDrag(...) on each item. Drops call onDrop(id, { zone, before, from }): `before` is the item it lands in
// front of in a zone drawn with a line (null = at the end), `from` the zone it came from.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { hapticHold } from "../lib/haptic";
import { SLOP, openItemMenu, type ItemSpec } from "./hold";
import { holdMs } from "../lib/inApp";

export type DropAt = { zone: string; before: string | null; from: string | null };
type Scope = { group: string; onDrop: (id: string, at: DropAt) => void };
const ScopeCtx = createContext<Scope | null>(null);

export function DragScope({ group, onDrop, children }: { group: string; onDrop: (id: string, at: DropAt) => void; children: React.ReactNode }) {
  const ref = useRef(onDrop);
  ref.current = onDrop;
  const [scope] = useState<Scope>(() => ({ group, onDrop: (id, at) => ref.current(id, at) }));
  return <ScopeCtx.Provider value={scope}>{children}</ScopeCtx.Provider>;
}

/** Attributes for a place things can land: a column, a day, a list's name, a group of rows. `line`: rows in it keep an
 *  order, so a line shows where the item goes. `off`: shown as a place but nothing lands (onDrop still hears it). */
export function dropZone(group: string, zone: string, opts: { line?: boolean } = {}): Record<string, string> {
  return { "data-drop-group": group, "data-drop-zone": zone, ...(opts.line ? { "data-drop-line": "1" } : {}) };
}

// C-065 (Dec 19): the hold time (lib/inApp holdMs) and SLOP are every hold's (Apple's press-and-hold timing).
const MOUSE_SLOP = 5;
const EDGE = 56; // px from a scroller's edge where it starts scrolling by itself

const INTERACTIVE = "button, input, select, textarea, label, [role=checkbox], [role=button]:not([data-drag-id]), .td-conv, .td-more";

function zoneOf(el: Element | null, group: string): HTMLElement | null {
  for (let e = el as HTMLElement | null; e; e = e.parentElement) if (e.dataset?.dropGroup === group && e.dataset.dropZone !== undefined) return e;
  return null;
}
function scroller(el: HTMLElement, axis: "x" | "y"): HTMLElement | null {
  for (let e = el.parentElement; e; e = e.parentElement) {
    const cs = getComputedStyle(e);
    const o = axis === "x" ? cs.overflowX : cs.overflowY;
    if ((o === "auto" || o === "scroll") && (axis === "x" ? e.scrollWidth > e.clientWidth : e.scrollHeight > e.clientHeight)) return e;
  }
  return axis === "y" ? (document.scrollingElement as HTMLElement | null) : null;
}

type Drag = {
  id: string; el: HTMLElement; from: string | null; x: number; y: number; dx: number; dy: number;
  ghost: HTMLElement; line: HTMLElement; zone: HTMLElement | null; before: string | null; raf: number;
  sx: HTMLElement | null; sy: HTMLElement | null;
};

/**
 * Props to spread on an item that can be held. `spec`: its options (opened by a still hold or a right-click); `drag`:
 * false when this person can't move it (it still holds for options); `pill`: what the floating copy says, for rows
 * that don't make sense on their own (a table row); otherwise the item itself floats.
 */
export function useHoldDrag(o: { id: string; spec?: ItemSpec | null; drag?: boolean; pill?: string }): React.HTMLAttributes<HTMLElement> & Record<string, unknown> {
  const scope = useContext(ScopeCtx);
  const live = useRef(o);
  live.current = o;
  const st = useRef<{ phase: "idle" | "press" | "lifted" | "drag"; timer: number; x: number; y: number; el: HTMLElement | null; mouse: boolean; swallow: boolean; d: Drag | null; off: (() => void) | null }>(
    { phase: "idle", timer: 0, x: 0, y: 0, el: null, mouse: false, swallow: false, d: null, off: null },
  );
  useEffect(() => () => { window.clearTimeout(st.current.timer); st.current.off?.(); }, []);
  const canDrag = () => !!scope && live.current.drag !== false;

  const reset = () => {
    const s = st.current;
    window.clearTimeout(s.timer); s.timer = 0;
    s.el?.classList.remove("holding", "drag-lifted", "drag-src");
    document.body.classList.remove("wp-dragging");
    if (s.d) { cancelAnimationFrame(s.d.raf); s.d.ghost.remove(); s.d.line.remove(); s.d.zone?.classList.remove("drop-over"); s.d = null; }
    s.off?.(); s.off = null;
    s.phase = "idle";
  };

  const hit = (d: Drag) => {
    const g = scope!.group;
    let zone = zoneOf(document.elementFromPoint(d.x, d.y), g);
    if (!zone && d.sx) { // a finger in the page's margin, beside a board that scrolls sideways: the column at the board's edge
      const b = d.sx.getBoundingClientRect();
      zone = zoneOf(document.elementFromPoint(Math.max(b.left + 4, Math.min(d.x, b.right - 4)), Math.max(b.top + 4, Math.min(d.y, b.bottom - 4))), g);
      // in the gap between two columns (or past the last), the column it was over stays the one it lands in
      if (!zone && d.y >= b.top && d.y <= b.bottom) zone = d.zone;
    }
    if (zone !== d.zone) { d.zone?.classList.remove("drop-over"); zone?.classList.add("drop-over"); d.zone = zone; }
    d.before = null;
    d.line.style.display = "none";
    if (zone?.dataset.dropLine) {
      const rows = [...zone.querySelectorAll<HTMLElement>("[data-drag-id]")].filter((r) => r !== d.el && zoneOf(r, g) === zone);
      const next = rows.find((r) => { const b = r.getBoundingClientRect(); return d.y < b.top + b.height / 2; });
      d.before = next?.dataset.dragId ?? null;
      const ref = next ?? rows[rows.length - 1];
      const zr = zone.getBoundingClientRect();
      const rr = ref?.getBoundingClientRect();
      const top = next ? rr!.top - 1 : rr ? rr.bottom + 1 : zr.top + 6;
      Object.assign(d.line.style, { display: "block", top: `${top - 1}px`, left: `${(rr ?? zr).left + 4}px`, width: `${Math.max(40, (rr ?? zr).width - 8)}px` });
    }
  };
  const place = (d: Drag) => { d.ghost.style.transform = `translate(${d.x - d.dx}px, ${d.y - d.dy}px)`; hit(d); };

  const startDrag = () => {
    const s = st.current;
    if (!s.el || !scope) return;
    const el = s.el;
    const r = el.getBoundingClientRect();
    const ghost = document.createElement("div");
    ghost.className = "wp-dragghost";
    if (live.current.pill) {
      const p = document.createElement("span"); p.className = "wp-dragpill"; p.textContent = live.current.pill; ghost.appendChild(p);
    } else {
      const c = el.cloneNode(true) as HTMLElement;
      c.classList.remove("holding", "drag-lifted", "drag-src");
      c.style.width = `${r.width}px`; c.style.margin = "0";
      ghost.appendChild(c);
    }
    const line = document.createElement("div");
    line.className = "wp-dropline";
    document.body.append(ghost, line);
    const pill = !!live.current.pill;
    const d: Drag = {
      id: live.current.id, el, from: zoneOf(el, scope.group)?.dataset.dropZone ?? null, x: s.x, y: s.y,
      dx: pill ? -12 : s.x - r.left, dy: pill ? 18 : s.y - r.top, ghost, line, zone: null, before: null, raf: 0,
      sx: scroller(el, "x"), sy: scroller(el, "y"),
    };
    s.d = d; s.phase = "drag";
    el.classList.remove("drag-lifted", "holding");
    el.classList.add("drag-src");
    document.body.classList.add("wp-dragging");
    try { window.getSelection()?.removeAllRanges(); } catch { /* none */ }
    const tick = () => {
      let moved = false;
      if (d.sx) {
        const b = d.sx.getBoundingClientRect();
        const v = d.x < b.left + EDGE ? -Math.ceil((b.left + EDGE - d.x) / 4) : d.x > b.right - EDGE ? Math.ceil((d.x - (b.right - EDGE)) / 4) : 0;
        if (v) { d.sx.scrollLeft += v; moved = true; }
      }
      if (d.sy) {
        const doc = d.sy === document.scrollingElement;
        const top = doc ? 0 : d.sy.getBoundingClientRect().top, bottom = doc ? window.innerHeight : d.sy.getBoundingClientRect().bottom;
        const v = d.y < top + EDGE + 30 ? -Math.ceil((top + EDGE + 30 - d.y) / 5) : d.y > bottom - EDGE - 60 ? Math.ceil((d.y - (bottom - EDGE - 60)) / 5) : 0;
        if (v) { d.sy.scrollTop += v; moved = true; }
      }
      if (moved) hit(d);
      d.raf = requestAnimationFrame(tick);
    };
    place(d);
    d.raf = requestAnimationFrame(tick);
  };

  const finish = (cancelled: boolean) => {
    const s = st.current;
    if (s.phase === "drag" && s.d) {
      const d = s.d;
      const at = !cancelled && d.zone ? { zone: d.zone.dataset.dropZone!, before: d.before, from: d.from } : null;
      s.swallow = true;
      reset();
      if (at) scope?.onDrop(d.id, at);
      return;
    }
    if (s.phase === "lifted") {
      const spec = live.current.spec;
      const { x, y, el } = s;
      s.swallow = true;
      reset();
      // C-064: the held item comes along, so inside the app the glass menu opens beside it with the item lifted.
      if (!cancelled && spec) openItemMenu(spec, { x, y }, null, el);
      return;
    }
    reset();
  };

  // listeners for the rest of a gesture, on the window (a finger leaves the item while it drags)
  const listen = () => {
    const s = st.current;
    const move = (x: number, y: number) => {
      if (s.phase === "press") {
        if (s.mouse ? Math.hypot(x - s.x, y - s.y) > MOUSE_SLOP : false) { if (canDrag()) startDrag(); else { reset(); return; } }
        else if (!s.mouse && Math.hypot(x - s.x, y - s.y) > SLOP) { reset(); return; } // a scroll, not a hold
      } else if (s.phase === "lifted" && Math.hypot(x - s.x, y - s.y) > SLOP) {
        if (canDrag()) startDrag();
      }
      if (s.phase === "drag" && s.d) { s.d.x = x; s.d.y = y; place(s.d); }
    };
    const tmove = (e: TouchEvent) => { const t = e.touches[0]; if (!t) return; if (s.phase === "lifted" || s.phase === "drag") e.preventDefault(); move(t.clientX, t.clientY); };
    const tend = (e: TouchEvent) => { if (s.phase === "lifted" || s.phase === "drag") e.preventDefault(); finish(e.type === "touchcancel" && s.phase !== "drag"); };
    const pmove = (e: PointerEvent) => { if (s.mouse && e.pointerType === "mouse") move(e.clientX, e.clientY); };
    const pup = (e: PointerEvent) => { if (s.mouse && e.pointerType === "mouse") finish(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") finish(true); };
    const ctx = (e: Event) => { if (s.phase !== "idle") e.preventDefault(); };
    const sel = (e: Event) => { if (s.phase !== "idle") e.preventDefault(); };
    window.addEventListener("touchmove", tmove, { passive: false });
    window.addEventListener("touchend", tend, { passive: false });
    window.addEventListener("touchcancel", tend, { passive: false });
    window.addEventListener("pointermove", pmove);
    window.addEventListener("pointerup", pup);
    window.addEventListener("keydown", key);
    window.addEventListener("contextmenu", ctx, true);
    document.addEventListener("selectstart", sel);
    s.off = () => {
      window.removeEventListener("touchmove", tmove);
      window.removeEventListener("touchend", tend);
      window.removeEventListener("touchcancel", tend);
      window.removeEventListener("pointermove", pmove);
      window.removeEventListener("pointerup", pup);
      window.removeEventListener("keydown", key);
      window.removeEventListener("contextmenu", ctx, true);
      document.removeEventListener("selectstart", sel);
    };
  };

  return {
    "data-hold": "",
    "data-drag-id": o.id,
    draggable: false,
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      const inner = (e.target as HTMLElement).closest(INTERACTIVE);
      if (inner && inner !== e.currentTarget && e.currentTarget.contains(inner)) return; // a tick, a menu button, a field
      if (document.body.classList.contains("wp-dragging")) return;
      const s = st.current;
      reset();
      s.swallow = false;
      s.x = e.clientX; s.y = e.clientY; s.el = e.currentTarget; s.mouse = e.pointerType === "mouse";
      if (s.mouse && !canDrag()) return; // a computer's options are a right-click
      s.phase = "press";
      listen();
      if (s.mouse) { e.preventDefault(); return; } // no text selection when the mouse drags
      s.el.classList.add("holding");
      s.timer = window.setTimeout(() => {
        s.timer = 0;
        if (s.phase !== "press") return;
        s.phase = "lifted";
        s.el?.classList.remove("holding");
        s.el?.classList.add("drag-lifted");
        hapticHold();
      }, holdMs());
    },
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (st.current.phase !== "idle" && !st.current.mouse) return; // a phone's long press: the hold handles it
      reset();
      const spec = live.current.spec;
      if (spec) openItemMenu(spec, { x: e.clientX, y: e.clientY });
    },
    onClickCapture: (e: React.MouseEvent) => { if (st.current.swallow) { e.preventDefault(); e.stopPropagation(); st.current.swallow = false; } },
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      const spec = live.current.spec;
      if (spec && (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))) {
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        openItemMenu(spec, { x: r.left + 24, y: r.bottom - 8 });
      }
    },
  };
}

// ---------- a toast with buttons (Undo, Tell the client) ----------
export type ActToast = { text: string; acts?: { label: string; run: () => void }[] } | null;
export function useActToast(ms = 8000): [React.ReactNode, (t: ActToast) => void] {
  const [t, set] = useState<ActToast>(null);
  useEffect(() => { if (!t) return; const h = setTimeout(() => set(null), t.acts?.length ? ms : 3200); return () => clearTimeout(h); }, [t, ms]);
  const node = t ? createPortal(
    <div className="toast wp-acttoast" role="status">
      <span>{t.text}</span>
      {t.acts?.map((a) => <button key={a.label} type="button" className="btn sm ghost" onClick={() => { set(null); a.run(); }}>{a.label}</button>)}
    </div>, document.body) : null;
  return [node, set];
}

/** Where a dropped row lands in a list kept in order: the ids in their new order. */
export function reorder(ids: string[], id: string, before: string | null): string[] {
  const rest = ids.filter((x) => x !== id);
  const at = before ? rest.indexOf(before) : -1;
  return at < 0 ? [...rest, id] : [...rest.slice(0, at), id, ...rest.slice(at)];
}

/** An element that holds (and drags inside a DragScope). Its own onKeyDown and onClickCapture still run. */
export function Holdable({ as = "div", id, spec, drag, pill, children, ...rest }: { as?: "div" | "a" | "tr" | "li" | "button" | "section"; id: string; spec?: ItemSpec | null; drag?: boolean; pill?: string; children?: React.ReactNode } & Record<string, unknown>) {
  const h = useHoldDrag({ id, spec, drag, pill });
  const Tag = as as React.ElementType;
  const own = rest as { onKeyDown?: (e: React.KeyboardEvent<HTMLElement>) => void; onClickCapture?: (e: React.MouseEvent) => void };
  return (
    <Tag {...rest} {...h}
      onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => { (h.onKeyDown as (e: React.KeyboardEvent<HTMLElement>) => void)(e); if (!e.defaultPrevented) own.onKeyDown?.(e); }}
      onClickCapture={(e: React.MouseEvent) => { (h.onClickCapture as (e: React.MouseEvent) => void)(e); if (!e.isPropagationStopped()) own.onClickCapture?.(e); }}>
      {children}
    </Tag>
  );
}
