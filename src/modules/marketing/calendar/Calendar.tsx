// Marketing › Calendar (MK3, Dec 22). Since C-174 (Heston, Dec 23) it's the main calendar in place, opened with only the
// posts on (production/Calendar.tsx PartCalendar): drag a post to move it, press an empty day or time for a new one. What's
// Marketing's own stays here: the posts waiting for a date (drag one onto a day or an hour, or pick a date), and New post.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { Button, ButtonLink, DialogHeader, PageHeader } from "../../../ui/wp";
import { Icon } from "../../../ui/Icon";
import { Modal, useIsNarrow } from "../../../ui/kit";
import { errLine } from "../../../ui/hold";
import { DateInput, TimeInput } from "../../../ui/pickers";
import { useActToast } from "../../../ui/holdDrag";
import { Sep, TopBar } from "../../../shell/Shell";
import { linkProps } from "../../../lib/router";
import { addDays, dayShort, nowLocal } from "../../production/calendarModel";
import { PartCalendar } from "../../production/Calendar";
import { clockText } from "../../../lib/format";
import { NewPost } from "../planner/NewPost";
import { Marks, Pic, nameOf, postHref, timeText, type Row } from "../planner/parts";
import type { MarketingPageProps } from "../live";
import { NOON, planDrop, timeOn, whyNotThere, type To } from "./model";
import { useCalendarDrag } from "./drag";
import "../planner/planner.css";
import "./calendar.css";

/** "Thu, Dec 24". */
const dayPlain = (day: string) => dayShort(day).replace(/^(\w+) /, "$1, ");

export default function MarketingCalendar({ params }: MarketingPageProps) {
  const narrow = useIsNarrow();
  const today = nowLocal().date;
  const board = useQuery(api.posts.range, { from: today, to: today }); // for the ones waiting for a date, whatever month is up
  const [adding, setAdding] = useState<{ day?: string; time?: string } | null>(null), [dating, setDating] = useState<Row | null>(null);
  const [toast, say] = useActToast();
  const update = useMutation(api.posts.update), put = useMutation(api.posts.schedule);
  const [going, setGoing] = useState<string[]>([]); // on their way to the schedule: gone from the strip at once
  const waiting = useMemo(() => (board?.waiting ?? []).filter((p) => !going.includes(p._id)), [board, going]);
  const schedule = async (p: Row, to: To) => {
    const plan = planDrop(p, true, to, nowLocal());
    if ("no" in plan) { say({ text: plan.no }); return; }
    if ("stay" in plan) return;
    const { save: { day, time }, undo } = plan;
    setGoing((g) => [...g, p._id]);
    try {
      await put({ postId: p._id, day, time: time! });
      say({ text: `Scheduled ${nameOf(p)} for ${dayPlain(day)}, ${timeText(time!)}`, ...(undo ? { acts: [{ label: "Undo", run: () => void update({ postId: p._id, day: undo.day, time: undo.time }).catch((e) => say({ text: errLine(e) })) }] } : {}) });
    } catch (e) { say({ text: errLine(e) }); }
    finally { setGoing((g) => g.filter((x) => x !== p._id)); }
  };
  const { dr, grab } = useCalendarDrag((p, to) => void schedule(p, to));
  const strip = waiting.length > 0 && <Waiting posts={waiting} more={!!board?.moreWaiting} dragging={dr?.post._id ?? null} grab={grab} onDate={setDating} narrow={narrow} />;
  return (
    <>
      <TopBar><a {...linkProps("/marketing")}>Marketing</a><Sep /><span className="here">Calendar</span></TopBar>
      <div className={`wp-page mcal${dr ? " is-dragging" : ""}${dr?.no ? " not-there" : ""}`}>
        <PageHeader title="Calendar" sub={narrow ? "Every post on its day." : "Every post on its day. Drag a post to move it, or press a day to start a new one."} actions={<>
          {!narrow && <ButtonLink to="/marketing/planner" size="sm" icon="list">Planner</ButtonLink>}
          <Button variant="primary" icon="plus" size="sm" onClick={() => setAdding({})}>New post</Button>
        </>} />
        {!narrow && strip}
        <PartCalendar part="marketing" first={params.get("view")} onAdd={(day, time) => setAdding(day >= today ? { day, time } : {})} />
        {narrow && strip}
      </div>
      {dr && <div className={`mcal-float${dr.no ? " no" : ""}`} style={{ left: dr.x + 12, top: dr.y + 10 }} aria-hidden><Marks places={dr.post.places} size={12} />{dr.no ?? `${nameOf(dr.post)}${dr.over?.time ? ` · ${timeText(dr.over.time)}` : ""}`}</div>}
      {adding && <NewPost day={adding.day} time={adding.time} onClose={() => setAdding(null)} />}
      {dating && <PickDate post={dating} first={addDays(today, 1)} onClose={() => setDating(null)} onPick={(day, time) => void schedule(dating, { day, time })} />}
      {toast}
    </>
  );
}

/** Approved posts with no date. */
function Waiting({ posts, more, dragging, grab, onDate, narrow }: { posts: Row[]; more: boolean; dragging: string | null; grab: (p: Row) => (e: React.PointerEvent<HTMLElement>) => void; onDate: (p: Row) => void; narrow: boolean }) {
  return (
    <section className="mcal-tray" aria-label="Unscheduled">
      <h2>Unscheduled <span>{posts.length}{more ? "+" : ""}</span>{!narrow && <small>Approved posts with no date. Drag one onto a day.</small>}</h2>
      <div className="list">
        {posts.map((p) => (
          <div key={p._id} className={`tpost${dragging === p._id ? " ghost" : ""}`} onPointerDown={narrow ? undefined : grab(p)}>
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

/** The phone's way to put one on the schedule, and everyone's without a mouse. */
function PickDate({ post, first, onClose, onPick }: { post: Row; first: string; onClose: () => void; onPick: (day: string, time: string) => void }) {
  const now = nowLocal();
  const [day, setDay] = useState(first), [time, setTime] = useState(timeOn(post, first, now) ?? NOON);
  const no = day && time ? whyNotThere({ status: "scheduled" }, { day, time }, now) : "Pick a day and a time.";
  useEffect(() => { if (day === now.date && no) { const t = timeOn(post, day, now); if (t) setTime(t); } }, [day]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal onClose={onClose} label="Pick a date" width={400}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); if (no) return; onClose(); onPick(day, time); }}>
        <DialogHeader title="Pick a date" body={`${nameOf(post)} goes on the schedule for this day and time, Central.`} onClose={onClose} />
        <div className="mkp-when">
          <DateInput className="input" aria-label="Day" value={day} min={now.date} onChange={(e) => setDay(e.target.value)} required />
          <TimeInput className="input" aria-label="Time" value={time} onChange={(e) => setTime(e.target.value)} required />
        </div>
        {no && day && time && <p className="error" role="alert">{no}</p>}
        <div className="dfoot"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" disabled={!!no}>Schedule it</Button></div>
      </form>
    </Modal>
  );
}
