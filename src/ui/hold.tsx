// Hold for options (D170, Heston, Nov 11: "On mobile need to be able to hold on items for options like delete, multi
// select and share options"; "Every list in the portal", built from existing parts, the same menu on a right-click).
//
// - Holding an item on a phone (about half a second, without moving) or right-clicking it on a computer opens its
//   options: on a phone a glass sheet with the item's name, on a computer a glass menu at the pointer. Starting to
//   scroll cancels the hold; the browser's own link menu doesn't open on these rows.
// - The options: Open, Share (the phone's share sheet; on a computer the link is copied), Copy link, any link the item
//   has for a client or vendor, Select (when its list can select several), then the item's own actions, only those
//   the portal already allows for it in its state (D171). Anything that can't be undone asks first.
// - Select several: a list wrapped in <SelectList> shows checkboxes and a glass bar at the bottom with the count and the
//   actions every selected item has (bulk). Each item goes through its own action, so its own checks; the bar says what
//   couldn't be done.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "./Icon";
import { hapticHold } from "../lib/haptic";
import { createPortal } from "react-dom";
import { navigate } from "../lib/router";
import { linkProps } from "../lib/router";
import { ContextMenu, GlassMenu, MenuItem, MenuSep, MenuSub, Modal, useIsNarrow } from "./kit";
import { inDesktopApp, holdMs, inIphoneApp } from "../lib/inApp";
import { errText } from "../lib/errText";

export type ItemAction = {
  /** the same key on every item that has this action: select-several offers it when every selected item has it */
  key: string;
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  /** C-094: in the Mac app's long right-click menus, rows with the same group sit behind one row with a side menu */
  group?: string;
  /** asks first (single item); bulk asks with the count */
  confirm?: { title: string; body?: string; yes: string };
  run: (values?: Record<string, string>) => unknown;
  /** offered in select-several mode, with its label for many ("Delete", "Hide") */
  bulk?: string;
  /** a short line shown after it ran ("Deleted") */
  done?: string;
  /** D177: a line for many, given how many went through ("Added 3 follow-ups.") */
  doneMany?: (ok: number) => string;
  /** D177: asks a few things once first (a small dialog), then runs for each item with what was typed */
  form?: ActionForm;
};

/** D177: the questions an action asks before it runs (once, however many items are selected). */
export type ActionForm = {
  title: (n: number) => string;
  fields: { key: string; label: string; type?: "text" | "date" | "choice"; optional?: boolean; placeholder?: string; options?: { value: string; label: string }[]; value?: string }[];
  yes: (n: number) => string;
};

export type ItemSpec = {
  id: string;
  title: string;
  /** the portal page it opens (also what Share and Copy link use) */
  href?: string;
  /** D177: a page only the owner can open (a client's record): no Share and no Copy link */
  noShare?: boolean;
  /** links for someone outside (a client's review link, a vendor's briefing link) */
  share?: { label: string; url: string }[];
  actions?: ItemAction[];
  /** a list with its own select-several (the Review videos) starts it here instead of <SelectList> */
  select?: () => void;
};

// ---------- the one open menu (a tiny store: rows open it, the host shows it) ----------
/** el: the held item (the glass menu opens beside it); drag: the finger that held it is still down (slide to pick). */
type Open = { spec: ItemSpec; at: { x: number; y: number }; list: ListCtx | null; el?: HTMLElement | null; drag?: boolean };
let current: Open | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export function openItemMenu(spec: ItemSpec, at: { x: number; y: number }, list: ListCtx | null = null, el?: HTMLElement | null, drag?: boolean) { current = { spec, at, list, el, drag }; emit(); }
const closeItemMenu = () => { current = null; emit(); };
const useOpen = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => current);

// ---------- holding ----------
// C-065 (Heston, Dec 19: "use Apple's standard for pressure and time"; "I was having to press too hard and long"): every
// hold in the portal opens after Apple's press-and-hold time (holdMs(): the app's value inside the app, else 500 ms), with
// no pressure needed, and a finger may drift as far as Apple allows (10 pt) before it counts as a scroll. The item
// shrinks a little from the moment it's pressed (portal.css [data-hold].holding), then lifts with its menu.
export const SLOP = 10; // px a finger may drift before it counts as scrolling

