// Budget › Set up: the banks connected through Plaid (B4). The owner signs in on Plaid's own page and comes back here with
// ?bank=<the connection>, which finishes it. Nothing about a bank's password or key is ever on this page.
import { useEffect, useRef, useState } from "react";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button, Card, DialogHeader, SectionHead, StatusChip } from "../../ui/wp";
import { Modal } from "../../ui/kit";
import { errText } from "../../lib/errText";
import { useLocation } from "../../lib/router";
import { Cancel, TZ, exact, plural, type Show } from "./common";

type Bank = NonNullable<ReturnType<typeof useQuery<typeof api.budgetBank.banks>>>["banks"][number];
const when = (t: number) => { const m = Math.round((Date.now() - t) / 60_000); return m < 2 ? "just now" : m < 60 ? `${m} minutes ago` : m < 1440 ? plural(Math.round(m / 60), "hour") + " ago" : `on ${new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`; };

export function Banks({ show }: { show: Show }) {
  const d = useQuery(api.budgetBank.banks, {}), check = useMutation(api.budgetBank.check), finish = useAction(api.budgetBank.finish), { search } = useLocation();
  const [adding, setAdding] = useState(false), [again, setAgain] = useState<Bank | null>(null), [leaving, setLeaving] = useState<Bank | null>(null), [back, setBack] = useState(false), done = useRef("");
  const id = new URLSearchParams(search).get("bank") ?? "";
  useEffect(() => { // back from Plaid's page
    if (!id || done.current === id) return;
    done.current = id;
    setBack(true);
    void finish({ bankId: id }).then((r) => show(r === "ok" ? "Your bank is connected. Its transactions are coming in." : r === "twice" ? "That bank was connected already." : "No bank was connected."), (e) => show(errText(e)))
      .finally(() => { setBack(false); history.replaceState(null, "", "/budget/setup"); window.dispatchEvent(new Event("wr:navigate")); });
  }, [id, finish, show]);
  if (!d || (!d.ready && !d.banks.length)) return null;
  const sub = (b: Bank) => [
    b.accounts.map((a) => `${a.name}${a.last4 ? ` ${a.last4}` : ""}${a.cents !== null ? ` ${a.card ? `(${exact(a.cents)} owed)` : `(${exact(a.cents)})`}` : ""}`).join(", "),
    b.status === "login" ? "Your bank wants you to sign in again. Nothing new comes in until you do." : b.status === "gone" ? "The bank ended this connection. Disconnect it, then connect it again. Your transactions stay." : b.lastError ?? (b.busy ? "Checking now" : b.lastSyncedAt ? `Checked ${when(b.lastSyncedAt)}${b.history ? "" : ". Older transactions are still coming in"}` : "Waiting for its first transactions"),
    b.foreign ? `${plural(b.foreign, "transaction")} in another currency left out` : "",
  ].filter(Boolean).join(" · ");
  return (
    <Card label="Connected banks" head={<SectionHead label="Connected banks" count={d.banks.length || undefined} action={d.owner && d.left > 0 ? <Button size="sm" variant="ghost" icon="plus" loading={back} onClick={() => setAdding(true)}>Connect a bank</Button> : undefined} />}>
      {d.banks.length ? <div className="bgt-budgets">{d.banks.map((b) => (
        <div key={b._id} className="bgt-out bgt-bank"><span className="p"><b>{b.name}</b><small>{sub(b)}</small></span>
          {b.test && <StatusChip tone="neutral">Test bank</StatusChip>}
          {b.status === "gone" ? <StatusChip tone="warning">Ended</StatusChip> : b.status === "login" ? (d.owner ? <Button size="sm" onClick={() => setAgain(b)}>Sign in again</Button> : <StatusChip tone="warning">Needs the owner</StatusChip>)
            : <Button size="sm" variant="ghost" disabled={b.busy} onClick={() => void check({ id: b._id }).then(() => show("Checking your bank."), (e) => show(errText(e)))}>Check now</Button>}
          {d.owner && <Button size="sm" variant="ghost" onClick={() => setLeaving(b)}>Disconnect</Button>}
        </div>
      ))}</div> : <p className="wp-small secondary bgt-pad">Connect your business bank or card and its transactions come in by themselves, a few times a day.{d.owner ? "" : " Only the owner can connect one."}</p>}
      {(adding || again) && <GoDialog bank={again} test={d.test} left={d.left} onClose={() => { setAdding(false); setAgain(null); }} />}
      {leaving && <LeaveDialog b={leaving} onClose={() => setLeaving(null)} show={show} />}
    </Card>
  );
}
function GoDialog({ bank, test, left, onClose }: { bank: Bank | null; test: boolean; left: number; onClose: () => void }) {
  const connect = useAction(api.budgetBank.connect), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const go = async () => { setBusy(true); setError(null); try { window.location.assign((await connect({ tz: TZ, ...(bank ? { bankId: bank._id } : {}) })).url); } catch (e) { setError(errText(e)); setBusy(false); } };
  return (
    <Modal onClose={onClose} label={bank ? `Sign in to ${bank.name} again` : "Connect a bank"} width={520}>
      <div className="crm-dialog">
        <DialogHeader title={bank ? `Sign in to ${bank.name} again` : "Connect a bank"} body="You sign in on a page run by Plaid, the service that talks to your bank, and come back here." onClose={onClose} />
        <ul className="bgt-points">
          <li>WP never sees your bank password or full account number.</li>
          <li>It can only read. It can't move money.</li>
          <li>Pick only the accounts you use for the business.</li>
          {!bank && <li>Up to two years of transactions come in. Ones already here from a bank file aren't added twice.</li>}
          {!bank && !test && <li>{left === 1 ? "This is the last bank login your plan has." : `Your plan has ${left} bank logins left.`} Disconnecting a bank doesn't give one back.</li>}
          {test && <li>This is a test: use one of Plaid's made-up banks, with the name user_good and the password pass_good.</li>}
        </ul>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><Cancel onClick={onClose} /><Button variant="primary" loading={busy} onClick={() => void go()}>Go to Plaid</Button></div>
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
