// Bringing in a bank's file (B2). The file is read here in the browser (convex/lib/bankFile.ts) and never uploaded: only
// the day, amount and words of each line go to the server. What it would do is shown first, and it can be undone after.
import { useMemo, useRef, useState } from "react";
import { useMutation, useQueries } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { MAX_FILE_BYTES, MAX_IMPORT, csvRows, looksFlipped, notRight, readBankFile, stretches, type CsvLayout, type FileAccount } from "../../../convex/lib/bankFile";
import { Button, Checkbox, DialogHeader, SkeletonRows, TextField } from "../../ui/wp";
import { Icon } from "../../ui/Icon";
import { Modal } from "../../ui/kit";
import { navigate } from "../../lib/router";
import { errText } from "../../lib/errText";
import { DateInput } from "../../ui/pickers";
import { Cancel, TZ, amountClass, day, plural, signed, type Setup } from "./common";

export const KINDS = [["checking", "Checking"], ["savings", "Savings"], ["card", "Credit card"], ["cash", "Cash"], ["other", "Other"]] as const;
type Kind = (typeof KINDS)[number][0];
type Picked = { name: string; accounts?: FileAccount[]; layout?: CsvLayout };
type Done = { added: number; filled: number; skipped: number; sorted: number; paired: number; from: string; to: string };

/** Banks still write some files in the old Windows letters; read as UTF-8 those would turn "é" into a question mark. */
async function textOf(f: File) {
  const b = await f.arrayBuffer();
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return new TextDecoder("windows-1252").decode(b); }
}

export function ImportDialog({ setup, onClose, accountId }: { setup: Setup; onClose: () => void; accountId?: string }) {
  const [file, setFile] = useState<Picked | null>(null), [error, setError] = useState<string | null>(null), [over, setOver] = useState(false), input = useRef<HTMLInputElement>(null);
  const read = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    if (f.size > MAX_FILE_BYTES) { setError("That file is over 5 MB. Pick a shorter range at your bank."); return; }
    const p = readBankFile(f.name, await textOf(f));
    if (!p.ok) setError(p.error); else setFile(p.format === "ofx" ? { name: f.name, accounts: p.accounts } : { name: f.name, layout: p.layout });
    if (input.current) input.current.value = "";
  };
  return (
    <Modal onClose={onClose} label="Bring in a bank file" width={680}>
      {file ? <Lines file={file} setup={setup} onClose={onClose} accountId={accountId} again={() => setFile(null)} /> : (
        <div className="crm-dialog">
          <DialogHeader title="Bring in a bank file" body="At your bank's website, download your transactions as CSV, QFX, QBO or OFX. WP reads the file here and shows you what it found before anything is saved." onClose={onClose} />
          <button type="button" className={`bgt-drop${over ? " over" : ""}`} onClick={() => input.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]); }}>
            <Icon name="upload" size={24} /><b>Pick the file</b><span className="secondary">or drop it here</span>
          </button>
          <input ref={input} type="file" hidden accept=".csv,.ofx,.qfx,.qbo,.txt,text/csv,application/x-ofx" onChange={(e) => void read(e.target.files?.[0])} />
          {error && <p className="error" role="alert">{error}</p>}
          <p className="wp-small secondary">The same file twice is fine: WP skips what it already has. The file itself isn't kept.</p>
          <div className="dfoot"><Cancel onClick={onClose} /></div>
        </div>
      )}
    </Modal>
  );
}

