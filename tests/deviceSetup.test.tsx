// @vitest-environment jsdom
// First-time setup in the Mac app (Heston, Dec 22, "Approved, skip vendor alerts for now").
//   F1 who gets which steps: owner, team and client alerts + open at login; a vendor only open at login; a browser or an
//      older Mac app nothing
//   F2 once per person on a computer, step by step; "Set up again" brings them back; a closed app midway keeps what's left
//   F3 the alerts step says what the Mac answered: on, off (System Settings, then Check again), no answer (Try again), late
//   F4 open at login: already on is skipped and shown; a Mac that refuses says so; a call that never answers is left out
//   F5 a client's new Inbox items alert on the Mac, once each, opening the item in the Inbox and never its own link
//   F6 pages the steps never cover
//   F7 the app says it's open (Settings › Downloads), once, and only after a second step that was owed is passed
//   F8 (Dec 23) the setup tracker hears what the Mac really has: alerts on, open at login on, also when it already was
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const q = vi.hoisted(() => ({ data: {} as Record<string, unknown>, asked: [] as string[], sent: [] as unknown[] }));
vi.mock("convex/react", () => ({ useQuery: (f: never, a: unknown) => { const n = getFunctionName(f); if (a === "skip") return undefined; q.asked.push(n); return q.data[n]; }, useMutation: (f: never) => async (a: unknown) => { q.sent.push([getFunctionName(f), a]); return null; } }));

import { dueSteps, keepsPage, setUpAgain, stepsFor, useDeviceSetup, type SetupMe } from "../src/lib/deviceSetup";
import DeviceSetup, { ANSWER_MS, LOGIN_CHECK_MS, SetUpAgainRow } from "../src/shell/DeviceSetup";
import { clearUnread, useDesktopBridge } from "../src/lib/desktop";

type Answer = "on" | "off" | "unknown";
let n = 0;
const person = (role: string, allowed?: boolean): SetupMe => ({ id: `u${++n}`, role, allowed }); // a new person each time
function mac(over: Record<string, unknown> = {}) {
  const b = { v: 1, setUnread: vi.fn(), alert: vi.fn(), onNavigate: vi.fn(() => () => {}), openAlertSettings: vi.fn(),
    askAlerts: vi.fn(async (): Promise<Answer> => "on"), openAtLogin: vi.fn(async () => false), setOpenAtLogin: vi.fn(async () => true), ...over };
  (window as unknown as { wranglerDesktop?: unknown }).wranglerDesktop = b;
  return b;
}
const bridge = () => (window as unknown as { wranglerDesktop: never }).wranglerDesktop;

let host: HTMLElement, root: Root;
beforeEach(() => { localStorage.clear(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); q.data = {}; q.asked = []; q.sent = []; });
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ""; delete (window as unknown as { wranglerDesktop?: unknown }).wranglerDesktop; vi.useRealTimers(); });
function Page({ me }: { me: SetupMe }) {
  const run = useDeviceSetup(me);
  return run ? <DeviceSetup key={String(run.again)} me={me} run={run} /> : <main>Home</main>;
}
const open = async (me: SetupMe) => { await act(async () => { root.render(<Page me={me} />); }); };
const reopen = async (me: SetupMe) => { await act(async () => { root.unmount(); }); root = createRoot(host); await open(me); };
const press = async (text: string) => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === text); expect(b, `${text} in: ${host.textContent}`).toBeTruthy(); await act(async () => { b!.click(); }); };
const title = () => host.querySelector("h1")?.textContent;
const rows = () => Object.fromEntries([...host.querySelectorAll("dl > div")].map((r) => [r.querySelector("dt")!.textContent, r.querySelector("dd")!.textContent]));

describe("F1 who gets which steps", () => {
  it("owner, team and client get both; a vendor only open at login; nothing without the calls", () => {
    mac();
    for (const me of [person("owner", true), person("team"), person("client")]) expect(stepsFor(bridge(), me)).toEqual(["alerts", "login"]);
    expect(stepsFor(bridge(), person("vendor"))).toEqual(["login"]);
    expect(stepsFor(null, person("owner"))).toEqual([]);
    mac({ askAlerts: undefined, openAlertSettings: undefined, openAtLogin: undefined, setOpenAtLogin: undefined });
    expect(stepsFor(bridge(), person("owner"))).toEqual([]);
  });
  it("a vendor's step never speaks of alerts, or of a step count", async () => {
    mac(); await open(person("vendor"));
    expect(title()).toBe("Open WP when you log in");
    expect(host.textContent).not.toMatch(/alert|Step/i);
  });
  it("a browser goes straight to Home", async () => { await open(person("owner")); expect(host.textContent).toBe("Home"); });
});