/** C-065: a finger's hold is followed by its touch events as well as its pointer events. A phone may hand the pointer to
 *  itself (pointercancel) while the finger is still down and still; only the finger moving or lifting ends the hold. */
export function followTouch(x0: number, y0: number, end: () => void): () => void {
  const move = (e: TouchEvent) => { const t = e.touches[0]; if (t && Math.hypot(t.clientX - x0, t.clientY - y0) > SLOP) end(); };
  window.addEventListener("touchmove", move, { capture: true, passive: true });
  window.addEventListener("touchend", end, true);
  window.addEventListener("touchcancel", end, true);
  return () => { window.removeEventListener("touchmove", move, true); window.removeEventListener("touchend", end, true); window.removeEventListener("touchcancel", end, true); };
}

/** Props to spread on an item (a row, a card): hold on a touch screen, right-click or the menu key on a computer. */
export function useHold(spec: ItemSpec | null | undefined): React.HTMLAttributes<HTMLElement> & { "data-hold"?: string } {
  const list = useContext(ListContext);
  return useHoldAt(spec ? (x, y, el, drag) => openItemMenu(spec, { x, y }, list, el, drag) : null);
}

/** The same gestures for a menu a page opens itself (the Contracts rows): `onOpen` gets the point to open it at, the
 *  held element and whether the finger is still down (a hold, not a right-click). */
export function useHoldAt(onOpen: ((x: number, y: number, el?: HTMLElement | null, drag?: boolean) => void) | null | undefined): React.HTMLAttributes<HTMLElement> & { "data-hold"?: string } {
  const t = useRef<{ timer: number; x: number; y: number; held: boolean; el: HTMLElement | null; unfollow: (() => void) | null }>({ timer: 0, x: 0, y: 0, held: false, el: null, unfollow: null });
  useEffect(() => () => { window.clearTimeout(t.current.timer); t.current.unfollow?.(); }, []);
  if (!onOpen) return {};
  const cancel = () => { window.clearTimeout(t.current.timer); t.current.timer = 0; t.current.el?.classList.remove("holding"); t.current.unfollow?.(); t.current.unfollow = null; };
  // A pen or finger is followed by its touch events (followTouch); only a mouse's cancel or leave ends the hold here.
  const pointerGone = (e: React.PointerEvent) => { if (e.pointerType !== "touch" && e.pointerType !== "pen") cancel(); };
  const open = onOpen;
  return {
    "data-hold": "",
    onPointerDown: (e) => {
      if (e.pointerType === "mouse" || e.button !== 0) return;
      cancel();
      t.current.held = false;
      t.current.x = e.clientX; t.current.y = e.clientY;
      t.current.el = e.currentTarget as HTMLElement;
      t.current.el.classList.add("holding");
      t.current.unfollow = followTouch(e.clientX, e.clientY, cancel);
      t.current.timer = window.setTimeout(() => {
        t.current.timer = 0;
        t.current.unfollow?.(); t.current.unfollow = null;
        t.current.held = true;
        t.current.el?.classList.remove("holding");
        hapticHold(); // Nov 17 (Heston): a tap of feedback when a long press opens its menu (Android; the iPhone app taps itself)
        open(t.current.x, t.current.y, t.current.el, true);
      }, holdMs());
    },
    onPointerMove: (e) => { if (t.current.timer && Math.hypot(e.clientX - t.current.x, e.clientY - t.current.y) > SLOP) cancel(); },
    onPointerUp: cancel,
    onPointerCancel: pointerGone,
    onPointerLeave: pointerGone,
    // a right-click on a computer (and a long press on Android, which sends one)
    onContextMenu: (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (t.current.held) return; // the hold already opened it
      cancel();
      open(e.clientX, e.clientY, e.currentTarget as HTMLElement, false);
    },
    // the tap that ends a hold doesn't also open the item
    onClickCapture: (e) => { if (t.current.held) { e.preventDefault(); e.stopPropagation(); t.current.held = false; } },
    onKeyDown: (e) => {
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        open(r.left + 24, r.bottom - 8, e.currentTarget as HTMLElement, false);
      }
    },
  };
}

