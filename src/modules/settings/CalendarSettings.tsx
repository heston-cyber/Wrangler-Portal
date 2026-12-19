// Phase 4 (Nov 2): Settings › Calendar (frame 741:1953). Each business connects its own Google account, picks the
// calendar shoots go on, and whether booked vendors and the client are invited (D32). Google's own sign-in page does
// the connecting; the portal keeps only the tokens, in the backend.
import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button, Checkbox, SkeletonRows, StatusChip } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { useLocation } from "../../lib/router";
import { errText } from "../docs/pages/common";
import { SetHead } from "./Frame";

type Cal = { id: string; name: string; primary: boolean };

// The reason in the address comes from outside (anyone can make the link), so only fixed wording is shown.
function backReason(r: string | null): string {
  return r === "access_denied" || r === "declined" ? "you said no on the sign-in page." : "please try again.";
}

export function CalendarSettings({ show }: { show: (m: string) => void }) {
  return <><GoogleCalendar show={show} /><ZoomCard show={show} /></>;
}

function GoogleCalendar({ show }: { show: (m: string) => void }) {
  const s = useQuery(api.calendar.settings, {});
  const authUrl = useAction(api.calendar.authUrl);
  const list = useAction(api.calendar.calendars);
  const save = useMutation(api.calendar.save);
  const disconnect = useAction(api.calendar.disconnect);
  const finish = useAction(api.calendar.finish);
  const { search } = useLocation();
  const [cals, setCals] = useState<Cal[] | null>(null);
  const [pick, setPick] = useState<string>("");
  const [vendors, setVendors] = useState(true), [client, setClient] = useState(false);
  const [busy, setBusy] = useState<null | "connect" | "save" | "off">(null);
  const [err, setErr] = useState<string | null>(null);
  const said = useRef(false);
  const conn = s?.connection ?? null;
  // Back from Google's page.
  useEffect(() => {
    if (said.current) return;
    const q = new URLSearchParams(search);
    const code = q.get("gcode"), state = q.get("gstate"), r = q.get("calendar");
    if (!code && !r) return;
    said.current = true;
    history.replaceState(null, "", "/settings/calendar");
    if (r) { show(`Google Calendar didn't connect: ${backReason(q.get("reason"))}`); return; }
    setBusy("connect");
    finish({ code: code!, state: state ?? "" }).then(() => show("Google Calendar is connected. Pick the calendar shoots go on."), (e) => setErr(errText(e))).finally(() => setBusy(null));
  }, [search, show, finish]);
  useEffect(() => {
    if (!conn) { setCals(null); return; }
    setVendors(conn.inviteVendors); setClient(conn.inviteClient); setPick(conn.calendarId ?? "");
    if (conn.disconnected) { setCals([]); return; } // Phase 5b step 5: Google won't list them until it's reconnected
    let live = true;
    list({}).then((c) => { if (!live) return; setCals(c); if (!conn.calendarId) setPick(c.find((x) => x.primary)?.id ?? c[0]?.id ?? ""); }, (e) => live && setErr(errText(e)));
    return () => { live = false; };
  }, [conn?.email, conn?.calendarId, conn?.inviteVendors, conn?.inviteClient, conn?.disconnected, list]); // eslint-disable-line react-hooks/exhaustive-deps

  const head = <SetHead title="Shoots on your calendar." sub="Each business picks its own calendar. Shoots you schedule go on it, and move when you move them." />;
  if (s === undefined) return <>{head}<div className="panel"><SkeletonRows n={3} /></div></>;
  if (s === null) return null;
  const connect = async () => { setBusy("connect"); setErr(null); try { window.location.assign(await authUrl({})); } catch (e) { setErr(errText(e)); setBusy(null); } };
  if (!conn) return (
    <>
      {head}
      <div className="panel pay-card">
        <span className="wp-eyebrow">Google Calendar</span>
        <dl className="pay-rows"><dt>Status</dt><dd><StatusChip tone="neutral">Not connected</StatusChip></dd></dl>
        {s.keys ? <p className="secondary pay-note">Sign in with the Google account whose calendar you use. Shoots you tick "Add to your calendar" go on it, and booked vendors can get the invite.</p>
          : <p className="secondary pay-note">Waiting on the portal's Google sign-in keys in Convex. Until then, shoots save without a calendar event.</p>}
        {err && <p className="error" role="alert">{err}</p>}
        <Button variant="primary" loading={busy === "connect"} disabled={!s.keys} onClick={() => void connect()}>Connect Google Calendar</Button>
      </div>
    </>
  );
  const changed = pick !== (conn.calendarId ?? "") || vendors !== conn.inviteVendors || client !== conn.inviteClient;
  const onSave = async () => {
    setBusy("save"); setErr(null);
    try { await save({ calendarId: pick, calendarName: cals?.find((c) => c.id === pick)?.name ?? pick, inviteVendors: vendors, inviteClient: client }); show("Saved."); } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };
  return (
    <>
      {head}
      <div className="panel pay-card cal-card">
        <span className="wp-eyebrow">Google Calendar</span>
        <div className="cal-who"><Icon name="calendar" size={20} /><span>Connected as {conn.email}</span>{conn.disconnected ? <StatusChip tone="warning">Disconnected</StatusChip> : <StatusChip tone="success">Connected</StatusChip>}</div>
        {conn.disconnected ? <>
          <p className="wp-small cal-err">Google stopped letting the portal in. Reconnect to keep Production › Calendar in step with Google; nothing was lost.</p>
          <Button variant="primary" className="cal-off" loading={busy === "connect"} onClick={() => void connect()}>Reconnect Google</Button>
        </> : conn.lastError && <p className="wp-small cal-err">{conn.lastError}</p>}
        <label className="wp-field"><span className="wp-field-label">Put shoots on</span>
          <select className="input" value={pick} disabled={!cals} onChange={(e) => setPick(e.target.value)}>
            {!cals && <option value="">Loading your calendars…</option>}
            {cals?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.primary ? " (main)" : ""}</option>)}
          </select></label>
        <Checkbox checked={vendors} onChange={setVendors} label="Invite booked vendors to the calendar event" hint="Uses their email from Vendors." />
        <Checkbox checked={client} onChange={setClient} label="Invite the client contact" hint="Everyone at the client who can open the project gets Google's invite." />
        {err && <p className="error" role="alert">{err}</p>}
        <Button variant="ghost" loading={busy === "off"} className="cal-off" onClick={async () => { setBusy("off"); try { await disconnect({}); show("Disconnected. Events already on your calendar stay there."); } catch (e) { setErr(errText(e)); } finally { setBusy(null); } }}>Disconnect</Button>
      </div>
      <Button variant="primary" loading={busy === "save"} disabled={!pick || !changed} onClick={() => void onSave()}>Save</Button>
    </>
  );
}

