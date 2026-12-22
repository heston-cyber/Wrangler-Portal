// Marketing › Calendar (MK3, Dec 22; Figma D9 month, D10 week and P3 phone, light and dark): every post on its day. Drag a
// post to move it, or drag an approved one in from Unscheduled to put it on the schedule; both can be undone. The switches
// on the right are kept in this browser, for this business. What else is on (shoots, dates, projects, tasks, Google) comes
// from Production › Calendar's own query, for people who may open that, and only to plan around: nothing here changes it.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { PLATFORMS, type Platform, type Status } from "../../../../convex/lib/posts";
import { Button, ButtonLink, DialogHeader, PageHeader, PillTabs, SkeletonRows } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { Modal, useIsNarrow } from "../../../ui/kit";
import { errLine } from "../../../ui/hold";
import { useActToast, type ActToast } from "../../../ui/holdDrag";
import { Sep, TopBar } from "../../../shell/Shell";
import { linkProps } from "../../../lib/router";
import { placeKey } from "../../../lib/place";
import { canOpen, usePerms } from "../../../lib/teamAccess";
import { addDays, monthTitle, nowLocal, startOfWeek, weekTitle, type Item } from "../../production/calendarModel";
import { colorVar, toItems, type Data } from "../../production/Calendar";
import { clockText } from "../../../lib/format";
import { NewPost } from "../planner/NewPost";
import { Mark, Marks, Pic, StatusTag, nameOf, postHref, timeText, type Row } from "../planner/parts";
import type { MarketingPageProps } from "../live";
import { FIRST, NOON, dayIn, daysOf, dropTime, firstOfMonth, firstOpen, inMonth, isShown, isView, itemPages, onThisDay, others, planDrop, platformWord, readShown, stepFrom, whyNotThere, type Portal, type Shown, type View } from "./model";
import { Agenda, Month, PhoneMonth, PostLine, Week, dayPlain } from "./grids";
import { useCalendarDrag, type Drop } from "./drag";
import "../planner/planner.css";
import "./calendar.css";

const VIEW = "wp.mcal.view", SHOWN = "wp.mcal.shown";
const kept = (k: string) => { try { return localStorage.getItem(placeKey(k)); } catch { return null; } };
const keep = (k: string, v: string) => { try { localStorage.setItem(placeKey(k), v); } catch { /* not kept */ } };

