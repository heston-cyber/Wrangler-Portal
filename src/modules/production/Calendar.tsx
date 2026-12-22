// Phase 5b step 5 (Nov 3, D143): Production › Calendar, two-way with Google Calendar. Approved frames: Month 772:7557,
// Google disconnected 772:8371, Week 772:9181, Agenda 775:8285, Event open 773:7781, New event 773:8161; phone Month
// 773:8316, Agenda 775:9108, New event 773:8774; expanded Week 778:8745 (dragging 778:8996, resizing 778:9253), Month
// 779:8778 (dragging 779:9097); Move event with guests 779:9427; Event moved toast 779:9462.
// Dragging (expanded view only, pointer events): move to another time or day, drag the bottom edge to resize, 15-minute
// snap; click an empty slot to add. The keyboard way to do the same is Edit (every event is a button). Phones use Edit.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { TaskPanel } from "../work/Tasks";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button, ButtonLink, Card, DialogHeader, PageHeader, PillTabs, SkeletonRows, Toggle } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Menu, MenuItem, Modal, useConfirm, useIsNarrow, useToast, pickerOpen, swallowNextClick } from "../../ui/kit";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps, navigate, useLocation } from "../../lib/router";
import { returnApp } from "../../lib/desktop";
import { googleInApp } from "../../lib/inApp";
import { errText } from "../docs/pages/common";
import { usePerms } from "../../lib/teamAccess";
import { PLATFORM_NAMES } from "../../../convex/lib/posts";
import { spot, toneOf } from "../marketing/calendar/model";
import type { Row as PostRow } from "../marketing/planner/parts";
import { ShootDialog } from "../projects/Shoots";
import {
  addDays, addMonths, clock, dayHead, dayNum, dayShort, daysBetween, firstOfMonth, layoutDay, monthGrid, monthOf, monthTitle, moveNeedsAsk, nowLocal,
  barTitleOn, markOn, onDay, snap15, sortItems, startOfWeek, tiny, toHHMM, toMin, weekTitle, weekday, type Item,
} from "./calendarModel";
import { DateInput, TimeInput } from "../../ui/pickers";

export type Data = NonNullable<ReturnType<typeof useQuery<typeof api.calendarSync.range>>>;
// M1 (Mac parity, C-044, Dec 19): the iPhone's time views on the desktop too: Week, 3 days, 2 days and 1 day share one
// time grid (time column, red now-line, today's marker). Keys match the iPhone app's (lib/cal.ts).
type View = "month" | "week" | "3day" | "2day" | "1day" | "agenda";
const SPAN: Partial<Record<View, number>> = { week: 7, "3day": 3, "2day": 2, "1day": 1 };
const VIEWS: View[] = ["month", "week", "3day", "2day", "1day", "agenda"];
const isView = (v: unknown): v is View => VIEWS.includes(v as View);
type Span = { date: string; endDate: string; start?: string; end?: string };
export type Layers = { shoots: boolean; dates: boolean; tasks: boolean; projects: boolean; social?: boolean }; // social: Marketing's posts (MK3), off until turned on
// R2: a project's bar takes its stage's colour (the same tones as the stage chips on Projects).
const STAGE_TONE: Record<string, string> = { discovery: "gray", strategy: "orange", production: "red", polish: "blue", delivery: "green" };
const STAGE_NAME = (s: string) => s[0].toUpperCase() + s.slice(1);