/** C-047 (Dec 19, Heston: "Video conferencing we need to setup"): the business's Zoom account, so a new event can have
 *  a Zoom meeting (the event's Conferencing, beside Google Meet). Zoom's own sign-in page does the connecting. */
function ZoomCard({ show }: { show: (m: string) => void }) {
  const z = useQuery(api.zoom.settings, {});
  const authUrl = useAction(api.zoom.authUrl);
  const finish = useAction(api.zoom.finish);
  const disconnect = useAction(api.zoom.disconnect);
  const { search } = useLocation();
  const [busy, setBusy] = useState<null | "connect" | "off">(null);
  const [err, setErr] = useState<string | null>(null);
  const said = useRef(false);
  // Back from Zoom's page.
  useEffect(() => {
    if (said.current) return;
    const q = new URLSearchParams(search);
    const code = q.get("zcode"), state = q.get("zstate"), r = q.get("zoom");
    if (!code && !r) return;
    said.current = true;
    history.replaceState(null, "", "/settings/calendar");
    if (r) { show(`Zoom didn't connect: ${backReason(q.get("reason"))}`); return; }
    setBusy("connect");
    finish({ code: code!, state: state ?? "" }).then(() => show("Zoom is connected. New events can have a Zoom meeting."), (e) => setErr(errText(e))).finally(() => setBusy(null));
  }, [search, show, finish]);
  if (!z) return null;
  const conn = z.connection;
  const connect = async () => { setBusy("connect"); setErr(null); try { window.location.assign(await authUrl({})); } catch (e) { setErr(errText(e)); setBusy(null); } };
  return (
    <div className="panel pay-card cal-card">
      <span className="wp-eyebrow">Zoom</span>
      {conn ? <>
        <div className="cal-who"><Icon name="video" size={20} /><span>Connected as {conn.email}</span>{conn.disconnected ? <StatusChip tone="warning">Disconnected</StatusChip> : <StatusChip tone="success">Connected</StatusChip>}</div>
        {conn.disconnected ? <>
          <p className="wp-small cal-err">Zoom stopped letting the portal in. Reconnect to add Zoom meetings to events again.</p>
          <Button variant="primary" className="cal-off" loading={busy === "connect"} onClick={() => void connect()}>Reconnect Zoom</Button>
        </> : conn.lastError && <p className="wp-small cal-err">{conn.lastError}</p>}
        {err && <p className="error" role="alert">{err}</p>}
        <Button variant="ghost" loading={busy === "off"} className="cal-off" onClick={async () => { setBusy("off"); try { await disconnect({}); show("Zoom disconnected. Meetings already made stay on your Zoom account."); } catch (e) { setErr(errText(e)); } finally { setBusy(null); } }}>Disconnect</Button>
      </> : <>
        <dl className="pay-rows"><dt>Status</dt><dd><StatusChip tone="neutral">Not connected</StatusChip></dd></dl>
        {z.keys ? <p className="secondary pay-note">Sign in with your Zoom account. A new event can then have a Zoom meeting, with its link in the invite. Google Meet works without this.</p>
          : <p className="secondary pay-note">Waiting on the portal's Zoom app keys in Convex. Until then, events can have Google Meet.</p>}
        {err && <p className="error" role="alert">{err}</p>}
        <Button variant="primary" loading={busy === "connect"} disabled={!z.keys} onClick={() => void connect()}>Connect Zoom</Button>
      </>}
    </div>
  );
}
