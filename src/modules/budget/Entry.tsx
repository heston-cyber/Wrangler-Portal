// One transaction: add it, change it, pair it with a payment WP already counted, and keep its receipts.
import { useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button, DialogHeader, IconButton, Segmented, SkeletonRows, TextField } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Modal, useConfirm } from "../../ui/kit";
import { taxYearOf } from "../../../convex/lib/money";
import { linkProps } from "../../lib/router";
import { errText } from "../../lib/errText";
import { DateInput } from "../../ui/pickers";
import { MoneyInput } from "../payments/common";
import { everyStep, CatSelect, Cancel, ProjectSelect, TZ, day, exact, signed, today, type Setup, type Show } from "./common";

type Full = NonNullable<ReturnType<typeof useQuery<typeof api.budget.entry>>>;
const MAX_FILE = 15 * 1024 * 1024;

export function EntryDialog({ id, setup, onClose, show }: { id?: string; setup: Setup; onClose: () => void; show: Show }) {
  const e = useQuery(api.budget.entry, id ? { id, tz: TZ } : "skip");
  return (
    <Modal onClose={onClose} label={id ? "Transaction" : "Add a transaction"} width={600}>
      <div className="crm-dialog">
        {id && e === undefined ? <SkeletonRows n={4} label="Loading the transaction" />
          : id && e === null ? <><DialogHeader title="It isn't here any more." body="Someone took this transaction out." onClose={onClose} /><div className="dfoot"><Cancel onClick={onClose}>Close</Cancel></div></>
          : <Form key={e ? `${e._id}.${e.pair ? "p" : ""}` : "new"} e={e ?? null} setup={setup} onClose={onClose} show={show} />}
      </div>
    </Modal>
  );
}

