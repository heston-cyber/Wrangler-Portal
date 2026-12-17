// App build N2 (Dec 17): in-app page mode. A portal page opened by the iPhone or Mac app (the hand-off page sets it, and
// so does ?app=1 on any address) is shown inside the app's own frame: the app draws the header (back, title, share), so
// the portal's own tab bar, side menu, trail and top bar hide, and so do the "install on your phone" prompts. It lasts
// for this tab's life (sessionStorage), so moving between pages keeps it.
export const IN_APP_KEY = "wp-in-app";

/** True when this tab is a page inside the app. */
export function inApp(): boolean {
  try { return sessionStorage.getItem(IN_APP_KEY) === "1"; } catch { return false; }
}

/** Remember that this tab is inside the app and show the page that way. */
export function setInApp() {
  try { sessionStorage.setItem(IN_APP_KEY, "1"); } catch { /* the page still works, with its own menu */ }
  document.documentElement.classList.add("in-app");
}

/** At start-up: ?app=1 turns the mode on; a tab already marked keeps it. */
export function markInApp() {
  try { if (new URLSearchParams(location.search).get("app") === "1") sessionStorage.setItem(IN_APP_KEY, "1"); } catch { /* ignore */ }
  if (inApp()) document.documentElement.classList.add("in-app");
}

/** Only this site's own pages: one leading "/", never "//", a backslash, a space or a scheme. */
export function safeAppPath(p: string | null | undefined): string {
  return p && /^\/(?![/\\])[^\s\\]*$/.test(p) ? p : "/";
}
