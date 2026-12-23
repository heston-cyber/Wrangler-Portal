// App build N2 (Dec 17): in-app page mode. A portal page opened by the iPhone or Mac app (the hand-off page sets it, and
// so does ?app=1 on any address) is shown inside the app's own frame: the app draws the header (back, title, share), so
// the portal's own tab bar, side menu, trail and top bar hide, and so do the "install on your phone" prompts. It lasts
// for this tab's life (sessionStorage), so moving between pages keeps it.
// Fable review (M1, L5): only inside the apps. The iPhone app puts window.wranglerApp = { v: 1, … } on the page before it
// loads (a script the web view injects at document start); the Mac and Windows app has its bridge (lib/desktop.ts). An
// ordinary browser has neither, so a link can't sign it in to someone else's login or hide its menus.
export const IN_APP_KEY = "wp-in-app";

/** This page is inside one of the apps (their own marker, which a web page can't give a browser). */
export function inAppShell(): boolean {
  const w = window as unknown as { wranglerApp?: { v?: number }; wranglerDesktop?: { v?: number } };
  return w.wranglerApp?.v === 1 || w.wranglerDesktop?.v === 1;
}

/** The Mac (or Windows) app. Its menus open on hover and are glass (C-093, C-094); it lists downloads (C-088). */
export function inDesktopApp(): boolean {
  return typeof window !== "undefined" && (window as unknown as { wranglerDesktop?: { v?: number } }).wranglerDesktop?.v === 1;
}

/** The iPhone app's own bridge (the only app that uses the hand-off page; the Mac and Windows app signs in itself). */
export function inIphoneApp(): boolean {
  return (window as unknown as { wranglerApp?: { v?: number } }).wranglerApp?.v === 1;
}

/** C-064/C-065 (Dec 19): what the iPhone app tells its pages (apps ff16bda, build 10), on window.wranglerApp:
 *  - bottom: the points its floating tab bar covers at the bottom of the page (also the CSS var --wr-app-bottom);
 *  - holdMs: how long a press-and-hold takes (Apple's, 500 ms);
 *  - menu(open): a glass menu opened (true) or closed (false): the app hides its tab bar in between.
 *  Each is optional: an older build gives none, and the page falls back to the tab bar's usual height and 500 ms. */
type AppBridge = { v?: number; bottom?: unknown; holdMs?: unknown; menu?: unknown };
const bridge = (): AppBridge | null => { const w = (window as unknown as { wranglerApp?: AppBridge }).wranglerApp; return w?.v === 1 ? w : null; };
export const APP_TABBAR = 108;
const num = (x: unknown, lo: number, hi: number) => (typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi ? x : null);
/** The strip at the bottom of the page a menu must keep clear of: the app's tab bar, unless the app hides it while a
 *  menu is open (then only the phone's own home-bar area, which `safe` is). */
export function appBottom(safe = 0): number {
  const b = bridge();
  if (!b) return safe;
  if (typeof b.menu === "function") return safe;
  return Math.max(safe, num(b.bottom, 0, 400) ?? APP_TABBAR);
}
/** What the app's own bars take from the height of a dialog: its top bar and its tab bar, as it says in the CSS vars. */
export function appBars(): number {
  if (!bridge()) return 0;
  const css = getComputedStyle(document.documentElement), px = (k: string, or: number) => num(parseFloat(css.getPropertyValue(k)), 0, 400) ?? or;
  return px("--wr-app-top", 0) + px("--wr-app-bottom", 94);
}
/** How long a hold takes: the app's (Apple's) when it says, else 500 ms. */
export function holdMs(): number { return num(bridge()?.holdMs, 150, 1500) ?? 500; }
/** Tell the app a glass menu opened or closed (it hides its tab bar meanwhile). Always paired by the menu. */
export function appMenu(open: boolean) {
  try { const m = bridge()?.menu; if (typeof m === "function") (m as (o: boolean) => void)(open); } catch { /* the menu still works */ }
}

/** C-174 (Dec 23): the iPhone app has the main calendar as its own page, opened on one part's things. When it can
 *  (window.wranglerApp.openCalendar), a tap that would show that part's calendar opens the app's instead. False: this
 *  page shows its own (a browser, the Mac, an older build). Only ever from a tap, never as a page loads. */