export default function MarketingCalendar({ params }: MarketingPageProps) {
  const narrow = useIsNarrow();
  const { perms, team, role } = usePerms();
  const opens = (x: Item) => firstOpen(itemPages(x), (path) => canOpen(path, perms, team, role));
  const today = nowLocal().date;
  const [view, setViewRaw] = useState<View>(() => { const v = params.get("view") ?? kept(VIEW); return isView(v) ? v : "month"; });
  const setView = (v: View) => { setViewRaw(v); keep(VIEW, v); };
  const [anchor, setAnchor] = useState(today), [chosen, setPicked] = useState(today);
  const picked = dayIn(chosen, anchor, today); // the phone month's day
  const [shown, setShownRaw] = useState<Shown>(() => readShown(kept(SHOWN)));
  const setShown = (s: Shown) => { setShownRaw(s); keep(SHOWN, JSON.stringify(s)); };
  const layers = narrow ? FIRST : shown; // a phone has no switches: it shows every post
  const { from, to } = useMemo(() => daysOf(view, anchor), [view, anchor]);
  const board = useQuery(api.posts.range, { from, to });
  // The last answer stays up while the next month loads, so the page never blinks back to nothing.
  const [seen, setSeen] = useState(board);
  if (board && board !== seen) setSeen(board);
  const data = board ?? seen;
  const answer = useQuery(api.calendarSync.range, !narrow && (perms.shoots || perms.production) ? { from, to } : "skip");
  const [had, setHad] = useState(answer);
  if (answer && answer !== had) setHad(answer);
  const portal = answer ?? had;
  const items = useMemo(() => (portal && others(layers) ? portalItems(portal, layers) : []), [portal, layers]);
  const [adding, setAdding] = useState<{ day?: string; time?: string } | null>(null), [dating, setDating] = useState<Row | null>(null);
  const [toast, say] = useActToast();
  const moves = useMoves(say);
  const all = useMemo(() => moves.over(data?.posts ?? [], data?.waiting ?? []), [data, moves]);
  const posts = useMemo(() => all.posts.filter((p) => isShown(p, layers)), [all.posts, layers]);
  const { dr, grab } = useCalendarDrag(moves.drop);

  const go = (n: number) => setAnchor(stepFrom(view, anchor, n));
  const pick = (day: string) => { setPicked(day); if (!inMonth(day, anchor)) setAnchor(day); };
  const title = view === "week" ? weekTitle(startOfWeek(anchor)) : monthTitle(anchor);
  const what = view === "week" ? "week" : "month";
  const arrow = (n: 1 | -1) => <button className="btn ghost sm cal-arrow" type="button" aria-label={n < 0 ? `Previous ${what}` : `Next ${what}`} onClick={() => go(n)}><Icon name={n < 0 ? "arrow-left" : "arrow-right"} size={16} /></button>;
  const views = <PillTabs label="Calendar view" value={view} onChange={setView} items={[{ key: "month", label: "Month" }, { key: "week", label: "Week" }, { key: "agenda", label: "Agenda" }]} />;
  const shared = { today, posts, items, shown: layers, dr, grab, opens, onAdd: (day: string, time?: string) => setAdding({ day, time }) };
  const agenda = <Agenda from={from} to={to} today={today} posts={posts} items={items} opens={opens} empty={board === undefined ? "Loading…" : view === "week" ? "No posts this week." : anchor === firstOfMonth(anchor) ? `No posts in ${monthTitle(anchor)}.` : `No more posts in ${monthTitle(anchor)}.`} />;
  const tray = <Tray posts={all.waiting} more={!!data?.moreWaiting} dragging={dr?.tray ? dr.post._id : null} grab={grab} onDate={setDating} narrow={narrow} />;
  return (
    <>
      <TopBar><a {...linkProps("/marketing")}>Marketing</a><Sep /><span className="here">Calendar</span></TopBar>
      <div className={`wp-page mcal${dr ? " is-dragging" : ""}${dr?.no ? " not-there" : ""}`}>
        <PageHeader title="Calendar" sub={narrow ? `Social posts · ${title}` : "Every post on its day. Drag a post to move it, or drag one in from Unscheduled."} actions={<>
          {!narrow && <ButtonLink to="/marketing/planner" size="sm" icon="list">Planner</ButtonLink>}
          <Button variant="primary" icon="plus" size="sm" onClick={() => setAdding(narrow && view === "month" && picked >= today ? { day: picked } : {})}>New post</Button>
        </>} />
        {data === undefined ? <SkeletonRows n={6} label="Loading the calendar" /> : narrow ? (
          <>
            {views}
            <div className="mcal-pnav">{arrow(-1)}<b>{title}</b>{arrow(1)}</div>
            {view === "month" ? <>
              <PhoneMonth anchor={anchor} today={today} picked={picked} posts={posts} onPick={pick} />
              <section className="mcal-day" aria-label={dayPlain(picked)}>
                <h3 className="today">{dayPlain(picked)}</h3>
                {onThisDay(posts, picked).map((p) => <PostLine key={p._id} p={p} />)}
                {!onThisDay(posts, picked).length && <p className="mcal-none">Nothing on this day.</p>}
              </section>
            </> : agenda}
            {all.waiting.length > 0 && tray}
          </>
        ) : (
          <div className="mcal-cols">
            <section className="main" aria-label="Calendar">
              <div className="mcal-bar">{views}<span className="sp" />{arrow(-1)}<button className="btn sm" type="button" onClick={() => setAnchor(today)}>Today</button>{arrow(1)}<h2>{title}</h2></div>
              {view === "month" ? <Month anchor={anchor} {...shared} onMore={(day) => { setAnchor(day); setView("agenda"); }} /> : view === "week" ? <Week start={startOfWeek(anchor)} {...shared} /> : agenda}
              {data.more && <p className="mcal-none">Only some of these posts are shown. Look at a week to see the rest.</p>}
            </section>
            <aside className="rail">{tray}<Switches shown={shown} set={setShown} portal={portal ?? null} /></aside>
          </div>
        )}
      </div>
      {dr && !(dr.over?.timed && !dr.no) && <div className={`mcal-float${dr.no ? " no" : ""}`} style={{ left: dr.x + 12, top: dr.y + 10 }} aria-hidden><Marks places={dr.post.places} size={12} />{dr.no ?? nameOf(dr.post)}</div>}
      {adding && <NewPost day={adding.day} time={adding.time} onClose={() => setAdding(null)} />}
      {dating && <PickDate post={dating} first={narrow && view === "month" && picked > today ? picked : addDays(today, 1)} onClose={() => setDating(null)} onPick={(day, time) => moves.schedule(dating, day, time)} />}
      {toast}
    </>
  );
}

