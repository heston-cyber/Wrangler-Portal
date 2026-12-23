// WP Meetings (M2, Heston Dec 22): Manager › Meetings. What's coming and what's been on the left, the meeting on the right;
// on a phone, the list and then the meeting. Each has a time, its people, and a page of notes that starts with an agenda;
// one on a calendar keeps the event's time. The team sees a meeting unless it's made private. It's built like Notes
// (autosave.ts, sheet.tsx, NoteEditor): S9 has no frame for it.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { Sep, TopBar } from "../../shell/Shell";
import { linkProps, navigate } from "../../lib/router";
import { usePerms } from "../../lib/teamAccess";
import { Menu, MenuItem, useConfirm, useToast } from "../../ui/kit";
import { Button, Card, EmptyState, PageHeader, SkeletonRows } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { usePicturesWindow } from "../pictures/shared";
import { changedAt } from "../../lib/noteList";
import { VIEW_NAME, groups, invitable, only, peopleText, personKey, readPeople, rowWhen, whenText, type MeetingRow, type MeetingView, type Person } from "../../lib/meetingList";
import { nowLocal } from "../production/calendarModel";
import { NoteEditor } from "./NoteEditor";
import { held, useAutosave } from "./autosave";
import { FileList, HeldWords, LinkFacts, Pick, SaveWarning, TitleBox, isWide, useFiles, type Option } from "./sheet";
import { CalendarDialog, NewMeeting, WhenDialog, meetingLink } from "./MeetingRows";

type Full = NonNullable<FunctionReturnType<typeof api.meetings.get>>;
type Show = (m: string) => void;

