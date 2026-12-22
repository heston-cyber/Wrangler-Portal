// C-082 on the Mac (Dec 22): which app the pages name when they open Google.
import { afterEach, expect, test, vi } from "vitest";
import { returnApp } from "../src/lib/desktop";

const bridge = (extra: object) => ({ v: 1, platform: "darwin", appVersion: "0.1.7", setUnread() {}, alert() {}, onNavigate() {}, ...extra });
const inside = (b?: object) => vi.stubGlobal("window", b ? { wranglerDesktop: b } : {});
afterEach(() => vi.unstubAllGlobals());

test("RA1 the Mac app's own addresses are passed on", () => {
  for (const returnScheme of ["wranglerportal-mac", "wranglerportal-mac-preview"]) { inside(bridge({ returnScheme })); expect(returnApp()).toEqual({ app: returnScheme }); }
});
test("RA2 the website, older apps and an address we don't know: as before", () => {
  inside(); expect(returnApp()).toEqual({});
  for (const b of [bridge({}), bridge({ returnScheme: null }), bridge({ returnScheme: "https" }), { returnScheme: "wranglerportal-mac" }]) { inside(b); expect(returnApp()).toEqual({}); }
});
