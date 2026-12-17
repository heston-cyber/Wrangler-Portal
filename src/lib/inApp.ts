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

/** The iPhone app's own bridge (the only app that uses the hand-off page; the Mac and Windows app signs in itself). */
export function inIphoneApp(): boolean {
  return (window as unknown as { wranglerApp?: { v?: number } }).wranglerApp?.v === 1;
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