/** A link row a page lays out itself (not a ListRow): holds like one. */
export function HoldA({ to, spec, className, children }: { to: string; spec: ItemSpec | null; className?: string; children: React.ReactNode }) {
  const hold = useHold(spec ? { ...spec, href: spec.href ?? to } : null);
  return <a {...linkProps(to)} {...hold} className={className}>{children}</a>;
}

/** A menu a page keeps itself: a popup at the pointer on a computer, the same bottom sheet as the hold menu on a phone. */
export function MenuSurface({ at, onClose, label, title, children, held, drag }: { at: { x: number; y: number }; onClose: () => void; label: string; title: string; children: React.ReactNode; held?: HTMLElement | null; drag?: boolean }) {
  const narrow = useIsNarrow();
  // C-026 (Dec 19): inside the iPhone app, Apple's glass menu beside the item instead of the bottom sheet.
  if (inIphoneApp()) return <GlassMenu anchor={at} held={held} drag={drag} onClose={onClose} label={label}>{children}</GlassMenu>;
  return narrow ? (
    <Modal onClose={onClose} label={label} width={420} slideOut>
      <div className="hold-sheet">
        <div className="hold-title"><span className="rbold">{title}</span></div>
        <div className="menu-list" role="menu" aria-label={label}>{children}</div>
      </div>
    </Modal>
  ) : <ContextMenu at={at} onClose={onClose} label={label}>{children}</ContextMenu>;
}

// ---------- select several ----------
type ListCtx = {
  name: string;
  on: boolean;
  has: (id: string) => boolean;
  toggle: (id: string) => void;
  start: (id?: string) => void;
  register: (spec: ItemSpec) => void;
  unregister: (id: string) => void;
};
const ListContext = createContext<ListCtx | null>(null);
export const useSelectList = () => useContext(ListContext);

/** Wrap a list whose items can be selected together. `name` is what the bar calls them ("projects"). */
export function SelectList({ name, children }: { name: string; children: React.ReactNode }) {
  const [on, setOn] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null); // kept here: the bar closes when everything went through, its message must stay
  const specs = useRef(new Map<string, ItemSpec>());
  // stable on purpose: a row's cleanup (unregister) must run only when the row goes away, not on every selection change
  const register = useCallback((spec: ItemSpec) => { specs.current.set(spec.id, spec); }, []);
  const unregister = useCallback((id: string) => { specs.current.delete(id); }, []);
  const ctx = useMemo<ListCtx>(() => ({
    name, on,
    has: (id) => ids.includes(id),
    toggle: (id) => setIds((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id])),
    start: (id) => { setOn(true); setIds(id ? [id] : []); },
    register, unregister,
  }), [name, on, ids, register, unregister]);
  const done = useCallback(() => { setOn(false); setIds([]); }, []);
  // a selected item that's gone from the list (deleted, filtered away) leaves the selection
  useEffect(() => { if (on) setIds((s) => s.filter((id) => specs.current.has(id))); }, [on]);
  return (
    <ListContext.Provider value={ctx}>
      <div className={on ? "sel-on" : undefined} style={{ display: "contents" }}>{children}</div>
      {on && <SelectBarFor name={name} ids={ids} specs={specs.current} all={() => setIds([...specs.current.keys()])} onDone={done} onNote={setNote} />}
      {note && <Toastish text={note} onGone={() => setNote(null)} />}
    </ListContext.Provider>
  );
}

/** A row's part in select-several: registers its options, and while selecting turns its tap into a toggle. */
export function useSelectable(spec: ItemSpec | null | undefined) {
  const list = useContext(ListContext);
  if (list && spec) list.register(spec);
  const id = spec?.id;
  const unregister = list?.unregister;
  useEffect(() => () => { if (id) unregister?.(id); }, [id, unregister]);
  const selecting = !!(list?.on && spec);
  const picked = selecting && list!.has(spec!.id);
  return {
    selecting, picked,
    toggle: () => { if (spec) list?.toggle(spec.id); },
    /** props for the row while selecting: a tap toggles, nothing opens */
    tapProps: selecting ? { onClickCapture: (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); list!.toggle(spec!.id); } } : {},
  };
}

