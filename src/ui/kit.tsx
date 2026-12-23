// Small shared pieces: popover menus, dialogs, avatars, thumbnails, toasts.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, type IconSize } from "./Icon";
import { createPortal } from "react-dom";
import { mediaUrl } from "../config";
import { hapticSelect } from "../lib/haptic";
import { appBars, appBottom, appMenu, inDesktopApp } from "../lib/inApp";
import { followPointer, menuPinned, onItsWay, swallowPress } from "./deskMenus";

// ---------- Menu: a button that opens a popover list ----------
type MenuCtx = { close: () => void };
const MenuContext = createContext<MenuCtx>({ close: () => {} });
/** C-092: a date or time picker is open on top. Escape and a press outside are its own then: they close it, not what's under it. */
export const pickerOpen = () => !!document.querySelector(".pick-pop");
/** For a field inside a menu that finishes the job itself (a link typed and added). */
export const useMenuClose = () => useContext(MenuContext).close;

export function Menu({ trigger, children, align = "start", side = "bottom", label, className }: {
  trigger: (props: { onClick: (e: React.MouseEvent) => void; onMouseEnter?: () => void; onMouseLeave?: () => void; "aria-expanded": boolean; "aria-haspopup": "menu"; ref: React.Ref<HTMLButtonElement> }) => React.ReactNode;
  children: React.ReactNode;
  align?: "start" | "end" | "center";
  side?: "bottom" | "top";
  label?: string;
  className?: string;
}) {
  // C-094: "hover" only in the Mac app: open while the pointer is over the button or the menu; a click makes it "stay".
  const desk = inDesktopApp();
  const [how, setHow] = useState<"" | "hover" | "stay">("");
  const open = how !== "";
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const close = useCallback(() => setHow(""), []);
  const timer = useRef(0);
  const soon = (f: () => void, ms: number) => { window.clearTimeout(timer.current); timer.current = window.setTimeout(f, ms); };
  useEffect(() => { if (desk) followPointer(); return () => window.clearTimeout(timer.current); }, [desk]);
  const enter = () => { window.clearTimeout(timer.current); if (!open) soon(() => { if (!menuPinned()) { setPos(null); setHow((h) => h || "hover"); } }, 140); };
  const leave = () => { window.clearTimeout(timer.current); if (open) soon(() => setHow((h) => (h === "hover" ? "" : h)), 260); };
  const sub = useSubState();
  const closeSub = sub.setOpen;
  useEffect(() => { if (!open) closeSub(null); }, [open, closeSub]);

  useLayoutEffect(() => {
    if (!open || !btn.current || !pop.current) return;
    const place = () => {
      if (!btn.current || !pop.current) return;
      const r = btn.current.getBoundingClientRect();
      // offsetWidth/Height: the menu's own size, not mid-animation (a scale-in measured small and let it run to 3px from the edge)
      const p = { width: pop.current.offsetWidth, height: pop.current.offsetHeight };
      let left = align === "end" ? r.right - p.width : align === "center" ? r.left + r.width / 2 - p.width / 2 : r.left;
      left = Math.max(8, Math.min(left, window.innerWidth - p.width - 8));
      let top = side === "top" ? r.top - p.height - 6 : r.bottom + 6;
      if (top + p.height > window.innerHeight - 8) top = Math.max(8, r.top - p.height - 6);
      if (top < 8) top = r.bottom + 6;
      setPos((cur) => (cur && cur.left === left && cur.top === top ? cur : { left, top }));
    };
    place();
    // R4 (Dec 14): placed again when the menu changes size (a submenu or a choice that changes its rows)
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    ro?.observe(pop.current);
    return () => ro?.disconnect();
  }, [open, align, side]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (pop.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node)) return;
      if (pickerOpen() || (e.target as HTMLElement).closest?.(".msub-pop")) return; // a picker or a submenu of this menu
      if (how === "stay") { if (desk) swallowPress(e); else swallowNextClick(); } // one that was only hovered is on its way out already
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pickerOpen()) { e.stopPropagation(); close(); btn.current?.focus(); return; }
      if (desk && how === "stay" && !pickerOpen() && !(e.target as HTMLElement).closest?.("input, textarea, select")) stepRows(e, pop.current);
    };
    const onScroll = () => close();
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onScroll);
    return () => { window.removeEventListener("pointerdown", onDown, true); window.removeEventListener("keydown", onKey, true); window.removeEventListener("resize", onScroll); };
  }, [open, how, desk, close]);

  return (
    <>
      {trigger({ onClick: (e) => { e.stopPropagation(); e.preventDefault(); window.clearTimeout(timer.current); if (!open) setPos(null); setHow(how === "stay" ? "" : "stay"); }, ...(desk ? { onMouseEnter: enter, onMouseLeave: leave } : {}), "aria-expanded": open, "aria-haspopup": "menu", ref: btn })}
      {open && createPortal(
        <div ref={pop} className={`menu${className ? " " + className : ""}`} role="menu" aria-label={label} style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
          data-pinned={how === "stay" || undefined} {...(desk ? { onMouseEnter: () => window.clearTimeout(timer.current), onMouseLeave: leave, onPointerDown: () => setHow("stay") } : {})}
          onClick={(e) => e.stopPropagation()}>
          <MenuContext.Provider value={{ close }}><SubContext.Provider value={sub}>{children}</SubContext.Provider></MenuContext.Provider>
        </div>,
        document.body,
      )}
    </>
  );
}

