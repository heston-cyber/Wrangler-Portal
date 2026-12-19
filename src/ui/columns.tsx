// Dec 19 (C-016, C-017; W3 + W4): tables you shape yourself.
// - Every table keeps all its columns; on a phone it scrolls sideways with the first column (the name) pinned.
// - "Columns" in the table's toolbar (beside Filter and Group) is a checklist of its columns. The name always shows.
// - Holding a column header (or right-clicking it) gives Sort, Hide this column, Move left or right, and Choose columns.
// - The choices follow the person: the owner's are saved with their account (prefs "tableCols"), a team member's stay
//   on this device (the same split as Tasks › quick add).
import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "../../convex/_generated/api";
import { usePerms } from "../lib/teamAccess";
import { Icon } from "./Icon";
import { MenuItem, MenuSep } from "./kit";
import { MenuSurface, useHoldAt } from "./hold";
import { TABLE_IDS, colPrefsOf, type ColPrefs, type TableId } from "../../convex/lib/tableCols";

export type Col<R> = {
  key: string;
  label: string;
  /** th/td class (widths) */
  className?: string;
  /** what sorting by this column compares; no sort without it */
  sort?: (r: R) => string | number | null;
  cell: (r: R) => React.ReactNode;
};

const LOCAL = (t: TableId) => `wp.cols.${t}`;
const readLocal = (t: TableId): ColPrefs | null => { try { const s = localStorage.getItem(LOCAL(t)); return s ? colPrefsOf(JSON.parse(s)) : null; } catch { return null; } };

