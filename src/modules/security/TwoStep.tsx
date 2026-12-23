// Two-step sign-in (MF, Heston approved Dec 22): its card in Settings › Security (owner, team, the admin), the same on a
// client's and vendor's own account page, the page that asks at sign-in, the notice before it's required, and the ways back in
// (the owner's reset is on the team member's page). Built from the kit.
import { useEffect, useState, useSyncExternalStore } from "react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { CardLogo, CenterCard, SystemPage } from "../../shell/SignIn";
import { AppSetUp, FirstWay, SecondStep, useAddPasskey, useSecondStep } from "../../ui/SecondStep";
import { stepUp, useStepUp } from "../../ui/StepUp";
import { Icon } from "../../ui/Icon";
import { Modal, useConfirm } from "../../ui/kit";
import { Button, Card, DialogHeader, ListRow, SectionHead, SkeletonRows, StatusChip, TextField } from "../../ui/wp";
import { errText } from "../../lib/errText";
import { navigate } from "../../lib/router";
import { canPasskey, deviceName } from "../production/HandBackSetup";

const SUPPORT = "support@wranglerproductions.com";
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const dayTime = (ms: number) => new Date(ms).toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// ---------- recovery codes, shown once ----------

function Codes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const say = useMutation(api.twoStep.keptCodes), [kept, setKept] = useState(false), [copied, setCopied] = useState(false);
  const text = `WP recovery codes, made ${new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}\nEach one works once, in place of your phone, after your password.\n\n${codes.join("\n")}\n`;
  const save = () => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" })); a.download = "WP recovery codes.txt"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  return (
    <div className="second-step">
      <p className="wp-small">If you lose your phone, one of these gets you in after your password. Each works once. Keep them somewhere that isn't this device, like a password manager or on paper. We can't show them again.</p>
      <ol className="codes" aria-label="Your recovery codes">{codes.map((c) => <li key={c}>{c}</li>)}</ol>
      <div className="ways"><Button size="sm" onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined)}>{copied ? "Copied" : "Copy"}</Button><Button size="sm" onClick={save}>Save as a file</Button><Button size="sm" onClick={() => window.print()}>Print</Button></div>
      <label className="kept wp-small"><input type="checkbox" checked={kept} onChange={(e) => setKept(e.target.checked)} /> I've kept them somewhere safe</label>
      <div className="dfoot"><Button variant="primary" disabled={!kept} onClick={() => { void say({}).catch(() => undefined); onDone(); }}>Done</Button></div>
    </div>
  );
}

// ---------- Settings › Security ----------

