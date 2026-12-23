// D248 (Dec 8) Manager › Tasks, built to S9 "Manager (D245)": My tasks 1231:152604, a task open 1231:153323, quick add
// 1232:152593 / 153573 / 154378, All tasks as a Table 1233:154477 and a Board 1233:155239, and the phone screens 1237:*.
// One page, three tabs (My tasks · All tasks · Templates) and four views (List · Board · Table · Calendar).
// What a task holds (priority, date and deadline, reminders, labels, comments, files) is convex/work.ts and lib/tasks.ts.
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAction, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps } from "../../lib/router";
import { inDesktopApp } from "../../lib/inApp";
import { Menu, MenuGroup, MenuItem, MenuLabel, MenuSep, Modal, useConfirm, useMenuClose, useToast } from "../../ui/kit";
import { Avatar, Button, Checkbox, DialogHeader, EmptyState, PageHeader, SkeletonRows, StatusChip, TextField } from "../../ui/wp";
import { Icon, type IconName } from "../../ui/Icon";
import { errLine, type ItemSpec } from "../../ui/hold";
import { DragScope, Holdable, dropZone, type DropAt } from "../../ui/holdDrag";
import { assignedOnly, type TeamRole } from "../../../convex/lib/perms";
import { AttachDialog } from "../projects/Homes";
import { PicturesOn, useHasPictures } from "../pictures/shared";
import { homeLink } from "../creative/parts";
import { usePerms } from "../../lib/teamAccess";
import { useColumns, type Col } from "../../ui/columns";
import { MAX_ATTACHMENT_BYTES, PRIORITIES, PRIORITY_LABEL, PRIORITY_RANK, beforeLabel, clock, dateGroup, fileDay, reminderTimes, type DateGroup, type Priority } from "../../../convex/lib/tasks";
import { DateInput, MonthPicker, TimeInput } from "../../ui/pickers";
import { beforesLeft, centralNote, stillAhead, studioClock, toCentral, toMine } from "../../lib/myTime";
import { localToday } from "../../lib/pickDates";

export type Task = FunctionReturnType<typeof api.work.all>["tasks"][number];
type Full = NonNullable<FunctionReturnType<typeof api.work.get>>;
export type Status = "todo" | "doing" | "waiting" | "done";
type Home = { type: "client" | "project" | "shoot" | "lead"; id: string } | null;
type View = "list" | "board" | "table" | "calendar";
type GroupBy = "date" | "project" | "priority" | "status" | "stage";
/** A reminder as it's picked: a Central day and time, or so many minutes before the task's date and time (C-091). */
type Reminder = { day: string; time: string; zone?: string } | { before: number };

export const STATUS: Record<Status, { label: string; tone: "neutral" | "accent" | "warning" | "success" }> = { todo: { label: "To do", tone: "neutral" }, doing: { label: "In progress", tone: "accent" }, waiting: { label: "Waiting", tone: "warning" }, done: { label: "Done", tone: "success" } };
const STAGES = [["pre", "Pre-pro"], ["prin", "Prin-pro"], ["post", "Post-pro"], ["delivery", "Delivery"]] as const;
const HOME_ICON: Record<string, IconName> = { project: "folder", client: "building", shoot: "camera", lead: "funnel" };
const GROUP_LABEL: Record<GroupBy, string> = { date: "Date", project: "Project", priority: "Priority", status: "Status", stage: "Project stage" };
const VIEWS: Array<{ key: View; label: string; icon: IconName }> = [{ key: "list", label: "List", icon: "check" }, { key: "board", label: "Board", icon: "layers" }, { key: "table", label: "Table", icon: "chart" }, { key: "calendar", label: "Calendar", icon: "calendar" }];
const REPEAT_SHORT = (r: NonNullable<Task["repeat"]>) => (r.after ? `Again a ${r.every} after` : r.every === "day" ? "Daily" : r.every === "week" ? "Weekly" : "Monthly");
export const plusDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const fmt = (d: string, weekday: boolean) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...(weekday ? { weekday: "short" as const } : {}), month: "short", day: "numeric" });
/** "Today", "Nov 19" inside this week (and for a day gone by), "Mon, Nov 23" after it (the frames' wording). */
export const dayLabel = (d: string, today: string) => (d === today ? "Today" : fmt(d, dateGroup(d, today) === "later"));
/** The date with its time, when it has one: "Nov 19, 2:00 PM". */
export const dueLabel = (t: { due: string | null; dueTime: string | null }, today: string) => `${dayLabel(t.due!, today)}${t.dueTime ? `, ${studioClock(t.dueTime)}` : ""}`;
const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const typing = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
function useSaved<T extends string>(key: string, first: T, ok: readonly T[]): [T, (v: T) => void] {
  const [v, set] = useState<T>(() => { try { const s = localStorage.getItem(key) as T | null; return s && ok.includes(s) ? s : first; } catch { return first; } });
  return [v, (n: T) => { set(n); try { localStorage.setItem(key, n); } catch { /* fine */ } }];
}

// D248 (S9 "Manager / Tasks"): the three Tasks pages share one tab strip; To-do lists is its own page in Manager
export function TaskTabs({ here, tools }: { here: string; tools?: React.ReactNode }) {
  const { perms } = usePerms();
  const T: [string, string][] = [["My tasks", "/work"], ...(perms.projects ? [["All tasks", "/work/all"], ["Templates", "/work/templates"]] as [string, string][] : [])];
  return (
    <div className="mg-tabsrow">
      <nav className="wp-tabstrip" aria-label="Tasks">{T.map(([l, to]) => <a key={to} {...linkProps(to)} aria-current={l === here ? "page" : undefined}>{l}</a>)}</nav>
      {tools && <div className="mg-tools">{tools}</div>}
    </div>
  );
}

/** The round tick, ringed in the task's priority colour (High red, Medium orange, Low blue, None grey). */
export function Tick({ done, onToggle, label, prio = "none", big }: { done: boolean; onToggle: () => void; label: string; prio?: Priority; big?: boolean }) {
  return <button type="button" className={`mg-tick p-${prio}${done ? " on" : ""}${big ? " big" : ""}`} aria-pressed={done} aria-label={label} onClick={(e) => { e.stopPropagation(); onToggle(); }}>{done && <Icon name="check" size={14} plain />}</button>;
}
const Dot = ({ p }: { p: Priority }) => <span className={`mg-dot p-${p}`} aria-hidden />;
export function HomeBit({ home }: { home: Task["home"] }) {
  return home ? <a className="mg-home" {...linkProps(homeLink(home))} onClick={(e) => e.stopPropagation()}><Icon name={HOME_ICON[home.type] ?? "folder"} size={14} /><span>{home.name}</span></a>
    : <span className="mg-home none"><Icon name="folder" size={14} /><span>Not attached</span></span>;
}
function Who({ t }: { t: Task }) {
  return t.audience === "client" ? <StatusChip tone="accent">For the client</StatusChip> : t.audience === "vendor" ? <StatusChip tone="accent">For {t.vendor?.name ?? "the vendor"}</StatusChip> : null;
}
export function MetaLine({ t, today }: { t: Task; today: string }) {
  const open = t.status !== "done";
  const bits = [
    t.due && <span key="d" className={open && t.due < today ? "late" : t.due === today ? "today" : ""}><Icon name="calendar" size={14} />{dueLabel(t, today)}</span>,
    t.deadline && <span key="dl" className={open && t.deadline < today ? "late" : ""}><Icon name="flag" size={14} />Deadline {fmt(t.deadline, false)}</span>,
    t.subtasks.total > 0 && <span key="s" title="Sub-tasks"><Icon name="check" size={14} />{t.subtasks.done}/{t.subtasks.total}</span>,
    t.checklist.total > 0 && <span key="c" title="Checklist"><Icon name="clipboard" size={14} />{t.checklist.done}/{t.checklist.total}</span>,
    t.reminder && <span key="r" title="Reminder"><Icon name="bell" size={14} />{clock(toMine(t.reminder.day, t.reminder.time).time)}</span>,
    t.repeat && <span key="rp"><Icon name="repeat" size={14} />{REPEAT_SHORT(t.repeat)}</span>,
    ...t.labels.map((l) => <span key={`l${l}`} className="lbl">@{l}</span>),
    t.files > 0 && <span key="f" title="Files"><Icon name="attach" size={14} />{t.files}</span>,
  ].filter(Boolean);
  return bits.length || t.audience !== "team" ? <span className="mg-meta">{bits}<Who t={t} /></span> : null;
}

/** One task as a row of the list (S9 1231:152604). */
export function TaskLine({ t, today, onOpen, onToggle, slim, hold }: { t: Task; today: string; onOpen: (id: string) => void; onToggle: (t: Task) => void; slim?: boolean; hold?: { spec: ItemSpec; drag: boolean } }) {
  return (
    <Holdable id={t._id} spec={hold?.spec ?? null} drag={!!hold?.drag} className={`mg-row${t.status === "done" ? " done" : ""}`} role="button" tabIndex={0} onClick={() => onOpen(t._id)} onKeyDown={(e: React.KeyboardEvent) => { if (e.key === "Enter" && e.target === e.currentTarget) onOpen(t._id); }}>
      <Tick done={t.status === "done"} prio={t.priority} label={`${t.status === "done" ? "Not done" : "Done"}: ${t.title}`} onToggle={() => onToggle(t)} />
      <span className="mg-main">
        <span className="mg-ttl">{t.title}{t.status === "doing" || t.status === "waiting" ? <StatusChip tone={STATUS[t.status].tone}>{STATUS[t.status].label}</StatusChip> : null}</span>
        {!slim && t.note && <span className="mg-note">{t.note}</span>}
        <MetaLine t={t} today={today} />
      </span>
      {!slim && <span className="mg-end"><HomeBit home={t.home} />{t.assignee && <Avatar name={t.assignee.name ?? t.assignee.email} size={22} two />}</span>}
    </Holdable>
  );
}

/** Dec 15 (Heston: "hold down on items or tasks to edit, move them"): a task's options when it's held or right-clicked.
 *  Those who can't plan tasks (no Projects, or an Editor) get Open and Done only. */