describe("F2 once per person on a computer", () => {
  it("goes through both steps to the ready screen, then Home, and isn't shown again", async () => {
    const b = mac(), me = person("owner"); await open(me);
    expect(host.textContent).toContain("Step 1 of 2");
    expect(b.askAlerts).not.toHaveBeenCalled(); // the Mac is asked only after the click
    await press("Continue");
    expect(host.textContent).toContain("Step 2 of 2");
    await press("Open at login");
    expect(b.setOpenAtLogin).toHaveBeenCalledWith(true);
    expect(title()).toBe("This Mac is ready");
    expect(rows()).toEqual({ Email: "Confirmed", Alerts: "On", "Open at login": "On" });
    await press("Continue");
    expect(host.textContent).toBe("Home");
    await reopen(me);
    expect(host.textContent).toBe("Home");
    await open(person("client")); // another login on the same computer
    expect(title()).toBe("Know when you’re needed");
  });
  it("closed after the first step, only the second is left", async () => {
    mac(); const me = person("client"); await open(me);
    await press("Not now");
    await reopen(me);
    expect(title()).toBe("Open WP when you log in");
  });
  it("a vendor who later joins as a client is asked about alerts only", () => {
    mac(); const me = person("vendor");
    localStorage.setItem(`wp.deviceSetup.${me.id}`, '["login"]');
    expect(dueSteps(bridge(), { ...me, role: "client" })).toEqual(["alerts"]);
  });
  it("Set up again in Settings brings every step back", async () => {
    mac(); const me = person("owner"); await open(me);
    await press("Not now"); await press("Not now");
    expect(rows()).toEqual({ Email: "Confirmed", Alerts: "Not set up", "Open at login": "Off" });
    await press("Continue");
    await act(async () => setUpAgain());
    expect(title()).toBe("Know when you’re needed");
  });
  it("the Settings row shows only in a Mac app with the steps", async () => {
    q.data["users:me"] = person("owner");
    await act(async () => { root.render(<SetUpAgainRow />); });
    expect(host.textContent).toBe("");
    mac(); await act(async () => { root.render(<SetUpAgainRow plain />); });
    expect(host.textContent).toContain("Set up again");
  });
});

describe("F3 what the Mac answered about alerts", () => {
  it("off: opens System Settings, then checks again", async () => {
    const answers: Answer[] = ["off", "on"]; const b = mac({ askAlerts: vi.fn(async () => answers.shift()!) });
    await open(person("owner")); await press("Continue");
    expect(title()).toBe("Alerts are off for WP");
    await press("Open System Settings");
    expect(b.openAlertSettings).toHaveBeenCalledTimes(1);
    await press("Check again");
    expect(title()).toBe("Open WP when you log in");
  });
  it("no answer: Try again; a refused call counts as no answer", async () => {
    mac({ askAlerts: vi.fn(async () => { throw new Error("gone"); }) });
    await open(person("owner")); await press("Continue");
    expect(title()).toBe("Answer your Mac’s question");
    await press("Not now"); await press("Not now");
    expect(rows().Alerts).toBe("No answer yet");
  });
  it("an app that never answers doesn't hold anyone, and a late answer shows on the ready screen", async () => {
    vi.useFakeTimers();
    let answer!: (a: Answer) => void; mac({ askAlerts: () => new Promise<Answer>((r) => { answer = r; }) });
    await open(person("owner")); await press("Continue");
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_MS); });
    expect(title()).toBe("Answer your Mac’s question");
    await press("Try again"); await press("Not now"); await press("Not now"); // moved on while the Mac's question is up
    await act(async () => { answer("on"); });
    expect(rows().Alerts).toBe("On");
  });
});

describe("F4 open at login", () => {
  it("already on: skipped, and shown as on", async () => {
    mac({ openAtLogin: async () => true }); await open(person("owner"));
    expect(host.textContent).not.toContain("Step"); await press("Continue");
    expect(rows()).toEqual({ Email: "Confirmed", Alerts: "On", "Open at login": "On" });
  });
  it("already on for a vendor: nothing to ask at all", async () => { mac({ openAtLogin: async () => true }); await open(person("vendor")); expect(host.textContent).toBe("Home"); });
  it("a Mac that didn't turn it on says so and stays on the step", async () => {
    mac({ setOpenAtLogin: async () => false }); await open(person("vendor")); await press("Open at login");
    expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/General › Login Items/);
    await press("Not now"); expect(rows()["Open at login"]).toBe("Off");
  });
  it("no answer in time: left out, and offered another time", async () => {
    vi.useFakeTimers(); mac({ openAtLogin: () => new Promise(() => {}) }); const me = person("owner"); await open(me);
    await act(async () => { await vi.advanceTimersByTimeAsync(LOGIN_CHECK_MS); });
    expect(title()).toBe("Know when you’re needed"); await press("Continue");
    expect(rows()).toEqual({ Email: "Confirmed", Alerts: "On" });
    expect(dueSteps(bridge(), me)).toEqual(["login"]);
  });
});

