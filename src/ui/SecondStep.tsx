// "Confirm it's you" (Dec 22): the second step, wherever it's asked: at sign-in (modules/security/TwoStep.tsx StepPage), and
// again before something risky (StepUp.tsx, and the bank's own dialog). Face ID, Touch ID or the device's passcode, an
// authenticator app's code, or a recovery code. Someone with none of them yet sets one up here, after a code sent to their
// email. The server decides whether it passed (convex/lib/secondStep.ts, twoStep.ts); this only asks.
import { useMemo, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { encode } from "uqr";
import { api } from "../../convex/_generated/api";
import { chunkSafe } from "../lib/chunkReload";
import { errSaid, errText } from "../lib/errText";
import { inIphoneApp } from "../lib/inApp";
import { canPasskey, deviceName } from "../modules/production/HandBackSetup";
import { CodeBoxes } from "../shell/SignIn";
import { Button, TextField } from "./wp";

/** What the server says when a pass ran out (convex/lib/secondStep.ts). */
export const STEP_NEEDED = "Confirm it's you first.";
export const useSecondStep = () => useQuery(api.secondStep.state, {});
type Step = NonNullable<ReturnType<typeof useSecondStep>>;
type Way = "passkey" | "app" | "recovery";
/** What this device calls it. */
const unlock = () => { const d = deviceName(); return d === "Mac" ? "Touch ID or your Mac's password" : d === "PC" ? "Windows Hello" : d === "Android phone" ? "your fingerprint or screen lock" : "Face ID or your passcode"; };
const EMAILED = { expired: "That code has run out. Send a new one.", wrong: "That isn't the code. Check the email and try again.", tooMany: "That's five wrong codes. Send a new one." };
const clock = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** One thing at a time, with what went wrong in words. */
function useRun() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await f(); } catch (e) {
      const n = (e as Error)?.name;
      setError(n === "NotAllowedError" ? "Cancelled, or it took too long. Try again." : n === "InvalidStateError" ? "This device is set up already. Use it instead." : n === "NotSupportedError" || n === "SecurityError" ? "This device can't do that here. Use another way, or open WP in Safari or Chrome." : errText(e));
    } finally { setBusy(false); }
  };
  return { busy, error, setError, run };
}

/** onPassed runs once, after the server says it passed; what it starts can throw, and says why here. */
export function SecondStep({ step, onPassed, onCancel, cancel = "Cancel" }: { step: Step; onPassed: () => Promise<unknown>; onCancel: () => void; cancel?: string }) {
  // Which one they started with stays, though passing or setting one up changes what they have.
  const [first] = useState(!step.passkey && !step.app && !step.codes);
  return first ? <FirstWay email={step.email} proved={step.proved} onDone={onPassed} onCancel={onCancel} cancel={cancel} /> : <Pass step={step} onPassed={onPassed} onCancel={onCancel} cancel={cancel} />;
}

