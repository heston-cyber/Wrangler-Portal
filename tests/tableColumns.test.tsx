// @vitest-environment jsdom
// Dec 19 (C-016, C-017; W4 + W3's column headers): tables you shape yourself.
//   TC1 the saved shape is made whole: known tables only, column keys only, a sort only when it's asc or desc
//   TC2 prefs "tableCols" is saved made whole and reloaded; per login; clients and strangers can't
//   TC3 Columns hides and shows; the name always shows and stays first; hidden choices survive a reload
//   TC4 a held header: Sort (blanks last), Hide this column, Move left or right, Choose columns
//   TC5 a team member's choices stay on the device (no account write)
//   TC6 on a phone the Projects and Tasks tables keep every column, scroll sideways, the name pinned, nothing cut short
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let prefs: Record<string, unknown> = {};
let team = false;
const sets: Array<{ key: string; value: unknown }> = [];
vi.mock("convex/react", async (orig) => ({
  ...(await orig<typeof import("convex/react")>()),
  useQuery: (_ref: unknown, args: unknown) => (args === "skip" ? undefined : prefs),
  useMutation: () => async (a: { key: string; value: unknown }) => { sets.push(a); prefs = { ...prefs, [a.key]: a.key === "tableCols" ? { ...(prefs.tableCols as object), ...(a.value as object) } : a.value }; return null; },
}));
vi.mock("../src/lib/teamAccess", async (orig) => ({
  ...(await orig<typeof import("../src/lib/teamAccess")>()),
  usePerms: () => ({ perms: {}, team, role: team ? "producer" : null, loading: false }),
}));

import { useColumns, type Col } from "../src/ui/columns";
import { colPrefsOf, tableColsOf } from "../convex/lib/tableCols";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
type R = { name: string; client: string | null; due: string | null };
const COLS: Col<R>[] = [
  { key: "name", label: "Name", sort: (r) => r.name, cell: (r) => r.name },
  { key: "client", label: "Client", sort: (r) => r.client, cell: (r) => r.client ?? "—" },
  { key: "due", label: "Due", sort: (r) => r.due, cell: (r) => r.due ?? "—" },
];
const ROWS: R[] = [{ name: "b", client: "Zed", due: null }, { name: "a", client: null, due: "2026-12-20" }, { name: "c", client: "Amy", due: "2026-12-01" }];

function Table() {
  const tc = useColumns("projects", COLS);
  return <div>{tc.button}<table><thead><tr>{tc.head}</tr></thead><tbody>{tc.sortRows(ROWS).map((r) => <tr key={r.name}>{tc.cells(r)}</tr>)}</tbody></table>{tc.menus}</div>;
}

let host: HTMLDivElement; let root: ReturnType<typeof createRoot> | null = null;
const mount = () => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); act(() => root!.render(<Table />)); };
const unmount = () => { if (root) { const r = root; act(() => r.unmount()); root = null; } host?.remove(); };
const heads = () => [...host.querySelectorAll("th")].map((t) => (t.textContent ?? "").trim());
const firstCol = () => [...host.querySelectorAll("tbody tr")].map((t) => t.firstElementChild!.textContent);
const items = () => [...document.querySelectorAll("[role=menuitem]")] as HTMLElement[];
const txt = (x: Element) => (x.textContent ?? "").replace(/\s+/g, " ").trim();
const item = (label: string) => items().find((x) => txt(x).startsWith(label))!;
const holdHead = (label: string) => act(() => { const th = [...host.querySelectorAll("th")].find((t) => txt(t).startsWith(label))!; th.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 50, clientY: 50 })); });

beforeEach(() => { prefs = {}; team = false; sets.length = 0; localStorage.clear(); window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia; });
afterEach(() => { unmount(); });

describe("TC1 the saved shape is made whole", () => {
  it("drops unknown tables, odd keys and bad sorts", () => {
    expect(tableColsOf({ projects: { hidden: ["client", "client", "<b>", 3], order: "x" }, nope: { hidden: ["a"] } })).toEqual({ projects: { order: [], hidden: ["client"] } });
    expect(colPrefsOf({ sort: { key: "due", dir: "up" } })).toEqual({ order: [], hidden: [] });
    expect(colPrefsOf({ sort: { key: "due", dir: "desc" } })).toEqual({ order: [], hidden: [], sort: { key: "due", dir: "desc" } });
    expect(colPrefsOf("junk")).toEqual({ order: [], hidden: [] });
    expect(colPrefsOf({ hidden: Array.from({ length: 40 }, (_, i) => `c${i}`) }).hidden).toHaveLength(24);
  });
});

