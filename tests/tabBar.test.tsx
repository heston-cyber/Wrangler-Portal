// @vitest-environment jsdom
// Dec 15 (Heston): the phone tab bar.
//   TB1 hold a tab: a panel rises with what's inside (Manager's pages; Calendar's views and New event; Messages' Inbox
//       and Sent; any other tool's pages); Dashboard, Shoots, Delivery and Clients have none
//   TB2 holding opens the panel, letting go on a row opens it, Escape and a tap outside close it, a quick tap still opens the page
//   TB3 Settings › Tools: Dashboard always first, then up to four tools in the order picked; saved per owner; clients can't
//   TB4 the owner's bar follows the saved choice, five at most
// Dec 19 (C-013, C-014; W2): Dashboard, three picks, then a red Create tab.
//   TB6 Create's tap does the chosen thing (or opens the menu); holding it opens the whole menu
//   TB7 "One tap of Create" is saved with the tab picks and reloads; unknown values fall back to the menu
//   TB8 a team member's Create offers only what their role allows; Task and Calendar event join the menu
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HoldTab, holdEntries, ownerItems } from "../src/shell/Shell";
import { CREATE_TAPS, DEFAULT_TABS, TAB_MAX, createTapOf, toolsOf } from "../convex/lib/tools";
import { CREATE_ITEMS, createAllowed } from "../src/modules/home/CreateMenu";
import { PERMS } from "../convex/lib/perms";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no PointerEvent: a mouse event with a pointer type is enough for React's pointer handlers.
if (typeof PointerEvent === "undefined") (globalThis as Record<string, unknown>).PointerEvent = class extends MouseEvent { pointerType: string; constructor(t: string, i: PointerEventInit = {}) { super(t, i); this.pointerType = i.pointerType ?? "mouse"; } };
const owner = ownerItems(true);
const tab = (to: string) => owner.main.find((x) => x.to === to)!;

describe("TB1 what each tab holds", () => {
  it("Manager, Calendar, Messages and the tools with pages have a panel; Shoots and Clients don't", () => {
    expect(holdEntries(tab("/work"), "/").map((e) => e.label)).toEqual(["To-do lists", "Tasks", "Notes", "Meetings", "Projects"]);
    expect(holdEntries(tab("/production/calendar"), "/").map((e) => [e.label, e.to])).toEqual([
      ["Month", "/production/calendar?view=month"], ["Week", "/production/calendar?view=week"], ["Agenda", "/production/calendar?view=agenda"], ["New event", "/production/calendar?new=1"]]);
    expect(holdEntries(tab("/messages"), "/sent").map((e) => [e.label, e.to, !!e.current])).toEqual([["Inbox", "/messages", false], ["Sent", "/sent", true]]);
    expect(holdEntries({ ...tab("/messages"), plain: true }, "/")).toEqual([]); // a team member who can't open Sent isn't offered it
    expect(holdEntries(tab("/sales"), "/").length).toBeGreaterThan(2);
    expect(holdEntries(tab("/production/tools"), "/production/pictures").map((e) => [e.label, e.current])).toEqual([["Gallery", true], ["LUTs and recipes", false], ["Sun Planner", false]]); // Heston, Dec 23
    expect(holdEntries(tab("/delivery"), "/delivery", "?area=oneoffs").map((e) => [e.label, e.current])).toEqual([["Clients", false], ["Projects", false], ["One-offs", true]]); // C-177
    for (const to of ["/production/shoots", "/clients/overview"]) expect(holdEntries(tab(to), "/"), to).toEqual([]);
  });
  it("Dashboard is a plain tab; Create is its own tab, last, for the owner and team only", () => {
    const shell = readFileSync("src/shell/Shell.tsx", "utf8");
    expect(shell).toContain('const entries = it.to === "/" ? [] : holdEntries(it, path, search);');
    expect(shell).toContain('<TabBar items={nav.tabs} create={side === "owner" && bell} />');
    expect(shell.indexOf('{createEntries.length > 0 && (')).toBeGreaterThan(shell.indexOf("{items.map((it) => {", shell.indexOf("function TabBar")));
  });
  it("Calendar opens a view or a new event from its address, then tidies the address", () => {
    const cal = readFileSync("src/modules/production/Calendar.tsx", "utf8");
    expect(cal).toContain("if (isView(v)) setView(v);");
    expect(cal).toContain('const VIEWS: View[] = ["year", "month", "week", "3day", "2day", "1day", "agenda"];');
    expect(cal).toMatch(/q\.get\("new"\) === "1" && canAdd\) startForm\(\{ init: \{\} \}\)/);
    expect(cal).toContain('history.replaceState(null, "", location.pathname)');
  });
});

