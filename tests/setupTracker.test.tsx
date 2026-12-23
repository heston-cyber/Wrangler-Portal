// @vitest-environment jsdom
// The setup tracker and the walk-through after sign-in (Heston, Dec 23, "Approve it all"; Figma "SU2 · Setup tracker").
//   TR1 the pill counts; pointing opens the list and leaving closes it; a click keeps it; click again, outside or Escape closes
//   TR2 the list: what's left first, the first with its line, then what's done, crossed out; every row goes to its page
//   TR3 Skip, only where the step may be skipped; a skipped step says so
//   TR4 the last step: "All set up" for a moment, then finished on the server; someone already set up sees nothing
//   TR5 the Mac's own steps open its setup screens inside the Mac app, and the Downloads page anywhere else
//   TR6 nothing in the iPhone app, or when there's no list
//   TR7 a failed answer hides the tracker and stops the walk-through; the page itself carries on, and it comes back
//   WT1 the walk-through: Home as the first page opens the first step left, once; any other first page stays put
//   WT2 the setup pages go on to the next page with something left, and Skip moves on
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const q = vi.hoisted(() => ({ data: {} as Record<string, unknown>, args: {} as Record<string, unknown>, sent: [] as [string, unknown][] }));
vi.mock("convex/react", () => ({
  useQuery: (f: never, a: unknown) => { if (a === "skip") return undefined; const n = getFunctionName(f); q.args[n] = a; return q.data[n]; },
  useQueries: (r: Record<string, { query: never; args: unknown }>) => Object.fromEntries(Object.entries(r).map(([k, v]) => { const n = getFunctionName(v.query); q.args[n] = v.args; return [k, q.data[n]]; })), // a failure comes back as an Error
  useMutation: (f: never) => async (a: unknown) => { q.sent.push([getFunctionName(f), a]); return null; },
  useAction: () => async () => null,
}));

import { BYE_MS, SetupTracker } from "../src/ui/SetupTracker";
import { nextPage, useWalkThrough, type Track } from "../src/lib/setupTrack";
import { Ctx } from "../src/modules/vendor/ctx";
import Setup from "../src/modules/setup/Setup";

type S = Track["steps"][number];
const step = (key: string, o: Partial<S> = {}): S => ({ key, title: `Do ${key}`, sub: `About ${key}`, done: false, skipped: false, canSkip: !o.done && key !== "business", to: `/go/${key}`, ...o });
const list = (steps: S[], o: Partial<Track> = {}): Track => ({ businessId: "b1", seen: true, total: steps.length, done: steps.filter((s) => s.done || s.skipped).length, steps, walk: null, ...o }) as Track;
const PROGRESS = "setupTrack:progress";
const textOf = (el: Element) => el.textContent!.replace(/\s+/g, " ").trim(); // the icons bring line breaks
const sent = (name: string) => q.sent.filter(([n]) => n === `setupTrack:${name}`).map(([, a]) => a);

