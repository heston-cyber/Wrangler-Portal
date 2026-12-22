// Budget's front door: which page an address opens, the Overview, Budgets and Recurring (D241, B1 and B3).
import { Suspense, useState } from "react";
import { lazy } from "../../lib/lazy";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { addDays, addMonths, monthEnd } from "../../../convex/lib/money";
import { Button, ButtonLink, Card, EmptyState, IconButton, SectionHead, SkeletonRows, StatusChip } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { useToast } from "../../ui/kit";
import { linkProps, useLocation } from "../../lib/router";
import { errText } from "../../lib/errText";
import { MoneyInput } from "../payments/common";
import { monthLabel } from "../payments/ReportsWidgets";
import { Frame, Meter, PACE, PickRange, RangeBar, RangeBoundary, Stat, TZ, ViewAs, day, exact, inWords, plural, today, usd, useRange, type Range, type Show } from "./common";
import { EntryDialog } from "./Entry";
import { ImportDialog } from "./Import";

const Transactions = lazy(() => import("./Transactions"));
const Taxes = lazy(() => import("./Taxes"));
const SetUp = lazy(() => import("./SetUp"));

export default function Budget() {
  const { path, search } = useLocation(), page = path.split("/")[2] ?? "";
  if (page === "transactions") return <Suspense fallback={null}><Transactions key={search} /></Suspense>;
  if (page === "budgets") return <Budgets />;
  if (page === "recurring") return <Recurring />;
  if (page === "taxes") return <Suspense fallback={null}><Taxes /></Suspense>;
  if (page === "setup") return <Suspense fallback={null}><SetUp /></Suspense>;
  return <Overview />;
}

const listAt = (r: Range, more = "") => `/budget/transactions?from=${r.from}&to=${r.to}${more}`;

