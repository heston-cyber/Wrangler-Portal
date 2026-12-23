// @vitest-environment jsdom
// Settings › Downloads (Heston, Dec 23): WP for Mac from the app's own settings, for whoever the platform's setting lets have it.
//   DP1 the menu shows it only to someone who may download, for the owner and a teammate alike
//   DP2 on a Mac's browser it hands over the file; somebody who may not sees no button and asks for nothing
//   DP3 on a phone and inside the Mac app it never hands over the file, it emails the link
//   DP5 it keeps track: what was downloaded and opened, when and which version, and the button says Download again
//   DP7 the Mac app's own updates switch, only where the app has one
//   DP6 the iPhone app: coming soon with no link until there's one for this person; then a link on the phone, only a square to scan
//       on a computer, and neither inside the app itself
//   DP4 the one-row version (client, vendor, team account) is nothing at all for someone who may not, and in the Mac app
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ may: "yes" as string | undefined, asked: [] as string[], fail: "", apps: undefined as unknown }));
vi.mock("convex/react", async (orig) => ({
  ...(await orig<typeof import("convex/react")>()),
  useQuery: (f: never) => (getFunctionName(f) === "macDownload:state" && h.may ? { open: true, anyone: false, me: { email: "a@b.co", name: null, may: h.may } } : getFunctionName(f) === "myApps:mine" ? h.apps : undefined),
  useMutation: (f: never) => async () => { h.asked.push(getFunctionName(f)); return null; },
  useAction: (f: never) => async () => {
    const name = getFunctionName(f); h.asked.push(name);
    if (h.fail && name === "macDownload:start") throw new Error(h.fail);
    return name === "macDownload:newest" ? { version: "1.0.0", size: 220e6 } : { url: "#the-file", version: "1.0.0" };
  },
}));

import { DownloadsSection, AppRows, macPlace } from "../src/modules/settings/Downloads";
import { menuFor } from "../src/modules/settings/groups";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0", PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1", WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64) Chrome/140.0";

const FLIGHT = "https://beta.itunes.apple.com/v1/app/6849289675";
const have = (mac: object = {}, iphone: object = {}) => ({ mac: { may: true, downloadedAt: null, version: null, openedAt: null, openedVersion: null, ...mac }, iphone: { url: null, openedAt: null, ...iphone } });

