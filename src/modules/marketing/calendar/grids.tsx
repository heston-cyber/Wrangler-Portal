// Marketing › Calendar's month, week, agenda and phone month (MK3; Figma D9, D10, P3). Posts are links to their page in the
// Planner; shoots, dates, projects, tasks and Google events are here only to plan around, and open where they live.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { PLATFORM_NAMES } from "../../../../convex/lib/posts";
import { Icon } from "../../../ui/Icon";
import { linkProps } from "../../../lib/router";
import { addDays, clock, dayNum, dayShort, layoutDay, markOn, nowLocal, onDay, tiny, toHHMM, toMin, weekday, type Item } from "../../production/calendarModel";
import { colorVar } from "../../production/Calendar";
import { Mark, Marks, Pic, StatusTag, nameOf, needs, nowOf, overdue, postHref, timeText, whenText, type Row } from "../planner/parts";
import { inMonth, linesOf, onOne, onThisDay, shownPlaces, spot, toneOf, weeksOf, type Shown } from "./model";
import type { Dragging } from "./drag";

type Grab = (post: Row, tray?: boolean) => (e: React.PointerEvent<HTMLElement>) => void;
type View = { today: string; posts: Row[]; items: Item[]; shown: Shown; dr: Dragging | null; grab: Grab; opens: Opens; onAdd: (day: string, time?: string) => void };
const HOUR = 60; // pixels
const LINES = 4;  // a day's lines in the month before "more"

/** "Thu, Dec 24" (today too, unlike whenText). */
export const dayPlain = (day: string) => dayShort(day).replace(/^(\w+) /, "$1, ");
/** Where an item opens for this person; null: a page they may not open, so it is only a line. */
type Opens = (x: Item) => string | null;
const to = (href: string | null) => (href ? linkProps(href) : {});
const said = (p: Row) => [nameOf(p), p.places.map((x) => PLATFORM_NAMES[x.platform]).join(", "), whenText(spot(p), { weekday: true }), needs(p, false)].filter(Boolean).join(" · ");
const canGo = (dr: Dragging | null) => !!dr?.over && !dr.no;

function ItemChip({ x, day, opens }: { x: Item; day: string; opens: Opens }) {
  const mark = markOn(x, day);
  return <a {...to(opens(x))} className="mcal-other" style={{ "--c": colorVar(x.color) } as React.CSSProperties} title={`${x.title}${x.start ? ` · ${clock(x.start)}` : ""}${mark ? ` · ${mark.label}` : ""}`} draggable={false}><i />{x.start && x.date === day ? `${tiny(x.start)} ` : ""}{x.title}</a>;
}