/** One table's columns: which show, in what order, and how the rows are sorted. */
export function useColumns<R>(table: TableId, cols: Col<R>[]) {
  const P = usePerms();
  const own = !P.loading && !P.team;
  const prefs = useQuery(api.prefs.mine, own ? {} : "skip") as Record<string, unknown> | undefined;
  const setPref = useMutation(api.prefs.set);
  const [mine, setMine] = useState<ColPrefs | null>(() => (typeof localStorage !== "undefined" ? readLocal(table) : null));
  const saved: ColPrefs = own ? colPrefsOf((prefs?.tableCols as Record<string, unknown> | undefined)?.[table]) : mine ?? colPrefsOf(null);
  const [local, setLocal] = useState<ColPrefs | null>(null); // what was just picked, until the account has it
  const cur = local ?? saved;
  const save = (nextIn: ColPrefs) => {
    const next = { ...nextIn, order: nextIn.order.filter((k) => k !== cols[0]?.key) }; // the name is always first: not saved
    setLocal(next);
    if (own) {
      const all = { ...((prefs?.tableCols as Record<string, unknown> | undefined) ?? {}), [table]: next };
      void setPref({ key: "tableCols", value: all }).catch(() => setLocal(null));
    } else { setMine(next); try { localStorage.setItem(LOCAL(table), JSON.stringify(next)); } catch { /* private mode */ } }
  };
  const first = cols[0]?.key;
  // The saved order first (columns it knows), then any column it doesn't (new ones at their place); the name always first.
  const order = useMemo(() => {
    const known = new Set(cols.map((c) => c.key));
    const o = cur.order.filter((k) => known.has(k) && k !== first);
    for (const c of cols) if (c.key !== first && !o.includes(c.key)) o.splice(Math.min(o.length, cols.indexOf(c) - 1), 0, c.key);
    return [first, ...o].filter(Boolean) as string[];
  }, [cols, cur.order, first]);
  const shown = order.filter((k) => k === first || !cur.hidden.includes(k)).map((k) => cols.find((c) => c.key === k)!).filter(Boolean);
  const sortCol = cur.sort ? cols.find((c) => c.key === cur.sort!.key && c.sort) : undefined;
  const sortRows = (rows: R[]): R[] => {
    if (!sortCol?.sort) return rows;
    const f = sortCol.sort, d = cur.sort!.dir === "desc" ? -1 : 1;
    return [...rows].sort((a, b) => {
      const x = f(a), y = f(b);
      if (x === y) return 0;
      if (x === null || x === "") return 1; // blanks last either way
      if (y === null || y === "") return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * d;
    });
  };
  const hide = (k: string) => { if (k !== first) save({ ...cur, order, hidden: [...new Set([...cur.hidden, k])] }); };
  const showCol = (k: string, on: boolean) => { if (k === first) return; save({ ...cur, order, hidden: on ? cur.hidden.filter((x) => x !== k) : [...new Set([...cur.hidden, k])] }); };
  const move = (k: string, by: -1 | 1) => {
    const vis = shown.map((c) => c.key), i = vis.indexOf(k), j = i + by;
    if (i < 1 || j < 1 || j >= vis.length) return; // the name stays first
    const o = [...order], a = o.indexOf(k), b = o.indexOf(vis[j]);
    o[a] = vis[j]; o[b] = k;
    save({ ...cur, order: o });
  };
  const sortBy = (k: string, dir: "asc" | "desc" | null) => save({ ...cur, order, sort: dir ? { key: k, dir } : undefined });
  const [pick, setPick] = useState<{ x: number; y: number } | null>(null);
  const [headMenu, setHeadMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const label = (k: string) => cols.find((c) => c.key === k)?.label ?? k;

  const picker = pick && (
    <MenuSurface at={pick} onClose={() => setPick(null)} label="Columns" title="Columns">
      {order.map((k) => <MenuItem key={k} keepOpen checked={k === first || !cur.hidden.includes(k)} disabled={k === first} onSelect={() => showCol(k, cur.hidden.includes(k))}>{label(k)}{k === first ? " (always)" : ""}</MenuItem>)}
      {(cur.hidden.length > 0 || cur.order.length > 0 || cur.sort) && <><MenuSep /><MenuItem onSelect={() => { save({ order: [], hidden: [] }); setPick(null); }}>Show every column, as it was</MenuItem></>}
    </MenuSurface>
  );
  const hm = headMenu && cols.find((c) => c.key === headMenu.key);
  const vis = shown.map((c) => c.key);
  const headNode = hm && (
    <MenuSurface at={headMenu} onClose={() => setHeadMenu(null)} label={`Column: ${hm.label}`} title={hm.label}>
      {hm.sort && <>
        <MenuItem icon={<Icon name="arrow-up-to-line" size={16} />} checked={cur.sort?.key === hm.key && cur.sort.dir === "asc"} onSelect={() => { sortBy(hm.key, "asc"); setHeadMenu(null); }}>Sort A to Z, first to last</MenuItem>
        <MenuItem icon={<Icon name="arrow-down-to-line" size={16} />} checked={cur.sort?.key === hm.key && cur.sort.dir === "desc"} onSelect={() => { sortBy(hm.key, "desc"); setHeadMenu(null); }}>Sort Z to A, last to first</MenuItem>
        {cur.sort?.key === hm.key && <MenuItem onSelect={() => { sortBy(hm.key, null); setHeadMenu(null); }}>Back to the usual order</MenuItem>}
        <MenuSep />
      </>}
      {hm.key !== first && <MenuItem icon={<Icon name="eye-off" size={16} />} onSelect={() => { hide(hm.key); setHeadMenu(null); }}>Hide this column</MenuItem>}
      {hm.key !== first && vis.indexOf(hm.key) > 1 && <MenuItem icon={<Icon name="chevron-left" size={16} />} onSelect={() => { move(hm.key, -1); setHeadMenu(null); }}>Move left</MenuItem>}
      {hm.key !== first && vis.indexOf(hm.key) < vis.length - 1 && <MenuItem icon={<Icon name="chevron-right" size={16} />} onSelect={() => { move(hm.key, 1); setHeadMenu(null); }}>Move right</MenuItem>}
      <MenuItem icon={<Icon name="layers" size={16} />} onSelect={() => { setPick({ x: headMenu.x, y: headMenu.y }); setHeadMenu(null); }}>Choose columns…</MenuItem>
    </MenuSurface>
  );
  const btn = useRef<HTMLButtonElement>(null);
  const button = (
    <button ref={btn} type="button" className={`mg-tool${cur.hidden.length ? " on" : ""}`} aria-haspopup="menu" aria-expanded={!!pick}
      onClick={() => { const r = btn.current?.getBoundingClientRect(); setPick(pick ? null : r ? { x: r.left, y: r.bottom + 6 } : { x: 16, y: 120 }); }}>
      <Icon name="layers" size={14} />Columns{cur.hidden.length ? ` · ${cols.length - cur.hidden.filter((k) => cols.some((c) => c.key === k)).length}` : ""}
    </button>
  );
  // the header cells, in order (a table adds its own fixed cells, an options column, after them)
  const head = shown.map((c) => <ColHead key={c.key} col={c} sorted={cur.sort?.key === c.key ? cur.sort.dir : undefined} onOpen={(x, y) => setHeadMenu({ key: c.key, x, y })} />);
  const cells = (r: R) => shown.map((c) => <Cell key={c.key} className={c.className}>{c.cell(r)}</Cell>);
  return { shown, sortRows, head, cells, button, menus: <>{picker}{headNode}</>, state: cur };
}

const Cell = ({ className, children }: { className?: string; children: React.ReactNode }) => <td className={className}>{children}</td>;

/** A column header: hold it (or right-click) for its options. */
function ColHead<R>({ col, sorted, onOpen }: { col: Col<R>; sorted?: "asc" | "desc"; onOpen: (x: number, y: number) => void }) {
  const hold = useHoldAt(onOpen);
  return (
    <th className={col.className} {...hold} tabIndex={0} aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}>
      {col.label}{sorted && <Icon name={sorted === "asc" ? "chevron-up" : "chevron-down"} size={14} className="col-sorted" />}
    </th>
  );
}

export { TABLE_IDS };