// ---------- Overview ----------
function Overview() {
  const r = useRange("month"), s = useQuery(api.budget.setup, {}), [toast, show] = useToast();
  const [open, setOpen] = useState<null | "add" | "import">(null);
  return (
    <Frame tab="overview" sub="What came in, where it went and what's left."
      actions={<><Button icon="upload" onClick={() => setOpen("import")} disabled={!s}>Bring in a bank file</Button><Button variant="primary" icon="plus" onClick={() => setOpen("add")} disabled={!s}>Add a transaction</Button></>}>
      <RangeBar r={r} />
      {r.ok ? <RangeBoundary of={JSON.stringify(r.range)}><OverviewBody range={r.range} importFile={() => setOpen("import")} /></RangeBoundary> : <PickRange />}
      {open === "add" && s && <EntryDialog setup={s} onClose={() => setOpen(null)} show={show} />}
      {open === "import" && s && <ImportDialog setup={s} onClose={() => setOpen(null)} />}
      {toast}
    </Frame>
  );
}
function OverviewBody({ range, importFile }: { range: Range; importFile: () => void }) {
  const o = useQuery(api.budget.overview, { ...range, tz: TZ }), [table, setTable] = useState(false);
  if (o === undefined) return <><div className="pov-stats ov-tiles rp-tiles" aria-hidden>{[0, 1, 2, 3].map((i) => <div key={i} className="pov-stat prod-tile"><SkeletonRows n={1} /></div>)}</div><Card label="Loading"><SkeletonRows n={5} /></Card></>;
  if (o === null) return null;
  if (o.empty) return <EmptyState icon="wallet" title="Nothing here yet." body="Bring in a file from your bank to see where your money goes. Paid invoices and vendor payments show up on their own." actions={<Button variant="primary" onClick={importFile}>Bring in a bank file</Button>} />;
  const spent = o.byCategory.filter((c) => c.group === "expense"), came = o.byCategory.filter((c) => c.group === "income"), left = o.unsorted, n = left.count;
  return (
    <>
      <div className="pov-stats ov-tiles rp-tiles">
        <Stat label="Money in" n={usd(o.inCents)} sub={o.invoiceCents ? `${usd(o.invoiceCents)} from invoices` : inWords(range)} />
        <Stat label="Money out" n={usd(o.outCents)} sub={inWords(range)} />
        <Stat label="What's left" n={usd(o.leftCents)} sub={o.leftCents < 0 ? "More went out than came in" : "Before taxes"} />
        <Stat label="To sort" n={n} sub={n ? "Not counted until you do" : "Everything is sorted"} {...(n ? { to: listAt(range, "&show=unsorted"), link: "Sort them" } : {})} />
      </div>
      {o.twice.count > 0 && <a className="nl-bar" {...linkProps(listAt(range, "&show=twice"))}><Icon name="alert" size={16} /><span>{plural(o.twice.count, "transaction")} may be counted twice, {exact(o.twice.cents)} in all. Have a look.</span><span className="sp" /><Icon name="chevron-right" size={14} /></a>}
      <div className="rp-grid">
        <div className="rp-main">
          <Card label="Money in and out by month" head={<SectionHead label="In and out by month" action={<ViewAs table={table} set={setTable} />} />}>
            <div className="rp-body">{table ? <MonthsTable months={o.months} /> : <InOut months={o.months} />}</div>
          </Card>
          <Card label="Where it went" head={<SectionHead label="Where it went" />}>
            <div className="rp-body">{spent.length ? <Rows range={range} rows={spent} /> : <p className="wp-small secondary">No sorted spending in this range.</p>}</div>
          </Card>
        </div>
        <div className="rp-side">
          <Card label="Budgets this month" head={<SectionHead label={`Budgets, ${monthLabel(o.month, false)}`} action={<ButtonLink size="sm" variant="ghost" to="/budget/budgets" iconEnd={false}>{o.budgets.length ? "All" : "Set them"}</ButtonLink>} />}>
            <div className="rp-body">
              {!o.budgets.length && <p className="wp-small secondary">Give a category an amount for the month and WP tells you how much of it is used.</p>}
              {o.budgets.slice(0, 6).map((b) => (
                <div key={b.key} className="bgt-line"><span className="t"><span className="n">{b.name}</span>{PACE[b.pace] && <StatusChip tone={PACE[b.pace].tone}>{PACE[b.pace].text}</StatusChip>}</span><span className="v">{usd(b.spentCents)} of {usd(b.budgetCents)}</span><Meter used={b.spentCents} of={b.budgetCents} pace={b.pace} /></div>
              ))}
            </div>
          </Card>
          <Card label="Where it came from" head={<SectionHead label="Where it came from" />}>
            <div className="rp-body">{came.length ? <Rows range={range} rows={came} /> : <p className="wp-small secondary">No money in for this range.</p>}</div>
          </Card>
        </div>
      </div>
      <p className="wp-small secondary bgt-note">Income is what was paid on your invoices, the same as Reports, plus anything else you've sorted as money in. Transfers, card payments and personal lines never count.</p>
    </>
  );
}
/** A category, a bar for its share of the biggest, its amount; each opens its transactions. */
function Rows({ rows, range }: { rows: Array<{ key: string; name: string; cents: number }>; range: Range }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.cents)));
  return (
    <div className="rp-bars bgt-bars">
      {rows.map((r) => (
        <a key={r.key} className={`rp-bar${r.cents < 0 ? " neg" : ""}`} {...linkProps(listAt(range, `&category=${encodeURIComponent(r.key)}`))} title={`${r.name}: ${exact(r.cents)}`}>
          <span className="name">{r.name}</span><span className="track"><i style={{ width: `${Math.max(2, (Math.abs(r.cents) / max) * 100)}%` }} /></span><b>{usd(r.cents)}</b>
        </a>
      ))}
    </div>
  );
}
type Month = { month: string; inCents: number; outCents: number };
/** Two columns a month: in (the accent) and out (grey), one scale. */
function InOut({ months }: { months: Month[] }) {
  const [at, setAt] = useState<number | null>(null), max = Math.max(1, ...months.flatMap((m) => [m.inCents, m.outCents])), h = (c: number) => `${c > 0 ? Math.max(2, (c / max) * 100) : 0}%`;
  return (
    <>
      <div className="bgt-legend"><span><i className="in" />In</span><span><i className="out" />Out</span></div>
      <div className="rp-cols bgt-cols" role="group" aria-label="Money in and out by month" onMouseLeave={() => setAt(null)}>
        {months.map((m, i) => (
          <div key={m.month} className={`rp-col${at === i ? " on" : ""}`} tabIndex={0} onMouseEnter={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} aria-label={`${monthLabel(m.month, false)}: ${exact(m.inCents)} in, ${exact(m.outCents)} out`}>
            <span className="two"><span className="bar in" style={{ height: h(m.inCents) }} /><span className="bar out" style={{ height: h(m.outCents) }} /></span>
            <span className="lbl">{monthLabel(m.month, true)}</span>
            {at === i && <span className="tip" role="tooltip"><b>{monthLabel(m.month, false)}</b><span>{exact(m.inCents)} in</span><span>{exact(m.outCents)} out</span><span>{exact(m.inCents - m.outCents)} left</span></span>}
          </div>
        ))}
      </div>
    </>
  );
}
const MonthsTable = ({ months }: { months: Month[] }) => (
  <div className="rp-table"><table className="wp-table bgt-table"><thead><tr><th>Month</th><th className="num">In</th><th className="num">Out</th><th className="num">Left</th></tr></thead>
    <tbody>{months.map((m) => <tr key={m.month}><td>{monthLabel(m.month, false)}</td><td className="num">{exact(m.inCents)}</td><td className="num">{exact(m.outCents)}</td><td className="num">{exact(m.inCents - m.outCents)}</td></tr>)}</tbody></table></div>
);

