// Downloads on the client's side (C3, Oct 23). Bunny's files live on another domain, so a plain link only plays
// them; these fetch the bytes and hand the browser a real download. One file saves as it is; a project saves as a
// zip built here (stored, not compressed: video doesn't shrink), streamed straight to disk where the browser allows
// it (Chrome, Edge) and gathered in memory elsewhere (Safari, Firefox).
import { Zip, ZipPassThrough } from "fflate";
import { trackDownload } from "./downloads";

export type Progress = { done: number; total: number; file: string; files: number; ofFiles: number };
type Sink = { write: (chunk: Uint8Array) => Promise<void>; close: () => Promise<void>; abort: () => Promise<void>; handsOver?: boolean; /** the name it was given in the save box */ savedAs?: string };

const safeName = (s: string) => s.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim() || "file";

// Where the bytes go: a file on disk picked up front (streams; no memory limit), or a Blob at the end.
async function openSink(name: string, mime: string): Promise<Sink> {
  const w = window as unknown as { showSaveFilePicker?: (o: { suggestedName: string; types: Array<{ description: string; accept: Record<string, string[]> }> }) => Promise<{ name?: string; getFile?: () => Promise<{ size: number }>; remove?: () => Promise<void>; createWritable: () => Promise<{ write: (c: Uint8Array) => Promise<void>; close: () => Promise<void>; abort: () => Promise<void> }> }> };
  if (w.showSaveFilePicker) {
    const ext = name.includes(".") ? "." + name.split(".").pop()! : "";
    const handle = await w.showSaveFilePicker({ suggestedName: name, types: ext ? [{ description: mime, accept: { [mime]: [ext] } }] : [] });
    const ws = await handle.createWritable();
    return {
      savedAs: handle.name ?? name,
      write: (c) => ws.write(c), close: () => ws.close(),
      // The save box makes an empty file at once (or empties the one being replaced): with nothing saved, it goes again.
      abort: async () => { await ws.abort(); if (handle.remove && (await handle.getFile?.())?.size === 0) await handle.remove(); },
    };
  }
  const chunks: Uint8Array[] = [];
  return {
    handsOver: true, // the browser (or the Mac app) saves it from here, and lists it itself
    write: async (c) => { chunks.push(c); },
    close: async () => {
      const url = URL.createObjectURL(new Blob(chunks as BlobPart[], { type: mime }));
      const a = document.createElement("a");
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    abort: async () => { chunks.length = 0; },
  };
}

async function pump(url: string, onChunk: (c: Uint8Array) => Promise<void>, onBytes: (n: number) => void, signal: AbortSignal): Promise<number> {
  const res = await fetch(url, { signal });
  if (!res.ok || !res.body) throw new Error(`The file couldn't be fetched (${res.status}).`);
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    await onChunk(value);
    got += value.byteLength;
    onBytes(got);
  }
  return got;
}

// D152: full-resolution files keep their own type (.mov, .mxf…), so the save box offers the right one.
const MIME: Record<string, string> = { mp4: "video/mp4", m4v: "video/x-m4v", mov: "video/quicktime", mxf: "application/mxf", mkv: "video/x-matroska", avi: "video/x-msvideo", webm: "video/webm" };
const mimeOf = (name: string) => MIME[(/\.([A-Za-z0-9]+)$/.exec(name)?.[1] ?? "").toLowerCase()] ?? "application/octet-stream";

// Dec 9 (Heston: "The download fails on iPhone Chrome"). Without the save box (every iPhone browser, Safari, Firefox,
// older Android Chrome) the bytes can only be gathered in memory, and a phone can't hold a 1 GB cut: the tab dies.
// Those browsers hand the file to their own download manager instead, which writes straight to storage.

/** Can this browser stream a download to disk from the page (the save box)? */
export const canStreamToDisk = () => typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === "function";

