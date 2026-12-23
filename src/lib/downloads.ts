// C-088 (Heston, Dec 22): the downloads going on now, for the Mac app's download status (ui/DownloadsButton.tsx). They
// come from two places: the app's own list (its bridge, 0.1.8 on) and the files this page streams to disk itself
// (lib/download.ts). A plain browser shows its own downloads, so nothing is drawn there.
import { useSyncExternalStore } from "react";

export type DownloadRow = { id: string; name: string; received: number; total: number | null; state: "downloading" | "done" | "failed" | "cancelled"; startedAt: number };
type Bridge = {
  v?: number; onDownloads?: (h: (list: DownloadRow[]) => void, o?: { keep: boolean }) => void; cancelDownload?: (id: string) => void;
  // C-119: each is optional, so an older copy of the app is never asked
  revealDownload?: (id: string) => Promise<boolean>; clearDownloads?: (ids?: string[]) => void; savedDownload?: (f: { name: string; received: number }) => Promise<boolean>;
};
const bridge = (): Bridge | null => { const d = (window as unknown as { wranglerDesktop?: Bridge }).wranglerDesktop; return d?.v === 1 ? d : null; };
/** How long a finished, failed or cancelled download stays in the list. An app that can show files in Finder keeps its
 *  finished ones until they're cleared or it quits (C-119). */
export const KEEP_MS = 60_000;

let fromApp: DownloadRow[] = [];
const mine = new Map<string, { row: DownloadRow; stop: () => void }>();
let list: DownloadRow[] = [];
const heard = new Set<() => void>();
/** The last few seconds of each one, for the time left. */
const marks = new Map<string, Array<{ at: number; received: number }>>();
const WINDOW = 10_000;

function changed(now = Date.now()) {
  list = [...fromApp, ...[...mine.values()].map((m) => m.row)].sort((a, b) => a.startedAt - b.startedAt);
  for (const r of list) {
    if (r.state !== "downloading") { marks.delete(r.id); continue; }
    const m = marks.get(r.id) ?? [];
    if (!m.length || m[m.length - 1].received !== r.received) m.push({ at: now, received: r.received });
    while (m.length > 2 && now - m[1].at > WINDOW) m.shift();
    marks.set(r.id, m);
  }
  for (const id of marks.keys()) if (!list.some((r) => r.id === id)) marks.delete(id);
  for (const id of missing) if (!list.some((r) => r.id === id)) missing.delete(id);
  heard.forEach((f) => f());
}

/** Seconds left at the speed of the last ten seconds; null when it can't be told yet. */
export function secondsLeft(r: DownloadRow, now = Date.now()): number | null {
  const m = marks.get(r.id);
  if (!r.total || !m || m.length < 2) return null;
  const a = m[0], b = m[m.length - 1], took = Math.max(b.at, now) - a.at;
  if (took < 1000 || b.received <= a.received) return null;
  return Math.max(0, r.total - r.received) / ((b.received - a.received) / took) / 1000;
}

let seq = 0, tellAt = 0, later: ReturnType<typeof setTimeout> | undefined;
/** At most four times a second while bytes come in. */
function soon() {
  if (later) return;
  later = setTimeout(() => { later = undefined; tellAt = Date.now(); changed(); }, Math.max(0, 250 - (Date.now() - tellAt)));
}
/** One file this page saves itself. `signal` stops it when its x is pressed. */
export function trackDownload(name: string, total: number | null) {
  const id = `p${++seq}`, stop = new AbortController();
  const set = (to: Partial<DownloadRow>) => { const m = mine.get(id); if (m) m.row = { ...m.row, ...to }; };
  mine.set(id, { row: { id, name, received: 0, total: total || null, state: "downloading", startedAt: Date.now() }, stop: () => stop.abort() });
  changed();
  return {
    signal: stop.signal,
    progress: (received: number) => { set({ received }); soon(); },
    /** `handedOver`: the app lists the finished file itself, so this row gives way to that one. */
    end: (state: "done" | "failed" | "cancelled", handedOver?: boolean, savedAs?: string) => {
      const giveWay = () => setTimeout(() => { mine.delete(id); changed(); }, 400);
      if (handedOver && bridge()?.onDownloads) { giveWay(); return; }
      // From a save box: the app is told, and lists the file itself when it knows where it went (C-119).
      const d = bridge(), received = mine.get(id)?.row.received ?? 0;
      if (state === "done" && savedAs && d?.savedDownload) void Promise.resolve().then(() => d.savedDownload!({ name: savedAs, received })).then((took) => { if (took === true) giveWay(); }).catch(() => { /* this row stays, with no button */ });
      set({ state }); changed(); setTimeout(() => { mine.delete(id); changed(); }, KEEP_MS);
    },
  };
}
export function cancelDownload(id: string) {
  const m = mine.get(id);
  if (m) m.stop(); else { try { bridge()?.cancelDownload?.(id); } catch { /* the app went away */ } }
}