let host: HTMLElement, root: Root;
beforeEach(() => { vi.useFakeTimers(); window.scrollTo = () => {}; history.replaceState(null, "", "/"); host = document.createElement("div"); document.body.append(host); root = createRoot(host); q.data = { "users:me": { id: "u1", role: "owner", allowed: true } }; q.args = {}; q.sent = []; });
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; const w = window as unknown as Record<string, unknown>; delete w.wranglerDesktop; delete w.wranglerApp; vi.useRealTimers(); });
const show = (el: React.ReactNode) => act(async () => { root.render(el); });
const tracker = (t: Track | null, side: "owner" | "client" | "vendor" = "owner") => { q.data[PROGRESS] = t; return show(<SetupTracker side={side} />); };
const pill = () => host.querySelector<HTMLButtonElement>("button.sut-pill");
const pop = () => document.querySelector<HTMLElement>(".sut-pop");
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const point = (type: "pointerover" | "pointerout", el: Element, pointerType = "mouse") => act(async () => { const e = new MouseEvent(type, { bubbles: true, relatedTarget: document.body }); Object.defineProperty(e, "pointerType", { value: pointerType }); el.dispatchEvent(e); });
const click = (el: Element | null | undefined) => act(async () => { expect(el).toBeTruthy(); el!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })); });
const button = (text: string, at: ParentNode = document) => [...at.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const FIVE = [step("email", { done: true }), step("business", { done: true }), step("stripe"), step("dropbox"), step("client")];

describe("TR1 opening and closing", () => {
  it("shows the count, and opens on hover only while the pointer is there", async () => {
    await tracker(list(FIVE));
    expect(textOf(pill()!)).toBe("2/5"); expect(pill()!.getAttribute("aria-label")).toBe("Set up WP: 2 of 5 done");
    expect(host.querySelector<HTMLElement>(".sut-bar i")!.style.width).toBe("40%");
    await point("pointerover", pill()!); await tick(150); expect(pop()).toBeTruthy();
    await point("pointerout", pill()!); await tick(300); expect(pop()).toBeNull();
  });
  it("a click keeps it open; another click, a click outside and Escape close it", async () => {
    await tracker(list(FIVE));
    await click(pill()); await point("pointerout", pill()!); await tick(400); expect(pop()).toBeTruthy();
    await click(pill()); expect(pop()).toBeNull();
    await click(pill()); await act(async () => { document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })); }); expect(pop()).toBeNull();
    await tick(1000); await click(pill()); await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); }); expect(pop()).toBeNull();
  });
  it("a tap opens it once: touching isn't pointing", async () => {
    await tracker(list(FIVE));
    await point("pointerover", pill()!, "touch"); await tick(200); expect(pop()).toBeNull();
    await click(pill()); expect(pop()).toBeTruthy();
  });
  it("from the keyboard it opens on the first step, and Escape goes back to the pill", async () => {
    await tracker(list(FIVE)); pill()!.focus();
    await act(async () => { pill()!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 })); });
    expect(document.activeElement?.getAttribute("href")).toBe("/go/stripe");
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(pop()).toBeNull(); expect(document.activeElement).toBe(pill());
  });
});

describe("TR2 the list", () => {
  it("puts what's left first and crosses out what's done", async () => {
    await tracker(list(FIVE)); await click(pill());
    const rows = [...pop()!.querySelectorAll("li")];
    expect(rows.map((r) => r.querySelector(".t, s")!.textContent)).toEqual(["Do stripe", "Do dropbox", "Do client", "Do email", "Do business"]);
    expect(rows.map((r) => !!r.querySelector("s"))).toEqual([false, false, false, true, true]);
    expect(rows.map((r) => !!r.querySelector(".s"))).toEqual([true, false, false, false, false]); // only the first has its line
    expect(pop()!.textContent).toContain("2 of 5 done");
    await click(rows[1].querySelector("a")); expect(location.pathname).toBe("/go/dropbox"); expect(pop()).toBeNull();
  });
  it("a client's and a vendor's are about their portal; a vendor's is for the business they're looking at", async () => {
    await tracker(list(FIVE), "client"); expect(pill()!.getAttribute("aria-label")).toMatch(/^Set up your portal/); expect(q.args[PROGRESS]).toEqual({});
    q.args = {}; await tracker(list(FIVE), "vendor"); expect(host.textContent).toBe(""); expect(q.args[PROGRESS]).toBeUndefined(); // which business isn't known yet
    await show(<Ctx.Provider value={{ biz: "b7" as never, setBiz: () => {}, list: [] }}><SetupTracker side="vendor" /></Ctx.Provider>);
    expect(q.args[PROGRESS]).toEqual({ businessId: "b7" }); expect(pill()).toBeTruthy();
  });
});

describe("TR3 Skip", () => {
  it("skips an optional step and stays open; a needed one has no Skip", async () => {
    await tracker(list([step("business"), step("stripe"), step("calendar", { skipped: true })])); await click(pill());
    const [a, b, c] = [...pop()!.querySelectorAll("li")];
    expect(button("Skip", a)).toBeUndefined(); await click(button("Skip", b));
    expect(sent("skip")).toEqual([{ key: "stripe" }]); expect(pop()).toBeTruthy(); expect(location.pathname).toBe("/");
    expect(textOf(c)).toBe("Do calendarSkipped");
  });
});

