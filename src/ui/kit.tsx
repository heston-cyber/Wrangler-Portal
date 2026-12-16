// Small shared pieces: popover menus, dialogs, avatars, thumbnails, toasts.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon, type IconSize } from "./Icon";
import { createPortal } from "react-dom";
import { mediaUrl } from "../config";

// ---------- Menu: a button that opens a popover list ----------
type MenuCtx = { close: () => void };
const MenuContext = createContext<MenuCtx>({ close: () => {} });

export function Menu({ trigger, children, align = "start", side = "bottom", label, className }: {
  trigger: (props: { onClick: (e: React.MouseEvent) => void; "aria-expanded": boolean; "aria-haspopup": "menu"; ref: React.Ref<HTMLButtonElement> }) => React.ReactNode;
  children: React.ReactNode;
  align?: "start" | "end" | "center";
  side?: "bottom" | "top";
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const close = useCallback(() => setOpen(false), []);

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
      swallowNextClick();
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); btn.current?.focus(); } };
    const onScroll = () => setOpen(false);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onScroll);
    return () => { window.removeEventListener("pointerdown", onDown, true); window.removeEventListener("keydown", onKey, true); window.removeEventListener("resize", onScroll); };
  }, [open]);

  return (
    <>
      {trigger({ onClick: (e) => { e.stopPropagation(); e.preventDefault(); setPos(null); setOpen((o) => !o); }, "aria-expanded": open, "aria-haspopup": "menu", ref: btn })}
      {open && createPortal(
        <div ref={pop} className={`menu${className ? " " + className : ""}`} role="menu" aria-label={label} style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
          onClick={(e) => e.stopPropagation()}>
          <MenuContext.Provider value={{ close }}>{children}</MenuContext.Provider>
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
      onMouseEnter={() => sub.setOpen(null)} onMouseDown={(e) => e.preventDefault()}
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
    const onDown = (e: PointerEvent) => { if (!inMenu(e.target)) { swallowNextClick(); onClose(); } };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onClose(); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const menu = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".menu") ?? pop.current;
        const items = [...(menu?.querySelectorAll<HTMLButtonElement>(":scope > .mitem:not(:disabled), :scope > .msub > .mitem:not(:disabled)") ?? [])];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }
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
    <div ref={pop} className="menu" role="menu" aria-label={label} style={pos ?? { left: -9999, top: -9999 }} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      <MenuContext.Provider value={{ close: onClose }}><SubContext.Provider value={useSubState()}>{children}</SubContext.Provider></MenuContext.Provider>
    </div>,
    document.body,
  );
}

// ---------- MenuSub: an item that opens a submenu to its side (hover, click or →; ← or Esc closes it) ----------
type SubCtx = { open: string | null; setOpen: (id: string | null) => void };
const SubContext = createContext<SubCtx>({ open: null, setOpen: () => {} });
function useSubState(): SubCtx { const [open, setOpen] = useState<string | null>(null); return { open, setOpen }; }
let subSeq = 0;
export function MenuSub({ icon, label, children }: { icon?: React.ReactNode; label: React.ReactNode; children: React.ReactNode }) {
  const parent = useContext(SubContext);
  const id = useRef(`s${++subSeq}`).current;
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const open = parent.open === id;
  const inner = useSubState();
  useLayoutEffect(() => {
    if (!open || !btn.current || !pop.current) { setPos(null); return; }
    const r = btn.current.getBoundingClientRect(), p = pop.current.getBoundingClientRect();
    let left = r.right + 4;
    if (left + p.width > window.innerWidth - 8) left = Math.max(8, r.left - p.width - 4);
    const top = Math.max(8, Math.min(r.top - 6, window.innerHeight - p.height - 8));
    setPos({ left, top });
  }, [open]);
  const show = (focusFirst = false) => { parent.setOpen(id); if (focusFirst) setTimeout(() => pop.current?.querySelector<HTMLButtonElement>(".mitem:not(:disabled)")?.focus(), 0); };
  return (
    <div className="msub" onMouseEnter={() => show()}>
      <button ref={btn} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open} className={`mitem${open ? " open" : ""}`}
        onClick={() => show(true)} onKeyDown={(e) => { if (e.key === "ArrowRight") { e.preventDefault(); show(true); } }}>
        {icon}<span>{label}</span><span className="msub-arrow" aria-hidden>›</span>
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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); dismiss(); } };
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
      const need = b.scrollHeight, room = window.innerHeight - 16;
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
    const onDown = (e: PointerEvent) => { if (!pop.current?.contains(e.target as Node)) { swallowNextClick(); setAt(null); } };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setAt(null); };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => { window.removeEventListener("pointerdown", onDown, true); window.removeEventListener("keydown", onKey, true); window.removeEventListener("resize", close); window.removeEventListener("scroll", close, true); };
  }, [at, close]);
  const open = (e: React.MouseEvent, items: React.ReactNode, label?: string) => { e.preventDefault(); e.stopPropagation(); setPos(null); setAt({ x: e.clientX, y: e.clientY, items, label }); };
  const node = at ? createPortal(
    <div ref={pop} className="menu" role="menu" aria-label={at.label} style={{ position: "fixed", zIndex: 1000, ...(pos ?? { left: -9999, top: -9999 }) }} onClick={(e) => e.stopPropagation()}>
      <MenuContext.Provider value={{ close }}>{at.items}</MenuContext.Provider>
    </div>, document.body) : null;
  return [open, node];
}