/** Month: a line for each platform a post goes to, in the colour of its status. */
export function Month({ anchor, today, posts, items, shown, dr, grab, opens, onAdd, onMore }: View & { anchor: string; onMore: (day: string) => void }) {
  const days = weeksOf(anchor);
  return (
    <div className={`mcal-month${dr ? " dragging" : ""}`}>
      <div className="wk" aria-hidden>{["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"].map((w) => <span key={w}>{w}</span>)}</div>
      <div className="days">
        {days.map((day) => {
          const target = dr?.over?.day === day, here = target && canGo(dr);
          const lines = [
            ...onThisDay(posts, day).flatMap((p) => linesOf(p, shown).map((on) => ({ key: `${p._id}:${on}`, node: (
              <a key={`${p._id}:${on}`} {...linkProps(postHref(p._id))} className={`mcal-chip t-${toneOf(onOne(p, on))}${dr?.post._id === p._id ? " ghost" : ""}${p.status === "posted" ? "" : " grab"}`} title={said(p)} draggable={false} onPointerDown={grab(p)} onDragStart={(e) => e.preventDefault()}>
                {onOne(p, on).status === "posted" ? <Icon name="check" size={14} /> : overdue(onOne(p, on)) ? <Icon name="alert" size={14} /> : null}
                {on && <Mark platform={on} size={12} />}{spot(p).time && <span className="tm">{tiny(spot(p).time!)}</span>}<span className="tt">{nameOf(p)}</span>
              </a>) }))),
            ...items.filter((x) => onDay(x, day)).map((x) => ({ key: x.key, node: <ItemChip key={x.key} x={x} day={day} opens={opens} /> })),
          ];
          const room = lines.length > LINES ? LINES - 1 : LINES;
          return (
            <div key={day} data-cal-day={day} className={`dcell${inMonth(day, anchor) ? "" : " out"}${here ? " over" : ""}`} onClick={(e) => { if (e.target === e.currentTarget && day >= today) onAdd(day); }}>
              <span className={`n${day === today ? " today" : ""}`} aria-label={dayPlain(day)}>{dayNum(day)}</span>
              {lines.slice(0, room).map((l) => l.node)}
              {lines.length > room && <button type="button" className="nmore" onClick={() => onMore(day)}>+{lines.length - room} more</button>}
              {here && <span className="dslot">{dr!.tray ? "Drop to schedule" : "Drop here"}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Block({ p, shown, time, className = "" }: { p: Row; shown: Shown; time: string | null; className?: string }) {
  const on = shownPlaces(p, shown);
  return <><span className={`top ${className}`}>{p.status === "posted" ? <Icon name="check" size={14} /> : overdue(p) ? <Icon name="alert" size={14} /> : null}<Marks places={on.map((platform) => ({ platform }))} size={12} />{time && <span>{timeText(time).replace(/ [AP]M$/, "")}</span>}</span><b>{nameOf(p)}</b></>;
}

/** Week: a block for each post at its time; what has no time yet is in the row above the hours. */
export function Week({ start, today, posts, items, shown, dr, grab, opens, onAdd }: View & { start: string }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const box = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(nowLocal);
  useEffect(() => { const t = setInterval(() => setNow(nowLocal()), 60_000); return () => clearInterval(t); }, []);
  // Opens at 8 AM, or on the first post of the early morning. (One set for the middle of the night is a scroll away.)
  const early = posts.filter((p) => { const x = spot(p); return x.time && x.day && x.day >= start && x.day <= days[6]!; }).map((p) => Math.floor(toMin(spot(p).time!) / 60)).filter((h) => h >= 5);
  const first = Math.min(8, ...early);
  const opened = useRef<string | null>(null);
  useLayoutEffect(() => { const k = `${start}:${posts.length > 0}`; if (box.current && opened.current !== k) { opened.current = k; box.current.scrollTop = first * HOUR; } }, [start, first, posts.length]);
  const asItem = (p: Row): Item => { const s = spot(p), m = toMin(s.time!); return { key: p._id, kind: "event", title: nameOf(p), date: s.day!, endDate: s.day!, start: s.time!, end: toHHMM(m + 54), color: 0, where: null, source: "", guests: [], canDrag: true, ref: {} }; };
  const loose = days.map((day) => ({ day, posts: onThisDay(posts, day).filter((p) => !spot(p).time), items: items.filter((x) => !x.start && onDay(x, day)) }));
  const go = canGo(dr) ? dr!.over! : null;
  return (
    <div className="mcal-week">
      <div className="head"><span />{days.map((day) => <span key={day} className={day === today ? "today" : ""}><small>{weekday(day)}</small><b>{dayNum(day)}</b></span>)}</div>
      {(loose.some((l) => l.posts.length || l.items.length)) && (
        <div className="loose"><span className="lbl">No time</span>{loose.map((l) => (
          <div key={l.day} data-cal-day={l.day} data-cal-loose="" className={go && !go.timed && go.day === l.day ? "over" : ""}>
            {l.posts.map((p) => <a key={p._id} {...linkProps(postHref(p._id))} className={`mcal-chip t-${toneOf(p)}${dr?.post._id === p._id ? " ghost" : ""}${p.status === "posted" ? "" : " grab"}`} title={said(p)} draggable={false} onPointerDown={grab(p)} onDragStart={(e) => e.preventDefault()}><Marks places={shownPlaces(p, shown).map((platform) => ({ platform }))} size={12} /><span className="tt">{nameOf(p)}</span></a>)}
            {l.items.map((x) => <ItemChip key={x.key} x={x} day={l.day} opens={opens} />)}
          </div>
        ))}</div>
      )}
      <div className="scroll" ref={box} data-cal-scroll>
        <div className="body" style={{ height: 24 * HOUR }}>
          <div className="hours" aria-hidden>{Array.from({ length: 24 }, (_, h) => <span key={h} style={{ top: h * HOUR }}>{clock(`${String(h).padStart(2, "0")}:00`, true)}</span>)}</div>
          {days.map((day) => {
            const mine = onThisDay(posts, day).filter((p) => spot(p).time), byId = new Map(mine.map((p) => [p._id as string, p]));
            const laid = layoutDay([...mine.map(asItem), ...items.filter((x) => x.start)], day);
            const at = go?.timed && go.day === day ? go : null;
            return (
              <div key={day} data-cal-day={day} data-cal-hour={HOUR} className={`col${at ? " over" : ""}`} onClick={(e) => {
                if (e.target !== e.currentTarget || day < today) return;
                const m = Math.floor(((e.clientY - e.currentTarget.getBoundingClientRect().top) / HOUR) * 2) * 30;
                onAdd(day, toHHMM(m));
              }}>
                {laid.map(({ item: x, top, bottom, col, cols }) => {
                  const p = byId.get(x.key), style = { top: (top / 60) * HOUR + 2, height: Math.max(20, ((bottom - top) / 60) * HOUR - 2), left: `calc(${(col / cols) * 100}% + 2px)`, width: `calc(${100 / cols}% - 4px)` };
                  if (!p) return <a key={x.key} {...to(opens(x))} className="mcal-block other" style={{ ...style, "--c": colorVar(x.color) } as React.CSSProperties} title={`${x.title} · ${clock(x.start!)}`} draggable={false}><b>{x.title}</b></a>;
                  return <a key={x.key} {...linkProps(postHref(p._id))} className={`mcal-block t-${toneOf(p)}${dr?.post._id === p._id ? " ghost" : ""}${p.status === "posted" ? "" : " grab"}${cols > 1 ? " thin" : ""}`} style={style} title={said(p)} draggable={false} onPointerDown={grab(p)} onDragStart={(e) => e.preventDefault()}><Block p={p} shown={shown} time={spot(p).time} /></a>;
                })}
                {at && <div className={`mcal-block held t-${dr!.tray ? "blue" : toneOf(dr!.post)}`} style={{ top: (toMin(at.time!) / 60) * HOUR + 2, height: 52, left: 2, right: 2 }}><em>{dayPlain(day)} · {timeText(at.time!)}</em><Block p={dr!.post} shown={shown} time={at.time} /></div>}
                {day === today && <i className="now" style={{ top: (now.min / 60) * HOUR }} aria-hidden />}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** One post as a row: the agenda, and the phone's day. */
export function PostLine({ p }: { p: Row }) {
  const late = overdue(p), s = spot(p);
  const where = p.places.map((x) => PLATFORM_NAMES[x.platform]).join(", ");
  return (
    <a {...linkProps(postHref(p._id))} className={`mcal-row${late ? " late" : ""}`}>
      {late ? <Icon name="alert" size={16} className="al" /> : <Pic src={p.thumb} kind={p.kind} className="sq" />}
      <span className="txt"><b>{nameOf(p)}</b><small>{[s.time ? timeText(s.time) : "No time yet", late ? (nowOf(p) === "failed" ? "Didn't post" : "Time to post") : where].filter(Boolean).join(" · ")}</small></span>
      {!late && <StatusTag status={p.status} now={nowOf(p)} />}<Icon name="chevron-right" size={16} className="chev" />
    </a>
  );
}
function ItemLine({ x, opens }: { x: Item; opens: Opens }) {
  return <a {...to(opens(x))} className="mcal-row other" style={{ "--c": colorVar(x.color) } as React.CSSProperties}><i /><span className="txt"><b>{x.title}</b><small>{[x.start ? clock(x.start) : "All day", x.kind === "event" ? x.source : x.kind === "date" ? x.ref.label : null].filter(Boolean).join(" · ")}</small></span>{opens(x) && <Icon name="chevron-right" size={16} className="chev" />}</a>;
}

/** Agenda: each day with something on it, in a list. */
export function Agenda({ from, to: last, today, posts, items, opens, empty }: { from: string; to: string; today: string; posts: Row[]; items: Item[]; opens: Opens; empty: string }) {
  const days: string[] = [];
  for (let d = from; d <= last; d = addDays(d, 1)) if (posts.some((p) => spot(p).day === d) || items.some((x) => onDay(x, d))) days.push(d);
  if (!days.length) return <p className="mcal-none">{empty}</p>;
  return <div className="mcal-agenda">{days.map((day) => (
    <section key={day} aria-label={dayPlain(day)}>
      <h3 className={day === today ? "today" : ""}>{dayPlain(day)}{day === today ? " · Today" : ""}</h3>
      {onThisDay(posts, day).map((p) => <PostLine key={p._id} p={p} />)}
      {items.filter((x) => onDay(x, day)).map((x) => <ItemLine key={x.key} x={x} opens={opens} />)}
    </section>
  ))}</div>;
}

/** The phone's month: a dot for each post, in its colour. */
export function PhoneMonth({ anchor, today, picked, posts, onPick }: { anchor: string; today: string; picked: string; posts: Row[]; onPick: (day: string) => void }) {
  return (
    <div className="mcal-pmonth" role="group" aria-label="Pick a day">
      {["S", "M", "T", "W", "T", "F", "S"].map((w, i) => <span key={i} className="wd" aria-hidden>{w}</span>)}
      {weeksOf(anchor).map((day) => {
        const here = onThisDay(posts, day);
        return (
          <button key={day} type="button" className={`${inMonth(day, anchor) ? "" : "out"}${day === today ? " today" : ""}`} aria-pressed={day === picked} aria-label={`${dayPlain(day)}${here.length ? `, ${here.length} post${here.length === 1 ? "" : "s"}` : ""}`} onClick={() => onPick(day)}>
            <b>{dayNum(day)}</b><span className="dots">{here.slice(0, 4).map((p) => <i key={p._id} className={`t-${toneOf(p)}`} />)}</span>
          </button>
        );
      })}
    </div>
  );
}
