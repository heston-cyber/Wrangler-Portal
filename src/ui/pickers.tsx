// C-092 (Heston, Dec 22): one date picker and one time picker for the whole site, in place of the browser's own. They
// take the same value and the same onChange as `<input type="date">` and `<input type="time">` did. Click the box for a
// month calendar or a list of times; or type a day ("12/23", "Dec 23") or a time ("2:30p", "9"). On the keyboard: the
// arrows move, Enter picks, Page Up and Page Down change the month, Escape closes.
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import { swallowNextClick } from "./kit";
import { addDay, addMonth, boxDay, dayText, isDay, isTime, localToday, monthDays, monthName, readDay, readTime, timeList, timeText } from "../lib/pickDates";

const coarse = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

// ---------- the month ----------

/** A month of days to pick from. On its own inside a menu, or in the date box's pop-up. */
export function MonthPicker({ value, onPick, min, max, active, onActive, today = localToday(), id }: {
  value: string | null; onPick: (day: string) => void; min?: string; max?: string; active?: string; onActive?: (day: string) => void; today?: string; id?: string;
}) {
  const [own, setOwn] = useState(value && isDay(value) ? value : today);
  const shown = active ?? own, show = onActive ?? setOwn;
  const off = (d: string) => (!!min && d < min) || (!!max && d > max);
  const first = `${shown.slice(0, 7)}-01`;
  const stay = (e: React.MouseEvent) => e.preventDefault(); // the box keeps the keyboard
  return (
    <div className="dp-month" onMouseDown={stay}>
      <div className="dp-head">
        <button type="button" className="icon-btn sm" aria-label="Month before" disabled={!!min && first <= min} onClick={() => show(addMonth(shown, -1))}><Icon name="chevron-left" size={16} /></button>
        <b aria-live="polite">{monthName(shown)}</b>
        <button type="button" className="icon-btn sm" aria-label="Month after" disabled={!!max && addMonth(first, 1) > max} onClick={() => show(addMonth(shown, 1))}><Icon name="chevron-right" size={16} /></button>
      </div>
      <div className="dp-grid" role="group" aria-label={monthName(shown)}>
        {["S", "M", "T", "W", "T", "F", "S"].map((w, i) => <span key={i} className="wd" aria-hidden>{w}</span>)}
        {monthDays(shown).map((d) => (
          <button key={d} id={id ? `${id}-${d}` : undefined} type="button" tabIndex={onActive ? -1 : undefined} disabled={off(d)} aria-label={dayText(d)} aria-pressed={d === value} aria-current={d === today ? "date" : undefined}
            className={`${d.slice(0, 7) !== shown.slice(0, 7) ? "out" : ""}${d === today ? " today" : ""}${d === value ? " on" : ""}${active === d ? " at" : ""}`} onClick={() => onPick(d)}>{Number(d.slice(8))}</button>
        ))}
      </div>
    </div>
  );
}

// ---------- the box and its pop-up ----------

type BoxProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "min" | "max" | "step"> & {
  value: string; onChange: (e: { target: { value: string } }) => void; min?: string; max?: string; step?: number;
};

/** A pop-up under its box (over it when there's no room below), on top of any menu or dialog the box is in. */
function Pop({ box, onClose, label, className, children }: { box: React.RefObject<HTMLElement>; onClose: () => void; label: string; className: string; children: React.ReactNode }) {
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      if (!box.current || !pop.current) return;
      const r = box.current.getBoundingClientRect(), w = pop.current.offsetWidth, h = pop.current.offsetHeight;
      if (r.bottom < 0 || r.top > window.innerHeight) { onClose(); return; } // scrolled away
      const below = r.bottom + 6, above = r.top - h - 6;
      const top = below + h <= window.innerHeight - 8 ? below : above >= 8 ? above : Math.max(8, window.innerHeight - h - 8);
      setPos({ left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)), top });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [box, onClose]);
  useEffect(() => {
    // A press outside only closes it, as with menus. (On its own box it's the box's business.)
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (pop.current?.contains(t) || box.current?.contains(t)) return;
      swallowNextClick(); onClose();
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, [box, onClose]);
  return createPortal(
    <div ref={pop} className={`menu pick-pop ${className}`} role="dialog" aria-label={label} style={pos ?? { left: -9999, top: -9999 }} onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.preventDefault()}>{children}</div>,
    document.body,
  );
}