function Form({ e, setup, onClose, show }: { e: Full | null; setup: Setup; onClose: () => void; show: Show }) {
  const save = useMutation(api.budget.save), remove = useMutation(api.budget.remove), pair = useMutation(api.budget.pair), unpair = useMutation(api.budget.unpair), notSame = useMutation(api.budget.notSame), merge = useMutation(api.budget.merge), rule = useMutation(api.budgetImport.saveRule);
  const [out, setOut] = useState(e ? e.cents < 0 : true), [cents, setCents] = useState(Math.abs(e?.cents ?? 0)), [on, setOn] = useState(e?.day ?? today()), [payee, setPayee] = useState(e?.payee ?? "");
  const [category, setCategory] = useState<string | null>(e?.category ?? null), [accountId, setAccount] = useState(e?.accountId ?? ""), [projectId, setProject] = useState<string | null>(e?.project?._id ?? null), [note, setNote] = useState(e?.note ?? "");
  const usualYear = taxYearOf(on || today()), [taxYear, setTaxYear] = useState<number | null>(e?.taxYear ?? null), forYear = taxYear ?? usualYear;
  const [always, setAlways] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [ask, confirmNode] = useConfirm();
  const bank = !!e?.fromFile, paired = !!e?.pair, account = setup.accounts.find((a) => a._id === e?.accountId), signedCents = out ? -cents : cents;
  const run = async (f: () => Promise<unknown>, said: string, close = true) => { setBusy(true); setError(null); try { await f(); show(said); if (close) { onClose(); return; } } catch (x) { setError(errText(x)); } setBusy(false); };
  const go = () => run(async () => {
    await save({ ...(e ? { id: e._id } : {}), day: on, cents: signedCents, payee, note: note || null, ...(paired ? {} : { category, ...(category === "income_tax" ? { taxYear: forYear } : {}) }), ...(bank ? {} : { accountId: accountId || null }), ...(setup.canProjects && !paired ? { projectId } : {}) });
    if (always && category && e?.words) await everyStep(() => rule({ match: e.words!, category, tz: TZ }));
  }, e ? "Saved." : "Added.");
  // Answering a question about the line keeps what was typed in the form so far.
  const answer = (f: () => Promise<unknown>, said: string, close = true) => run(async () => {
    if (payee.trim() && (payee !== e!.payee || (note || null) !== e!.note)) await save({ id: e!._id, day: e!.day, cents: e!.cents, payee, note: note || null });
    await f();
  }, said, close);
  const gone = async () => {
    if (await ask({ title: "Take this transaction out?", body: `${payee}, ${exact(Math.abs(e!.cents))}, ${day(e!.day)}. It stops counting${e!.files.length ? " and its receipts are deleted" : ""}.${bank ? " Bringing in the same file again won't bring it back." : ""}`, yes: "Take it out" })) await run(() => remove({ id: e!._id }), "Taken out.");
  };
  return (
    <form className="crm-dialog" onSubmit={(x) => { x.preventDefault(); void go(); }}>
      <DialogHeader title={e ? e.payee : "Add a transaction"} body={e ? undefined : "For cash, or anything your bank file won't have."} onClose={onClose} />
      {bank ? (
        <dl className="crm-dl crm-box bgt-facts">
          <dt>Amount</dt><dd><b>{signed(e!.cents)}</b></dd><dt>Day</dt><dd>{day(e!.day)}</dd>
          {account && <><dt>Account</dt><dd>{account.name}{account.last4 ? ` ·${account.last4}` : ""}</dd></>}
          {e!.bankText && <><dt>The bank says</dt><dd className="words">{e!.bankText}</dd></>}
        </dl>
      ) : (
        <>
          <Segmented label="Which way" value={out ? "out" : "in"} onChange={(k) => setOut(k === "out")} items={[{ key: "out", label: "Money out" }, { key: "in", label: "Money in" }]} />
          <div className="crm-grid2">
            <div className="wp-field"><span className="wp-field-label">Amount</span><MoneyInput label="Amount" value={cents} onChange={setCents} /></div>
            <label className="wp-field"><span className="wp-field-label">Day</span><DateInput value={on} onChange={(x) => setOn(x.target.value)} /></label>
          </div>
        </>
      )}

      {paired && (
        <div className="bgt-note-box"><Icon name="check-circle" size={16} /><div>
          <b>This money is already counted.</b>
          <Paid lines={e!.pair!.lines} />
          {e!.pair!.feeCents > 0 && <p>The {exact(e!.pair!.feeCents)} between them counts as a card or bank fee.</p>}
          <Button size="sm" disabled={busy} onClick={() => void answer(() => unpair({ id: e!._id }), "They're apart. Sort it like any other.", false)}>These aren't the same</Button>
        </div></div>
      )}
      {e?.broken && <div className="bgt-note-box warn"><Icon name="alert" size={16} /><div><b>The payment this was paired with is gone.</b><p>It was refunded, unmarked as paid or removed. Pick a category so this money counts, or take the transaction out.</p></div></div>}
      {e && !paired && e.options.map((o) => (
        <div key={o.keys.join()} className="bgt-note-box"><Icon name="info" size={16} /><div>
          <b>Is this money WP already counted?</b>
          <Paid lines={o.lines} />
          {o.feeCents > 0 && <p>The {exact(o.feeCents)} between them would count as a fee.</p>}
          <Button size="sm" disabled={busy} onClick={() => void answer(() => pair({ id: e._id, keys: o.keys, tz: TZ }), "Paired. It counts once.")}>Yes, it's the same money</Button>
        </div></div>
      ))}
      {e && !paired && e.options.length > 0 && <div><Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(() => notSame({ id: e._id, what: "payments", tz: TZ }), "Kept apart. It counts on its own.", false)}>No, it's separate money</Button></div>}
      {e?.twin && !paired && (
        <div className="bgt-note-box"><Icon name="info" size={16} /><div>
          <b>Is this the same as one already here?</b>
          <ul><li>{e.twin.payee} · {exact(Math.abs(e.twin.cents))} on {day(e.twin.day)}{e.twin.typed ? " · typed in" : e.twin.account ? ` · ${e.twin.account}` : ""}</li></ul>
          <div className="bgt-answers"><Button size="sm" disabled={busy} onClick={() => void answer(() => merge({ id: e._id }), "Kept as one. It counts once.")}>Yes, keep one</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(() => notSame({ id: e._id, what: "line", tz: TZ }), "Kept both.", false)}>No, both are real</Button></div>
        </div></div>
      )}

      <div className="crm-grid2">
        <TextField label={out ? "Paid to" : "From"} value={payee} maxLength={80} onChange={(x) => setPayee(x.target.value)} autoFocus={!e} />
        {!paired && <div className="wp-field"><span className="wp-field-label">Category</span><CatSelect label="Category" cats={setup.categories} cents={signedCents} value={category} onChange={setCategory} />
          {!category && e?.guess && <button type="button" className="nl-pill bgt-guess" onClick={() => setCategory(e.guess)}>{setup.categories.find((c) => c.key === e.guess)?.name}?</button>}</div>}
        {!bank && setup.accounts.length > 0 && <label className="wp-field"><span className="wp-field-label">Account</span><select className="input" value={accountId} onChange={(x) => setAccount(x.target.value)}><option value="">No account</option>{setup.accounts.filter((a) => !a.closed || a._id === accountId).map((a) => <option key={a._id} value={a._id}>{a.name}{a.last4 ? ` ·${a.last4}` : ""}</option>)}</select></label>}
        {!paired && <ProjectSelect can={setup.canProjects} value={projectId} name={e?.project?.name} onChange={setProject} />}
      </div>
      {!paired && category === "income_tax" && <label className="wp-field"><span className="wp-field-label">For which tax year?</span><select className="input" value={forYear} onChange={(x) => setTaxYear(+x.target.value)}>{[...new Set([usualYear + 1, usualYear, usualYear - 1, usualYear - 2, forYear])].sort((a, b) => b - a).map((y) => <option key={y} value={y}>{y}</option>)}</select></label>}
      <Hint setup={setup} category={category} out={out} />
      {e?.inLedger && <p className="wp-small bgt-warn"><Icon name="alert" size={14} /> {e.inLedger === "vendor" ? "A vendor's approved invoice for the same amount is already a cost on this project. If this paid it, take the project off here, and mark that invoice paid." : "The same amount is already typed into this project's Ledger. It counts twice there, so take one of them out."} <button type="button" className="nl-link" disabled={busy} onClick={() => void answer(() => notSame({ id: e._id, what: "ledger", tz: TZ }), "Kept both.", false)}>They're two costs</button></p>}
      {e?.apart && !paired && !e.options.length && !e.twin && <div><button type="button" className="nl-link" disabled={busy} onClick={() => void answer(() => notSame({ id: e._id, what: "again", tz: TZ }), "WP looked again.", false)}>Look again for a payment it matches</button></div>}
      {bank && !paired && category && category !== e!.category && e!.words && (
        <label className="check"><input type="checkbox" checked={always} onChange={(x) => setAlways(x.target.checked)} /><span className="box" aria-hidden>{always && <Icon name="check" size={14} plain style={{ color: "var(--on-accent)" }} />}</span><span>Always put “{e!.words}” there</span></label>
      )}
      <TextField label="Note" value={note} maxLength={500} onChange={(x) => setNote(x.target.value)} placeholder="What it was for" />
      {e && <Receipts e={e} show={show} />}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dfoot">
        {e && <Button variant="ghost" className="bgt-left" disabled={busy} onClick={() => void gone()}>Take it out</Button>}
        <Cancel onClick={onClose} /><Button variant="primary" type="submit" loading={busy} disabled={!payee.trim() || !cents || !on}>{e ? "Save" : "Add it"}</Button>
      </div>
      {confirmNode}
    </form>
  );
}
const Hint = ({ setup, category, out }: { setup: Setup; category: string | null; out: boolean }) => {
  const c = setup.categories.find((x) => x.key === category);
  const said = !c ? null : [c.hint && `${c.hint}.`, c.group === "neutral" ? "Doesn't count in any total." : !out && c.group === "expense" ? "Money back on spending: it takes away from that category." : null].filter(Boolean).join(" ");
  return said ? <p className="wp-small secondary bgt-hint">{said}</p> : null;
};
type PaidLine = Full["options"][number]["lines"][number];
const Paid = ({ lines }: { lines: PaidLine[] }) => (
  <ul>{lines.slice(0, 6).map((l) => <li key={l.key}>{l.to ? <a {...linkProps(l.to)}>{l.payee}</a> : l.payee}{l.detail ? ` · ${l.detail}` : ""} · {exact(Math.abs(l.cents))} on {day(l.day)}</li>)}{lines.length > 6 && <li>and {lines.length - 6} more</li>}</ul>
);