export function SelectTick({ on, label, onToggle }: { on: boolean; label: string; onToggle: () => void }) {
  return (
    <button type="button" className={`selbox${on ? " on" : ""}`} role="checkbox" aria-checked={on} aria-label={label}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onToggle(); }}>{on && <Icon name="check" size={14} />}</button>
  );
}

/** The actions every selected item has (by key), offered for many. */
export function commonActions(picked: ItemSpec[]): ItemAction[] {
  return picked.length ? (picked[0].actions ?? []).filter((a) => a.bulk && picked.every((s) => s.actions?.some((b) => b.key === a.key && b.bulk))) : [];
}
/** Runs one action on each selected item through the item's own version of it, so its own checks apply; says what couldn't be done. */
export async function runMany(picked: ItemSpec[], a: ItemAction, values?: Record<string, string>): Promise<{ ok: number; failed: string[]; text: string }> {
  let ok = 0;
  const failed: string[] = [];
  for (const s of picked) {
    const mine = s.actions?.find((b) => b.key === a.key);
    if (!mine) continue;
    try { await mine.run(values); ok++; } catch (e) { failed.push(`${s.title}: ${errLine(e)}`); }
  }
  const lead = a.doneMany ? a.doneMany(ok) : `${a.done ?? "Done"}: ${ok}.`;
  const text = failed.length ? `${a.doneMany ? lead : `${a.done ?? "Done"}: ${ok}.`} Not done: ${failed.length} (${failed.slice(0, 2).join("; ")}${failed.length > 2 ? "…" : ""})` : lead;
  return { ok, failed, text };
}

