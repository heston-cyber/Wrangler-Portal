// Budget in Finances (D241; plan approved Dec 22): what its pages share. The frame with the page tabs, the range, the
// category and project menus, and the boundary that turns "too many to add up" into a sentence instead of an error page.
// Built from the kit (BG-D3). Money is cents everywhere; the server does every sum (convex/lib/money.ts).
import { Component, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "../../../convex/_generated/api";
import type { Category } from "../../../convex/lib/money";
import { Button, EmptyState, PageHeader, PillTabs, Segmented } from "../../ui/wp";
import { linkProps, navigate, useLocation } from "../../lib/router";
import { canOpen, isNotAllowed, usePerms } from "../../lib/teamAccess";
import { Sep, TopBar } from "../../shell/Shell";
import { errText } from "../../lib/errText";
import { DateInput } from "../../ui/pickers";
import { TZ, iso, monthLabel, rangeText, usd } from "../payments/ReportsWidgets";

/** Work the server does a step at a time: again until there's no more. How many it did in all. */
export const everyStep = async (step: () => Promise<{ n: number; more: boolean }>) => { let n = 0; for (let more = true; more;) { const r = await step(); n += r.n; more = r.more; } return n; };
export { TZ, iso, usd };
export type Setup = NonNullable<ReturnType<typeof useQuery<typeof api.budget.setup>>>;
export type Show = (m: string) => void;
export const today = () => iso(new Date());
/** Cents shown when they matter: a line's own amount always, a total to the dollar. */
export const exact = (c: number) => usd(c, true);
export const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(d.slice(0, 4) === today().slice(0, 4) ? {} : { year: "numeric" }) });
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export const TABS = [
  { key: "overview", label: "Overview", to: "/budget" }, { key: "transactions", label: "Transactions", to: "/budget/transactions" }, { key: "budgets", label: "Budgets", to: "/budget/budgets" },
  { key: "recurring", label: "Recurring", to: "/budget/recurring" }, { key: "taxes", label: "Taxes", to: "/budget/taxes" }, { key: "setup", label: "Set up", to: "/budget/setup" },
] as const;
export type TabKey = (typeof TABS)[number]["key"];

export function Frame({ tab, sub, actions, children }: { tab: TabKey; sub: string; actions?: ReactNode; children: ReactNode }) {
  const { perms, team, role } = usePerms(), t = TABS.find((x) => x.key === tab)!;
  return (
    <>
      <TopBar>
        {canOpen("/finances", perms, team, role) ? <a {...linkProps("/finances")}>Finances</a> : <span>Finances</span>}<Sep />
        {tab === "overview" ? <span className="here">Budget</span> : <><a {...linkProps("/budget")}>Budget</a><Sep /><span className="here">{t.label}</span></>}
      </TopBar>
      <div className={`wp-page bgt-page bgt-${tab}`}>
        <PageHeader title={tab === "overview" ? "Budget" : t.label} sub={sub} actions={actions} />
        <div className="bgt-tabs"><PillTabs label="Budget pages" value={tab} onChange={(k) => navigate(TABS.find((x) => x.key === k)!.to)} items={TABS.map((x) => ({ key: x.key, label: x.label }))} /></div>
        {children}
      </div>
    </>
  );
}

