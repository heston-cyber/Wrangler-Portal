// C-120 to C-124 (Heston, Dec 22: "change the Mac app calendar design to match this one closer", his two Notion Calendar
// screenshots). The calendar on a computer: the month and week grids and the panel on the left, in WP's own colors and
// type. The page around them (what's open on the right, the forms, saving a move) is Calendar.tsx. Phones never draw
// anything in this file: they keep Calendar.tsx's own month and agenda.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { IconButton } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Menu, MenuItem, MenuSep, useToast } from "../../ui/kit";
import { linkProps } from "../../lib/router";
import { canOpen, usePerms } from "../../lib/teamAccess";
import { errText } from "../docs/pages/common";
import "./calendar.css";
import type { Data, Layers, Span } from "./Calendar";
import { Mark } from "../marketing/planner/parts";
import { platformWord } from "../marketing/calendar/model";
import { PLATFORMS, type Platform } from "../../../convex/lib/posts";
import type { Part } from "./calendarParts";
import {
  TZ, ZONES, addDays, addMonths, barPieces, clock, clockRange, colorVar, dayLine, dayNum, dayShort, daysBetween, firstOfMonth, fitRows, holdAttrs, isBar, isPast, layerDay,
  monthGrid, monthName, monthOf, monthTitle, nowLocal, onDay, packDays, secondZone, snap15, toHHMM, toMin, zoneClock, zoneName, type Item, type Placed,
} from "./calendarModel";

type Open = (x: Item) => void;
type Drop = (x: Item, s: Span) => void;
const tone = (x: Item) => ({ "--c": colorVar(x.color) } as React.CSSProperties);
const pct = (n: number) => `${n * 100}%`;
const cls = (...xs: Array<string | false | null | undefined>) => xs.filter(Boolean).join(" ");

/** The time here, kept up to date (the now-line, and what's over). */
function useNow() {
  const [now, setNow] = useState(nowLocal);
  useEffect(() => { const t = setInterval(() => setNow(nowLocal()), 60_000); return () => clearInterval(t); }, []);
  return now;
}
/** A drag ends with a click on what was dragged: that one opens nothing. */
function useDragClick() {
  const skip = useRef(false);
  return { dragged: () => { skip.current = true; setTimeout(() => { skip.current = false; }, 0); }, wasDrag: () => skip.current };
}

// ---------- one item in a row (the month's rows, the week's all-day strip) ----------

const Tick = () => <i className="ring" aria-hidden />;
function RowItem({ p, days, now, selected, ghost, onOpen, onDown }: { p: Placed; days: string[]; now: { date: string; min: number }; selected: boolean; ghost: boolean; onOpen: Open; onDown: (e: React.PointerEvent) => void }) {
  const x = p.item, n = days.length, bar = isBar(x);
  const draft = x.key === "draft";
  const said = [x.title, x.start ? clock(x.start) : null, x.unanswered ? "not answered yet" : null].filter(Boolean).join(", ");
  return (
    <button type="button" {...(draft ? {} : holdAttrs(x))} title={[x.title, x.start ? clockRange(x.start, x.end) : null, x.kind === "project" ? x.where : null].filter(Boolean).join(" · ")} aria-label={said}
      className={cls("cd-item", bar && x.kind !== "task" ? "bar" : "line", `k-${x.kind}`, p.startsHere && "bs", p.endsHere && "be", isPast(x, now) && "past", selected && "sel", ghost && "ghosted", x.canDrag && "grab", x.unanswered && "ask", draft && "draft", x.kind === "task" && `p-${x.prio ?? "none"}`)}
      style={{ ...tone(x), left: pct(p.from / n), width: pct((p.to - p.from + 1) / n), "--row": p.row } as React.CSSProperties}
      onPointerDown={onDown} onClick={() => { if (!draft) onOpen(x); }}>
      <span className="in">
        {x.kind === "project" ? barPieces(p, days).map((b) => (
          <span key={b.from} className="pc" style={{ flex: `${b.len} 1 0` }}>{b.mark && <i className="mk" aria-hidden />}<span className="tt">{[b.name ? x.title : null, b.mark].filter(Boolean).join(" · ")}</span></span>
        )) : x.kind === "task" ? <><Tick /><span className="tt">{x.title}</span></>
          : bar ? <><span className="tt">{x.title}</span>{x.start && p.startsHere && <small>{clock(x.start, true)}</small>}</>
          : <><small>{clock(x.start!, true)}</small><span className="tt">{x.title}</span></>}
      </span>
    </button>
  );
}