export function MenuItem({ icon, children, onSelect, kbd, checked, danger, disabled, keepOpen }: {
  icon?: React.ReactNode; children: React.ReactNode; onSelect?: () => void; kbd?: string; checked?: boolean; danger?: boolean; disabled?: boolean; keepOpen?: boolean;
}) {
  const { close } = useContext(MenuContext);
  const sub = useContext(SubContext);
  return (
    <button type="button" role="menuitem" className={`mitem${danger ? " danger" : ""}`} disabled={disabled}
      onMouseEnter={() => sub.want(null)} onMouseDown={(e) => e.preventDefault()}
      onClick={() => { if (!keepOpen) close(); onSelect?.(); }}>
      {icon}
      <span>{children}</span>
      {kbd && <span className="kbd">{kbd}</span>}
      {checked !== undefined && <span className="tick" aria-hidden>{checked ? <Icon name="check" size={14} style={{ color: "currentColor" }} /> : null}</span>}
    </button>
  );
}
export const MenuSep = () => <div className="sep" role="separator" />;

// ---------- ContextMenu: the same menu, opened at the pointer (right-click) or under a ⋯ button ----------
/** Up and down through a menu's rows. */
function stepRows(e: KeyboardEvent, root: HTMLElement | null) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const menu = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".menu") ?? root;
  const items = [...(menu?.querySelectorAll<HTMLButtonElement>(":scope > .mitem:not(:disabled), :scope > .msub > .mitem:not(:disabled), :scope > span > .mitem:not(:disabled)") ?? [])];
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  items[i < 0 ? (e.key === "ArrowDown" ? 0 : items.length - 1) : (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
}
/** Heston (Nov 17, 10:47): a tap outside an open menu only closes it. The tap's click (and its link or button) is
 *  swallowed, so nothing under the menu is opened by the same tap; the next tap works as usual. */
export function swallowNextClick() {
  const stop = (e: Event) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); done(); };
  const done = () => { window.removeEventListener("click", stop, true); window.clearTimeout(timer); };
  const timer = window.setTimeout(done, 800);
  window.addEventListener("click", stop, true);
}

export function ContextMenu({ at, onClose, children, label }: { at: { x: number; y: number }; onClose: () => void; children: React.ReactNode; label?: string }) {
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (!pop.current) return;
    const p = pop.current.getBoundingClientRect();
    const left = Math.max(8, Math.min(at.x, window.innerWidth - p.width - 8));
    const top = at.y + p.height > window.innerHeight - 8 ? Math.max(8, at.y - p.height) : at.y;
    setPos({ left, top });
    pop.current.querySelector<HTMLButtonElement>(".mitem:not(:disabled)")?.focus();
  }, [at.x, at.y]);
  useEffect(() => {
    const inMenu = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.(".menu"); // this menu or one of its submenus
    const onDown = (e: PointerEvent) => { if (!inMenu(e.target) && !pickerOpen()) { if (inDesktopApp()) swallowPress(e); else swallowNextClick(); onClose(); } };
    const onKey = (e: KeyboardEvent) => {
      if (pickerOpen()) return;
      if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
      stepRows(e, pop.current);
    };
    const onCtx = (e: MouseEvent) => { if (!inMenu(e.target)) onClose(); };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("contextmenu", onCtx, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("scroll", onClose, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true); window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("contextmenu", onCtx, true); window.removeEventListener("resize", onClose); window.removeEventListener("scroll", onClose, true);
    };
  }, [onClose]);
  return createPortal(
    <div ref={pop} className="menu" data-pinned role="menu" aria-label={label} style={pos ?? { left: -9999, top: -9999 }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      <MenuContext.Provider value={{ close: onClose }}><SubContext.Provider value={useSubState()}>{children}</SubContext.Provider></MenuContext.Provider>
    </div>,
    document.body,
  );
}