/** C-119 (Heston, Dec 22): "a little button next to the downloaded files that says reveal in Finder". Only for a file the
 *  app saved, in an app new enough to do it. */
export const canReveal = (r?: DownloadRow) => typeof bridge()?.revealDownload === "function" && (!r || (r.state === "done" && !missing.has(r.id) && fromApp.some((a) => a.id === r.id)));
/** C-134: files that weren't where they were saved. Kept here, not in the list's own window, so closing and opening it
 *  doesn't offer the button again. */
const missing = new Set<string>();
export const isMissing = (id: string) => missing.has(id);
/** False: the file isn't where it was saved any more. Call it straight from a click. */
export async function reveal(id: string): Promise<boolean> {
  let there = false;
  try { there = (await bridge()?.revealDownload?.(id)) === true; } catch { /* the app went away */ }
  if (!there) { missing.add(id); changed(); }
  return there;
}
/** Takes what's finished, failed or stopped off the list. The files stay where they are. */
export function clearFinished() {
  for (const [id, m] of mine) if (m.row.state !== "downloading") mine.delete(id);
  try { bridge()?.clearDownloads?.(); } catch { /* the app went away */ }
  changed();
}

const isRow = (x: unknown): x is DownloadRow => { const r = x as DownloadRow; return !!r && typeof r.id === "string" && typeof r.name === "string" && Number.isFinite(r.received) && ["downloading", "done", "failed", "cancelled"].includes(r.state); };
let asked = false;
/** Starts hearing the app's list. Once for this page's life: the app keeps one listener, and the list outlives any one button. */
export function hearApp() {
  if (asked) return;
  asked = true;
  try {
    const hear = (rows: DownloadRow[]) => { fromApp = Array.isArray(rows) ? rows.filter(isRow) : []; changed(); };
    if (canReveal()) bridge()?.onDownloads?.(hear, { keep: true }); else bridge()?.onDownloads?.(hear);
  } catch { /* an older app */ }
}
function listen(f: () => void) {
  hearApp();
  heard.add(f);
  return () => { heard.delete(f); };
}
/** Everything listed now. */
export const downloads = () => list;
export const useDownloads = () => useSyncExternalStore(listen, downloads, downloads);
/** The status is drawn inside the Mac app only. */
export const showsDownloads = () => !!bridge();

/** Sizes as Finder writes them: 6.23 GB, 47.1 MB, 812 KB. */
export const sizeText = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${n ? Math.max(1, Math.round(n / 1e3)) : 0} KB`);
export function leftText(s: number | null): string {
  if (s === null) return "";
  if (s < 5) return "A few seconds";
  if (s < 55) return `About ${Math.max(5, Math.round(s / 5) * 5)} seconds`;
  if (s < 90) return "About a minute";
  if (s < 55 * 60) return `About ${Math.round(s / 60)} minutes`;
  if (s < 90 * 60) return "About an hour";
  return `About ${Math.round(s / 3600)} hours`;
}
/** The two lines of a row. */
export function rowText(r: DownloadRow, now = Date.now()): { title: string; line: string } {
  const q = `“${r.name}”`;
  if (r.state === "done") return { title: `Downloaded ${q}`, line: sizeText(r.received) };
  if (r.state === "cancelled") return { title: `Stopped ${q}`, line: "Nothing was saved." };
  if (r.state === "failed") return { title: `Couldn’t download ${q}`, line: "The connection was lost. Try it again." };
  if (!r.received) return { title: `Preparing to download ${q}`, line: "Preparing…" };
  const left = leftText(secondsLeft(r, now));
  return { title: `Downloading ${q}`, line: `${sizeText(r.received)}${r.total ? ` of ${sizeText(r.total)}` : ""}${left ? ` – ${left}` : ""}` };
}
/** How far along they all are together, 0 to 1; null while a size isn't known. */
export function overall(rows: DownloadRow[]): number | null {
  const on = rows.filter((r) => r.state === "downloading");
  if (!on.length) return rows.length ? 1 : 0;
  if (on.some((r) => !r.total)) return null;
  const total = on.reduce((a, r) => a + r.total!, 0);
  return total ? Math.min(1, on.reduce((a, r) => a + r.received, 0) / total) : null;
}
