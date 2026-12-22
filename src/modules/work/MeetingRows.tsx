// WP Meetings (M2): starting a meeting, its time and its calendar, and a client's or project's meetings on that page.
// Asked only for someone with Meetings on (the pages check); the server refuses everyone else. Kept apart from
// Meetings.tsx so those pages don't load the editor.
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { navigate } from "../../lib/router";
import { usePerms } from "../../lib/teamAccess";
import { Modal } from "../../ui/kit";
import { Button, Card, DialogHeader, EmptyState, ListRow, SectionHead, SkeletonRows, Toggle } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { DateInput, TimeInput } from "../../ui/pickers";
import { errLine } from "../../ui/hold";
import { invitable, peopleText, readPeople, rowWhen, type When } from "../../lib/meetingList";
import { nowLocal, toHHMM, toMin } from "../production/calendarModel";
import type { Home } from "./NoteRows";

type Show = (m: string) => void;
export const meetingLink = (id: string) => `/work/meetings?meeting=${id}`;

// ---------- when ----------

type WhenForm = { date: string; endDate: string; allDay: boolean; start: string; end: string };
/** A new meeting starts on the next hour, for an hour. */
export function firstWhen(m?: When): WhenForm {
  const now = nowLocal(), next = Math.min(22 * 60, Math.ceil((now.min + 1) / 60) * 60);
  return { date: m?.date ?? now.date, endDate: m?.endDate ?? now.date, allDay: m ? !m.start : false, start: m?.start ?? toHHMM(next), end: m?.end ?? toHHMM(next + 60) };
}
export const whenArgs = (w: WhenForm) => ({ date: w.date, endDate: w.endDate < w.date ? w.date : w.endDate, ...(w.allDay ? {} : { start: w.start, end: w.end }) });
export function WhenFields({ w, set }: { w: WhenForm; set: (w: WhenForm) => void }) {
  const one = w.endDate === w.date;
  return (
    <>
      <div className="cal-frow">
        <label className="wp-field grow"><span className="wp-field-label">Date</span><DateInput className="input" required value={w.date} onChange={(e) => { const d = e.target.value; if (d) set({ ...w, date: d, endDate: one || w.endDate < d ? d : w.endDate }); }} /></label>
        {!w.allDay ? <>
          <label className="wp-field"><span className="wp-field-label">Start</span><TimeInput className="input" required value={w.start} onChange={(e) => { const v = e.target.value, long = toMin(w.end) - toMin(w.start); if (v) set({ ...w, start: v, end: one && long > 0 ? toHHMM(toMin(v) + long) : w.end }); }} /></label>
          <label className="wp-field"><span className="wp-field-label">End</span><TimeInput className="input" required value={w.end} onChange={(e) => { if (e.target.value) set({ ...w, end: e.target.value }); }} /></label>
        </> : <label className="wp-field grow"><span className="wp-field-label">Last day</span><DateInput className="input" required min={w.date} value={w.endDate} onChange={(e) => { if (e.target.value) set({ ...w, endDate: e.target.value }); }} /></label>}
      </div>
      <div className="cal-allrow"><span>All day</span><Toggle checked={w.allDay} onChange={(allDay) => set({ ...w, allDay, ...(allDay ? {} : { endDate: w.date }) })} label="All day" /></div>
    </>
  );
}
export function WhenDialog({ meetingId, now, onClose }: { meetingId: string; now: When; onClose: () => void }) {
  const update = useMutation(api.meetings.update);
  const [w, setW] = useState(() => firstWhen(now));
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const save = async () => { setBusy(true); setErr(null); try { await update({ meetingId, when: whenArgs(w) }); onClose(); } catch (e) { setErr(errLine(e)); setBusy(false); } };
  return (
    <Modal onClose={onClose} label="When" width={520}>
      <div className="crm-dialog cal-form">
        <DialogHeader eyebrow="Meeting" title="When is it?" onClose={onClose} />
        <WhenFields w={w} set={setW} />
        {err && <p className="calx-err" role="alert">{err}</p>}
        <div className="dfoot"><button className="btn ghost" type="button" onClick={onClose}>Cancel</button><Button variant="primary" loading={busy} onClick={() => void save()}>Save</Button></div>
      </div>
    </Modal>
  );
}

// ---------- the calendar ----------

type OnCalendar = { calendarId: string; conference: "" | "meet" | "zoom"; invite: boolean };
/** The calendars this person may put an event on: the business's, then each added account's, as on the Calendar page.
 *  Asked only for someone who has the Calendar (the server refuses anyone else). null: not known yet. */