const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? (JSON.parse(v) as T) : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } },
};
const plusTwo = (call: string) => { const h = Number(call.slice(0, 2)); return h >= 22 ? "23:59" : `${String(h + 2).padStart(2, "0")}${call.slice(2)}`; };
function ago(t: number | null | undefined) {
  if (!t) return "not yet";
  const m = Math.round((Date.now() - t) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
const at = (t: number) => new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const spanText = (s: { date: string; endDate: string; start?: string | null; end?: string | null }) =>
  `${dayShort(s.date)}${s.endDate !== s.date ? ` – ${dayShort(s.endDate)}` : ""}${s.start ? ` · ${clock(s.start)}${s.end ? ` – ${clock(s.end)}` : ""}` : ""}`;
const timeText = (x: Item) => (x.kind === "post" ? (x.start ? clock(x.start) : "No time yet") : x.start ? `${clock(x.start)}${x.end && x.end !== x.start ? ` – ${clock(x.end)}` : ""}` : "All day");
export const colorVar = (c: Item["color"]) => (typeof c === "string" && c.startsWith("p-") ? `var(--tag-${c.slice(2)}-fg)` : c === "shoot" ? "var(--cal-shoot)" : c === "date" ? "var(--cal-date)" : c === "task" ? "var(--border-heavy)" : `var(--cal-${Number(c) % 8})`);

/** Everything on the calendar, as one list. */
export function toItems(d: Data, layers: Layers): Item[] {
  const names = new Map([...d.conn.calendars, ...d.extra.flatMap((a) => a.calendars)].map((c) => [c.id, c] as const)); // C-058: added accounts too
  const out: Item[] = [];
  if (layers.shoots) for (const s of d.shoots) {
    out.push({ key: `s:${s._id}`, kind: "shoot", title: `${s.client ?? s.project} shoot`, date: s.date, endDate: s.date, start: s.call, end: s.wrap ?? plusTwo(s.call), color: "shoot",
      where: s.location, source: "Portal", guests: s.guests, people: s.people, canDrag: true, hasEnd: !!s.wrap, ref: { shootId: s._id, projectId: s.projectId } });
  }
  // R2 (Dec 14): each open project as a bar from its first key date to its last, its key dates marked.
  if (layers.projects) for (const p of d.projects ?? []) {
    out.push({ key: `p:${p.projectId}`, kind: "project", title: p.label, date: p.start, endDate: p.end, start: null, end: null, color: `p-${STAGE_TONE[p.stage] ?? "gray"}`,
      where: STAGE_NAME(p.stage), source: "Portal", guests: [], canDrag: false, marks: p.marks, ref: { projectId: p.projectId } });
  }
  if (layers.dates) for (const x of d.dates) {
    out.push({ key: `d:${x.projectId}:${x.label}:${x.date}`, kind: "date", title: `Edit dates · ${x.project}`, date: x.date, endDate: x.date, start: null, end: null, color: "date",
      where: null, source: "Portal", guests: [], canDrag: true, ref: { projectId: x.projectId, label: x.label } });
  }
  // D248 step 8: tasks by their date (and their deadline, when it's another day), with the priority ring.
  if (layers.tasks) for (const t of d.tasks ?? []) {
    out.push({ key: `t:${t._id}:${t.deadline ? "dl" : "d"}`, kind: "task", title: t.deadline ? `Deadline · ${t.title}` : t.title, date: t.date, endDate: t.date, start: null, end: null, color: "task",
      where: null, source: "Portal", guests: [], canDrag: false, prio: t.priority, ref: { taskId: t._id } });
  }
  for (const e of d.events) {
    const cal = names.get(e.calendarId);
    out.push({ key: `e:${e._id}`, kind: "event", title: e.title, date: e.date, endDate: e.endDate, start: e.start, end: e.end, color: cal?.color ?? 0, where: e.location,
      source: cal?.name ?? "Google", guests: e.guests, canDrag: !e.readOnly, ref: { eventId: e._id, projectId: e.projectId ?? undefined } });
  }
  return out.sort(sortItems);
}

/** MK3: a social post on this calendar, in its status's colour. Marketing › Calendar is where it's moved. */
function postItem(p: PostRow): Item {
  const { day, time } = spot(p);
  return { key: `m:${p._id}`, kind: "post", title: p.title || "Untitled post", date: day!, endDate: day!, start: time, end: time ? toHHMM(toMin(time) + 45) : null, color: `p-${toneOf(p)}`,
    where: p.places.map((x) => PLATFORM_NAMES[x.platform]).join(", ") || null, source: "Marketing", guests: [], canDrag: false, ref: { postId: p._id } };
}

// ---------- the page ----------

export default function CalendarPage() {
  const narrow = useIsNarrow();
  const [view, setViewRaw] = useState<View>(() => { const v = store.get<View>("wp.cal.view", "month"); return isView(v) ? v : "month"; });
  const setView = (v: View) => { setViewRaw(v); store.set("wp.cal.view", v); };
  const [anchor, setAnchor] = useState(() => nowLocal().date);
  const [layers, setLayersRaw] = useState<Layers>(() => ({ shoots: true, dates: true, tasks: true, projects: true, ...store.get<Partial<Layers>>("wp.cal.layers", {}) }));
  const [task, setTask] = useState<string | null>(null); // D248 step 8: a task opens beside the calendar
  const [taskToast, taskSay] = useToast();
  const setLayers = (l: Layers) => { setLayersRaw(l); store.set("wp.cal.layers", l); };
  const [expanded, setExpanded] = useState(false);
  const [picked, setPicked] = useState(() => nowLocal().date); // the phone month's selected day
  const { from, to } = useMemo(() => {
    if (view === "month") { const g = monthGrid(anchor); return { from: g[0], to: g[41] }; }
    const n = SPAN[view];
    if (n) { const s = view === "week" ? startOfWeek(anchor) : anchor; return { from: s, to: addDays(s, n - 1) }; }
    return { from: anchor, to: addDays(anchor, 6) };
  }, [view, anchor]);
  const d = useQuery(api.calendarSync.range, { from, to });
  const { perms } = usePerms();
  const social = useQuery(api.posts.range, perms.marketing && layers.social ? { from, to } : "skip"); // MK3: Marketing's posts, for people who may see them
  const items = useMemo(() => (d ? [...toItems(d, layers), ...(social && layers.social ? social.posts.map(postItem) : [])].sort(sortItems) : []), [d, layers, social]);
  const [open, setOpen] = useState<{ item: Item; rect: DOMRect | null } | null>(null);
  const [form, setForm] = useState<{ edit?: Item; init?: Init; n?: number } | null>(null);
  const duplicate = (init: Init) => setForm({ init, n: Date.now() });
  const [editShoot, setEditShoot] = useState<Item | null>(null);
  const moves = useMover(d);
  const span = SPAN[view];
  const step = (n: number) => setAnchor(view === "month" ? addMonths(anchor, n) : addDays(view === "week" ? startOfWeek(anchor) : anchor, (span ?? 7) * n));
  const short = (x: string) => dayShort(x).replace(/^\w+ /, "");
  const title = view === "month" ? monthTitle(anchor) : view === "week" ? weekTitle(startOfWeek(anchor)) : view === "1day" ? dayShort(anchor)
    : `${short(anchor)} – ${short(addDays(anchor, (span ?? 7) - 1))}`;
  const today = d?.today ?? nowLocal().date;
  const state = d?.conn.state;
  const canAdd = state === "ok";
  // Dec 15 (Heston): the phone tab bar's hold menu opens a view (?view=week) or a new event (?new=1). The address is
  // tidied once used, so going back or reloading doesn't open the form again.
  const { search } = useLocation();
  useEffect(() => {
    const q = new URLSearchParams(search);
    const v = q.get("view");
    if (isView(v)) setView(v);
    if (q.get("new") === "1" && d === undefined) return; // wait until we know whether events can be added
    if (q.get("new") === "1" && canAdd) setForm({ init: {} });
    const day = q.get("day"); // a meeting's "when" opens its day
    if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) { setAnchor(day); setPicked(day); }
    if (q.has("view") || q.has("new") || q.has("day")) history.replaceState(null, "", location.pathname);
  }, [search, d === undefined, canAdd]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!expanded) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !open && !form && !moves.asking) setExpanded(false); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [expanded, open, form, moves.asking]);

  const views = <PillTabs label="Calendar view" value={narrow && span ? "week" : view} onChange={setView} items={narrow ? [{ key: "month", label: "Month" }, { key: "week", label: "Week" }, { key: "agenda", label: "Agenda" }]
    : [{ key: "month", label: "Month" }, { key: "week", label: "Week" }, { key: "3day", label: "3 days" }, { key: "2day", label: "2 days" }, { key: "1day", label: "Day" }, { key: "agenda", label: "Agenda" }]} />;
  const nav = (
    <div className="cal-nav">
      <button className="btn ghost sm cal-arrow" type="button" aria-label="Back" onClick={() => step(-1)}><Icon name="arrow-left" size={16} /></button>
      <button className="btn sm" type="button" onClick={() => { setAnchor(today); setPicked(today); }}>Today</button>
      <button className="btn ghost sm cal-arrow" type="button" aria-label="Next" onClick={() => step(1)}><Icon name="arrow-right" size={16} /></button>
    </div>
  );
  // Dec 19 (app Figma check): the button never looks faded (it read as broken on phones). Without Google Calendar
  // it says why and where to connect it, instead of doing nothing.
  const cantAdd = () => { if (d !== undefined) taskSay(state === "disconnected" ? "Reconnect Google Calendar to add events (the banner above)." : "Connect Google Calendar in Settings › Calendar to add events."); };
  const newEvent = <Button variant="primary" onClick={() => (canAdd ? setForm({ init: {} }) : cantAdd())}>New event</Button>;
  // M2 (C-046): the calendar's own menu opens its settings (also in Settings › Calendar).
  const calMenu = (
    <Menu align="end" label="Calendar options" trigger={(p) => <button {...p} type="button" className="icon-btn cal-menu" aria-label="Calendar options"><Icon name="more" size={20} /></button>}>
      <MenuItem onSelect={() => setManage(true)}>Manage calendars</MenuItem>
      <MenuItem onSelect={() => navigate("/settings/calendar")}>Calendar settings</MenuItem>
    </Menu>
  );
  const [manage, setManage] = useState(false);
  const openItem = (item: Item, el: HTMLElement | null) => { if (item.kind === "project") { navigate(`/projects/${item.ref.projectId}`); return; } if (item.kind === "post") { navigate(`/marketing/planner/${item.ref.postId}`); return; } if (item.kind === "task") { setTask(item.ref.taskId ?? null); return; } setOpen({ item, rect: el?.getBoundingClientRect() ?? null }); };
  // M1 (C-059): a click on a month day or a time slot opens a new event there; dragging over empty time gives its range.
  const add = (date: string, start?: string, end?: string) => {
    if (!canAdd) { cantAdd(); return; }
    setForm({ init: { date, endDate: date, ...(start ? { start, end: end ?? toHHMM(Math.min(toMin(start) + 60, 23 * 60 + 59)) } : {}) } });
  };

  const body = (dragOn: boolean) => d === undefined ? <Card label="Loading"><SkeletonRows n={6} /></Card>
    : view === "month" ? <MonthGrid anchor={anchor} today={today} items={items} drag={dragOn} onOpen={openItem} onAdd={add} onDrop={moves.drop} />
    : span === 1 ? <><WeekStrip anchor={anchor} today={today} onPick={setAnchor} /><WeekGrid start={anchor} n={1} today={today} items={items} drag={dragOn} onOpen={openItem} onAdd={add} onDrop={moves.drop} tall={dragOn} /></>
    : span ? <WeekGrid start={view === "week" ? startOfWeek(anchor) : anchor} n={span} today={today} items={items} drag={dragOn} onOpen={openItem} onAdd={add} onDrop={moves.drop} tall={dragOn} />
    : <><WeekStrip anchor={anchor} today={today} onPick={setAnchor} /><Agenda from={anchor} today={today} items={items} onOpen={openItem} /></>;

  if (narrow && form) return <EventForm key={form.n} data={d} edit={form.edit} init={form.init} onClose={() => setForm(null)} onDuplicate={duplicate} page />;

  return (
    <>
      <TopBar><span className="here">Calendar</span></TopBar>
      <div className="wp-page cal">
        <PageHeader title="Calendar." sub={narrow ? (view === "agenda" ? "Next 7 days" : span ? weekTitle(startOfWeek(anchor)) : monthTitle(anchor)) : "Your shoots, edit dates and tasks, and your Google Calendars, in one place."} actions={<div className="cal-acts">{!narrow && d && d.conn.state !== "none" && <Button onClick={() => setManage(true)}>Calendars</Button>}{!narrow && calMenu}{newEvent}</div>} />
        {d && d.conn.state === "disconnected" && <Disconnected />}
        {narrow ? <>
          <div className="cal-phone-bar">{views}</div>
          {d === undefined ? <Card label="Loading"><SkeletonRows n={5} /></Card>
            : view === "month" ? <>
              <div className="cal-phone-nav"><button className="btn ghost sm cal-arrow" type="button" aria-label="Previous month" onClick={() => step(-1)}><Icon name="arrow-left" size={16} /></button><b>{monthTitle(anchor)}</b><button className="btn ghost sm cal-arrow" type="button" aria-label="Next month" onClick={() => step(1)}><Icon name="arrow-right" size={16} /></button></div>
              <PhoneMonth anchor={anchor} today={today} items={items} picked={picked} onPick={setPicked} />
              <Card label={dayHead(picked)} className="cal-dayc">
                <div className="cal-ahead">{dayHead(picked)}{picked === today ? " · TODAY" : ""}</div>
                <AgendaRows items={items.filter((x) => onDay(x, picked))} onOpen={openItem} empty="Nothing on this day." />
              </Card>
            </>
            : <Agenda from={span ? startOfWeek(anchor) : anchor} today={today} items={items} onOpen={openItem} />}
          {d && <SyncCard d={d} />}
        </> : (
          <div className="cal-cols">
            <aside className="cal-rail">
              <MiniMonth anchor={anchor} today={today} onPick={(x) => setAnchor(x)} onMonth={(x) => setAnchor(x)} />
              {d && <LayersCard d={d} layers={layers} setLayers={setLayers} social={perms.marketing} />}
              {d && <SyncCard d={d} />}
            </aside>
            <section className="cal-main" aria-label="Calendar">
              <div className="cal-bar">{views}<span className="sp" /><button className="btn ghost sm cal-expand" type="button" onClick={() => setExpanded(true)}>Expand</button>{nav}<h2 className="cal-title">{title}</h2></div>
              {body(false)}
            </section>
          </div>
        )}
      </div>
      {expanded && !narrow && createPortal(
        <div className="cal-x" role="dialog" aria-modal="true" aria-label="Calendar, expanded">
          <div className="cal-xbar">
            <button className="btn sm" type="button" onClick={() => setExpanded(false)}>Collapse</button>
            <h2 className="cal-title">{title}</h2>{views}<span className="sp" />{nav}{newEvent}
          </div>
          {body(true)}
          {moves.node}
        </div>, document.body)}
      {task && <TaskPanel taskId={task} onClose={() => setTask(null)} show={taskSay} />}{taskToast}
      {open && <Popover item={open.item} rect={open.rect} d={d} narrow={narrow} onClose={() => setOpen(null)}
        onEdit={() => { const it = open.item; setOpen(null); if (it.kind === "shoot") setEditShoot(it); else if (it.kind === "event") setForm({ edit: it }); }} />}
      {form && <EventForm key={form.n} data={d} edit={form.edit} init={form.init} onClose={() => setForm(null)} onDuplicate={duplicate} />}
      {editShoot && <EditShoot item={editShoot} onClose={() => setEditShoot(null)} />}
      {manage && d && <ManageCalendars d={d} onClose={() => setManage(false)} />}
      {!expanded && moves.node}
    </>
  );
}

// ---------- moving (drag and drop, Undo) ----------

