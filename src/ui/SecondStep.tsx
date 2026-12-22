// "Confirm it's you" (Dec 22): the second step before something sensitive, inside that thing's own dialog. Face ID, Touch ID
// or the device's passcode. The first time on a device, a code sent to their email shows it's them, then the device is set up.
// The server decides whether it passed (convex/lib/secondStep.ts); this only asks.
import { useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { chunkSafe } from "../lib/chunkReload";
import { errText } from "../lib/errText";
import { canPasskey, deviceName } from "../modules/production/HandBackSetup";
import { CodeBoxes } from "../shell/SignIn";
import { Button } from "./wp";

/** What the server says when a pass ran out (convex/lib/secondStep.ts). */
export const STEP_NEEDED = "Confirm it's you first.";
export const useSecondStep = () => useQuery(api.secondStep.state, {});
type Step = NonNullable<ReturnType<typeof useSecondStep>>;
/** What this device calls it. */
const unlock = () => { const d = deviceName(); return d === "Mac" ? "Touch ID or your Mac's password" : d === "PC" ? "Windows Hello" : d === "Android phone" ? "your fingerprint or screen lock" : "Face ID or your passcode"; };
const CODE = { expired: "That code has run out. Send a new one.", wrong: "That isn't the code. Check the email and try again.", tooMany: "That's five wrong codes. Send a new one." };

/** onPassed runs once, after the server says it passed; what it starts can throw, and says why here. */
export function SecondStep({ step, onPassed, onCancel }: { step: Step; onPassed: () => Promise<unknown>; onCancel: () => void }) {
  const send = useMutation(api.secondStep.sendCode), check = useMutation(api.secondStep.checkCode);
  const options = useAction(api.passkeys.stepOptions), answer = useAction(api.passkeys.step), regOptions = useAction(api.passkeys.registerOptions), register = useAction(api.passkeys.register);
  const [setup, setSetup] = useState(!step.passkey), [sent, setSent] = useState(false), [proved, setProved] = useState(step.proved), [code, setCode] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [note, setNote] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true); setError(null); setNote(null);
    try { await f(); } catch (e) {
      const n = (e as Error)?.name;
      setError(n === "NotAllowedError" ? "Cancelled, or it took too long. Try again." : n === "InvalidStateError" ? "This device is set up already. Use it instead." : n === "NotSupportedError" || n === "SecurityError" ? "This device can't do that here. Open WP in Safari or Chrome and try again." : errText(e));
      if (n === "InvalidStateError") setSetup(false);
    } finally { setBusy(false); }
  };
  const use = () => run(async () => {
    const { startAuthentication } = await chunkSafe(import("@simplewebauthn/browser"));
    const r = await answer({ origin: location.origin, response: await startAuthentication({ optionsJSON: await options({ origin: location.origin }) }) });
    if (!r.ok) throw new Error("That didn't check out. Try again.");
    await onPassed();
  });
  const add = () => run(async () => {
    const { startRegistration } = await chunkSafe(import("@simplewebauthn/browser"));
    await register({ origin: location.origin, response: await startRegistration({ optionsJSON: await regOptions({ origin: location.origin }) }), device: deviceName() });
    await onPassed();
  });
  const mail = () => run(async () => { await send({}); setSent(true); setCode(""); setNote(`We sent a code to ${step.email}.`); });
  const enter = () => run(async () => { const r = await check({ code }); if ("ok" in r) { setProved(true); setSent(false); } else { setCode(""); setError(CODE[r.error]); if (r.error !== "wrong") setSent(false); } });
  if (!canPasskey()) return <><p className="wp-small">Confirming it's you needs a browser with Face ID, Touch ID or a passcode. Open WP in Safari or Chrome on your phone or computer.</p><div className="dfoot"><Button onClick={onCancel}>Close</Button></div></>;
  const words = !setup ? `Use ${unlock()}.` : proved ? `Now set up ${unlock()} on this ${deviceName()}. Next time, that's all you'll need.` : sent ? "Enter the 6-digit code from the email." : `This is the first time on this ${deviceName()}. We'll email a code to ${step.email}, then you set up ${unlock()}.`;
  return (
    <form className="second-step" onSubmit={(e) => { e.preventDefault(); if (busy) return; void (!setup ? use() : proved ? add() : sent ? enter() : mail()); }}>
      <p className="wp-small">{words}</p>
      {setup && !proved && sent && <CodeBoxes value={code} onChange={setCode} />}
      {note && <p className="wp-small secondary" role="status">{note}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {!setup ? <button type="button" className="wp-link" disabled={busy} onClick={() => { setSetup(true); setError(null); }}>Set up this {deviceName()} instead</button>
        : sent && !proved ? <button type="button" className="wp-link" disabled={busy} onClick={() => void mail()}>Send another code</button>
          : step.passkey && !proved ? <button type="button" className="wp-link" disabled={busy} onClick={() => { setSetup(false); setError(null); }}>Use one I've set up</button> : null}
      <div className="dfoot"><Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={setup && !proved && sent && code.length !== 6}>{!setup ? "Confirm it's me" : proved ? "Set it up" : sent ? "Continue" : "Email me a code"}</Button></div>
    </form>
  );
}
