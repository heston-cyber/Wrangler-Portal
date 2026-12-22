// Budget › Set up: the accounts, the files brought in (and undoing one), the rules that sort new lines, and the categories.
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Category } from "../../../convex/lib/money";
import { Button, Card, Checkbox, DialogHeader, IconButton, SectionHead, Segmented, SkeletonRows, StatusChip, TextField } from "../../ui/wp";
import { Modal, useConfirm, useToast } from "../../ui/kit";
import { errText } from "../../lib/errText";
import { CatSelect, Cancel, Frame, TZ, day, plural, type Setup, type Show } from "./common";
import { ImportDialog, KINDS } from "./Import";
import { Banks } from "./Banks";

type Account = Setup["accounts"][number];
type Rule = NonNullable<ReturnType<typeof useQuery<typeof api.budgetImport.rules>>>[number];
type Open = null | { at: "import"; accountId?: string } | { at: "account"; a: Account | null } | { at: "rule"; r: Rule | null } | { at: "cat"; c: Category | null };

export default function SetUp() {
  const s = useQuery(api.budget.setup, {}), imports = useQuery(api.budgetImport.imports, {}), rules = useQuery(api.budgetImport.rules, {});
  const undo = useMutation(api.budgetImport.undo), removeRule = useMutation(api.budgetImport.removeRule);
  const [open, setOpen] = useState<Open>(null), [toast, show] = useToast(), [ask, confirmNode] = useConfirm(), [hidden, setHidden] = useState(false);
  if (!s) return <Frame tab="setup" sub={SUB}><Card label="Loading"><SkeletonRows n={5} /></Card></Frame>;
  const close = () => setOpen(null), lineOf = (c: Category) => (c.line ? `Line ${c.line}${c.pct !== 100 ? `, ${c.pct}% written off` : ""}${c.car ? ", a car cost" : ""}` : "Not on Schedule C");
  const takeBack = async (i: NonNullable<typeof imports>[number]) => {
    if (await ask({ title: `Undo ${i.fileName}?`, body: `The ${plural(i.added, "transaction")} it brought into ${i.account} are taken out, with any sorting, notes and receipts you've added to them. ${i.filled ? "Ones you typed in stay." : ""}`, yes: "Undo it" })) {
      try {
        let n = 0;
        for (let more = true; more;) { const r = await undo({ id: i._id }); n += r.n; more = r.more; } // a connected bank's can be thousands
        show(`Undone. ${plural(n, "transaction")} taken out.`);
      } catch (e) { show(errText(e)); }
    }
  };
  return (
    <Frame tab="setup" sub={SUB} actions={<Button variant="primary" icon="upload" onClick={() => setOpen({ at: "import" })}>Bring in a bank file</Button>}>
      <Banks show={show} />
      <Card label="Accounts" head={<SectionHead label="Accounts" count={s.accounts.length} action={<Button size="sm" variant="ghost" icon="plus" onClick={() => setOpen({ at: "account", a: null })}>Add an account</Button>} />}>
        {s.accounts.length ? <div className="bgt-budgets">{s.accounts.map((a) => (
          <div key={a._id} className="bgt-out"><button type="button" className="p" onClick={() => setOpen({ at: "account", a })}><b>{a.name}</b><small>{KINDS.find(([k]) => k === a.kind)?.[1]}{a.last4 ? ` ending ${a.last4}` : ""}</small></button>{a.closed ? <StatusChip tone="neutral">Closed</StatusChip> : <Button size="sm" variant="ghost" onClick={() => setOpen({ at: "import", accountId: a._id })}>Bring in a file</Button>}</div>
        ))}</div> : <p className="wp-small secondary bgt-pad">Add your business checking and cards. WP keeps a name and the last four digits, never the account number or your bank password.</p>}
      </Card>
      {!!imports?.length && <Card label="Files brought in" head={<SectionHead label="Files brought in" count={imports.length} />}><div className="bgt-budgets">{imports.map((i) => (
        <div key={i._id} className="bgt-out"><span className="p"><b>{i.fileName}</b><small>{[i.account, `${day(i.from)} to ${day(i.to)}`, `${i.added} new${i.skipped ? `, ${i.skipped} skipped` : ""}`, i.by].join(" · ")}</small></span><Button size="sm" variant="ghost" onClick={() => void takeBack(i)}>Undo</Button></div>
      ))}</div></Card>}
      <Card label="Rules" head={<SectionHead label="Rules" count={rules?.length} action={<Button size="sm" variant="ghost" icon="plus" onClick={() => setOpen({ at: "rule", r: null })}>Add a rule</Button>} />}>
        {rules?.length ? <div className="bgt-budgets">{rules.map((r) => (
          <div key={r._id} className="bgt-out"><button type="button" className="p" onClick={() => setOpen({ at: "rule", r })}><b>“{r.match}”</b><small>goes under {r.name}{r.payee ? `, shown as ${r.payee}` : ""}</small></button><IconButton bare icon="close" iconSize={16} label={`Remove the rule for ${r.match}`} onClick={async () => { if (await ask({ title: "Remove this rule?", body: `New “${r.match}” transactions will wait to be sorted. Ones already sorted stay.`, yes: "Remove" })) void removeRule({ id: r._id }).catch((e) => show(errText(e))); }} /></div>
        ))}</div> : <p className="wp-small secondary bgt-pad">A rule sorts new transactions by the bank's words: anything with "adobe" in it goes under Software. WP offers one when you sort a transaction.</p>}
      </Card>
      <Card label="Categories" head={<SectionHead label="Categories" action={<Button size="sm" variant="ghost" icon="plus" onClick={() => setOpen({ at: "cat", c: null })}>Add a category</Button>} />}>
        {([["income", "Money in"], ["expense", "Money out"], ["neutral", "Doesn't count"]] as const).map(([g, name]) => (
          <div key={g} className="bgt-budgets"><p className="bgt-group">{name}</p>{s.categories.filter((c) => c.group === g && (hidden || !c.hidden)).map((c) => (
            <div key={c.key} className="bgt-out"><button type="button" className="p" onClick={() => setOpen({ at: "cat", c })}><b>{c.name}</b><small>{g === "neutral" ? c.hint : lineOf(c)}</small></button>{c.hidden && <StatusChip tone="neutral">Hidden</StatusChip>}</div>
          ))}</div>
        ))}
        {s.categories.some((c) => c.hidden) && <div className="bgt-more"><Button size="sm" variant="ghost" onClick={() => setHidden(!hidden)}>{hidden ? "Leave out hidden ones" : "Show hidden ones"}</Button></div>}
      </Card>
      {open?.at === "import" && <ImportDialog setup={s} accountId={open.accountId} onClose={close} />}
      {open?.at === "account" && <AccountDialog a={open.a} onClose={close} show={show} />}
      {open?.at === "rule" && <RuleDialog r={open.r} setup={s} onClose={close} show={show} />}
      {open?.at === "cat" && <CategoryDialog c={open.c} setup={s} onClose={close} show={show} />}
      {confirmNode}{toast}
    </Frame>
  );
}
const SUB = "Your accounts, rules and categories.";

function Dialog({ title, body, onClose, go, ready, label, children }: { title: string; body?: string; onClose: () => void; go: () => Promise<void>; ready: boolean; label: string; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  return (
    <Modal onClose={onClose} label={title} width={520}>
      <form className="crm-dialog" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setError(null); try { await go(); onClose(); } catch (x) { setError(errText(x)); setBusy(false); } }}>
        <DialogHeader title={title} body={body} onClose={onClose} />
        {children}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><Cancel onClick={onClose} /><Button variant="primary" type="submit" loading={busy} disabled={!ready}>{label}</Button></div>
      </form>
    </Modal>
  );
}
function AccountDialog({ a, onClose, show }: { a: Account | null; onClose: () => void; show: Show }) {
  const save = useMutation(api.budget.saveAccount), remove = useMutation(api.budget.removeAccount), [no, setNo] = useState<string | null>(null), [f, setF] = useState({ name: a?.name ?? "", kind: a?.kind ?? ("checking" as Account["kind"]), last4: a?.last4 ?? "", closed: a?.closed ?? false });
  return (
    <Dialog title={a ? a.name : "Add an account"} onClose={onClose} ready={!!f.name.trim()} label={a ? "Save" : "Add it"} go={async () => { await save({ ...(a ? { id: a._id } : {}), name: f.name, kind: f.kind, last4: f.last4 || null, closed: f.closed }); show(a ? "Saved." : "Added."); }}>
      <TextField label="Name" value={f.name} maxLength={60} placeholder="Business checking" autoFocus={!a} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <div className="crm-grid2">
        <label className="wp-field"><span className="wp-field-label">Kind</span><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as Account["kind"] })}>{KINDS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
        <TextField label="Last four digits" inputMode="numeric" value={f.last4} maxLength={4} placeholder="1234" hint="Only these four. Never the whole number." onChange={(e) => setF({ ...f, last4: e.target.value.replace(/\D/g, "") })} />
      </div>
      {a && <Checkbox checked={f.closed} onChange={(closed) => setF({ ...f, closed })} label="This account is closed" hint="Its transactions stay. It's left out of the menus." />}
      {a && <div><Button size="sm" variant="ghost" onClick={async () => { setNo(null); try { await remove({ id: a._id }); show("Removed."); onClose(); } catch (e) { setNo(errText(e)); } }}>Remove this account</Button>{no && <p className="error" role="alert">{no}</p>}</div>}
    </Dialog>
  );
}
function RuleDialog({ r, setup, onClose, show }: { r: Rule | null; setup: Setup; onClose: () => void; show: Show }) {
  const save = useMutation(api.budgetImport.saveRule), [match, setMatch] = useState(r?.match ?? ""), [category, setCategory] = useState<string | null>(r?.category ?? null), [payee, setPayee] = useState(r?.payee ?? "");
  return (
    <Dialog title={r ? "Change this rule" : "Add a rule"} body="It also sorts the ones already waiting." onClose={onClose} ready={match.trim().length >= 2 && !!category} label={r ? "Save" : "Add it"}
      go={async () => { const n = await save({ ...(r ? { id: r._id } : {}), match, category: category!, payee: payee || null, tz: TZ }); show(n ? `Saved. ${plural(n, "transaction")} sorted.` : "Saved."); }}>
      <TextField label="When the bank's words include" value={match} maxLength={80} placeholder="adobe" autoFocus={!r} onChange={(e) => setMatch(e.target.value)} />
      <label className="wp-field"><span className="wp-field-label">Put it under</span><CatSelect label="Category" cats={setup.categories} value={category} onChange={setCategory} empty="Pick one" /></label>
      <TextField label="Show it as (optional)" value={payee} maxLength={80} placeholder="Adobe" onChange={(e) => setPayee(e.target.value)} />
    </Dialog>
  );
}
function CategoryDialog({ c, setup, onClose, show }: { c: Category | null; setup: Setup; onClose: () => void; show: Show }) {
  const save = useMutation(api.budget.saveCategory), [name, setName] = useState(c?.name ?? ""), [group, setGroup] = useState<Category["group"]>(c?.group ?? "expense"), [line, setLine] = useState<string | null>(c ? c.line : "27b"), [pct, setPct] = useState(String(c?.pct ?? 100)), [hidden, setHidden] = useState(!!c?.hidden), [car, setCar] = useState(!!c?.car);
  const income = (l: string) => l === "1" || l === "6", lines = setup.taxLines.filter((l) => income(l.line) === (group === "income")), own = !c || c.custom;
  return (
    <Dialog title={c ? c.name : "Add a category"} body={c?.hint} onClose={onClose} ready={!!name.trim() && +pct >= 0 && +pct <= 100} label={c ? "Save" : "Add it"}
      go={async () => { await save({ ...(c ? { key: c.key } : { group }), name, line: group === "neutral" ? null : line, ...(own && group === "expense" ? { pct: +pct } : {}), ...(group === "expense" ? { car } : {}), hidden }); show(c ? "Saved." : "Added."); }}>
      <TextField label="Name" value={name} maxLength={50} autoFocus={!c} onChange={(e) => setName(e.target.value)} />
      {!c && <Segmented label="What kind" value={group} onChange={(g) => { setGroup(g); setLine(g === "income" ? "6" : "27b"); }} items={[{ key: "expense", label: "Money out" }, { key: "income", label: "Money in" }, { key: "neutral", label: "Doesn't count" }]} />}
      {group !== "neutral" && <div className="crm-grid2">
        <label className="wp-field"><span className="wp-field-label">Schedule C line</span><select className="input" value={line ?? ""} onChange={(e) => { setLine(e.target.value || null); if (e.target.value === "9") setCar(true); }}>{group === "expense" && <option value="">Not a write-off</option>}{lines.map((l) => <option key={l.line} value={l.line}>{l.line} · {l.name}</option>)}</select></label>
        {own && group === "expense" && line && <TextField label="Share written off, %" inputMode="numeric" value={pct} onChange={(e) => setPct(e.target.value.replace(/\D/g, "").slice(0, 3))} />}
      </div>}
      {group === "expense" && <Checkbox checked={car} onChange={setCar} label="It's part of what the car costs" hint="Gas, repairs, insurance, lease. Not written off in a year you write off miles." />}
      {c && <Checkbox checked={hidden} onChange={setHidden} label="Leave it out of the menus" hint="Anything already under it stays there and still counts." />}
    </Dialog>
  );
}