/** What the two boxes share: the words typed, when it's open, and what each key does. */
function useBox({ value, onChange, text, read, fits, disabled }: { value: string; onChange: BoxProps["onChange"]; text: (v: string) => string; read: (s: string) => string | null; fits: (v: string) => boolean; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const pick = (v: string) => { setTyped(null); setBad(false); setOpen(false); if (v !== value) onChange({ target: { value: v } }); };
  /** What was typed, taken or refused. true when there was nothing to take, or it was fine. */
  const settle = () => {
    if (typed === null) return true;
    if (!typed.trim()) { pick(""); return true; }
    const v = read(typed);
    if (v && fits(v)) { pick(v); return true; }
    setBad(true);
    return false;
  };
  const props = {
    ref: input, type: "text", autoComplete: "off", spellCheck: false, value: typed ?? text(value), disabled,
    "aria-expanded": open, "aria-haspopup": "dialog" as const, role: "combobox", "aria-invalid": bad || undefined,
    onClick: () => { if (!disabled && !open) { setOpen(true); if (!coarse()) input.current?.select(); } },
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => { setTyped(e.target.value); setBad(false); },
    onBlur: () => { if (!settle()) { setTyped(null); setBad(false); } setOpen(false); },
  };
  return { open, setOpen, close, typed, setTyped, input, pick, settle, props };
}

export const DateInput = forwardRef<HTMLInputElement, BoxProps>(function DateInput({ value, onChange, min, max, className = "input", step: _step, style, onKeyDown, required, ...rest }, ref) {
  void _step;
  const today = localToday(), id = useId();
  const fits = (d: string) => (!min || d >= min) && (!max || d <= max);
  const b = useBox({ value, onChange, text: (d) => boxDay(d, today), read: (s) => readDay(s, today), fits, disabled: rest.disabled });
  useImperativeHandle(ref, () => b.input.current!, []); // eslint-disable-line react-hooks/exhaustive-deps
  const start = () => (isDay(value) ? value : fits(today) ? today : min && today < min ? min : max ?? today);
  const [at, setAt] = useState(start);
  useEffect(() => { if (b.open) setAt(start()); }, [b.open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const d = b.typed && readDay(b.typed, today); if (d) setAt(d); }, [b.typed]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = (e: React.KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (!b.open) { if (e.key === "ArrowDown" || (e.key === "Enter" && b.typed === null && !value)) { e.preventDefault(); b.setOpen(true); } else if (e.key === "Enter" && !b.settle()) e.preventDefault(); return; }
    const go = { ArrowUp: -7, ArrowDown: 7, ...(b.typed === null ? { ArrowLeft: -1, ArrowRight: 1 } : {}) }[e.key as "ArrowUp"];
    if (go) { e.preventDefault(); const d = addDay(at, go); if (fits(d)) setAt(d); }
    else if (e.key === "PageUp" || e.key === "PageDown") { e.preventDefault(); setAt(addMonth(at, e.key === "PageUp" ? -1 : 1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (b.typed !== null) b.settle(); else if (fits(at)) b.pick(at); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); b.setTyped(null); b.close(); }
  };
  return (
    <span className="dp-box" style={style}>
      <input {...rest} {...b.props} className={className} required={required} readOnly={coarse()} placeholder={rest.placeholder ?? "Pick a day"} aria-activedescendant={b.open ? `${id}-${at}` : undefined} onKeyDown={key} />
      <Icon name="calendar" size={16} />
      {b.open && (
        <Pop box={b.input} onClose={b.close} label={typeof rest["aria-label"] === "string" ? rest["aria-label"] : "Pick a day"} className="dp-date">
          <MonthPicker value={value || null} onPick={b.pick} min={min} max={max} active={at} onActive={setAt} today={today} id={id} />
          <div className="dp-foot">
            {fits(today) && <button type="button" className="dp-link" onClick={() => b.pick(today)}>Today</button>}
            {value && !required && <button type="button" className="dp-link quiet" onClick={() => b.pick("")}>Clear</button>}
          </div>
        </Pop>
      )}
    </span>
  );
});

export const TimeInput = forwardRef<HTMLInputElement, BoxProps>(function TimeInput({ value, onChange, min, max, className = "input", step = 900, style, onKeyDown, required, ...rest }, ref) {
  const fits = (t: string) => (!min || t >= min) && (!max || t <= max);
  const b = useBox({ value, onChange, text: timeText, read: readTime, fits, disabled: rest.disabled });
  useImperativeHandle(ref, () => b.input.current!, []); // eslint-disable-line react-hooks/exhaustive-deps
  const id = useId();
  // The list is every 15 minutes; any other time is typed. On a touch screen there's no typing until the box is tapped
  // a second time, so the list is as fine as the box allows.
  const [typing, setTyping] = useState(false);
  const every = coarse() ? Math.max(5, Math.min(15, step / 60)) : 15;
  const list = timeList(every, value).filter(fits);
  const near = (t: string) => list.find((x) => x >= t) ?? list[list.length - 1];
  const [at, setAt] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (b.open) setAt(near(isTime(value) ? value : "09:00")); else setTyping(false); }, [b.open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = b.typed && readTime(b.typed); if (t) setAt(near(t)); }, [b.typed]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { // the time in the middle of the list
    const el = box.current, row = el?.querySelector<HTMLElement>(".at");
    if (el && row) el.scrollTop = row.offsetTop - el.clientHeight / 2 + row.offsetHeight / 2;
  }, [b.open, at]);
  const key = (e: React.KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (!b.open) { if (e.key === "ArrowDown" || (e.key === "Enter" && b.typed === null && !value)) { e.preventDefault(); b.setOpen(true); } else if (e.key === "Enter" && !b.settle()) e.preventDefault(); return; }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const i = list.indexOf(at) + (e.key === "ArrowDown" ? 1 : -1); if (list[i]) setAt(list[i]); }
    else if (e.key === "Enter") { e.preventDefault(); if (b.typed !== null) b.settle(); else if (at) b.pick(at); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); b.setTyped(null); b.close(); }
  };
  return (
    <span className="dp-box time" style={style}>
      <input {...rest} {...b.props} className={className} required={required} readOnly={coarse() && !typing} placeholder={rest.placeholder ?? "Time"} aria-activedescendant={b.open && at ? `${id}-${at}` : undefined} onKeyDown={key}
        onClick={() => { if (b.open && coarse()) { setTyping(true); b.input.current?.select(); } else b.props.onClick(); }} />
      <Icon name="clock" size={16} />
      {b.open && (
        <Pop box={b.input} onClose={b.close} label={typeof rest["aria-label"] === "string" ? rest["aria-label"] : "Pick a time"} className="dp-time">
          <div className="dp-times" ref={box} role="listbox" aria-label="Times">
            {list.map((t) => <button key={t} id={`${id}-${t}`} type="button" role="option" tabIndex={-1} aria-selected={t === value} className={`${t === value ? "on" : ""}${t === at ? " at" : ""}`} onClick={() => b.pick(t)}>{timeText(t)}</button>)}
          </div>
          {value && !required && <div className="dp-foot"><button type="button" className="dp-link quiet" onClick={() => b.pick("")}>Clear</button></div>}
        </Pop>
      )}
    </span>
  );
});