// ---------- Budgets ----------
function Budgets() {
  const [month, setMonth] = useState(today().slice(0, 7)), [toast, show] = useToast();
  return (
    <Frame tab="budgets" sub="An amount for the month, and how much of it is used.">
      <div className="bgt-step" role="group" aria-label="Month">
        <IconButton icon="chevron-left" label="The month before" onClick={() => setMonth(addMonths(month, -1))} /><b aria-live="polite">{monthLabel(month, false)}</b><IconButton icon="chevron-right" label="The month after" onClick={() => setMonth(addMonths(month, 1))} />
        {month !== today().slice(0, 7) && <Button size="sm" variant="ghost" onClick={() => setMonth(today().slice(0, 7))}>This month</Button>}
      </div>
      <RangeBoundary of={month}><BudgetsBody month={month} show={show} /></RangeBoundary>
      {toast}
    </Frame>
  );
}
type Cat = NonNullable<ReturnType<typeof useQuery<typeof api.budget.budgets>>>["cats"][number];
function BudgetsBody({ month, show }: { month: string; show: Show }) {
  const b = useQuery(api.budget.budgets, { month, tz: TZ });
  if (b === undefined) return <Card label="Loading"><SkeletonRows n={6} /></Card>;
  if (b === null) return null;
  const set = b.cats.filter((c) => c.budgetCents), rest = b.cats.filter((c) => !c.budgetCents).sort((x, y) => (y.spentCents || y.usualCents) - (x.spentCents || x.usualCents)), left = b.budgetCents - b.spentCents;
  const range = { from: `${month}-01`, to: monthEnd(month) };
  return (
    <>
      <div className="pov-stats ov-tiles rp-tiles bgt-3">
        <Stat label="Budgeted" n={usd(b.budgetCents)} sub={plural(set.length, "category", "categories")} />
        <Stat label="Used" n={usd(b.spentCents)} sub={b.budgetCents ? `${Math.round((b.spentCents / b.budgetCents) * 100)}% of it` : "Set a budget below"} />
        <Stat label={left < 0 ? "Over by" : "Left"} n={usd(Math.abs(left))} sub={b.otherCents ? `${usd(b.otherCents)} more was spent outside a budget` : "Nothing spent outside a budget"} />
      </div>
      {b.unsorted.count > 0 && <a className="nl-bar" {...linkProps(listAt(range, "&show=unsorted"))}><Icon name="info" size={16} /><span>{plural(b.unsorted.count, "transaction")} this month {b.unsorted.count === 1 ? "isn't" : "aren't"} sorted yet, so {b.unsorted.count === 1 ? "it isn't" : "they aren't"} counted here.</span><span className="sp" /><Icon name="chevron-right" size={14} /></a>}
      {set.length > 0 && <Card label="Budgets" head={<SectionHead label="Budgets" count={set.length} />}><div className="bgt-budgets">{set.map((c) => <BudgetRow key={`${c.key}.${month}`} c={c} month={month} range={range} show={show} />)}</div></Card>}
      <Card label="No budget yet" head={<SectionHead label="No budget yet" count={rest.length} />}><div className="bgt-budgets">{rest.map((c) => <BudgetRow key={`${c.key}.${month}`} c={c} month={month} range={range} show={show} />)}</div></Card>
      <p className="wp-small secondary bgt-note">A budget starts in the month you set it and carries on until you change it. Months before it stay as they were. Clear the amount to stop one. "Usually" is what the three months before averaged.</p>
    </>
  );
}
function BudgetRow({ c, month, range, show }: { c: Cat; month: string; range: Range; show: Show }) {
  const save = useMutation(api.budget.saveBudget), [cents, setCents] = useState(c.budgetCents), [busy, setBusy] = useState(false), over = c.spentCents - c.budgetCents;
  const go = async (v: number) => {
    if (v === c.budgetCents || busy) return;
    setBusy(true);
    try { await save({ category: c.key, month, cents: v }); show(v ? `${c.name}: ${usd(v)} a month from ${monthLabel(month, false)} on.` : `No budget for ${c.name} from ${monthLabel(month, false)} on.`); } catch (e) { setCents(c.budgetCents); show(errText(e)); }
    setBusy(false);
  };
  const chip = c.pace ? PACE[c.pace] : null, usual = Math.ceil(c.usualCents / 1000) * 1000;
  return (
    <div className="bgt-budget">
      <a className="n" {...linkProps(listAt(range, `&category=${encodeURIComponent(c.key)}`))}><b>{c.name}</b>{chip && <StatusChip tone={chip.tone}>{chip.text}</StatusChip>}</a>
      <span className="u">{c.budgetCents ? <>{exact(c.spentCents)} used · {over > 0 ? `${exact(over)} over` : `${exact(-over)} left`}</> : c.spentCents ? `${exact(c.spentCents)} spent` : "Nothing spent"}{c.usualCents > 0 && ` · usually ${usd(c.usualCents)}`}</span>
      {c.budgetCents > 0 && <Meter used={c.spentCents} of={c.budgetCents} pace={c.pace} />}
      <span className="a" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) void go(cents); }} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLElement).blur(); }}>
        {!c.budgetCents && !cents && usual > 0 && <button type="button" className="nl-pill" onClick={() => { setCents(usual); void go(usual); }}>Use {usd(usual)}</button>}
        <MoneyInput label={`${c.name}, a month`} value={cents} onChange={setCents} placeholder="0" />
      </span>
    </div>
  );
}