export function MeetingsPage({ meetingId }: { meetingId: string | null }) {
  const all = useQuery(api.meetings.list, {});
  const [toast, show] = useToast();
  const [adding, setAdding] = useState(false);
  const [typed, setTyped] = useState(""), [asked, setAsked] = useState("");
  const [view, setView] = useState<MeetingView>("all");
  useEffect(() => { const h = window.setTimeout(() => setAsked(typed.trim()), 250); return () => clearTimeout(h); }, [typed]);
  const found = useQuery(api.meetings.search, asked ? { text: asked } : "skip");
  const lastFound = useRef<MeetingRow[]>([]); // the last results stay up while the next ones load
  if (found) lastFound.current = found;
  const [wide, setWide] = useState(isWide);
  useEffect(() => { const f = () => setWide(isWide()); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);
  const rows = useMemo(() => [...(all?.upcoming ?? []), ...(all?.past ?? [])], [all]);
  // On a wide screen the next meeting is open to start with (or the last one, when nothing is coming).
  const [start, setStart] = useState<string | null>(null);
  const first = rows[0]?._id ?? null;
  useEffect(() => { if (!meetingId && !start && first) setStart(first); }, [meetingId, start, first]);
  const open = meetingId ?? (wide && rows.some((m) => m._id === start) ? start : null);
  const today = all?.today ?? nowLocal().date;
  const known = useMemo(() => { const m = new Map<string, Person>(); for (const p of rows.flatMap((x) => x.people)) if (!m.has(personKey(p))) m.set(personKey(p), p); return [...m.values()].sort((a, b) => a.name.localeCompare(b.name)); }, [rows]);
  const gone = useCallback(() => { setStart(null); navigate("/work/meetings"); }, []);
  const title = rows.find((m) => m._id === open)?.title;
  const unsaved = useSyncExternalStore(held.subscribe, () => held.ids).split(" ");
  const line = (m: MeetingRow) => (
    <a key={m._id} {...linkProps(meetingLink(m._id))} className={`nt-row${m._id === open ? " on" : ""}`} aria-current={m._id === open ? "true" : undefined}>
      <span className="top"><b>{m.title || "Untitled"}</b>{m.private && <Icon name="lock" size={14} label="Only you see this meeting" />}</span>
      <span className="sub">{unsaved.includes(m._id) ? <span className="bad">Not saved</span> : <time>{rowWhen(m, today, !!asked)}</time>}<span>{m.snippet || peopleText(m.people)}</span></span>
    </a>
  );
  const shown = asked ? null : all ? groups(all, view) : [];
  const hits = asked ? only(found ?? lastFound.current, view) : [];
  return (
    <>
      <TopBar><span>Manager</span><Sep />{meetingId ? <><a {...linkProps("/work/meetings")}>Meetings</a><Sep /><span className="here">{title || "Untitled"}</span></> : <span className="here">Meetings</span>}</TopBar>
      <div className={`wp-page td-page nt-page${meetingId ? " reading" : ""}`}>
        <PageHeader eyebrow="Manager" title="Meetings" sub="Agendas, notes and decisions, kept with the client or project. Turn an action item into a task." actions={<Button variant="primary" icon="plus" onClick={() => setAdding(true)}>New meeting</Button>} />
        {all === undefined ? <Card label="Loading"><SkeletonRows n={4} /></Card> : !rows.length && !meetingId ? (
          <div className="wp-tablecard glass"><EmptyState icon="users" title="No meetings yet." body="Start one here, or open an event on the Calendar and choose Start meeting notes." actions={<Button variant="primary" onClick={() => setAdding(true)}>New meeting</Button>} /></div>
        ) : (
          <div className="td-two nt-two">
            <nav className="nt-list" aria-label="Meetings">
              <label className="nt-find"><Icon name="search" size={16} /><input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search meetings" aria-label="Search meetings" maxLength={200} /></label>
              <Menu label="Which meetings" trigger={(p) => <button {...p} type="button" className="nt-view">{VIEW_NAME[view]}<Icon name="chevron-down" size={14} /></button>}>
                <MenuItem icon={<Icon name="calendar" size={16} />} checked={view === "all"} onSelect={() => setView("all")}>All meetings</MenuItem>
                <MenuItem icon={<Icon name="lock" size={16} />} checked={view === "private"} onSelect={() => setView("private")}>Only me</MenuItem>
                <MenuItem icon={<Icon name="users" size={16} />} checked={view === "team"} onSelect={() => setView("team")}>Team</MenuItem>
              </Menu>
              {shown ? shown.map((g) => <div key={g.label} className="nt-group"><span className="td-cap">{g.label}</span>{g.meetings.map(line)}</div>) : hits.length > 0 && <div className="nt-group">{hits.map(line)}</div>}
              {shown ? !shown.length && <p className="nt-none">No meetings here.</p> : !hits.length && <p className="nt-none">{found === undefined ? "Searching…" : `Nothing found for “${asked}”.`}</p>}
              {!asked && all.more && <p className="nt-none">Not every meeting is listed. Search finds the rest.</p>}
            </nav>
            {open ? <OpenMeeting key={open} meetingId={open} today={today} known={known} show={show} onGone={gone} /> : wide && <div className="nt-pick"><p>Pick a meeting, or start a new one.</p></div>}
          </div>
        )}
      </div>
      {adding && <NewMeeting onClose={() => setAdding(false)} />}
      {toast}
    </>
  );
}

type SheetProps = { today: string; known: Person[]; show: Show; onGone: () => void };
function OpenMeeting({ meetingId, ...rest }: { meetingId: string } & SheetProps) {
  const m = useQuery(api.meetings.get, { meetingId }), create = useMutation(api.meetings.create);
  if (m === undefined) return <section className="nt-open" aria-label="Loading"><SkeletonRows n={5} /></section>;
  if (m === null) return <section className="nt-open"><HeldWords id={meetingId} what="meeting" show={rest.show} copy={(title, body) => create({ title, body, date: rest.today, people: [], private: true, keep: true })} kept={(id) => navigate(meetingLink(id))} /><EmptyState icon="users" title="This meeting isn't here." body="It may have been deleted, or it's someone's own." actions={<Button onClick={rest.onGone}>All meetings</Button>} /></section>;
  return <MeetingSheet m={m} {...rest} />;
}

function MeetingSheet({ m, today, known, show, onGone }: { m: Full } & SheetProps) {
  const save = useMutation(api.meetings.save), create = useMutation(api.meetings.create), update = useMutation(api.meetings.update), removeMeeting = useMutation(api.meetings.remove), toTask = useMutation(api.meetings.makeTask);
  const attachUrl = useMutation(api.meetings.attachUrl), attach = useMutation(api.meetings.attach), detach = useMutation(api.meetings.detach);
  const meetingId = m._id as string;
  const latest = useRef(m); latest.current = m;
  // "Keep mine as a new meeting": the same time and people, never on the calendar twice, and only theirs until they share it.
  const copy = (title: string, body: string) => { const n = latest.current; return create({ title, body, date: n.date, endDate: n.endDate, ...(n.start ? { start: n.start, end: n.end ?? undefined } : {}), people: n.people, private: true, keep: true, ...(n.client ? { clientId: n.client._id } : {}), ...(n.project ? { projectId: n.project._id } : {}) }); };
  const s = useAutosave(m, { what: "meeting", save: (rev, title, body) => save({ meetingId, rev, title, body }), copy }, show);
  const f = useFiles({ s, what: "meeting", list: m.fileList, show, attachUrl: () => attachUrl({ meetingId }), attach: (x) => attach({ meetingId, ...x }) });
  const [ask, confirmNode] = useConfirm();
  const pictures = usePicturesWindow({ kind: "meeting", id: meetingId, where: s.title || "this meeting", show }); // C-153
  const [dialog, setDialog] = useState<"when" | "calendar" | null>(null);
  const up = (p: Omit<Parameters<typeof update>[0], "meetingId">, done?: string) => void update({ meetingId, ...p }).then(() => { if (done) show(done); }, (e) => show(errLine(e)));
  const tasks = useMemo(() => new Map(m.tasks.map((t) => [t._id as string, t])), [m.tasks]);
  const makeTask = async (text: string) => {
    if (m.private && !(await ask({ title: "Make this line a task?", body: "This meeting stays private. The task's words show to everyone on your team who sees Tasks.", yes: "Make task", danger: false }))) return null;
    try { const id = await toTask({ meetingId, text }); show("It's a task now, in All tasks."); return id as string; } catch (e) { show(errLine(e)); return null; }
  };
  const remove = async () => {
    if (!(await ask({ title: `Delete ${m.title || "this meeting"}?`, body: `Its notes${m.fileList.length ? ", pictures and files" : ""} are deleted for good.${m.onCalendar ? " The event stays on the calendar." : ""}${m.tasks.length ? " Tasks made from it stay." : ""}`, yes: "Delete", danger: true }))) return;
    const back = s.drop();
    try { await removeMeeting({ meetingId }); show("Deleted."); onGone(); } catch (e) { back(); show(errLine(e)); }
  };
  const files = m.fileList.filter((x) => !x.inline);
  const said = { saved: `Changed ${changedAt(m.updatedAt)}${m.editedBy && m.editedBy !== m.by ? ` by ${m.editedBy}` : ""}`, saving: "Saving…", typing: "Saving…", error: "Not saved", conflict: "Not saved" }[s.state];
  const setPrivate = (on: boolean) => { if (on !== m.private) up({ private: on }, on ? `Only you see it now.${m.onCalendar ? " Its event stays on the calendar." : ""}${files.length ? " A file someone already opened can stay open for them." : ""}` : "Your team sees it now."); };

  return (
    <section className="nt-open" aria-label={m.title || "Untitled"}>
      <a className="wp-setback nt-back" {...linkProps("/work/meetings")}><Icon name="arrow-left" size={20} />Meetings</a>
      <header className="nt-head">
        <span className={`nt-said${s.state === "error" || s.state === "conflict" ? " bad" : ""}`} role="status">{m.mine ? "" : `${m.by} · `}{said}</span>
        <span className="sp" />
        {m.event?.join && <a className="btn primary sm mt-join" href={m.event.join} target="_blank" rel="noreferrer"><Icon name="video" size={16} />{m.event.zoom ? "Join Zoom" : "Join call"}</a>}
        {m.mine ? (
          <Menu label="Who sees it" align="end" trigger={(p) => <button {...p} type="button" className="td-home nt-who"><Icon name={m.private ? "lock" : "users"} size={14} /><span>{m.private ? "Only me" : "Team"}</span><Icon name="chevron-down" size={14} /></button>}>
            <MenuItem icon={<Icon name="users" size={16} />} checked={!m.private} onSelect={() => setPrivate(false)}>Team: everyone with Meetings</MenuItem>
            <MenuItem icon={<Icon name="lock" size={16} />} checked={m.private} onSelect={() => setPrivate(true)}>Only me</MenuItem>
          </Menu>
        ) : <span className="td-home nt-who still"><Icon name="users" size={14} /><span>Team</span></span>}
        <Menu label="Meeting options" align="end" trigger={(p) => <button {...p} type="button" className="nt-tool" aria-label="Meeting options"><Icon name="more" size={16} /></button>}>
          <MenuItem icon={<Icon name="link" size={16} />} onSelect={() => void navigator.clipboard.writeText(`${location.origin}${meetingLink(meetingId)}`).then(() => show(m.private ? "Copied. Only you can open it while the meeting is private." : "Copied. It opens for your team."), () => show("The link couldn't be copied."))}>Copy link</MenuItem>
          {m.event?.url && <MenuItem icon={<Icon name="external" size={16} />} onSelect={() => window.open(m.event!.url!, "_blank", "noopener")}>Open the event in Google</MenuItem>}
          {m.canCalendar && !m.onCalendar && <MenuItem icon={<Icon name="calendar" size={16} />} onSelect={() => setDialog("calendar")}>Add to calendar</MenuItem>}
          {m.onCalendar && <MenuItem icon={<Icon name="calendar" size={16} />} onSelect={() => up({ offCalendar: true }, "It no longer follows the event. The event is still on the calendar.")}>Stop following the event</MenuItem>}
          {pictures.has && <MenuItem icon={<Icon name="image" size={16} />} onSelect={pictures.open}>Pictures</MenuItem>}
          {m.canDelete && <><hr className="sep" /><MenuItem danger icon={<Icon name="trash" size={16} />} onSelect={() => void remove()}>Delete</MenuItem></>}
        </Menu>
      </header>
      <SaveWarning s={s} what="meeting" ask={ask} show={show} kept={(id) => { show("Yours is kept as a new meeting that only you see. Add any pictures again."); navigate(meetingLink(id)); }} />
      <TitleBox s={s} focus={false} />
      <MeetingFacts m={m} today={today} known={known} up={up} open={setDialog} />
      {m.eventRemoved && <div className="nt-warn"><p>Its event was taken off the calendar. The meeting and its notes are still here.</p>{m.canCalendar && <Button size="sm" onClick={() => setDialog("calendar")}>Add to calendar</Button>}</div>}
      <NoteEditor label="Meeting notes" body={s.body} pictures={f.pictures} tasks={tasks} makeTask={m.canMakeTask ? makeTask : undefined}
        onReady={(e) => { s.editor.current = e; }} onChange={s.onWords} onFiles={(x, inline) => void f.add(x, inline)} />
      <FileList files={files} busy={f.busy} what="meeting" ask={ask} show={show} detach={(fileId) => detach({ meetingId, fileId })} />
      {pictures.node}
      {dialog === "when" && <WhenDialog meetingId={meetingId} now={m} onClose={() => setDialog(null)} />}
      {dialog === "calendar" && <CalendarDialog meetingId={meetingId} isPrivate={m.private} emails={invitable(m.people)} show={show} onClose={() => setDialog(null)} />}
      {confirmNode}
    </section>
  );
}

const useMeetingChoices = () => useQuery(api.meetings.choices, {});
/** Under the title: when it is, who's in it, the client and project, and its calendar. */
function MeetingFacts({ m, today, known, up, open }: { m: Full; today: string; known: Person[]; up: (p: { addPeople?: Person[]; dropPerson?: Person; clientId?: string | null; projectId?: string | null }) => void; open: (d: "when" | "calendar") => void }) {
  const { perms } = usePerms();
  const has = new Set(m.people.map(personKey));
  const everyone = [...m.people, ...known.filter((p) => !has.has(personKey(p)))];
  const options: Option[] = everyone.map((p) => ({ id: personKey(p), name: p.email && p.email !== p.name ? `${p.name} · ${p.email}` : p.name }));
  const flip = (id: string) => { const p = everyone.find((x) => personKey(x) === id); if (p) up(has.has(id) ? { dropPerson: p } : { addPeople: [p] }); };
  const when = <><Icon name="clock" size={14} /><span>{whenText(m, today)}</span></>;
  return (
    <div className="nt-facts" role="group" aria-label="About this meeting">
      {m.timeFromEvent ? perms.shoots && m.event ? <a className="nt-fact set" {...linkProps(`/production/calendar?day=${m.date}`)} title="The time comes from the event. Change it on the calendar.">{when}</a>
        : <span className="nt-fact set still" title="The time comes from the event on the calendar.">{when}</span>
        : <button type="button" className="nt-fact set" onClick={() => open("when")}>{when}</button>}
      <Pick label="People" icon="users" on={m.people.length > 0} keepOpen options={options} picked={(o) => has.has(o.id)} onPick={(o) => flip(o.id)} make={{ say: "Find or add a person", max: 200, go: (n) => up({ addPeople: readPeople(n) }) }}>{m.people.length ? peopleText(m.people) : "People"}</Pick>
      <LinkFacts on={m} choices={useMeetingChoices} tab="meetings" set={up} />
      {m.event ? <span className="nt-fact set still"><Icon name="calendar" size={14} /><span>{m.event.saving ? "Saving to the calendar…" : m.event.calendar}</span></span>
        : m.onCalendar ? <span className="nt-fact set still"><Icon name="calendar" size={14} /><span>On a calendar</span></span>
        : m.canCalendar && !m.eventRemoved && <button type="button" className="nt-fact" onClick={() => open("calendar")}><Icon name="calendar" size={14} /><span>Add to calendar</span></button>}
    </div>
  );
}