/** Everything else that's on, for the switches that are on. */
function portalItems(d: Data, s: Shown): Item[] {
  const on = new Set(s.cals);
  return toItems({ ...d, events: d.events.filter((e) => on.has(e.calendarId)) } as Data, { shoots: s.shoots, dates: s.dates, projects: s.projects, tasks: s.tasks });
}

// ---------- moving ----------
type Now = { day: string | null; time: string | null; status: Status };
/** What was dropped shows where it was dropped while it saves; if the server says no, it goes back and says why. */
function useMoves(say: (t: ActToast) => void) {
  const update = useMutation(api.posts.update), put = useMutation(api.posts.schedule);
  const [saving, setSaving] = useState<Record<string, Now>>({});
  return useMemo(() => {
    const save = async (id: string, now: Now, run: () => Promise<unknown>) => {
      setSaving((s) => ({ ...s, [id]: now }));
      try { await run(); return true; } catch (e) { say({ text: errLine(e) }); return false; }
      finally { setSaving((s) => { const { [id]: mine, ...rest } = s; return mine === now ? rest : s; }); }
    };
    const undo = (p: Row, was: Now) => () => void save(p._id, was, () => update({ postId: p._id, day: was.day, time: was.time }));
    const schedule = async (p: Row, day: string, time: string) => {
      if (await save(p._id, { day, time, status: "scheduled" }, () => put({ postId: p._id, day, time })))
        say({ text: `Scheduled ${nameOf(p)} for ${dayPlain(day)}, ${timeText(time)}`, acts: [{ label: "Undo", run: undo(p, { day: p.day, time: p.time, status: "approved" }) }] });
    };
    const drop = (p: Row, tray: boolean, to: Drop) => {
      const plan = planDrop(p, tray, to, nowLocal());
      if ("no" in plan) { say({ text: plan.no }); return; }
      if ("stay" in plan) return;
      const { save: { day, time }, undo: was } = plan;
      if (tray) { void schedule(p, day, time!); return; }
      void save(p._id, { day, time, status: p.status }, () => update({ postId: p._id, day, time })).then((ok) => {
        if (ok) say({ text: `Moved ${nameOf(p)} to ${dayPlain(day)}${time ? `, ${timeText(time)}` : ""}`, ...(was ? { acts: [{ label: "Undo", run: undo(p, { ...was, status: p.status }) }] } : {}) });
      });
    };
    const over = (posts: Row[], waiting: Row[]) => {
      const rows = [...posts, ...waiting.filter((w) => !posts.some((p) => p._id === w._id))].map((p): Row => { const s = saving[p._id]; return s ? { ...p, ...s, at: s.day && s.time ? Date.now() + 60_000 : null } : p; });
      return { posts: rows.filter((p) => p.day || p.status === "posted"), waiting: rows.filter((p) => !p.day && p.status === "approved") };
    };
    return { schedule, drop, over };
  }, [saving, say, update, put]);
}

// ---------- the right side ----------
function Tray({ posts, more, dragging, grab, onDate, narrow }: { posts: Row[]; more: boolean; dragging: string | null; grab: (p: Row, tray?: boolean) => (e: React.PointerEvent<HTMLElement>) => void; onDate: (p: Row) => void; narrow: boolean }) {
  return (
    <section className="mcal-tray" aria-label="Unscheduled">
      <h2>Unscheduled <span>{posts.length}{more ? "+" : ""}</span></h2>
      {!narrow && <p>{posts.length ? "Approved posts with no date. Drag one onto a day." : "Approved posts with no date wait here."}</p>}
      <div className="list">
        {posts.map((p) => (
          <div key={p._id} className={`tpost${dragging === p._id ? " ghost" : ""}`} onPointerDown={narrow ? undefined : grab(p, true)}>
            {!narrow && <Icon name="grip" size={16} className="grip" />}
            <a {...linkProps(postHref(p._id))} draggable={false} onDragStart={(e) => e.preventDefault()}>
              <Pic src={p.thumb} kind={p.kind} />
              <span className="txt"><b>{nameOf(p)}</b><small><Marks places={p.places} size={12} />{["Approved", p.seconds ? clockText(p.seconds) : null].filter(Boolean).join(" · ")}</small></span>
            </a>
            <button type="button" className="btn sm pick" onClick={() => onDate(p)} aria-label={`Pick a date for ${nameOf(p)}`}>{narrow ? "Pick a date" : <Icon name="calendar" size={16} />}</button>
          </div>
        ))}
      </div>
    </section>
  );
}