function SelectBarFor({ name, ids, specs, all, onDone, onNote }: { name: string; ids: string[]; specs: Map<string, ItemSpec>; all: () => void; onDone: () => void; onNote: (t: string | null) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<ItemAction | null>(null);
  const [form, setForm] = useState<ItemAction | null>(null);
  const setNote = onNote;
  const picked = ids.map((id) => specs.get(id)).filter((s): s is ItemSpec => !!s);
  const common = commonActions(picked);
  const links = picked.filter((s) => s.href && !s.noShare);
  const runAll = async (a: ItemAction, values?: Record<string, string>) => {
    setAsk(null);
    setForm(null);
    setBusy(`${a.bulk}…`);
    const r = await runMany(picked, a, values);
    setBusy(null);
    setNote(r.text);
    if (!r.failed.length) onDone();
  };
  const shareMany = async () => {
    const text = links.map((s) => `${s.title}\n${abs(s.href!)}`).join("\n\n");
    const r = await shareOrCopy({ title: `${links.length} ${name}`, text });
    setNote(r === "copied" ? "Links copied." : null);
  };
  const total = specs.size;
  return createPortal(
    <>
      <div className="selbar hold-bar" role="toolbar" aria-label={`Selected ${name}`}>
        <span className="rbold">{ids.length} selected</span>
        {ids.length < total && <button className="linkbtn" onClick={all}>Select all {total}</button>}
        <span className="right">
          {busy ? <span className="secondary">{busy}</span> : <>
            {links.length > 0 && <button className="btn sm" disabled={!ids.length} onClick={() => void shareMany()}><Icon name="share" size={14} />Share</button>}
            {common.map((a) => (
              <button key={a.key} className={`btn sm${a.danger ? " danger" : ""}`} disabled={!ids.length} onClick={() => (a.form ? setForm(a) : a.confirm || a.danger ? setAsk(a) : void runAll(a))}>{a.icon}{a.bulk}</button>
            ))}
          </>}
          <button className="btn sm ghost" onClick={onDone} disabled={!!busy}><Icon name="close" size={14} />Done</button>
        </span>
      </div>
      {form?.form && <FormAsk form={form.form} n={ids.length} onNo={() => setForm(null)} onYes={(v) => void runAll(form, v)} />}
      {ask && (
        <Confirm title={`${ask.bulk} ${ids.length} ${ids.length === 1 ? singular(name) : name}?`} body={ask.confirm?.body} yes={`${ask.bulk} ${ids.length}`}
          danger={ask.danger} onNo={() => setAsk(null)} onYes={() => void runAll(ask)} />
      )}
    </>,
    document.body,
  );
}

// ---------- the host: shows the open menu (mounted once, in the shell) ----------
export function ItemMenuHost() {
  const open = useOpen();
  useAppLinkHold();
  const narrow = useIsNarrow();
  const [ask, setAsk] = useState<{ a: ItemAction; spec: ItemSpec } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [formAsk, setFormAsk] = useState<ItemAction | null>(null);
  const run = async (a: ItemAction, values?: Record<string, string>) => {
    try { await a.run(values); if (a.done) setNote(a.done); } catch (e) { setNote(errLine(e)); }
  };
  const choose = (a: ItemAction, spec: ItemSpec) => { closeItemMenu(); if (a.form) setFormAsk(a); else if (a.confirm) setAsk({ a, spec }); else void run(a); };
  let body: React.ReactNode = null;
  if (open) {
    const { spec, list } = open;
    const href = spec.href;
    const entries: React.ReactNode[] = [];
    if (href) entries.push(<Entry key="open" icon={<Icon name="external" size={16} />} onSelect={() => { closeItemMenu(); navigate(href); }}>Open</Entry>);
    if (href && !spec.noShare) entries.push(<Entry key="share" icon={<Icon name="share" size={16} />} onSelect={async () => { closeItemMenu(); const r = await shareOrCopy({ title: spec.title, url: abs(href) }); if (r === "copied") setNote("Link copied."); }}>Share</Entry>);
    if (href && !spec.noShare) entries.push(<Entry key="copy" icon={<Icon name="copy" size={16} />} onSelect={async () => { closeItemMenu(); setNote((await copy(abs(href))) ? "Link copied." : "Couldn't copy the link."); }}>Copy link</Entry>);
    for (const s of spec.share ?? []) entries.push(<Entry key={`s-${s.label}`} icon={<Icon name="share" size={16} />} onSelect={async () => { closeItemMenu(); const r = await shareOrCopy({ title: spec.title, url: s.url }); if (r === "copied") setNote("Link copied."); }}>{s.label}</Entry>);
    if (spec.select) entries.push(<Entry key="select" icon={<Icon name="check" size={16} />} onSelect={() => { closeItemMenu(); spec.select!(); }}>Select</Entry>);
    else if (list && !list.on) entries.push(<Entry key="select" icon={<Icon name="check" size={16} />} onSelect={() => { closeItemMenu(); list.start(spec.id); }}>Select</Entry>);
    const acts = spec.actions ?? [];
    const app = inIphoneApp();
    // In the app (Apple's menu): the item's own actions in their group, then anything that deletes or removes, in red, last.
    const plain = app ? acts.filter((a) => !a.danger) : acts, red = app ? acts.filter((a) => a.danger) : [];
    if (plain.length && entries.length) entries.push(<MenuSep key="sep" />);
    // C-094: a long right-click menu in the Mac app puts its sharing and its quick edits behind side menus.
    const long = inDesktopApp() && !narrow && entries.length + acts.length > 8;
    if (long) {
      const shares = entries.filter((x) => { const k = String((x as React.ReactElement).key); return k === "share" || k === "copy" || k.startsWith("s-"); });
      if (shares.length > 1) entries.splice(entries.indexOf(shares[0]), shares.length, <MenuSub key="sharing" icon={<Icon name="share" size={16} />} label="Share">{shares}</MenuSub>);
    }
    const grouped = new Set<string>();
    for (const a of plain) if (long && a.group) {
      if (grouped.has(a.group)) continue;
      grouped.add(a.group);
      entries.push(<MenuSub key={`g-${a.group}`} icon={<Icon name="edit" size={16} />} label={a.group}>{plain.filter((x) => x.group === a.group).map((x) => <Entry key={x.key} icon={x.icon} danger={x.danger} onSelect={() => choose(x, spec)}>{x.label}</Entry>)}</MenuSub>);
    } else entries.push(<Entry key={a.key} icon={a.icon} danger={a.danger} onSelect={() => choose(a, spec)}>{a.label}</Entry>);
    if (red.length && entries.length) entries.push(<MenuSep key="sep-red" />);
    for (const a of red) entries.push(<Entry key={a.key} icon={a.icon} danger onSelect={() => choose(a, spec)}>{a.label}</Entry>);
    body = app ? (
      <GlassMenu anchor={open.at} held={open.el?.isConnected ? open.el : null} drag={open.drag} onClose={closeItemMenu} label={`${spec.title} options`}>{entries}</GlassMenu>
    ) : narrow ? (
      <Modal onClose={closeItemMenu} label={`${spec.title} options`} width={420}>
        <div className="hold-sheet">
          <div className="hold-title"><span className="rbold">{spec.title}</span></div>
          <div className="menu-list" role="menu" aria-label={`${spec.title} options`}>{entries}</div>
        </div>
      </Modal>
    ) : (
      <ContextMenu at={open.at} onClose={closeItemMenu} label={`${spec.title} options`}>{entries}</ContextMenu>
    );
  }
  return (
    <>
      {body}
      {ask && <Confirm title={ask.a.confirm!.title} body={ask.a.confirm!.body} yes={ask.a.confirm!.yes} danger={ask.a.danger}
        onNo={() => setAsk(null)} onYes={() => { const a = ask.a; setAsk(null); void run(a); }} />}
      {formAsk?.form && <FormAsk form={formAsk.form} n={1} onNo={() => setFormAsk(null)} onYes={(v) => { const a = formAsk; setFormAsk(null); void run(a, v); }} />}
      {note && <Toastish text={note} onGone={() => setNote(null)} />}
    </>
  );
}

/** D177: the small dialog an action with `form` asks first. Required fields must be filled before it goes. */
function FormAsk({ form, n, onYes, onNo }: { form: ActionForm; n: number; onYes: (v: Record<string, string>) => void; onNo: () => void }) {
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries(form.fields.filter((f) => f.value !== undefined).map((f) => [f.key, f.value!])));
  const ready = form.fields.every((f) => f.optional || (v[f.key] ?? "").trim());
  return (
    <Modal onClose={onNo} label={form.title(n)} width={460}>
      <form style={{ display: "grid", gap: 18 }} onSubmit={(e) => { e.preventDefault(); if (ready) onYes(v); }}>
        <div className="dhead">
          <h2 className="headline">{form.title(n)}</h2>
          <button type="button" className="icon-btn" onClick={onNo} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        {form.fields.map((f, i) => (
          <label key={f.key} className="wp-field"><span className="wp-field-label">{f.label}{f.optional ? " (optional)" : ""}</span>
            {f.type === "choice"
              ? <select className="input" value={v[f.key] ?? ""} autoFocus={i === 0} onChange={(e) => setV((o) => ({ ...o, [f.key]: e.target.value }))}>
                  {!f.value && <option value="">Pick one</option>}
                  {(f.options ?? []).map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
                </select>
              : <input className="input" type={f.type ?? "text"} value={v[f.key] ?? ""} placeholder={f.placeholder} autoFocus={i === 0}
                  onChange={(e) => setV((o) => ({ ...o, [f.key]: e.target.value }))} />}
          </label>
        ))}
        <div className="dfoot">
          <button type="button" className="btn" onClick={onNo}>Cancel</button>
          <button type="submit" className="btn primary" disabled={!ready}>{form.yes(n)}</button>
        </div>
      </form>
    </Modal>
  );
}

/** A menu entry: the kit's MenuItem (desktop menu), or a full-width row in the phone sheet. */
function Entry({ icon, danger, onSelect, children }: { icon?: React.ReactNode; danger?: boolean; onSelect: () => void; children: React.ReactNode }) {
  return <MenuItem icon={icon} danger={danger} onSelect={onSelect}>{children}</MenuItem>;
}

function Confirm({ title, body, yes, danger, onYes, onNo }: { title: string; body?: string; yes: string; danger?: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <Modal onClose={onNo} label={title} width={460}>
      <div style={{ display: "grid", gap: 18 }}>
        <div className="dhead">
          <h2 className="headline">{title}</h2>
          <button className="icon-btn" onClick={onNo} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        {body && <p className="caption" style={{ margin: 0, lineHeight: 1.5 }}>{body}</p>}
        <div className="dfoot">
          <button className="btn" onClick={onNo}>Cancel</button>
          <button className={`btn primary${danger ? " danger" : ""}`} onClick={onYes}>{yes}</button>
        </div>
      </div>
    </Modal>
  );
}

function Toastish({ text, onGone }: { text: string; onGone: () => void }) {
  useEffect(() => { const t = setTimeout(onGone, 3600); return () => clearTimeout(t); }, [onGone, text]);
  return createPortal(<div className="toast" role="status">{text}</div>, document.body);
}

// ---------- C-017 widened (Dec 19): in the iPhone app every item on a page can be held ----------
/** Heston: "Any item in the app can be held down for quick actions popup menu". Inside the iPhone app, an item on a page
 *  that has no hold menu of its own gets one:
 *  - a link to a portal page (a card, a tile, a row): Open, Share, Copy link
 *  - a file (a link that downloads or opens a file): Open, Save
 *  - anything marked data-hold-item (a calendar event, a message): Open (when it opens something), Copy, Share
 *  Items with their own menus (useHold) keep theirs. The bars and menus around the page are left alone, and so is an
 *  item while it can be dragged (.grab). */
const LINK_SKIP = "[data-hold], .wp-tabbar, .wp-side, .topbar, .wp-ptop, .menu, .modal, .wp-trail, .cv-wrap, [data-drag-id], [contenteditable], .grab";
export function linkHoldTarget(t: EventTarget | null): HTMLAnchorElement | null {
  const a = (t as HTMLElement | null)?.closest?.<HTMLAnchorElement>("a[href]");
  if (!a || a.closest(LINK_SKIP) || !a.closest(".wp-page")) return null;
  const href = a.getAttribute("href") ?? "";
  return href.startsWith("/") && !href.startsWith("//") ? a : null;
}
export function linkHoldTitle(a: HTMLElement): string {
  const t = (a.getAttribute("aria-label") || a.querySelector("b, strong, .rbold, .tt, h3, h4")?.textContent || a.textContent || "").replace(/\s+/g, " ").trim();
  return t.length > 60 ? `${t.slice(0, 57)}…` : t || "This item";
}
const isFile = (a: HTMLAnchorElement) => a.hasAttribute("download") || (a.target === "_blank" && /^(https?:|blob:)/.test(a.getAttribute("href") ?? ""));
/** What holding `t` inside the app offers: the held element and its menu, or null (it has its own, or none). */
export function appHoldTarget(t: EventTarget | null): { el: HTMLElement; spec: ItemSpec } | null {
  const near = (t as HTMLElement | null)?.closest?.<HTMLElement>("a[href], [data-hold-item]");
  if (!near || near.closest(LINK_SKIP) || !near.closest(".wp-page")) return null;
  if (near instanceof HTMLAnchorElement) {
    const href = near.getAttribute("href") ?? "";
    if (linkHoldTarget(near)) return { el: near, spec: { id: href, title: linkHoldTitle(near), href } };
    if (!isFile(near)) return null;
    const title = near.getAttribute("download") || linkHoldTitle(near);
    const actions: ItemAction[] = [{ key: "open", label: "Open", icon: <Icon name="external" size={16} />, run: () => { window.open(near.href, "_blank", "noopener"); } }];
    if (near.hasAttribute("download")) actions.push({ key: "save", label: "Save", icon: <Icon name="download" size={16} />, run: () => { near.click(); } });
    return { el: near, spec: { id: href, title, noShare: true, actions } };
  }
  const title = near.dataset.holdItem || linkHoldTitle(near);
  const text = near.dataset.holdCopy;
  const actions: ItemAction[] = [];
  if (near.matches("button, [role=button]") || near.dataset.holdOpen !== undefined) actions.push({ key: "open", label: "Open", icon: <Icon name="external" size={16} />, run: () => { near.click(); } });
  if (text) {
    actions.push({ key: "copy", label: "Copy", icon: <Icon name="copy" size={16} />, run: async () => { if (!(await copy(text))) throw new Error("Couldn't copy it."); }, done: "Copied." });
    actions.push({ key: "share", label: "Share", icon: <Icon name="share" size={16} />, run: () => shareOrCopy({ title, text }) });
  }
  return actions.length ? { el: near, spec: { id: `item:${title}`, title, actions } } : null;
}
function useAppLinkHold() {
  useEffect(() => {
    if (!inIphoneApp()) return;
    let timer = 0, x = 0, y = 0, el: HTMLElement | null = null, held = false, unfollow: (() => void) | null = null;
    const cancel = () => { window.clearTimeout(timer); timer = 0; el?.classList.remove("holding"); unfollow?.(); unfollow = null; };
    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse" || e.button !== 0) return;
      cancel(); held = false;
      const hit = appHoldTarget(e.target); el = hit?.el ?? null; if (!hit) return;
      x = e.clientX; y = e.clientY;
      hit.el.classList.add("holding");
      unfollow = followTouch(x, y, cancel); // C-065: the phone taking the pointer for itself doesn't end a still finger's hold
      timer = window.setTimeout(() => {
        timer = 0; unfollow?.(); unfollow = null; held = true; hit.el.classList.remove("holding");
        hapticHold();
        openItemMenu(hit.spec, { x, y }, null, hit.el, true);
      }, holdMs());
    };
    const move = (e: PointerEvent) => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > SLOP) cancel(); };
    const cancelMouse = (e: PointerEvent) => { if (e.pointerType !== "touch" && e.pointerType !== "pen") cancel(); };
    // the finger's own tap that ends a hold doesn't also open the item (a menu's Open, which clicks it, still does)
    const click = (e: MouseEvent) => { if (held && e.isTrusted && el && el.contains(e.target as Node)) { e.preventDefault(); e.stopPropagation(); held = false; } };
    const ctx = (e: MouseEvent) => { if (appHoldTarget(e.target)) e.preventDefault(); };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", cancel, true);
    window.addEventListener("pointercancel", cancelMouse, true);
    window.addEventListener("click", click, true);
    window.addEventListener("contextmenu", ctx, true);
    return () => {
      cancel();
      window.removeEventListener("pointerdown", down, true); window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", cancel, true); window.removeEventListener("pointercancel", cancelMouse, true);
      window.removeEventListener("click", click, true); window.removeEventListener("contextmenu", ctx, true);
    };
  }, []);
}

