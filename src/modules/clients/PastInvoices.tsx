// Dec 9 (Heston, approved 13:56): invoices the portal never made (an older Stripe account, a check before the portal),
// recorded on the client's page so Billed and Paid are complete. A record only: never in Stripe, never sent, never shown
// to the client. Seen and changed by the owner and team members with Payments.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { Id } from "../../../convex/_generated/dataModel";
import { api } from "../../../convex/_generated/api";
import { Button, Card, SectionHead, Segmented, TextField } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Modal } from "../../ui/kit";
import { errText } from "../../lib/errText";
import { MoneyInput, dateLong, money } from "../payments/common";

type Method = "check" | "cash" | "bank" | "card" | "other";
type Row = NonNullable<ReturnType<typeof useQuery<typeof api.pastInvoices.list>>>[number];
type Form = { id?: Id<"pastInvoices">; number: string; title: string; issuedOn: string; totalCents: number; paid: "full" | "part" | "none"; paidCents: number; paidOn: string; method: Method; projectId: string; note: string };
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });

export function PastInvoicesCard({ clientId, name, projects, show }: { clientId: Id<"clients">; name: string; projects: Array<{ _id: string; label: string }>; show: (m: string) => void }) {
  const rows = useQuery(api.pastInvoices.list, { clientId });
  const save = useMutation(api.pastInvoices.save);
  const remove = useMutation(api.pastInvoices.remove);
  const [f, setF] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<Row | null>(null);
  if (rows === undefined) return null;
  const blank = (): Form => ({ number: "", title: "", issuedOn: today(), totalCents: 0, paid: "full", paidCents: 0, paidOn: today(), method: "check", projectId: "", note: "" });
  const edit = (r: Row): Form => ({ id: r._id, number: r.number ?? "", title: r.title, issuedOn: r.issuedOn, totalCents: r.totalCents, paid: r.paidCents >= r.totalCents ? "full" : r.paidCents > 0 ? "part" : "none", paidCents: r.paidCents, paidOn: r.paidOn ?? today(), method: (r.method ?? "check") as Method, projectId: r.projectId ?? "", note: r.note ?? "" });
  const go = async () => {
    if (!f) return;
    setBusy(true);
    try {
      const paidCents = f.paid === "full" ? f.totalCents : f.paid === "part" ? f.paidCents : 0;
      await save({ ...(f.id ? { id: f.id } : {}), clientId, projectId: (f.projectId || null) as Id<"projects"> | null, number: f.number || null, title: f.title, issuedOn: f.issuedOn, totalCents: f.totalCents,
        paidCents, paidOn: paidCents > 0 ? f.paidOn : null, method: paidCents > 0 ? f.method : null, note: f.note || null });
      setF(null); show(f.id ? "Saved." : "Recorded.");
    } catch (e) { show(errText(e)); }
    setBusy(false);
  };
  return (
    <>
      <Card label="Invoices from outside the portal" head={<SectionHead label="Invoices from outside the portal" count={rows.length} action={<Button size="sm" variant="ghost" icon="plus" onClick={() => setF(blank())}>Record one</Button>} />}>
        {rows.length === 0
          ? <p className="secondary" style={{ margin: 0, padding: "0 20px 18px" }}>An invoice made somewhere else (an older Stripe account, a check before the portal) can be recorded here, so {name}'s Billed and Paid are complete. It's a record only: nothing is sent and {name} never sees it.</p>
          : <ul className="past-inv">
            {rows.map((r) => (
              <li key={r._id}>
                <span className="what"><b>{r.number ?? r.title}</b><small>{[r.number ? r.title : null, r.project, `invoiced ${dateLong(r.issuedOn)}`].filter(Boolean).join(" · ")}</small></span>
                <span className="amt"><b>{money(r.totalCents)}</b><small>{r.paidCents >= r.totalCents ? `Paid ${r.paidOn ? dateLong(r.paidOn) : ""}${r.methodLabel ? ` · ${r.methodLabel.toLowerCase()}` : ""}` : r.paidCents > 0 ? `${money(r.paidCents)} paid · ${money(r.totalCents - r.paidCents)} left` : "Not paid"}</small></span>
                <span className="acts"><button type="button" className="icon-btn" onClick={() => setF(edit(r))} aria-label={`Change ${r.number ?? r.title}`}><Icon name="edit" size={16} /></button><button type="button" className="icon-btn" onClick={() => setRemoving(r)} aria-label={`Remove ${r.number ?? r.title}`}><Icon name="close" size={16} /></button></span>
              </li>
            ))}
          </ul>}
      </Card>
      {f && (
        <Modal onClose={() => setF(null)} label="Record an invoice" width={560}>
          <div style={{ display: "grid", gap: 16 }}>
            <div className="dhead">
              <div style={{ display: "grid", gap: 6 }}>
                <span className="eyebrow">{name}</span>
                <h2 className="headline">{f.id ? "Change this record" : "Record an invoice from outside the portal"}</h2>
                <p className="secondary" style={{ margin: 0 }}>A record only. Nothing is made in Stripe, nothing is sent, and {name} never sees it. It counts in their Billed and Paid and in Reports on the day it was paid.</p>
              </div>
              <button type="button" className="icon-btn" onClick={() => setF(null)} aria-label="Close"><Icon name="close" size={18} /></button>
            </div>
            <div className="row2">
              <TextField label="Invoice number (if it had one)" value={f.number} maxLength={40} placeholder="LIABRZ8F-0006" onChange={(e) => setF({ ...f, number: e.target.value })} />
              <TextField label="What it was for" value={f.title} maxLength={120} placeholder="Payment 2 · promo video" onChange={(e) => setF({ ...f, title: e.target.value })} />
            </div>
            <div className="row2">
              <TextField label="Day it was invoiced" type="date" value={f.issuedOn} max={today()} onChange={(e) => setF({ ...f, issuedOn: e.target.value })} />
              <div className="wp-field"><span className="wp-field-label">Total</span><MoneyInput label="Total" value={f.totalCents} onChange={(c) => setF({ ...f, totalCents: c })} /></div>
            </div>
            <div className="wp-field"><span className="wp-field-label">Paid</span>
              <Segmented label="Paid" value={f.paid} onChange={(k) => setF({ ...f, paid: k })} items={[{ key: "full", label: "In full" }, { key: "part", label: "Part" }, { key: "none", label: "Not paid" }]} />
            </div>
            {f.paid !== "none" && <>
              <div className="row2">
                {f.paid === "part" && <div className="wp-field"><span className="wp-field-label">Amount paid</span><MoneyInput label="Amount paid" value={f.paidCents} onChange={(c) => setF({ ...f, paidCents: c })} /></div>}
                <TextField label="Day it was paid" type="date" value={f.paidOn} max={today()} onChange={(e) => setF({ ...f, paidOn: e.target.value })} />
              </div>
              <div className="wp-field"><span className="wp-field-label">How it was paid</span>
                <Segmented label="How it was paid" value={f.method} onChange={(k) => setF({ ...f, method: k })} items={[{ key: "check", label: "Check" }, { key: "cash", label: "Cash" }, { key: "bank", label: "Bank transfer" }, { key: "card", label: "Card" }, { key: "other", label: "Other" }]} />
              </div>
            </>}
            <div className="row2">
              <label className="wp-field"><span className="wp-field-label">Project (optional)</span>
                <select className="input" value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>
                  <option value="">No project</option>
                  {projects.map((p) => <option key={p._id} value={p._id}>{p.label}</option>)}
                </select></label>
              <TextField label="Note (only you see it)" value={f.note} maxLength={300} onChange={(e) => setF({ ...f, note: e.target.value })} />
            </div>
            <div className="dfoot">
              <Button variant="ghost" onClick={() => setF(null)}>Cancel</Button>
              <Button variant="primary" loading={busy} disabled={!f.title.trim() || f.totalCents <= 0} onClick={() => void go()}>{f.id ? "Save" : "Record it"}</Button>
            </div>
          </div>
        </Modal>
      )}
      {removing && (
        <Modal onClose={() => setRemoving(null)} label="Remove record" width={480}>
          <div style={{ display: "grid", gap: 16 }}>
            <div className="dhead">
              <div style={{ display: "grid", gap: 6 }}>
                <h2 className="headline">Remove this record?</h2>
                <p className="secondary" style={{ margin: 0 }}>{removing.number ?? removing.title} ({money(removing.totalCents)}) comes off {name}'s totals and Reports. Nothing in Stripe changes.</p>
              </div>
              <button type="button" className="icon-btn" onClick={() => setRemoving(null)} aria-label="Close"><Icon name="close" size={18} /></button>
            </div>
            <div className="dfoot">
              <Button variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button>
              <Button variant="primary" loading={busy} onClick={async () => { setBusy(true); try { await remove({ id: removing._id as string }); setRemoving(null); show("Removed."); } catch (e) { show(errText(e)); } setBusy(false); }}>Remove</Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