function Receipts({ e, show }: { e: Full; show: Show }) {
  const url = useMutation(api.budget.attachUrl), attach = useMutation(api.budget.attach), detach = useMutation(api.budget.detach);
  const input = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false), [ask, confirmNode] = useConfirm();
  const add = async (files: FileList | null) => {
    if (!files?.length || busy) return;
    setBusy(true);
    try {
      for (const f of Array.from(files)) {
        if (f.size > MAX_FILE) { show(`${f.name} is over 15 MB.`); continue; }
        const r = await fetch(await url({ id: e._id }), { method: "POST", headers: { "Content-Type": f.type || "application/octet-stream" }, body: f });
        if (!r.ok) { show("The file didn't upload. Try again."); continue; }
        const got = await attach({ id: e._id, storageId: ((await r.json()) as { storageId: Id<"_storage"> }).storageId, name: f.name });
        if ("error" in got) show(got.error);
      }
    } catch (x) { show(errText(x)); }
    setBusy(false); if (input.current) input.current.value = "";
  };
  return (
    <div className="wp-field">
      <span className="wp-field-label">Receipts</span>
      {e.files.length > 0 && <ul className="bgt-files">{e.files.map((f) => (
        <li key={f.id}><a href={f.url ?? undefined} target="_blank" rel="noreferrer"><Icon name={f.type === "application/pdf" ? "document" : "image"} size={16} /><span>{f.name}</span></a>
          <IconButton bare icon="close" iconSize={16} label={`Delete ${f.name}`} onClick={async () => { if (await ask({ title: `Delete ${f.name}?`, body: "The receipt is deleted for good." })) void detach({ id: e._id, fileId: f.id }).catch((x) => show(errText(x))); }} /></li>
      ))}</ul>}
      <div><input ref={input} type="file" multiple hidden accept="image/*,application/pdf" onChange={(x) => void add(x.target.files)} /><Button size="sm" icon="attach" loading={busy} disabled={e.files.length >= 5} onClick={() => input.current?.click()}>{e.files.length ? "Add another" : "Add a receipt"}</Button></div>
      {confirmNode}
    </div>
  );
}
