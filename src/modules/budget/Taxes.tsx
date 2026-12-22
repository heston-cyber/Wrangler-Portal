// Budget › Taxes (B3): the year on Schedule C's lines, mileage, what to set aside, and the accountant's file. It adds up
// what's recorded and says so: it files nothing and doesn't stand in for a CPA.
import { Fragment, useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Button, Card, Checkbox, DialogHeader, IconButton, SectionHead, Segmented, SkeletonRows, TextField } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Modal, useConfirm, useToast } from "../../ui/kit";
import { linkProps } from "../../lib/router";
import { errText } from "../../lib/errText";
import { DateInput } from "../../ui/pickers";
import { mileRate } from "../../../convex/lib/money";
import { accountantZip } from "../../lib/budgetCsv";
import { Cancel, Frame, ProjectSelect, RangeBoundary, Stat, TZ, day, download, exact, plural, today, usd, type Show } from "./common";

type Data = NonNullable<ReturnType<typeof useQuery<typeof api.budgetTax.taxes>>>;
type Trip = Data["trips"][number];
const SUB = "Your year by tax line, ready for your accountant.";

export default function Taxes() {
  const now = +today().slice(0, 4), [year, setYear] = useState(now), [toast, show] = useToast(), [want, setWant] = useState(false);
  return (
    <Frame tab="taxes" sub={SUB} actions={<>
      <select className="input bgt-year" aria-label="Year" value={year} onChange={(e) => { setYear(+e.target.value); setWant(false); }}>{[0, 1, 2, 3, 4].map((n) => <option key={n} value={now - n}>{now - n}</option>)}</select>
      <Button variant="primary" icon="download" loading={want} onClick={() => setWant(true)}>For your accountant</Button></>}>
      <div className="nl-bar bgt-wrap"><Icon name="info" size={16} /><span>WP adds up what you've recorded. It doesn't file your taxes or replace your accountant, so have them check it.</span></div>
      <RangeBoundary of={String(year)}><Year year={year} show={show} />{want && <Accountant year={year} done={(m) => { setWant(false); if (m) show(m); }} />}</RangeBoundary>
      {toast}
    </Frame>
  );
}

/** Reads the year's lines once, makes the zip, and goes. */
function Accountant({ year, done }: { year: number; done: (m?: string) => void }) {
  const d = useQuery(api.budgetTax.forAccountant, { year, tz: TZ }), brand = useQuery(api.business.brand), log = useMutation(api.budgetTax.logExport), made = useRef(false);
  useEffect(() => {
    if (!d || brand === undefined || made.current) return;
    made.current = true;
    try { const f = accountantZip(d, brand?.[0]?.name ?? "business"); download(f.name, f.type, f.bytes); void log({ year }).catch(() => {}); done(`Downloaded ${f.name}.`); } catch (e) { done(errText(e)); }
  }, [d, brand, year, log, done]);
  return null;
}