describe("TB2 holding a tab", () => {
  let host: HTMLDivElement; let root: ReturnType<typeof createRoot>;
  const ran = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers(); ran.mockReset(); window.scrollTo = (() => {}) as typeof window.scrollTo; history.replaceState(null, "", "/");
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    act(() => root.render(<HoldTab it={tab("/work")} path="/" title="Manager" entries={[
      { key: "a", label: "Tasks", to: "/work" }, { key: "b", label: "Run me", run: ran }]} />));
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
  const a = () => host.querySelector("a.wp-tab") as HTMLAnchorElement;
  const panel = () => document.querySelector(".wp-stagepanel");
  const down = () => act(() => { a().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10, pointerType: "touch" })); });

  it("a hold opens the panel; Escape closes it", () => {
    down();
    expect(panel()).toBeNull(); // not yet
    act(() => { vi.advanceTimersByTime(400); });
    expect(panel()?.getAttribute("aria-label")).toBe("Manager");
    expect([...panel()!.querySelectorAll("[role=menuitem]")].map((x) => x.textContent)).toEqual(["Tasks", "Run me"]);
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(panel()).toBeNull();
  });
  it("a tap outside closes it; a row runs its action", () => {
    down(); act(() => { vi.advanceTimersByTime(400); });
    act(() => { const sc = document.querySelector(".wp-stagescrim") as HTMLElement; sc.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); document.body.click(); }); // the tap's own click is swallowed
    expect(panel()).toBeNull();
    down(); act(() => { vi.advanceTimersByTime(400); });
    act(() => { (panel()!.querySelectorAll("[role=menuitem]")[1] as HTMLElement).click(); });
    expect(ran).toHaveBeenCalledOnce();
    expect(panel()).toBeNull();
  });
  it("a quick tap opens the tab's page and no panel", () => {
    down();
    act(() => { a().dispatchEvent(new PointerEvent("pointerup", { bubbles: true })); vi.advanceTimersByTime(400); });
    expect(panel()).toBeNull();
    act(() => { a().click(); });
    expect(location.pathname).toBe("/work");
  });
});

describe("TB3 the saved choice", () => {
  it("Dashboard is never in the list, known tools once each, three at most (saved picks trimmed to the first three); nothing saved is the default", () => {
    expect(toolsOf({}).tabs).toEqual(DEFAULT_TABS);
    expect(toolsOf({ tabs: [] }).tabs).toEqual([]);
    expect(toolsOf({ tabs: ["dashboard", "review", "nope", "review", "payments", "shoots", "sales", "clients"] }).tabs).toEqual(["review", "finances", "shoots"]);
    expect(TAB_MAX).toBe(4);
  });
  it("saved per owner; clients can't", async () => {
    const { world } = await import("./payHarness");
    const { anyApi } = await import("convex/server");
    process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
    const w = await world();
    await w.heston.mutation(anyApi.users.setTools, { tools: { tabs: ["review", "work"] } });
    expect((await w.heston.query(anyApi.users.me, {})).tools.tabs).toEqual(["review", "work"]);
    expect((await w.boss.query(anyApi.users.me, {})).tools.tabs).toEqual(DEFAULT_TABS);
    await expect(w.maya.mutation(anyApi.users.setTools, { tools: { tabs: ["review"] } })).rejects.toThrow(/Not allowed/);
  });
});

