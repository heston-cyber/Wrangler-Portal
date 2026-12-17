// H4 (Dec 16): after a deploy, a tab opened on the old build asks for script files that are gone (their names carry the
// old build's hash), and the page breaks. The cure is one reload, which fetches the new app page and the new files.
// Guarded against loops: at most one such reload in 10 minutes for this tab (sessionStorage), so a file that is really
// missing shows the error page (and reaches Sentry) instead of reloading forever.
//
// Dec 17 (Sentry PORTAL-WEB-2): stopping Vite's error with preventDefault made the import resolve to undefined, and the
// page read it ("reading 'Recurring'") in the moment before the reload. Now Vite's error is never stopped. Every
// dynamic import in the site goes through chunkSafe (lazy pages through lib/lazy.ts): on a missing file it starts the
// reload and hands the page a promise that never settles, so the page keeps showing what it had (or its loading
// state) until the new build arrives. Nothing throws and nothing reads undefined. When the guard says no, the error
// goes on to the error page and Sentry as before.
const KEY = "wp-chunk-reload";
const WINDOW_MS = 10 * 60 * 1000;

export function shouldReload(store: Pick<Storage, "getItem" | "setItem">, now: number): boolean {
  let last = 0;
  try { last = Number(store.getItem(KEY)) || 0; } catch { /* storage blocked: fall through */ }
  if (now - last < WINDOW_MS) return false;
  try { store.setItem(KEY, String(now)); } catch { return false; } // can't record it, so can't guard: no reload
  return true;
}

let reloading = false;
let lastPreloadError: unknown = undefined;
let target: Window | undefined;

/** The browsers' words for a script or style file that couldn't be fetched (Chrome, Firefox, Safari, Vite's CSS). */
const CHUNK_WORDS = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i;
export function isChunkError(err: unknown): boolean {
  if (err !== undefined && err === lastPreloadError) return true;
  return err instanceof Error && CHUNK_WORDS.test(err.message);
}

/** Start the one reload onto the new build. True when this tab is reloading (now or already). */
export function startReload(win: Window | undefined = target ?? (typeof window !== "undefined" ? window : undefined)): boolean {
  if (reloading) return true;
  if (!win || !shouldReload(win.sessionStorage, Date.now())) return false;
  reloading = true;
  win.location.reload();
  return true;
}

/** Wraps a dynamic import: a missing file starts the reload and never settles; anything else (or a missing file the
 *  guard won't reload for) is passed on unchanged. Never resolves to anything but the module. */
export function chunkSafe<T>(p: Promise<T>): Promise<T> {
  return p.catch((err: unknown) => {
    if (isChunkError(err) && startReload()) return new Promise<T>(() => { /* the page is reloading */ });
    throw err;
  });
}

export function installChunkReload(win: Window = window): void {
  target = win;
  win.addEventListener("vite:preloadError", (event) => {
    // Remember Vite's error so chunkSafe knows it when it arrives. Vite's own error is never stopped (no preventDefault):
    // the import rejects with it, and chunkSafe decides.
    lastPreloadError = (event as Event & { payload?: unknown }).payload;
  });
}

/** For tests: forget this tab's state. */
export function resetChunkReloadForTests() { reloading = false; lastPreloadError = undefined; target = undefined; }