describe("TR4 the last step", () => {
  const ALL = [step("email", { done: true }), step("stripe", { skipped: true })];
  it("says so for a moment, then tells the server", async () => {
    await tracker(list(ALL)); expect(textOf(host)).toBe("All set up"); expect(pill()).toBeNull();
    await tick(BYE_MS - 100); expect(sent("finish")).toEqual([]); await tick(200); expect(sent("finish")).toEqual([{}]);
  });
  it("someone who was set up before it arrived sees nothing", async () => { await tracker(list(ALL, { seen: false })); expect(host.textContent).toBe(""); await tick(10); expect(sent("finish")).toEqual([{}]); });
});

describe("TR5 the Mac's own steps", () => {
  const MAC = [step("macAlerts", { to: "/settings/downloads" }), step("macLogin", { to: "/settings/downloads" })];
  it("in a browser they go to Downloads", async () => { await tracker(list(MAC)); await click(pill()); await click(pop()!.querySelector("a")); expect(location.pathname).toBe("/settings/downloads"); });
  it("in the Mac app they open its setup screens; open at login set elsewhere is ticked", async () => {
    (window as unknown as { wranglerDesktop: unknown }).wranglerDesktop = { v: 1, setUnread() {}, alert() {}, onNavigate: () => () => {}, askAlerts: async () => "on", openAlertSettings() {}, openAtLogin: async () => true, setOpenAtLogin: async () => true };
    await tracker(list(MAC)); await tick(1); expect(sent("macDone")).toEqual([{ step: "login" }]);
    await click(pill()); await click(pop()!.querySelector("a")); expect(location.pathname).toBe("/"); expect(pop()).toBeNull();
  });
});

describe("TR6 nowhere to show", () => {
  it("no list, or the iPhone app", async () => {
    await tracker(null); expect(host.textContent).toBe("");
    (window as unknown as { wranglerApp: unknown }).wranglerApp = { v: 1 }; q.args = {}; await tracker(list(FIVE)); expect(host.textContent).toBe(""); expect(q.args[PROGRESS]).toBeUndefined();
  });
});

describe("TR7 the server doesn't answer", () => {
  function Page() { useWalkThrough(false); return <main>The page<SetupTracker side="owner" /></main>; }
  it("the page carries on without the tracker, and the tracker comes back with the next good answer", async () => {
    q.data[PROGRESS] = new Error("[CONVEX Q(setupTrack:progress)] Server Error"); await show(<Page />);
    expect(textOf(host)).toBe("The page"); expect(q.sent).toEqual([]); expect(location.pathname).toBe("/");
    q.data[PROGRESS] = list(FIVE); await show(<Page key="again" />);
    expect(textOf(pill()!)).toBe("2/5");
  });
});

describe("WT1 the walk-through", () => {
  function Walk({ n }: { n?: number }) { useWalkThrough(false); return <i>{n}</i>; }
  it("opens from Home, once", async () => {
    q.data[PROGRESS] = list(FIVE, { walk: "/setup?step=5" }); await show(<Walk />);
    expect(location.pathname + location.search).toBe("/setup?step=5"); expect(sent("walked")).toEqual([{}]);
    history.replaceState(null, "", "/"); await show(<Walk n={2} />); expect(location.pathname).toBe("/"); expect(sent("walked")).toHaveLength(1);
  });
  it.each(["/s/abc", "/projects/p1", "/x/token", "/?task=t1", "/settings"])("stays on %s, and not later in this sign-in either", async (at) => {
    history.replaceState(null, "", at); q.data[PROGRESS] = list(FIVE, { walk: "/setup?step=5" }); await show(<Walk />);
    expect(location.pathname + location.search).toBe(at); expect(sent("walked")).toEqual([{}]);
  });
  it("does nothing once the server has none", async () => { q.data[PROGRESS] = list(FIVE); await show(<Walk />); expect(location.pathname).toBe("/"); expect(q.sent).toEqual([]); });
  it("never moves an open Home when a step turns up later", async () => { q.data[PROGRESS] = list(FIVE); await show(<Walk />); q.data[PROGRESS] = list(FIVE, { walk: "/setup?step=5" }); await show(<Walk n={2} />); expect(location.pathname).toBe("/"); expect(q.sent).toEqual([]); });
});

