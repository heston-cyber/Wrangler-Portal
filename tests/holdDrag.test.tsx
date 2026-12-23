// @vitest-environment jsdom
// Dec 15 (Heston): "hold down these cards and drag them and drop them" / "The same with any to-do list item, task, or
// project. I want to be able to hold down on items or tasks to edit, move them."
//   HD1 a phone hold: still → its options on letting go; moved after the hold → a drag that drops where the finger is;
//       moved before the hold finishes → a scroll (nothing happens); someone who can't move it still gets its options
//   HD2 a computer: press and move the mouse drags at once (the click after it doesn't open the item); right-click opens options
//   HD3 rows kept in order: a line shows where it lands, and the drop says which row it goes in front of
//   HD4 Projects: dragging to a stage changes it without telling anyone; Undo and Tell the client follow; only people
//       who may change stages can drag
//   HD5 Tasks, To-do lists and the Pipeline use the same gesture (no mouse-only drag left), with the drops the plan names
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DragScope, Holdable, dropZone, reorder, type DropAt } from "../src/ui/holdDrag";
import { holdMs } from "../src/lib/inApp";
const HOLD_MS = holdMs(); // C-065: Apple's hold time (500 ms outside the app)
import { ItemMenuHost } from "../src/ui/hold";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (typeof PointerEvent === "undefined") (globalThis as Record<string, unknown>).PointerEvent = class extends MouseEvent { pointerType: string; constructor(t: string, i: PointerEventInit = {}) { super(t, i); this.pointerType = i.pointerType ?? "mouse"; } };
if (!window.matchMedia) (window as unknown as Record<string, unknown>).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });

