// Budget › Set up: the banks connected through Plaid (B4). The owner signs in on Plaid's own page and comes back here with
// ?bank=<the connection>, which finishes it. Nothing about a bank's password or key is ever on this page.
import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button, Card, DialogHeader, SectionHead, StatusChip } from "../../ui/wp";
import { BANK_AGREE } from "../../../convex/lib/bankAgree";
import { Icon } from "../../ui/Icon";
import { Modal } from "../../ui/kit";
import { STEP_NEEDED, SecondStep, useSecondStep } from "../../ui/SecondStep";
import { errText } from "../../lib/errText";
import { useLocation } from "../../lib/router";
import { Cancel, TZ, exact, plural, type Show } from "./common";

type Bank = NonNullable<ReturnType<typeof useQuery<typeof api.budgetBank.banks>>>["banks"][number];
const when = (t: number) => { const m = Math.round((Date.now() - t) / 60_000); return m < 2 ? "just now" : m < 60 ? `${m} minutes ago` : m < 1440 ? plural(Math.round(m / 60), "hour") + " ago" : `on ${new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`; };

export function Banks({ show }: { show: Show }) {
  const d = useQuery(api.budgetBank.banks, {}), check = useMutation(api.budgetBank.check), finish = useAction(api.budgetBank.finish), { search } = useLocation();
  const [adding, setAdding] = useState(false), [again, setAgain] = useState<Bank | null>(null), [leaving, setLeaving] = useState<Bank | null>(null), [picking, setPicking] = useState<Bank | null>(null), [back, setBack] = useState(false), done = useRef("");
  const id = new URLSearchParams(search).get("bank") ?? "";
  useEffect(() => { // back from Plaid's page
    if (!id || done.current === id) return;
    done.current = id;
    setBack(true);
    void finish({ bankId: id }).then((r) => show(r === "ok" ? "Your bank is connected. Its transactions are coming in." : r === "ask" ? "Your bank is connected. One question before its transactions come in." : r === "soon" ? "Your bank is connected. WP is finishing up, so give it a few minutes." : r === "twice" ? "That bank was connected already." : "No bank was connected."), (e) => show(errText(e)))
      .finally(() => { setBack(false); history.replaceState(null, "", "/budget/setup"); window.dispatchEvent(new Event("wr:navigate")); });
  }, [id, finish, show]);
  if (!d || (!d.ready && !d.banks.length)) return null;
  const sub = (b: Bank) => [
    b.accounts.map((a) => `${a.name}${a.last4 ? ` ${a.last4}` : ""}${a.cents !== null ? ` ${a.card ? `(${exact(a.cents)} owed)` : `(${exact(a.cents)})`}` : ""}`).join(", "),
    b.ask ? `${d.owner ? "Say" : "The owner has to say"} which account is which, then its transactions come in` : b.status === "login" ? "Your bank wants you to sign in again. Nothing new comes in until you do." : b.status === "gone" ? "The bank ended this connection. Disconnect it, then connect it again. Your transactions stay." : b.lastError ?? (b.busy ? "Checking now" : b.lastSyncedAt ? `Checked ${when(b.lastSyncedAt)}${b.history ? "" : ". Older transactions are still coming in"}` : "Waiting for its first transactions"),
    b.foreign ? `${plural(b.foreign, "transaction")} in another currency left out` : "",
  ].filter(Boolean).join(" · ");
  return (
    <Card label="Connected banks" head={<SectionHead label="Connected banks" count={d.banks.length || undefined} action={d.owner && d.left > 0 ? <Button size="sm" variant="ghost" icon="plus" loading={back} onClick={() => setAdding(true)}>Connect a bank</Button> : undefined} />}>
      {d.banks.length ? <div className="bgt-budgets">{d.banks.map((b) => (
        <div key={b._id} className="bgt-out bgt-bank"><span className="p"><b>{b.name}</b><small>{sub(b)}</small></span>
          {b.test && <StatusChip tone="neutral">Test bank</StatusChip>}
          {b.ask && b.status !== "gone" ? (d.owner ? <Button size="sm" onClick={() => setPicking(b)}>Match accounts</Button> : <StatusChip tone="warning">Needs the owner</StatusChip>) : b.status === "gone" ? <StatusChip tone="warning">Ended</StatusChip> : b.status === "login" ? (d.owner ? <Button size="sm" onClick={() => setAgain(b)}>Sign in again</Button> : <StatusChip tone="warning">Needs the owner</StatusChip>)
            : <Button size="sm" variant="ghost" disabled={b.busy} onClick={() => void check({ id: b._id }).then(() => show("Checking your bank."), (e) => show(errText(e)))}>Check now</Button>}
          {d.owner && <Button size="sm" variant="ghost" onClick={() => setLeaving(b)}>Disconnect</Button>}
        </div>
      ))}</div> : <p className="wp-small secondary bgt-pad">Connect your business bank or card and its transactions come in by themselves, a few times a day.{d.owner ? "" : " Only the owner can connect one."}</p>}
      {(adding || again) && <GoDialog bank={again} test={d.test} left={d.left} agreed={d.agreed} onClose={() => { setAdding(false); setAgain(null); }} />}
      {picking && <MatchDialog b={picking} onClose={() => setPicking(null)} show={show} />}
      {leaving && <LeaveDialog b={leaving} onClose={() => setLeaving(null)} show={show} />}
    </Card>
  );
}
/** Before Plaid opens: what WP gets and keeps, agreed to, then a second step (lib/secondStep.ts), then Plaid's page. */
function GoDialog({ bank, test, left, agreed, onClose }: { bank: Bank | null; test: boolean; left: number; agreed: boolean; onClose: () => void }) {
  const connect = useAction(api.budgetBank.connect), step = useSecondStep(), ask = !bank || !agreed;
  const [yes, setYes] = useState(false), [confirming, setConfirming] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const fresh = () => !!step?.until && step.until - Date.now() > 5_000;
  const open = async () => { window.location.assign((await connect({ tz: TZ, ...(bank ? { bankId: bank._id } : {}), ...(ask ? { agree: BANK_AGREE.version } : {}) })).url); };
  const go = async () => { if (!fresh()) { setConfirming(true); return; } setBusy(true); setError(null); try { await open(); } catch (e) { if (errText(e) === STEP_NEEDED) setConfirming(true); else setError(errText(e)); setBusy(false); } };
  const title = bank ? `Sign in to ${bank.name} again` : "Connect a bank";
  return (
    <Modal onClose={onClose} label={confirming ? "Confirm it's you" : title} width={520}>
      <div className="crm-dialog">
        <DialogHeader title={confirming ? "Confirm it's you" : title} body={confirming ? "One more step before your bank, so nobody else can connect one for you." : "You sign in on a page run by Plaid, the service that talks to your bank, and come back here."} onClose={onClose} />
        {confirming && step ? <SecondStep step={step} onPassed={open} onCancel={onClose} /> : <>
          <ul className="bgt-points">
            <li>WP never sees your bank password or full account number.</li>
            <li>It can only read. It can't move money.</li>
            <li>You, and anyone on your team with Budget turned on, can see what comes in.</li>
            <li>Pick only the accounts you use for the business. Disconnect any time, and keep or remove what came in.</li>
            {!bank && <li>Up to two years of transactions come in. Ones already here from a bank file aren't added twice.</li>}
            {!bank && !test && <li>{left === 1 ? "This is the last bank login your plan has." : `Your plan has ${left} bank logins left.`} Disconnecting a bank doesn't give one back.</li>}
            {test && <li>This is a test: use one of Plaid's made-up banks, with the name user_good and the password pass_good.</li>}
          </ul>
          {ask && <div className="bgt-agree">
            <label className="check"><input type="checkbox" checked={yes} onChange={(x) => setYes(x.target.checked)} /><span className="box" aria-hidden>{yes && <Icon name="check" size={14} plain style={{ color: "var(--on-accent)" }} />}</span><span>{BANK_AGREE.text}</span></label>
            <p className="wp-small secondary">Read <a className="wp-link" href={BANK_AGREE.privacy} target="_blank" rel="noreferrer">WP's privacy policy</a> and <a className="wp-link" href={BANK_AGREE.plaidPrivacy} target="_blank" rel="noreferrer">Plaid's privacy policy</a>.</p>
          </div>}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="dfoot"><Cancel onClick={onClose} /><Button variant="primary" loading={busy} disabled={!step || (ask && !yes)} onClick={() => void go()}>{fresh() ? "Go to Plaid" : "Continue"}</Button></div>
        </>}
      </div>
    </Modal>
  );
}
/** Which of WP's accounts each of the bank's is, so what a bank file brought in isn't counted twice. */
function MatchDialog({ b, onClose, show }: { b: Bank; onClose: () => void; show: Show }) {
  const choose = useMutation(api.budgetBank.choose), [picks, setPicks] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const go = async () => { setBusy(true); setError(null); try { await choose({ id: b._id, picks: b.waiting.map((w) => ({ id: w.id, accountId: picks[w.id] === "new" ? null : picks[w.id] })) }); show("Its transactions are coming in."); onClose(); } catch (e) { setError(errText(e)); setBusy(false); } };
  return (
    <Modal onClose={onClose} label="Match accounts" width={520}>
      <div className="crm-dialog">
        <DialogHeader title="Match accounts" body={`Which account in Budget is each one from ${b.name}? This keeps transactions from a bank file from being counted twice.`} onClose={onClose} />
        {b.waiting.map((w) => (
          <label key={w.id} className="wp-field"><span className="wp-field-label">{w.name}{w.last4 ? ` ·${w.last4}` : ""}</span>
            <select className="input" value={picks[w.id] ?? ""} onChange={(e) => setPicks({ ...picks, [w.id]: e.target.value })}>
              {!picks[w.id] && <option value="">Pick one</option>}
              {w.fits.filter((x) => !Object.entries(picks).some(([k, y]) => k !== w.id && y === x._id)).map((x) => <option key={x._id} value={x._id}>{x.name}{x.last4 ? ` ·${x.last4}` : ""}</option>)}
              <option value="new">None of these, add it as a new account</option>
            </select></label>
        ))}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><Cancel onClick={onClose} /><Button variant="primary" loading={busy} disabled={b.waiting.some((w) => !picks[w.id])} onClick={() => void go()}>Bring them in</Button></div>
      </div>
    </Modal>
  );
}
function LeaveDialog({ b, onClose, show }: { b: Bank; onClose: () => void; show: Show }) {
  const disconnect = useAction(api.budgetBank.disconnect), [busy, setBusy] = useState<"keep" | "delete" | null>(null), [error, setError] = useState<string | null>(null);
  const go = async (lines: "keep" | "delete") => { setBusy(lines); setError(null); try { await disconnect({ id: b._id, lines }); show(lines === "keep" ? "Disconnected. Its transactions stay." : "Disconnected. Its transactions are being taken out."); onClose(); } catch (e) { setError(errText(e)); setBusy(null); } };
  return (
    <Modal onClose={onClose} label={`Disconnect ${b.name}`} width={520}>
      <div className="crm-dialog">
        <DialogHeader title={`Disconnect ${b.name}?`} body="WP's access to this bank ends. Keep the transactions it brought in, or take them out with any sorting, notes and receipts on them. Ones you typed in stay either way." onClose={onClose} />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><Cancel onClick={onClose} /><Button variant="ghost" loading={busy === "delete"} disabled={!!busy} onClick={() => void go("delete")}>Disconnect and take them out</Button><Button variant="primary" loading={busy === "keep"} disabled={!!busy} onClick={() => void go("keep")}>Disconnect, keep them</Button></div>
      </div>
    </Modal>
  );
}
