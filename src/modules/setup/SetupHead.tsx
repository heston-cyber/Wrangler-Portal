// What every setup page shares since Dec 23 (Figma 1379:176663): the same count as the tracker at the top right, with one
// segment for each step, and Skip for a step that's optional.
import { useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { countText, isOver, useTrackBiz, useWalked, type Track } from "../../lib/setupTrack";

/** "5 of 12 done · Connect your tools". Once everything is done (or in a demo copy) there's no count, only the name. */
export function SetupHead({ t, label, vendor }: { t: Track | null | undefined; label: string; vendor?: boolean }) {
  useWalked(t, vendor);
  return (
    <>
      <span className="ob-prog" style={{ gridTemplateColumns: `repeat(${t?.total ?? 1}, 1fr)` }} role={t ? "progressbar" : undefined} aria-label={t ? "Setup" : undefined}
        aria-valuemin={t ? 0 : undefined} aria-valuemax={t?.total} aria-valuenow={t?.done}>{t && Array.from({ length: t.total }, (_, k) => <i key={k} className={k < t.done ? "on" : ""} />)}</span>
      <span className="wp-small secondary">{t ? `${countText(t)} · ${label}` : label}</span>
    </>
  );
}

/** "Skip" for one step: it counts as finished, and can still be done later. Nothing once it's done, or when it's needed. */
export function SkipStep({ t, k, vendor, onSkip }: { t: Track | null | undefined; k: string; vendor?: boolean; onSkip?: () => void }) {
  const which = useTrackBiz(!!vendor), skip = useMutation(api.setupTrack.skip);
  const s = t?.steps.find((x) => x.key === k);
  if (!s?.canSkip || isOver(s) || which === "skip") return null;
  return <button type="button" className="linkbtn ob-skip" aria-label={`Skip: ${s.title}`} onClick={() => void skip({ ...which, key: k }).then(onSkip, () => undefined)}>Skip</button>;
}