// ---------- month (C-123) ----------

const HEAD = 25, ROW = 19; // px: a day's number, and each item under it (portal.css .cdm-week)
export function DeskMonth({ anchor, today, items, selected, onOpen, onAdd, onDrop, onDay: openDay }: { anchor: string; today: string; items: Item[]; selected: string | null; onOpen: Open; onAdd: (date: string) => void; onDrop: Drop; onDay: (day: string) => void }) {
  const days = monthGrid(anchor);
  const now = useNow();
  const grid = useRef<HTMLDivElement>(null);
  const click = useDragClick();
  // As many rows a day as fit: about six in a window of the usual size.
  const [slots, setSlots] = useState(6);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const fit = () => setSlots(Math.max(2, Math.floor((el.scrollHeight / 6 - HEAD - 1) / ROW)));
    fit();
    const o = new ResizeObserver(fit);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const [dr, setDr] = useState<{ item: Item; x0: number; y0: number; grab: string; over: string; moved: boolean } | null>(null);
  const cellAt = (x: number, y: number) => {
    const el = grid.current!, r = el.getBoundingClientRect();
    const col = Math.max(0, Math.min(6, Math.floor(((x - r.left) / el.clientWidth) * 7)));
    const row = Math.max(0, Math.min(5, Math.floor(((y - r.top + el.scrollTop) / el.scrollHeight) * 6)));
    return days[row * 7 + col];
  };
  const down = (x: Item) => (e: React.PointerEvent) => {
    if (!x.canDrag || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const day = cellAt(e.clientX, e.clientY);
    setDr({ item: x, x0: e.clientX, y0: e.clientY, grab: day, over: day, moved: false });
  };
  const moveP = (e: React.PointerEvent) => {
    if (!dr) return;
    const moved = dr.moved || Math.hypot(e.clientX - dr.x0, e.clientY - dr.y0) > 4;
    if (moved) setDr({ ...dr, moved, over: cellAt(e.clientX, e.clientY) });
  };
  const shift = dr ? daysBetween(dr.grab, dr.over) : 0;
  const up = () => {
    if (!dr) return;
    setDr(null);
    if (!dr.moved) return; // the click that follows opens it
    click.dragged();
    const x = dr.item;
    if (shift) onDrop(x, { date: addDays(x.date, shift), endDate: addDays(x.endDate, shift), ...(x.start ? { start: x.start, end: x.end ?? undefined } : {}) });
  };
  const to = dr?.moved ? { date: addDays(dr.item.date, shift), endDate: isBar(dr.item) ? addDays(dr.item.endDate, shift) : addDays(dr.item.date, shift) } : null;
  return (
    <div className={cls("cdm", dr?.moved && "dragging")} onPointerMove={moveP} onPointerUp={up} onPointerCancel={() => setDr(null)}>
      <div className="cdm-head" aria-hidden>{days.slice(0, 7).map((d) => { const w = dayLine(d).name; return <span key={d} className={today >= days[0] && today <= days[41] && dayLine(today).name === w ? "today" : ""}>{w}</span>; })}</div>
      <div className="cdm-grid" ref={grid}>
        {Array.from({ length: 6 }, (_, w) => days.slice(w * 7, w * 7 + 7)).map((week) => {
          const { shown, more } = fitRows(packDays(items, week), 7, slots);
          return (
            <div key={week[0]} className="cdm-week">
              {week.map((day) => (
                <div key={day} data-cal-day={day} className={cls("cdm-day", monthOf(day) !== monthOf(anchor) && "out", to && onDay(to, day) && "target")} onClick={(e) => { if (e.target === e.currentTarget && !click.wasDrag()) onAdd(day); }}>
                  <button type="button" className={cls("num", day === today && "today")} aria-label={`${dayShort(day)}: see the day`} onClick={() => openDay(day)}>{dayNum(day) === 1 && <><b>{monthName(day)}</b><b>{monthName(day).slice(0, 3)}</b></>}<span>{dayNum(day)}</span></button>
                </div>
              ))}
              {shown.map((p) => <RowItem key={`${p.item.key}:${week[0]}`} p={p} days={week} now={now} selected={selected === p.item.key} ghost={!!dr?.moved && dr.item.key === p.item.key} onOpen={(x) => { if (!click.wasDrag()) onOpen(x); }} onDown={down(p.item)} />)}
              {more.map((n, c) => n > 0 && <button key={`m${c}`} type="button" className="cdm-more" style={{ left: pct(c / 7), width: pct(1 / 7), "--row": slots - 1 } as React.CSSProperties} aria-label={`${n} more on ${dayShort(week[c])}`} onClick={() => openDay(week[c])}>{n} more</button>)}
              {to && dr && week.includes(to.date) && <span className="cd-carry" style={{ ...tone(dr.item), left: pct(week.indexOf(to.date) / 7), width: pct(Math.min(daysBetween(to.date, to.endDate) + 1, 7 - week.indexOf(to.date)) / 7) }}><b>{dr.item.title}</b> {dayShort(to.date)}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- week, 3 days, 2 days, day (C-122), with a second time zone (C-124) ----------

const H = 50; // px an hour
const hourMark = (h: number) => `${String(h).padStart(2, "0")}:00`;
export function DeskWeek({ start, n, today, items, selected, folded, setFolded, onOpen, onAdd, onDrop, onDay: openDay }: {
  start: string; n: number; today: string; items: Item[]; selected: string | null; folded: boolean; setFolded: (f: boolean) => void; onOpen: Open; onAdd: (date: string, start?: string, end?: string) => void; onDrop: Drop; onDay: (day: string) => void;
}) {
  const days = Array.from({ length: n }, (_, i) => addDays(start, i));
  const now = useNow();
  const click = useDragClick();
  const scroller = useRef<HTMLDivElement>(null);
  const cols = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const prefs = useQuery(api.prefs.mine, {}) as Record<string, unknown> | undefined;
  const zone = secondZone(prefs?.calendar);
  // Opens on the working day; if it's earlier or later than that shows, on now. Going a week on or back keeps the place.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const at = (nowLocal().min / 60) * H, top = 7 * H - 10;
    el.scrollTop = at > top + 40 && at < top + el.clientHeight - 60 ? top : at - el.clientHeight / 2;
  }, []);

  type Drag = { item: Item; mode: "move" | "resize" | "bar"; x0: number; y0: number; moved: boolean; col0: number; span: Span };
  const [dr, setDr] = useState<Drag | null>(null);
  const colAt = (x: number, el: HTMLDivElement | null) => { const r = el!.getBoundingClientRect(); return Math.max(0, Math.min(n - 1, Math.floor(((x - r.left) / r.width) * n))); };
  // Press on empty time and drag to make an event for that range (15-minute steps, up or down); a click makes an hour.
  const [mk, setMk] = useState<{ day: string; m0: number; m1: number; y0: number; moved: boolean } | null>(null);
  const minAt = (y: number, el: HTMLElement) => Math.max(0, Math.min(24 * 60, ((y - el.getBoundingClientRect().top) / H) * 60));
  const rangeOf = (m: { m0: number; m1: number }) => {
    const lo = Math.min(m.m0, m.m1), hi = Math.max(m.m0, m.m1);
    const s = Math.min(24 * 60 - 15, Math.floor(lo / 15) * 15);
    return { s, e: Math.min(24 * 60 - 1, Math.max(s + 15, Math.ceil(hi / 15) * 15)) };
  };
  const mkDown = (day: string) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.target !== e.currentTarget || dr || e.pointerType === "touch") return;
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    e.currentTarget.setPointerCapture(e.pointerId);
    const m = minAt(e.clientY, e.currentTarget);
    setMk({ day, m0: m, m1: m, y0: e.clientY, moved: false });
  };
  const mkMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!mk) return;
    const moved = mk.moved || Math.abs(e.clientY - mk.y0) > 4;
    setMk({ ...mk, moved, m1: minAt(e.clientY, e.currentTarget) });
  };
  const mkUp = () => {
    if (!mk) return;
    const m = mk;
    setMk(null);
    if (!m.moved) return; // the click that follows adds an hour
    click.dragged();
    const { s, e } = rangeOf(m);
    onAdd(m.day, toHHMM(s), toHHMM(e));
  };
  const mkClick = (day: string) => (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || click.wasDrag()) return;
    onAdd(day, toHHMM(Math.min(23 * 60, Math.floor(minAt(e.clientY, e.currentTarget) / 15) * 15)));
  };
  const down = (x: Item, mode: Drag["mode"]) => (e: React.PointerEvent) => {
    if (!x.canDrag || e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDr({ item: x, mode, x0: e.clientX, y0: e.clientY, moved: false, col0: colAt(e.clientX, mode === "bar" ? strip.current : cols.current), span: { date: x.date, endDate: x.endDate, ...(x.start ? { start: x.start, end: x.end ?? x.start } : {}) } });
  };
  const moveP = (e: React.PointerEvent) => {
    if (!dr) return;
    const moved = dr.moved || Math.hypot(e.clientX - dr.x0, e.clientY - dr.y0) > 4;
    if (!moved) return;
    const it = dr.item;
    const shift = colAt(e.clientX, dr.mode === "bar" ? strip.current : cols.current) - dr.col0;
    const days_ = { date: addDays(it.date, shift), endDate: addDays(it.endDate, shift) };
    let span: Span;
    if (dr.mode === "bar" || !it.start) span = { ...days_, ...(it.start ? { start: it.start, end: it.end ?? undefined } : {}) };
    else {
      const delta = snap15(((e.clientY - dr.y0) / H) * 60);
      const s0 = toMin(it.start), e0 = toMin(it.end ?? it.start);
      if (dr.mode === "resize") span = { date: it.date, endDate: it.endDate, start: it.start, end: toHHMM(Math.max(s0 + 15, Math.min(24 * 60 - 1, snap15(e0 + delta)))) };
      else if (it.endDate !== it.date) span = { ...days_, start: it.start, end: it.end ?? undefined };
      else { const dur = e0 - s0; const s = Math.max(0, Math.min(24 * 60 - 15 - Math.max(0, dur - 15), s0 + delta)); span = { ...days_, start: toHHMM(s), end: toHHMM(Math.min(24 * 60 - 1, s + dur)) }; }
    }
    setDr({ ...dr, moved, span });
  };
  const up = () => {
    if (!dr) return;
    const d0 = dr;
    setDr(null);
    if (!d0.moved) return; // the click that follows opens it
    click.dragged();
    onDrop(d0.item, d0.span);
  };
  const open: Open = (x) => { if (!click.wasDrag()) onOpen(x); };
  const ghostOf = (x: Item) => !!dr?.moved && dr.item.key === x.key;
  const preview: Item | null = dr?.moved ? { ...dr.item, date: dr.span.date, endDate: dr.span.endDate, start: dr.span.start ?? null, end: dr.span.end ?? null, key: "preview" } : null;

  const placed = packDays(items.filter(isBar), days);
  const rows = placed.reduce((m, p) => Math.max(m, p.row + 1), 0);
  const FOLD = 3, canFold = rows > FOLD;
  const { shown, more } = fitRows(placed, n, folded && canFold ? FOLD : rows + 1);
  const carry = preview && dr!.mode === "bar" ? packDays([preview], days)[0] ?? null : null;
  const showNow = days.includes(now.date);
  return (
    <div className={cls("cdw", dr?.moved && "dragging", zone && "two")} style={{ "--cal-n": n } as React.CSSProperties} onPointerMove={moveP} onPointerUp={up} onPointerCancel={() => setDr(null)}>
      <div className="cdw-head">
        <div className="cdw-zones"><ZoneMenu zone={zone} day={start} prefs={prefs} /><span title="Central time">{zoneName(TZ, start)}</span></div>
        {days.map((day) => { const l = dayLine(day); return <button key={day} type="button" className={cls("cdw-dh", day === today && "today")} aria-label={`${dayShort(day)}: see the day`} onClick={() => openDay(day)}><span>{l.name}</span><b>{l.num}</b></button>; })}
      </div>
      <div className="cdw-strip">
        <div className="cdw-gut">{canFold && <button type="button" className="cdw-fold" aria-expanded={!folded} aria-label={folded ? "Show every all-day event" : "Fold the all-day events"} title={folded ? "Show all" : "Fold"} onClick={() => setFolded(!folded)}><Icon name={folded ? "chevron-down" : "chevron-up"} size={16} /></button>}</div>
        <div className="cdw-bars" ref={strip} style={{ height: Math.max(1, folded && canFold ? FOLD : rows) * 24 + 6 }}>
          {days.map((day, i) => <div key={day} data-cal-day={day} data-cal-loose="" className="cdw-bday" style={{ left: pct(i / n), width: pct(1 / n) }} onClick={(e) => { if (e.target === e.currentTarget && !click.wasDrag()) onAdd(day); }} />)}
          {shown.map((p) => <RowItem key={p.item.key} p={p} days={days} now={now} selected={selected === p.item.key} ghost={ghostOf(p.item)} onOpen={open} onDown={down(p.item, "bar")} />)}
          {more.map((k, c) => k > 0 && <button key={`m${c}`} type="button" className="cdm-more" style={{ left: pct(c / n), width: pct(1 / n), "--row": FOLD - 1 } as React.CSSProperties} aria-label={`${k} more on ${dayShort(days[c])}`} onClick={() => setFolded(false)}>{k} more</button>)}
          {carry && <span className="cd-carry" style={{ ...tone(carry.item), left: pct(carry.from / n), width: pct((carry.to - carry.from + 1) / n) }}><b>{carry.item.title}</b> {dayShort(dr!.span.date)}</span>}
        </div>
      </div>
      <div className="cdw-scroll" data-cal-scroll="" ref={scroller}>
        <div className="cdw-body" style={{ height: 24 * H }}>
          <div className="cdw-hours" aria-hidden>
            {Array.from({ length: 23 }, (_, i) => i + 1).map((h) => <span key={h} className={showNow && Math.abs(now.min - h * 60) < 16 ? "hid" : ""} style={{ top: h * H }}>{zone && <i>{zoneClock(zone, start, h * 60)}</i>}<b>{clock(hourMark(h), true)}</b></span>)}
            {showNow && <em style={{ top: (now.min / 60) * H }}>{clock(toHHMM(now.min))}</em>}
          </div>
          <div className="cdw-cols" ref={cols}>
            {days.map((day) => (
              <div key={day} data-cal-day={day} data-cal-hour={H} className={cls("cdw-col", dr?.moved && dr.mode !== "bar" && dr.span.date === day && "target")} onPointerDown={mkDown(day)} onPointerMove={mkMove} onPointerUp={mkUp} onPointerCancel={() => setMk(null)} onClick={mkClick(day)}>
                {layerDay(items, day).map(({ item: x, top, bottom, left, width, text, clear, z }) => {
                  const h = ((bottom - top) / 60) * H - 2, free = selected === x.key ? h : (clear / 60) * H - 2, /* opened, it lies on top of the rest */ short = h < 34, tight = !short && free < 34, draft = x.key === "draft";
                  const time = x.kind === "shoot" && !x.hasEnd ? `Call ${clock(x.start!, true)}` : clockRange(x.start!, x.end);
                  return (
                    <button key={x.key} type="button" {...(draft ? {} : holdAttrs(x))} title={[x.title, time, x.where].filter(Boolean).join(" · ")}
                      className={cls("cd-ev", short && "short", tight && "tight", isPast(x, now) && "past", selected === x.key && "sel", ghostOf(x) && "ghosted", x.canDrag && "grab", x.unanswered && "ask", draft && "draft")}
                      style={{ ...tone(x), top: (top / 60) * H + 1, height: h, left: pct(left), width: `calc(${pct(width)} - 6px)`, zIndex: selected === x.key ? 40 : z, "--tx": pct(text), "--lines": Math.max(1, Math.floor((Math.min(h, free) - 22) / 16)) } as React.CSSProperties}
                      onPointerDown={down(x, "move")} onClick={() => { if (!draft) open(x); }}>
                      <span className="tx"><b>{x.title}</b><small>{short || tight ? clock(x.start!, true) : time}</small>{x.where && !tight && Math.min(h, free) > 76 && <small className="at">{x.where}</small>}</span>
                      {x.canDrag && x.kind !== "post" && x.endDate === x.date && !draft && <i className="cd-grip" onPointerDown={down(x, "resize")} aria-hidden />}
                    </button>
                  );
                })}
                {preview && dr!.mode !== "bar" && layerDay([preview], day).map((p) => (
                  <div key="preview" className="cd-ev moving" style={{ ...tone(preview), top: (p.top / 60) * H + 1, height: ((p.bottom - p.top) / 60) * H - 2, left: 0, width: "calc(100% - 6px)" }}>
                    <span className="tx"><b>{preview.title}</b><small>{clockRange(preview.start!, preview.end)}</small></span>
                  </div>
                ))}
                {mk?.moved && mk.day === day && (() => { const { s, e } = rangeOf(mk); return (
                  <div className="cd-ev moving draft" style={{ "--c": "var(--accent)", top: (s / 60) * H + 1, height: Math.max(18, ((e - s) / 60) * H - 2), left: 0, width: "calc(100% - 6px)" } as React.CSSProperties}>
                    <span className="tx"><b>New event</b><small>{clockRange(toHHMM(s), toHHMM(e))}</small></span>
                  </div>); })()}
              </div>
            ))}
            {showNow && <i className="cdw-now" style={{ top: (now.min / 60) * H }} aria-hidden><b style={{ left: pct(days.indexOf(now.date) / n), width: pct(1 / n) }} /></i>}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------- year (Heston, Dec 22: "calendar still needs a year view") ----------

/** The year's twelve months together, today marked, like the iPhone app's Year view (C-080): the months themselves, not
 *  what's in them. A month's name opens it in Month view, a day opens that day. */
export function DeskYear({ anchor, today, onMonth, onDay: openDay }: { anchor: string; today: string; onMonth: (first: string) => void; onDay: (day: string) => void }) {
  return (
    <div className="cdy">
      {Array.from({ length: 12 }, (_, i) => `${anchor.slice(0, 4)}-${String(i + 1).padStart(2, "0")}-01`).map((first) => (
        <section key={first} className={cls("cdy-m", monthOf(first) === monthOf(today) && "now")} aria-label={monthTitle(first)}>
          <h2><button type="button" title={`Open ${monthTitle(first)}`} onClick={() => onMonth(first)}>{monthName(first)}</button></h2>
          <div className="cdp-days">
            {["S", "M", "T", "W", "T", "F", "S"].map((w, i) => <span key={i} aria-hidden>{w}</span>)}
            {monthGrid(first).map((day) => (monthOf(day) !== monthOf(first) ? <i key={day} /> : <button key={day} type="button" className={cls(day === today && "today")} aria-label={dayShort(day)} aria-current={day === today ? "date" : undefined} onClick={() => openDay(day)}><b>{dayNum(day)}</b></button>))}
          </div>
        </section>
      ))}
    </div>
  );
}

/** C-124: the + at the top of the hours adds a second time zone; its name there changes it or takes it off. */
function ZoneMenu({ zone, day, prefs }: { zone: string | null; day: string; prefs: Record<string, unknown> | undefined }) {
  const setPref = useMutation(api.prefs.set);
  const [toast, show] = useToast();
  const cal = (prefs?.calendar && typeof prefs.calendar === "object" ? prefs.calendar : {}) as Record<string, unknown>;
  const save = async (z: string | null) => { try { await setPref({ key: "calendar", value: { ...cal, zones: z ? [z] : [] } }); } catch (e) { show(errText(e)); } };
  if (!prefs) return <span />;
  return <>
    <Menu label="Second time zone" className="cd-zmenu" trigger={(p) => <button {...p} type="button" className={cls("cdw-zone", !zone && "add")} aria-label={zone ? `Second time zone: ${zoneName(zone, day)}. Change it` : "Add a second time zone"} title={zone ? "Change the second time zone" : "Add a second time zone"}>{zone ? zoneName(zone, day) : <Icon name="plus" size={14} />}</button>}>
      {[...ZONES, ...(zone && !ZONES.some(([z]) => z === zone) ? [[zone, zone.split("/").pop()!.replace(/_/g, " ")] as [string, string]] : [])].map(([z, name]) => <MenuItem key={z} checked={z === zone} kbd={zoneName(z, day)} onSelect={() => void save(z)}>{name}</MenuItem>)}
      {zone && <><MenuSep /><MenuItem onSelect={() => void save(null)}>Remove second time zone</MenuItem></>}
    </Menu>{toast}
  </>;
}

// ---------- the panel on the left (C-121) ----------

export function CalPanel({ d, anchor, shown, today, layers, setLayers, social, onCal, mayShow, only, platforms, onPick, onFold, foot }: {
  d: Data | undefined; anchor: string; shown: { from: string; to: string } | null; today: string; layers: Layers; setLayers: (l: Layers) => void; social?: boolean; onPick: (day: string) => void; onFold: () => void; foot?: React.ReactNode;
  /** In a part of WP (C-174): shows or hides a calendar there, leaving the main calendar's own choice alone. */ onCal?: (id: string, on: boolean) => void;
  /** With onCal: whether this person can show a calendar there (one someone else hid can't be). */ mayShow?: (id: string) => boolean;
  /** They can't open the main calendar: only this part's own things. */ only?: Part;
  /** Marketing: a switch for each place posts go. */ platforms?: { on: Record<Platform, boolean>; set: (p: Record<Platform, boolean>) => void };
}) {
  const setShown = useMutation(api.calendarSync.setShown);
  const setExtra = useMutation(api.calendarAccounts.setCalendar);
  const prefs = useQuery(api.prefs.mine, {}) as Record<string, unknown> | undefined;
  const { perms, team, role } = usePerms();
  const [toast, show] = useToast();
  const run = useCallback(async (f: () => Promise<unknown>) => { try { await f(); } catch (e) { show(errText(e)); } }, [show]);
  const cal = (prefs?.calendar && typeof prefs.calendar === "object" ? prefs.calendar : {}) as { calendar?: unknown };
  const all = d ? [...d.conn.calendars, ...d.extra.flatMap((a) => a.calendars)] : [];
  const def = typeof cal.calendar === "string" && all.some((c) => c.id === cal.calendar) ? cal.calendar : d?.conn.picked ?? null;
  const off = d?.conn.state !== "ok";
  const layer = (k: keyof Layers, name: string, color: string) => <CalRow key={k} name={name} color={color} ring={k === "tasks"} on={!!layers[k]} onChange={(on) => setLayers({ ...layers, [k]: on })} />;
  return (
    <aside className="cdk-panel" aria-label="Calendars">
      <PanelMonth anchor={anchor} shown={shown} today={today} onPick={onPick} onFold={onFold} />
      {canOpen("/settings/calls", perms, team, role) && <a className="cdp-link" {...linkProps("/settings/calls")}><Icon name="link" size={16} /><span>Scheduling</span></a>}
      {platforms && <div className="cdp-group"><h3>Social posts</h3>
        {PLATFORMS.map((p) => <CalRow key={p} name={platformWord(p)} mark={<Mark platform={p} size={16} />} color="var(--tag-blue-fg)" on={platforms.on[p] && !!layers.social} onChange={(on) => platforms.set({ ...platforms.on, ...(layers.social ? {} : Object.fromEntries(PLATFORMS.map((x) => [x, false]))), [p]: on })} />)}
        <p className="cdp-key">{POST_KEY.map(([name, c]) => <span key={name} style={{ "--c": c } as React.CSSProperties}>{name}</span>)}</p>
      </div>}
      {!(only === "marketing") && <div className="cdp-group"><h3>WP</h3>
        {!only && <>{layer("shoots", "Shoots", "var(--cal-shoot)")}{layer("dates", "Edit dates", "var(--cal-date)")}{layer("projects", "Projects", "var(--tag-orange-fg)")}</>}{layer("tasks", "Tasks", "var(--border-heavy)")}{social && !platforms && layer("social", "Social posts", "var(--tag-blue-fg)")}
      </div>}
      {!!d?.conn.calendars.length && <div className="cdp-group"><h3 title={d.conn.email ?? undefined}>{d.conn.email ?? "Google Calendar"}</h3>
        {d.conn.calendars.map((c) => <CalRow key={c.id} name={c.name} color={colorVar(c.color)} on={c.on} first={c.id === def} disabled={off || (!!onCal && !mayShow?.(c.id))} onChange={(on) => (onCal ? onCal(c.id, on) : void run(() => setShown({ calendarId: c.id, on })))} />)}
      </div>}
      {d?.extra.filter((a) => a.calendars.length).map((a) => (
        <div key={a.id} className="cdp-group"><h3 title={a.email}>{a.email}{a.provider === "apple" ? " · Apple" : ""}</h3>
          {a.disconnected && <a className="cdp-note" {...linkProps("/settings/calendar")}>Disconnected. Reconnect it</a>}
          {a.calendars.map((c) => <CalRow key={c.id} name={c.name} color={colorVar(c.color)} on={c.on} first={c.id === def} disabled={a.disconnected || (onCal ? !mayShow?.(c.id) : !a.mine)} onChange={(on) => (onCal ? onCal(c.id, on) : void run(() => setExtra({ calendarId: c.id, on })))} />)}
        </div>
      ))}
      {canOpen("/settings/calendar", perms, team, role) && <a className="cdp-link quiet" {...linkProps("/settings/calendar")}><Icon name="plus" size={16} /><span>Add calendar account</span></a>}
      {foot}
      {toast}
    </aside>
  );
}

/** What a post's color says about it (model.ts toneOf). */
const POST_KEY: Array<[string, string]> = [["Drafting or posted", "var(--tag-gray-fg)"], ["In review", "var(--tag-orange-fg)"], ["Approved", "var(--tag-green-fg)"], ["Scheduled", "var(--tag-blue-fg)"], ["Time to post", "var(--tag-red-fg)"]];
function CalRow({ name, color, ring, mark, on, first, disabled, onChange }: { name: string; color: string; ring?: boolean; mark?: React.ReactNode; on: boolean; first?: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={`Show ${name}`} title={on ? `Hide ${name}` : `Show ${name}`} disabled={disabled} className={cls("cdp-row", !on && "hid")} onClick={() => onChange(!on)}>
      {mark ?? <i className={cls("sq", ring && "ring", first && "def")} style={{ "--c": color } as React.CSSProperties} aria-hidden />}<span className="nm">{name}</span>
      {first && on && <small>Default</small>}{!on && <Icon name="eye-off" size={16} />}{on && <Icon name="eye" size={16} className="peek" />}
    </button>
  );
}

function PanelMonth({ anchor, shown, today, onPick, onFold }: { anchor: string; shown: { from: string; to: string } | null; today: string; onPick: (d: string) => void; onFold: () => void }) {
  const [m, setM] = useState(firstOfMonth(anchor)); // the arrows look ahead without moving the calendar
  useEffect(() => { setM(firstOfMonth(anchor)); }, [anchor]);
  const days = monthGrid(m);
  const months = Array.from({ length: 49 }, (_, i) => addMonths(today, i - 24));
  if (!months.includes(m)) months.push(m);
  return (
    <div className="cdp-month">
      <div className="cdp-mhead">
        <IconButton icon="panel-right" label="Hide the calendar panel" className="sm flip" onClick={onFold} />
        <label><span>{monthTitle(m)}</span><select aria-label="Go to a month" value={m} onChange={(e) => onPick(e.target.value)}>{months.map((x) => <option key={x} value={x}>{monthTitle(x)}</option>)}</select></label>
        <IconButton icon="chevron-up" label="Previous month" className="sm" onClick={() => setM(addMonths(m, -1))} /><IconButton icon="chevron-down" label="Next month" className="sm" onClick={() => setM(addMonths(m, 1))} />
      </div>
      <div className="cdp-days">
        {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((w) => <span key={w}>{w}</span>)}
        {days.map((day, i) => {
          const lit = !!shown && day >= shown.from && day <= shown.to;
          return <button key={day} type="button" className={cls(day === today && "today", monthOf(day) !== monthOf(m) && "out", lit && "lit", lit && (day === shown!.from || i % 7 === 0) && "l", lit && (day === shown!.to || i % 7 === 6) && "r")} aria-label={dayShort(day)} onClick={() => onPick(day)}><b>{dayNum(day)}</b></button>;
        })}
      </div>
    </div>
  );
}