function Pass({ step, onPassed, onCancel, cancel }: { step: Step; onPassed: () => Promise<unknown>; onCancel: () => void; cancel: string }) {
  const options = useAction(api.passkeys.stepOptions), answer = useAction(api.passkeys.step), enter = useMutation(api.twoStep.enter);
  const ways = ([["passkey", step.passkey && canPasskey()], ["app", step.app], ["recovery", step.codes]] as Array<[Way, boolean]>).filter(([, on]) => on).map(([w]) => w);
  const [way, setWay] = useState<Way | undefined>(() => (inIphoneApp() && step.app ? "app" : ways[0])), [code, setCode] = useState("");
  const { busy, error, setError, run } = useRun();
  const go = () => run(async () => {
    if (way === "passkey") {
      const { startAuthentication } = await chunkSafe(import("@simplewebauthn/browser"));
      const r = await answer({ origin: location.origin, response: await startAuthentication({ optionsJSON: await options({ origin: location.origin }) }) });
      if (!r.ok) throw new Error("That didn't check out. Try again.");
    } else {
      const r = await enter({ code });
      if (!r.ok) {
        setCode("");
        throw new Error("lost" in r ? `WP can't check that any more, and it isn't your doing.${step.passkey ? " Use your passkey, then set this up again." : " Write to support@wranglerproductions.com to get back in."}` : "until" in r ? `That's too many wrong codes. Wait until ${clock(r.until)}, then try again.${step.passkey ? " Your passkey still works." : ""}` : "form" in r ? "A recovery code is 12 letters and numbers, like ABCD-EFGH-JKMN." : way === "app" ? `That isn't the code showing now. Wait for the next one and try again. ${left(r.left)}` : `That isn't one of your unused codes. ${left(r.left)}`);
      }
    }
    await onPassed();
  });
  if (!way) return <><p className="wp-small">You set up a passkey, and this browser can't use one. Open WP in Safari or Chrome on the device you set it up on.</p><div className="dfoot"><Button onClick={onCancel}>{cancel}</Button></div></>;
  const LABEL: Record<Way, string> = { passkey: "Use a passkey", app: "Use my authenticator app", recovery: "Use a recovery code" };
  return (
    <form className="second-step" onSubmit={(e) => { e.preventDefault(); if (!busy) void go(); }}>
      <p className="wp-small">{way === "passkey" ? `Use ${unlock()}.` : way === "app" ? "Enter the 6-digit code your authenticator app shows for WP." : "Enter one of the recovery codes you saved. Each works once."}</p>
      {way === "app" && <CodeBoxes key="app" value={code} onChange={setCode} />}
      {way === "recovery" && <TextField label="Recovery code" autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} placeholder="ABCD-EFGH-JKMN" value={code} onChange={(e) => setCode(e.target.value)} />}
      {error && <p className="error" role="alert">{error}</p>}
      {ways.length > 1 && <div className="ways">{ways.filter((w) => w !== way).map((w) => <button key={w} type="button" className="wp-link" disabled={busy} onClick={() => { setWay(w); setCode(""); setError(null); }}>{LABEL[w]}</button>)}</div>}
      <div className="dfoot"><Button variant="ghost" onClick={onCancel}>{cancel}</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={way === "app" ? code.length !== 6 : way === "recovery" ? code.replace(/[^A-Za-z0-9]/g, "").length !== 12 : false}>Confirm it's me</Button></div>
    </form>
  );
}
const left = (n: number) => `${n} ${n === 1 ? "try" : "tries"} left.`;

/** The very first way to pass: a code to their email shows it's them, then this device or an authenticator app is set up. */
export function FirstWay({ email, proved: was, onDone, onCancel, cancel = "Cancel" }: { email: string; proved: boolean; onDone: () => Promise<unknown>; onCancel: () => void; cancel?: string }) {
  const send = useMutation(api.secondStep.sendCode), check = useMutation(api.secondStep.checkCode);
  const [sent, setSent] = useState(false), [proved, setProved] = useState(was), [app, setApp] = useState(!canPasskey() || inIphoneApp()), [code, setCode] = useState("");
  const { busy, error, setError, run } = useRun();
  const add = useAddPasskey(), added = useRef(false); // added: what comes after it failed, so pressing again doesn't add it twice
  const mail = () => run(async () => { await send({}); setSent(true); setCode(""); });
  const enter = () => run(async () => { const r = await check({ code }); if ("ok" in r) { setProved(true); setSent(false); } else { setCode(""); setError(EMAILED[r.error]); if (r.error !== "wrong") setSent(false); } });
  // Ten minutes after the emailed code, it's no proof any more: start again from there.
  const guard = async <R,>(f: () => Promise<R>) => {
    try { return await f(); } catch (e) {
      if (!errSaid(e).includes(STEP_NEEDED)) throw e;
      const why = "That took over ten minutes, so we need to check it's you again.";
      setProved(false); setSent(false); setError(why); // here: the authenticator's own page is gone by now
      throw new Error(why);
    }
  };
  if (proved && app) return <AppSetUp guard={guard} onDone={onDone} onCancel={onCancel} cancel={cancel} other={canPasskey() && !inIphoneApp() ? { label: `Use ${unlock()} instead`, go: () => setApp(false) } : undefined} />;
  return (
    <form className="second-step" onSubmit={(e) => { e.preventDefault(); if (busy) return; void (proved ? run(() => guard(async () => { if (!added.current) { await add(); added.current = true; } await onDone(); })) : sent ? enter() : mail()); }}>
      <p className="wp-small">{proved ? `Now set up ${unlock()} on this ${deviceName()}. Next time, that's all you'll need.` : sent ? `Enter the 6-digit code we sent to ${email}.` : `First we'll email a code to ${email}, to be sure it's you. Then you choose how to confirm it's you from now on.`}</p>
      {sent && !proved && <CodeBoxes value={code} onChange={setCode} />}
      {error && <p className="error" role="alert">{error}</p>}
      {proved ? <div className="ways"><button type="button" className="wp-link" disabled={busy} onClick={() => { setApp(true); setError(null); }}>Use an authenticator app instead</button></div>
        : sent ? <div className="ways"><button type="button" className="wp-link" disabled={busy} onClick={() => void mail()}>Send another code</button></div> : null}
      <div className="dfoot"><Button variant="ghost" onClick={onCancel}>{cancel}</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={sent && !proved && code.length !== 6}>{proved ? "Set it up" : sent ? "Continue" : "Email me a code"}</Button></div>
    </form>
  );
}