export function useTaskMenu({ show, onOpen, onToggle }: { show: (t: string) => void; onOpen: (id: string) => void; onToggle: (t: Task) => void }) {
  const P = usePerms();
  const update = useMutation(api.work.update);
  const remove = useMutation(api.work.remove);
  const [attaching, setAttaching] = useState<Task | null>(null);
  const [ask, confirmNode] = useConfirm();
  const canMove = !P.loading && P.perms.projects && !(P.team && assignedOnly(P.role as TeamRole));
  const fail = (e: unknown) => show(errLine(e));
  // Dec 19 (C-017, W3): quick edits from the hold menu: rename, status and who it's assigned to (the team; a client or
  // vendor is picked in the task itself, where its place is known).
  const people = useQuery(api.work.people, canMove ? {} : "skip");
  const spec = (t: Task): ItemSpec => ({
    id: t._id, title: t.title,
    actions: [
      { key: "open", label: "Open", icon: <Icon name="arrow-right" size={16} />, run: () => onOpen(t._id) },
      { key: "done", label: t.status === "done" ? "Not done" : "Mark done", icon: <Icon name="check" size={16} />, run: () => onToggle(t) },
      ...(canMove ? [
        { key: "rename", group: "Edit", label: "Rename", icon: <Icon name="edit" size={16} />, run: (v?: Record<string, string>) => { const x = v?.title?.trim(); if (x && x !== t.title) return update({ taskId: t._id, title: x }).catch(fail); },
          form: { title: () => "Rename", yes: () => "Save", fields: [{ key: "title", label: "Task", value: t.title }] } },
        { key: "status", group: "Edit", label: "Status", icon: <Icon name="layers" size={16} />, run: (v?: Record<string, string>) => update({ taskId: t._id, status: (v?.status ?? t.status) as Status }).catch(fail),
          form: { title: () => "Status", yes: () => "Save", fields: [{ key: "status", label: "Status", type: "choice" as const, value: t.status, options: (Object.keys(STATUS) as Status[]).map((k) => ({ value: k, label: STATUS[k].label })) }] } },
        ...(people ? [{ key: "assign", group: "Edit", label: t.assignee ? "Assign to someone else" : "Assign", icon: <Icon name="users" size={16} />,
          run: (v?: Record<string, string>) => { const e = v?.who ?? ""; const p = people.team.find((x) => x.email === e); return update({ taskId: t._id, assignee: p ? { email: p.email, ...(p.name !== p.email ? { name: p.name } : {}) } : null }).catch(fail); },
          form: { title: () => "Assign to", yes: () => "Save", fields: [{ key: "who", label: "Who", type: "choice" as const, optional: true, value: t.assignee && people.team.some((x) => x.email === t.assignee!.email) ? t.assignee.email : "", options: [{ value: "", label: "No one" }, ...people.team.map((x) => ({ value: x.email, label: x.name }))] }] } }] : []),
        { key: "date", group: "Edit", label: t.due ? "Change the date" : "Add a date", icon: <Icon name="calendar" size={16} />, run: (v?: Record<string, string>) => update({ taskId: t._id, due: v?.due || null }).catch(fail),
          form: { title: () => "Date", yes: () => "Save", fields: [{ key: "due", label: "Date", type: "date" as const, optional: true, value: t.due ?? "" }] } },
        { key: "prio", group: "Edit", label: "Priority", icon: <Icon name="flag" size={16} />, run: (v?: Record<string, string>) => update({ taskId: t._id, priority: (v?.prio ?? t.priority) as Priority }).catch(fail),
          form: { title: () => "Priority", yes: () => "Save", fields: [{ key: "prio", label: "Priority", type: "choice" as const, value: t.priority, options: PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p] })) }] } },
        { key: "home", label: t.home ? "Move to…" : "Attach to a project or client", icon: <Icon name="attach" size={16} />, run: () => setAttaching(t) },
        { key: "delete", label: "Delete", danger: true, icon: <Icon name="close" size={16} />, run: async () => { if (await ask({ title: `Delete ${t.title}?`, body: t.subtasks.total ? "Its subtasks go too." : undefined, yes: "Delete", danger: true })) await remove({ taskId: t._id }).then(() => show("Deleted."), fail); } },
      ] : []),
    ],
  });
  const node = <>{attaching && <AttachDialog kind="task" id={attaching._id} name={attaching.title} hasHome={!!attaching.home} onClose={() => setAttaching(null)} show={show} />}{confirmNode}</>;
  return { spec, canMove, node };
}

// ---------- grouping ----------

type G = { key: string; label: string; tone: string; ts: Task[]; home: Home; add: { due?: string } };
const DATE_G: Array<[DateGroup, string]> = [["overdue", "Overdue"], ["today", "Today"], ["week", "This week"], ["later", "Later"]];
const HUES = ["red", "orange", "blue", "green"];
function groupTasks(ts: Task[], by: GroupBy, today: string): G[] {
  const open = ts.filter((t) => t.status !== "done"), done = ts.filter((t) => t.status === "done");
  const byDay = (a: Task, b: Task) => (fileDay(a) ?? "9999").localeCompare(fileDay(b) ?? "9999") || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.order - b.order;
  const doneG: G[] = done.length ? [{ key: "done", label: "Done", tone: "grey", ts: done, home: null, add: {} }] : [];
  if (by === "date") return [...DATE_G.map(([k, label]) => ({ key: k, label, tone: k === "overdue" ? "red" : "plain", ts: open.filter((t) => dateGroup(fileDay(t), today) === k).sort(byDay), home: null, add: k === "today" ? { due: today } : {} })).filter((g) => g.ts.length), ...doneG];
  if (by === "priority") return [...PRIORITIES.map((p) => ({ key: p, label: PRIORITY_LABEL[p], tone: { high: "red", medium: "orange", low: "blue", none: "grey" }[p], ts: open.filter((t) => t.priority === p).sort(byDay), home: null, add: {} })).filter((g) => g.ts.length), ...doneG];
  if (by === "status") return (Object.keys(STATUS) as Status[]).map((s) => ({ key: s, label: STATUS[s].label, tone: { todo: "grey", doing: "blue", waiting: "orange", done: "green" }[s], ts: ts.filter((t) => t.status === s).sort(byDay), home: null, add: {} })).filter((g) => g.ts.length);
  const m = new Map<string, G>();
  for (const t of [...ts].sort(byDay)) {
    const key = t.project ? `p:${t.project._id}` : t.home ? `${t.home.type}:${t.home.id}` : "none";
    const g = m.get(key) ?? { key, label: t.project?.label ?? t.home?.name ?? "Not attached", tone: "", ts: [], home: t.project ? { type: "project" as const, id: t.project._id } : t.home ? { type: t.home.type as "client", id: t.home.id } : null, add: {} };
    g.ts.push(t); m.set(key, g);
  }
  return [...m.values()].sort((a, b) => (a.key === "none" ? 1 : b.key === "none" ? -1 : a.label.localeCompare(b.label))).map((g, i) => ({ ...g, tone: g.key === "none" ? "grey" : HUES[i % HUES.length] }));
}

/** A group that folds (its arrow is remembered). */
function Fold({ id, label, count, tone, unit, action, zone, children }: { id: string; label: string; count: number; tone: string; unit?: boolean; action?: React.ReactNode; zone?: Record<string, string>; children: React.ReactNode }) {
  const [shut, setShut] = useState(() => { try { return (JSON.parse(localStorage.getItem("wp.mg.shut") ?? "[]") as string[]).includes(id); } catch { return false; } });
  const flip = () => { const n = !shut; setShut(n); try { const a = new Set(JSON.parse(localStorage.getItem("wp.mg.shut") ?? "[]") as string[]); if (n) a.add(id); else a.delete(id); localStorage.setItem("wp.mg.shut", JSON.stringify([...a])); } catch { /* fine */ } };
  return (
    <section className={`mg-group t-${tone}`} {...zone}>
      <header className="mg-ghead"><button type="button" className="mg-fold" aria-expanded={!shut} onClick={flip}><Icon name={shut ? "chevron-right" : "chevron-down"} size={14} /><b>{label}</b><span className="n">{unit ? `${count} ${count === 1 ? "task" : "tasks"}` : count}</span></button><span className="sp" />{action}</header>
      {!shut && children}
    </section>
  );
}

export function AddRow({ onAdd, label = "Add task" }: { onAdd: (title: string) => void | Promise<void>; label?: string }) {
  const [on, setOn] = useState(false), [t, setT] = useState("");
  return on ? <form className="mg-addrow" onSubmit={(e) => { e.preventDefault(); if (t.trim()) { void onAdd(t); setT(""); } }}><Icon name="plus" size={14} /><input className="input" autoFocus value={t} onChange={(e) => setT(e.target.value)} onBlur={() => { if (!t.trim()) setOn(false); }} onKeyDown={(e) => { if (e.key === "Escape") { setT(""); setOn(false); } }} placeholder="Task name, then Enter" aria-label={label} /></form>
    : <button type="button" className="mg-addline" onClick={() => setOn(true)}><Icon name="plus" size={14} />{label}</button>;
}

// ---------- the small pickers quick add and the panel share ----------

/** The month inside a menu: picking a day closes the menu. */
export function MenuMonth({ value, onPick }: { value: string | null; onPick: (day: string) => void }) {
  const close = useMenuClose();
  return <MonthPicker value={value} onPick={(d) => { close(); onPick(d); }} />;
}
/** A date: quick picks, then the month. With `onTime`, an optional time under it (C-091); a time with no date yet is today's. */
export function DayMenu({ label, icon, value, onChange, today, prefix = "", clear = "No date", plain, time, onTime }: {
  label: string; icon: IconName; value: string | null; onChange: (d: string | null) => void; today: string; prefix?: string; clear?: string; plain?: boolean; time?: string | null; onTime?: (day: string, time: string | null) => void;
}) {
  const nextMon = plusDays(today, ((8 - new Date(`${today}T12:00:00Z`).getUTCDay()) % 7) || 7);
  const day = value && (plain ? (value === today ? "Today" : fmt(value, true)) : dayLabel(value, today));
  return (
    <Menu label={label} className="mg-daymenu" trigger={(p) => <button type="button" className={`${plain ? "mg-val" : "mg-chip"}${value ? " set" : ""}${value === today ? " today" : ""}`} {...p}><Icon name={icon} size={14} />{value ? `${prefix}${day}${time ? `, ${studioClock(time)}` : ""}` : label}</button>}>
      <MenuItem onSelect={() => onChange(today)} kbd={fmt(today, true).split(",")[0]}>Today</MenuItem>
      <MenuItem onSelect={() => onChange(plusDays(today, 1))} kbd={fmt(plusDays(today, 1), true).split(",")[0]}>Tomorrow</MenuItem>
      <MenuItem onSelect={() => onChange(nextMon)} kbd={fmt(nextMon, false)}>Next week</MenuItem>
      {value && <MenuItem onSelect={() => onChange(null)}>{clear}</MenuItem>}
      <MenuSep />
      <MenuMonth value={value} onPick={onChange} />
      {onTime && <><MenuSep /><div className="mg-menufield time"><span>Time{centralNote() && <small>{centralNote()}</small>}</span><TimeInput className="input sm" value={time ?? ""} onChange={(e) => onTime(value ?? today, e.target.value || null)} placeholder="Add a time" aria-label={`${label}: time`} /></div></>}
    </Menu>
  );
}
function PrioMenu({ value, onChange, plain, disabled }: { value: Priority; onChange: (p: Priority) => void; plain?: boolean; disabled?: boolean }) {
  if (disabled) return <span className="mg-val still"><Dot p={value} />{PRIORITY_LABEL[value]}</span>;
  return (
    <Menu label="Priority" trigger={(p) => <button type="button" className={`${plain ? "mg-val" : "mg-chip"}${value !== "none" || plain ? " set" : ""}`} {...p}><Dot p={value} />{plain || value !== "none" ? PRIORITY_LABEL[value] : "Priority"}</button>}>
      {PRIORITIES.map((p) => <MenuItem key={p} icon={<Dot p={p} />} checked={p === value} onSelect={() => onChange(p)}>{PRIORITY_LABEL[p]}</MenuItem>)}
    </Menu>
  );
}
/** Pick a reminder (C-090, C-091): suggested times still to come on this person's own clock, so long before the task's
 *  date and time when it has a time, or any day and time. */