/** A phone or tablet (an iPad says it's a Mac, but has a touch screen; Android's "desktop site" still says mobile). */
export const isHandheld = () => {
  const n = navigator as Navigator & { maxTouchPoints?: number; userAgentData?: { mobile?: boolean } };
  return /iPhone|iPad|iPod|Android/i.test(n.userAgent) || n.userAgentData?.mobile === true || (/Macintosh/i.test(n.userAgent) && (n.maxTouchPoints ?? 0) > 1);
};

/** The most a phone's page should gather in memory before handing a file over. */
export const PHONE_MEMORY_LIMIT = 150e6;

export type NativeLink = { url: string; attachment?: boolean; fallback?: boolean };

/** Dec 22 (Heston: "I don't think it's downloading the original"): the original isn't there any more and only the
 *  smaller copy is. Thrown before anything is saved, so the person is asked first. */
export class CopyOnly extends Error {
  constructor() { super("Only the smaller copy is left."); }
}
export type Ask = { title: string; body: string; yes: string; danger: boolean };
/** "1080p", from a copy's own name ("Cut_1080p.mp4"). */
export const copySize = (name: string) => /_(\d{3,4}p)\.mp4$/.exec(name)?.[1] ?? "smaller";
export const copyAsk = (name: string): Ask => ({ title: "Save the smaller copy?", body: `The original isn't available any more. There's a ${copySize(name)} copy you can save instead.`, yes: "Save the copy", danger: false });
const READY: Ask = { title: "Ready to save", body: "Choose where to save the file.", yes: "Save", danger: false };
type CutLink = { url: string; name: string; fallback: boolean; attachment?: boolean };
/** `attach`: marked as a download, for a browser with no save box. `note`: when it goes on the owner's download list. */
export type GetHow = { attach?: true; note?: "later" | "original" };
/**
 * Saves one cut. `get` asks for its link. When only
 * the copy is left, `ask` is put to the person before anything is saved, and it's saved under the copy's own name.
 * The save box opens after that: picking a file there empties it at once, so a No must come before it; the link that's
 * used is made once a place is picked (a box that's closed isn't a download). If the first look took so long that the browser no longer counts the click, one more click is asked for. Null: they said no, closed the
 * save box or stopped it. `copy`: the size of the copy that was saved ("1080p"), or null for the original.
 */
export async function saveCut(o: { get: (how: GetHow) => Promise<CutLink>; name: string; bytes: number | null; onProgress: (p: Progress) => void; ask: (q: Ask) => Promise<boolean> }): Promise<{ how: "browser" | "saved" | "opened"; copy: string | null } | null> {
  if (canStreamToDisk()) {
    const r = await o.get({ note: "later" });
    if (r.fallback && !(await o.ask(copyAsk(r.name)))) return null;
    const save = () => downloadOne(async () => {
      const now = await o.get({});
      if (now.fallback !== r.fallback) throw new Error("The file changed just now. Try the download again.");
      return now.url;
    }, r.fallback ? r.name : o.name, r.fallback ? null : o.bytes, o.onProgress);
    let ok: boolean;
    try { ok = await save(); }
    catch (e) { if ((e as Error).name !== "SecurityError") throw e; ok = (await o.ask(READY)) && await save(); }
    return ok ? { how: "saved", copy: r.fallback ? copySize(r.name) : null } : null;
  }
  let copyName: string | null = null;
  const run = (name: string, bytes: number | null) => downloadWithoutSaveBox(async () => {
    const r = await o.get({ attach: true, ...(copyName ? {} : { note: "original" as const }) });
    if (r.fallback && !copyName) { copyName = r.name; throw new CopyOnly(); }
    return r;
  }, name, bytes, o.onProgress);
  try { const how = await run(o.name, o.bytes); return how && { how, copy: null }; }
  catch (e) { if (!(e instanceof CopyOnly)) throw e; }
  // A yes is a fresh click, so the tab may open again.
  if (!(await o.ask(copyAsk(copyName!)))) return null;
  const how = await run(copyName!, null);
  return how && { how, copy: copySize(copyName!) };
}
/** What to say once it's saved (or on its way). */
export function savedText(r: { how: "browser" | "saved" | "opened"; copy: string | null }): string {
  const copy = r.copy ? `the ${r.copy} copy` : null;
  return r.how === "browser" ? `Your browser is downloading ${copy ?? "it"}. Look in its downloads.` : r.how === "saved" ? `Downloaded${copy ? ` ${copy}` : ""}` : "The file opened in a new tab. Save it from there (Share, then Save to Files).";
}
/**
 * A download for a browser with no save box. `link` asks for a link marked as a download and says whether the file
 * really comes back as one (`attachment`).
 *  - It does: the browser's own download manager takes it. On a phone a tab is opened at the tap (so the tap still
 *    counts) and sent to the link; on a computer the page goes to the link, which a real download never leaves.
 *  - It doesn't, on a computer: gathered in the page and saved, exactly as before.
 *  - It doesn't, on a phone: a small file is gathered and saved; a big one is shown in the tab, to save from there.
 * The page itself is never sent to a file that would play instead of download (a half-written note would be lost).
 * Returns what happened, for the message; null when it was stopped.
 */