// ---------- the range ----------
type Preset = "month" | "last" | "3months" | "year" | "lastyear" | "custom";
const PRESETS: Array<{ key: Preset; label: string }> = [
  { key: "month", label: "This month" }, { key: "last", label: "Last month" }, { key: "3months", label: "3 months" }, { key: "year", label: "This year" }, { key: "lastyear", label: "Last year" }, { key: "custom", label: "Custom" },
];
export type Range = { from: string; to: string };
/** Whole periods, not "up to today": a payment due to land later this month already has its place. */
export function presetRange(p: Exclude<Preset, "custom">, t = new Date()): Range {
  const y = t.getFullYear(), m = t.getMonth();
  if (p === "month") return { from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)) };
  if (p === "last") return { from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
  if (p === "3months") return { from: iso(new Date(y, m - 2, 1)), to: iso(new Date(y, m + 1, 0)) };
  if (p === "lastyear") return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The range a page is showing: from its address when a link gave one, else its own usual. */
export function useRange(usual: Exclude<Preset, "custom">) {
  const { search } = useLocation();
  const given = useMemo(() => { const q = new URLSearchParams(search), from = q.get("from") ?? "", to = q.get("to") ?? ""; return DAY.test(from) && DAY.test(to) && from <= to ? { from, to } : null; }, [search]);
  const same = given ? PRESETS.find((p) => p.key !== "custom" && JSON.stringify(presetRange(p.key as "month")) === JSON.stringify(given))?.key : undefined;
  const [preset, setPreset] = useState<Preset>(given ? same ?? "custom" : usual), [custom, setCustom] = useState<Range>(given ?? presetRange(usual));
  const range = preset === "custom" ? custom : presetRange(preset);
  return { preset, setPreset, custom, setCustom, range, ok: !!range.from && !!range.to && range.from <= range.to };
}
export function RangeBar({ r }: { r: ReturnType<typeof useRange> }) {
  return (
    <>
      <div className="qz-chips act-pills bgt-presets" role="group" aria-label="Range">
        {PRESETS.map((p) => <button key={p.key} type="button" className={`qz-chip${r.preset === p.key ? " on" : ""}`} aria-pressed={r.preset === p.key} onClick={() => { if (p.key === "custom") r.setCustom(r.range); r.setPreset(p.key); }}>{p.label}</button>)}
      </div>
      {r.preset === "custom" && (
        <div className="rp-custom">
          <label className="wp-field"><span className="wp-field-label">From</span><DateInput value={r.custom.from} max={r.custom.to} onChange={(e) => r.setCustom({ ...r.custom, from: e.target.value })} /></label>
          <label className="wp-field"><span className="wp-field-label">To</span><DateInput value={r.custom.to} min={r.custom.from} onChange={(e) => r.setCustom({ ...r.custom, to: e.target.value })} /></label>
        </div>
      )}
    </>
  );
}
export const PickRange = () => <EmptyState icon="calendar" title="Pick a start and an end date." body="The start has to come before the end." />;
export const inWords = (r: Range) => (r.from.slice(0, 7) === r.to.slice(0, 7) && r.from.endsWith("-01") && r.to === presetRange("month", new Date(`${r.from}T12:00:00`)).to ? monthLabel(r.from, false) : rangeText(r.from, r.to));

/** The server says a range is too long to add up in plain words: show them here, and let another range be picked. */
export class RangeBoundary extends Component<{ children: ReactNode; of: string }, { said: string | null; of: string }> {
  state = { said: null as string | null, of: this.props.of };
  static getDerivedStateFromError(e: Error) { if (!(e instanceof ConvexError) || isNotAllowed(e)) throw e; return { said: errText(e) }; }
  static getDerivedStateFromProps(p: { of: string }, s: { said: string | null; of: string }) { return p.of === s.of ? null : { said: null, of: p.of }; }
  render() { return this.state.said ? <EmptyState icon="calendar" title="That didn't add up." body={this.state.said} /> : this.props.children; }
}

// ---------- menus ----------
const GROUPS = [["income", "Money in"], ["expense", "Money out"], ["neutral", "Doesn't count"]] as const;
/** Every category, the likelier side first: a deposit is usually income, but a refund goes back under what was bought. */
export function CatSelect({ value, onChange, cats, cents = -1, label, empty = "Not sorted", disabled, id }: { value: string | null; onChange: (k: string | null) => void; cats: Category[]; cents?: number; label: string; empty?: string | null; disabled?: boolean; id?: string }) {
  const order = cents > 0 ? GROUPS : [GROUPS[1], GROUPS[0], GROUPS[2]];
  return (
    <select id={id} className="input bgt-cat" aria-label={label} value={value ?? ""} disabled={disabled} onClick={(e) => e.stopPropagation()} onChange={(e) => onChange(e.target.value || null)}>
      {(empty !== null || !value) && <option value="">{empty ?? "Pick one"}</option>}
      {order.map(([g, name]) => <optgroup key={g} label={name}>{cats.filter((c) => c.group === g && (!c.hidden || c.key === value)).map((c) => <option key={c.key} value={c.key}>{c.name}</option>)}</optgroup>)}
    </select>
  );
}
/** Projects are only asked for once somebody opens a form that can use one. */
export function ProjectSelect({ value, name, onChange, can }: { value: string | null; name?: string | null; onChange: (id: string | null) => void; can: boolean }) {
  const list = useQuery(api.budget.projectChoices, can ? {} : "skip");
  if (!can) return null;
  return (
    <label className="wp-field"><span className="wp-field-label">Project</span>
      <select className="input" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">No project</option>
        {value && !list?.some((p) => p._id === value) && <option value={value}>{name ?? "A project"}</option>}
        {(list ?? []).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
      </select></label>
  );
}

// ---------- small pieces ----------
export function Stat({ label, n, sub, to, link }: { label: string; n: ReactNode; sub?: ReactNode; to?: string; link?: string }) {
  return <div className="pov-stat prod-tile rp-stat"><span className="lbl">{label}</span><b>{n}</b>{sub && <span className="sub">{sub}</span>}{to && <a className="go" {...linkProps(to)}>{link}</a>}</div>;
}
/** A track and how much of it is used. The words beside it say the same, so the colour is never the only sign. */
export function Meter({ used, of, pace }: { used: number; of: number; pace?: string | null }) {
  const pct = of > 0 ? Math.min(100, Math.max(0, (used / of) * 100)) : 0;
  return <span className={`bgt-meter ${pace ?? "ok"}`} aria-hidden><i style={{ width: `${pct > 0 ? Math.max(2, pct) : 0}%` }} /></span>;
}
export const PACE: Record<string, { tone: "danger" | "warning"; text: string }> = { over: { tone: "danger", text: "Over" }, close: { tone: "warning", text: "Almost used" }, fast: { tone: "warning", text: "Going fast" } };

export function ViewAs({ table, set }: { table: boolean; set: (t: boolean) => void }) {
  return <Segmented label="Show as" value={table ? "table" : "chart"} onChange={(k) => set(k === "table")} items={[{ key: "chart", label: "Chart" }, { key: "table", label: "Table" }]} />;
}
export const amountClass = (c: number) => (c > 0 ? "bgt-amt in" : "bgt-amt");
/** "+$50.00" in, "$50.00" out: the list reads as a statement does, and the sign says which way without colour. */
export const signed = (c: number) => (c > 0 ? `+${exact(c)}` : exact(Math.abs(c)));

/** Saves the browser a file made on this page. */
export function download(name: string, type: string, bytes: Uint8Array) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type })), a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
/** Text that settles for a moment before it's searched for. */
export function useSettled<T>(v: T, ms = 250) { const [s, set] = useState(v); useEffect(() => { const t = setTimeout(() => set(v), ms); return () => clearTimeout(t); }, [v, ms]); return s; }
export const Cancel = ({ onClick, children = "Cancel" }: { onClick: () => void; children?: ReactNode }) => <Button variant="ghost" onClick={onClick}>{children}</Button>;