describe("WT2 the setup pages", () => {
  const BIZ = { name: "Harbor Films", legalName: "", accent: "", background: "", logoUrl: null, logoLightUrl: null };
  const OWNER = [step("email", { done: true }), step("business", { done: true }), step("emails", { done: true }), step("rates"), step("stripe"), step("calendar", { done: true }), step("dropbox"), step("claude"), step("client", { done: true }), step("mac"), step("macAlerts"), step("macLogin")];
  beforeEach(() => { q.data["setup:state"] = { step: 0, done: {}, rates: { hourly: null, daily: null, shooting: null, editing: null }, perDay: { shooting: null, editing: null }, connections: { stripe: false, dropbox: false, claude: false, calendar: true } }; q.data["business:settings"] = BIZ; q.data["business:brand"] = [{ name: "Harbor Films", logoUrl: null, accent: null, background: null }]; });
  const pages = [{ page: 2, keys: ["business"] }, { page: 3, keys: ["emails"] }, { page: 4, keys: ["rates"] }];
  it("the next page is the next with something left", () => {
    expect(nextPage(list(OWNER), pages, 2)).toBe(4); expect(nextPage(list(OWNER), pages, 4)).toBeNull(); expect(nextPage(null, pages, 2)).toBe(3);
  });
  it("shows the tracker's count, and skips a step or a tool", async () => {
    q.data[PROGRESS] = list(OWNER); await show(<Setup start={4} />);
    expect(host.textContent).toContain("5 of 12 done · Pricing"); expect(host.querySelectorAll(".ob-prog i")).toHaveLength(12); expect(host.querySelectorAll(".ob-prog i.on")).toHaveLength(5);
    await click(button("Skip")); expect(sent("skip")).toEqual([{ key: "rates" }]); expect(host.querySelector("h1")!.textContent).toBe("Connect your tools.");
    expect(host.textContent).toContain("Connected"); await click(document.querySelector("[aria-label='Skip: Do dropbox']")); expect(sent("skip")).toEqual([{ key: "rates" }, { key: "dropbox" }]);
    expect(host.querySelector("h1")!.textContent).toBe("Connect your tools."); // a tool's Skip stays on the page
    await act(async () => { host.querySelector("form")!.requestSubmit(); }); expect(location.pathname + location.search).toBe("/setup?step=7"); // the first client is done
  });
  it("the business has no Skip", async () => { q.data[PROGRESS] = list([step("business"), step("stripe")]); await show(<Setup start={2} />); expect(button("Skip")).toBeUndefined(); expect(button("Finish later")).toBeTruthy(); });
  it("a team member gets WP's own apps only, whatever page is asked for", async () => {
    q.data[PROGRESS] = list([step("email", { done: true }), step("mac", { done: true }), step("macAlerts"), step("macLogin")]); q.args = {}; history.replaceState(null, "", "/setup"); await show(<Setup start={2} team />);
    expect(host.querySelector("h1")!.textContent).toBe("Get WP on your Mac."); expect(q.args["setup:state"]).toBeUndefined(); expect(q.args["business:settings"]).toBeUndefined(); expect(button("Back")).toBeUndefined();
    await click(button("Continue")); expect(location.pathname).toBe("/");
  });
  it("opened with the walk-through still due, it counts as this sign-in's", async () => { q.data[PROGRESS] = list(OWNER, { walk: "/setup?step=4" }); await show(<Setup start={5} />); expect(sent("walked")).toEqual([{}]); });
});