export async function downloadWithoutSaveBox(link: () => Promise<NativeLink>, name: string, total: number | null, onProgress: (p: Progress) => void): Promise<"browser" | "saved" | "opened" | null> {
  const phone = isHandheld();
  const tab = phone ? window.open("", "_blank") : null;
  if (tab) {
    try { tab.opener = null; } catch { /* some browsers won't let it be cleared */ }
    try { tab.document.write('<meta name="viewport" content="width=device-width"><p style="font:16px -apple-system,system-ui,sans-serif;padding:24px;color:#444">Starting your download… You can close this tab once it has started.</p>'); } catch { /* the tab is fine without the words */ }
  }
  const tabOpen = () => !!tab && !tab.closed;
  let got: NativeLink;
  try { got = await link(); } catch (e) { tab?.close(); throw e; }
  if (got.attachment) {
    if (tabOpen()) tab!.location.replace(got.url); else window.location.assign(got.url); // a real download: the page stays
    return "browser";
  }
  if (!phone) return (await downloadOne(got.url, name, total, onProgress)) ? "saved" : null;
  if (total !== null && total > 0 && total <= PHONE_MEMORY_LIMIT) {
    try { const ok = await downloadOne(got.url, name, total, onProgress); tab?.close(); return ok ? "saved" : null; }
    catch (e) { if (!tabOpen()) throw e; } // it couldn't be saved here: the tab shows it instead
  }
  if (tabOpen()) { tab!.location.replace(got.url); return "opened"; }
  throw new Error("Your browser blocked the new tab the file opens in. Allow pop-ups for this site, then tap Download again and leave the new tab open.");
}

/** On a phone with no save box, a set of files can't be zipped here (it would all be held in memory): why, or null. */
export function zipProblem(files: Array<{ bytes: number | null }>): string | null {
  if (canStreamToDisk() || !isHandheld()) return null;
  const total = files.every((f) => f.bytes) ? files.reduce((a, f) => a + (f.bytes ?? 0), 0) : Infinity;
  return total <= PHONE_MEMORY_LIMIT ? null : "On a phone, download one at a time: open a cut and tap Download.";
}

// (signal.throwIfAborted() isn't in older browsers.)
const stopIf = (s: AbortSignal) => { if (s.aborted) throw new DOMException("Stopped", "AbortError"); };