// ---------- GlassMenu: Apple's press-and-hold menu, for pages inside the iPhone app (Dec 19, C-026 + C-017) ----------
/** Heston (Dec 19): "the popup menu style (Apple glass ui) that pops up locally to where you hold press on something".
 *  Opens right beside the held item (below it, or above when there's no room), never from the bottom. The rest of the
 *  page blurs and dims a little while the held item stays sharp and lifted. If the finger is still down (it opened from
 *  a hold) it can slide onto a row, which taps, and let go to pick it. Rows are the kit's MenuItem / MenuSep. */
export function GlassMenu({ anchor, held, drag, onClose, label, children }: {
  anchor: { x: number; y: number } | DOMRect; held?: HTMLElement | null; drag?: boolean; onClose: () => void; label?: string; children: React.ReactNode;
}) {
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean; max?: number } | null>(null);
  const r = "width" in anchor ? anchor : new DOMRect(anchor.x, anchor.y, 0, 0);
  const rect = held?.getBoundingClientRect() ?? r;
  const sub = useSubState();
  useLayoutEffect(() => {
    if (!pop.current) return;
    // C-064: the menu's own size, not its box on screen: it opens with a grow animation (scale .86 at the start), and
    // measuring that smaller box placed it as if it were 14% shorter, so it grew over the item and off the bottom.
    const el = pop.current, p = { width: el.offsetWidth || el.getBoundingClientRect().width, height: el.offsetHeight || el.getBoundingClientRect().height };
    const W = window.innerWidth, H = window.innerHeight, gap = 10, edge = 12;
    // C-064 (Heston, Dec 19: "The menu is too large, it's getting cut off"): the app's own tab bar floats over the bottom
    // of the page, so that strip doesn't count as room (lib/inApp appInsets).
    const low = H - appBottom(safeBottom()) - edge, high = edge;
    // Below the item when it fits, else above when that fits; when neither does, the roomier side, scrolling inside.
    // Never over the item.
    const roomBelow = low - (rect.bottom + gap), roomAbove = rect.top - gap - high;
    const below = p.height <= roomBelow || (p.height > roomAbove && roomBelow >= roomAbove);
    const room = Math.max(120, below ? roomBelow : roomAbove);
    const h = Math.min(p.height, room);
    const top = below ? Math.max(high, Math.min(rect.bottom + gap, low - h)) : Math.max(high, rect.top - gap - h);
    // Line up with the item's nearer edge (left half of the screen: its left edge; right half: its right edge).
    const left = rect.left + rect.width / 2 <= W / 2 ? rect.left : rect.right - p.width;
    setPos({ left: Math.max(8, Math.min(left, W - p.width - 8)), top, below, max: p.height > room ? room : undefined });
  }, [rect.left, rect.top, rect.width, rect.height]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    held?.classList.add("gm-held");
    const inMenu = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.(".menu");
    const onDown = (e: PointerEvent) => { if (!inMenu(e.target)) { e.preventDefault(); swallowNextClick(); onClose(); } };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = [...(pop.current?.querySelectorAll<HTMLButtonElement>(".mitem:not(:disabled)") ?? [])];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    // C-064 (Heston: "for some reason able to scroll down the page still"): the page stays still while the menu is open;
    // only a menu taller than its room scrolls, inside itself.
    const inGm = (t: EventTarget | null) => (t as HTMLElement | null)?.closest?.<HTMLElement>(".menu.gm") ?? null;
    const noTouchScroll = (e: TouchEvent) => { const m = inGm(e.target); if (!m || m.scrollHeight <= m.clientHeight) e.preventDefault(); };
    const noWheel = (e: WheelEvent) => { const m = inGm(e.target); if (!m || m.scrollHeight <= m.clientHeight) e.preventDefault(); };
    const root = document.documentElement, body = document.body, was = [root.style.overflow, body.style.overflow];
    root.style.overflow = "hidden"; body.style.overflow = "hidden";
    appMenu(true); // the app hides its tab bar while the menu is open (paired with appMenu(false) below)
    // Moving to another page closes the menu (and so tells the app it closed).
    window.addEventListener("wr:navigate", onClose);
    window.addEventListener("popstate", onClose);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("touchmove", noTouchScroll, { capture: true, passive: false });
    window.addEventListener("wheel", noWheel, { capture: true, passive: false });
    return () => {
      held?.classList.remove("gm-held");
      root.style.overflow = was[0]; body.style.overflow = was[1];
      appMenu(false);
      window.removeEventListener("wr:navigate", onClose); window.removeEventListener("popstate", onClose);
      window.removeEventListener("pointerdown", onDown, true); window.removeEventListener("keydown", onKey, true); window.removeEventListener("resize", onClose);
      window.removeEventListener("touchmove", noTouchScroll, true); window.removeEventListener("wheel", noWheel, true);
    };
  }, [onClose, held]);
  // Hold, slide, release: the finger that opened the menu picks a row by lifting on it.
  useEffect(() => {
    if (!drag) return;
    let over: HTMLButtonElement | null = null;
    const rowAt = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLButtonElement>(".gm .mitem:not(:disabled)") ?? null;
    const mark = (b: HTMLButtonElement | null) => {
      if (b === over) return;
      over?.classList.remove("hot"); over = b; over?.classList.add("hot");
      if (b) hapticSelect();
    };
    // Touch events carry on even when the browser takes the pointer for itself (pointercancel), so the finger is
    // followed with both; whichever reports the lift first picks.
    const at = (x: number, y: number) => mark(rowAt(x, y));
    // Only a row the finger slid onto is picked: letting go where the hold started leaves the menu open for a tap.
    const lift = (x: number, y: number) => { const b = over && rowAt(x, y) === over ? over : null; stop(); if (b) b.click(); };
    const move = (e: PointerEvent) => at(e.clientX, e.clientY);
    const up = (e: PointerEvent) => lift(e.clientX, e.clientY);
    const tmove = (e: TouchEvent) => { e.preventDefault(); const t = e.touches[0]; if (t) at(t.clientX, t.clientY); }; // the page doesn't scroll under a sliding finger
    const tend = (e: TouchEvent) => { const t = e.changedTouches[0]; if (t) lift(t.clientX, t.clientY); else stop(); };
    const stop = () => {
      over?.classList.remove("hot");
      window.removeEventListener("pointermove", move, true); window.removeEventListener("pointerup", up, true);
      window.removeEventListener("touchmove", tmove, true); window.removeEventListener("touchend", tend, true); window.removeEventListener("touchcancel", stop, true);
    };
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("touchmove", tmove, { capture: true, passive: false });
    window.addEventListener("touchend", tend, true);
    window.addEventListener("touchcancel", stop, true);
    return stop;
  }, [drag]);
  // The veil blurs everything except the held item (a cut-out the size of the item, a little larger as it lifts).
  const W = typeof window !== "undefined" ? window.innerWidth : 0, H = typeof window !== "undefined" ? window.innerHeight : 0;
  const radius = held ? Math.min(parseFloat(getComputedStyle(held).borderTopLeftRadius) || 0, rect.width / 2, rect.height / 2) : 0;
  const clip = held ? `path(evenodd, "M0 0H${W}V${H}H0Z ${roundRect(rect.left - 2, rect.top - 2, rect.width + 4, rect.height + 4, radius + 2)}")` : undefined;
  return createPortal(
    <>
      <div className="gm-veil" aria-hidden style={clip ? { clipPath: clip, WebkitClipPath: clip } : undefined} />
      {held && <div className="gm-lift" aria-hidden style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height, borderRadius: radius }} />}
      <div ref={pop} className={`menu gm${pos ? (pos.below ? " from-top" : " from-bottom") : ""}`} role="menu" aria-label={label}
        style={pos ? { left: pos.left, top: pos.top, ...(pos.max ? { maxHeight: pos.max, overflowY: "auto" as const } : {}) } : { left: -9999, top: -9999 }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
        <MenuContext.Provider value={{ close: onClose }}><SubContext.Provider value={sub}>{children}</SubContext.Provider></MenuContext.Provider>
      </div>
    </>,
    document.body,
  );
}