// ---------- Recurring ----------
type Bill = NonNullable<ReturnType<typeof useQuery<typeof api.budgetTax.recurring>>>["bills"][number];
function Recurring() {
  const r = useQuery(api.budgetTax.recurring, { tz: TZ }), set = useMutation(api.budgetTax.setBill), [toast, show] = useToast();
  const mark = async (key: string, bill: boolean, name: string) => { try { await set({ key, bill }); show(bill ? `${name} is back.` : `${name} is left out.`); } catch (e) { show(errText(e)); } };
  if (!r) return <Frame tab="recurring" sub="Bills and subscriptions WP found in your spending."><Card label="Loading"><SkeletonRows n={5} /></Card></Frame>;
  const live = r.bills.filter((b) => !b.ended).sort((a, b) => (a.nextDay < b.nextDay ? -1 : 1)), ended = r.bills.filter((b) => b.ended), soon = addDays(r.today, 30);
  return (
    <Frame tab="recurring" sub="Bills and subscriptions WP found in your spending.">
      {!r.bills.length && !r.hidden.length
        ? <EmptyState icon="repeat" title="No bills found yet." body="Once a few months of transactions are in, the ones that come back on a schedule show up here with what they cost a year." actions={<ButtonLink variant="primary" to="/budget/setup">Bring in a bank file</ButtonLink>} />
        : <>
          <div className="pov-stats ov-tiles rp-tiles bgt-3">
            <Stat label="A month" n={usd(r.monthCents)} sub="Averaged over the year" /><Stat label="A year" n={usd(r.yearCents)} sub={plural(live.length, "bill")} /><Stat label="Due in the next 30 days" n={usd(r.dueCents)} sub={plural(live.filter((b) => b.nextDay <= soon).length, "bill")} />
          </div>
          <Card label="Bills" head={<SectionHead label="Coming up" count={live.length} />}>{live.length ? <Bills rows={live} mark={mark} /> : <p className="wp-small secondary bgt-pad">Nothing is due.</p>}</Card>
          {ended.length > 0 && <Card label="Looks stopped" head={<SectionHead label="Looks stopped" count={ended.length} />}><Bills rows={ended} mark={mark} ended /></Card>}
          {r.hidden.length > 0 && <Card label="Left out" head={<SectionHead label="Left out" count={r.hidden.length} />}><div className="bgt-budgets">{r.hidden.map((h) => <div key={h.key} className="bgt-out"><span>{h.payee}</span><Button size="sm" variant="ghost" onClick={() => void mark(h.key, true, h.payee)}>Put it back</Button></div>)}</div></Card>}
          <p className="wp-small secondary bgt-note">WP finds these from the last two years of transactions: the same payee, a steady amount, on a schedule. Nothing here pays or cancels a bill.</p>
        </>}
      {toast}
    </Frame>
  );
}
function Bills({ rows, mark, ended }: { rows: Bill[]; mark: (key: string, bill: boolean, name: string) => Promise<void>; ended?: boolean }) {
  const back = { from: `${+today().slice(0, 4) - 1}-01-01`, to: `${today().slice(0, 4)}-12-31` };
  return (
    <div className="bgt-list bgt-bills">
      <div className="bgt-th"><span>{ended ? "Last paid" : "Next"}</span><span>Who</span><span>Category</span><span className="r">Each time</span><span className="r">A year</span><span /></div>
      {rows.map((b) => (
        <div key={b.key} className="bgt-tr">
          <span className="d">{day(ended ? b.lastDay : b.nextDay)}</span>
          <a className="p" {...linkProps(listAt(back, `&text=${encodeURIComponent(b.payee)}`))}><b>{b.payee}</b><small>{b.often}{b.changedFrom !== null && ` · ${b.lastCents > b.changedFrom ? "up" : "down"} from ${exact(b.changedFrom)}`}</small></a>
          <span className="c secondary">{b.categoryName ?? "Not sorted"}</span><span className="m r">{exact(b.lastCents)}</span><span className="y r secondary">{usd(b.yearCents)}<i> a year</i></span>
          <span className="x"><IconButton bare icon="close" iconSize={16} label={`${b.payee} isn't a bill`} onClick={() => void mark(b.key, false, b.payee)} /></span>
        </div>
      ))}
    </div>
  );
}