describe("TC2 saved with the account", () => {
  it("prefs.set tableCols keeps only the whole shape, reloads it, and is per login; clients can't", async () => {
    const { world } = await import("./payHarness");
    const { anyApi } = await import("convex/server");
    process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
    const w = await world();
    await w.heston.mutation(anyApi.prefs.set, { key: "tableCols", value: { tasks: { hidden: ["deadline"], sort: { key: "date", dir: "asc" } }, evil: { hidden: ["x"] } } });
    expect((await w.heston.query(anyApi.prefs.mine, {})).tableCols).toEqual({ tasks: { order: [], hidden: ["deadline"], sort: { key: "date", dir: "asc" } } });
    // another table's save keeps this one (review L4)
    await w.heston.mutation(anyApi.prefs.set, { key: "tableCols", value: { projects: { hidden: ["client"] } } });
    expect((await w.heston.query(anyApi.prefs.mine, {})).tableCols).toEqual({ tasks: { order: [], hidden: ["deadline"], sort: { key: "date", dir: "asc" } }, projects: { order: [], hidden: ["client"] } });
    expect((await w.boss.query(anyApi.prefs.mine, {})).tableCols).toBeUndefined();
    await expect(w.maya.mutation(anyApi.prefs.set, { key: "tableCols", value: {} })).rejects.toThrow();
  });
});

describe("TC3 Columns", () => {
  it("hides and shows a column; the name can't be hidden; the choice survives a reload", () => {
    mount();
    expect(heads()).toEqual(["Name", "Client", "Due"]);
    act(() => { (host.querySelector("button.mg-tool") as HTMLElement).click(); });
    expect(item("Name").hasAttribute("disabled")).toBe(true);
    act(() => { item("Client").click(); });
    expect(heads()).toEqual(["Name", "Due"]);
    expect(sets.at(-1)).toEqual({ key: "tableCols", value: { projects: { order: ["client", "due"], hidden: ["client"] } } });
    unmount(); mount(); // a reload: the account has it
    expect(heads()).toEqual(["Name", "Due"]);
    act(() => { (host.querySelector("button.mg-tool") as HTMLElement).click(); });
    act(() => { item("Client").click(); });
    expect(heads()).toEqual(["Name", "Client", "Due"]);
  });
});

describe("TC4 a held column header", () => {
  it("sorts both ways with blanks last, then back to the usual order", () => {
    mount();
    holdHead("Due");
    expect(items().map(txt)).toEqual(["Sort A to Z, first to last", "Sort Z to A, last to first", "Hide this column", "Move left", "Choose columns…"]);
    act(() => { item("Sort A to Z").click(); });
    expect(firstCol()).toEqual(["c", "a", "b"]);
    holdHead("Due"); act(() => { item("Sort Z to A").click(); });
    expect(firstCol()).toEqual(["a", "c", "b"]);
    expect(host.querySelector("th[aria-sort=descending]")?.textContent?.trim()).toBe("Due");
    holdHead("Due"); act(() => { item("Back to the usual order").click(); });
    expect(firstCol()).toEqual(["b", "a", "c"]);
  });
  it("moves left and right, never past the name; hides; the name's own menu has no Hide or Move", () => {
    mount();
    holdHead("Due"); act(() => { item("Move left").click(); });
    expect(heads()).toEqual(["Name", "Due", "Client"]);
    holdHead("Due");
    expect(items().some((x) => txt(x) === "Move left")).toBe(false);
    act(() => { item("Move right").click(); });
    expect(heads()).toEqual(["Name", "Client", "Due"]);
    holdHead("Client"); act(() => { item("Hide this column").click(); });
    expect(heads()).toEqual(["Name", "Due"]);
    holdHead("Name");
    expect(items().map(txt)).toEqual(["Sort A to Z, first to last", "Sort Z to A, last to first", "Choose columns…"]);
    act(() => { item("Choose columns").click(); });
    expect(items().map(txt)).toContain("Client");
  });
});

describe("TC5 a team member's choices stay on the device", () => {
  it("writes localStorage, not the account", () => {
    team = true;
    mount();
    holdHead("Client"); act(() => { item("Hide this column").click(); });
    expect(sets).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem("wp.cols.projects")!)).toEqual({ order: ["client", "due"], hidden: ["client"] });
    unmount(); mount();
    expect(heads()).toEqual(["Name", "Due"]);
  });
});

describe("TC6 the phone tables", () => {
  const css = readFileSync("src/newlook.css", "utf8");
  it("scroll sideways inside the card with the first column pinned and nothing cut short", () => {
    expect(css).toContain(".mg-table { overflow-x: auto; overscroll-behavior-x: contain;");
    expect(css).toContain(".mg-table table { table-layout: auto; width: max-content; min-width: 100%; }");
    expect(css).toContain(".mg-table th, .mg-table td { white-space: nowrap; overflow: visible; text-overflow: clip; }");
    expect(css).toMatch(/\.mg-table th:first-child, \.mg-table td:first-child \{ position: sticky; left: 0;/);
  });
  it("Projects and Tasks use the shared columns and keep every column (no hide-sm)", () => {
    for (const f of ["src/modules/projects/Homes.tsx", "src/modules/work/Tasks.tsx"]) {
      const src = readFileSync(f, "utf8");
      expect(src, f).toMatch(/useColumns\("(projects|tasks)"/);
      expect(src, f).toContain("{tc.head}");
      expect(src, f).toContain("tc.cells(");
      expect(src, f).toContain('{view === "table" && tc.button}');
      expect(src.match(/<table>[\s\S]*?<\/table>/g)?.join("") ?? "", f).not.toContain("hide-sm");
    }
  });
});
