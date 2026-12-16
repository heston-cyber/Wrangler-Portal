// The page editor's containers and special blocks, drawn by React inside the editor (E1–E2, Oct 27). They read the
// document's fields, totals and style from BuilderCtx, and change their own settings with updateAttributes.
import { createContext, useContext } from "react";
import { Icon } from "../../../../ui/Icon";
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { fill, money, type BuildDoc, type ItemRow, type PNode, newId, totals } from "../../../../../convex/lib/wsBuilder";
import { ShotBlockDoc, type LiveList } from "../../../production/shotBlock";
import { blockList } from "../../../../../convex/lib/shotList";
import { locationOf, shownWeather, weatherOf, type LocationAttrs, type WeatherView } from "../../../../../convex/lib/callSheet";
import { StatusChip, type Tone } from "../../../../ui/wp";

export type BuilderCtxValue = {
  doc: BuildDoc;
  values: Record<string, string>;
  px: (pt: number) => number;
  onDetails: () => void;
  onSaveClause: (section: PNode) => void;
  callSheet?: boolean; // Phase 5b step 3: a call sheet's containers have no initials or clause library
  // D148: the call sheet's forecast (callSheets.get's `weather`: the forecast's own state, before a typed line), and its id
  // for Refresh forecast. Absent in a template (no shoot yet). onWeather opens the block's settings (the Format tab).
  weather?: WeatherView | null;
  callSheetId?: string | null;
  onWeather?: () => void;
  // Nov 16 (D181): the shot lists this page's Shot list blocks can show (shotLists.forBuild), live.
  shots?: { lists: LiveList[]; defaultId: string | null; callSheet: boolean } | null;
};

/** The Weather block's four states (865:11728): its chip. */
export const WX_CHIP: Record<WeatherView["state"], { text: string; tone: Tone }> = {
  forecast: { text: "Forecast", tone: "success" }, typed: { text: "Typed by you", tone: "neutral" }, early: { text: "Not yet", tone: "warning" }, none: { text: "No forecast", tone: "neutral" },
};
/** What the block shows now: its own typed line over the forecast (null in a template, which has no shoot yet). */
export const weatherNow = (ctx: BuilderCtxValue | null, attrs: Record<string, unknown>): WeatherView | null =>
  ctx?.weather ? shownWeather(weatherOf({ type: "weather", attrs }), ctx.weather) : null;
export const BuilderCtx = createContext<BuilderCtxValue | null>(null);

export function SectionView({ node, updateAttributes }: NodeViewProps) {
  const ctx = useContext(BuilderCtx);
  const a = node.attrs as { look: string; initials: boolean };
  return (
    <NodeViewWrapper as="section" className={`wsb-sec ${a.look === "card" ? "wsb-card" : a.look === "note" ? "wsb-card wsb-teamnote" : "wsb-plain"}`} data-look={a.look}>
      {a.look === "note" && <span className="wsb-notetag" contentEditable={false}>Team note · hidden on the shared page</span>}
      <NodeViewContent className="wsb-sec-body" />
      {!ctx?.callSheet && a.look !== "note" && <div className="wsb-secfoot" contentEditable={false}>
        <label className="wsb-check"><input type="checkbox" checked={!!a.initials} onChange={(e) => updateAttributes({ initials: e.target.checked })} />Client initials here</label>
        <button type="button" className="btn ghost sm" onClick={() => ctx?.onSaveClause(node.toJSON() as PNode)}><Icon name="bookmark-plus" size={14} />Save to clause library</button>
      </div>}
    </NodeViewWrapper>
  );
}

export function AtomView(props: NodeViewProps) {
  const ctx = useContext(BuilderCtx);
  const name = props.node.type.name;
  return (
    <NodeViewWrapper className={`wsb-atom wsb-atom-${name}${props.selected ? " sel" : ""}`} data-atom={name} contentEditable={false}>
      {ctx && <Atom {...props} ctx={ctx} />}
    </NodeViewWrapper>
  );
}