let root: Root, host: HTMLDivElement, drops: Array<[string, DropAt]>, under: Element | null;
const spec = (id: string) => ({ id, title: `Item ${id}`, actions: [{ key: "x", label: "Do it", run: () => {} }] });
function mount(o: { drag?: boolean; line?: boolean } = {}) {
  act(() => root.render(
    <>
      <DragScope group="g" onDrop={(id, at) => drops.push([id, at])}>
        <div id="za" {...dropZone("g", "a", { line: o.line })}>
          <div id="ia" {...{}}><Holdable id="1" spec={spec("1")} drag={o.drag ?? true}>One<button type="button" id="tick">tick</button></Holdable></div>
          <Holdable id="2" spec={spec("2")} drag={o.drag ?? true}>Two</Holdable>
        </div>
        <div id="zb" {...dropZone("g", "b", { line: o.line })}><Holdable id="3" spec={spec("3")}>Three</Holdable></div>
      </DragScope>
      <ItemMenuHost />
    </>,
  ));
}
const item = (id: string) => document.querySelector<HTMLElement>(`[data-drag-id="${id}"]`)!;
const touch = (type: string, x: number, y: number) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(e, "touches", { value: type === "touchend" ? [] : [{ clientX: x, clientY: y }] }); act(() => { window.dispatchEvent(e); }); return e; };
const down = (el: HTMLElement, x: number, y: number, pointerType = "touch") => act(() => { el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, pointerType } as PointerEventInit)); });
const menuOpen = () => !!document.querySelector('[aria-label$=" options"]');

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); drops = []; under = null;
  (document as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () => under;
  window.requestAnimationFrame = () => 0; window.cancelAnimationFrame = () => {};
  window.scrollTo = () => {};
});
afterEach(() => {
  // the hold menu is one shared store: close any left open, as Escape would
  for (let i = 0; i < 3 && menuOpen(); i++) act(() => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  act(() => root.unmount()); host.remove(); document.querySelectorAll(".wp-dragghost, .wp-dropline").forEach((n) => n.remove()); vi.useRealTimers(); });

describe("HD1 a phone hold", () => {
  it("held still, then let go: its options open; nothing moves", () => {
    mount();
    down(item("1"), 10, 10);
    act(() => { vi.advanceTimersByTime(HOLD_MS + 10); });
    expect(item("1").classList.contains("drag-lifted")).toBe(true);
    touch("touchend", 10, 10);
    expect(menuOpen()).toBe(true);
    expect(document.body.textContent).toContain("Do it");
    expect(drops).toEqual([]);
  });
  it("held, then moved: it drags, and drops on the place under the finger", () => {
    mount();
    down(item("1"), 10, 10);
    act(() => { vi.advanceTimersByTime(HOLD_MS + 10); });
    under = document.getElementById("zb");
    const mv = touch("touchmove", 60, 200);
    expect(mv.defaultPrevented).toBe(true); // the page doesn't scroll under a drag
    expect(document.querySelector(".wp-dragghost")).not.toBeNull();
    expect(item("1").classList.contains("drag-src")).toBe(true);
    expect(document.getElementById("zb")!.classList.contains("drop-over")).toBe(true);
    touch("touchend", 60, 200);
    expect(drops).toEqual([["1", { zone: "b", before: null, from: "a" }]]);
    expect(document.querySelector(".wp-dragghost")).toBeNull();
    expect(menuOpen()).toBe(false);
  });
  it("moved before the hold finishes: a scroll; nothing lifts, drops or opens", () => {
    mount();
    down(item("1"), 10, 10);
    const mv = touch("touchmove", 10, 60);
    expect(mv.defaultPrevented).toBe(false);
    act(() => { vi.advanceTimersByTime(HOLD_MS + 10); });
    expect(item("1").classList.contains("drag-lifted")).toBe(false);
    touch("touchend", 10, 60);
    expect(drops).toEqual([]);
    expect(menuOpen()).toBe(false);
  });
  it("a tick or button inside the row works as usual (no hold starts there)", () => {
    mount();
    down(document.getElementById("tick")!, 10, 10);
    act(() => { vi.advanceTimersByTime(HOLD_MS + 10); });
    expect(item("1").classList.contains("drag-lifted")).toBe(false);
  });
  it("someone who can't move it: holding and moving doesn't drag; its options still open", () => {
    mount({ drag: false });
    down(item("1"), 10, 10);
    act(() => { vi.advanceTimersByTime(HOLD_MS + 10); });
    under = document.getElementById("zb");
    touch("touchmove", 60, 200);
    expect(document.querySelector(".wp-dragghost")).toBeNull();
    touch("touchend", 60, 200);
    expect(drops).toEqual([]);
    expect(menuOpen()).toBe(true);
  });
});

describe("HD2 a computer", () => {
  it("press and move drags at once; the click that follows doesn't open the item", () => {
    const opened = vi.fn();
    mount();
    item("2").addEventListener("click", opened);
    down(item("2"), 10, 10, "mouse");
    under = document.getElementById("zb");
    act(() => { window.dispatchEvent(new PointerEvent("pointermove", { clientX: 40, clientY: 90, pointerType: "mouse" } as PointerEventInit)); });
    expect(document.querySelector(".wp-dragghost")).not.toBeNull();
    act(() => { window.dispatchEvent(new PointerEvent("pointerup", { clientX: 40, clientY: 90, pointerType: "mouse" } as PointerEventInit)); });
    expect(drops).toEqual([["2", { zone: "b", before: null, from: "a" }]]);
    act(() => { item("2").click(); });
    expect(opened).not.toHaveBeenCalled();
    act(() => { item("2").click(); });
    expect(opened).toHaveBeenCalledTimes(1);
  });
  it("Escape cancels a drag; right-click opens the options", () => {
    mount();
    down(item("2"), 10, 10, "mouse");
    under = document.getElementById("zb");
    act(() => { window.dispatchEvent(new PointerEvent("pointermove", { clientX: 40, clientY: 90, pointerType: "mouse" } as PointerEventInit)); });
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(document.querySelector(".wp-dragghost")).toBeNull();
    expect(drops).toEqual([]);
    act(() => { item("3").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })); });
    expect(document.querySelector('[aria-label="Item 3 options"]')).not.toBeNull();
  });
});