/** Said before it goes on, whichever way they come to it. */
const TURN_ON = "After your password, WP asks for your phone or this device too. It asks once on each device, then again before big changes. Do you use the WP app on an iPhone? Wait for its next update: today's can't ask you, so it wouldn't open.";
type Open = null | "on" | "app" | { codes: string[] };
/** The rows, for anyone signed in. */
function Rows({ show }: { show: (m: string) => void }) {
  const st = useQuery(api.twoStep.mine, {}), step = useSecondStep();
  const stopMine = useMutation(api.twoStep.stopMine), newCodes = useMutation(api.twoStep.newCodes), removeApp = useStepUp(useMutation(api.twoStep.removeApp)), removeKey = useStepUp(useMutation(api.twoStep.removeKey)), turnOff = useStepUp(useMutation(api.twoStep.turnOff));
  const addKey = useAddPasskey();
  const [open, setOpen] = useState<Open>(null), [busy, setBusy] = useState(false);
  const [ask, confirmNode] = useConfirm();
  if (!st || !step) return <SkeletonRows n={2} label="Loading" />;
  const run = async (f: () => Promise<unknown>, done?: string) => { setBusy(true); try { await f(); if (done) show(done); } catch (e) { show((e as Error)?.name === "NotAllowedError" ? "Cancelled." : (e as Error)?.name === "InvalidStateError" ? "This device is set up already." : errText(e)); } finally { setBusy(false); } };
  const sure = async (title: string, body: string, yes: string, f: () => Promise<unknown>, done: string) => { if (await ask({ title, body, yes })) await run(f, done); };
  const makeCodes = () => run(async () => setOpen({ codes: (await stepUp(() => newCodes({}))).codes }));
  const ways = (st.app ? 1 : 0) + st.passkeys.length, need = !!st.required?.now;
  const passkey = () => run(async () => { await stepUp(addKey); show(`This ${deviceName()} can confirm it's you now.`); });
  return (
    <>
      <p className="wp-small secondary team-pad">{st.on ? "After your password, WP asks for one of these: once on each device, then again before big changes." : ways ? "You have a way to confirm it's you. Turn this on to be asked when you sign in too." : `${st.required && !need ? `You'll need it from ${day(st.required.from)}. ` : ""}After your password, WP asks for your phone too, so a stolen password isn't enough.`}</p>
      <ListRow lead={{ icon: "lock" }} title="Two-step sign-in" chip={<StatusChip tone={st.on ? "success" : "neutral"}>{st.on ? "On" : "Off"}</StatusChip>}
        action={st.on ? (need ? undefined : <Button size="sm" disabled={busy} onClick={() => void sure("Turn off two-step sign-in?", "Your password alone will open your account again. Your recovery codes stop working.", "Turn off", () => turnOff({}), "Two-step sign-in is off.")}>Turn off</Button>)
          : ways ? <Button size="sm" variant="primary" loading={busy} onClick={() => void sure("Turn on two-step sign-in?", TURN_ON, "Turn on", makeCodes, "")}>Turn on</Button> : <Button size="sm" variant="primary" onClick={() => setOpen("on")}>Turn on</Button>} />
      {st.resetDue && <ListRow lead={{ icon: "alert" }} title={`Resets ${dayTime(st.resetDue)}`} meta="Someone asked WP support for this." action={<Button size="sm" variant="primary" onClick={() => void run(() => stopMine({}), "Stopped. Now change your password.")}>This wasn't me</Button>} />}
      {ways > 0 && <>
        <ListRow lead={{ icon: "phone" }} title="Authenticator app" meta={st.app ? `Added ${day(st.app.at)}` : "Shows a new code every 30 seconds."}
          action={<Button size="sm" onClick={() => setOpen("app")}>{st.app ? "Change" : "Add"}</Button>} />
        {st.passkeys.map((k) => <ListRow key={k.id} lead={{ icon: "check-circle" }} title={`Passkey on your ${k.device}`} meta={`Added ${day(k.at)}`} action={<Button size="sm" disabled={busy} onClick={() => void sure(`Take the passkey on your ${k.device} off?`, "It stops working here, and your other devices are asked again.", "Take off", () => removeKey({ id: k.id }), "That passkey is off.")}>Take off</Button>} />)}
        {canPasskey() && <ListRow lead={{ icon: "plus" }} title={`Add a passkey on this ${deviceName()}`} meta="Face ID, Touch ID or this device's own lock." action={<Button size="sm" disabled={busy} onClick={() => void passkey()}>Add</Button>} />}
        {st.codes && <ListRow lead={{ icon: "document" }} title="Recovery codes" meta={`${st.codes.left} of 10 left. Made ${day(st.codes.at)}.`} chip={!st.codes.kept || st.codes.left < 3 ? <StatusChip tone="warning">{!st.codes.kept ? "Not saved" : st.codes.left ? "Running out" : "None left"}</StatusChip> : undefined}
          action={<Button size="sm" disabled={busy} onClick={() => void sure("Make new recovery codes?", "The ones you have now stop working.", "Make new ones", makeCodes, "")}>Make new ones</Button>} />}
      </>}
      {open === "on" && <TurnOn email={st.email} proved={step.proved} onClose={() => setOpen(null)} />}
      {open === "app" && <Modal onClose={() => setOpen(null)} label="Authenticator app" width={520}><div className="crm-dialog team-dialog"><DialogHeader eyebrow="Security" title={st.app ? "Change your authenticator app" : "Add an authenticator app"} body={st.app ? "The one you have now stops working once the new one's code is in." : undefined} onClose={() => setOpen(null)} />
        <AppSetUp guard={stepUp} onDone={async () => { setOpen(null); show("Your authenticator app is set up."); }} onCancel={() => setOpen(null)}
          other={st.app ? { label: "Take it off instead", go: () => { setOpen(null); void sure("Take your authenticator app off?", "Its codes stop working, and your other devices are asked again.", "Take off", () => removeApp({}), "Your authenticator app is off."); } } : undefined} /></div></Modal>}
      {open && typeof open === "object" && <Modal onClose={() => undefined} label="Your recovery codes" width={520}><div className="crm-dialog team-dialog"><DialogHeader eyebrow="Security" title="Your recovery codes" /><Codes codes={open.codes} onDone={() => { setOpen(null); show("Recovery codes saved."); }} /></div></Modal>}
      {confirmNode}
    </>
  );
}
function TurnOn({ email, proved, onClose }: { email: string; proved: boolean; onClose: () => void }) {
  const newCodes = useMutation(api.twoStep.newCodes);
  const [codes, setCodes] = useState<string[] | null>(null);
  return (
    <Modal onClose={codes ? () => undefined : onClose} label="Turn on two-step sign-in" width={520}>
      <div className="crm-dialog team-dialog">
        <DialogHeader eyebrow="Security" title={codes ? "Your recovery codes" : "Turn on two-step sign-in"} body={codes ? undefined : TURN_ON} onClose={codes ? undefined : onClose} />
        {codes ? <Codes codes={codes} onDone={onClose} /> : <FirstWay email={email} proved={proved} onCancel={onClose} onDone={async () => setCodes((await newCodes({})).codes)} />}
      </div>
    </Modal>
  );
}
export function TwoStepCard({ show }: { show: (m: string) => void }) {
  return <Card label="Two-step sign-in" head={<SectionHead label="Two-step sign-in" />}><Rows show={show} /></Card>;
}
/** A client's or vendor's account page: one row in its own style, the rest in a dialog. */
export function TwoStepRow({ show, rows }: { show: (m: string) => void; rows?: boolean }) {
  const st = useQuery(api.twoStep.mine, {}), [open, setOpen] = useState(false);
  if (!st) return null;
  const sub = st.resetDue ? `Resets ${dayTime(st.resetDue)}. Press Manage if you didn't ask for it.` : st.on && (!st.codes?.kept || !st.codes.left) ? "On, but you have no recovery codes saved. Make new ones." : st.on ? "On. After your password, WP asks for your phone too." : "Off. Ask for your phone as well as your password.", button = <Button size="sm" onClick={() => setOpen(true)}>{st.on ? "Manage" : "Set up"}</Button>;
  return (
    <>
      {rows ? <div className="r"><span className="l"><b>Two-step sign-in</b><span>{sub}</span></span><span className="v">{button}</span></div> : <ListRow lead={{ icon: "phone" }} title="Two-step sign-in" meta={sub} action={button} />}
      {open && <Modal onClose={() => setOpen(false)} label="Two-step sign-in" width={620}><div className="crm-dialog team-dialog"><DialogHeader eyebrow="Security" title="Two-step sign-in" onClose={() => setOpen(false)} /><div><Rows show={show} /></div></div></Modal>}
    </>
  );
}

/** On every side: support is resetting this login's second step. Someone with their inbox could have deleted the email. */
export function ResetNotice() {
  const st = useQuery(api.twoStep.mine, {}), stopMine = useMutation(api.twoStep.stopMine), [err, setErr] = useState(false);
  if (!st?.resetDue) return null;
  return (
    <div className="wp-notice glass ts-notice" role="alert"><Icon name="alert" size={20} />
      <span className="txt"><b>Your two-step sign-in resets {dayTime(st.resetDue)}</b><br />{err ? "That didn't go through. Try again." : "Someone asked WP support for this. If it wasn't you, stop it, then change your password."}</span>
      <Button size="sm" variant="primary" onClick={() => { setErr(false); stopMine({}).catch(() => setErr(true)); }}>This wasn't me</Button>
    </div>
  );
}

/** Owner and team: before it's required, and when they have no recovery codes left. "Not now" hides it until tomorrow. */
export function TwoStepNotice() {
  const st = useQuery(api.twoStep.mine, {});
  const today = new Date().toDateString(), [hidden, setHidden] = useState(() => { try { return localStorage.getItem("wr.twostep.later") === today; } catch { return false; } });
  // Pages open when the day comes don't hear of it (nothing in the database changes): they open again, at the door.
  const from = st && !st.on && st.required && !st.required.now ? st.required.from : null;
  useEffect(() => {
    const wait = from === null ? null : Math.max(0, from - Date.now()) + 1000 + Math.random() * 20_000;
    if (wait === null || wait > 2 ** 31 - 1) return;
    const t = window.setTimeout(() => window.location.reload(), wait);
    return () => window.clearTimeout(t);
  }, [from]);
  if (st?.resetDue) return <ResetNotice />;
  if (!st || hidden || /^\/settings\/security/.test(location.pathname)) return null;
  const soon = !!st.required && !st.on, out = st.on && st.codes?.left === 0, half = (st.on && !!st.codes && !st.codes.kept) || (!st.on && st.must && !st.codes); // half: left before the codes were made, or kept
  if (!soon && !out && !half) return null;
  const later = () => { try { localStorage.setItem("wr.twostep.later", today); } catch { /* shown again */ } setHidden(true); };
  return (
    <div className="wp-notice glass ts-notice" role="status"><Icon name="lock" size={20} />
      <span className="txt">{out || half ? <><b>{out ? "You have no recovery codes left" : "Save your recovery codes"}</b><br />Without them, a lost phone locks you out.</> : <><b>From {day(st.required!.from)}, signing in asks for your phone too</b><br />Set it up now, so you aren't stopped that day. It takes about two minutes.</>}</span>
      <Button size="sm" variant="ghost" onClick={later}>Not now</Button><Button size="sm" variant="primary" onClick={() => navigate("/settings/security")}>{out || half ? "Get codes" : "Set it up"}</Button>
    </div>
  );
}

// ---------- at sign-in ----------

// Being set up at the door: App.tsx shows only that, whatever page it began on, until it's finished. It outlives the page
// because the server opens the door (and pages change under it) before the recovery codes are shown.
let holding = false;
const holders = new Set<() => void>();
const holdSetUp = (on: boolean) => { holding = on; for (const f of holders) f(); };
export const useSettingUp = () => useSyncExternalStore((f) => { holders.add(f); return () => { holders.delete(f); }; }, () => holding);
export function SettingUp() {
  const me = useQuery(api.users.me), step = me && "step" in me ? me.step : null, over = me === null || step === "ask" || !!(me && (("ended" in me && me.ended) || me.locked)); // ask: another device of theirs finished it first
  useEffect(() => { if (over) holdSetUp(false); }, [over]);
  return over ? null : <StepPage ask={false} />;
}
/** On a link's own page, where someone would sign in or press Join: signed in already and owing the step, they're asked for it. */
export function AtDoor({ children }: { children: React.ReactNode }) {
  const me = useQuery(api.users.me), step = me && "step" in me ? me.step : null;
  return step ? <StepPage key={step} ask={step === "ask"} /> : <>{children}</>;
}

/** Signed in with a password, and a second step is due. Stays up through setting it up, until the recovery codes are kept
 *  (the server lets them in as soon as the first way is set up). */
export function StepPage({ ask }: { ask: boolean }) {
  const step = useSecondStep(), newCodes = useMutation(api.twoStep.newCodes), { signOut } = useAuthActions();
  const [setup] = useState(!ask), [codes, setCodes] = useState<string[] | null>(null), [help, setHelp] = useState(false);
  const onSignOut = () => { holdSetUp(false); void signOut(); };
  useEffect(() => { if (setup) holdSetUp(true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <CenterCard>
      <div className="stack">
        <CardLogo />
        <span className="wp-eyebrow">Two-step sign-in</span>
        <h1 className="wp-h3">{codes ? "Keep these codes." : setup ? "One more step, from now on." : "Confirm it's you."}</h1>
        {setup && !codes && <p className="wp-body">A password alone doesn't open WP any more. Set this up once, and each of your devices asks once.</p>}
        {codes ? <Codes codes={codes} onDone={() => holdSetUp(false)} />
          : !step ? <SkeletonRows n={2} label="Loading" />
            : setup ? <FirstWay email={step.email} proved={step.proved} onCancel={onSignOut} cancel="Sign out" onDone={async () => setCodes((await newCodes({})).codes)} />
              : <SecondStep step={step} onPassed={async () => undefined} onCancel={onSignOut} cancel="Sign out" />}
        {!setup && (help ? <p className="wp-small secondary">On a team? Ask the owner to reset it, on your page in Settings › Team. Own the business, or a client of one? Write to <a href={`mailto:${SUPPORT}`}>{SUPPORT}</a> from this email address. We check it's you, and the reset takes a day.</p>
          : <button type="button" className="wp-link ts-help" onClick={() => setHelp(true)}>Lost your phone and your codes?</button>)}
      </div>
    </CenterCard>
  );
}

// ---------- getting back in ----------

/** On a team member's page. */
export function MemberTwoStep({ membershipId, name, on, show }: { membershipId: Id<"memberships">; name: string; on: boolean; show: (m: string) => void }) {
  const reset = useStepUp(useMutation(api.twoStep.resetMember)), [ask, node] = useConfirm();
  const go = async () => {
    if (!(await ask({ title: `Reset ${name}'s two-step sign-in?`, body: "Only when they've lost their phone and their recovery codes, and you've spoken to them. Every device of theirs is asked again, and their next sign-in sets it up afresh.", yes: "Reset it" }))) return;
    try { await reset({ membershipId }); show(`Reset. ${name} sets it up again at their next sign-in.`); } catch (e) { show(errText(e)); }
  };
  return <><ListRow lead={{ icon: "lock" }} title="Two-step sign-in" meta={on ? "On" : "Not set up yet"} action={on ? <Button size="sm" onClick={() => void go()}>Reset</Button> : undefined} />{node}</>;
}

/** The admin's page: someone who can't get in any more, by their exact email. */
export function AdminReset({ show }: { show: (m: string) => void }) {
  const [typed, setTyped] = useState(""), [email, setEmail] = useState<string | null>(null);
  const x = useQuery(api.twoStep.adminLook, email ? { email } : "skip"), reset = useStepUp(useMutation(api.twoStep.adminReset)), stop = useMutation(api.twoStep.adminStop), [ask, node] = useConfirm();
  const run = async (f: () => Promise<unknown>, done: string) => { try { await f(); show(done); } catch (e) { show(errText(e)); } };
  const go = async () => { if (x && await ask({ title: `Reset two-step sign-in for ${x.email}?`, body: "Speak to them first, on a number you already had. It happens in 24 hours. They're emailed now, and can stop it.", yes: "Reset in 24 hours" })) await run(() => reset({ email: x.email }), "It resets in 24 hours. They've been emailed."); };
  return (
    <Card label="Someone locked out" head={<SectionHead label="Someone locked out" />}>
      <form className="ts-find" onSubmit={(e) => { e.preventDefault(); setEmail(typed.trim() || null); }}><TextField label="Their sign-in email" type="email" value={typed} onChange={(e) => setTyped(e.target.value)} /><Button type="submit" disabled={!typed.trim()}>Find</Button></form>
      {email && (x === undefined ? <SkeletonRows n={1} label="Loading" /> : x === null ? <p className="wp-small secondary team-pad">No login has that email.</p>
        : <ListRow lead={{ icon: "lock" }} title={x.name || x.email} meta={x.resetDue ? `Resets ${dayTime(x.resetDue)}, unless they stop it.` : x.app || x.passkeys ? `${[x.app && "an authenticator app", x.passkeys && `${x.passkeys} passkey${x.passkeys === 1 ? "" : "s"}`, `${x.codes} recovery codes`].filter(Boolean).join(", ")}${x.owns ? ". Owns a business." : "."}` : "Nothing set up, so nothing to reset."}
          action={x.resetDue ? <Button size="sm" onClick={() => void run(() => stop({ email: x.email }), "Stopped.")}>Stop it</Button> : x.app || x.passkeys ? <Button size="sm" onClick={() => void go()}>Reset</Button> : undefined} />)}
      {node}
    </Card>
  );
}

/** The emailed "Stop the reset" link (?keep=…), signed in or out. A button, so an email scanner opening the link does nothing. */
export function StopReset({ token }: { token: string }) {
  const stop = useMutation(api.twoStep.stopReset), [said, setSaid] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); try { setSaid((await stop({ token })).stopped ? "stopped" : "gone"); } catch (e) { setSaid(errText(e)); } finally { setBusy(false); } };
  if (said) return <SystemPage icon="lock" eyebrow="Two-step sign-in" title={said === "stopped" ? "Stopped. Nothing was reset." : said === "gone" ? "There's no reset to stop." : "That didn't work."} body={said === "stopped" ? "Someone may know your password, so choose a new one now." : said === "gone" ? "It was stopped already, or it has happened. If it wasn't you, write to WP support." : said}><Button style={{ alignSelf: "flex-start" }} onClick={() => location.assign("/")}>Go to WP</Button></SystemPage>;
  return <SystemPage icon="lock" eyebrow="Two-step sign-in" title="Stop the reset?" body="Someone asked us to reset two-step sign-in on your account. If it wasn't you, stop it."><Button variant="primary" style={{ alignSelf: "flex-start" }} loading={busy} onClick={() => void go()}>Stop the reset</Button></SystemPage>;
}