const NEW = "new";
type Look = { add: number; fill: number; skip: number; ask: number; error: string | null } | null | undefined;
/** What each stretch of the file would do, added up. Undefined while one is still being looked at. */
const together = (all: Array<Look | Error>): Look => {
  const t = { add: 0, fill: 0, skip: 0, ask: 0, error: null as string | null };
  for (const x of all) {
    if (x instanceof Error) return { ...t, error: errText(x) };
    if (!x) return x;
    t.add += x.add; t.fill += x.fill; t.skip += x.skip; t.ask += x.ask; t.error ??= x.error;
  }
  return all.length ? t : undefined;
};
function Lines({ file, setup, onClose, again, accountId }: { file: Picked; setup: Setup; onClose: () => void; again: () => void; accountId?: string }) {
  const [at, setAt] = useState(0), [done, setDone] = useState<Done[]>([]), [layout, setLayout] = useState(file.layout ?? null), found = file.accounts?.[at] ?? null;
  const open = setup.accounts.filter((a) => !a.closed), sameEnd = found?.last4 ? open.find((a) => a.last4 === found.last4) : undefined;
  const [pick, setPick] = useState(accountId ?? sameEnd?._id ?? (open.length ? "" : NEW));
  const [name, setName] = useState(""), [kind, setKind] = useState<Kind>(found?.kind ?? "checking"), theKind = pick === NEW ? kind : open.find((a) => a._id === pick)?.kind ?? "checking";
  const [flipped, setFlipped] = useState<boolean | null>(null), flip = flipped ?? (layout ? looksFlipped(layout, theKind) : false);
  const read = useMemo(() => found ?? (layout ? csvRows(layout, flip) : null), [found, layout, flip]);
  const [from, setFrom] = useState(""), [to, setTo] = useState(""), [columns, setColumns] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const rows = useMemo(() => (read?.rows ?? []).filter((r) => (!from || r.day >= from) && (!to || r.day <= to)), [read, from, to]);
  const going = useRef<{ id: string; parts: ReturnType<typeof stretches>; part: number; importId: string | null; t: Omit<Done, "from" | "to"> } | null>(null), [soFar, setSoFar] = useState(0);
  const saveAccount = useMutation(api.budget.saveAccount), bringIn = useMutation(api.budgetImport.bringIn);
  const tooMany = rows.length > MAX_IMPORT, parts = useMemo(() => (tooMany ? [] : stretches(rows)), [rows, tooMany]);
  const looks = useQueries(useMemo(() => Object.fromEntries(pick && pick !== NEW ? parts.map((p, n) => [String(n), { query: api.budgetImport.preview, args: { accountId: pick, rows: p.rows } }]) : []), [parts, pick])), plan = together(Object.values(looks));
  const days = rows.map((r) => r.day).sort(), more = (file.accounts?.length ?? 1) - at - 1;

  const next = (d: Done) => {
    const all = [...done, d], f = file.accounts?.[at + 1];
    setDone(all); setBusy(false); setError(null); setFrom(""); setTo("");
    if (f) { setAt(at + 1); setPick(open.find((a) => f.last4 && a.last4 === f.last4)?._id ?? NEW); setKind(f.kind); setName(""); } else setAt(-1);
  };
  const go = async () => {
    const bad = notRight(rows);
    if (bad) { setError(bad); return; }
    setBusy(true); setError(null);
    try {
      let id = pick;
      if (id === NEW) { id = await saveAccount({ name, kind, last4: found?.last4 ?? null }); setPick(id); } // kept if the next step fails: the retry uses it
      // A step at a time (lib/bankFile.ts WRITES). If one fails, pressing again goes on from there.
      const g = going.current?.id === id && going.current.parts === parts ? going.current : (going.current = { id, parts, part: 0, importId: null, t: { added: 0, filled: 0, skipped: 0, sorted: 0, paired: 0 } });
      for (; g.part < parts.length; g.part++) for (let more = true; more;) {
        const r = await bringIn({ accountId: id, fileName: file.name, ...parts[g.part], tz: TZ, ...(g.importId ? { importId: g.importId } : { skipped: g.t.skipped }) });
        g.importId = r.importId; more = r.more;
        for (const k of ["added", "filled", "skipped", "sorted", "paired"] as const) g.t[k] += r[k];
        setSoFar(g.t.added + g.t.filled);
      }
      going.current = null; setSoFar(0);
      next({ ...g.t, from: days[0], to: days[days.length - 1] });
    } catch (e) {
      const n = going.current ? going.current.t.added + going.current.t.filled : 0;
      setError(n ? `It stopped after ${plural(n, "transaction")}. Press Bring them in again for the rest. (${errText(e)})` : errText(e)); setBusy(false);
    }
  };

  if (at < 0) return <Finished all={done} onClose={onClose} />;
  const col = (label: string, k: "date" | "amount" | "debit" | "credit") => layout && (
    <label className="wp-field"><span className="wp-field-label">{label}</span><select className="input" value={layout[k]} onChange={(e) => setLayout({ ...layout, [k]: +e.target.value, ...(k === "amount" && +e.target.value >= 0 ? { debit: -1, credit: -1 } : k === "debit" || k === "credit" ? { amount: -1 } : {}) })}>
      {k !== "date" && <option value={-1}>None</option>}{columnNames(layout).map((n, i) => <option key={i} value={i}>{n}</option>)}
    </select></label>
  );
  return (
    <div className="crm-dialog">
      <DialogHeader eyebrow={file.accounts && file.accounts.length > 1 ? `Account ${at + 1} of ${file.accounts.length}` : undefined} title={`${plural(rows.length, "transaction")} in ${file.name}`}
        body={days.length ? `${day(days[0])} to ${day(days[days.length - 1])}${found?.last4 ? `, account ending ${found.last4}` : ""}.` : undefined} onClose={onClose} />
      <div className="crm-grid2">
        <label className="wp-field"><span className="wp-field-label">Which account is it?</span>
          <select className="input" value={pick} onChange={(e) => setPick(e.target.value)}>{!pick && <option value="">Pick one</option>}{open.map((a) => <option key={a._id} value={a._id}>{a.name}{a.last4 ? ` ·${a.last4}` : ""}</option>)}<option value={NEW}>A new account…</option></select></label>
        {pick === NEW && <>
          <label className="wp-field"><span className="wp-field-label">Kind</span><select className="input" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>{KINDS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
          <TextField label="Name it" value={name} maxLength={60} placeholder="Business checking" onChange={(e) => setName(e.target.value)} />
        </>}
      </div>
      <div className="bgt-sample" role="group" aria-label="The first few">
        {rows.slice(0, 5).map((r, i) => <div key={i}><span className="secondary">{day(r.day)}</span><span className="w">{r.text}</span><span className={amountClass(r.cents)}>{signed(r.cents)}</span></div>)}
        {!rows.length && <p className="secondary">{read?.rows.length ? "No transactions between those days." : "WP can't read these columns. Pick them below."}</p>}
      </div>
      {layout && layout.amount >= 0 && <Checkbox checked={flip} onChange={setFlipped} label="Swap money in and money out" hint="A + is money in. If the list above has it backwards, tick this." />}
      {layout && <div><button type="button" className="nl-link" aria-expanded={columns} onClick={() => setColumns(!columns)}>{columns ? "Hide the columns" : "Something look wrong? Pick the columns"}</button></div>}
      {layout && columns && (
        <div className="crm-grid2">
          {col("Day", "date")}
          <label className="wp-field"><span className="wp-field-label">What the bank calls it</span><select className="input" value={layout.text[0] ?? -1} onChange={(e) => setLayout({ ...layout, text: +e.target.value < 0 ? [] : [+e.target.value] })}><option value={-1}>None</option>{columnNames(layout).map((n, i) => <option key={i} value={i}>{n}</option>)}</select></label>
          {col("Amount, in one column", "amount")}{layout.amount < 0 && <>{col("Money out", "debit")}{col("Money in", "credit")}</>}
          <Checkbox checked={layout.dayFirst} onChange={(on) => setLayout({ ...layout, dayFirst: on })} label="The day comes before the month" />
        </div>
      )}
      <div className="crm-grid2">
        <label className="wp-field"><span className="wp-field-label">Only from</span><DateInput value={from} onChange={(e) => setFrom(e.target.value)} /></label><label className="wp-field"><span className="wp-field-label">Only to</span><DateInput value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {tooMany && <p className="error" role="alert">WP brings in up to {MAX_IMPORT.toLocaleString("en-US")} at a time. Pick a shorter range above, then bring in the rest.</p>}
      {read && read.bad.length > 0 && <p className="wp-small bgt-warn"><Icon name="alert" size={14} /> {plural(read.bad.length, "line")} couldn't be read and will be left out: {read.bad.slice(0, 5).map((b) => `line ${b.line} has ${b.why}`).join(", ")}{read.bad.length > 5 ? ` and ${read.bad.length - 5} more` : ""}.</p>}
      {plan?.error && <p className="error" role="alert">{plan.error}</p>}
      {plan && !plan.error && <p className="wp-small" role="status">{plan.add ? `${plural(plan.add, "is", "are")} new` : "None are new"}{plan.fill ? `, ${plan.fill} match${plan.fill === 1 ? "es" : ""} one you typed in` : ""}{plan.ask ? `, ${plan.ask} may be here already, so WP asks you` : ""}{plan.skip ? `, ${plan.skip} already here and skipped` : ""}.</p>}
      {plan === undefined && pick && pick !== NEW && rows.length > 0 && !tooMany && <SkeletonRows n={1} label="Checking what's new" />}
      {busy && soFar > 0 && <p className="wp-small secondary" role="status">{plural(soFar, "transaction")} in so far. Keep this open.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="dfoot">
        <Button variant="ghost" onClick={again} disabled={busy}>Another file</Button>
        {more > 0 && <Button variant="ghost" disabled={busy} onClick={() => next({ added: 0, filled: 0, skipped: 0, sorted: 0, paired: 0, from: "", to: "" })}>Skip this account</Button>}
        <Button variant="primary" loading={busy} disabled={!rows.length || tooMany || !pick || (pick === NEW && !name.trim()) || (!!plan && !plan.add && !plan.fill)} onClick={() => void go()}>Bring them in</Button>
      </div>
    </div>
  );
}
const columnNames = (l: CsvLayout) => { const wide = Math.max(l.header?.length ?? 0, ...l.rows.slice(0, 50).map((r) => r.length)); return Array.from({ length: wide }, (_, i) => l.header?.[i] || `Column ${i + 1}${l.rows[0]?.[i] ? ` (${l.rows[0][i].slice(0, 24)})` : ""}`); };

function Finished({ all, onClose }: { all: Done[]; onClose: () => void }) {
  const t = all.reduce((a, d) => ({ added: a.added + d.added, filled: a.filled + d.filled, skipped: a.skipped + d.skipped, sorted: a.sorted + d.sorted, paired: a.paired + d.paired }), { added: 0, filled: 0, skipped: 0, sorted: 0, paired: 0 });
  const some = all.filter((d) => d.from), left = t.added - t.sorted - t.paired, from = some.map((d) => d.from).sort()[0], to = some.map((d) => d.to).sort().reverse()[0];
  return (
    <div className="crm-dialog">
      <DialogHeader title={t.added || t.filled ? `${plural(t.added + t.filled, "transaction")} in.` : "Nothing new."} onClose={onClose} />
      <ul className="bgt-done">
        {t.paired > 0 && <li>{plural(t.paired, "is", "are")} paired with a payment WP already counted, so {t.paired === 1 ? "it counts" : "they count"} once.</li>}
        {t.sorted > 0 && <li>{t.sorted} sorted by your rules.</li>}
        {t.filled > 0 && <li>{t.filled} matched one you'd typed in.</li>}
        {t.skipped > 0 && <li>{t.skipped} skipped: already here.</li>}
        {left > 0 && <li><b>{left} to sort.</b> {left === 1 ? "It doesn't" : "They don't"} count until you do.</li>}
      </ul>
      <p className="wp-small secondary">Wrong file? Undo it in Set up.</p>
      <div className="dfoot"><Cancel onClick={onClose}>Done</Cancel>{left > 0 && <Button variant="primary" onClick={() => { onClose(); navigate(`/budget/transactions?from=${from}&to=${to}&show=unsorted`); }}>Sort them</Button>}</div>
    </div>
  );
}