/** The phone's home-bar area at the bottom (env(safe-area-inset-bottom)), in px; 0 where there is none. */
function safeBottom(): number {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;left:0;bottom:0;width:0;height:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none";
  document.body.appendChild(probe);
  const h = probe.getBoundingClientRect().height;
  probe.remove();
  return Number.isFinite(h) ? h : 0;
}

/** An SVG path for a rounded rectangle (the held item's cut-out in the glass menu's veil). */
export function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  const q = Math.max(0, Math.min(r, w / 2, h / 2));
  return `M${x + q} ${y}H${x + w - q}A${q} ${q} 0 0 1 ${x + w} ${y + q}V${y + h - q}A${q} ${q} 0 0 1 ${x + w - q} ${y + h}H${x + q}A${q} ${q} 0 0 1 ${x} ${y + h - q}V${y + q}A${q} ${q} 0 0 1 ${x + q} ${y}Z`;
}

// ---------- MenuSub: an item that opens a submenu to its side (hover, click or →; ← or Esc closes it) ----------
/** `want`: the pointer came to a row, so its submenu opens, or (null) the open one goes. */
type SubCtx = { open: string | null; setOpen: (id: string | null) => void; want: (id: string | null) => void; pop: { current: HTMLElement | null } };
const SubContext = createContext<SubCtx>({ open: null, setOpen: () => {}, want: () => {}, pop: { current: null } });
function useSubState(): SubCtx {
  const [open, set] = useState<string | null>(null);
  const timer = useRef(0), pop = useRef<HTMLElement | null>(null);
  const setOpen = useCallback((id: string | null) => { window.clearTimeout(timer.current); set(id); }, []);
  // C-094: in the Mac app rows crossed on the way to an open side menu don't take it away.
  const want = useCallback((id: string | null) => {
    window.clearTimeout(timer.current);
    if (!inDesktopApp()) { set(id); return; }
    timer.current = window.setTimeout(() => set(id), onItsWay(pop.current) ? 320 : 90);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { open, setOpen, want, pop };
}
let subSeq = 0;
/** C-094: rows that belong together. In the Mac app they sit behind one row with a side menu (`value`: what's picked now);
 *  everywhere else they stay where they were, under `heading` when there is one. Every group is listed in docs/MAC-MENUS.md. */
export function MenuGroup({ icon, label, value, heading, children }: { icon?: React.ReactNode; label: string; value?: React.ReactNode; heading?: string; children: React.ReactNode }) {
  if (inDesktopApp()) return <MenuSub icon={icon} label={label} value={value}>{children}</MenuSub>;
  return <>{heading && <MenuLabel>{heading}</MenuLabel>}{children}</>;
}
export function MenuSub({ icon, label, value, children }: { icon?: React.ReactNode; label: React.ReactNode; value?: React.ReactNode; children: React.ReactNode }) {
  const parent = useContext(SubContext);
  const id = useRef(`s${++subSeq}`).current;
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const open = parent.open === id;
  const inner = useSubState();
  useLayoutEffect(() => {
    if (!open || !btn.current || !pop.current) { setPos(null); return; }
    parent.pop.current = pop.current;
    const r = btn.current.getBoundingClientRect(), p = { width: pop.current.offsetWidth, height: pop.current.offsetHeight }; // its own size, not mid-animation
    let left = r.right + 4;
    if (left + p.width > window.innerWidth - 8) left = Math.max(8, r.left - p.width - 4);
    const top = Math.max(8, Math.min(r.top - 6, window.innerHeight - p.height - 8));
    setPos({ left, top });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const show = (focusFirst = false) => { parent.setOpen(id); if (focusFirst) setTimeout(() => pop.current?.querySelector<HTMLButtonElement>(".mitem:not(:disabled)")?.focus(), 0); };
  return (
    <div className="msub" onMouseEnter={() => parent.want(id)}>
      <button ref={btn} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open} className={`mitem${open ? " open" : ""}`}
        onClick={() => show(true)} onKeyDown={(e) => { if (e.key === "ArrowRight") { e.preventDefault(); show(true); } }}>
        {icon}<span>{label}</span>{value != null && value !== "" && <span className="msub-now">{value}</span>}<span className="msub-arrow" aria-hidden>›</span>
      </button>
      {open && createPortal(
        <div ref={pop} className="menu msub-pop" role="menu" style={pos ?? { left: -9999, top: -9999 }} onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "Escape") { e.preventDefault(); e.stopPropagation(); parent.setOpen(null); btn.current?.focus(); } }}>
          <SubContext.Provider value={inner}>{children}</SubContext.Provider>
        </div>,
        document.body,
      )}
    </div>
  );
}
export const MenuLabel = ({ children }: { children: React.ReactNode }) => <div className="mlabel">{children}</div>;

