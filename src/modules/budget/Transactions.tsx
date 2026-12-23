// Budget › Transactions: one list of everything in and out. Lines from invoices and vendor payments are read from there
// and open there; the rest are the bank's, or typed in, and are sorted here.
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button, Card, EmptyState, SkeletonRows, StatusChip } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { useToast } from "../../ui/kit";
import { linkProps, useLocation } from "../../lib/router";
import { errText } from "../../lib/errText";
import { WRITES } from "../../../convex/lib/bankFile";
import { CatSelect, Frame, PickRange, RangeBar, RangeBoundary, TZ, amountClass, day, everyStep, exact, plural, signed, useRange, useSettled, type Range, type Setup, type Show } from "./common";
import { EntryDialog } from "./Entry";
import { ImportDialog } from "./Import";

type ShowKey = "all" | "unsorted" | "twice" | "in" | "out" | "receipt";
const SHOWS: Array<{ key: ShowKey; label: string }> = [{ key: "all", label: "Everything" }, { key: "unsorted", label: "To sort" }, { key: "twice", label: "Maybe counted twice" }, { key: "in", label: "Money in" }, { key: "out", label: "Money out" }, { key: "receipt", label: "No receipt" }];
type Data = NonNullable<ReturnType<typeof useQuery<typeof api.budget.transactions>>>;
type Row = Data["rows"][number];
type Filters = { show: ShowKey; accountId: string; category: string; text: string };

