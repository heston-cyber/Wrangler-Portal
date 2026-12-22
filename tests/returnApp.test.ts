// C-082 on the Mac (Dec 22): which app the pages name when they open Google.
import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { returnApp } from "../src/lib/desktop";
import { GOOGLE_WAIT_MS, googleInApp } from "../src/lib/inApp";

const bridge = (extra: object) => ({ v: 1, platform: "darwin", appVersion: "0.1.7", setUnread() {}, alert() {}, onNavigate() {}, ...extra });
const inside = (b?: object) => vi.stubGlobal("window", b ? { wranglerDesktop: b } : {});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test("RA1 the Mac app's own addresses are passed on", () => {
  for (const returnScheme of ["wranglerportal-mac", "wranglerportal-mac-preview"]) { inside(bridge({ returnScheme })); expect(returnApp()).toEqual({ app: returnScheme }); }
});
test("RA2 the website, older apps and an address we don't know: as before", () => {
  inside(); expect(returnApp()).toEqual({});
  for (const b of [bridge({}), bridge({ returnScheme: null }), bridge({ returnScheme: "https" }), { returnScheme: "wranglerportal-mac" }]) { inside(b); expect(returnApp()).toEqual({}); }
});
test("RA3 all three buttons that open Google name the app", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  const settings = read("src/modules/settings/CalendarSettings.tsx"), calendar = read("src/modules/production/Calendar.tsx");
  expect(settings).toContain("addGoogle(returnApp())");
  for (const s of [settings, calendar]) expect(s).toMatch(/const app = returnApp\(\); .*await authUrl\(app\)/);
});

// C-082 on the iPhone (Dec 22): Google opens in the app's own sign-in sheet, and the app says how it ended.
const phone = (extra: object) => { const w = Object.assign(new EventTarget(), { wranglerApp: { v: 1, ...extra } }); vi.stubGlobal("window", w); return w; };
const said = (w: EventTarget, name: string, detail: unknown) => w.dispatchEvent(Object.assign(new Event(name), { detail }));
test("RA4 the iPhone app is asked to run Google's sign-in, and its answer comes back", async () => {
  for (const [kind, call, event] of [["add", "addGoogleCalendar", "wranglerApp:calendarAdded"], ["connect", "connectGoogleCalendar", "wranglerApp:calendarConnected"]] as const) {
    const fn = vi.fn(), w = phone({ [call]: fn });
    const ok = googleInApp(kind)!; expect(fn).toHaveBeenCalledTimes(1);
    said(w, event, { email: "me@example.com" }); expect(await ok).toEqual({ email: "me@example.com" });
    const shut = googleInApp(kind)!; said(w, event, { cancelled: true }); expect(await shut).toEqual({ cancelled: true });
    const bad = googleInApp(kind)!; said(w, event, { error: "Google said no." }); await expect(bad).rejects.toThrow("Google said no.");
  }
});
test("RA5 a browser, an older app and the other call's name: the page opens Google itself", () => {
  vi.stubGlobal("window", {}); expect(googleInApp("add")).toBeNull();
  phone({}); expect(googleInApp("add")).toBeNull();
  phone({ addGoogleCalendar() {} }); expect(googleInApp("connect")).toBeNull();
  phone({ v: 2, addGoogleCalendar() {} }); expect(googleInApp("add")).toBeNull();
});
test("RA6 no word from the app: the button is freed after five minutes", async () => {
  vi.useFakeTimers(); phone({ addGoogleCalendar() {} });
  const r = googleInApp("add")!; vi.advanceTimersByTime(GOOGLE_WAIT_MS); expect(await r).toEqual({ cancelled: true });
});
test("RA7 all three buttons ask the app first", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  const settings = read("src/modules/settings/CalendarSettings.tsx"), calendar = read("src/modules/production/Calendar.tsx");
  expect(settings).toContain('googleInApp("add")');
  for (const s of [settings, calendar]) expect(s).toContain('googleInApp("connect")');
});