// Review fix M2: the toast follows the change to Google: "Saving…" until Google has it, then "Saved to Google", or
// Google's error. Undo stays for about 8 seconds (a shoot's only while its email 30 is still held).
type Watch = { kind: "event"; id: string } | { kind: "shoot"; id: string } | { kind: "date"; projectId: string; label: string; date: string };
type MoveToast = { text: string; undo?: () => Promise<unknown>; undoUntil?: number; watch?: Watch; error?: boolean };
type SaveState = "saving" | "saved" | "local" | "later" | { error: string } | null;
const UNDO_FOR = 8000;
function saveState(d: Data | undefined, w: Watch | undefined): SaveState {
  if (!d || !w) return null;
  if (w.kind === "event") {
    const e = d.events.find((x) => x._id === w.id);
    if (!e) return null;
    return e.pushError ? { error: e.pushError } : e.pending ? "saving" : "saved";
  }
  if (w.kind === "shoot") {
    const x = d.shoots.find((y) => y._id === w.id);
    if (!x) return null;
    return x.calError ? { error: x.calError } : x.saving ? "saving" : x.onGoogle ? "saved" : "local";
  }
  if (d.conn.state !== "ok") return "later";
  const x = d.dates.find((y) => y.projectId === w.projectId && y.label === w.label && y.date === w.date);
  if (!x) return null;
  if (x.saving && d.conn.lastError?.startsWith("An edit date")) return { error: d.conn.lastError.replace(/^An edit date didn't reach your calendar: /, "") };
  return x.saving ? "saving" : "saved";
}
const saveText = (st: SaveState) => st === "saving" ? "Saving…" : st === "saved" ? "Saved to Google." : st === "later" ? "Google gets it when you reconnect." : st && typeof st === "object" ? `Not saved to Google: ${st.error}` : "";

function useMover(d: Data | undefined) {
  const move = useMutation(api.calendarSync.move);
  const undoMove = useMutation(api.calendarSync.undoMove);
  const moveShoot = useMutation(api.calendarSync.moveShoot);
  const undoShoot = useMutation(api.calendarSync.undoShoot);
  const moveDate = useMutation(api.calendarSync.moveDate);
  const [ask, setAsk] = useState<{ item: Item; span: Span } | null>(null);
  const [toast, setToast] = useState<MoveToast | null>(null);
  const [, tick] = useState(0);
  const st = toast ? saveState(d, toast.watch) : null;
  const failed = !!toast?.error || (!!st && typeof st === "object");
  const stKey = st && typeof st === "object" ? "error" : st;
  useEffect(() => {
    if (!toast) return;
    const left = (toast.undoUntil ?? 0) - Date.now();
    const t = setTimeout(() => setToast(null), stKey === "saving" ? 60_000 : failed ? 10_000 : Math.max(4000, left));
    const u = left > 0 ? setTimeout(() => tick((n) => n + 1), left) : null; // the Undo button goes when its time is up
    return () => { clearTimeout(t); if (u) clearTimeout(u); };
  }, [toast, stKey, failed]);
  const offer = (text: string, watch: Watch, undo: () => Promise<unknown>) => setToast({ text, watch, undo, undoUntil: Date.now() + UNDO_FOR });

  const commit = useCallback(async (item: Item, span: Span, notify: boolean) => {
    const where = spanText(span);
    try {
      if (item.kind === "event") {
        await move({ eventId: item.ref.eventId!, ...span, notify });
        offer(`Moved to ${where}.`, { kind: "event", id: item.ref.eventId! }, () => undoMove({ eventId: item.ref.eventId! }));
      } else if (item.kind === "shoot") {
        const wrapWas = item.hasEnd; // a shoot with no wrap keeps none when only moved
        const resized = span.end !== undefined && toMin(span.end) - toMin(span.start!) !== toMin(item.end!) - toMin(item.start!);
        const r = await moveShoot({ shootId: item.ref.shootId!, date: span.date, call: span.start!, ...(wrapWas || resized ? { wrap: span.end } : {}), notify });
        // Review fix L2: whenever the client's people are asked to confirm again, the toast says so (guests or not).
        offer(`Moved to ${where}.${r.told ? " The client is asked to confirm again." : ""}`, { kind: "shoot", id: item.ref.shootId! }, () => undoShoot({ shootId: item.ref.shootId! }));
      } else {
        await moveDate({ projectId: item.ref.projectId!, label: item.ref.label!, from: item.date, to: span.date });
        offer(`Moved to ${dayShort(span.date)}.`, { kind: "date", projectId: item.ref.projectId!, label: item.ref.label!, date: span.date },
          () => moveDate({ projectId: item.ref.projectId!, label: item.ref.label!, from: span.date, to: item.date }));
      }
    } catch (e) { setToast({ text: errText(e), error: true }); }
  }, [move, undoMove, moveShoot, undoShoot, moveDate]);

  const drop = useCallback((item: Item, span: Span) => {
    if (span.date === item.date && span.endDate === item.endDate && (span.start ?? null) === item.start && (span.end ?? null) === item.end) return;
    if (moveNeedsAsk(item)) setAsk({ item, span }); else void commit(item, span, false);
  }, [commit]);

  const canUndo = !!toast?.undo && !failed && Date.now() < (toast.undoUntil ?? 0);
  const node = <>
    {ask && <MoveDialog item={ask.item} span={ask.span} onCancel={() => setAsk(null)} onMove={(notify) => { const a = ask; setAsk(null); void commit(a.item, a.span, notify); }} />}
    {toast && createPortal(
      <div className={`toast cal-toast${failed ? " error" : ""}`} role="status">
        {!failed && stKey !== "saving" && <span className="cal-ok" aria-hidden />}<span>{toast.error ? toast.text : `${toast.text} ${saveText(st)}`.trim()}</span>
        {canUndo && <button className="cal-undo" type="button" onClick={async () => { const u = toast.undo!; const w = toast.watch; setToast(null); try { await u(); setToast({ text: "Moved back.", watch: w }); } catch (e) { setToast({ text: errText(e), error: true }); } }}>Undo</button>}
      </div>, document.body)}
  </>;
  return { drop, node, asking: !!ask };
}

function MoveDialog({ item, span, onCancel, onMove }: { item: Item; span: Span; onCancel: () => void; onMove: (notify: boolean) => void }) {
  const n = item.guests.length;
  const fromText = dayShort(item.date), toText = spanText(span);
  return (
    <Modal onClose={onCancel} label={`Move “${item.title}”?`} width={520}>
      <div className="crm-dialog">
        <DialogHeader eyebrow="Calendar" title={`Move “${item.title}”?`} body={`${fromText} → ${toText}`} onClose={onCancel} />
        <p className="secondary cal-dtext">This event has {n} guest{n === 1 ? "" : "s"}: {item.guests.join(", ")}. Google can email them the new time.
          {item.kind === "shoot" ? " The client is asked to confirm again, as when you edit the shoot." : ""}</p>
        <div className="dfoot">
          <button className="btn ghost" type="button" onClick={onCancel}>Cancel</button>
          <Button onClick={() => onMove(false)}>Move only</Button>
          <Button variant="primary" onClick={() => onMove(true)}>Move and notify</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Review fix L6: an edit that Google could email guests about says who, and asks first. */
function NotifyDialog({ title, added, removed, kept, timeChanged, onCancel, onSave }: { title: string; added: string[]; removed: string[]; kept: string[]; timeChanged: boolean; onCancel: () => void; onSave: (notify: boolean) => void }) {
  const list = (xs: string[]) => xs.join(", ");
  const who = [
    added.length ? `${list(added)} get${added.length === 1 ? "s" : ""} an invite` : null,
    removed.length ? `${list(removed)} hear${removed.length === 1 ? "s" : ""} it's cancelled for them` : null,
    kept.length && timeChanged ? `${list(kept)} get${kept.length === 1 ? "s" : ""} the new time` : kept.length ? `${list(kept)} get${kept.length === 1 ? "s" : ""} the update` : null,
  ].filter(Boolean).join("; ");
  return (
    <Modal onClose={onCancel} label={`Email the guests about “${title}”?`} width={520}>
      <div className="crm-dialog">
        <DialogHeader eyebrow="Calendar" title="Email the guests?" body={title} onClose={onCancel} />
        <p className="secondary cal-dtext">Save and email: Google emails them. {who}.</p>
        <p className="secondary cal-dtext">Save only: nobody is emailed{added.length ? `, and ${list(added)} won't get an invite` : ""}.</p>
        <div className="dfoot">
          <button className="btn ghost" type="button" onClick={onCancel}>Cancel</button>
          <Button onClick={() => onSave(false)}>Save only</Button>
          <Button variant="primary" onClick={() => onSave(true)}>Save and email</Button>
        </div>
      </div>
    </Modal>
  );
}

// ---------- month ----------

/** C-017 (Dec 19): in the iPhone app a held event opens its menu (Open, Copy, Share) with this line to copy. */
const holdAttrs = (x: Item) => ({ "data-hold-item": x.title, "data-hold-copy": [x.title, x.start ? `${dayShort(x.date)}, ${clock(x.start)}` : dayShort(x.date), x.where].filter(Boolean).join(" · ") });

function Chip({ x, day, onOpen, drag, ghost, onPointerDown }: { x: Item; day?: string; onOpen: (x: Item, el: HTMLElement) => void; drag?: boolean; ghost?: boolean; onPointerDown?: (e: React.PointerEvent) => void }) {
  if (x.kind === "project" && day) {
    const mark = markOn(x, day);
    const named = barTitleOn(x, day);
    return (
      <button type="button" {...holdAttrs(x)} className={`cal-chip pbar${day === x.date ? " bs" : ""}${day === x.endDate ? " be" : ""}`} style={{ "--c": colorVar(x.color) } as React.CSSProperties}
        onClick={(e) => onOpen(x, e.currentTarget)} title={`${x.title} · ${x.where}${mark ? ` · ${mark.label}` : ""}`} aria-label={`${x.title}${mark ? `, ${mark.label}` : ""}`}>
        {mark && <i className="mk" aria-hidden />}
        <span className="tt">{named ? x.title : ""}{named && mark ? " · " : ""}{mark ? mark.label : ""}{!named && !mark ? "\u00a0" : ""}</span>
      </button>
    );
  }
  return (
    <button type="button" {...holdAttrs(x)} className={`cal-chip${ghost ? " ghosted" : ""}${drag && x.canDrag ? " grab" : ""}${x.kind === "task" ? ` task p-${x.prio ?? "none"}` : ""}`} style={{ "--c": colorVar(x.color) } as React.CSSProperties}
      onClick={(e) => { if (!drag) onOpen(x, e.currentTarget); }} onPointerDown={onPointerDown} title={`${x.title}${x.start ? ` · ${clock(x.start)}` : ""}`}
      onKeyDown={(e) => { if (drag && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(x, e.currentTarget); } }}>
      {x.kind === "task" ? <><i className="ring" aria-hidden /><span className="tt">{x.title}</span></> : <>{(x.kind === "event" || x.kind === "post") && x.start ? `${tiny(x.start)} ` : ""}{x.title}</>}
    </button>
  );
}

function MonthGrid({ anchor, today, items, drag, onOpen, onAdd, onDrop }: { anchor: string; today: string; items: Item[]; drag: boolean; onOpen: (x: Item, el: HTMLElement) => void; onAdd: (date: string) => void; onDrop: (x: Item, s: Span) => void }) {
  const days = monthGrid(anchor);
  const grid = useRef<HTMLDivElement>(null);
  const [dr, setDr] = useState<{ item: Item; x0: number; y0: number; over: string | null; moved: boolean; el: HTMLElement } | null>(null);
  const cellAt = (x: number, y: number) => {
    const r = grid.current!.getBoundingClientRect();
    const col = Math.max(0, Math.min(6, Math.floor(((x - r.left) / r.width) * 7)));
    const row = Math.max(0, Math.min(5, Math.floor(((y - r.top) / r.height) * 6)));
    return days[row * 7 + col];
  };
  const down = (x: Item) => (e: React.PointerEvent) => {
    if (!drag || e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDr({ item: x, x0: e.clientX, y0: e.clientY, over: null, moved: false, el: e.currentTarget as HTMLElement });
  };
  const moveP = (e: React.PointerEvent) => {
    if (!dr) return;
    const moved = dr.moved || Math.hypot(e.clientX - dr.x0, e.clientY - dr.y0) > 4;
    if (moved) setDr({ ...dr, moved, over: cellAt(e.clientX, e.clientY) });
  };
  const up = () => {
    if (!dr) return;
    const { item, over, moved, el } = dr;
    setDr(null);
    if (!moved) { onOpen(item, el); return; }
    if (!over || !item.canDrag) return;
    const shift = daysBetween(item.date, over);
    onDrop(item, { date: over, endDate: addDays(item.endDate, shift), ...(item.start ? { start: item.start, end: item.end ?? undefined } : {}) });
  };
  return (
    <div className={`glass cal-month${drag ? " dragging-on" : ""}`} onPointerMove={moveP} onPointerUp={up} onPointerCancel={() => setDr(null)}>
      <div className="cal-wk">{["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"].map((w) => <span key={w}>{w}</span>)}</div>
      <div className="cal-mgrid" ref={grid}>
        {days.map((day) => {
          const here = items.filter((x) => onDay(x, day));
          const out = monthOf(day) !== monthOf(anchor);
          const target = dr?.moved && dr.over === day;
          return (
            <div key={day} className={`cal-cell${out ? " out" : ""}${target ? " target" : ""}`} onClick={(e) => { if (e.target === e.currentTarget && !out) onAdd(day); }}>
              <span className={`cal-dn${day === today ? " today" : ""}`}>{dayNum(day)}</span>
              <div className="cal-chips">
                {here.slice(0, 3).map((x) => <Chip key={x.key} x={x} day={day} onOpen={onOpen} drag={drag} ghost={dr?.moved && dr.item.key === x.key} onPointerDown={down(x)} />)}
                {here.length > 3 && <span className="cal-more">+{here.length - 3} more</span>}
                {target && dr && <span className="cal-chip preview" style={{ "--c": colorVar(dr.item.color) } as React.CSSProperties}>{dr.item.title}</span>}
              </div>
              {target && <span className="cal-tip">{dayShort(day)}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- week ----------

function WeekGrid({ start, n = 7, today, items, drag, onOpen, onAdd, onDrop, tall }: { start: string; n?: number; today: string; items: Item[]; drag: boolean; onOpen: (x: Item, el: HTMLElement) => void; onAdd: (date: string, start?: string, end?: string) => void; onDrop: (x: Item, s: Span) => void; tall?: boolean }) {
  const days = Array.from({ length: n }, (_, i) => addDays(start, i));
  const H = tall ? 56 : 52; // px per hour
  const scroller = useRef<HTMLDivElement>(null);
  const cols = useRef<HTMLDivElement>(null);
  const allday = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(nowLocal());
  useEffect(() => { const t = setInterval(() => setNow(nowLocal()), 60_000); return () => clearInterval(t); }, []);
  useLayoutEffect(() => { if (scroller.current) scroller.current.scrollTop = 7 * H - 8; }, [H, start]);
  type Drag = { item: Item; mode: "move" | "resize" | "allday"; x0: number; y0: number; moved: boolean; el: HTMLElement; col0: number; span: Span };
  const [dr, setDr] = useState<Drag | null>(null);
  const colAt = (x: number, el: HTMLDivElement | null) => { const r = el!.getBoundingClientRect(); return Math.max(0, Math.min(n - 1, Math.floor(((x - r.left) / r.width) * n))); };
  // M1 (C-059 on the desktop): press on empty time and drag to make an event for that range (15-minute steps, up or
  // down); let go and the new-event panel opens with those times. A press without a drag stays a click (an hour).
  const [mk, setMk] = useState<{ day: string; m0: number; m1: number; y0: number; moved: boolean } | null>(null);
  const minAt = (y: number, el: HTMLElement) => Math.max(0, Math.min(24 * 60, ((y - el.getBoundingClientRect().top) / H) * 60));
  const rangeOf = (m: { m0: number; m1: number }) => {
    const lo = Math.min(m.m0, m.m1), hi = Math.max(m.m0, m.m1);
    const s = Math.min(24 * 60 - 15, Math.floor(lo / 15) * 15);
    return { s, e: Math.min(24 * 60 - 1, Math.max(s + 15, Math.ceil(hi / 15) * 15)) };
  };
  const mkDown = (day: string) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.target !== e.currentTarget || dr) return;
    e.preventDefault();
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
    if (!m.moved) { onAdd(m.day, toHHMM(Math.min(23 * 60, Math.floor(m.m0 / 15) * 15))); return; }
    const { s, e } = rangeOf(m);
    onAdd(m.day, toHHMM(s), toHHMM(e));
  };
  const down = (x: Item, mode: Drag["mode"]) => (e: React.PointerEvent) => {
    if (!drag || e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const col0 = Math.max(0, days.indexOf(x.date));
    setDr({ item: x, mode, x0: e.clientX, y0: e.clientY, moved: false, el: (mode === "resize" ? (e.currentTarget as HTMLElement).parentElement : e.currentTarget) as HTMLElement, col0, span: { date: x.date, endDate: x.endDate, ...(x.start ? { start: x.start, end: x.end ?? x.start } : {}) } });
  };
  const moveP = (e: React.PointerEvent) => {
    if (!dr) return;
    const moved = dr.moved || Math.hypot(e.clientX - dr.x0, e.clientY - dr.y0) > 4;
    if (!moved) return;
    const it = dr.item;
    if (!it.canDrag) { setDr({ ...dr, moved }); return; }
    const col = colAt(e.clientX, dr.mode === "allday" ? allday.current : cols.current);
    const shift = col - dr.col0;
    let span: Span;
    if (dr.mode === "allday" || !it.start) span = { date: addDays(it.date, shift), endDate: addDays(it.endDate, shift) };
    else {
      const delta = snap15(((e.clientY - dr.y0) / H) * 60);
      const s0 = toMin(it.start), e0 = toMin(it.end ?? it.start);
      if (dr.mode === "resize") span = { date: it.date, endDate: it.endDate, start: it.start, end: toHHMM(Math.max(s0 + 15, Math.min(24 * 60 - 1, snap15(e0 + delta)))) };
      else if (it.endDate !== it.date) span = { date: addDays(it.date, shift), endDate: addDays(it.endDate, shift), start: it.start, end: it.end ?? undefined };
      else { const dur = e0 - s0; const s = Math.max(0, Math.min(24 * 60 - 15 - Math.max(0, dur - 15), s0 + delta)); span = { date: addDays(it.date, shift), endDate: addDays(it.date, shift), start: toHHMM(s), end: toHHMM(Math.min(24 * 60 - 1, s + dur)) }; }
    }
    setDr({ ...dr, moved, span });
  };
  const up = () => {
    if (!dr) return;
    const d0 = dr;
    setDr(null);
    if (!d0.moved) { onOpen(d0.item, d0.el); return; }
    if (d0.item.canDrag) onDrop(d0.item, d0.span);
  };
  const ghostOf = (x: Item) => dr?.moved && dr.item.key === x.key;
  const preview = dr?.moved && dr.item.canDrag ? { ...dr.item, date: dr.span.date, endDate: dr.span.endDate, start: dr.span.start ?? null, end: dr.span.end ?? null, key: "preview" } : null;
  return (
    <div className={`glass cal-week${tall ? " tall" : ""}${n < 7 ? " few" : ""}`} style={{ "--cal-n": n } as React.CSSProperties} onPointerMove={moveP} onPointerUp={up} onPointerCancel={() => setDr(null)}>
      <div className="cal-whead">
        <span />
        {days.map((day) => <span key={day} className={day === today ? "today" : ""}><small>{weekday(day)}</small> <b className={day === today ? "cal-dn today" : ""}>{dayNum(day)}</b></span>)}
      </div>
      <div className="cal-allday">
        <span className="lbl">All day</span>
        <div className="cal-adcols" ref={allday}>
          {days.map((day) => (
            <div key={day} className="cal-adcol">
              {items.filter((x) => !x.start && onDay(x, day)).map((x) => <Chip key={x.key} x={x} day={day} onOpen={onOpen} drag={drag} ghost={ghostOf(x)} onPointerDown={down(x, "allday")} />)}
              {preview && !preview.start && onDay(preview, day) && <span className="cal-chip preview" style={{ "--c": colorVar(preview.color) } as React.CSSProperties}>{preview.title}</span>}
            </div>
          ))}
        </div>
      </div>
      <div className="cal-wscroll" ref={scroller}>
        <div className="cal-wbody" style={{ height: 24 * H }}>
          <div className="cal-hours">{Array.from({ length: 24 }, (_, h) => <span key={h} style={{ top: h * H }}>{h === 0 ? "" : clock(`${String(h).padStart(2, "0")}:00`, true)}</span>)}</div>
          <div className="cal-wcols" ref={cols}>
            {days.map((day) => {
              const laid = layoutDay(items, day);
              const pv = preview && preview.start && onDay(preview, day) ? layoutDay([preview], day)[0] : null;
              return (
                <div key={day} className={`cal-wcol${dr?.moved && dr.span.date === day ? " target" : ""}`}
                  onPointerDown={mkDown(day)} onPointerMove={mkMove} onPointerUp={mkUp} onPointerCancel={() => setMk(null)}>
                  {Array.from({ length: 24 }, (_, h) => <i key={h} className="hl" style={{ top: h * H }} />)}
                  {laid.map(({ item: x, top, bottom, col, cols: n }) => (
                    <button key={x.key} type="button" {...holdAttrs(x)} className={`cal-ev${ghostOf(x) ? " ghosted" : ""}${drag && x.canDrag ? " grab" : ""}${((bottom - top) / 60) * H < 40 ? " short" : ""}`}
                      style={{ "--c": colorVar(x.color), top: (top / 60) * H, height: Math.max(22, ((bottom - top) / 60) * H - 2), left: `calc(${(col / n) * 100}% + 2px)`, width: `calc(${100 / n}% - 4px)` } as React.CSSProperties}
                      onPointerDown={down(x, "move")} onClick={(e) => { if (!drag) onOpen(x, e.currentTarget); }}
                      onKeyDown={(e) => { if (drag && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onOpen(x, e.currentTarget); } }}>
                      <b>{x.title}</b>
                      <span>{x.kind === "shoot" ? `${tall ? timeText(x) : `Call ${clock(x.start!)}`}${x.where && !tall ? ` · ${x.where}` : ""}` : `${clock(x.start!)}${x.kind === "event" && tall ? ` · ${x.source}` : ""}`}</span>
                      {drag && x.canDrag && x.endDate === x.date && <i className="cal-grip" onPointerDown={down(x, "resize")} aria-hidden />}
                    </button>
                  ))}
                  {pv && <div className="cal-ev preview" style={{ "--c": colorVar(pv.item.color), top: (pv.top / 60) * H, height: Math.max(22, ((pv.bottom - pv.top) / 60) * H - 2), left: 2, right: 2 } as React.CSSProperties}>
                    <b>{pv.item.title}</b><span>{clock(pv.item.start!)}{pv.item.kind === "event" ? ` · ${pv.item.source}` : ""}</span>
                    <em className="cal-tip">{dr!.mode === "resize" ? `${clock(dr!.span.start!)} – ${clock(dr!.span.end!)}` : `${dayShort(dr!.span.date)} · ${clock(dr!.span.start!).replace(/ [AP]M$/, "")} – ${clock(dr!.span.end!)}`}</em>
                  </div>}
                  {mk?.moved && mk.day === day && (() => { const { s, e } = rangeOf(mk); return (
                    <div className="cal-ev preview cal-new" style={{ "--c": "var(--accent)", top: (s / 60) * H, height: Math.max(22, ((e - s) / 60) * H - 2), left: 2, right: 2 } as React.CSSProperties}>
                      <b>New event</b><span>{clock(toHHMM(s))} – {clock(toHHMM(e))}</span>
                    </div>); })()}
                  {day === today && <i className="cal-now" style={{ top: (now.min / 60) * H }} aria-hidden />}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------- agenda ----------

function AgendaRows({ items, onOpen, empty }: { items: Item[]; onOpen: (x: Item, el: HTMLElement) => void; empty?: string }) {
  if (!items.length) return <p className="secondary cal-empty">{empty ?? "Nothing on."}</p>;
  return <>{items.map((x) => (
    <button key={x.key} type="button" {...holdAttrs(x)} className="cal-arow" onClick={(e) => onOpen(x, e.currentTarget)}>
      <Icon name={x.kind === "shoot" ? "video" : x.kind === "task" ? "flag" : x.kind === "project" ? "folder" : x.kind === "post" ? "send" : "calendar"} size={20} />
      <span className="t"><b>{x.title}</b>
        <small>{x.kind === "project" ? [x.where, `${dayShort(x.date)} – ${dayShort(x.endDate)}`, (x.marks ?? []).map((m) => m.label).join(", ")].filter(Boolean).join(" · ") : [x.kind === "date" ? x.ref.label : null, x.kind === "shoot" && !x.hasEnd ? `Call ${clock(x.start!)}` : timeText(x), x.where, x.kind === "event" ? x.source : null, x.kind === "event" ? "Google" : x.kind === "post" ? "Marketing" : "Portal"].filter(Boolean).join(" · ")}</small></span>
      <Icon name="chevron-right" size={16} />
    </button>
  ))}</>;
}

function Agenda({ from, today, items, onOpen }: { from: string; today: string; items: Item[]; onOpen: (x: Item, el: HTMLElement) => void }) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(from, i)).filter((day) => items.some((x) => onDay(x, day)));
  if (!days.length) return <Card label="Agenda"><p className="secondary cal-empty">Nothing in the next 7 days.</p></Card>;
  return (
    <div className="cal-agenda">
      {days.map((day) => (
        <section key={day} aria-label={dayShort(day)}>
          <h3 className={`cal-ahead${day === today ? " today" : ""}`}>{dayHead(day)}{day === today ? " · TODAY" : ""}</h3>
          <AgendaRows items={items.filter((x) => onDay(x, day))} onOpen={onOpen} />
        </section>
      ))}
    </div>
  );
}

/** M2 (C-048): the iPhone's week strip over the Agenda and Day: Sunday to Saturday of the shown day's week, that day
 *  filled, today in red; click a day to go to it. */
function WeekStrip({ anchor, today, onPick }: { anchor: string; today: string; onPick: (d: string) => void }) {
  const s = startOfWeek(anchor);
  return (
    <div className="cal-strip" role="group" aria-label="Week">
      {Array.from({ length: 7 }, (_, i) => addDays(s, i)).map((day) => (
        <button key={day} type="button" className={`cal-sday${day === anchor ? " on" : ""}${day === today ? " today" : ""}`} aria-pressed={day === anchor} aria-label={dayShort(day)} onClick={() => onPick(day)}>
          <small>{weekday(day).slice(0, 2)}</small><b>{dayNum(day)}</b>
        </button>
      ))}
    </div>
  );
}

// ---------- the rail ----------

function MiniMonth({ anchor, today, onPick, onMonth }: { anchor: string; today: string; onPick: (d: string) => void; onMonth: (d: string) => void }) {
  const days = monthGrid(anchor).slice(0, 35);
  const months = Array.from({ length: 25 }, (_, i) => addMonths(today, i - 12));
  return (
    <Card className="cal-mini" label="Month">
      <label className="cal-minihead">
        <span>{monthTitle(anchor)}</span><Icon name="chevron-down" size={16} />
        <select aria-label="Month" value={firstOfMonth(anchor)} onChange={(e) => onMonth(e.target.value)}>{months.map((m) => <option key={m} value={m}>{monthTitle(m)}</option>)}</select>
      </label>
      <div className="cal-minigrid">
        {["S", "M", "T", "W", "T", "F", "S"].map((w, i) => <span key={i} className="wd">{w}</span>)}
        {days.map((day) => <button key={day} type="button" className={`${day === today ? "today" : ""}${monthOf(day) !== monthOf(anchor) ? " out" : ""}`} onClick={() => onPick(day)} aria-label={dayShort(day)}>{dayNum(day)}</button>)}
      </div>
    </Card>
  );
}

function Eye({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean }) {
  return <button type="button" className={`cal-eye${on ? " on" : ""}`} aria-pressed={on} aria-label={`${on ? "Hide" : "Show"} ${label}`} disabled={disabled} onClick={() => onChange(!on)}><Icon name="eye" size={16} /></button>;
}

function LayersCard({ d, layers, setLayers, social }: { d: Data; layers: Layers; setLayers: (l: Layers) => void; social: boolean }) {
  const setShown = useMutation(api.calendarSync.setShown);
  const setExtra = useMutation(api.calendarAccounts.setCalendar);
  const [toast, show] = useToast();
  const cals = d.conn.calendars;
  const off = d.conn.state !== "ok";
  return (
    <Card className="cal-layers" label="Calendars">
      <div className="cal-eyebrow">In the portal</div>
      <div className="cal-layer"><i style={{ background: "var(--cal-shoot)" }} />Shoots<Eye on={layers.shoots} label="shoots" onChange={(on) => setLayers({ ...layers, shoots: on })} /></div>
      <div className="cal-layer"><i style={{ background: "var(--cal-date)" }} />Edit dates<Eye on={layers.dates} label="edit dates" onChange={(on) => setLayers({ ...layers, dates: on })} /></div>
      <div className="cal-layer"><i style={{ background: "var(--tag-orange-fg)" }} />Projects<Eye on={layers.projects} label="projects" onChange={(on) => setLayers({ ...layers, projects: on })} /></div>
      <div className="cal-layer"><i className="ring" />Tasks<Eye on={layers.tasks} label="tasks" onChange={(on) => setLayers({ ...layers, tasks: on })} /></div>
      {social && <div className="cal-layer"><i style={{ background: "var(--tag-blue-fg)" }} />Social posts<Eye on={!!layers.social} label="social posts" onChange={(on) => setLayers({ ...layers, social: on })} /></div>}
      {cals.length > 0 && <>
        <div className="cal-eyebrow">Google Calendar</div>
        {cals.map((c) => (
          <div key={c.id} className={`cal-layer${off ? " off" : ""}`}><i style={{ background: colorVar(c.color) }} /><span className="nm">{c.name}</span>
            <Eye on={c.on} label={c.name} disabled={off} onChange={async (on) => { try { await setShown({ calendarId: c.id, on }); } catch (e) { show(errText(e)); } }} /></div>
        ))}
      </>}
      {d.extra.filter((a) => a.calendars.length).map((a) => (
        <div key={a.id}>
          <div className="cal-eyebrow">{a.provider === "apple" ? "Apple" : "Google"} · {a.email}</div>
          {a.calendars.map((c) => (
            <div key={c.id} className={`cal-layer${a.disconnected ? " off" : ""}`}><i style={{ background: colorVar(c.color) }} /><span className="nm">{c.name}</span>
              <Eye on={c.on} label={c.name} disabled={a.disconnected || !a.mine} onChange={async (on) => { try { await setExtra({ calendarId: c.id, on }); } catch (e) { show(errText(e)); } }} /></div>
          ))}
        </div>
      ))}
      {toast}
    </Card>
  );
}

/** M3 (Mac parity, C-062 as Heston drew it): the calendars grouped under each account (its email above). Click a row to
 *  show or hide that calendar; click its square to make it the default for new events (prefs "calendar", the same
 *  setting as the iPhone's). × takes one calendar off WP, and "Removed calendars" puts it back (Dec 22). Adding, colours
 *  and removing a whole account stay in Settings › Calendar. */
function ManageCalendars({ d, onClose }: { d: Data; onClose: () => void }) {
  const setShown = useMutation(api.calendarSync.setShown);
  const setExtra = useMutation(api.calendarAccounts.setCalendar);
  const setRemoved = useMutation(api.calendarAccounts.setRemoved);
  const all = useQuery(api.calendarAccounts.list, {}); // Dec 22: which are this person's to remove, and the removed ones
  const setPref = useMutation(api.prefs.set);
  const prefs = useQuery(api.prefs.mine, {}) as Record<string, unknown> | undefined;
  const calPrefs = (prefs?.calendar && typeof prefs.calendar === "object" ? prefs.calendar : {}) as Record<string, unknown>;
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const def = (typeof calPrefs.calendar === "string" ? calPrefs.calendar : null) ?? d.conn.picked ?? null;
  const run = async (key: string, f: () => Promise<unknown>) => { setBusy(key); setErr(null); try { await f(); } catch (e) { setErr(errText(e)); } finally { setBusy(null); } };
  type Row = { id: string; name: string; color: number | string; on: boolean; writable: boolean; busyOnly: boolean; main: boolean; can: boolean; take: boolean };
  const groups: Array<{ key: string; title: string; note?: string; rows: Row[] }> = [
    ...(d.conn.calendars.length ? [{ key: "main", title: d.conn.email ?? "Google Calendar", note: d.conn.state !== "ok" ? "Reconnect this account in Settings › Calendar." : undefined,
      rows: d.conn.calendars.map((c) => ({ id: c.id, name: c.name, color: c.color, on: c.on, writable: c.writable && d.conn.state === "ok", busyOnly: !!c.busyOnly, main: true, can: d.conn.state === "ok", take: !!all?.main?.mine && !c.picked })) }] : []),
    ...d.extra.filter((a) => a.calendars.length).map((a) => ({ key: a.id, title: `${a.provider === "apple" ? "Apple" : "Google"} · ${a.email}`, note: a.disconnected ? "Reconnect this account in Settings › Calendar." : !a.mine ? "Shared with you: only the person who added it can show or hide its calendars." : undefined,
      rows: a.calendars.map((c) => ({ id: c.id, name: c.name, color: c.color, on: c.on, writable: c.writable && !a.disconnected, busyOnly: !!c.busyOnly, main: false, can: !a.disconnected && !!a.mine, take: !!a.mine })) })),
  ];
  const toggle = (r: Row) => { if (r.can) void run(`o${r.id}`, () => (r.main ? setShown({ calendarId: r.id, on: !r.on }) : setExtra({ calendarId: r.id, on: !r.on }))); };
  const makeDefault = (r: Row) => {
    if (!r.writable) { setErr(`${r.name} is view only: new events can only go on a calendar you can add to.`); return; }
    void run(`d${r.id}`, () => setPref({ key: "calendar", value: { ...calPrefs, calendar: r.id } }));
  };
  return (
    <Modal onClose={onClose} label="Manage calendars" width={520}>
      <div className="crm-dialog cal-manage">
        <DialogHeader eyebrow="Calendar" title="Manage calendars" body="Click a calendar to show or hide it. Click its square to make it the default for new events, or × to remove it from WP." onClose={onClose} />
        {groups.map((g) => (
          <section key={g.key} className="cal-mgroup" aria-label={g.title}>
            <h3 className="cal-mtitle">{g.title}</h3>
            {g.note && <p className="cal-mnote">{g.note}</p>}
            {g.rows.map((r) => (
              <div key={r.id} className={`cal-mrow${r.on ? "" : " hidden"}`}>
                <button type="button" className={`cal-msq${def === r.id ? " def" : ""}`} style={{ "--c": colorVar(r.color as Item["color"]) } as React.CSSProperties} onClick={() => makeDefault(r)}
                  aria-label={def === r.id ? `${r.name}, default for new events` : `Make ${r.name} the default for new events`} aria-pressed={def === r.id}>
                  {def === r.id && <Icon name="check" size={14} />}
                </button>
                <button type="button" className="cal-mname" role="switch" aria-checked={r.on} disabled={!r.can} onClick={() => toggle(r)} title={r.on ? "Hide from the calendar" : "Show on the calendar"}>
                  <span>{r.name}{r.writable ? "" : <small> · {r.busyOnly ? "only shares busy times" : "view only"}</small>}</span>
                  {busy === `o${r.id}` ? <span className="cal-mspin" aria-hidden /> : !r.on && <Icon name="eye-off" size={16} />}
                </button>
                {r.take && <button type="button" className="cal-mx" disabled={busy === `x${r.id}`} aria-label={`Remove ${r.name}`} title="Remove from WP (it stays in your account)" onClick={() => void run(`x${r.id}`, () => setRemoved({ calendarId: r.id, removed: true }))}><Icon name="close" size={16} /></button>}
              </div>
            ))}
          </section>
        ))}
        {!!all?.removed.length && (
          <section className="cal-mgroup" aria-label="Removed calendars">
            <h3 className="cal-mtitle">Removed calendars</h3>
            <p className="cal-mnote">Nothing was deleted in Google or Apple.</p>
            {all.removed.map((r) => (
              <div key={r.id} className="cal-mrow gone"><span className="cal-mgone">{r.name}<small> · {r.account}</small></span>
                <Button variant="ghost" loading={busy === `b${r.id}`} aria-label={`Put back ${r.name}`} onClick={() => void run(`b${r.id}`, () => setRemoved({ calendarId: r.id, removed: false }))}>Put back</Button></div>
            ))}
          </section>
        )}
        {err && <p className="calx-err" role="alert">{err}</p>}
        <div className="dfoot"><Button onClick={() => { onClose(); navigate("/settings/calendar"); }}>Add account</Button><Button variant="primary" onClick={onClose}>Done</Button></div>
      </div>
    </Modal>
  );
}

function useReconnect() {
  const authUrl = useAction(api.calendar.authUrl);
  const [busy, setBusy] = useState(false);
  const [toast, show] = useToast();
  const go = async () => { setBusy(true); try { const inPhone = googleInApp("connect"); if (inPhone) { if ("email" in await inPhone) show("Google Calendar is connected."); setBusy(false); return; } const app = returnApp(); location.href = await authUrl(app); if (app.app) setBusy(false); } catch (e) { show(errText(e)); setBusy(false); } };
  return { go, busy, toast };
}

function SyncCard({ d }: { d: Data }) {
  const sync = useAction(api.calendarSync.syncNow);
  const [busy, setBusy] = useState(false);
  const [toast, show] = useToast();
  const re = useReconnect();
  const c = d.conn;
  if (c.state === "none") return (
    <Card className="cal-sync" label="Google Calendar">
      <div className="cal-synch"><span className="calx-dot warn" />Google Calendar isn't connected</div>
      <p className="secondary">Connect it to see your own events next to your shoots, and to add events from here.</p>
      <div><ButtonLink size="sm" to="/settings/calendar" iconEnd={false}>Connect Google</ButtonLink></div>
    </Card>
  );
  if (c.state === "disconnected") return (
    <Card className="cal-sync" label="Google Calendar">
      <div className="cal-synch"><span className="calx-dot warn" />Google disconnected</div>
      <p className="secondary">Events here stopped syncing {c.disconnectedAt ? at(c.disconnectedAt) : "a while ago"}. Nothing was lost.</p>
      <div><Button size="sm" variant="primary" loading={re.busy} onClick={re.go}>Reconnect Google</Button></div>{re.toast}
    </Card>
  );
  return (
    <Card className="cal-sync" label="Google Calendar">
      <div className="cal-synch"><span className="calx-dot" />Synced with Google</div>
      <p className="secondary">{c.email} · {ago(c.lastSyncedAt)}. Changes here and in Google stay in step.{!c.picked ? " Pick the calendar for new events in Settings › Calendar." : ""}</p>
      <div><Button size="sm" loading={busy} onClick={async () => { setBusy(true); try { const r = await sync({}); show(r.state === "ok" ? "Synced." : r.state === "partial" ? "Synced part of your calendar. The rest comes in with the next sync." : r.state === "busy" ? "Already syncing." : r.state === "disconnected" ? "Google disconnected. Reconnect Google." : "Google didn't answer. Try again in a minute."); } catch (e) { show(errText(e)); } finally { setBusy(false); } }}>Sync now</Button></div>
      {toast}
    </Card>
  );
}

function Disconnected() {
  const re = useReconnect();
  return (
    <div className="cal-banner" role="status">
      <Icon name="alert" size={20} />
      <div className="t"><b>Google Calendar is disconnected</b><span>Your Google events are hidden until you reconnect. Shoots and edit dates are still here. Nothing in Google was changed.</span></div>
      <Button size="sm" loading={re.busy} onClick={re.go}>Reconnect Google</Button>{re.toast}
    </div>
  );
}

// ---------- the phone month ----------

function PhoneMonth({ anchor, today, items, picked, onPick }: { anchor: string; today: string; items: Item[]; picked: string; onPick: (d: string) => void }) {
  const days = monthGrid(anchor).slice(0, 35);
  return (
    <Card className="cal-pmonth" label={monthTitle(anchor)}>
      <div className="cal-pgrid">
        {["S", "M", "T", "W", "T", "F", "S"].map((w, i) => <span key={i} className="wd">{w}</span>)}
        {days.map((day) => {
          const here = items.filter((x) => onDay(x, day) && (x.kind !== "project" || !!markOn(x, day))); // a project dots only its key dates
          return (
            <button key={day} type="button" className={`${day === today ? "today" : ""}${day === picked ? " picked" : ""}${monthOf(day) !== monthOf(anchor) ? " out" : ""}`} onClick={() => onPick(day)} aria-label={`${dayShort(day)}${here.length ? `, ${here.length} on` : ""}`}>
              <span>{dayNum(day)}</span>
              <span className="dots">{here.slice(0, 3).map((x) => <i key={x.key} style={{ background: colorVar(x.color) }} />)}</span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}

// ---------- the event, opened ----------

function Popover({ item, rect, d, narrow, onClose, onEdit }: { item: Item; rect: DOMRect | null; d: Data | undefined; narrow: boolean; onClose: () => void; onEdit: () => void }) {
  const remove = useMutation(api.calendarSync.remove);
  const cancelShoot = useMutation(api.shoots.cancel);
  const [ask, confirmNode] = useConfirm();
  const [toast, show] = useToast();
  const { perms } = usePerms();
  const ref = useRef<HTMLDivElement>(null);
  const ev = item.kind === "event" ? d?.events.find((e) => e._id === item.ref.eventId) : null;
  const shoot = item.kind === "shoot" ? d?.shoots.find((s) => s._id === item.ref.shootId) : null;
  const picked = d?.conn.calendars.find((c) => c.picked)?.name ?? null;
  // WP Meetings (M2): the event's own meeting page, or a new one with its title, time and people.
  const meeting = useQuery(api.meetings.forEvent, ev && perms.meetings ? { eventId: ev._id } : "skip");
  const startMeeting = useMutation(api.meetings.startFrom);
  const [starting, setStarting] = useState(false);
  const notes = async () => {
    if (!ev || starting) return;
    setStarting(true);
    try { const id = meeting?.meetingId ?? (await startMeeting({ eventId: ev._id })); onClose(); navigate(`/work/meetings?meeting=${id}`); } catch (e) { show(errText(e)); setStarting(false); }
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !pickerOpen()) { e.stopPropagation(); onClose(); } };
    const click = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node) && !(e.target as HTMLElement).closest?.(".dialog")) { swallowNextClick(); onClose(); } }; // Nov 17: the closing tap opens nothing
    window.addEventListener("keydown", k, true);
    const t = setTimeout(() => window.addEventListener("pointerdown", click), 0);
    ref.current?.querySelector<HTMLElement>("button, a")?.focus();
    return () => { window.removeEventListener("keydown", k, true); clearTimeout(t); window.removeEventListener("pointerdown", click); };
  }, [onClose]);
  const synced = item.kind === "date" ? null : item.kind === "shoot" ? (shoot?.calError ? `Not saved to Google: ${shoot.calError}` : shoot?.saving ? "Saving to Google…" : shoot?.onGoogle ? `Synced to Google ${ago(shoot.syncedAt)}` : null)
    : ev?.pushError ? `Not saved to Google: ${ev.pushError}` : ev?.pending ? "Saving to Google…" : `Synced to Google ${ago(ev?.syncedAt)}`;
  const people = item.kind === "shoot" ? shoot?.crew ?? [] : item.guests;
  const W = 340;
  const style: React.CSSProperties = narrow || !rect ? {} : (() => {
    const left = rect.right + 12 + W < window.innerWidth ? rect.right + 12 : Math.max(12, rect.left - 12 - W);
    const top = Math.max(12, Math.min(rect.top, window.innerHeight - 340));
    return { left, top, width: W };
  })();
  const del = async () => {
    if (item.kind === "shoot") {
      if (!(await ask({ title: "Cancel this shoot?", body: "It comes off the calendar and Google Calendar, and the client's people see it's cancelled in their Inbox.", yes: "Cancel shoot", no: "Keep it" }))) return;
      try { await cancelShoot({ shootId: item.ref.shootId as Id<"shoots"> }); onClose(); } catch (e) { show(errText(e)); }
      return;
    }
    const n = item.guests.length;
    if (!(await ask({ title: `Delete “${item.title}”?`, body: `It's deleted from Google Calendar too.${n ? ` Google emails its ${n} guest${n === 1 ? "" : "s"} that it's cancelled.` : ""}${ev?.recurring ? " Only this occurrence goes." : ""}`, yes: "Delete" }))) return;
    try { await remove({ eventId: item.ref.eventId! }); onClose(); } catch (e) { show(errText(e)); }
  };
  const inner = (
    <div className="cal-pop-in">
      <div className="cal-pophead"><i style={{ background: colorVar(item.color) }} /><b>{item.title}</b><button type="button" className="x" aria-label="Close" onClick={onClose}><Icon name="close" size={20} /></button></div>
      <ul className="cal-facts">
        {item.kind === "date" && <li><Icon name="stage" size={16} />{item.ref.label}</li>}
        <li><Icon name="clock" size={16} />{dayShort(item.date)}{item.endDate !== item.date ? ` – ${dayShort(item.endDate)}` : ""} · {timeText(item)}</li>
        {item.where && <li><Icon name="map-pin" size={16} />{item.where}</li>}
        <li><Icon name="calendar" size={16} />{item.kind === "event" ? `${item.source} · on Google Calendar` : item.kind === "shoot" ? (shoot?.onGoogle && picked ? `${picked} · on Google Calendar` : "Portal only") : `Edit dates · ${picked ? `on ${picked}` : "portal"}`}</li>
        {people.length > 0 && <li><Icon name="users" size={16} />{people.join(", ")}</li>}
        {ev?.recurring && <li><Icon name="info" size={16} />Repeats in Google. Changes here are for this occurrence only.</li>}
        {ev?.detailsHidden && <li><Icon name="info" size={16} />This calendar only shares when it's busy. Ask its owner to share all event details to see titles here.</li>}
        {ev?.readOnly && !ev.detailsHidden && <li><Icon name="lock" size={16} />Read only here: someone else's invite, or a calendar you can only read.</li>}
        {item.kind === "date" && <li><Icon name="info" size={16} />Written to Google from the portal. Change it here: a change made in Google is put back.</li>}
      </ul>
      {synced && <div className={`cal-synced${ev?.pushError || shoot?.calError ? " bad" : ""}`}><i />{synced}</div>}
      <div className="cal-popacts">
        {item.kind === "shoot" && (shoot?.sheetId ? <ButtonLink size="sm" variant="primary" to={`/production/call-sheets/${shoot.sheetId}`} iconEnd={false}>Open call sheet</ButtonLink>
          : <ButtonLink size="sm" variant="primary" to={`/projects/${item.ref.projectId}`} iconEnd={false}>Open project</ButtonLink>)}
        {item.kind === "date" && <ButtonLink size="sm" variant="primary" to={`/projects/${item.ref.projectId}`} iconEnd={false}>Open project</ButtonLink>}
        {(item.kind === "shoot" || (item.kind === "event" && !ev?.readOnly)) && <Button size="sm" onClick={onEdit}>Edit</Button>}
        {meeting && <Button size="sm" icon="users" loading={starting} onClick={() => void notes()}>{meeting.meetingId ? "Open meeting notes" : "Start meeting notes"}</Button>}
      </div>
      {item.kind !== "date" && (
        <div className="cal-popfoot">
          {ev?.htmlLink ? <a href={ev.htmlLink} target="_blank" rel="noreferrer">Open in Google</a> : <span />}
          {(item.kind === "shoot" || !ev?.readOnly) && <button type="button" onClick={del}>Delete</button>}
        </div>
      )}
      {confirmNode}{toast}
    </div>
  );
  if (narrow) return <Modal onClose={onClose} label={item.title}><div ref={ref}>{inner}</div></Modal>;
  return createPortal(<div ref={ref} className="cal-pop" role="dialog" aria-label={item.title} style={style}>{inner}</div>, document.body);
}

function EditShoot({ item, onClose }: { item: Item; onClose: () => void }) {
  const data = useQuery(api.shoots.forProject, { projectId: item.ref.projectId! });
  const [toast, show] = useToast();
  const shoot = data?.shoots.find((s) => s._id === item.ref.shootId) ?? null;
  if (!data || !shoot) return null;
  return <>{<ShootDialog projectId={item.ref.projectId as Id<"projects">} label={item.title} data={data} shoot={shoot} client={null} people={data.people} onClose={onClose} show={show} />}{toast}</>;
}

// ---------- New event / Edit ----------

type Init = Partial<Span> & { title?: string; where?: string; notes?: string; repeat?: string; conference?: string; busy?: boolean; visibility?: string; reminder?: number };
const REPEATS = ["Does not repeat", "Every day", "Every weekday", "Every week", "Every month", "Every year"];
const REMINDERS: Array<[number, string]> = [[-1, "None"], [0, "At the start"], [10, "10 minutes before"], [15, "15 minutes before"], [30, "30 minutes before"], [60, "1 hour before"], [1440, "1 day before"]];
const CONFERENCE: Array<[string, string]> = [["", "None"], ["meet", "Google Meet"], ["zoom", "Wrangler Zoom"]];
/** The event's repeat as one of the form's choices; a rule the form doesn't offer shows as it is and is sent only if changed. */
const repeatLabel = (r: string | null | undefined) => (!r ? REPEATS[0] : REPEATS.find((x) => x.toLowerCase() === r.toLowerCase()) ?? r);

function EventForm({ data, edit, init, onClose, onDuplicate, page }: { data: Data | undefined; edit?: Item; init?: Init; onClose: () => void; onDuplicate?: (init: Init) => void; page?: boolean }) {
  const create = useMutation(api.calendarSync.create);
  const update = useMutation(api.calendarSync.update);
  const links = useQuery(api.calendarSync.linkOptions, {});
  const ev = edit ? data?.events.find((e) => e._id === edit.ref.eventId) : null;
  const now = nowLocal();
  const nextHour = toHHMM(Math.min(22 * 60, Math.ceil((now.min + 1) / 60) * 60));
  const [title, setTitle] = useState(edit?.title ?? init?.title ?? "");
  const [date, setDate] = useState(edit?.date ?? init?.date ?? now.date);
  const [endDate, setEndDate] = useState(edit?.endDate ?? init?.endDate ?? init?.date ?? now.date);
  const [allDay, setAllDay] = useState(edit ? !edit.start : false);
  const [start, setStart] = useState(edit?.start ?? init?.start ?? nextHour);
  const [end, setEnd] = useState(edit?.end ?? init?.end ?? toHHMM(toMin(nextHour) + 60));
  // C-058: the main account's calendars, then each added account's (the ones it can write to).
  const cals = data ? [...data.conn.calendars.filter((c) => c.writable), ...data.extra.filter((a) => !a.disconnected).flatMap((a) => a.calendars.filter((c) => c.writable).map((c) => ({ ...c, name: `${c.name} · ${a.email}` })))] : [];
  const prefs = useQuery(api.prefs.mine, {}) as Record<string, unknown> | undefined;
  const prefCal = prefs?.calendar && typeof prefs.calendar === "object" ? (prefs.calendar as { calendar?: unknown }).calendar : undefined;
  const [calendarId, setCalendarId] = useState(ev?.calendarId ?? (data?.conn.picked ?? ""));
  // M3: the default chosen in Manage calendars (or on the iPhone) once the settings load, if it can still take events.
  const [calTouched, setCalTouched] = useState(false);
  useEffect(() => { if (!ev && !calTouched && typeof prefCal === "string" && cals.some((c) => c.id === prefCal)) setCalendarId(prefCal); }, [prefCal, cals.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const [where, setWhere] = useState(edit?.where ?? init?.where ?? "");
  const [guests, setGuests] = useState((ev?.guestEmails ?? []).join(", "));
  const [link, setLink] = useState(ev?.shootId ? `s:${ev.shootId}` : ev?.projectId ? `p:${ev.projectId}` : "");
  // M2 (Mac parity, C-045): the iPhone's EventSheet fields, kept by the website since PR 80: repeat, conferencing,
  // notes, busy or free, visibility and an alert. On an edit only what changed is sent (repeat), and "none" takes a
  // call link off (a missing field reads as unchanged).
  const repeat0 = repeatLabel(ev?.repeat ?? init?.repeat ?? null);
  const [repeat, setRepeat] = useState(repeat0);
  const [notes, setNotes] = useState(ev?.description ?? init?.notes ?? "");
  const [conference, setConference] = useState<string>(ev?.conference?.kind ?? init?.conference ?? "");
  const [busyFree, setBusyFree] = useState(ev ? (ev.busy ?? true) : (init?.busy ?? true));
  const [visibility, setVisibility] = useState<string>(ev?.visibility ?? init?.visibility ?? "default");
  const [reminder, setReminder] = useState<number>(ev ? (ev.reminders ? (ev.reminders.length ? ev.reminders[0] : -1) : 10) : (init?.reminder ?? 10));
  const zoomOn = !!data?.zoomOn; // not zoom.settings: that's the owner's alone, and a team member makes events too
  const acct = (id: string | null | undefined) => (id ? data?.extra.find((a) => a.calendars.some((c) => c.id === id)) : undefined);
  const kind = acct(ev ? ev.calendarId : calendarId)?.provider ?? "main";
  const confs = kind === "apple" ? [] : kind === "google" ? ["meet"] : ["meet", ...(zoomOn && repeat === REPEATS[0] ? ["zoom"] : [])];
  const noGuests = kind === "apple";
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ask, setAsk] = useState<Span | null>(null);
  const emails = guests.split(/[,;\s]+/).map((g) => g.trim()).filter(Boolean);
  const before = (ev?.guestEmails ?? []).map((g) => g.toLowerCase());
  const now_ = [...new Set(emails.map((g) => g.toLowerCase()))];
  const added = now_.filter((g) => !before.includes(g)), removed = before.filter((g) => !now_.includes(g)), kept = now_.filter((g) => before.includes(g));
  const span = (): Span => ({ date, endDate: endDate < date ? date : endDate, ...(allDay ? {} : { start, end }) });
  const save = async (notify?: boolean) => {
    setBusy(true); setErr(null);
    const s = span();
    const extras = {
      ...(notes.trim() || ev?.description ? { description: notes.trim() } : {}),
      ...(repeat !== repeat0 ? { repeat: repeat.toLowerCase() } : {}),
      reminders: reminder >= 0 ? [reminder] : [], busy: busyFree,
      ...(ev || visibility !== "default" ? { visibility: visibility as "default" | "public" | "private" } : {}),
      ...(conference && confs.includes(conference) ? { conference: conference as "meet" | "zoom" } : ev?.conference ? { conference: "none" as const } : {}),
    };
    const base = { title, ...s, location: where, guests: noGuests ? [] : emails, ...extras, ...(link.startsWith("s:") ? { shootId: link.slice(2) } : {}), ...(link.startsWith("p:") ? { projectId: link.slice(2) } : {}) };
    try {
      if (edit) {
        const timeChanged = s.date !== edit.date || s.endDate !== edit.endDate || (s.start ?? null) !== edit.start || (s.end ?? null) !== edit.end;
        if (notify === undefined && ((timeChanged && emails.length) || added.length || removed.length)) { setAsk(s); setBusy(false); return; }
        await update({ eventId: edit.ref.eventId!, ...base, notify: !!notify });
      } else await create({ ...base, ...(calendarId ? { calendarId } : {}) });
      onClose();
    } catch (e) { setErr(errText(e)); setBusy(false); }
  };
  const fields = (
    <>
      <label className="wp-field"><span className="wp-field-label">Title</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Location scout · Floor Trader" autoFocus maxLength={200} /></label>
      <div className="cal-frow">
        <label className="wp-field grow"><span className="wp-field-label">Date</span><DateInput className="input" value={date} onChange={(e) => { setDate(e.target.value); if (endDate < e.target.value || endDate === date) setEndDate(e.target.value); }} /></label>
        {!allDay && <>
          <label className="wp-field"><span className="wp-field-label">Start</span><TimeInput className="input" step={900} value={start} onChange={(e) => { const v = e.target.value; const dur = toMin(end) - toMin(start); setStart(v); if (v && dur > 0) setEnd(toHHMM(Math.min(24 * 60 - 1, toMin(v) + dur))); }} /></label>
          <label className="wp-field"><span className="wp-field-label">End</span><TimeInput className="input" step={900} value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        </>}
        {allDay && <label className="wp-field grow"><span className="wp-field-label">Last day</span><DateInput className="input" min={date} value={endDate} onChange={(e) => setEndDate(e.target.value)} /></label>}
      </div>
      <div className="cal-allrow"><span>All day</span><Toggle checked={allDay} onChange={setAllDay} label="All day" /></div>
      <label className="wp-field"><span className="wp-field-label">Repeat</span>
        <select className="input" value={repeat} onChange={(e) => setRepeat(e.target.value)} disabled={!!ev?.recurring}>
          {[...REPEATS, ...(REPEATS.includes(repeat) ? [] : [repeat])].map((r) => <option key={r} value={r}>{r}</option>)}
        </select>{ev?.recurring && <span className="wp-field-hint">One occurrence of a repeating event: change the repeat on the series in Google.</span>}</label>
      {!noGuests && <label className="wp-field"><span className="wp-field-label">Guests</span><input className="input" value={guests} onChange={(e) => setGuests(e.target.value)} inputMode="email" placeholder="" />
        <span className="wp-field-hint">{page ? "Google sends the invites." : "Email addresses. Google sends the invites."}</span></label>}
      {(confs.length > 0 || conference) && <label className="wp-field"><span className="wp-field-label">Conferencing</span>
        <select className="input" value={conference} onChange={(e) => setConference(e.target.value)}>
          {CONFERENCE.filter(([k]) => k === "" || k === conference || confs.includes(k)).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>{ev?.conference?.url && <span className="wp-field-hint"><a href={ev.conference.url} target="_blank" rel="noreferrer">Join link</a></span>}</label>}
      <label className="wp-field"><span className="wp-field-label">Where</span><input className="input" value={where} onChange={(e) => setWhere(e.target.value)} maxLength={300} /></label>
      <label className="wp-field"><span className="wp-field-label">Notes</span><textarea className="input" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={8000} /></label>
      {!edit && <label className="wp-field"><span className="wp-field-label">Calendar</span>
        <select className="input" value={calendarId} onChange={(e) => { setCalTouched(true); setCalendarId(e.target.value); }}>{cals.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <span className="wp-field-hint">One of your connected calendars.</span></label>}
      <div className="cal-frow cal-frow3">
        <label className="wp-field"><span className="wp-field-label">Show as</span>
          <select className="input" value={busyFree ? "busy" : "free"} onChange={(e) => setBusyFree(e.target.value === "busy")}><option value="busy">Busy</option><option value="free">Free</option></select></label>
        <label className="wp-field"><span className="wp-field-label">Visibility</span>
          <select className="input" value={visibility} onChange={(e) => setVisibility(e.target.value)}><option value="default">Default visibility</option><option value="public">Public</option><option value="private">Private</option></select></label>
        <label className="wp-field"><span className="wp-field-label">Alert</span>
          <select className="input" value={reminder} onChange={(e) => setReminder(Number(e.target.value))}>{REMINDERS.map(([m, l]) => <option key={m} value={m}>{l}</option>)}</select></label>
      </div>
      {!page && <label className="wp-field"><span className="wp-field-label">Link to a shoot or project (optional)</span>
        <select className="input" value={link} onChange={(e) => setLink(e.target.value)}>
          <option value="">None</option>
          {(links?.shoots ?? []).length > 0 && <optgroup label="Shoots">{links!.shoots.map((s) => <option key={s._id} value={`s:${s._id}`}>{s.label}</option>)}</optgroup>}
          {(links?.projects ?? []).length > 0 && <optgroup label="Projects">{links!.projects.map((p) => <option key={p._id} value={`p:${p._id}`}>{p.label}</option>)}</optgroup>}
        </select></label>}
      {err && <p className="calx-err" role="alert">{err}</p>}
    </>
  );
  const remove = useMutation(api.calendarSync.remove);
  const [confirm, confirmNode] = useConfirm();
  const del = async () => {
    if (!edit) return;
    const n = (ev?.guestEmails ?? []).length;
    if (!(await confirm({ title: `Delete “${edit.title}”?`, body: `It's deleted from Google Calendar too.${n ? ` Google emails its ${n} guest${n === 1 ? "" : "s"} that it's cancelled.` : ""}${ev?.recurring ? " Only this occurrence goes." : ""}`, yes: "Delete" }))) return;
    try { await remove({ eventId: edit.ref.eventId! }); onClose(); } catch (e) { setErr(errText(e)); }
  };
  // The ⋯ menu (as on the iPhone's event sheet): Duplicate opens a new event with these details; Delete last, in red.
  const more = (
    <div className="cal-formmore">
      <Menu align="end" label="Event options" trigger={(p) => <button {...p} type="button" className="icon-btn" aria-label="Event options"><Icon name="more" size={20} /></button>}>
        <MenuItem onSelect={() => onDuplicate?.({ date, endDate, ...(allDay ? {} : { start, end }), title, where, notes, repeat, conference, busy: busyFree, visibility, reminder })}>Duplicate</MenuItem>
        <MenuItem onSelect={() => navigate("/settings/calendar")}>Calendar settings</MenuItem>
        {edit && <MenuItem danger onSelect={() => void del()}>Delete event</MenuItem>}
      </Menu>
    </div>
  );
  const timeMoved = !!ask && !!edit && (ask.date !== edit.date || ask.endDate !== edit.endDate || (ask.start ?? null) !== edit.start || (ask.end ?? null) !== edit.end);
  const askNode = ask && edit && (added.length || removed.length
    ? <NotifyDialog title={title || edit.title} added={added} removed={removed} kept={kept} timeChanged={timeMoved} onCancel={() => setAsk(null)} onSave={(n) => { setAsk(null); void save(n); }} />
    : <MoveDialog item={{ ...edit, guests: emails }} span={ask} onCancel={() => setAsk(null)} onMove={(n) => { setAsk(null); void save(n); }} />);
  if (page) return (
    <>
      <div className="wp-page cal cal-newpage">
        <button type="button" className="cal-back" onClick={onClose}><Icon name="arrow-left" size={20} />Calendar</button>
        <PageHeader title={edit ? "Edit event" : "New event"} sub="Saved to Google Calendar." actions={more} />
        <Card label="Event" className="cal-formcard"><div className="cal-form">{fields}</div></Card>
        <div className="cal-pagefoot"><button className="btn ghost" type="button" onClick={onClose}>Cancel</button><Button variant="primary" loading={busy} onClick={() => save()}>Save event</Button></div>
      </div>
      {askNode}{confirmNode}
    </>
  );
  return (
    <Modal onClose={onClose} label={edit ? "Edit event" : "New event"} width={600}>
      <div className="crm-dialog cal-form">
        <DialogHeader eyebrow="Calendar" title={edit ? "Edit event" : "New event"} body="Saved to Google Calendar. Changes here and in Google stay in step." onClose={onClose} />
        {more}
        {fields}
        <div className="dfoot"><button className="btn ghost" type="button" onClick={onClose}>Cancel</button><Button variant="primary" loading={busy} onClick={() => save()}>Save event</Button></div>
      </div>
      {askNode}{confirmNode}
    </Modal>
  );
}