export default function Transactions() {
  const { search } = useLocation(), q = useMemo(() => new URLSearchParams(search), [search]);
  const r = useRange("3months"), s = useQuery(api.budget.setup, {}), [toast, show] = useToast();
  const [f, setF] = useState<Filters>(() => ({ show: SHOWS.find((x) => x.key === q.get("show"))?.key ?? "all", accountId: q.get("account") ?? "", category: q.get("category") ?? "", text: q.get("text") ?? "" }));
  const [open, setOpen] = useState<null | "add" | "import" | { id: string }>(null), text = useSettled(f.text);
  const put = (p: Partial<Filters>) => setF((x) => ({ ...x, ...p }));
  return (
    <Frame tab="transactions" sub="Every payment in and out, in one list."
      actions={<><Button icon="upload" onClick={() => setOpen("import")} disabled={!s}>Bring in a bank file</Button><Button variant="primary" icon="plus" onClick={() => setOpen("add")} disabled={!s}>Add a transaction</Button></>}>
      <RangeBar r={r} />
      <div className="bgt-filters">
        <label className="bgt-find"><Icon name="search" size={16} /><input className="input" type="search" aria-label="Search transactions" placeholder="Search a payee, a note or an amount" value={f.text} onChange={(e) => put({ text: e.target.value })} /></label>
        <select className="input" aria-label="Show" value={f.show} onChange={(e) => put({ show: e.target.value as ShowKey })}>{SHOWS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
        {s && <CatSelect label="Category" cats={s.categories} value={f.category || null} empty="Every category" onChange={(k) => put({ category: k ?? "" })} />}
        {s && s.accounts.length > 0 && <select className="input" aria-label="Account" value={f.accountId} onChange={(e) => put({ accountId: e.target.value })}><option value="">Every account</option>{s.accounts.map((a) => <option key={a._id} value={a._id}>{a.name}{a.last4 ? ` ·${a.last4}` : ""}</option>)}</select>}
      </div>
      {r.ok ? <RangeBoundary of={JSON.stringify(r.range)}><List key={JSON.stringify([r.range, f.show, f.accountId, f.category])} range={r.range} f={{ ...f, text }} setup={s ?? null} show={show} open={(id) => setOpen({ id })} clear={() => setF({ show: "all", accountId: "", category: "", text: "" })} importFile={() => setOpen("import")} /></RangeBoundary> : <PickRange />}
      {open === "add" && s && <EntryDialog setup={s} onClose={() => setOpen(null)} show={show} />}
      {open === "import" && s && <ImportDialog setup={s} onClose={() => setOpen(null)} />}
      {open && typeof open === "object" && s && <EntryDialog key={open.id} id={open.id} setup={s} onClose={() => setOpen(null)} show={show} />}
      {toast}
    </Frame>
  );
}

const STEP = 200;
function List({ range, f, setup, show, open, clear, importFile }: { range: Range; f: Filters; setup: Setup | null; show: Show; open: (id: string) => void; clear: () => void; importFile: () => void }) {
  const [limit, setLimit] = useState(STEP);
  const args = { ...range, tz: TZ, show: f.show, limit, ...(f.accountId ? { accountId: f.accountId } : {}), ...(f.category ? { category: f.category } : {}), ...(f.text.trim() ? { text: f.text.trim() } : {}) };
  const got = useQuery(api.budget.transactions, args), rules = useQuery(api.budgetImport.rules, {});
  const [kept, setKept] = useState<Data | null>(null), t = got ?? kept; // the last list stays while the next one is on its way
  if (got && got !== kept) setKept(got);
  const sort = useMutation(api.budget.sort), makeRule = useMutation(api.budgetImport.saveRule);
  const [offer, setOffer] = useState<{ words: string; payee: string; category: string; name: string } | null>(null), [busy, setBusy] = useState(false);
  if (!t || !setup) return <Card label="Loading transactions"><SkeletonRows n={8} label="Loading transactions" /></Card>;
  const nameOf = (k: string) => setup.categories.find((c) => c.key === k)?.name ?? "that category";
  const file = async (x: Row, category: string | null) => {
    try {
      await sort({ items: [{ id: x.id!, category }] });
      setOffer(category && x.words && !rules?.some((u) => x.words!.includes(u.match)) ? { words: x.words, payee: x.payee, category, name: nameOf(category) } : null);
    } catch (e) { show(errText(e)); }
  };
  // Not a line that may be counted or here already, and not one WP takes for a transfer: a wrong guess there hides money.
  // Those are for a person, one at a time.
  const neutral = (k: string) => setup.categories.find((c) => c.key === k)?.group === "neutral";
  const ready = t.rows.filter((x) => x.id && x.unsorted && x.guess && !x.twice && (x.guess === "income_tax" || !neutral(x.guess)));
  const acceptAll = async () => {
    setBusy(true);
    try { let n = 0; for (let at = 0; at < ready.length; at += WRITES) n += await sort({ items: ready.slice(at, at + WRITES).map((x) => ({ id: x.id!, category: x.guess })) }); show(`Sorted ${plural(n, "transaction")}.`); } catch (e) { show(errText(e)); }
    setBusy(false);
  };
  const always = async () => {
    if (!offer) return;
    setBusy(true);
    try { const n = await everyStep(() => makeRule({ match: offer.words, category: offer.category, tz: TZ })); show(n ? `Done. ${plural(n, "more transaction")} sorted too.` : "Done. New ones sort themselves from now on."); setOffer(null); } catch (e) { show(errText(e)); }
    setBusy(false);
  };
  const filtered = f.show !== "all" || !!f.accountId || !!f.category || !!f.text.trim();
  if (!t.total) return f.show === "unsorted" && !f.accountId && !f.category && !f.text.trim()
    ? <EmptyState title="Everything is sorted." body="New transactions wait here until you say what they were for." actions={<Button onClick={clear}>See them all</Button>} />
    : f.show === "twice" && !f.accountId && !f.category && !f.text.trim() ? <EmptyState title="Nothing looks counted twice." body="WP checks the bank's lines against your invoices, vendor payments and what you've typed in." actions={<Button onClick={clear}>See them all</Button>} />
    : filtered ? <EmptyState icon="search" title="Nothing matches." body="Try another range, or clear the filters." actions={<Button onClick={clear}>Clear the filters</Button>} />
    : <EmptyState icon="wallet" title="No transactions in this range." body="Bring in a file from your bank, or add one yourself. Paid invoices and vendor payments show up on their own." actions={<Button variant="primary" onClick={importFile}>Bring in a bank file</Button>} />;
  return (
    <>
      <p className="bgt-sum" role="status"><b>{plural(t.total, "transaction")}</b><span>{exact(t.inCents)} in</span><span>{exact(t.outCents)} out</span>{t.unsorted.count > 0 && <span>{t.unsorted.count} to sort, not counted yet</span>}</p>
      {offer ? (
        <div className="nl-bar bgt-offer" role="status"><Icon name="repeat" size={16} /><span>Always put “{offer.words}” under {offer.name}?</span><span className="sp" /><Button size="sm" variant="ghost" onClick={() => setOffer(null)}>No</Button><Button size="sm" loading={busy} onClick={() => void always()}>Yes, always</Button></div>
      ) : ready.length > 1 && (
        <div className="nl-bar bgt-offer"><Icon name="check-circle" size={16} /><span>WP has a suggestion for {ready.length} of these.</span><span className="sp" /><Button size="sm" loading={busy} onClick={() => void acceptAll()}>Accept them all</Button></div>
      )}
      <div className="bgt-list" aria-label="Transactions">
        <div className="bgt-th"><span>Day</span><span>Who</span><span>Category</span><span>Account and project</span><span className="r">Amount</span></div>
        {t.rows.map((x) => <Line key={x.key} x={x} setup={setup} file={file} open={open} />)}
      </div>
      {t.total > t.rows.length && (limit < 1000 ? <div className="bgt-more"><Button onClick={() => setLimit(limit === STEP ? 500 : 1000)}>Show more</Button><span className="wp-small secondary">{t.rows.length} of {t.total.toLocaleString("en-US")}</span></div>
        : <p className="wp-small secondary bgt-note">The first 1,000 of {t.total.toLocaleString("en-US")} are shown. The totals count them all. Pick a shorter range or search to see the rest.</p>)}
    </>
  );
}

function Line({ x, setup, file, open }: { x: Row; setup: Setup; file: (x: Row, c: string | null) => Promise<void>; open: (id: string) => void }) {
  const cat = setup.categories.find((c) => c.key === x.category), where = [x.account, x.project?.name].filter(Boolean).join(" · ");
  const who = <><b>{x.payee}</b>{x.files > 0 && <Icon name="attach" size={14} label={plural(x.files, "receipt")} />}{x.detail && <small>{x.detail}</small>}</>;
  return (
    <div className={`bgt-tr${x.unsorted ? " open" : ""}`}>
      <span className="d">{day(x.day)}</span>
      {x.id ? <button type="button" className="p" onClick={() => open(x.id!)}>{who}</button> : x.to ? <a className="p" {...linkProps(x.to)}>{who}</a> : <span className="p">{who}</span>}
      <span className="c">
        {!x.id ? <span className="secondary">{cat?.name}</span>
          : x.paired ? <button type="button" className="bgt-pair" onClick={() => open(x.id!)}><StatusChip tone="neutral">Already counted</StatusChip>{x.feeCents > 0 && <span className="wp-small secondary">{exact(x.feeCents)} fee</span>}</button>
          : x.twice || x.broken ? <button type="button" className="bgt-pair" onClick={() => open(x.id!)}><StatusChip tone="warning">{x.twice === "paid" ? "Counted already?" : x.twice ? "Here twice?" : "Payment is gone"}</StatusChip>{cat && <span className="wp-small secondary">{cat.name}</span>}</button>
          : <><CatSelect label={`Category for ${x.payee}`} cats={setup.categories} cents={x.cents} value={x.unsorted ? null : x.category} onChange={(k) => void file(x, k)} />
            {x.guess && <button type="button" className="nl-pill bgt-guess" onClick={() => void file(x, x.guess)}>{setup.categories.find((c) => c.key === x.guess)?.name}?</button>}
            {x.inLedger && <button type="button" className="bgt-pair" onClick={() => open(x.id!)}><StatusChip tone="warning">In the Ledger too?</StatusChip></button>}</>}
      </span>
      <span className="w secondary">{where}</span>
      <span className={`${amountClass(x.cents)} m r`}>{signed(x.cents)}</span>
    </div>
  );
}