function ReminderMenu({ base, dueTime, have, onPick, children }: { base: string | null; dueTime: string | null; have?: number[]; onPick: (r: Reminder) => void; children: (p: object) => React.ReactNode }) {
  return <Menu label="Reminders" className="mg-remmenu" trigger={(p) => children(p)}><ReminderPicks base={base} dueTime={dueTime} have={have} onPick={onPick} /></Menu>;
}
function ReminderPicks({ base, dueTime, have, onPick }: { base: string | null; dueTime: string | null; have?: number[]; onPick: (r: Reminder) => void }) {
  const here = localToday(); // today on this person's clock, which can be a day off the studio's
  const [day, setDay] = useState(base && base > here ? base : here), [time, setTime] = useState("");
  const before = beforesLeft(base, dueTime, have);
  const close = useMenuClose();
  const ok = !!day && !!time && stillAhead(day, time);
  return (
    <>
      {reminderTimes(base, here, stillAhead).map((r) => <MenuItem key={`${r.day}${r.time}`} onSelect={() => onPick(toCentral(r.day, r.time))}>{r.label}</MenuItem>)}
      <MenuSep />
      <MenuLabel>Before the date</MenuLabel>
      {before.map((b) => <MenuItem key={b.before} onSelect={() => onPick({ before: b.before })}>{b.label}</MenuItem>)}
      {before.length === 0 && <p className="mg-menuhint">{!base ? "Give the task a date and time first." : !dueTime ? "Give the date a time first." : (have?.length ?? 0) > 0 ? "No more to add." : "The date and time are too close."}</p>}
      <MenuSep />
      <MenuLabel>Pick a day and time</MenuLabel>
      <div className="mg-menufield two"><DateInput className="input sm" value={day} min={here} onChange={(e) => setDay(e.target.value)} aria-label="Reminder day" /><TimeInput className="input sm" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Reminder time" /></div>
      <div className="mg-menufield"><Button size="sm" variant="primary" type="button" disabled={!ok} onClick={() => { close(); onPick(toCentral(day, time)); }}>{day && time && !ok ? "That time has passed" : "Set reminder"}</Button></div>
    </>
  );
}
function LabelMenu({ value, all, onChange, children }: { value: string[]; all: string[]; onChange: (l: string[]) => void; children: (p: object) => React.ReactNode }) {
  const [t, setT] = useState("");
  const has = (l: string) => value.some((v) => v.toLowerCase() === l.toLowerCase());
  const add = () => { const x = t.trim().replace(/^[@#]+/, ""); if (x && !has(x)) onChange([...value, x]); setT(""); };
  return (
    <Menu label="Labels" trigger={(p) => children(p)}>
      <div className="mg-menufield"><input className="input sm" value={t} onChange={(e) => setT(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} placeholder="New label, then Enter" aria-label="New label" maxLength={30} /></div>
      {[...new Set([...value, ...all])].slice(0, 20).map((l) => <MenuItem key={l} keepOpen checked={has(l)} onSelect={() => onChange(has(l) ? value.filter((v) => v.toLowerCase() !== l.toLowerCase()) : [...value, l])}>@{l}</MenuItem>)}
    </Menu>
  );
}
/** A reminder in words: "30 minutes before", "9:00 AM", "Nov 19, 9:00 AM" (on this person's own clock). */
const remText = (r: Reminder | { day: string; time: string; before: number | null }) => {
  if ("before" in r && r.before !== null) return beforeLabel(r.before);
  const m = toMine((r as { day: string }).day, (r as { time: string }).time);
  return `${m.day === localToday() ? "" : `${fmt(m.day, false)}, `}${clock(m.time)}`;
};
/** A saved reminder as it's sent back unchanged. */
const sameRem = (r: { id: string; day: string; time: string; before: number | null }) => (r.before !== null ? { id: r.id, before: r.before } : { id: r.id, day: r.day, time: r.time });

// ---------- quick add (S9 1232:152593) ----------

// D248 (Heston, Dec 14: "Build both"): quick add's "Customize quick add" and "Save as template" (S9 1232:154378).
// Which buttons the bar shows follows the owner's account (prefs "quickAdd"); a team member's stays on this device.
const QA_PARTS = [["date", "Date"], ["deadline", "Deadline"], ["priority", "Priority"], ["reminders", "Reminders"], ["labels", "Labels"], ["assign", "Assign to"], ["audience", "Who sees it"]] as const;
type QaPart = (typeof QA_PARTS)[number][0];
const QA_DEFAULT: QaPart[] = ["date", "deadline", "priority", "reminders", "labels"];
const QA_LOCAL = "wp.quickAdd";
const cleanParts = (x: unknown): QaPart[] | null => (Array.isArray(x) ? QA_PARTS.map(([k]) => k).filter((k) => x.includes(k)) : null);
function useQuickAddParts(): [QaPart[], (p: QaPart[]) => Promise<void>] {
  const { team } = usePerms();
  const prefs = useQuery(api.prefs.mine, team ? "skip" : {});
  const setPref = useMutation(api.prefs.set);
  const [local, setLocal] = useState<QaPart[] | null>(() => { try { return cleanParts(JSON.parse(localStorage.getItem(QA_LOCAL) ?? "null")); } catch { return null; } });
  const parts = (team ? local : cleanParts((prefs as Record<string, unknown> | undefined)?.quickAdd)) ?? QA_DEFAULT;
  const save = async (p: QaPart[]) => {
    if (team) { localStorage.setItem(QA_LOCAL, JSON.stringify(p)); setLocal(p); return; }
    await setPref({ key: "quickAdd", value: p });
  };
  return [parts, save];
}

function CustomizeQuickAdd({ parts, onSave, onClose, show }: { parts: QaPart[]; onSave: (p: QaPart[]) => Promise<void>; onClose: () => void; show: (t: string) => void }) {
  const [on, setOn] = useState<Set<QaPart>>(new Set(parts));
  const [busy, setBusy] = useState(false);
  return (
    <Modal onClose={onClose} label="Customize quick add" width={460}>
      <form style={{ display: "grid", gap: 16 }} onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await onSave(QA_PARTS.map(([k]) => k).filter((k) => on.has(k))); show("Quick add updated."); onClose(); } catch (err) { show(errLine(err)); setBusy(false); } }}>
        <DialogHeader eyebrow="Quick add" title="Customize quick add" body="Pick the buttons the bar shows. The rest stay under •••." onClose={onClose} />
        <div style={{ display: "grid", gap: 8 }}>
          {QA_PARTS.map(([k, label]) => <Checkbox key={k} checked={on.has(k)} label={label} onChange={(c) => setOn((s) => { const n = new Set(s); if (c) n.add(k); else n.delete(k); return n; })} />)}
        </div>
        <div className="dfoot">
          <Button type="button" variant="ghost" onClick={() => setOn(new Set(QA_DEFAULT))}>Back to the usual</Button>
          <span style={{ flex: 1 }} />
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

/** Save the task being written as a template of one task (Templates tab), to use on a project later. */
function SaveAsTemplate({ title, prio, aud, onClose, show }: { title: string; prio: Priority; aud: "team" | "client"; onClose: () => void; show: (t: string) => void }) {
  const save = useMutation(api.work.saveTemplate);
  const [name, setName] = useState(title.trim());
  const [busy, setBusy] = useState(false);
  return (
    <Modal onClose={onClose} label="Save as template" width={460}>
      <form style={{ display: "grid", gap: 16 }} onSubmit={async (e) => {
        e.preventDefault(); setBusy(true);
        try {
          await save({ name, items: [{ id: uid(), title: title.trim(), from: "delivery", days: 0, role: "Owner", audience: aud, priority: prio }] });
          show(`Saved. It's under Templates as "${name.trim()}".`); onClose();
        } catch (err) { show(errLine(err)); setBusy(false); }
      }}>
        <DialogHeader eyebrow="Templates" title="Save as template" body="It's saved with its priority and who sees it. Use it on a project from Templates; its date is set there." onClose={onClose} />
        <TextField label="Template name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus />
        <div className="dfoot"><Button type="button" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>Save template</Button></div>
      </form>
    </Modal>
  );
}

function QuickAdd({ today, labels, canPlace, onMade, show, openKey }: { today: string; labels: string[]; canPlace: boolean; onMade: (id: string, open: boolean) => void; show: (t: string) => void; openKey: number }) {
  const create = useMutation(api.work.create);
  const places = useQuery(api.homes.places, canPlace ? { kind: "task" } : "skip");
  const people = useQuery(api.work.people, canPlace ? {} : "skip");
  const [on, setOn] = useState(false);
  const [title, setTitle] = useState(""), [notes, setNotes] = useState("");
  const [due, setDueRaw] = useState<string | null>(null), [dueTime, setDueTimeRaw] = useState<string | null>(null), [deadline, setDeadline] = useState<string | null>(null);
  const [prio, setPrio] = useState<Priority>("none"), [rem, setRem] = useState<Reminder | null>(null), [lbls, setLbls] = useState<string[]>([]);
  const [home, setHome] = useState(""), [who, setWho] = useState("me"), [aud, setAud] = useState<"team" | "client">("team");
  const [more, setMore] = useState<{ who?: boolean; aud?: boolean; date?: boolean; deadline?: boolean; priority?: boolean; reminders?: boolean; labels?: boolean }>({});
  const [busy, setBusy] = useState(false);
  const [parts, saveParts] = useQuickAddParts();
  const [dialog, setDialog] = useState<"custom" | "tpl" | null>(null);
  const has = (k: QaPart) => parts.includes(k);
  const notesRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (openKey) setOn(true); }, [openKey]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key.toLowerCase() === "q" && !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e.target) && !document.querySelector(".backdrop, .dialog")) { e.preventDefault(); setOn(true); } };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, []);
  // A reminder "before" goes with the time it counts back from.
  const setWhen = (d: string | null, tm: string | null) => { setDueRaw(d); setDueTimeRaw(d ? tm : null); if (!d || !tm) setRem((r) => (r && "before" in r ? null : r)); };
  const reset = () => { setTitle(""); setNotes(""); setDueRaw(null); setDueTimeRaw(null); setDeadline(null); setPrio("none"); setRem(null); setLbls([]); setAud("team"); };
  const add = async (open = false) => {
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      const [type, id] = home.split(":");
      const person = who !== "me" && who !== "" ? people?.team.find((p) => p.email === who) : null;
      const made = await create({
        title, ...(notes.trim() ? { notes } : {}), ...(due ? { due } : {}), ...(due && dueTime ? { dueTime } : {}), ...(deadline ? { deadline } : {}), priority: prio, ...(lbls.length ? { labels: lbls } : {}), ...(rem ? { reminders: [{ id: uid(), ...rem }] } : {}),
        ...(home ? { home: { type: type as "project", id } } : {}), ...(who === "me" ? { mine: true } : person ? { assignee: { email: person.email, name: person.name } } : {}), ...(aud !== "team" ? { audience: aud } : {}),
      });
      reset(); onMade(made, open);
    } catch (e) { show(errLine(e)); } finally { setBusy(false); }
  };
  if (!on) return <button type="button" className="mg-add" onClick={() => setOn(true)}><Icon name="plus" size={20} /><span>Add task</span><kbd className="pc-only">Press Q</kbd></button>;
  const desk = inDesktopApp(); // C-094: the Mac app groups the ⋯ menu
  const subRow = <MenuItem icon={<Icon name="check" size={16} />} disabled={!title.trim()} onSelect={() => void add(true)}>Sub-tasks</MenuItem>;
  return (
    <>
    <form className="mg-composer" onSubmit={(e) => { e.preventDefault(); void add(); }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setOn(false); } }}>
      <input className="mg-ctitle" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Task name" aria-label="Task name" maxLength={300} />
      <input className="mg-cnote" ref={notesRef} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Description" aria-label="Description" />
      <div className="mg-chips">
        {(has("date") || more.date || due) && <DayMenu label="Date" icon="calendar" value={due} onChange={(d) => setWhen(d, dueTime)} today={today} time={dueTime} onTime={setWhen} />}
        {(has("deadline") || more.deadline || deadline) && <DayMenu label="Deadline" icon="flag" value={deadline} onChange={setDeadline} today={today} clear="No deadline" />}
        {(has("priority") || more.priority || prio !== "none") && <PrioMenu value={prio} onChange={setPrio} />}
        {(has("reminders") || more.reminders || rem) && <ReminderMenu base={due} dueTime={dueTime} onPick={setRem}>{(p) => <button type="button" className={`mg-chip${rem ? " set" : ""}`} {...p}><Icon name="bell" size={14} />{rem ? remText(rem) : "Reminders"}</button>}</ReminderMenu>}
        {rem && <button type="button" className="mg-chip x" aria-label="No reminder" onClick={() => setRem(null)}><Icon name="close" size={14} /></button>}
        {(has("labels") || more.labels || lbls.length > 0) && <LabelMenu value={lbls} all={labels} onChange={setLbls}>{(p) => <button type="button" className={`mg-chip${lbls.length ? " set" : ""}`} {...p}><span className="at" aria-hidden>@</span>{lbls.length ? lbls.join(", ") : "Labels"}</button>}</LabelMenu>}
        {(more.who || has("assign")) && canPlace && <select className="mg-chip sel" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Assign to"><option value="me">Me</option><option value="">No one</option>{(people?.team ?? []).map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}</select>}
        {(more.aud || has("audience")) && canPlace && <select className="mg-chip sel" value={aud} onChange={(e) => setAud(e.target.value as "team")} aria-label="Who sees it"><option value="team">Only your team</option><option value="client">For the client</option></select>}
        <Menu label="More" align="start" trigger={(p) => <button type="button" className="mg-chip" aria-label="More" {...p}><Icon name="more" size={14} /></button>}>
          <MenuItem icon={<Icon name="document" size={16} />} onSelect={() => notesRef.current?.focus()}>Description</MenuItem>
          <MenuItem icon={<Icon name="attach" size={16} />} disabled={!title.trim()} onSelect={() => void add(true)}>Attachment</MenuItem>
          {(desk || !canPlace) && subRow}
          {canPlace && <MenuGroup icon={<Icon name="users" size={16} />} label="People">
            <MenuItem icon={<Icon name="users" size={16} />} kbd={who === "me" ? "Me" : undefined} onSelect={() => setMore({ ...more, who: true })}>Assign to</MenuItem>
            {!desk && subRow}
            <MenuItem icon={<Icon name="users" size={16} />} kbd={aud === "team" ? "Team" : "Client"} onSelect={() => setMore({ ...more, aud: true })}>Who sees it</MenuItem>
          </MenuGroup>}
          {/* The buttons Customize took off the bar are still here. */}
          {!["date", "deadline", "priority", "reminders", "labels"].every((k) => has(k as "date")) && <MenuGroup icon={<Icon name="plus" size={16} />} label="Add a field">
            {!has("date") && <MenuItem icon={<Icon name="calendar" size={16} />} onSelect={() => setMore({ ...more, date: true })}>Date</MenuItem>}
            {!has("deadline") && <MenuItem icon={<Icon name="flag" size={16} />} onSelect={() => setMore({ ...more, deadline: true })}>Deadline</MenuItem>}
            {!has("priority") && <MenuItem icon={<Icon name="stage" size={16} />} onSelect={() => setMore({ ...more, priority: true })}>Priority</MenuItem>}
            {!has("reminders") && <MenuItem icon={<Icon name="bell" size={16} />} onSelect={() => setMore({ ...more, reminders: true })}>Reminders</MenuItem>}
            {!has("labels") && <MenuItem icon={<Icon name="note" size={16} />} onSelect={() => setMore({ ...more, labels: true })}>Labels</MenuItem>}
          </MenuGroup>}
          {canPlace && <MenuItem icon={<Icon name="template" size={16} />} disabled={!title.trim()} onSelect={() => setDialog("tpl")}>Save as template</MenuItem>}
          <MenuItem icon={<Icon name="settings" size={16} />} onSelect={() => setDialog("custom")}>Customize quick add</MenuItem>
        </Menu>
      </div>
      <div className="mg-cfoot">
        {canPlace ? <label className="mg-chip sel home"><Icon name="folder" size={14} /><select value={home} onChange={(e) => setHome(e.target.value)} aria-label="Link to a project or client"><option value="">Not attached</option>{(places ?? []).map((p) => <option key={`${p.type}:${p.id}`} value={`${p.type}:${p.id}`}>{p.type === "client" ? "Client · " : p.type === "lead" ? "Lead · " : p.type === "shoot" ? "Shoot · " : ""}{p.name}</option>)}</select></label> : <span className="secondary wp-small">It goes on your list.</span>}
        <span className="sp" />
        <Button size="sm" type="button" onClick={() => { setOn(false); reset(); }}>Cancel</Button>
        <Button size="sm" variant="primary" type="submit" loading={busy} disabled={!title.trim()}>Add task</Button>
      </div>
    </form>
    {dialog === "custom" && <CustomizeQuickAdd parts={parts} onSave={saveParts} onClose={() => setDialog(null)} show={show} />}
    {dialog === "tpl" && <SaveAsTemplate title={title} prio={prio} aud={aud} onClose={() => setDialog(null)} show={show} />}
    </>
  );
}