describe("TB4 the owner's bar", () => {
  it("Dashboard first, then the saved tools in order, four at most (Create makes five)", () => {
    expect(ownerItems(true).tabs.map((x) => x.label)).toEqual(["Dashboard", "Messages", "Manager", "Calendar"]);
    expect(ownerItems(true, { tabs: ["review", "shoots"] } as never).tabs.map((x) => x.label)).toEqual(["Dashboard", "Review", "Shoots"]);
    expect(ownerItems(true, { tabs: ["review", "shoots", "sales", "work", "calendar"] } as never).tabs.map((x) => x.label)).toEqual(["Dashboard", "Review", "Shoots", "Sales"]);
    // a tool off the side menu can still be a tab
    expect(ownerItems(true, { hidden: ["review"], tabs: ["review"] } as never).tabs.map((x) => x.label)).toEqual(["Dashboard", "Review"]);
  });
});

describe("TB5 the pill fits its tabs", () => {
  it("each tab keeps 68px (four make the frame's 290px pill); the pill is as wide as its tabs, never wider than the screen", () => {
    const css = readFileSync("src/newlook.css", "utf8");
    expect(css).toContain(".wp-tabbar { width: max-content; max-width: calc(100vw - 24px);");
    expect(css).toContain(".wp-tab { flex: 0 1 68px; width: 68px; min-width: 0; white-space: nowrap; }");
  });
});

describe("TB6 the Create tab", () => {
  let host: HTMLDivElement; let root: ReturnType<typeof createRoot>;
  const ran = vi.fn(), tapped = vi.fn();
  const createTab = { to: "#create", label: "Create", icon: "plus" as const, match: () => false };
  const entries = [{ key: "invoice", label: "Invoice", run: ran }, { key: "task", label: "Task", run: ran }];
  const mount = (tap: "menu" | (() => void)) => act(() => root.render(<HoldTab it={createTab} path="/" title="Create" create entries={entries} tap={tap} tapLabel="Create" />));
  beforeEach(() => {
    vi.useFakeTimers(); ran.mockReset(); tapped.mockReset(); window.scrollTo = (() => {}) as typeof window.scrollTo; history.replaceState(null, "", "/");
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });
  const a = () => host.querySelector("a.wp-tab") as HTMLAnchorElement;
  const panel = () => document.querySelector(".wp-stagepanel");
  const down = () => act(() => { a().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 10, clientY: 10, pointerType: "touch" })); });

  it("is red and last-styled, a button, and never the current page", () => {
    mount(tapped);
    expect(a().className).toContain("wp-tab-create");
    expect(a().getAttribute("role")).toBe("button");
    expect(a().getAttribute("aria-current")).toBeNull();
    expect(a().querySelector(".wp-tab-plus")).not.toBeNull();
  });
  it("a tap does the chosen thing, and goes nowhere", () => {
    mount(tapped);
    act(() => { a().click(); });
    expect(tapped).toHaveBeenCalledOnce();
    expect(panel()).toBeNull();
    expect(location.pathname).toBe("/");
  });
  it("with \"Open the menu\", a tap opens the menu and a second tap closes it", () => {
    mount("menu");
    act(() => { a().click(); });
    expect([...panel()!.querySelectorAll("[role=menuitem]")].map((x) => x.textContent)).toEqual(["Invoice", "Task"]);
    act(() => { a().click(); });
    expect(panel()).toBeNull();
  });
  it("a hold opens the whole menu and doesn't do the tap's thing", () => {
    mount(tapped);
    down(); act(() => { vi.advanceTimersByTime(400); });
    expect(panel()?.getAttribute("aria-label")).toBe("Create");
    act(() => { a().click(); }); // the click that ends the hold is swallowed
    expect(tapped).not.toHaveBeenCalled();
    act(() => { (panel()!.querySelectorAll("[role=menuitem]")[1] as HTMLElement).click(); });
    expect(ran).toHaveBeenCalledOnce();
  });
});

