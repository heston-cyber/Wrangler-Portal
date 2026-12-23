// First-time setup on the Mac (Heston, Dec 22; Figma "SU1 · First-time setup", frames 1367:279 to 1367:462 and 1367:186109):
// alerts, open at login, then "This Mac is ready". Each step can be skipped. macOS asks about alerts only once, so WP says
// why first and the question comes from the person's own click. Then their usual pages open, which start a new owner's,
// client's or vendor's own setup as before.
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { desktop, getsAlerts } from "../lib/desktop";
import { markSeen, setUpAgain, stepsFor, type SetupMe, type SetupRun, type SetupStep } from "../lib/deviceSetup";
import { Button, ListRow } from "../ui/wp";
import { Icon, type IconName } from "../ui/Icon";

type Alerts = "on" | "off" | "unknown" | "skipped";
type View = "ask" | "off" | "checking" | "unknown";
const ALERTS: Record<Alerts, string> = { on: "On", off: "Off", unknown: "No answer yet", skipped: "Not set up" };
/** The app answers within about a minute; if it never does, the person isn't left waiting. */
export const ANSWER_MS = 75_000, LOGIN_CHECK_MS = 1500;
const within = <T, U>(p: Promise<T>, ms: number, late: U) => new Promise<T | U>((done) => {
  const t = setTimeout(() => done(late), ms);
  p.then((v) => { clearTimeout(t); done(v); }, () => { clearTimeout(t); done(late); });
});

