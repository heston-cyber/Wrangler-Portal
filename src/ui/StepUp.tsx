// Asks for the second step again when the server says it's needed (convex/lib/twoStep.ts freshStep), then carries on with
// what was pressed. One host for the whole site (App.tsx); a page wraps the call: `const save = useStepUp(useMutation(…))`.
import { useCallback, useEffect, useRef, useState } from "react";
import { errSaid } from "../lib/errText";
import { SecondStep, useSecondStep } from "./SecondStep";
import { Modal } from "./kit";
import { DialogHeader, SkeletonRows } from "./wp";

const NEEDED = "Confirm it's you first."; // convex/lib/secondStep.ts STEP_NEEDED
type Ask = { done: (ok: boolean) => void };
let host: ((a: Ask) => void) | null = null;

/** Asks now, whatever the server would say. False: they closed it. */
export const askStep = () => new Promise<boolean>((done) => (host ? host({ done }) : done(false)));
export async function stepUp<R>(run: () => Promise<R>): Promise<R> {
  try { return await run(); } catch (e) { if (!errSaid(e).includes(NEEDED)) throw e; }
  if (!(await askStep())) throw new Error("Nothing was changed. This one needs you to confirm it's you.");
  return await run();
}
export function useStepUp<A extends unknown[], R>(f: (...a: A) => Promise<R>): (...a: A) => Promise<R> {
  const last = useRef(f);
  last.current = f;
  return useCallback((...a: A) => stepUp(() => last.current(...a)), []);
}

export function StepUpHost() {
  const [ask, setAsk] = useState<Ask | null>(null);
  useEffect(() => { host = (a) => setAsk((was) => { was?.done(false); return a; }); return () => { host = null; }; }, []);
  if (!ask) return null;
  const end = (ok: boolean) => { setAsk(null); ask.done(ok); };
  return <Modal onClose={() => end(false)} label="Confirm it's you" width={480}><Asked end={end} /></Modal>;
}
function Asked({ end }: { end: (ok: boolean) => void }) {
  const step = useSecondStep();
  return (
    <div className="crm-dialog team-dialog">
      <DialogHeader eyebrow="Security" title="Confirm it's you" body="This one matters, so we check again." onClose={() => end(false)} />
      {step ? <SecondStep step={step} onPassed={async () => end(true)} onCancel={() => end(false)} /> : <SkeletonRows n={2} label="Loading" />}
    </div>
  );
}