describe("TB7 one tap of Create is saved", () => {
  it("every Create menu item can be the tap, and nothing else; anything unknown is the menu", () => {
    expect([...CREATE_TAPS].sort()).toEqual(["menu", ...CREATE_ITEMS.map((i) => i.key)].sort());
    expect(createTapOf(undefined)).toBe("menu");
    expect(createTapOf("invoice")).toBe("invoice");
    expect(createTapOf("rm -rf")).toBe("menu");
    expect(createTapOf(3)).toBe("menu");
  });
  it("saved as the prefs key createTap and reloaded; only known choices; per login; clients and strangers can't", async () => {
    const { world } = await import("./payHarness");
    const { anyApi } = await import("convex/server");
    process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
    const w = await world();
    await w.heston.mutation(anyApi.prefs.set, { key: "createTap", value: "task" });
    expect((await w.heston.query(anyApi.prefs.mine, {})).createTap).toBe("task");
    await expect(w.heston.mutation(anyApi.prefs.set, { key: "createTap", value: "nope" })).rejects.toThrow(/Unknown choice/);
    await expect(w.heston.mutation(anyApi.prefs.set, { key: "createTap", value: { to: "/x" } })).rejects.toThrow(/Unknown choice/);
    expect((await w.heston.query(anyApi.prefs.mine, {})).createTap).toBe("task");
    expect((await w.boss.query(anyApi.prefs.mine, {})).createTap).toBeUndefined();
    expect((await w.maya.query(anyApi.prefs.mine, {})).createTap).toBeUndefined();
    await expect(w.maya.mutation(anyApi.prefs.set, { key: "createTap", value: "invoice" })).rejects.toThrow();
    // the tab picks: saved with Settings › Tools, trimmed to the first three
    await w.heston.mutation(anyApi.users.setTools, { tools: { tabs: ["review", "work", "shoots", "sales"] } });
    expect((await w.heston.query(anyApi.users.me, {})).tools.tabs).toEqual(["review", "work", "shoots"]);
  });
  it("the web reads it from prefs too", () => {
    const shell = readFileSync("src/shell/Shell.tsx", "utf8");
    expect(shell).toContain("const createTap = createTapOf(prefs?.createTap);");
  });
});

describe("TB8 what Create offers", () => {
  it("Task and Calendar event join the menu, opening quick add and a new event", () => {
    const by = Object.fromEntries(CREATE_ITEMS.map((i) => [i.key, i]));
    expect(by.task.to).toBe("/work?new=1");
    expect(by.event.to).toBe("/production/calendar?new=1");
    const tasks = readFileSync("src/modules/work/Tasks.tsx", "utf8");
    expect(tasks).toContain('useState(() => (new URLSearchParams(location.search).get("new") === "1" ? 1 : 0))');
  });
  it("the owner gets everything; a team member only what their switches open", () => {
    const all = Object.fromEntries(PERMS.map((p) => [p, true])); // what usePerms gives the owner
    expect(createAllowed(CREATE_ITEMS, all, false).map((i) => i.key)).toEqual(CREATE_ITEMS.map((i) => i.key));
    const shootsOnly = createAllowed(CREATE_ITEMS, { shoots: true }, true).map((i) => i.key);
    expect(shootsOnly).toContain("shoot");
    expect(shootsOnly).toContain("event");
    expect(shootsOnly).toContain("task"); // everyone has My tasks
    expect(shootsOnly).not.toContain("invoice");
    expect(shootsOnly).not.toContain("contract");
    expect(shootsOnly).not.toContain("client");
    expect(createAllowed(CREATE_ITEMS, {}, true).map((i) => i.key)).toEqual(["task"]);
  });
});