function Atom({ node, updateAttributes, ctx }: NodeViewProps & { ctx: BuilderCtxValue }) {
  const a = node.attrs as Record<string, unknown>;
  const { doc, px } = ctx;
  const f = doc.fields;
  const t = totals(doc.page);
  switch (node.type.name) {
    case "parties":
      return (
        <div className="wsb-parties" onClick={ctx.onDetails} title="Edit in Details">
          <div><span className="wsb-cap">Business</span><b>{f.business.legalName}{f.business.name ? `, dba ${f.business.name}` : ""}</b><span>{f.business.contact}</span><span>{f.business.email}</span><span>{f.business.address}</span></div>
          <div><span className="wsb-cap">Client</span><b>{f.client.company || f.client.name || "Client name (Details)"}</b>{f.client.company && <span>{f.client.name}</span>}<span>{f.client.email}</span><span>{f.client.address}</span></div>
        </div>
      );
    case "items": {
      const rows = (a.rows as ItemRow[]) ?? [];
      const set = (r: ItemRow[]) => updateAttributes({ rows: r });
      const setRow = (id: string, p: Partial<ItemRow>) => set(rows.map((r) => (r.id === id ? { ...r, ...p } : r)));
      const sum = rows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.rate) || 0), 0);
      return (
        <table className="wsb-items">
          <thead><tr><th>Description</th><th>Qty</th><th>Rate</th><th className="num">Amount</th><th /></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td><input value={r.description} placeholder="What it is" onChange={(e) => setRow(r.id, { description: e.target.value })} /></td>
              <td><input type="number" min={0} step="any" value={r.qty} onChange={(e) => setRow(r.id, { qty: Number(e.target.value) })} /></td>
              <td><input type="number" min={0} step="any" value={r.rate} onChange={(e) => setRow(r.id, { rate: Number(e.target.value) })} /></td>
              <td className="num">{money((Number(r.qty) || 0) * (Number(r.rate) || 0))}</td>
              <td><button type="button" className="icon-btn" aria-label="Remove line" onClick={() => set(rows.filter((x) => x.id !== r.id))}><Icon name="close" size={14} /></button></td>
            </tr>
          ))}</tbody>
          <tfoot><tr><td colSpan={2}><button type="button" className="btn ghost sm" onClick={() => set([...rows, { id: newId(), description: "", qty: 1, rate: 0 }])}><Icon name="plus" size={14} />Add a line</button></td><td className="num"><b>Total</b></td><td className="num"><b>{money(sum)}</b></td><td /></tr></tfoot>
        </table>
      );
    }
    case "payment":
      return (
        <div className="wsb-pay">
          <label>Deposit <input type="number" min={0} max={100} value={Number(a.depositPct) || 0} onChange={(e) => updateAttributes({ depositPct: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />%</label>
          <span>Total <b>{money(t.total)}</b></span><span>Deposit <b>{money(t.deposit)}</b></span><span>Balance <b>{money(t.balance)}</b></span>
          <label className="wsb-check"><input type="checkbox" checked={!!a.invoiceDeposit} onChange={(e) => updateAttributes({ invoiceDeposit: e.target.checked })} />Draft a Stripe invoice for the deposit when it's signed</label>
          <label className="wsb-check"><input type="checkbox" checked={!!a.initials} onChange={(e) => updateAttributes({ initials: e.target.checked })} />Client initials</label>
        </div>
      );
    case "signatures": {
      const all = ["heston", "client", "client2", "client3", "client4"];
      const signers = (a.signers as string[]) ?? [];
      const name = (k: string) => k === "heston" ? f.business.contact || "You" : k === "client" ? f.client.name || "Client" : doc.signers.find((s) => s.key === k)?.name || `Client ${k.replace("client", "")}`;
      return (
        <div>
          <div className="wsb-sigpick">
            {all.map((k) => <label key={k} className="wsb-check"><input type="checkbox" checked={signers.includes(k)} onChange={(e) => updateAttributes({ signers: e.target.checked ? [...signers, k].sort((p, q) => all.indexOf(p) - all.indexOf(q)) : signers.filter((y) => y !== k) })} />{k === "heston" ? "You" : k === "client" ? "Client" : `Client ${k.replace("client", "")}`}</label>)}
            <label className="wsb-check"><input type="checkbox" checked={a.showTitle !== false} onChange={(e) => updateAttributes({ showTitle: e.target.checked })} />Title line</label>
            <label className="wsb-check"><input type="checkbox" checked={a.showDate !== false} onChange={(e) => updateAttributes({ showDate: e.target.checked })} />Date line</label>
          </div>
          <div className="wsb-sigs">{signers.map((k) => (
            <div key={k}><span className="wsb-cap">{name(k)}</span><div className="wsb-line tall">Signature</div><div className="wsb-line">Name</div>{a.showTitle !== false && <div className="wsb-line">Title</div>}{a.showDate !== false && <div className="wsb-line">Date</div>}</div>
          ))}</div>
        </div>
      );
    }
    case "divider": return <div className={`wsb-sep ${doc.style.separator}`} title="Divider (its look is set in Style › Separator)" />;
    case "pagebreak": return <div className="wsb-break"><span>Page break</span></div>;
    case "spacer": return <div className="wsb-spacer" style={{ height: px(Number(a.size) || 18) }} title="Space (set its height in Format)" />;
    // Phase 5b step 3: the call sheet's blocks, edited where they sit.
    case "location": {
      const l = locationOf(node.toJSON() as PNode);
      const set = (p: Partial<LocationAttrs>) => updateAttributes({ ...l, ...p });
      const inp = (k: keyof LocationAttrs, ph: string, type = "text") => <input type={type} value={String(l[k] ?? "")} placeholder={ph} aria-label={ph} onChange={(e) => set({ [k]: e.target.value } as Partial<LocationAttrs>)} />;
      return (
        <div className="wsb-cs-loc">
          <div><span className="wsb-cap">Call times</span>
            <label>Crew {inp("crewCall", "Crew call", "time")}</label><label>Talent {inp("talentCall", "Talent call", "time")}</label><label>Wrap {inp("wrap", "Wrap", "time")}</label></div>
          <div><span className="wsb-cap">Location</span>
            {inp("name", "Place name")}{inp("address", "Address")}{inp("parking", "Parking and load-in")}</div>
        </div>
      );
    }
    // D148: the Weather block: one line, from the forecast or typed over; its settings are in the Format tab.
    case "weather": {
      const w = weatherNow(ctx, a);
      const line = w ? w.line : weatherOf({ type: "weather", attrs: a }).line;
      return (
        <div className="wsb-cs-wx" onClick={ctx.onWeather} title="Weather: its settings are in Format">
          <span className="wsb-cap">Weather</span>
          <span className={line ? "" : "secondary"}>{line || (w ? "(empty)" : "Fills in from the forecast once it's a shoot's call sheet")}</span>
          {w && <StatusChip tone={WX_CHIP[w.state].tone}>{WX_CHIP[w.state].text}</StatusChip>}
        </div>
      );
    }
    case "schedule": case "crew": case "contacts": case "script": {
      const cols: Array<[string, string, string]> = node.type.name === "script" ? [["time", "Time", "text"], ["picture", "Picture", "text"], ["sound", "Sound", "text"]]
        : node.type.name === "schedule" ? [["time", "Time", "time"], ["what", "What happens", "text"], ["who", "Who", "text"], ["notes", "Notes", "text"]]
        : node.type.name === "crew" ? [["name", "Name", "text"], ["role", "Role", "text"], ["call", "Call", "time"], ["phone", "Phone", "tel"]]
        : [["label", "Who", "text"], ["name", "Name", "text"], ["phone", "Phone", "tel"]];
      type Row = Record<string, string> & { id: string };
      const rows = (a.rows as Row[]) ?? [];
      const set = (r: Row[]) => updateAttributes({ rows: r });
      const blank = () => ({ id: newId(), ...Object.fromEntries(cols.map(([k]) => [k, ""])) }) as Row;
      return (
        <table className={`wsb-items wsb-cs-table wsb-cs-${node.type.name}`}>
          <thead><tr>{cols.map(([k, label]) => <th key={k}>{label}</th>)}<th /></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              {cols.map(([k, label, type]) => <td key={k}><input type={type} value={r[k] ?? ""} placeholder={label} aria-label={label} onChange={(e) => set(rows.map((x) => (x.id === r.id ? { ...x, [k]: e.target.value } : x)))} /></td>)}
              <td><button type="button" className="icon-btn" aria-label="Remove row" onClick={() => set(rows.filter((x) => x.id !== r.id))}><Icon name="close" size={14} /></button></td>
            </tr>
          ))}</tbody>
          <tfoot><tr><td colSpan={cols.length + 1}><button type="button" className="btn ghost sm" onClick={() => set([...rows, blank()])}><Icon name="plus" size={14} />Add a row</button></td></tr></tfoot>
        </table>
      );
    }
    // Nov 16 (D181): the Shot list block, live from the shot list; its settings are in Format.
    case "shotlist": {
      const list = ctx.shots ? blockList(a.listId, ctx.shots.lists, ctx.shots.defaultId) : null;
      return (
        <div className="wsb-cs-shots" title="Shot list: pick the day in Format">
          {ctx.shots === undefined || ctx.shots === null ? <span className="secondary">The shot list shows here once this page belongs to a project's shoot or briefing.</span>
            : <ShotBlockDoc list={list} boxes />}
        </div>
      );
    }
    default: return null;
  }
}

/** Field values inside an atom's text (descriptions use {fields} too). */
export const filled = (s: string, ctx: BuilderCtxValue) => fill(s, ctx.values);