// ---------- the page: My tasks and All tasks ----------

type Filter = { scope: "open" | "all"; aud: "any" | "client" | "vendor"; loose: boolean; prio: Priority | ""; label: string };
const NO_FILTER: Filter = { scope: "open", aud: "any", loose: false, prio: "", label: "" };

export function TasksPage({ tab }: { tab: "mine" | "all" }) {
  const { perms, team, role } = usePerms();
  const mine = useQuery(api.work.mine, tab === "mine" ? {} : "skip");
  const all = useQuery(api.work.all, tab === "all" ? {} : "skip");
  const d = tab === "mine" ? mine : all;
  const doneM = useMutation(api.work.done);
  const update = useMutation(api.work.update);
  const placeM = useMutation(api.work.place);
  const create = useMutation(api.work.create);
  const [toast, show] = useToast();
  const [ask, confirmNode] = useConfirm();
  const [view, setView] = useSaved<View>(`wp.mg.view.${tab}`, tab === "mine" ? "list" : "table", ["list", "board", "table", "calendar"]);
  const [by, setBy] = useSaved<GroupBy>(`wp.mg.group.${tab}`, tab === "mine" ? "date" : "project", ["date", "project", "priority", "status", "stage"]);
  const [f, setF] = useState<Filter>(NO_FILTER);
  const [open, setOpen] = useState<string | null>(() => new URLSearchParams(location.search).get("task"));
  const [importing, setImporting] = useState(false);
  // Dec 19 (W2): Create's "Task" opens quick add (/work?new=1); the address goes back to plain /work.
  const [adding, setAdding] = useState(() => (new URLSearchParams(location.search).get("new") === "1" ? 1 : 0));
  useEffect(() => { if (new URLSearchParams(location.search).has("new")) history.replaceState(null, "", location.pathname); }, []);
  const today = d?.today ?? "";
  const canEdit = perms.projects && !(team && assignedOnly(role as TeamRole)); // Dec 19 (review L5): the same rule as the server (and useTaskMenu)
  const labels = useMemo(() => [...new Set((d?.tasks ?? []).flatMap((t) => t.labels))].sort((a, b) => a.localeCompare(b)), [d]);
  const ts = useMemo(() => (d?.tasks ?? []).filter((t) => (f.scope === "all" || t.status !== "done" || view === "board") && (f.aud === "any" || t.audience === f.aud) && (!f.loose || !t.home) && (!f.prio || t.priority === f.prio) && (!f.label || t.labels.includes(f.label))), [d, f, view]);
  const groups = useMemo(() => groupTasks(ts, by === "stage" ? "project" : by, today), [ts, by, today]);
  const active = (f.scope !== "open" ? 1 : 0) + (f.aud !== "any" ? 1 : 0) + (f.loose ? 1 : 0) + (f.prio ? 1 : 0) + (f.label ? 1 : 0);
  const toggle = (t: Task) => void doneM({ taskId: t._id, done: t.status !== "done" }).then((r) => { if (r.next) show("Done. The next one is on the list."); }, (e) => show(errLine(e)));
  const menu = useTaskMenu({ show, onOpen: setOpen, onToggle: toggle });
  const tc = useColumns("tasks", taskCols(today, toggle));
  const homeMove = useMutation(api.homes.move);
  const hold = (t: Task) => ({ spec: menu.spec(t), drag: menu.canMove });
  // Dec 15: where a held task lands. List and table groups (g:), the status board (s:), the stage board (st:, locked),
  // calendar days (d:). Within a group it's an order (and, grouped by date, the day of the task it lands by).
  const dropTask = async (id: string, at: DropAt) => {
    const t = d?.tasks.find((x) => x._id === id);
    if (!t) return;
    const i = at.zone.indexOf(":"), kind = at.zone.slice(0, i), key = at.zone.slice(i + 1);
    const fail = (e: unknown) => show(errLine(e));
    try {
      if (kind === "st") { show("Stage belongs to the project. Change it on the project."); return; }
      if (kind === "d") { if (t.due !== key) await placeM({ taskId: id, due: key }); return; }
      if (kind === "s") { await placeM({ taskId: id, before: at.before, ...(key !== t.status ? { status: key as Status } : {}) }); return; }
      if (kind !== "g") return;
      const g = groups.find((x) => x.key === key);
      if (!g) return;
      if (at.zone === at.from) {
        const near = g.ts.find((x) => x._id === at.before) ?? [...g.ts].reverse().find((x) => x._id !== id);
        const day = by === "date" && near ? fileDay(near) : null;
        await placeM({ taskId: id, before: at.before, ...(day && day !== fileDay(t) ? { due: day } : {}) });
        return;
      }
      if (key === "done") { if (t.status !== "done") toggle(t); return; }
      if (t.status === "done" && !(by === "status")) await doneM({ taskId: id, done: false });
      if (by === "date") {
        if (key === "overdue") { show("Hold it and pick a day under Change the date."); return; }
        const sun = plusDays(today, (7 - new Date(`${today}T12:00:00Z`).getUTCDay()) % 7);
        const due = key === "today" ? today : key === "week" ? plusDays(today, 1) : plusDays(sun, 1);
        await update({ taskId: id, due });
        show(`Moved to ${dayLabel(due, today)}.`);
      } else if (by === "priority") await update({ taskId: id, priority: key as Priority });
      else if (by === "status") await placeM({ taskId: id, status: key as Status, before: at.before });
      else {
        await homeMove({ kind: "task", id, to: g.home ? { type: g.home.type as "client" | "project" | "shoot" | "lead", id: g.home.id } : null });
        show(g.home ? `Moved to ${g.label}.` : "On its own now.");
      }
    } catch (e) { fail(e); }
  };
  const addTo = async (g: G, title: string) => { try { await create({ title, ...(g.home ? { home: g.home } : {}), ...(g.add.due ? { due: g.add.due } : {}), ...(tab === "mine" || !g.home ? { mine: true } : {}) }); } catch (e) { show(errLine(e)); } };
  const overdue = groups.find((g) => g.key === "overdue");
  const reschedule = async () => {
    if (!overdue || !(await ask({ title: `Move ${overdue.ts.length === 1 ? "this task" : `these ${overdue.ts.length} tasks`} to today?`, body: "Each one's date becomes today. Deadlines stay as they are.", yes: "Reschedule" }))) return;
    try { for (const t of overdue.ts) await update({ taskId: t._id, due: today }); } catch (e) { show(errLine(e)); }
  };
  const tools = (
    <>
      <Menu label="Filter" align="end" trigger={(p) => <button type="button" className={`mg-tool${active ? " on" : ""}`} {...p}><Icon name="funnel" size={14} />Filter{active ? ` · ${active}` : ""}</button>}>
        <MenuGroup label="Open or all" value={f.scope === "all" ? "All" : "Open"}>
          <MenuItem keepOpen checked={f.scope === "open"} onSelect={() => setF({ ...f, scope: "open" })}>Open</MenuItem>
          <MenuItem keepOpen checked={f.scope === "all"} onSelect={() => setF({ ...f, scope: "all" })}>{tab === "mine" ? "All (and done in the last 7 days)" : "All (and done in the last 30 days)"}</MenuItem>
        </MenuGroup>
        <hr className="sep" />
        <MenuGroup label="Who it's for" value={f.aud === "client" ? "The client" : f.aud === "vendor" ? "A vendor" : f.loose ? "Not attached" : undefined}>
          <MenuItem keepOpen checked={f.aud === "client"} onSelect={() => setF({ ...f, aud: f.aud === "client" ? "any" : "client" })}>For the client</MenuItem>
          <MenuItem keepOpen checked={f.aud === "vendor"} onSelect={() => setF({ ...f, aud: f.aud === "vendor" ? "any" : "vendor" })}>For a vendor</MenuItem>
          <MenuItem keepOpen checked={f.loose} onSelect={() => setF({ ...f, loose: !f.loose })}>Not attached</MenuItem>
        </MenuGroup>
        <hr className="sep" />
        <MenuGroup label="Priority" value={f.prio ? PRIORITY_LABEL[f.prio] : undefined}>
          {PRIORITIES.map((p) => <MenuItem key={p} keepOpen icon={<Dot p={p} />} checked={f.prio === p} onSelect={() => setF({ ...f, prio: f.prio === p ? "" : p })}>{PRIORITY_LABEL[p]}</MenuItem>)}
        </MenuGroup>
        {labels.length > 0 && <hr className="sep" />}
        {labels.length > 0 && <MenuGroup label="Label" value={f.label ? `@${f.label}` : undefined}>
          {labels.slice(0, 12).map((l) => <MenuItem key={l} keepOpen checked={f.label === l} onSelect={() => setF({ ...f, label: f.label === l ? "" : l })}>@{l}</MenuItem>)}
        </MenuGroup>}
        {active > 0 && <><hr className="sep" /><MenuItem onSelect={() => setF(NO_FILTER)}>Clear the filter</MenuItem></>}
      </Menu>
      <Menu label="Group" align="end" trigger={(p) => <button type="button" className="mg-tool" {...p}><Icon name="layers" size={14} />Group: {GROUP_LABEL[by]}</button>}>
        {(["date", "project", "priority", "status", "stage"] as GroupBy[]).map((g) => <MenuItem key={g} checked={by === g} onSelect={() => setBy(g)}>{GROUP_LABEL[g]}{g === "stage" ? " (Board)" : ""}</MenuItem>)}
      </Menu>
      {view === "table" && tc.button}
    </>
  );
  const empty = <div className="mg-empty"><EmptyState icon="work" title={active ? "No tasks match the filter." : tab === "mine" ? "Nothing on your list." : "No tasks here."} body={active ? undefined : tab === "mine" ? "Tasks given to you show up here." : undefined} actions={active ? <Button onClick={() => setF(NO_FILTER)}>Clear the filter</Button> : undefined} /></div>;
  return (
    <>
      <TopBar><span>Manager</span><Sep /><span className="here">Tasks</span></TopBar>
      <div className={`wp-page mg-page v-${view}`}>
        <PageHeader eyebrow="Manager" title="Tasks" sub={tab === "mine" ? "Everything given to you, from every project, shoot and client." : "Every task in the business. Group, sort and filter; click a row to open it."}
          actions={<>
            <div className="mg-views" role="group" aria-label="View">{VIEWS.map((v) => <button key={v.key} type="button" aria-pressed={view === v.key} onClick={() => setView(v.key)}><Icon name={v.icon} size={14} /><span>{v.label}</span></button>)}</div>
            {tab === "all" && canEdit && <Menu label="More" align="end" trigger={(p) => <button type="button" className="icon-btn" aria-label="More" {...p}><Icon name="more" size={20} /></button>}><MenuItem icon={<Icon name="download" size={16} />} onSelect={() => setImporting(true)}>Import from Todoist</MenuItem></Menu>}
            <Button variant="primary" icon="plus" onClick={() => setAdding((n) => n + 1)}>New task</Button>
          </>} />
        <TaskTabs here={tab === "mine" ? "My tasks" : "All tasks"} tools={tools} />
        {d !== undefined && <QuickAdd today={today} labels={labels} canPlace={canEdit} openKey={adding} show={show} onMade={(id, o) => { if (o) setOpen(id); }} />}
        {d === undefined ? <div className="mg-empty"><SkeletonRows n={5} /></div>
          : <DragScope group="tasks" onDrop={(id, at) => void dropTask(id, at)}>{
            view === "board" ? (by === "stage" ? <StageBoard ts={ts} today={today} onOpen={setOpen} hold={hold} /> : <StatusBoard ts={ts} today={today} onOpen={setOpen} hold={hold} />)
          : view === "calendar" ? <CalendarView ts={ts} today={today} onOpen={setOpen} hold={hold} />
          : groups.length === 0 ? empty
          : view === "table" ? <TableView groups={groups} onOpen={setOpen} onAdd={addTo} hold={hold} tc={tc} />
          : <>
            {groups.map((g) => (
              <Fold key={g.key} id={`${tab}:${by}:${g.key}`} label={g.label} count={g.ts.length} tone={g.tone} zone={dropZone("tasks", `g:${g.key}`, { line: true })} action={g.key === "overdue" && canEdit ? <button type="button" className="mg-act" onClick={() => void reschedule()}>Reschedule</button> : by === "project" && g.home ? <a className="mg-act quiet" {...linkProps(homeLink({ ...g.home, name: g.label }))}>Open</a> : undefined}>
                <div className="mg-rows">{g.ts.map((t) => <SwipeRow key={t._id} onDone={() => toggle(t)}><TaskLine t={t} today={today} onOpen={setOpen} onToggle={toggle} hold={hold(t)} /></SwipeRow>)}</div>
              </Fold>
            ))}
            <AddRow onAdd={(title) => addTo({ key: "", label: "", tone: "", ts: [], home: null, add: {} }, title)} />
          </>}</DragScope>}
        <p className="secondary wp-small ph-only">Swipe a task to finish it. Tap to open it. Hold it to move it or see its options.</p>
      </div>
      {open && <TaskPanel taskId={open} onClose={() => setOpen(null)} show={show} />}
      {importing && <TodoistImport onClose={() => setImporting(false)} show={show} />}
      {menu.node}{tc.menus}{confirmNode}{toast}
    </>
  );
}
export const MyTasks = () => <TasksPage tab="mine" />;
export const AllTasks = () => <TasksPage tab="all" />;