describe("HD3 rows kept in order", () => {
  it("the drop says which row it lands in front of, and a line shows where", () => {
    mount({ line: true });
    const box = (top: number) => ({ top, bottom: top + 40, height: 40, left: 0, right: 300, width: 300, x: 0, y: top, toJSON() {} }) as DOMRect;
    item("1").getBoundingClientRect = () => box(0);
    item("2").getBoundingClientRect = () => box(40);
    document.getElementById("za")!.getBoundingClientRect = () => box(0);
    down(item("2"), 10, 50);
    act(() => { vi.advanceTimersByTime(HOLD_MS + 10); });
    under = document.getElementById("za");
    touch("touchmove", 10, 12); // above the middle of row 1
    expect((document.querySelector(".wp-dropline") as HTMLElement).style.display).toBe("block");
    touch("touchend", 10, 12);
    expect(drops).toEqual([["2", { zone: "a", before: "1", from: "a" }]]);
  });
  it("reorder puts it in front of the row, or at the end", () => {
    expect(reorder(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"]);
    expect(reorder(["a", "b", "c"], "a", null)).toEqual(["b", "c", "a"]);
    expect(reorder(["a", "b", "c"], "a", "c")).toEqual(["b", "a", "c"]);
  });
});

describe("HD4 Projects", () => {
  const src = readFileSync("src/modules/projects/Homes.tsx", "utf8");
  it("a drag changes the stage and tells no one; Undo and Tell the client follow", () => {
    expect(src).toContain("await setStageM({ projectId: p._id, stage: to as Stage, post: false })");
    expect(src).toMatch(/label: "Undo", run: \(\) => void setStageM\(\{ projectId: p\._id, stage: from, post: false \}\)/);
    expect(src).toContain('...(p.clientId ? [{ label: "Tell the client", run: () => setTelling({ p, stage: to as Stage }) }] : [])');
    // the Inbox note goes only from the Tell the client dialog's own button
    expect(src.match(/post: true/g)?.length).toBe(1);
    expect(src).toMatch(/function TellClient[\s\S]*post: true, note/);
  });
  it("only people who may change stages (Projects, not an Editor) can drag; the board and the table by stage take drops", () => {
    expect(src).toContain("const canStage = !perms.loading && (!perms.team || (perms.perms.projects && !assignedOnly(perms.role as TeamRole)));");
    expect(src).toContain('drag={canStage}');
    expect(src).toContain('drag={canStage && by === "stage"}');
    expect(src).toContain('{...dropZone("projects", st)}');
    expect(src).toContain('{...(by === "stage" ? dropZone("projects", g.key) : {})}');
  });
});

describe("HD5 Tasks, To-do lists, Pipeline", () => {
  const tasks = readFileSync("src/modules/work/Tasks.tsx", "utf8");
  const work = readFileSync("src/modules/work/Work.tsx", "utf8");
  const pipe = readFileSync("src/modules/crm/Pipeline.tsx", "utf8");
  it("no mouse-only drag is left: the hold gesture works on phones and computers alike", () => {
    for (const s of [tasks, pipe]) { expect(s).not.toMatch(/draggable[ =]/); expect(s).not.toContain("dataTransfer"); }
  });
  it("Tasks: status board, calendar day, list groups and the locked stage board", () => {
    expect(tasks).toContain('dropZone("tasks", `s:${s}`, { line: true })');
    // C-174 (Dec 23): the calendar is the main one in place; its own drag plans a task (tests/deskCalendar.test.tsx)
    expect(tasks).toContain('<PartCalendar part="tasks"');
    expect(tasks).toContain('dropZone("tasks", `g:${g.key}`, { line: true })');
    expect(tasks).toContain('if (kind === "st") { show("Stage belongs to the project. Change it on the project."); return; }');
    // grouped by date: Today is today, This week tomorrow, Later the Monday after this week; Overdue isn't a target
    expect(tasks).toContain('const due = key === "today" ? today : key === "week" ? plusDays(today, 1) : plusDays(sun, 1);');
    expect(tasks).toContain('if (key === "overdue") { show("Hold it and pick a day under Change the date."); return; }');
    // only those who can plan tasks drag them or get the editing options
    expect(tasks).toContain("const canMove = !P.loading && P.perms.projects && !(P.team && assignedOnly(P.role as TeamRole));");
    expect(tasks).toMatch(/\.\.\.\(canMove \? \[\s*\{ key: "rename"[\s\S]{0,1600}\{ key: "date"/); // Dec 19 (W3): Rename, Status, Assign come first
  });
  it("To-do lists: reorder, drop into Done, drop on another list; Edit is new; a list's name holds for its options", () => {
    expect(work).toContain('dropZone("todo", "open", { line: true })');
    expect(work).toContain('dropZone("todo", "done", { line: showDone })');
    expect(work).toContain('dropZone("todo", `list:${l._id}`)');
    expect(work).toContain('{ key: "edit", label: "Edit"');
    expect(work).toContain("spec={listSpec(l)} drag={false}");
    expect(work).toContain('dropZone("ptasks", "open", { line: true })');
  });
  it("Pipeline: drop on a column or on a stage's total at the top (phones show one stage)", () => {
    expect(pipe).toContain('<button type="button" key={s.key} {...dropZone("deals", s.key)}');
    expect(pipe).toContain('{...dropZone("deals", s.key)}>');
  });
});