/** Sets up this device's Face ID, Touch ID or passcode. The caller has just confirmed who they are. */
export function useAddPasskey() {
  const options = useAction(api.passkeys.registerOptions), register = useAction(api.passkeys.register);
  return async () => {
    const { startRegistration } = await chunkSafe(import("@simplewebauthn/browser"));
    await register({ origin: location.origin, response: await startRegistration({ optionsJSON: await options({ origin: location.origin, step: true }) }), device: deviceName() });
  };
}

/** An authenticator app: a square to scan (or the key to type), then the first code it shows. */
export function AppSetUp({ onDone, onCancel, cancel = "Cancel", other, guard }: { guard: <R>(f: () => Promise<R>) => Promise<R>; onDone: () => Promise<unknown>; onCancel: () => void; cancel?: string; other?: { label: string; go: () => void } }) {
  const start = useMutation(api.twoStep.startApp), confirm = useMutation(api.twoStep.confirmApp);
  const [made, setMade] = useState<{ key: string; link: string } | null>(null), [code, setCode] = useState(""), [copied, setCopied] = useState(false);
  const { busy, error, run } = useRun();
  const added = useRef(false);
  const go = () => run(() => guard(async () => {
    if (added.current) { await onDone(); return; }
    if (!made) { setMade(await start({})); return; }
    const r = await confirm({ code });
    if ("ok" in r) { added.current = true; await onDone(); return; }
    setCode("");
    if (r.error === "expired") setMade(null);
    throw new Error(r.error === "expired" ? "That took over 15 minutes, so the square is no use now. Start again." : "That isn't the code showing now. Check that the app says WP, wait for the next code and try again.");
  }));
  return (
    <form className="second-step" onSubmit={(e) => { e.preventDefault(); if (!busy) void go(); }}>
      {!made ? <p className="wp-small">An authenticator app shows a new 6-digit code every 30 seconds. Apple's Passwords app, Google Authenticator and 1Password all do. Have yours ready.</p> : <>
        <p className="wp-small">Scan this with your authenticator app, then enter the code it shows.{/iPhone|iPad|phone/.test(deviceName()) && <> Is the app on this {deviceName()}? <a className="wp-link" href={made.link}>Open it there</a>.</>}</p>
        <Square text={made.link} />
        <p className="wp-small secondary ts-key">Can't scan it? Type this key: <code>{made.key.replace(/(.{4})(?=.)/g, "$1 ")}</code> <button type="button" className="wp-link" onClick={() => void navigator.clipboard?.writeText(made.key).then(() => setCopied(true), () => undefined)}>{copied ? "Copied" : "Copy"}</button></p>
        <CodeBoxes value={code} onChange={setCode} /></>}
      {error && <p className="error" role="alert">{error}</p>}
      {other && !made && <div className="ways"><button type="button" className="wp-link" disabled={busy} onClick={other.go}>{other.label}</button></div>}
      <div className="dfoot"><Button variant="ghost" onClick={onCancel}>{cancel}</Button><Button type="submit" variant="primary" loading={busy} disabled={!!made && code.length !== 6}>{made ? "Continue" : "Show me the square"}</Button></div>
    </form>
  );
}
/** Dark on white in both looks: some cameras can't read it the other way round. */
function Square({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const q = encode(text, { ecc: "M", border: 3 });
    return { size: q.size, path: q.data.flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : ""))).join("") };
  }, [text]);
  return <svg className="square" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label="A square for your authenticator app to scan"><rect width={size} height={size} fill="#fff" /><path d={path} fill="#000" /></svg>;
}
