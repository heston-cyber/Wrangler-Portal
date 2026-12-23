// MT4 step 3 (Heston, Dec 22; frames 854:10978 and 854:11137, wording D89): the people who asked for an invite on the
// product site or in the demo. Nothing is sent until Invite is pressed; Decline tells nobody (MT4-D3).
// Step 4: who may make a business, only the invited or anyone. Opening it takes typing OPEN.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { Modal } from "../../ui/kit";
import { errLine } from "../../ui/hold";
import { Avatar, Button, EmptyState, SkeletonRows, StatusChip, TextField } from "../../ui/wp";

export type Request = FunctionReturnType<typeof api.platform.requests>["rows"][number];
export const day = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
/** Only a web address opens; whatever else someone typed stays words. */
const webAddress = (s: string) => { try { const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`); return u.hostname.includes(".") ? u.href : null; } catch { return null; } };

export function RequestsTab({ show, onInvite, onPlan }: { show: (m: string) => void; onInvite: (r: Request) => void; onPlan: (businessId: string, name: string) => void }) {
  const data = useQuery(api.platform.requests, {});
  const answer = useMutation(api.platform.answerRequest);
  const asks = useQuery(api.wpBilling.asks, {}), close = useMutation(api.wpBilling.closeAsk);
  if (!data) return <section className="wp-card glass pa-list" aria-label="Requests"><SkeletonRows n={3} /></section>;
  return (
    <>
      {!!asks?.length && <section className="wp-card glass pa-list" aria-label="Agency requests">
        {/* MT5 step 4: owners who asked about the Agency plan. Setting it (Businesses › Plan) answers one. */}
        {asks.map((x) => (
          <div key={x._id} className="pa-req">
            <Avatar name={x.business} two />
            <div className="who">
              <b>{x.business}{x.status === "new" && <StatusChip tone="warning">Agency plan</StatusChip>}</b>
              <span className="wp-small secondary">{`${x.people} ${x.people === 1 ? "person" : "people"} · ${x.email} · ${day(x.at)}`}</span>
              {x.about && <p className="wp-small">“{x.about}”</p>}
            </div>
            <div className="acts">{x.status === "new" ? <><Button size="sm" variant="primary" onClick={() => onPlan(x.businessId, x.business)}>Set the plan</Button>
              <Button size="sm" variant="ghost" onClick={() => void close({ askId: x._id }).then(() => show("Closed. They aren't told."), (e) => show(errLine(e)))}>Close</Button></> : <StatusChip tone="neutral">Answered</StatusChip>}</div>
          </div>
        ))}
      </section>}
      <section className="wp-card glass pa-list" aria-label="Requests">
        {!data.rows.length ? <EmptyState icon="mail" title="No requests yet" body="When someone asks for an invite on the website, it shows up here and an email comes to you." />
          : data.rows.map((r) => {
            const site = r.website ? webAddress(r.website) : null;
            return (
              <div key={r._id} className="pa-req">
                <Avatar name={r.name} two />
                <div className="who">
                  <b>{r.name}{r.status === "new" && <StatusChip tone="warning">New</StatusChip>}</b>
                  <span className="wp-small secondary">{[r.business, r.email, r.does].filter(Boolean).join(" · ")}{r.website && <> · {site ? <a href={site} target="_blank" rel="noreferrer noopener">{r.website}</a> : r.website}</>} · {day(r.at)}{r.from === "demo" ? " · from the demo" : ""}</span>
                  {r.about && <p className="wp-small">“{r.about}”</p>}
                </div>
                <div className="acts">
                  {r.status === "new" ? <>
                    <Button size="sm" variant="primary" onClick={() => onInvite(r)}>Invite</Button>
                    <Button size="sm" variant="ghost" onClick={() => void answer({ requestId: r._id }).then(() => show("Declined. They aren't told."), (e) => show(errLine(e)))}>Decline</Button>
                  </> : <>
                    <StatusChip tone={r.joined ? "success" : "neutral"}>{r.joined ? "Joined" : r.status === "invited" ? "Invited" : "Declined"}</StatusChip>
                    {r.status === "declined" && <button type="button" className="linkbtn wp-small" onClick={() => onInvite(r)}>Invite after all</button>}
                  </>}
                </div>
              </div>
            );
          })}
      </section>
      <WhoCanSignUp show={show} />
    </>
  );
}

function WhoCanSignUp({ show }: { show: (m: string) => void }) {
  const s = useQuery(api.platform.signupState, {});
  const set = useMutation(api.platform.setSignup);
  const [asking, setAsking] = useState(false);
  if (!s) return null;
  const close = () => void set({ open: false }).then(() => show("Invite only. Nobody new can make an account by themselves."), (e) => show(errLine(e)));
  return (
    <>
      <h2 className="md-label" id="su-who">Who can start a business</h2>
      <div className="md-modes" role="radiogroup" aria-labelledby="su-who">
        <label className={`md-mode${!s.open ? " on" : ""}`}><input type="radio" name="su-mode" checked={!s.open} onChange={close} /><span><b>Invite only</b><span className="wp-small secondary">Only the people you invite.</span></span></label>
        <label className={`md-mode${s.open ? " on" : ""}`}><input type="radio" name="su-mode" checked={s.open} disabled={!s.open && !!s.blocked} onChange={() => setAsking(true)} /><span><b>Open to everyone</b><span className="wp-small secondary">{!s.open && s.blocked ? s.blocked : "Anyone can make an account and set up a business, with starting limits until you lift them."}</span></span></label>
      </div>
      {asking && <OpenIt onClose={() => setAsking(false)} show={show} />}
    </>
  );
}

function OpenIt({ onClose, show }: { onClose: () => void; show: (m: string) => void }) {
  const set = useMutation(api.platform.setSignup);
  const [typed, setTyped] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setErr(null);
    try { await set({ open: true, typed }); show("Open. Anyone can make an account."); onClose(); } catch (e) { setErr(errLine(e)); } finally { setBusy(false); }
  };
  return (
    <Modal onClose={onClose} label="Open sign-up to everyone?" width={480}>
      <form className="crm-dialog" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <div className="dhead"><div><h2 className="headline">Open sign-up to everyone?</h2><p className="caption">Anyone can make an account and set up a business without asking you. You can close it again here at any time; businesses made while it was open stay.</p></div></div>
        <TextField label="Type OPEN to go on" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus autoComplete="off" />
        {err && <p className="error" role="alert">{err}</p>}
        <div className="dfoot"><button type="button" className="btn ghost" onClick={onClose}>Cancel</button><Button type="submit" variant="primary" loading={busy} disabled={typed.trim().toUpperCase() !== "OPEN"}>Open it</Button></div>
      </form>
    </Modal>
  );
}
