// MT5 step 2 (Heston, Dec 23): the plan a business is on, set by the platform admin. No frame of its own: the kit's
// dialog, like Pause. Nothing is charged and nobody is emailed; a business that isn't on a plan has no limits.
import { useState } from "react";
import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { Button, Field, Segmented, TextField } from "../../ui/wp";
import { Modal } from "../../ui/kit";
import { errLine } from "../../ui/hold";

export type PlanInfo = FunctionReturnType<typeof api.platform.plans>[string];
type Pick = "none" | "freelancer" | "multi" | "agency";
const seats = (n: number) => `${n} ${n === 1 ? "seat" : "seats"}`;
const price = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0 })} a month`;

/** "Multi-user plan · 2 of 3 seats used (1 still invited)" */
export const planLine = ({ plan, used, waiting }: PlanInfo) => {
  const inv = waiting ? ` (${waiting} still invited)` : "";
  return plan ? `${plan.name} plan · ${used} of ${seats(plan.seats)} used${inv}` : `No plan, no limits · ${used} ${used === 1 ? "person" : "people"}${inv}`;
};
const SAYS: Record<Exclude<Pick, "agency">, string> = {
  none: "No limits, as before.",
  freelancer: "1 person. 1 mobile app, 1 desktop app and 1 browser. $39 a month.",
  multi: "Up to 3 people. 1 mobile app, 1 desktop app and 1 browser each. $99 a month.",
};

export function PlanDialog({ business, info, onClose, show }: { business: { _id: string; name: string }; info: PlanInfo; onClose: () => void; show: (m: string) => void }) {
  const save = useMutation(api.platform.setPlan), was = info.plan, agreed = was?.kind === "agency" ? was : null;
  const [kind, setKind] = useState<Pick>(was?.kind ?? "none");
  const [n, setN] = useState({ seats: String(agreed?.seats ?? Math.max(5, info.used)), mobile: String(agreed?.mobile ?? 1), desktop: String(agreed?.desktop ?? 1), web: String(agreed?.web ?? 1), dollars: agreed?.cents != null ? String(agreed.cents / 100) : "" });
  const [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const box = (k: keyof typeof n, label: string, hint?: string) => <TextField label={label} hint={hint} inputMode={k === "dollars" ? "decimal" : "numeric"} value={n[k]} onChange={(e) => setN({ ...n, [k]: e.target.value })} required={k !== "dollars"} />;
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const dollars = n.dollars.replace(/[$,\s]/g, "");
      if (kind === "agency" && dollars && !/^\d+(\.\d{1,2})?$/.test(dollars)) throw new Error("Type a price a month, like 249, or leave it empty.");
      const num = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s) : 0); // (0 is refused with what's allowed)
      await save({ businessId: business._id, plan: kind === "none" ? null : kind === "agency"
        ? { kind, seats: num(n.seats), mobile: num(n.mobile), desktop: num(n.desktop), web: num(n.web), ...(dollars ? { cents: Math.round(Number(dollars) * 100) } : {}) } : { kind } });
      show(kind === "none" ? `${business.name} isn't on a plan now. It has no limits.` : `Plan saved for ${business.name}.`); onClose();
    } catch (e) { setErr(errLine(e)); } finally { setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label={`Plan for ${business.name}`} width={560}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div className="dhead"><div><h2 className="headline">{`Plan for ${business.name}.`}</h2>
          <p className="caption">The owner, each team member and each open team invite take a seat. Clients and vendors don't. Nobody is charged or told, and the device numbers aren't counted yet.</p></div></div>
        <Field label="Plan" className="pa-seg">{() => <Segmented label="Plan" value={kind} onChange={(k) => { setKind(k); setErr(null); }} items={[{ key: "none", label: "No plan" }, { key: "freelancer", label: "Freelancer" }, { key: "multi", label: "Multi-user" }, { key: "agency", label: "Agency" }]} />}</Field>
        {kind !== "agency" ? <p className="wp-small">{SAYS[kind]}</p> : <>
          <div className="pa-plan">{box("seats", "Seats")}{box("dollars", "Price a month", agreed?.cents != null ? `Now ${price(agreed.cents)}` : "Optional, in dollars")}</div>
          <div className="pa-plan three">{box("mobile", "Mobile apps each")}{box("desktop", "Desktop apps each")}{box("web", "Browsers each")}</div>
        </>}
        <p className="wp-small secondary">{planLine(info)}</p>
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button type="submit" variant="primary" loading={busy}>Save</Button></div>
      </form>
    </Modal>
  );
}