export function openAppCalendar(part: "tasks" | "marketing"): boolean {
  const open = (bridge() as { openCalendar?: unknown } | null)?.openCalendar;
  if (typeof open !== "function") return false;
  try { (open as (p: string) => void)(part); return true; } catch { return false; }
}

/** C-082 on the iPhone (Dec 22, apps 04bcfc0, build 15): Google's sign-in runs in the app's own sign-in sheet, which
 *  comes back to the app; sent to a browser instead, the answer ends up where nobody is signed in to the portal.
 *  "add" is another Google account (More calendars), "connect" is the business's own calendar. The app says how it ended
 *  with an event. null: a browser, or an app build without it, so the page opens Google itself as before. */
export type GoogleInApp = { email: string } | { cancelled: true };
const GOOGLE_CALLS = { add: ["addGoogleCalendar", "wranglerApp:calendarAdded"], connect: ["connectGoogleCalendar", "wranglerApp:calendarConnected"] } as const;
export const GOOGLE_WAIT_MS = 5 * 60_000; // no word from the app by then: the button is freed (a late answer still saves, and the page shows it)
export function googleInApp(kind: keyof typeof GOOGLE_CALLS): Promise<GoogleInApp> | null {
  const [call, event] = GOOGLE_CALLS[kind];
  const b = bridge() as Record<string, unknown> | null;
  if (typeof b?.[call] !== "function") return null;
  return new Promise((resolve, reject) => {
    const end = () => { window.removeEventListener(event, heard); clearTimeout(timer); };
    const heard = (e: Event) => {
      end();
      const d = ((e as CustomEvent).detail ?? {}) as { email?: unknown; error?: unknown };
      if (typeof d.error === "string" && d.error) reject(new Error(d.error));
      else resolve(typeof d.email === "string" && d.email ? { email: d.email } : { cancelled: true });
    };
    const timer = setTimeout(() => { end(); resolve({ cancelled: true }); }, GOOGLE_WAIT_MS);
    window.addEventListener(event, heard);
    try { (b[call] as () => void)(); } catch (e) { end(); reject(e); }
  });
}

/** True when this tab is a page inside the app. */
export function inApp(): boolean {
  if (!inAppShell()) return false;
  try { return sessionStorage.getItem(IN_APP_KEY) === "1"; } catch { return false; }
}

/** Remember that this tab is inside the app and show the page that way. */
export function setInApp() {
  if (!inAppShell()) return;
  try { sessionStorage.setItem(IN_APP_KEY, "1"); } catch { /* the page still works, with its own menu */ }
  document.documentElement.classList.add("in-app");
}

/** At start-up: ?app=1 turns the mode on; a tab already marked keeps it. */
export function markInApp() {
  if (!inAppShell()) return;
  try { if (new URLSearchParams(location.search).get("app") === "1") sessionStorage.setItem(IN_APP_KEY, "1"); } catch { /* ignore */ }
  if (inApp()) document.documentElement.classList.add("in-app");
}

/** Fable re-check L1: the hand-off code comes from the iPhone app itself (window.wranglerApp.handoff, set by the app
 *  only for the hand-off page it loads), never from the address, so a link to /app-handoff followed inside the app can't
 *  sign it in to someone else's login. Read once, then gone. The Mac and Windows app doesn't use the hand-off. */
export function handoffCode(): string {
  const w = window as unknown as { wranglerApp?: { v?: number; handoff?: unknown } };
  if (w.wranglerApp?.v !== 1) return "";
  const c = typeof w.wranglerApp.handoff === "string" ? w.wranglerApp.handoff : "";
  try { delete w.wranglerApp.handoff; } catch { /* read-only: it is spent on the server anyway */ }
  return /^[0-9a-f]{64}$/.test(c) ? c : "";
}

/** Only this site's own pages: one leading "/", never "//", a backslash, a space or a scheme; never the hand-off page. */
export function safeAppPath(p: string | null | undefined): string {
  return p && /^\/(?![/\\])[^\s\\]*$/.test(p) && !/^\/app-handoff(?:[/?#]|$)/i.test(p) ? p : "/";
}