/** Saves one file. `onProgress` gets bytes so far and the total when known. Returns false when the user cancelled the save box or stopped it. */
export async function downloadOne(url: string | (() => Promise<string>), name: string, total: number | null, onProgress: (p: Progress) => void): Promise<boolean> {
  let sink: Sink;
  try { sink = await openSink(safeName(name), mimeOf(name)); } catch (e) { if ((e as Error).name === "AbortError") return false; throw e; }
  const t = trackDownload(name, total); // C-088: the Mac app's download status, with an x that stops it
  try {
    // The link is made after the save box (D152 fix: per click, so the click still counts and no link goes stale).
    await pump(typeof url === "string" ? url : await url(), (c) => sink.write(c), (n) => { t.progress(n); onProgress({ done: n, total: total ?? 0, file: name, files: 1, ofFiles: 1 }); }, t.signal);
    stopIf(t.signal);
    await sink.close();
    t.end("done", sink.handsOver, sink.savedAs);
    return true;
  } catch (e) {
    await sink.abort().catch(() => {});
    if (t.signal.aborted) { t.end("cancelled"); return false; } // stopped there: the same as closing the save box
    t.end("failed"); throw e;
  }
}

/** Saves several files as one zip. Each entry is stored as it is (no compression). A link may bring its own name: a cut
 *  whose original is gone goes in under its copy's name ("…_1080p.mp4"), never the original's, and is counted in `copies`.
 *  Null: they closed the save box, or stopped it. */
export type ZipFile = {
  url: string | (() => Promise<string | { url: string; name: string; fallback?: boolean }>); name: string; bytes: number | null;
  /** the folders it goes in, inside the zip */
  dir?: string[];
  /** once all of it is in */
  done?: () => void;
};
/** The most one zip can hold: its lists count in 32 bits, so past 4 GB it wouldn't open. */
export const ZIP_LIMIT = 4e9;
// (Windows can't make a folder whose name ends in a dot, so "Acme Inc." loses it.)
const folderPath = (dir: string[] | undefined) => (dir ?? []).map((d) => `${safeName(d).replace(/[. ]+$/, "") || "folder"}/`).join("");
const openLink = async (f: ZipFile, skip: boolean) => {
  if (typeof f.url === "string") return { url: f.url, name: f.name, fallback: false };
  for (let tries = 0; ; tries++) {
    try { const at = await f.url(); return typeof at === "string" ? { url: at, name: f.name, fallback: false } : { ...at, fallback: !!at.fallback }; }
    catch (e) { if (tries < 1) { await new Promise((ok) => setTimeout(ok, 800)); continue; } if (skip) return null; throw e; }
  }
};
/** `skip`: a file whose link can't be had is left out and named in `missed`, instead of losing the whole download. */
export async function downloadZip(files: ZipFile[], zipName: string, onProgress: (p: Progress) => void, { skip = false } = {}): Promise<{ copies: number; missed: string[] } | null> {
  let sink: Sink, copies = 0;
  const missed: string[] = [];
  try { sink = await openSink(safeName(zipName), "application/zip"); } catch (e) { if ((e as Error).name === "AbortError") return null; throw e; }
  const total = files.every((f) => f.bytes) ? files.reduce((a, f) => a + (f.bytes ?? 0), 0) : 0;
  const t = trackDownload(zipName, total || null);
  let written = Promise.resolve();
  let failed: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) { failed = err; return; }
    written = written.then(() => sink.write(chunk));
  });
  try {
    const seen = new Set<string>();
    let before = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      stopIf(t.signal);
      const at = await openLink(f, skip);
      if (!at) { missed.push(f.name); continue; }
      const first = `${folderPath(f.dir)}${safeName(at.name)}`;
      let name = first;
      if (at.fallback) copies++;
      for (let n = 2; seen.has(name.toLowerCase()); n++) name = first.replace(/(\.[^./]+)?$/, ` (${n})$1`);
      seen.add(name.toLowerCase());
      const entry = new ZipPassThrough(name);
      zip.add(entry);
      const got = await pump(at.url, async (c) => { entry.push(c); await written; }, (n) => { t.progress(before + n); onProgress({ done: before + n, total, file: f.name, files: i + 1, ofFiles: files.length }); }, t.signal);
      entry.push(new Uint8Array(0), true);
      before += got;
      if (failed) throw failed;
      f.done?.();
    }
    zip.end();
    await written;
    if (failed) throw failed;
    if (missed.length === files.length) throw new Error("None of the files could be reached.");
    stopIf(t.signal);
    await sink.close();
    t.end("done", sink.handsOver, sink.savedAs);
    return { copies, missed };
  } catch (e) {
    await sink.abort().catch(() => {});
    if (t.signal.aborted) { t.end("cancelled"); return null; }
    t.end("failed"); throw e;
  }
}