function Year({ year, show }: { year: number; show: Show }) {
  const t = useQuery(api.budgetTax.taxes, { year, tz: TZ }), set = useMutation(api.budget.saveSettings), setup = useQuery(api.budget.setup, {}), [trip, setTrip] = useState<Trip | "new" | null>(null), [all, setAll] = useState(false), [ask, confirmNode] = useConfirm(), removeTrip = useMutation(api.budgetTax.removeTrip);
  const [pct, setPct] = useState<string | null>(null);
  if (!t) return <Card label="Adding up the year"><SkeletonRows n={7} label="Adding up the year" /></Card>;
  const list = (more: string) => linkProps(`/budget/transactions?from=${year}-01-01&to=${year}-12-31${more}`);
  const savePct = async () => { const n = Number(pct); if (!pct?.trim() || n === t.setAsidePct) { setPct(null); return; } try { await set({ setAsidePct: n }); show("Saved."); } catch (e) { show(errText(e)); } setPct(null); };
  const setCar = async (car: "miles" | "actual") => { try { await set({ car }); show(car === "miles" ? "Your miles count, and car costs don't." : "Car costs count, and your miles don't."); } catch (e) { show(errText(e)); } };
  const drop = async (x: Trip) => { if (await ask({ title: "Remove this drive?", body: `${x.miles10 / 10} miles on ${day(x.day)}: ${x.purpose}.`, yes: "Remove" })) void removeTrip({ id: x._id }).then(() => show("Removed."), (e) => show(errText(e))); };
  const checks = [
    t.unsorted.count > 0 && { key: "u", to: "&show=unsorted", text: `${plural(t.unsorted.count, "transaction")} not sorted yet`, sub: `${[t.unsorted.outCents ? `${exact(t.unsorted.outCents)} out` : "", t.unsorted.inCents ? `${exact(t.unsorted.inCents)} in` : ""].filter(Boolean).join(" and ")}, not in these totals` },
    t.twice.count > 0 && { key: "t", to: "&show=twice", text: `${plural(t.twice.count, "transaction")} may be counted twice`, sub: `${exact(t.twice.cents)}. Say whether ${t.twice.count === 1 ? "it's" : "they're"} money WP already has` },
    t.noReceipt.count > 0 && { key: "r", to: "&show=receipt", text: `${plural(t.noReceipt.count, "expense")} without a receipt`, sub: t.noReceipt.over75 ? `${t.noReceipt.over75} of them ${t.noReceipt.over75 === 1 ? "is" : "are"} $75 or more, where the IRS wants one` : "None is $75 or more" },
  ].filter((x) => x !== false);
  const trips = all ? t.trips : t.trips.slice(0, 8);
  return (
    <>
      <div className="pov-stats ov-tiles rp-tiles">
        <Stat label="Income" n={usd(t.incomeCents)} sub="Paid to you" /><Stat label="Write-offs" n={usd(t.deductionCents)} sub={t.miles.cents && t.car === "miles" ? `${usd(t.miles.cents)} of it is mileage` : "By tax line"} />
        <Stat label="Profit" n={usd(t.netCents)} sub="Income less write-offs" /><Stat label="Set aside" n={usd(t.setAsideLeftCents)} sub={t.taxPaidCents > 0 ? `${usd(t.setAsideCents)} less ${usd(t.taxPaidCents)} paid` : `${t.setAsidePct}% of profit`} />
      </div>
      <div className="rp-grid">
        <div className="rp-main">
          <Card label="By tax line" head={<SectionHead label="Schedule C, line by line" />}>
            {!t.income.length && !t.deductions.length ? <p className="wp-small secondary bgt-pad">Nothing is sorted in {year} yet.</p> : (
              <div className="bgt-tax" role="table" aria-label={`${year} by Schedule C line`}>
                {[["Income", t.income, t.incomeCents] as const, ["Write-offs", t.deductions, t.deductionCents] as const].map(([name, rows, sum]) => rows.length > 0 && (
                  <Fragment key={name}>
                    <div className="g" role="row"><span role="rowheader">{name}</span><b role="cell">{exact(sum)}</b></div>
                    {rows.map((l) => (
                      <Fragment key={l.line}>
                        <div className="l" role="row"><span role="rowheader"><i>{l.line}</i>{l.name}</span><b role="cell">{exact(l.cents)}</b></div>
                        {(l.parts.length > 1 || l.parts[0]?.note || l.parts[0]?.name !== l.name) && l.parts.map((p) => (
                          <div key={p.key} className="p" role="row"><span role="rowheader">{p.key === "miles" ? p.name : <a {...list(`&category=${encodeURIComponent(p.key)}`)}>{p.name}</a>}{p.note && <small> {p.note}{p.cents !== p.spentCents ? `, ${exact(p.spentCents)} spent` : ""}</small>}</span><span role="cell">{exact(p.cents)}</span></div>
                        ))}
                      </Fragment>
                    ))}
                  </Fragment>
                ))}
                <div className="g t" role="row"><span role="rowheader">Profit</span><b role="cell">{exact(t.netCents)}</b></div>
              </div>
            )}
          </Card>
        </div>
        <div className="rp-side">
          {checks.length > 0 && <Card label="Before you send it" head={<SectionHead label="Before you send it" count={checks.length} />}>
            {checks.map((c) => <a key={c.key} className="wp-row" {...list(c.to)}><Icon name="alert" size={20} className="lead-icon" /><span className="txt"><span className="ttl"><span>{c.text}</span></span><span className="meta bgt-wrapmeta">{c.sub}</span></span><Icon name="chevron-right" size={16} className="chev" /></a>)}
          </Card>}
          <Card label="Set aside for taxes" head={<SectionHead label="Set aside for taxes" />}>
            <div className="rp-body">
              <label className="bgt-pct"><span>Share of profit</span><span className="box"><input className="input" inputMode="decimal" aria-label="Share of profit to set aside, in percent" value={pct ?? String(t.setAsidePct)} onChange={(e) => setPct(e.target.value.replace(/[^\d.]/g, ""))} onBlur={() => void savePct()} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />%</span></label>
              <dl className="rp-sum bgt-aside"><dt>For {year}</dt><dd>{exact(t.setAsideCents)}</dd><dt>Tax payments recorded</dt><dd>{exact(t.taxPaidCents)}</dd><dt className="strong">Still to keep</dt><dd className="strong">{exact(t.setAsideLeftCents)}</dd></dl>
              <p className="wp-small secondary">A rule of thumb, not your tax bill. Ask your accountant which share fits you.</p>
            </div>
          </Card>
        </div>
      </div>
      <Card label="Mileage" head={<SectionHead label="Mileage" count={t.trips.length || undefined} action={<Button size="sm" variant="ghost" icon="plus" onClick={() => setTrip("new")}>Add a drive</Button>} />}>
        <div className="bgt-miles">
          <div><b>{(t.miles.miles10 / 10).toLocaleString("en-US")} miles</b><span className="secondary">{exact(t.miles.cents)}{t.miles.rows.length ? ` at ${t.miles.rows.map((m) => `${m.rate / 10}¢`).join(" and ")} a mile` : ""}{t.miles.rows.some((m) => !m.final) && " (last year's rate until the IRS posts the new one)"}</span></div>
          <Segmented label="What to write off for the car" value={t.car} onChange={(k) => void setCar(k)} items={[{ key: "miles", label: "Miles" }, { key: "actual", label: "Actual costs" }]} />
        </div>
        {t.trips.length ? <div className="bgt-list bgt-trips">{trips.map((x) => (
          <div key={x._id} className="bgt-tr"><span className="d">{day(x.day)}</span><button type="button" className="p" onClick={() => setTrip(x)}><b>{x.purpose}</b><small>{[x.from && x.to ? `${x.from} to ${x.to}` : x.to ?? x.from, x.project?.name].filter(Boolean).join(" · ")}</small></button><span className="m r">{(x.miles10 / 10).toLocaleString("en-US")} mi<small>{exact(x.cents)}</small></span><span className="x"><IconButton bare icon="close" iconSize={16} label={`Remove the drive on ${day(x.day)}`} onClick={() => void drop(x)} /></span></div>
        ))}{t.trips.length > trips.length && <div className="bgt-more"><Button size="sm" onClick={() => setAll(true)}>Show all {t.trips.length}</Button></div>}</div>
          : <p className="wp-small secondary bgt-pad">Write down the miles you drive for work: the day, how far and what for. That's what the IRS asks to see.</p>}
        <p className="wp-small secondary bgt-pad">You write off your miles or what the car cost, never both. The first year you use a car decides what you can pick later, so check with your accountant before you switch.</p>
      </Card>
      {trip && setup && <TripDialog trip={trip === "new" ? null : trip} canProjects={setup.canProjects} onClose={() => setTrip(null)} show={show} />}
      {confirmNode}
    </>
  );
}

function TripDialog({ trip, canProjects, onClose, show }: { trip: Trip | null; canProjects: boolean; onClose: () => void; show: Show }) {
  const save = useMutation(api.budgetTax.saveTrip), [f, setF] = useState({ day: trip?.day ?? today(), miles: trip ? String(trip.miles10 / 10) : "", round: false, purpose: trip?.purpose ?? "", from: trip?.from ?? "", to: trip?.to ?? "", projectId: (trip?.project?._id ?? null) as string | null });
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), miles = Number(f.miles.replace(/,/g, "")), total = miles * (f.round ? 2 : 1), rate = mileRate(f.day);
  return (
    <Modal onClose={onClose} label={trip ? "A drive" : "Add a drive"} width={560}>
      <form className="crm-dialog" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        try { await save({ ...(trip ? { id: trip._id } : {}), day: f.day, miles, ...(f.round ? { roundTrip: true } : {}), purpose: f.purpose, from: f.from, to: f.to, ...(canProjects ? { projectId: f.projectId } : {}) }); show(trip ? "Saved." : "Added."); onClose(); } catch (x) { setError(errText(x)); setBusy(false); }
      }}>
        <DialogHeader title={trip ? "Change this drive" : "Add a drive"} onClose={onClose} />
        <div className="crm-grid2">
          <label className="wp-field"><span className="wp-field-label">Day</span><DateInput value={f.day} max={today()} onChange={(e) => setF({ ...f, day: e.target.value })} /></label>
          <TextField label="Miles" inputMode="decimal" value={f.miles} placeholder="0" onChange={(e) => setF({ ...f, miles: e.target.value })} autoFocus={!trip} />
          <TextField label="From" value={f.from} maxLength={100} placeholder="Office" onChange={(e) => setF({ ...f, from: e.target.value })} /><TextField label="To" value={f.to} maxLength={100} placeholder="The shoot" onChange={(e) => setF({ ...f, to: e.target.value })} />
        </div>
        <TextField label="What it was for" value={f.purpose} maxLength={160} placeholder="Shoot day at the client's" onChange={(e) => setF({ ...f, purpose: e.target.value })} />
        <ProjectSelect can={canProjects} value={f.projectId} name={trip?.project?.name} onChange={(id) => setF({ ...f, projectId: id })} />
        <Checkbox checked={f.round} onChange={(round) => setF({ ...f, round })} label="There and back" hint="Doubles the miles." />
        {total > 0 && <p className="wp-small secondary" role="status">{total.toLocaleString("en-US", { maximumFractionDigits: 1 })} miles{rate ? `, about ${exact(Math.round(total * rate.rate / 10))} at ${rate.rate / 10}¢ a mile` : ""}.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="dfoot"><Cancel onClick={onClose} /><Button variant="primary" type="submit" loading={busy} disabled={!(miles > 0) || !f.purpose.trim() || !f.day}>{trip ? "Save" : "Add it"}</Button></div>
      </form>
    </Modal>
  );
}