describe("F5 a client's Inbox on the Mac", () => {
  const Bridge = ({ me }: { me: SetupMe }) => { useDesktopBridge(me); return null; };
  const item = (id: string, at: number, read = false) => ({ _id: id, title: `Item ${id}`, text: "private words", link: "https://app.wranglerportal.com/sign/secret-token", createdAt: at, read });
  it("alerts once for each new unread item, by title, opening it in the Inbox", async () => {
    const b = mac(), me = person("client"), later = Date.now() + 60_000;
    q.data["inbox:mine"] = { items: [item("old", 1), item("read", later, true), item("new", later)], unread: 2 };
    await act(async () => { root.render(<Bridge me={me} />); });
    q.data["inbox:mine"] = { items: [...(q.data["inbox:mine"] as { items: unknown[] }).items], unread: 2 }; // the same list again
    await act(async () => { root.render(<Bridge me={{ ...me }} />); });
    expect(b.alert.mock.calls).toEqual([[{ id: "new", title: "Item new", link: "/inbox?item=new" }]]);
  });
  it("still alerts for an item that came while they were on another part of the site (review, Dec 22)", async () => {
    const b = mac(), me = person("client");
    q.data["inbox:mine"] = { items: [], unread: 0 };
    await act(async () => { root.render(<Bridge key="home" me={me} />); });
    const came = Date.now() + 5;
    await new Promise((r) => setTimeout(r, 20));
    q.data["inbox:mine"] = { items: [item("came", came)], unread: 1 };
    await act(async () => { root.render(<Bridge key="shared video" me={me} />); }); // a new mount, after the item
    await act(async () => { root.render(<Bridge key="home again" me={me} />); });
    expect(b.alert.mock.calls.map(([a]: [{ id: string }]) => a.id)).toEqual(["came"]);
  });
  it("signed out, the app icon's number is cleared, and a browser is left alone (review, Dec 22)", () => {
    expect(() => clearUnread()).not.toThrow();
    const b = mac(); clearUnread();
    expect(b.setUnread.mock.calls).toEqual([[0]]);
  });
  it("asks nothing for a vendor, a guest, or a browser", async () => {
    mac(); await act(async () => { root.render(<Bridge me={person("vendor")} />); }); await act(async () => { root.render(<Bridge me={person("guest")} />); });
    delete (window as unknown as { wranglerDesktop?: unknown }).wranglerDesktop;
    await act(async () => { root.render(<Bridge key="web" me={person("client")} />); });
    expect(q.asked).not.toContain("inbox:mine");
  });
});

describe("F6 pages the steps never cover", () => {
  it("a release being signed, a connector's request, Google's answer", () => {
    expect(keepsPage("/releases/abc/sign", "")).toBe(true);
    expect(keepsPage("/confirm/abc", "")).toBe(true);
    expect(keepsPage("/settings/calendar", "?gcode=1&gstate=2")).toBe(true);
    expect(keepsPage("/", "")).toBe(false);
  });
});

describe("F8 the setup tracker's Mac steps", () => {
  const ticks = () => q.sent.filter((x) => (x as [string])[0] === "setupTrack:macDone").map((x) => (x as [string, { step: string }])[1].step);
  it("ticks each step once the Mac says it's on", async () => {
    mac(); await open(person("owner")); await press("Continue");
    expect(ticks()).toEqual(["alerts"]);
    await press("Open at login");
    expect(ticks()).toEqual(["alerts", "login"]);
  });
  it("a no, no answer and Not now tick nothing", async () => {
    mac({ askAlerts: vi.fn(async () => "off"), setOpenAtLogin: vi.fn(async () => false) }); await open(person("owner"));
    await press("Continue"); await press("Not now"); await press("Open at login"); await press("Not now");
    expect(title()).toBe("This Mac is ready"); expect(ticks()).toEqual([]);
  });
  it("already opening at login counts", async () => {
    mac({ openAtLogin: vi.fn(async () => true) }); await open(person("vendor"));
    expect(ticks()).toEqual(["login"]);
  });
});

describe("F7 the Mac app says it's open", () => {
  function Bridge({ me }: { me: SetupMe }) { useDesktopBridge(me); return null; }
  const draw = (me: SetupMe) => act(async () => { root.render(<Bridge me={me} />); });
  const said = () => q.sent.filter((x) => (x as [string])[0] === "myApps:opened");
  it("once they're in, not while the second step is owed, and once a page load", async () => {
    mac({ platform: "mac", appVersion: "0.1.19" }); const me = person("owner");
    await draw({ ...me, role: null } as SetupMe);
    expect(said()).toEqual([]);
    await draw(me); await draw({ ...me });
    expect(said()).toEqual([["myApps:opened", { version: "0.1.19" }]]);
  });
  it("a browser and the Windows app say nothing", async () => {
    await draw(person("owner"));
    mac({ platform: "windows", appVersion: "0.1.19" });
    await draw(person("owner"));
    expect(said()).toEqual([]);
  });
});