type Dir = { getDirectoryHandle: (n: string, o: { create: boolean }) => Promise<Dir>; getFileHandle: (n: string, o: { create: boolean }) => Promise<{ createWritable: () => Promise<{ write: (c: Uint8Array) => Promise<void>; close: () => Promise<void>; abort: () => Promise<void> }> }> };
/** Dec 22 (C-099): a set too big for one zip, saved file by file into a new folder inside one the person picks (Chrome and
 *  Edge on a computer). Nothing already there is written over. Null: they closed the box, or stopped it. */
export async function saveToFolder(files: ZipFile[], name: string, onProgress: (p: Progress) => void): Promise<{ copies: number; missed: string[] } | null> {
  let top: Dir, copies = 0;
  const missed: string[] = [];
  try { top = await (window as unknown as { showDirectoryPicker: (o: { mode: string }) => Promise<Dir> }).showDirectoryPicker({ mode: "readwrite" }); }
  catch (e) { if ((e as Error).name === "AbortError") return null; throw e; }
  let base: Dir | null = null;
  for (let n = 1; !base; n++) { // a folder of its own: "Launch", or "Launch (2)" when that's taken
    const at = n === 1 ? safeName(name) : `${safeName(name)} (${n})`;
    try { await top.getDirectoryHandle(at, { create: false }); if (n > 99) throw new Error("Pick an empty folder."); }
    catch (e) { if ((e as Error).name !== "NotFoundError" && (e as Error).name !== "TypeMismatchError") throw e; if ((e as Error).name === "NotFoundError") base = await top.getDirectoryHandle(at, { create: true }); }
  }
  const total = files.every((f) => f.bytes) ? files.reduce((a, f) => a + (f.bytes ?? 0), 0) : 0;
  const seen = new Set<string>();
  const t = trackDownload(name, total || null);
  let before = 0;
  try {
    for (let i = 0; i < files.length; i++) {
      stopIf(t.signal);
      const f = files[i], at = await openLink(f, true);
      if (!at) { missed.push(f.name); continue; }
      let dir = base;
      for (const d of folderPath(f.dir).split("/").filter(Boolean)) dir = await dir.getDirectoryHandle(d, { create: true });
      let own = safeName(at.name);
      for (let n = 2; seen.has(`${folderPath(f.dir)}${own}`.toLowerCase()); n++) own = safeName(at.name).replace(/(\.[^.]+)?$/, ` (${n})$1`);
      seen.add(`${folderPath(f.dir)}${own}`.toLowerCase());
      const ws = await (await dir.getFileHandle(own, { create: true })).createWritable();
      try { before += await pump(at.url, (c) => ws.write(c), (n) => { t.progress(before + n); onProgress({ done: before + n, total, file: f.name, files: i + 1, ofFiles: files.length }); }, t.signal); await ws.close(); }
      catch (e) { await ws.abort().catch(() => {}); throw e; }
      if (at.fallback) copies++;
      f.done?.();
    }
    if (missed.length === files.length) throw new Error("None of the files could be reached.");
    stopIf(t.signal);
    t.end("done");
    return { copies, missed };
  } catch (e) {
    if (t.signal.aborted) { t.end("cancelled"); return null; }
    t.end("failed"); throw e;
  }
}

/** The end of a zip's message when some originals were gone (nothing when they were all there). */
export const copiesText = (n: number) => (n ? `. ${n} original${n === 1 ? " isn't" : "s aren't"} available any more, so ${n === 1 ? "its smaller copy is" : "their smaller copies are"} in there instead.` : "");

export const bytesText = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