export default function DeviceSetup({ me, run }: { me: SetupMe; run: SetupRun }) {
  const d = desktop();
  // null: still being decided (is WP already opening at login?)
  const [steps, setSteps] = useState<SetupStep[] | null>(run.steps.includes("login") ? null : run.steps);
  const [at, setAt] = useState(0);
  const [view, setView] = useState<View>("ask");
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  const [login, setLogin] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false), [err, setErr] = useState(false);
  const macDone = useMutation(api.setupTrack.macDone); // Dec 23: the setup tracker ticks these two on the website as well
  const tick = (step: SetupStep) => void macDone({ step }).catch(() => undefined);
  const [opened, setOpened] = useState(false); // System Settings was opened, so the next press checks the answer
  const step = steps?.[at];
  const now = useRef<SetupStep | undefined>(step); now.current = step;
  const title = useRef<HTMLHeadingElement>(null);

  // Already opening at login: nothing to ask. The app can't say: leave the step out, and offer it another time.
  useEffect(() => {
    if (!run.steps.includes("login")) return;
    let gone = false;
    void within(Promise.resolve().then(() => d?.openAtLogin?.()), LOGIN_CHECK_MS, undefined).then((on) => {
      if (gone) return;
      if (on === true) { setLogin(true); markSeen(me.id, "login"); tick("login"); }
      const left = on === false ? run.steps : run.steps.filter((s) => s !== "login");
      if (!left.length && !run.again) run.close(); else setSteps(left);
    });
    return () => { gone = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { title.current?.focus({ preventScroll: true }); }, [at, view === "checking" ? "ask" : view, !steps]); // eslint-disable-line react-hooks/exhaustive-deps

  const next = () => { if (step) markSeen(me.id, step); setView("ask"); setErr(false); setAt((n) => n + 1); };

  // Called straight from the click, with nothing awaited before it: the app only asks macOS after a real click.
  const askAlerts = () => {
    let answer: Promise<"on" | "off" | "unknown">;
    try { answer = Promise.resolve(d?.askAlerts?.() ?? "unknown"); } catch { answer = Promise.resolve("unknown"); }
    setView("checking");
    void within(answer, ANSWER_MS, "unknown" as const).then((r) => {
      const a = r === "on" || r === "off" ? r : "unknown";
      if (a === "on") tick("alerts");
      setAlerts(a); // also when they've moved on, so the last screen tells the truth
      if (now.current !== "alerts") return;
      if (a === "on") next(); else setView(a);
    });
  };
  const openSettings = () => { try { d?.openAlertSettings?.(); } catch { /* the screen says where it is */ } setOpened(true); };
  const turnOnLogin = async () => {
    setBusy(true); setErr(false);
    const on = await within(Promise.resolve().then(() => d?.setOpenAtLogin?.(true)), 10_000, false);
    setBusy(false); setLogin(on === true);
    if (on === true) { tick("login"); next(); } else setErr(true);
  };

  if (!steps) return <main className="dset" aria-busy="true" />;
  const count = steps.length > 1 ? `Step ${at + 1} of ${steps.length}` : null;
  const skip = <Button onClick={() => { if (step === "alerts") setAlerts((a) => a ?? "skipped"); else setLogin((l) => l ?? false); next(); }}>Not now</Button>;

  let icon: IconName, head: string, body: string, acts: React.ReactNode, rows: [string, string][] = [];
  if (step === "alerts" && view === "off") {
    icon = "bell"; head = "Alerts are off for WP"; body = "This Mac was told no before, so WP can’t ask again. Turn alerts on in System Settings › Notifications › WP.";
    acts = <>{opened ? <Button variant="primary" onClick={() => { setOpened(false); askAlerts(); }}>Check again</Button> : <Button variant="primary" onClick={openSettings}>Open System Settings</Button>}{skip}</>;
  } else if (step === "alerts" && view === "unknown") {
    icon = "bell"; head = "Answer your Mac’s question"; body = "It’s in the top right corner of your screen. If it’s gone, press Try again.";
    acts = <><Button variant="primary" onClick={askAlerts}>Try again</Button>{skip}</>;
  } else if (step === "alerts") {
    icon = "bell"; head = "Know when you’re needed"; body = "WP can alert you on this Mac, even when its window is closed. Your Mac asks next, in the top right corner.";
    acts = <><Button variant="primary" loading={view === "checking"} onClick={askAlerts}>Continue</Button>{skip}</>;
  } else if (step === "login") {
    icon = "laptop"; head = "Open WP when you log in"; body = getsAlerts(me) ? "WP starts with your Mac, so alerts reach you without opening it first." : "WP starts with your Mac, so it’s ready when you are.";
    acts = <><Button variant="primary" loading={busy} onClick={() => void turnOnLogin()}>{err ? "Try again" : "Open at login"}</Button>{skip}</>;
  } else {
    icon = "check"; head = "This Mac is ready"; body = "You can change these any time in Settings.";
    rows = [["Email", "Confirmed"], ...(alerts ? [["Alerts", ALERTS[alerts]] as [string, string]] : []), ...(login === null ? [] : [["Open at login", login ? "On" : "Off"] as [string, string]])];
    acts = <Button variant="primary" onClick={run.close}>Continue</Button>;
  }
  return (
    <main className="dset">
      <div className="dset-col">
        <span className="dset-tile"><Icon name={icon} size={24} /></span>
        <div className="dset-head">
          {step && count && <span className="dset-count">{count}</span>}
          <h1 ref={title} tabIndex={-1}>{head}</h1>
          <p>{body}</p>
        </div>
        {rows.length > 0 && <dl className="dset-rows">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>}
        {step === "login" && err && <p className="error" role="alert">Your Mac didn’t turn it on. Allow WP in System Settings › General › Login Items, then try again.</p>}
        <div className="dset-acts">{acts}</div>
      </div>
    </main>
  );
}

/** Settings: brings the steps back. Nothing outside the Mac app, or in a copy of it without the steps. */
export function SetUpAgainRow({ plain }: { plain?: boolean }) {
  const me = useQuery(api.users.me);
  if (!stepsFor(desktop(), me).length) return null;
  const go = <Button size="sm" onClick={setUpAgain}>Set up again</Button>;
  const sub = getsAlerts(me) ? "Alerts, and opening WP at login. To stop opening at login, use the WP menu." : "Opening WP at login. To stop it, use the WP menu.";
  return plain ? <div className="r"><span className="l"><b>This Mac</b><span>{sub}</span></span><span className="v">{go}</span></div>
    : <ListRow lead={{ icon: "laptop" }} title="This Mac" meta={sub} action={go} />;
}