function Switches({ shown, set, portal }: { shown: Shown; set: (s: Shown) => void; portal: Data | null }) {
  const row = (key: string, name: string, on: boolean, flip: () => void, dot: React.ReactNode) => (
    <button key={key} type="button" role="switch" aria-checked={on} className="lyr" onClick={flip}>{dot}<span>{name}</span><Icon name={on ? "eye" : "eye-off"} size={16} /></button>
  );
  const dot = (c: string) => <i style={{ background: c }} />;
  const PORTAL: [Portal, string, React.ReactNode][] = [["shoots", "Shoots", dot("var(--cal-shoot)")], ["dates", "Edit dates", dot("var(--cal-date)")], ["projects", "Projects", dot("var(--tag-orange-fg)")], ["tasks", "Tasks", <i className="ring" />]];
  // Only the calendars the business shows on Production › Calendar: the rest aren't read at all.
  const cals = portal ? [...portal.conn.calendars.filter((c) => c.on && portal.conn.state === "ok"), ...portal.extra.filter((a) => !a.disconnected).flatMap((a) => a.calendars.filter((c) => c.on))] : [];
  return (
    <div className="mcal-switches">
      <h3>Social posts</h3>
      {PLATFORMS.map((p: Platform) => row(p, platformWord(p), shown[p], () => set({ ...shown, [p]: !shown[p] }), <Mark platform={p} size={16} />))}
      {portal && <><h3>In the portal</h3>{PORTAL.map(([k, name, d]) => row(k, name, shown[k], () => set({ ...shown, [k]: !shown[k] }), d))}</>}
      {cals.length > 0 && <><h3>Google Calendar</h3>{cals.map((c) => row(c.id, c.name, shown.cals.includes(c.id), () => set({ ...shown, cals: shown.cals.includes(c.id) ? shown.cals.filter((x) => x !== c.id) : [...shown.cals, c.id] }), dot(colorVar(c.color))))}</>}
      <div className="legend"><span>Colors show where a post is</span>{(["scheduled", "review", "approved", "drafting", "posted"] as const).map((s) => <StatusTag key={s} status={s} />)}<span className="mkp-tag mcal-late">Time to post</span></div>
    </div>
  );
}

/** The phone's way to put one on the schedule, and everyone's without a mouse. */
function PickDate({ post, first, onClose, onPick }: { post: Row; first: string; onClose: () => void; onPick: (day: string, time: string) => Promise<void> }) {
  const [day, setDay] = useState(first), [time, setTime] = useState(post.time ?? NOON);
  const now = nowLocal(), no = day && time ? whyNotThere({ status: "scheduled" }, { day, time }, now) : "Pick a day and a time.";
  useEffect(() => { if (day === now.date && no) { const t = dropTime(day, now); if (t) setTime(t); } }, [day]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal onClose={onClose} label="Pick a date" width={400}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); if (no) return; onClose(); void onPick(day, time); }}>
        <DialogHeader title="Pick a date" body={`${nameOf(post)} goes on the schedule for this day and time, Central.`} onClose={onClose} />
        <div className="mkp-when">
          <input className="input" type="date" aria-label="Day" value={day} min={now.date} onChange={(e) => setDay(e.target.value)} required />
          <input className="input" type="time" aria-label="Time" value={time} onChange={(e) => setTime(e.target.value)} required />
        </div>
        {no && day && time && <p className="error" role="alert">{no}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" disabled={!!no}>Schedule it</Button></div>
      </form>
    </Modal>
  );
}