describe("DP Settings › Downloads", () => {
  let root: Root, el: HTMLElement, said: string[];
  const agent = (ua: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
  const inApp = (more: object = {}) => { (window as unknown as { wranglerDesktop?: unknown }).wranglerDesktop = { v: 1, platform: "mac", appVersion: "0.1.18", setUnread() {}, alert() {}, onNavigate() {}, ...more }; };
  const show = (m: string) => { said.push(m); };
  const draw = (node: React.ReactNode) => act(async () => { root.render(node); });
  const press = (name: string) => act(async () => { [...el.querySelectorAll("button")].find((b) => b.textContent === name)!.click(); });
  const names = () => [...el.querySelectorAll("button")].map((b) => b.textContent);
  beforeEach(() => { h.may = "yes"; h.asked = []; h.fail = ""; h.apps = have(); said = []; agent(MAC); el = document.body.appendChild(document.createElement("div")); root = createRoot(el); });
  afterEach(() => { act(() => root.unmount()); el.remove(); delete (window as unknown as { wranglerDesktop?: unknown }).wranglerDesktop; vi.restoreAllMocks(); });

  it("DP1 the menu shows it only to someone who may download", () => {
    const you = (who: Parameters<typeof menuFor>[0]) => menuFor(who).find((g) => g.key === "you")!.items.map((s) => s.label);
    const owner = { team: false, settings: true, admin: false }, teammate = { team: true, settings: false, admin: false };
    for (const who of [owner, teammate]) {
      expect(you(who)).not.toContain("Downloads");
      expect(you({ ...who, downloads: true })).toContain("Downloads");
    }
  });
  it("DP2 a Mac's browser gets the file", async () => {
    await draw(<DownloadsSection show={show} />);
    expect(el.textContent).toContain("Version 1.0 · 220 MB");
    await press("Download for Mac");
    expect(h.asked).toEqual(["macDownload:newest", "macDownload:start"]);
    expect(location.hash).toBe("#the-file");
    expect(names()).toEqual(["Download again"]);
  });
  it("DP2 a refusal is said, and the button stays", async () => {
    h.fail = "Too many downloads this hour. Try again later.";
    await draw(<DownloadsSection show={show} />);
    await press("Download for Mac");
    expect(said).toEqual([h.fail]);
    expect(names()).toEqual(["Download for Mac"]);
  });
  for (const may of ["closed", "notInvited", "expired"]) it(`DP2 ${may}: no button, nothing asked for`, async () => {
    h.may = may;
    await draw(<><DownloadsSection show={show} /><AppRows show={show} /></>);
    expect(el.textContent).toContain("invite only for now");
    expect(names()).toEqual([]);
    expect(h.asked).toEqual([]);
  });
  for (const [where, ua] of [["a phone", PHONE], ["Windows", WINDOWS]] as const) it(`DP3 ${where} emails the link`, async () => {
    agent(ua);
    expect(macPlace()).toBe("elsewhere");
    await draw(<DownloadsSection show={show} />);
    expect(names()).toEqual(["Email me the link"]);
    await press("Email me the link");
    expect(h.asked).toEqual(["macDownload:newest", "macDownload:emailMe"]);
    expect(el.textContent).toContain("Sent. Open it on your Mac.");
  });
  it("DP3 inside the Mac app it says which version is running, and emails the link", async () => {
    inApp();
    await draw(<DownloadsSection show={show} />);
    expect(el.textContent).toContain("WP for Mac 0.1.18");
    expect(names()).toEqual(["Email me the link"]);
  });
  it("DP7 the Mac app's own updates switch: shown where the app has one, and it says what the app answered", async () => {
    const box = () => el.querySelector<HTMLInputElement>('input[role="switch"]'), click = () => act(async () => { box()!.click(); });
    await draw(<DownloadsSection show={show} />); expect(box()).toBeNull(); // a browser
    inApp(); await draw(<DownloadsSection show={show} />); expect(box()).toBeNull(); // an older copy
    await draw(null);
    inApp({ autoUpdate: async () => null, setAutoUpdate: async () => null });
    await draw(<DownloadsSection show={show} />); expect(box()).toBeNull(); // a copy that never updates itself
    await draw(null);
    let on = true, stuck = false;
    inApp({ autoUpdate: async () => on, setAutoUpdate: async (want: boolean) => (stuck ? on : (on = want)) });
    await draw(<DownloadsSection show={show} />);
    expect(box()!.checked).toBe(true);
    expect(el.textContent).toContain("and it updates itself");
    await click();
    expect([on, box()!.checked]).toEqual([false, false]);
    expect(el.textContent).not.toContain("updates itself");
    stuck = true; await click();
    expect([on, box()!.checked]).toEqual([false, false]);
    expect(said).toEqual(["That didn't change. Try Update Automatically in the WP menu."]);
    on = true; await act(async () => { window.dispatchEvent(new Event("focus")); }); // changed in the WP menu
    expect(box()!.checked).toBe(true);
  });
  it("DP4 the row: the file on a Mac, the email on a phone, nothing in the Mac app or while it isn't known", async () => {
    await draw(<AppRows plain show={show} />);
    expect(names()).toEqual(["Download for Mac"]);
    agent(PHONE); await draw(<AppRows plain show={show} />);
    expect(names()).toEqual(["Email me the link"]);
    h.may = undefined; await draw(<AppRows plain show={show} />);
    expect(el.textContent).toBe("");
    h.may = "yes"; inApp(); await draw(<AppRows plain show={show} />);
    expect(el.textContent).toBe("");
  });
  it("DP5 keeps track of what they have", async () => {
    const day = new Date(new Date().getFullYear() - 1, 11, 21, 12).getTime(), y = new Date(day).getFullYear();
    h.apps = have({ downloadedAt: day, version: "0.1.18" });
    await draw(<DownloadsSection show={show} />);
    expect(el.textContent).toContain(`Downloaded Dec 21, ${y} (version 0.1.18). Not opened yet.`);
    expect(names()).toEqual(["Download again"]);
    h.apps = have({ downloadedAt: day, version: "0.1.18", openedAt: Date.now(), openedVersion: "0.1.19" }, { url: FLIGHT, openedAt: day });
    await draw(<DownloadsSection show={show} />);
    expect(el.textContent).toContain("Last opened today.");
    expect(el.textContent).toContain(`You have it. Last opened Dec 21, ${y}.`);
  });
  it("DP6 the iPhone app", async () => {
    const link = () => el.querySelector("a")?.getAttribute("href") ?? null, square = () => !!el.querySelector("svg.square");
    await draw(<DownloadsSection show={show} />);
    expect(el.textContent).toContain("Coming soon"); expect([link(), square()]).toEqual([null, false]);
    h.apps = have({}, { url: FLIGHT });
    await draw(<DownloadsSection show={show} />);
    expect([link(), square()]).toEqual([null, true]); // on a computer the address is no use, so only the square
    agent(PHONE); await draw(<DownloadsSection show={show} />);
    expect([link(), square()]).toEqual([FLIGHT, false]);
    (window as unknown as { wranglerApp?: unknown }).wranglerApp = { v: 1 };
    try { await draw(<DownloadsSection show={show} />); expect([link(), square()]).toEqual([null, false]); }
    finally { delete (window as unknown as { wranglerApp?: unknown }).wranglerApp; }
    agent(MAC); await draw(<AppRows plain show={show} />);
    expect(names()).toEqual(["Download for Mac", "Show a code to scan"]);
    await press("Show a code to scan"); expect(square()).toBe(true);
    h.may = "notInvited"; await draw(<AppRows plain show={show} />);
    expect(el.textContent).toBe("");
  });
});