/** Phone: swipe a task left to reveal Done (1089-39828). */
function SwipeRow({ children, onDone }: { children: React.ReactNode; onDone: () => void }) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number } | null>(null);
  return (
    <div className="wk-swipe" onTouchStart={(e) => { start.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
      onTouchMove={(e) => { if (!start.current) return; if (document.body.classList.contains("wp-dragging") || (e.currentTarget as HTMLElement).querySelector(".drag-lifted, .holding")) { if (dx) setDx(0); return; } const x = e.touches[0].clientX - start.current.x, y = e.touches[0].clientY - start.current.y; if (Math.abs(y) > Math.abs(x)) return; setDx(Math.max(-96, Math.min(0, x))); }}
      onTouchEnd={() => { if (dx < -72) onDone(); setDx(0); start.current = null; }}>
      <span className="wk-swipedone" style={{ opacity: Math.min(1, -dx / 72) }}><Icon name="check" size={20} plain />Done</span>
      <div style={{ transform: `translateX(${dx}px)`, transition: dx === 0 ? "transform 140ms ease-out" : "none" }}>{children}</div>
    </div>
  );
}

// ---------- Table (S9 1233:154477) ----------

type HoldOf = (t: Task) => { spec: ItemSpec; drag: boolean };
// Dec 19 (C-016, W4): every column stays (a phone scrolls the table sideways, the task pinned); Columns in the toolbar
// and a held header choose which show, in what order, sorted how (src/ui/columns.tsx).
function taskCols(today: string, onToggle: (t: Task) => void): Col<Task>[] {
  const dash = <span className="mg-dash">—</span>;
  return [
    { key: "task", label: "Task", sort: (t) => t.title.toLowerCase(), cell: (t) => <span className="mg-cell"><Tick done={t.status === "done"} prio={t.priority} label={`Done: ${t.title}`} onToggle={() => onToggle(t)} /><span className="ttl">{t.title}</span><Who t={t} />{t.subtasks.total > 0 && <span className="sub"><Icon name="check" size={14} />{t.subtasks.done}/{t.subtasks.total}</span>}</span> },
    { key: "who", label: "Who", className: "c-who", sort: (t) => (t.assignee ? (t.assignee.name ?? t.assignee.email).toLowerCase() : null), cell: (t) => (t.assignee ? <Avatar name={t.assignee.name ?? t.assignee.email} size={22} two /> : dash) },
    { key: "status", label: "Status", className: "c-st", sort: (t) => (["todo", "doing", "waiting", "done"] as Status[]).indexOf(t.status), cell: (t) => <StatusChip tone={STATUS[t.status].tone}>{STATUS[t.status].label}</StatusChip> },
    { key: "priority", label: "Priority", className: "c-pr", sort: (t) => PRIORITY_RANK[t.priority], cell: (t) => <span className={`mg-prio${t.priority === "none" ? " none" : ""}`}><Dot p={t.priority} />{PRIORITY_LABEL[t.priority]}</span> },
    { key: "date", label: "Date", className: "c-day", sort: (t) => (t.due ? `${t.due} ${t.dueTime ?? "24"}` : null), cell: (t) => <span className={t.due && t.due < today && t.status !== "done" ? "late" : t.due === today ? "today" : undefined}>{t.due ? dueLabel(t, today) : dash}</span> },
    { key: "deadline", label: "Deadline", className: "c-day", sort: (t) => t.deadline ?? null, cell: (t) => <span className={t.deadline && t.deadline < today && t.status !== "done" ? "late" : undefined}>{t.deadline ? fmt(t.deadline, false) : dash}</span> },
    { key: "linked", label: "Linked to", className: "c-link", sort: (t) => t.home?.name.toLowerCase() ?? null, cell: (t) => (t.home ? <span className="mg-linked">{t.home.type === "project" ? "Project" : t.home.type === "client" ? "Client" : t.home.type === "shoot" ? "Shoot" : "Lead"} · {t.home.name}</span> : dash) },
  ];
}
type TC = ReturnType<typeof useColumns<Task>>;

function TableView({ groups, onOpen, onAdd, hold, tc }: { groups: G[]; onOpen: (id: string) => void; onAdd: (g: G, title: string) => void; hold: HoldOf; tc: TC }) {
  return (
    <div className="mg-tables">
      {groups.map((g) => {
        const n = (s: Status) => g.ts.filter((t) => t.status === s).length;
        return (
          <Fold key={g.key} id={`table:${g.key}`} label={g.label} count={g.ts.length} tone={g.tone} unit zone={dropZone("tasks", `g:${g.key}`, { line: true })}>
            <div className="mg-table">
              <table>
                <thead><tr>{tc.head}</tr></thead>
                <tbody>{tc.sortRows(g.ts).map((t) => (
                  <Holdable as="tr" key={t._id} id={t._id} {...hold(t)} pill={t.title} className={t.status === "done" ? "done" : ""} onClick={() => onOpen(t._id)}>
                    {tc.cells(t)}
                  </Holdable>
                ))}</tbody>
              </table>
              <AddRow onAdd={(title) => onAdd(g, title)} />
            </div>
            <div className="mg-status" aria-label={`${n("done")} of ${g.ts.length} done`}><span>Status</span><span className="bar">{(["todo", "waiting", "doing", "done"] as Status[]).map((s) => n(s) > 0 && <i key={s} className={`s-${s}`} style={{ flexGrow: n(s) }} />)}</span></div>
          </Fold>
        );
      })}
    </div>
  );
}

// ---------- Board (S9 1233:155239) and Calendar ----------

function BoardCard({ t, today, onOpen, hold }: { t: Task; today: string; onOpen: (id: string) => void; hold: HoldOf }) {
  return (
    <Holdable id={t._id} {...hold(t)} className={`mg-card${t.status === "done" ? " done" : ""}`} onClick={() => onOpen(t._id)} role="button" tabIndex={0} onKeyDown={(e: React.KeyboardEvent) => { if (e.key === "Enter") onOpen(t._id); }}>
      <span className="top"><Dot p={t.priority} /><span className="ttl">{t.title}</span>{t.assignee && <Avatar name={t.assignee.name ?? t.assignee.email} size={22} two />}</span>
      <MetaLine t={t} today={today} />
      {t.home && <HomeBit home={t.home} />}
    </Holdable>
  );
}
function StatusBoard({ ts, today, onOpen, hold }: { ts: Task[]; today: string; onOpen: (id: string) => void; hold: HoldOf }) {
  const weekAgo = Date.now() - 7 * 86_400_000;
  return (
    <div className="mg-board">
      {(["todo", "doing", "waiting", "done"] as Status[]).map((s) => {
        const col = ts.filter((t) => t.status === s && (s !== "done" || (t.doneAt ?? 0) > weekAgo));
        return (
          <div key={s} className={`mg-col s-${s}`} {...dropZone("tasks", `s:${s}`, { line: true })}>
            <div className="mg-colhead"><i /><b>{STATUS[s].label}{s === "done" ? " (last 7 days)" : ""}</b><span className="n">{col.length}</span></div>
            {col.map((t) => <BoardCard key={t._id} t={t} today={today} onOpen={onOpen} hold={hold} />)}
          </div>
        );
      })}
    </div>
  );
}
/** Board by project stage: a card can't move between stages (the stage belongs to the project). */
function StageBoard({ ts, today, onOpen, hold }: { ts: Task[]; today: string; onOpen: (id: string) => void; hold: HoldOf }) {
  return (
    <>
      <p className="secondary wp-small">Tasks with no project don’t show here.</p>
      <div className="mg-board">
        {STAGES.map(([k, name]) => {
          const col = ts.filter((t) => t.project?.stage === k && t.status !== "done");
          return (
            <div key={k} className="mg-col" {...dropZone("tasks", `st:${k}`)}>
              <div className="mg-colhead"><b>{name}</b><span className="n">{col.length}</span></div>
              {col.map((t) => <BoardCard key={t._id} t={t} today={today} onOpen={onOpen} hold={hold} />)}
            </div>
          );
        })}
      </div>
    </>
  );
}
/** Calendar (1092-39823): a month, week starting Sunday; drag a task to another day to change its date. */
function CalendarView({ ts, today, onOpen, hold }: { ts: Task[]; today: string; onOpen: (id: string) => void; hold: HoldOf }) {
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const first = new Date(`${month}-01T12:00:00Z`);
  const start = plusDays(`${month}-01`, -first.getUTCDay());
  const days = Array.from({ length: 42 }, (_, i) => plusDays(start, i));
  const shift = (n: number) => { const d = new Date(`${month}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); setMonth(d.toISOString().slice(0, 7)); };
  // A repeating task's next time, faded.
  const nextOf = (t: Task) => (t.repeat && t.due && !t.repeat.after && t.status !== "done" ? plusDays(t.due, t.repeat.every === "day" ? 1 : t.repeat.every === "week" ? 7 : 30) : null);
  return (
    <div className="wk-cal glass">
      <div className="wk-calhead"><button className="icon-btn sm" aria-label="Previous month" onClick={() => shift(-1)}><Icon name="arrow-left" size={16} /></button><b>{first.toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" })}</b><button className="icon-btn sm" aria-label="Next month" onClick={() => shift(1)}><Icon name="arrow-right" size={16} /></button><span className="sp" /><span className="secondary wp-small hide-sm">Drag a task to another day to change its date (on a phone, hold it first). A flag is a deadline. A repeating task shows its next time faded.</span></div>
      <div className="wk-grid">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => <span key={d} className="wk-dow">{d}</span>)}
        {days.map((d) => {
          const here = ts.filter((t) => t.due === d), ends = ts.filter((t) => t.deadline === d && t.due !== d), ghosts = ts.filter((t) => nextOf(t) === d);
          return (
            <div key={d} className={`wk-day${d === today ? " today" : ""}${d.slice(0, 7) !== month ? " out" : ""}`} {...dropZone("tasks", `d:${d}`)}>
              <span className="n">{Number(d.slice(8))}</span>
              {here.map((t) => <Holdable as="button" key={t._id} id={t._id} {...hold(t)} type="button" className={`wk-chip${t.status === "done" ? " done" : t.due! < today ? " late" : ""}`} onClick={() => onOpen(t._id)}>{t.title}</Holdable>)}
              {ends.map((t) => <button key={`e${t._id}`} className={`wk-chip dl${t.status !== "done" && d < today ? " late" : ""}`} onClick={() => onOpen(t._id)}><Icon name="flag" size={14} />{t.title}</button>)}
              {ghosts.map((t) => <span key={`g${t._id}`} className="wk-chip ghost">{t.title}</span>)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------- a task open (S9 1231:153323) ----------

const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export function TaskPanel({ taskId, onClose, show }: { taskId: string; onClose: () => void; show: (t: string) => void }) {
  const t = useQuery(api.work.get, { taskId });
  const { perms, role } = usePerms();
  const hasPictures = useHasPictures() && perms.projects; // C-153
  const people = useQuery(api.work.people, perms.projects ? { taskId } : "skip");
  // D248 step 5: the other projects this task also shows on (it still lives in one place).
  const canLink = perms.projects && role !== "editor";
  const also = useQuery(api.links.of, canLink ? { kind: "task", itemId: taskId } : "skip");
  const projects = useQuery(api.homes.places, canLink ? { kind: "task" } : "skip");
  const linkTo = useMutation(api.links.link);
  const unlinkFrom = useMutation(api.links.unlink);
  const update = useMutation(api.work.update);
  const done = useMutation(api.work.done);
  const create = useMutation(api.work.create);
  const remove = useMutation(api.work.remove);
  const comment = useMutation(api.work.comment);
  const removeComment = useMutation(api.work.removeComment);
  const attachUrl = useMutation(api.work.attachUrl);
  const attach = useMutation(api.work.attach);
  const detach = useMutation(api.work.detach);
  const [ask, confirmNode] = useConfirm();
  const [moving, setMoving] = useState(false);
  const [title, setTitle] = useState(""), [notes, setNotes] = useState("");
  const [sub, setSub] = useState(""), [check, setCheck] = useState(""), [say, setSay] = useState("");
  const [checks, setChecks] = useState(false), [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const loaded = useRef<string | null>(null);
  useEffect(() => { if (t && loaded.current !== t._id) { loaded.current = t._id; setTitle(t.title); setNotes(t.notes); } }, [t]);
  // Saves as you type (a short pause).
  useEffect(() => { if (!t || loaded.current !== t._id || (title === t.title && notes === t.notes) || !title.trim()) return; const h = window.setTimeout(() => void update({ taskId, ...(title !== t.title ? { title } : {}), ...(notes !== t.notes ? { notes } : {}) }).catch((e) => show(errLine(e))), 600); return () => clearTimeout(h); }, [title, notes]); // eslint-disable-line react-hooks/exhaustive-deps
  const up = (p: Omit<Parameters<typeof update>[0], "taskId">) => void update({ taskId, ...p }).catch((e) => show(errLine(e)));
  const canEdit = perms.projects;
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    try {
      for (const f of [...files]) {
        if (f.size > MAX_ATTACHMENT_BYTES) { show(`${f.name} is over 25 MB.`); continue; }
        const url = await attachUrl({ taskId });
        const r = await fetch(url, { method: "POST", headers: { "Content-Type": f.type || "application/octet-stream" }, body: f });
        if (!r.ok) { show("The file didn't upload. Try again."); continue; }
        const { storageId } = (await r.json()) as { storageId: Id<"_storage"> };
        const no = await attach({ taskId, storageId, name: f.name });
        if (no) show(no);
      }
    } catch (e) { show(errLine(e)); } finally { setBusy(false); if (file.current) file.current.value = ""; }
  };
  const row = (label: string, value: React.ReactNode) => <><dt>{label}</dt><dd>{value}</dd></>;
  const openRems = (x: Full) => x.reminders.filter((r) => !r.sent);
  return (
    <SidePanel onClose={onClose} label="Task">
      {t === undefined ? <SkeletonRows n={5} /> : t === null ? <EmptyState icon="work" title="This task isn't here any more." /> : (
        <div className="mg-panel">
          <div className="mg-phead">
            {t.parentId ? <span className="mg-home none"><Icon name="check" size={14} /><span>A sub-task</span></span> : <HomeBit home={t.home} />}
            <span className="sp" />
            {canEdit && <Menu label="Task options" align="end" trigger={(p) => <button type="button" className="icon-btn sm" aria-label="Task options" {...p}><Icon name="more" size={16} /></button>}>
              {!t.parentId && <MenuItem icon={<Icon name="attach" size={16} />} onSelect={() => setMoving(true)}>{t.home ? "Move to…" : "Attach to…"}</MenuItem>}
              <MenuItem icon={<Icon name="clipboard" size={16} />} onSelect={() => setChecks(true)}>Add a checklist</MenuItem>
              <MenuItem danger icon={<Icon name="close" size={16} />} onSelect={async () => { if (await ask({ title: "Delete this task?", body: t.subs.length ? "Its sub-tasks, comments and files go too." : "Its comments and files go too.", yes: "Delete", danger: true })) { try { await remove({ taskId }); onClose(); } catch (e) { show(errLine(e)); } } }}>Delete</MenuItem>
            </Menu>}
            <button className="icon-btn sm" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button>
          </div>
          <div className="mg-ptitle">
            <Tick big done={t.status === "done"} prio={t.priority} label={t.status === "done" ? "Not done" : "Mark done"} onToggle={() => void done({ taskId, done: t.status !== "done" }).then((r) => { if (r.next) show("Done. The next one is on the list."); }, (e) => show(errLine(e)))} />
            <textarea className="mg-title" value={title} onChange={(e) => setTitle(e.target.value)} disabled={!canEdit} rows={1} aria-label="Title" ref={(el) => { if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }} />
          </div>
          <textarea className="mg-desc" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Description" aria-label="Description" rows={Math.min(8, Math.max(1, notes.split("\n").length))} />
          <dl className="mg-fields">
            {row("Assignee", canEdit && people ? <label className="mg-val sel"><Avatar name={t.assignee ? t.assignee.name ?? t.assignee.email : "?"} size={20} two /><select value={t.assignee?.email ?? ""} aria-label="Assignee" onChange={(e) => { const v = e.target.value; const p = [...people.team, ...people.client.map((c) => ({ email: c.email, name: c.email }))].find((x) => x.email === v); up({ assignee: v ? { email: v, ...(p?.name && p.name !== v ? { name: p.name } : {}) } : null }); }}>
              <option value="">No one</option>
              <optgroup label="Team">{people.team.map((p) => <option key={p.email} value={p.email}>{p.name}</option>)}</optgroup>
              {people.client.length > 0 && <optgroup label="Client">{people.client.map((p) => <option key={p.email} value={p.email}>{p.email}</option>)}</optgroup>}
            </select></label> : <span className="mg-val still">{t.assignee && <Avatar name={t.assignee.name ?? t.assignee.email} size={20} two />}{t.assignee?.name ?? t.assignee?.email ?? "No one"}</span>)}
            {row("Status", <Menu label="Status" trigger={(p) => <button type="button" className="mg-val" {...p}><StatusChip tone={STATUS[t.status as Status].tone}>{STATUS[t.status as Status].label}</StatusChip></button>}>{(Object.keys(STATUS) as Status[]).map((s) => <MenuItem key={s} checked={s === t.status} onSelect={() => up({ status: s })}>{STATUS[s].label}</MenuItem>)}</Menu>)}
            {row("Priority", <PrioMenu plain value={t.priority} onChange={(p) => up({ priority: p })} disabled={!canEdit} />)}
            {row("Date", canEdit ? <DayMenu plain label="No date" icon="calendar" value={t.due} onChange={(d) => up({ due: d })} today={today} time={t.dueTime} onTime={(d, tm) => up({ ...(t.due ? {} : { due: d }), dueTime: tm })} /> : <span className="mg-val still"><Icon name="calendar" size={14} />{t.due ? dueLabel(t, today) : "No date"}</span>)}
            {row("Deadline", canEdit ? <DayMenu plain label="No deadline" icon="flag" value={t.deadline} onChange={(d) => up({ deadline: d })} today={today} clear="No deadline" /> : <span className="mg-val still"><Icon name="flag" size={14} />{t.deadline ? fmt(t.deadline, true) : "No deadline"}</span>)}
            {row("Reminders", <span className="mg-stack">
              {t.reminders.map((r) => <span key={r.id} className={`mg-val still${r.sent || r.off ? " sent" : ""}`} title={r.off ? "It won’t be sent: the task has no time, or that moment has passed." : undefined}><Icon name="bell" size={14} />{remText(r)}{r.sent ? " · sent" : r.off ? " · off" : ""}<button type="button" className="x" aria-label="Remove the reminder" onClick={() => up({ reminders: t.reminders.filter((x) => x.id !== r.id).map(sameRem) })}><Icon name="close" size={14} /></button></span>)}
              {openRems(t).length < 3 && <ReminderMenu base={t.due} dueTime={t.dueTime} have={t.reminders.flatMap((r) => (r.before !== null && !r.off ? [r.before] : []))} onPick={(r) => up({ reminders: [...t.reminders.map(sameRem), { id: uid(), ...r }] })}>{(p) => <button type="button" className="mg-val add" {...p}>{t.reminders.length ? <><Icon name="plus" size={14} />Add another</> : <><Icon name="bell" size={14} />None</>}</button>}</ReminderMenu>}
            </span>)}
            {row("Repeat", <label className="mg-val sel"><Icon name="repeat" size={14} /><select disabled={!canEdit} aria-label="Repeat" value={t.repeat ? `${t.repeat.every}:${t.repeat.after ? 1 : 0}` : ""} onChange={(e) => { const [every, after] = e.target.value.split(":"); up({ repeat: e.target.value ? { every: every as "day", after: after === "1" } : null }); }}>
              <option value="">Never</option><option value="day:0">Every day</option><option value="week:0">Every week</option><option value="month:0">Every month</option>
              <option value="day:1">Again a day after it’s done</option><option value="week:1">Again a week after it’s done</option><option value="month:1">Again a month after it’s done</option>
            </select></label>)}
            {row("Labels", <span className="mg-labels">{t.labels.map((l) => <span key={l} className="mg-label">{l}</span>)}{canEdit ? <LabelMenu value={t.labels} all={[]} onChange={(l) => up({ labels: l })}>{(p) => <button type="button" className="mg-val add" {...p}>{t.labels.length ? <Icon name="plus" size={14} /> : "None"}</button>}</LabelMenu> : !t.labels.length && <span className="mg-val still">None</span>}</span>)}
            {!t.parentId && row("Linked to", <span className="mg-stack">
              {t.home ? <HomeBit home={t.home} /> : <span className="mg-home none"><Icon name="folder" size={14} /><span>Not attached</span></span>}
              {t.project && t.home?.type !== "project" && <HomeBit home={{ type: "project", id: t.project._id, name: t.project.label }} />}
              {(also ?? []).map((p) => <span key={p.projectId} className="mg-val still also"><Icon name="attach" size={14} /><a {...linkProps(`/projects/${p.projectId}`)}>{p.label}</a><button type="button" className="x" aria-label={`Unlink from ${p.label}`} onClick={() => void unlinkFrom({ projectId: p.projectId, kind: "task", itemId: taskId }).catch((e) => show(errLine(e)))}><Icon name="close" size={14} /></button></span>)}
              {canLink && !t.home && <button type="button" className="mg-val add" onClick={() => setMoving(true)}><Icon name="plus" size={14} />Give it a home</button>}
              {canLink && (() => { const left = (projects ?? []).filter((p) => p.type === "project" && p.id !== t.project?._id && !(also ?? []).some((a) => a.projectId === p.id)); return left.length > 0 && (
                <Menu label="Link to another project" trigger={(p) => <button type="button" className="mg-val add" {...p}><Icon name="plus" size={14} />Link to another</button>}>
                  {left.slice(0, 60).map((p) => <MenuItem key={p.id} icon={<Icon name="folder" size={16} />} onSelect={() => void linkTo({ projectId: p.id, kind: "task", itemId: taskId }).then(() => show(`Linked to ${p.name}. It still lives where it was.`), (e) => show(errLine(e)))}>{p.name}</MenuItem>)}
                </Menu>
              ); })()}
            </span>)}
            {t.fromNote && row("From note", <a className="mg-val set" {...linkProps(`/work/notes?note=${t.fromNote._id}`)}><Icon name="note" size={14} />{t.fromNote.title || "Untitled"}</a>)}
            {t.fromMeeting && row("From meeting", <a className="mg-val set" {...linkProps(`/work/meetings?meeting=${t.fromMeeting._id}`)}><Icon name="users" size={14} />{t.fromMeeting.title || "Untitled"}</a>)}
            {!t.parentId && row("Who sees it", <span className="mg-stack"><label className="mg-val sel"><Icon name="users" size={14} />
              <select disabled={!canEdit} aria-label="Who sees it" value={t.audience} onChange={(e) => { const v = e.target.value as "team" | "client" | "vendor"; if (v === "vendor" && !t.vendor) { const first = people?.vendors[0]; if (!first) { show("Add a vendor first."); return; } up({ audience: v, vendorId: first._id as Id<"vendors"> }); } else up({ audience: v }); }}>
                <option value="team">Only your team</option><option value="client">For the client</option><option value="vendor">For a vendor</option>
              </select></label>
              {t.audience === "vendor" && people && <label className="mg-val sel"><select aria-label="Vendor" value={t.vendor?._id ?? ""} onChange={(e) => up({ vendorId: e.target.value as Id<"vendors"> })}>{people.vendors.map((x) => <option key={x._id} value={x._id}>{x.name}{x.booked ? " (booked)" : ""}</option>)}</select></label>}
            </span>)}
          </dl>
          {!t.parentId && t.audience !== "team" && <p className="secondary wp-small">“For the client” or “For a vendor” shows the task in their portal with a Done button. The description, comments and files stay with your team.</p>}
          {!t.parentId && <div className="mg-sec"><h3>Sub-tasks{t.subs.length > 0 && <span className="n">{t.subs.filter((s) => s.status === "done").length}/{t.subs.length}</span>}</h3>
            {t.subs.map((s) => <div key={s._id} className={`mg-subrow${s.status === "done" ? " done" : ""}`}><Tick done={s.status === "done"} prio={s.priority} label={`Done: ${s.title}`} onToggle={() => void done({ taskId: s._id, done: s.status !== "done" }).catch((e) => show(errLine(e)))} /><span className="ttl">{s.title}</span>{s.assignee && <Avatar name={s.assignee.name ?? s.assignee.email} size={20} two />}</div>)}
            {canEdit && <form className="mg-addrow" onSubmit={(e) => { e.preventDefault(); if (sub.trim()) void create({ title: sub, parentId: t._id as Id<"tasks"> }).then(() => setSub(""), (er) => show(errLine(er))); }}><Icon name="plus" size={14} /><input className="input" value={sub} onChange={(e) => setSub(e.target.value)} placeholder="Add sub-task" aria-label="Add sub-task" /></form>}
          </div>}
          {(t.checklist.length > 0 || checks) && <div className="mg-sec"><h3>Checklist{t.checklist.length > 0 && <span className="n">{t.checklist.filter((c) => c.done).length}/{t.checklist.length}</span>}</h3>
            {t.checklist.map((c) => <div key={c.id} className={`mg-subrow${c.done ? " done" : ""}`}><Tick done={c.done} label={c.text} onToggle={() => up({ checklist: t.checklist.map((x) => (x.id === c.id ? { ...x, done: !x.done } : x)) })} /><span className="ttl">{c.text}</span>{canEdit && <button className="icon-btn sm" aria-label="Remove" onClick={() => up({ checklist: t.checklist.filter((x) => x.id !== c.id) })}><Icon name="close" size={14} /></button>}</div>)}
            <form className="mg-addrow" onSubmit={(e) => { e.preventDefault(); if (check.trim()) { up({ checklist: [...t.checklist, { id: uid(), text: check.trim(), done: false }] }); setCheck(""); } }}><Icon name="plus" size={14} /><input className="input" value={check} onChange={(e) => setCheck(e.target.value)} placeholder="Add an item" aria-label="Add a checklist item" /></form>
          </div>}
          <div className="mg-sec"><h3>Attachments</h3>
            {t.attachments.map((f) => <div key={f.id} className="mg-file"><Icon name="document" size={16} />{f.url ? <a className="nm" href={f.url} target="_blank" rel="noreferrer">{f.name}</a> : <span className="nm">{f.name}</span>}<span className="by">{sizeText(f.size)} · {f.by}</span>{(canEdit || f.mine) && <button className="icon-btn sm" aria-label={`Remove ${f.name}`} onClick={async () => { if (await ask({ title: `Remove ${f.name}?`, body: "The file is deleted from the task.", yes: "Remove", danger: true })) void detach({ taskId, fileId: f.id }).catch((e) => show(errLine(e))); }}><Icon name="close" size={14} /></button>}</div>)}
            <input ref={file} type="file" multiple hidden onChange={(e) => void addFiles(e.target.files)} />
            <button type="button" className="mg-addline" disabled={busy} onClick={() => file.current?.click()}><Icon name="plus" size={14} />{busy ? "Uploading…" : "Add a file"}</button>
          </div>
          {hasPictures && <div className="mg-sec"><h3>Pictures</h3><PicturesOn kind="task" id={taskId} where={t.title} show={show} bare /></div>}
          <div className="mg-sec"><h3>Comments</h3>
            {t.comments.map((c) => <div key={c._id} className="mg-comment"><Avatar name={c.by} size={22} two /><div><p className="who"><b>{c.by}</b><span>{new Date(c.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>{(c.mine || canEdit) && <button type="button" className="x" aria-label="Delete the comment" onClick={() => void removeComment({ commentId: c._id }).catch((e) => show(errLine(e)))}><Icon name="close" size={14} /></button>}</p><p className="text">{c.text}</p></div></div>)}
            <form className="mg-say" onSubmit={(e) => { e.preventDefault(); if (say.trim()) void comment({ taskId, text: say }).then(() => setSay(""), (er) => show(errLine(er))); }}><input value={say} onChange={(e) => setSay(e.target.value)} placeholder="Comment" aria-label="Comment" maxLength={4000} /><button type="button" className="icon-btn sm" aria-label="Add a file" onClick={() => file.current?.click()}><Icon name="attach" size={14} /></button></form>
          </div>
          {t.doneAt && <p className="secondary wp-small">Done {new Date(t.doneAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}{t.doneBy ? ` by ${t.doneBy}` : ""}.</p>}
        </div>
      )}
      {moving && t && <AttachDialog kind="task" id={t._id} name={t.title} hasHome={!!t.home} onClose={() => setMoving(false)} show={show} />}
      {confirmNode}
    </SidePanel>
  );
}

/** The task opens beside the page on a wide screen (S9 1231:153323: the page makes room for it) and as a sheet on a phone. */
function SidePanel({ onClose, label, children }: { onClose: () => void; label: string; children: React.ReactNode }) {
  const [wide, setWide] = useState(() => window.innerWidth > 899);
  useEffect(() => { const f = () => setWide(window.innerWidth > 899); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);
  useEffect(() => {
    if (!wide) return;
    document.body.classList.add("mg-sideopen");
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".backdrop, .menu")) onClose(); };
    window.addEventListener("keydown", k);
    return () => { document.body.classList.remove("mg-sideopen"); window.removeEventListener("keydown", k); };
  }, [wide, onClose]);
  if (!wide) return <Modal onClose={onClose} label={label} width={560} slideOut>{children}</Modal>;
  return createPortal(<aside className="mg-side" aria-label={label}>{children}</aside>, document.body);
}

// ---------- Import from Todoist (1095-41415, D198) ----------

function TodoistImport({ onClose, show }: { onClose: () => void; show: (t: string) => void }) {
  const list = useAction(api.work.todoistProjects);
  const run = useAction(api.work.todoistImport);
  const [token, setToken] = useState("");
  const [projects, setProjects] = useState<Array<{ id: string; name: string }> | null>(null);
  const [picks, setPicks] = useState<Record<string, { on: boolean; home: Home }>>({});
  const [busy, setBusy] = useState(false);
  const board = useQuery(api.homes.projectsBoard);
  return (
    <Modal onClose={onClose} label="Import from Todoist" width={580}>
      <div className="crm-dialog">
        <DialogHeader eyebrow="Import from Todoist" title={projects ? "Pick what comes over" : "Connect for this import"} body="This copies once. Your Todoist isn’t changed, and nothing syncs back. After this, tasks live here, given to you." onClose={onClose} />
        {!projects ? <>
          <TextField label="Todoist API token" type="password" value={token} onChange={(e) => setToken(e.target.value)} hint="In Todoist: Settings › Integrations › Developer. It's used for this import only and never kept." autoComplete="off" />
          <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" loading={busy} disabled={!token.trim()} onClick={async () => { setBusy(true); try { setProjects(await list({ token })); } catch (e) { show(errLine(e)); } finally { setBusy(false); } }}>Read my projects</Button></div>
        </> : <>
          <div className="hm-list">{projects.map((p) => (
            <div key={p.id} className="wk-tdrow">
              <label className="cr-switch"><input type="checkbox" checked={!!picks[p.id]?.on} onChange={(e) => setPicks({ ...picks, [p.id]: { on: e.target.checked, home: picks[p.id]?.home ?? null } })} /> {p.name}</label>
              {picks[p.id]?.on && <select className="input sm" value={picks[p.id]?.home?.id ?? ""} onChange={(e) => setPicks({ ...picks, [p.id]: { on: true, home: e.target.value ? { type: "project", id: e.target.value } : null } })} aria-label={`Where ${p.name} goes`}>
                <option value="">Not attached</option>{(board?.projects ?? []).map((x) => <option key={x._id} value={x._id}>{x.label}</option>)}
              </select>}
            </div>
          ))}</div>
          <p className="secondary wp-small">Open tasks come over with their notes, due dates, priorities and subtasks. Comments, labels and sections stay in Todoist.</p>
          <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button variant="primary" loading={busy} disabled={!Object.values(picks).some((x) => x.on)} onClick={async () => {
            setBusy(true);
            try { const r = await run({ token, picks: projects.filter((p) => picks[p.id]?.on).map((p) => ({ id: p.id, name: p.name, home: picks[p.id].home })) }); show(`Imported ${r.added} tasks. They're in My tasks.`); onClose(); }
            catch (e) { show(errLine(e)); setBusy(false); }
          }}>Import</Button></div>
        </>}
      </div>
    </Modal>
  );
}
