// Phase 4 (Nov 2): Settings › Calendar (frame 741:1953). Each business connects its own Google account, picks the
// calendar shoots go on, and whether booked vendors and the client are invited (D32). Google's own sign-in page does
// the connecting; the portal keeps only the tokens, in the backend.
import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button, Checkbox, SkeletonRows, StatusChip, Toggle } from "../../ui/wp";
import { useConfirm } from "../../ui/kit";
import { Icon } from "../../ui/Icon";
import { useLocation } from "../../lib/router";
import { returnApp } from "../../lib/desktop";
import { googleInApp } from "../../lib/inApp";
import { errText } from "../docs/pages/common";
import { SetHead } from "./Frame";

type Cal = { id: string; name: string; primary: boolean };

// The reason in the address comes from outside (anyone can make the link), so only fixed wording is shown.
function backReason(r: string | null): string {
  return r === "access_denied" || r === "declined" ? "you said no on the sign-in page." : "please try again.";
}

export function CalendarSettings({ show }: { show: (m: string) => void }) {
  return <><GoogleCalendar show={show} /><MoreCalendars show={show} /><ZoomCard show={show} /></>;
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
  const connect = async () => { setBusy("connect"); setErr(null); try { const inPhone = googleInApp("connect"); if (inPhone) { if ("email" in await inPhone) show("Google Calendar is connected. Pick the calendar shoots go on."); setBusy(null); return; } const app = returnApp(); window.location.assign(await authUrl(app)); if (app.app) setBusy(null); } catch (e) { setErr(errText(e)); setBusy(null); } }; // the Mac app keeps this page open: the button can be pressed again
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

// C-058 (Dec 19): the calendars manager on the website. More Google accounts, and Apple (iCloud) calendars with an
// app-specific password. Each account's calendars shown or hidden and coloured; "Show to my team" is the adder's call.
const SWATCHES = [0, 1, 2, 3, 4, 5, 6, 7];
function MoreCalendars({ show }: { show: (m: string) => void }) {
  const d = useQuery(api.calendarAccounts.list, {});
  const addGoogle = useAction(api.calendarAccounts.addGoogle);
  const addApple = useAction(api.calendarAccounts.addApple);
  const remove = useAction(api.calendarAccounts.remove);
  const setCal = useMutation(api.calendarAccounts.setCalendar);
  const setShare = useMutation(api.calendarAccounts.setShare);
  const [confirm, confirmEl] = useConfirm();
  const [apple, setApple] = useState<null | { id: string; pw: string }>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!d) return null;
  const run = async (key: string, f: () => Promise<unknown>, done?: string) => { setBusy(key); setErr(null); try { await f(); if (done) show(done); } catch (e) { setErr(errText(e)); } finally { setBusy(null); } };
  const google = () => run("google", async () => { const inPhone = googleInApp("add"); if (inPhone) { const r = await inPhone; if ("email" in r) show(`${r.email} is added.`); return; } window.location.assign(await addGoogle(returnApp())); });
  const saveApple = () => apple && run("apple", async () => { const r = await addApple({ appleId: apple.id, appPassword: apple.pw }); setApple(null); show(`Apple Calendar is connected (${r.calendars} calendar${r.calendars === 1 ? "" : "s"}).`); });
  return (
    <div className="panel pay-card cal-card">
      <span className="wp-eyebrow">More calendars</span>
      <p className="secondary pay-note">Add your other Google accounts and your Apple (iCloud) calendars. Their events show on the calendar, and you can add and change events on them here. Only you see an account you add, unless you show it to your team. Your team can see its events; only you can add or change them.</p>
      {d.accounts.map((a) => (
        <div key={a.id} className="cal-acct">
          <div className="cal-who"><Icon name="calendar" size={20} /><span>{a.provider === "apple" ? "Apple" : "Google"} · {a.email}</span>{a.disconnected ? <StatusChip tone="warning">Disconnected</StatusChip> : <StatusChip tone="success">Connected</StatusChip>}</div>
          {a.disconnected && <p className="wp-small cal-err">{a.provider === "apple" ? "Apple stopped letting the portal in (the app-specific password may have been deleted). Add Apple Calendar again with a new one." : "Google stopped letting the portal in. Add this Google account again."}</p>}
          {!a.disconnected && a.lastError && <p className="wp-small cal-err">{a.lastError}</p>}
          {a.calendars.map((c) => (
            <div key={c.id} className="cal-layer">
              <i style={{ background: `var(--cal-${c.color % 8})` }} /><span className="nm">{c.name}{c.writable ? "" : c.busyOnly ? " (only shares busy times)" : " (view only)"}</span>
              {a.mine && <><span className="cal-swatches" role="group" aria-label={`Colour for ${c.name}`}>{SWATCHES.map((n) => <button key={n} type="button" className={`cal-swatch${n === c.color ? " on" : ""}`} style={{ background: `var(--cal-${n})` }} aria-label={`Colour ${n + 1}`} aria-pressed={n === c.color} onClick={() => void run(`c${c.id}`, () => setCal({ calendarId: c.id, color: n }))} />)}</span>
              <Toggle checked={c.on} label={`Show ${c.name}`} disabled={a.disconnected} onChange={(on) => void run(`o${c.id}`, () => setCal({ calendarId: c.id, on }))} /></>}
            </div>
          ))}
          {a.mine && <div className="cal-allrow"><span>Show to my team (they see its events; only you change them)</span><Toggle checked={a.team} label="Show to my team" onChange={(team) => void run(`t${a.id}`, () => setShare({ accountId: a.id, team }))} /></div>}
          <Button variant="ghost" className="cal-off" loading={busy === `r${a.id}`} onClick={async () => { if (await confirm({ title: `Remove ${a.email}?`, body: a.provider === "google" ? "Its events leave the portal's calendar. Nothing is deleted from the account itself. To take away the portal's access too, remove it in your Google Account › Security › Third-party connections." : "Its events leave the portal's calendar. Nothing is deleted from the account itself. Delete the app-specific password at account.apple.com to cut the portal off.", yes: "Remove", danger: true })) void run(`r${a.id}`, () => remove({ accountId: a.id }), "Calendar account removed."); }}>Remove</Button>
        </div>
      ))}
      {apple ? (
        <div className="cal-apple">
          <label className="wp-field"><span className="wp-field-label">Apple Account email</span><input className="input" type="email" autoComplete="off" value={apple.id} onChange={(e) => setApple({ ...apple, id: e.target.value })} /></label>
          <label className="wp-field"><span className="wp-field-label">App-specific password</span><input className="input" type="password" autoComplete="new-password" placeholder="abcd-efgh-ijkl-mnop" value={apple.pw} onChange={(e) => setApple({ ...apple, pw: e.target.value })} />
            <span className="wp-field-hint">Not your Apple Account password. Make one at <a href="https://account.apple.com" target="_blank" rel="noreferrer">account.apple.com</a> › Sign-In and Security › App-Specific Passwords. The portal keeps it locked and only uses it for your calendars. Delete it at Apple any time to cut the portal off.</span></label>
          <div className="cal-allrow"><Button variant="primary" loading={busy === "apple"} onClick={() => void saveApple()}>Connect Apple Calendar</Button><Button variant="ghost" onClick={() => setApple(null)}>Cancel</Button></div>
        </div>
      ) : (
        <div className="cal-allrow">
          <Button variant="secondary" loading={busy === "google"} disabled={!d.googleReady} onClick={() => void google()}>Add a Google account</Button>
          <Button variant="secondary" disabled={!d.appleReady} onClick={() => setApple({ id: "", pw: "" })}>Add Apple Calendar</Button>
        </div>
      )}
      {err && <p className="error" role="alert">{err}</p>}
      {confirmEl}
    </div>
  );
}
