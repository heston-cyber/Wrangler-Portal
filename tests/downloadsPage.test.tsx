// @vitest-environment jsdom
// Settings › Downloads (Heston, Dec 23): WP for Mac from the app's own settings, for whoever the platform's setting lets have it.
//   DP1 the menu shows it only to someone who may download, for the owner and a teammate alike
//   DP2 on a Mac's browser it hands over the file; somebody who may not sees no button and asks for nothing
//   DP3 on a phone and inside the Mac app it never hands over the file, it emails the link
//   DP4 the one-row version (client, vendor, team account) is nothing at all for someone who may not, and in the Mac app
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({ may: "yes" as string | undefined, asked: [] as string[], fail: "" }));
vi.mock("convex/react", async (orig) => ({
  ...(await orig<typeof import("convex/react")>()),
  useQuery: (f: never) => (getFunctionName(f) === "macDownload:state" && h.may ? { open: true, anyone: false, me: { email: "a@b.co", name: null, may: h.may } } : undefined),
  useMutation: (f: never) => async () => { h.asked.push(getFunctionName(f)); return null; },
  useAction: (f: never) => async () => {
    const name = getFunctionName(f); h.asked.push(name);
    if (h.fail && name === "macDownload:start") throw new Error(h.fail);
    return name === "macDownload:newest" ? { version: "1.0.0", size: 220e6 } : { url: "#the-file", version: "1.0.0" };
  },
}));

import { DownloadsSection, MacDownloadRow, macPlace } from "../src/modules/settings/Downloads";
import { menuFor } from "../src/modules/settings/groups";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0", PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1", WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64) Chrome/140.0";

describe("DP Settings › Downloads", () => {
  let root: Root, el: HTMLElement, said: string[];
  const agent = (ua: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
  const inApp = () => { (window as unknown as { wranglerDesktop?: unknown }).wranglerDesktop = { v: 1, platform: "darwin", appVersion: "0.1.18", setUnread() {}, alert() {}, onNavigate() {} }; };
  const show = (m: string) => { said.push(m); };
  const draw = (node: React.ReactNode) => act(async () => { root.render(node); });
  const press = (name: string) => act(async () => { [...el.querySelectorAll("button")].find((b) => b.textContent === name)!.click(); });
  const names = () => [...el.querySelectorAll("button")].map((b) => b.textContent);
  beforeEach(() => { h.may = "yes"; h.asked = []; h.fail = ""; said = []; agent(MAC); el = document.body.appendChild(document.createElement("div")); root = createRoot(el); });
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
    await draw(<><DownloadsSection show={show} /><MacDownloadRow show={show} /></>);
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
  it("DP4 the row: the file on a Mac, the email on a phone, nothing in the Mac app or while it isn't known", async () => {
    await draw(<MacDownloadRow plain show={show} />);
    expect(names()).toEqual(["Download for Mac"]);
    agent(PHONE); await draw(<MacDownloadRow plain show={show} />);
    expect(names()).toEqual(["Email me the link"]);
    h.may = undefined; await draw(<MacDownloadRow plain show={show} />);
    expect(el.textContent).toBe("");
    h.may = "yes"; inApp(); await draw(<MacDownloadRow plain show={show} />);
    expect(el.textContent).toBe("");
  });
});