/** The same menu for an item a page lays out itself, only inside the iPhone app (the website keeps its own clicks). */
export function useAppHold(spec: ItemSpec | null | undefined) {
  return useHold(inIphoneApp() ? spec : null);
}

// ---------- helpers ----------
const abs = (href: string) => (/^https?:/.test(href) ? href : `${location.origin}${href.startsWith("/") ? "" : "/"}${href}`);
const singular = (name: string) => (name.endsWith("ies") ? `${name.slice(0, -3)}y` : name.endsWith("s") ? name.slice(0, -1) : name);
export const errLine = (e: unknown) => errText(e); // Dec 9: the server's own words, on live too (src/lib/errText.ts)

export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
/** The phone's share sheet where there is one; otherwise the link is copied. */
export async function shareOrCopy(d: { title: string; url?: string; text?: string }): Promise<"shared" | "copied" | "none"> {
  const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void>; canShare?: (d: ShareData) => boolean };
  const data: ShareData = { title: d.title, ...(d.url ? { url: d.url } : {}), ...(d.text ? { text: d.text } : {}) };
  if (nav.share && (!nav.canShare || nav.canShare(data)) && window.matchMedia("(hover: none)").matches) {
    try { await nav.share(data); return "shared"; } catch { return "none"; } // closing the sheet isn't an error worth showing
  }
  return (await copy(d.url ?? d.text ?? "")) ? "copied" : "none";
}
