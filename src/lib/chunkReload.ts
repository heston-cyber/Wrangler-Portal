// H4 (Dec 16): after a deploy, a tab opened on the old build asks for script files that are gone (their names carry the
// old build's hash), and the page breaks. Vite tells us with "vite:preloadError"; the cure is one reload, which fetches
// the new app page and the new files. Guarded against loops: at most one such reload in 10 minutes for this tab
// (sessionStorage), so a file that is really missing shows the error page instead of reloading forever.
const KEY = "wp-chunk-reload";
const WINDOW_MS = 10 * 60 * 1000;

export function shouldReload(store: Pick<Storage, "getItem" | "setItem">, now: number): boolean {
  let last = 0;
  try { last = Number(store.getItem(KEY)) || 0; } catch { /* storage blocked: fall through */ }
  if (now - last < WINDOW_MS) return false;
  try { store.setItem(KEY, String(now)); } catch { return false; } // can't record it, so can't guard: no reload
  return true;
}

export function installChunkReload(win: Window = window): void {
  win.addEventListener("vite:preloadError", (event) => {
    if (!shouldReload(win.sessionStorage, Date.now())) return; // let the error reach the error page
    event.preventDefault(); // stop Vite throwing while the page reloads
    win.location.reload();
  });
}