function useCalendars(on: boolean) {
  const today = useMemo(() => nowLocal().date, []);
  const d = useQuery(api.calendarSync.range, on ? { from: today, to: today } : "skip");
  const prefs = useQuery(api.prefs.mine, on ? {} : "skip") as Record<string, unknown> | undefined;
  const zoom = useQuery(api.zoom.settings, on ? {} : "skip");
  if (!on) return [];
  if (!d || prefs === undefined) return null;
  const zoomOn = !!zoom?.connection && !zoom.connection.disconnected;
  const mine = prefs?.calendar && typeof prefs.calendar === "object" ? (prefs.calendar as { calendar?: unknown }).calendar : undefined;
  const all = [
    ...(d.conn.state === "ok" ? d.conn.calendars.filter((c) => c.writable).map((c) => ({ id: c.id, name: c.name, calls: zoomOn ? ["meet", "zoom"] : ["meet"], invites: true })) : []),
    ...d.extra.filter((a) => !a.disconnected).flatMap((a) => a.calendars.filter((c) => c.writable).map((c) => ({ id: c.id, name: `${c.name} · ${a.email}`, calls: a.provider === "apple" ? [] : ["meet"], invites: a.provider !== "apple" }))),
  ];
  const first = all.find((c) => c.id === mine) ?? all.find((c) => c.id === d.conn.picked);
  return first ? [first, ...all.filter((c) => c !== first)] : all; // the person's own default first
}
type Calendars = NonNullable<ReturnType<typeof useCalendars>>;
const calArgs = (c: OnCalendar, list: Calendars, canInvite: boolean) => {
  const cal = list.find((x) => x.id === c.calendarId) ?? list[0];
  return { calendarId: cal.id, invite: c.invite && canInvite && cal.invites, ...(c.conference && cal.calls.includes(c.conference) ? { conference: c.conference } : {}) };
};
function CalendarFields({ c, set, list, emails, note }: { c: OnCalendar; set: (c: OnCalendar) => void; list: Calendars; emails: number; note?: string }) {
  const cal = list.find((x) => x.id === c.calendarId) ?? list[0];
  return (
    <>
      <div className="cal-frow mt-two">
        <label className="wp-field"><span className="wp-field-label">Calendar</span><select className="input" value={cal.id} onChange={(e) => set({ ...c, calendarId: e.target.value })}>{list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        {cal.calls.length > 0 && <label className="wp-field"><span className="wp-field-label">Video call</span>
          <select className="input" value={cal.calls.includes(c.conference) ? c.conference : ""} onChange={(e) => set({ ...c, conference: e.target.value as OnCalendar["conference"] })}><option value="">None</option><option value="meet">Google Meet</option>{cal.calls.includes("zoom") && <option value="zoom">Zoom</option>}</select></label>}
      </div>
      {cal.invites && emails > 0 && <div className="cal-allrow"><span>{emails === 1 ? "Email an invite to the 1 person with an address" : `Email an invite to the ${emails} people with an address`}</span><Toggle checked={c.invite} onChange={(invite) => set({ ...c, invite })} label="Email the invites" /></div>}
      {note && <p className="wp-field-hint">{note}</p>}
    </>
  );
}
export function CalendarDialog({ meetingId, isPrivate, emails, onClose, show }: { meetingId: string; isPrivate: boolean; emails: number; onClose: () => void; show: Show }) {
  const add = useMutation(api.meetings.addEvent);
  const cals = useCalendars(true);
  const [c, setC] = useState<OnCalendar>({ calendarId: "", conference: "", invite: false });
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const save = async () => { if (!cals?.length) return; setBusy(true); setErr(null); try { await add({ meetingId, calendar: calArgs(c, cals, emails > 0) }); show("It's on the calendar."); onClose(); } catch (e) { setErr(errLine(e)); setBusy(false); } };
  return (
    <Modal onClose={onClose} label="Add to calendar" width={520}>
      <div className="crm-dialog cal-form">
        <DialogHeader eyebrow="Meeting" title="Put it on a calendar." onClose={onClose} />
        {cals === null ? <SkeletonRows n={2} /> : cals.length ? <CalendarFields c={c} set={setC} list={cals} emails={emails} note={isPrivate ? PRIVATE_NOTE : undefined} /> : <p className="secondary">No calendar is connected that you can add to. Connect one in Settings › Calendar.</p>}
        {err && <p className="calx-err" role="alert">{err}</p>}
        <div className="dfoot"><button className="btn ghost" type="button" onClick={onClose}>Cancel</button><Button variant="primary" loading={busy} disabled={!cals?.length} onClick={() => void save()}>Add to calendar</Button></div>
      </div>
    </Modal>
  );
}
const PRIVATE_NOTE = "The notes stay private. The title and time show to everyone who sees that calendar.";

// ---------- a new one ----------

export function NewMeeting({ at, onClose }: { at?: Home; onClose: () => void }) {
  const { perms } = usePerms();
  const create = useMutation(api.meetings.create);
  const choices = useQuery(api.meetings.choices, {});
  const canCalendar = perms.shoots || perms.production;
  const cals = useCalendars(canCalendar);
  const [title, setTitle] = useState("");
  const [w, setW] = useState(() => firstWhen());
  const [typed, setTyped] = useState("");
  const [client, setClient] = useState(at && "clientId" in at ? at.clientId : ""), [project, setProject] = useState(at && "projectId" in at ? at.projectId : "");
  const [who, setWho] = useState<"team" | "me">("team");
  const [onCal, setOnCal] = useState(false);
  const [c, setC] = useState<OnCalendar>({ calendarId: "", conference: "", invite: false });
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const people = readPeople(typed), emails = invitable(people);
  useEffect(() => { if (cals && !cals.length) setOnCal(false); }, [cals?.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    if (busy) return;
    if (!title.trim()) { setErr("Give the meeting a title."); return; }
    setBusy(true); setErr(null);
    try {
      const id = await create({ title, ...whenArgs(w), people, ...(client ? { clientId: client } : {}), ...(project ? { projectId: project } : {}), private: who === "me", ...(onCal && cals?.length ? { calendar: calArgs(c, cals, emails > 0) } : {}) });
      onClose(); navigate(meetingLink(id));
    } catch (e) { setErr(errLine(e)); setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="New meeting" width={560}>
      <div className="crm-dialog cal-form">
        <DialogHeader eyebrow="Meetings" title="New meeting" onClose={onClose} />
        <label className="wp-field"><span className="wp-field-label">Title</span><input className="input" value={title} maxLength={200} autoFocus placeholder="Kickoff with Harbor Coffee" onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void save(); } }} /></label>
        <WhenFields w={w} set={setW} />
        <label className="wp-field"><span className="wp-field-label">People (optional)</span><input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Dana Lee, maya@harborcoffee.com" autoComplete="off" />
          <span className="wp-field-hint">Names or email addresses, with commas between them.</span></label>
        {(choices?.clients || choices?.projects) && <div className="cal-frow mt-two">
          {choices.clients && <label className="wp-field"><span className="wp-field-label">Client</span><select className="input" value={client} onChange={(e) => setClient(e.target.value)}><option value="">None</option>{choices.clients.map((x) => <option key={x._id} value={x._id}>{x.name}</option>)}</select></label>}
          {choices.projects && <label className="wp-field"><span className="wp-field-label">Project</span><select className="input" value={project} onChange={(e) => setProject(e.target.value)}><option value="">None</option>{choices.projects.map((x) => <option key={x._id} value={x._id}>{x.name}</option>)}</select></label>}
        </div>}
        <label className="wp-field"><span className="wp-field-label">Who sees it</span><select className="input" value={who} onChange={(e) => setWho(e.target.value as "team" | "me")}><option value="team">Team: everyone with Meetings</option><option value="me">Only me</option></select></label>
        {!!cals?.length && <div className="cal-allrow"><span>Put it on a calendar</span><Toggle checked={onCal} onChange={setOnCal} label="Put it on a calendar" /></div>}
        {onCal && !!cals?.length && <CalendarFields c={c} set={setC} list={cals} emails={emails} note={who === "me" ? PRIVATE_NOTE : undefined} />}
        {err && <p className="calx-err" role="alert">{err}</p>}
        <div className="dfoot"><button className="btn ghost" type="button" onClick={onClose}>Cancel</button><Button variant="primary" loading={busy} onClick={() => void save()}>Start meeting</Button></div>
      </div>
    </Modal>
  );
}