// ---------- Modal ----------
// Phase 5f: on a phone a dialog is a glass sheet at the bottom (portal.css); its content scrolls inside .dbody (so the
// glass's rim stays put), and a sheet that would fill the screen fills it (data-full: radius 0, ink 92 %, D167).
const OPEN: object[] = []; // the dialogs open now, the newest last
export function Modal({ onClose, children, label, width, slideOut }: { onClose: () => void; children: React.ReactNode; label: string; width?: number; slideOut?: boolean }) {
  // D174: on a phone the options sheet slides back down when it's dismissed (Escape, a tap outside) instead of vanishing;
  // `onClose` runs when the slide ends. A pick inside the sheet still closes it at once (the parent unmounts it).
  const [closing, setClosing] = useState(false);
  const timer = useRef<number>(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const dismiss = useCallback(() => {
    if (!slideOut || window.innerWidth > 820 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { onClose(); return; }
    if (timer.current) return;
    setClosing(true);
    timer.current = window.setTimeout(onClose, 170);
  }, [slideOut, onClose]);
  const me = useRef({});
  useEffect(() => { const m = me.current; OPEN.push(m); return () => { OPEN.splice(OPEN.indexOf(m), 1); }; }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && OPEN.at(-1) === me.current && !document.querySelector(".menu")) { e.stopImmediatePropagation(); dismiss(); } }; // only the one on top, and a menu or picker open in it closes first
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dismiss]);
  const dialog = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const d = dialog.current, b = body.current;
    if (!d || !b) return;
    const fit = () => {
      if (window.innerWidth > 820) { delete d.dataset.full; return; }
      const need = b.scrollHeight, room = window.innerHeight - 16 - appBars();
      // a little slack either way, so a sheet right at the edge doesn't flip back and forth
      if (need > room) d.dataset.full = "1"; else if (need < room - 48) delete d.dataset.full;
    };
    fit();
    // the body's own box stops growing at the sheet's height, so watch what's in it (and what's added later)
    const ro = new ResizeObserver(fit);
    const watch = () => { ro.disconnect(); ro.observe(b); for (const c of Array.from(b.children)) ro.observe(c); fit(); };
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(b, { childList: true });
    window.addEventListener("resize", fit);
    return () => { ro.disconnect(); mo.disconnect(); window.removeEventListener("resize", fit); };
  }, []);
  return createPortal(
    <div className="backdrop" data-closing={closing || undefined} onPointerDown={(e) => { if (e.target === e.currentTarget) { swallowNextClick(); dismiss(); } }}>
      <div ref={dialog} className="dialog" role="dialog" aria-modal="true" aria-label={label} style={width ? { width: `min(${width}px, 100%)` } : undefined}>
        <span className="dgrab" aria-hidden />
        <div ref={body} className="dbody">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

// ---------- Confirm: the app's own "are you sure?" (Oct 27) ----------
// Used instead of the browser's confirm(), which a browser lets you switch off ("prevent this page from creating
// additional dialogs"); after that every confirm() silently says no (or yes), and the question is gone for good.
type Ask = { title: string; body?: string; yes?: string; no?: string; danger?: boolean };
export function useConfirm(): [(a: Ask) => Promise<boolean>, React.ReactNode] {
  const [q, setQ] = useState<(Ask & { done: (ok: boolean) => void }) | null>(null);
  const ask = useCallback((a: Ask) => new Promise<boolean>((resolve) => setQ({ ...a, done: (ok) => { setQ(null); resolve(ok); } })), []);
  const node = q ? (
    <Modal onClose={() => q.done(false)} label={q.title} width={420}>
      <div style={{ display: "grid", gap: 14 }}>
        <h2 className="headline">{q.title}</h2>
        {q.body && <p className="secondary" style={{ margin: 0 }}>{q.body}</p>}
        <div className="dfoot">
          <button className="btn ghost" onClick={() => q.done(false)}>{q.no ?? "Cancel"}</button>
          <button className={`btn ${q.danger === false ? "primary" : "danger"}`} autoFocus onClick={() => q.done(true)}>{q.yes ?? "Delete"}</button>
        </div>
      </div>
    </Modal>
  ) : null;
  return [ask, node];
}

// ---------- Avatar ----------
export function Avatar({ name, size }: { name: string | null | undefined; size?: "lg" }) {
  const n = (name || "?").trim();
  return <span className={`avatar${size === "lg" ? " lg" : ""}`} aria-hidden>{n[0]?.toUpperCase() ?? "?"}</span>;
}

// ---------- Thumbnail from Bunny ----------
// src (R3): the server's thumbnail URL, which knows where each version lives; guid is the older way (Bunny Stream only).
export function Thumb({ guid, src, className = "thumb", alt = "" }: { guid?: string | null; src?: string | null; className?: string; alt?: string }) {
  const url = src !== undefined ? src : guid ? mediaUrl(guid, "thumbnail.jpg") : null;
  const [badUrl, setBadUrl] = useState<string | null>(null);
  if (!url || badUrl === url) return <span className={`${className} ph`} aria-hidden><Icon name="video" size={14} /></span>;
  return <img className={className} src={url} alt={alt} loading="lazy" onError={() => setBadUrl(url)} />;
}

// ---------- Toast ----------
export function useToast() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(null), 3200); return () => clearTimeout(t); }, [msg]);
  const node = msg ? createPortal(<div className="toast" role="status">{msg}</div>, document.body) : null;
  return [node, setMsg] as const;
}