// ---------- on a client's or project's page ----------

export function LinkedMeetings({ at, where }: { at: Home; where: string }) {
  const meetings = useQuery(api.meetings.linked, at);
  const [adding, setAdding] = useState(false);
  const today = nowLocal().date;
  const dialog = adding && <NewMeeting at={at} onClose={() => setAdding(false)} />;
  if (meetings === undefined) return <Card label="Loading"><SkeletonRows n={3} /></Card>;
  if (!meetings.length) return <><EmptyState icon="users" title={`No meetings on ${where} yet.`} body="Start one here, or link a meeting to it from Meetings." actions={<Button variant="primary" onClick={() => setAdding(true)}>New meeting</Button>} />{dialog}</>;
  return (
    <>
      <Card label="Meetings" head={<SectionHead label="Meetings" count={meetings.length} action={<Button size="sm" variant="ghost" icon="plus" onClick={() => setAdding(true)}>New meeting</Button>} />}>
        {meetings.map((m) => (
          <ListRow key={m._id} to={meetingLink(m._id)} lead={{ icon: "users" }} title={m.title || "Untitled"} chevron meta={m.snippet || peopleText(m.people) || undefined}
            trailing={<span className="nt-rowend">{m.private && <Icon name="lock" size={14} label="Only you see this meeting" />}{rowWhen(m, today, true)}</span>} />
        ))}
      </Card>
      {dialog}
    </>
  );
}