// ---------- Viewport ----------
export function useIsNarrow(px = 820) {
  const [n, setN] = useState(() => window.innerWidth <= px);
  useEffect(() => { const on = () => setN(window.innerWidth <= px); window.addEventListener("resize", on); return () => window.removeEventListener("resize", on); }, [px]);
  return n;
}

// ---------- Spinner (for anything still uploading, converting or importing) ----------
export function Spinner({ size = 14 }: { size?: IconSize }) {
  return <Icon name="loader" size={size} className="spin" />;
}

/** Nov 2: a right-click menu. `open(e, items)` from an onContextMenu handler; render `node` once. Closes on a click
 *  elsewhere, Escape, scroll or resize. Items use MenuItem, as in Menu. */
export function useContextMenu(): [(e: React.MouseEvent, items: React.ReactNode, label?: string) => void, React.ReactNode] {
  const [at, setAt] = useState<{ x: number; y: number; items: React.ReactNode; label?: string } | null>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const close = useCallback(() => setAt(null), []);
  useLayoutEffect(() => {
    if (!at || !pop.current) return;
    const p = pop.current.getBoundingClientRect();
    setPos({ left: Math.max(8, Math.min(at.x, window.innerWidth - p.width - 8)), top: Math.max(8, Math.min(at.y, window.innerHeight - p.height - 8)) });
  }, [at]);
  useEffect(() => {
    if (!at) return;
    const onDown = (e: PointerEvent) => { if (!pop.current?.contains(e.target as Node)) { if (inDesktopApp()) swallowPress(e); else swallowNextClick(); setAt(null); } };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setAt(null); };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => { window.removeEventListener("pointerdown", onDown, true); window.removeEventListener("keydown", onKey, true); window.removeEventListener("resize", close); window.removeEventListener("scroll", close, true); };
  }, [at, close]);
  const open = (e: React.MouseEvent, items: React.ReactNode, label?: string) => { e.preventDefault(); e.stopPropagation(); setPos(null); setAt({ x: e.clientX, y: e.clientY, items, label }); };
  const node = at ? createPortal(
    <div ref={pop} className="menu" data-pinned role="menu" aria-label={at.label} style={{ position: "fixed", zIndex: 1000, ...(pos ?? { left: -9999, top: -9999 }) }} onClick={(e) => e.stopPropagation()}>
      <MenuContext.Provider value={{ close }}>{at.items}</MenuContext.Provider>
    </div>, document.body) : null;
  return [open, node];
}
