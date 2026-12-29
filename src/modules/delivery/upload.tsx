// Putting files from the computer into a folder (C-096), two at a time: straight to Dropbox when the browser may, through
// the portal in pieces when it can't, or into the portal itself for a business without Dropbox. The small pictures the
// server can't make (a video's still, a very big photo) are made here from the file before it goes.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAction, useConvex, useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { CONVEX_SITE } from "../docs/lib/client";
import { Icon } from "../../ui/Icon";
import { errLine } from "../../ui/hold";
import { bytesText } from "../../lib/download";
import { plural } from "./model";

type Signal = { xhr?: XMLHttpRequest; stopped?: boolean };
type Answer = { status: number; json: Record<string, unknown> | null };
function post(url: string, body: Blob, onSent: (n: number) => void, signal: Signal, type = "application/octet-stream") {
  return new Promise<Answer>((resolve, reject) => {
    const x = new XMLHttpRequest();
    signal.xhr = x;
    x.open("POST", url);
    x.setRequestHeader("Content-Type", type);
    x.upload.onprogress = (e) => onSent(e.loaded);
    x.onload = () => { let json = null; try { json = JSON.parse(x.responseText); } catch { /* not JSON */ } resolve({ status: x.status, json }); };
    x.onerror = () => reject(new Error("The connection dropped."));
    x.onabort = () => reject(new Error("Stopped."));
    x.send(body);
  });
}
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** Every piece in order; once every byte is in, an empty post at the end until the portal says it's saved. */
async function inPieces(file: File, token: string, chunk: number, onSent: (n: number) => void, signal: Signal): Promise<string | null> {
  for (let offset = 0, tries = 0; ;) {
    if (signal.stopped) throw new Error("Stopped.");
    const base = offset, piece = file.slice(offset, Math.min(offset + chunk, file.size));
    let r: Answer;
    try { r = await post(`${CONVEX_SITE}/upload/delivery?t=${encodeURIComponent(token)}&o=${offset}`, piece, (n) => onSent(base + n), signal); }
    catch (e) { if (signal.stopped || ++tries > 4) throw e; await wait(1500 * tries); continue; }
    if (r.status === 200 && r.json?.done) return typeof r.json.assetId === "string" ? r.json.assetId : null;
    if ((r.status === 200 || r.status === 409) && typeof r.json?.offset === "number") { if (r.json.offset !== offset) tries = 0; else if (++tries > 4) throw new Error("The upload stopped. Try the file again."); offset = r.json.offset; continue; }
    if (r.status === 502 && ++tries <= 4) { await wait(1500 * tries); continue; }
    throw new Error(typeof r.json?.error === "string" ? r.json.error : "The upload stopped. Try the file again.");
  }
}

// ---------- pictures made here ----------

type Drawable = { el: CanvasImageSource; w: number; h: number; close: () => void };
const PHOTO = /\.(jpe?g|png|webp|gif|avif|bmp|heic|heif)$/i, VIDEO = /\.(mp4|mov|m4v|webm)$/i, SEE_THROUGH = /\.(png|webp|gif)$/i;
function videoStill(src: string, cross: boolean): Promise<Drawable> {
  return new Promise((resolve, reject) => {
    const el = document.createElement("video");
    const over = window.setTimeout(() => fail(), 20_000);
    const close = () => { window.clearTimeout(over); el.removeAttribute("src"); el.load(); };
    const fail = () => { close(); reject(new Error("No still.")); };
    if (cross) el.crossOrigin = "anonymous";
    el.muted = true; el.playsInline = true; el.preload = "auto";
    el.onerror = fail;
    el.onloadedmetadata = () => { el.currentTime = Math.min(2, (el.duration || 2) / 3); }; // past a black first frame
    el.onseeked = () => { window.clearTimeout(over); if (el.videoWidth) resolve({ el, w: el.videoWidth, h: el.videoHeight, close }); else fail(); };
    el.src = src;
  });
}
/** A copy no wider or taller than `max`. */
async function shrink(d: Drawable, max: number, png: boolean): Promise<Blob> {
  const k = Math.min(1, max / Math.max(d.w, d.h)), c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(d.w * k)); c.height = Math.max(1, Math.round(d.h * k));
  const g = c.getContext("2d")!;
  g.imageSmoothingQuality = "high";
  g.drawImage(d.el, 0, 0, c.width, c.height);
  return await new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("No picture."))), png ? "image/png" : "image/jpeg", 0.86));
}

/** A picture picked for the cover, no bigger than the page needs. */
export async function coverPicture(file: File): Promise<Blob> {
  let b: ImageBitmap;
  try { b = await createImageBitmap(file); } catch { throw new Error("This browser can't open that picture. Try a JPG or PNG."); }
  try { return await shrink({ el: b, w: b.width, h: b.height, close: () => {} }, 2400, false); } finally { b.close(); }
}

/** Saves the pictures of one file. Quietly nothing when this browser can't open it. */
export function usePictures(deliveryId: string) {
  const url = useMutation(api.deliveryMedia.pictureUrl), set = useMutation(api.deliveryMedia.setPicture);
  const save = useCallback(async (picture: Blob, as: "cover" | "logo" | { assetId: Id<"deliveryAssets">; size: "small" | "large" }) => {
    const r = await post(await url({ deliveryId }), picture, () => {}, {}, picture.type);
    if (r.status !== 200 || typeof r.json?.storageId !== "string") throw new Error("The picture didn't upload. Try again.");
    const done = await set({ deliveryId, storageId: r.json.storageId as Id<"_storage">, as });
    if (done.error) throw new Error(done.error);
  }, [deliveryId, url, set]);
  const ofFile = useCallback(async (assetId: string, from: File | string, name: string) => {
    let d: Drawable | null = null, blob: string | null = null;
    try {
      if (VIDEO.test(name)) d = await videoStill(typeof from === "string" ? from : (blob = URL.createObjectURL(from)), typeof from === "string");
      else if (PHOTO.test(name) && typeof from !== "string") { const b = await createImageBitmap(from); d = { el: b, w: b.width, h: b.height, close: () => b.close() }; }
      if (!d) return;
      const png = SEE_THROUGH.test(name), id = assetId as Id<"deliveryAssets">;
      await save(await shrink(d, 640, png), { assetId: id, size: "small" });
      if (Math.max(d.w, d.h) > 640) await save(await shrink(d, 2048, png), { assetId: id, size: "large" });
    } catch { /* this browser can't open it: the page shows its icon */ } finally { d?.close(); if (blob) URL.revokeObjectURL(blob); }
  }, [save]);
  return { save, ofFile };
}

/** Stills for videos added from Dropbox (the portal's server can't make them): one at a time, and the ones waiting go on
 *  when the owner opens another page of the portal. Closing the tab stops them; the rest are made at the next visit.
 *  Until then a card shows the video's own frame (files.tsx, Pic). */
const waiting = new Set<string>();
let line: Promise<unknown> = Promise.resolve();
export function useStills(deliveryId: string | null, want: Array<{ _id: string; name: string }>) {
  const convex = useConvex();
  const { ofFile } = usePictures(deliveryId ?? "");
  const tried = useRef(new Set<string>());
  const ids = want.map((x) => x._id).join();
  useEffect(() => {
    if (!deliveryId) return;
    for (const x of want) {
      if (tried.current.has(x._id) || waiting.has(x._id)) continue;
      tried.current.add(x._id); waiting.add(x._id);
      line = line.then(() => convex.action(api.delivery.assetUrl, { assetId: x._id as Id<"deliveryAssets">, use: "view" })).then((l) => ofFile(x._id, l.url, x.name)).catch(() => {}).finally(() => waiting.delete(x._id));
    }
  }, [deliveryId, ids]); // eslint-disable-line react-hooks/exhaustive-deps
}

// ---------- the queue ----------

type Row = { key: number; name: string; size: number; sent: number; state: "waiting" | "sending" | "done" | "failed"; error?: string };
let count = 0;

/** `into`: the folder's id, or a way to make one (files dropped where there's no folder open). */
export function useUploads(deliveryId: string, show: (m: string) => void) {
  const start = useAction(api.deliveryMedia.start), finishDirect = useAction(api.deliveryMedia.finishDirect), finishPortal = useMutation(api.deliveryMedia.finishPortal);
  const pics = usePictures(deliveryId);
  const [rows, setRows] = useState<Row[]>([]);
  const queue = useRef<Array<{ key: number; file: File; into: string }>>([]), live = useRef(new Map<number, Signal>()), running = useRef(0);
  const patch = (key: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));

  const keep = async (uploadId: Id<"deliveryUploads">, storageId: Id<"_storage">) => {
    const r = await finishPortal({ uploadId, storageId });
    if (r.error) throw new Error(r.error);
    return r.assetId;
  };
  const send = async ({ key, file, into }: { key: number; file: File; into: string }) => {
    const signal: Signal = {};
    live.current.set(key, signal);
    patch(key, { state: "sending" });
    const sent = (n: number) => patch(key, { sent: n });
    try {
      const s = await start({ itemId: into as Id<"deliveryItems">, name: file.name, size: file.size });
      let assetId: string | null = null;
      if (s.mode === "chunks") assetId = await inPieces(file, s.token, s.chunk, sent, signal);
      else {
        const r = await post(s.url, file, sent, signal, s.mode === "portal" ? file.type || "application/octet-stream" : undefined);
        if (r.status !== 200) throw new Error("The upload didn't go through. Try again.");
        assetId = s.mode === "direct" ? (await finishDirect({ uploadId: s.uploadId })).assetId : await keep(s.uploadId, r.json?.storageId as Id<"_storage">);
      }
      patch(key, { state: "done", sent: file.size });
      // Dropbox makes a photo's small picture itself, up to 20 MB
      if (assetId && (s.mode === "portal" || VIDEO.test(file.name) || file.size > 20 * 1024 ** 2)) await pics.ofFile(assetId, file, file.name);
    } catch (e) {
      if (signal.stopped) setRows((rs) => rs.filter((r) => r.key !== key)); else patch(key, { state: "failed", error: errLine(e) });
    } finally { live.current.delete(key); }
  };
  const pump = () => { while (running.current < 2 && queue.current.length) { running.current++; void send(queue.current.shift()!).finally(() => { running.current--; pump(); }); } };
  const add = (files: File[], into: string) => {
    const good = files.filter((f) => f.size > 0 && !f.name.startsWith("."));
    if (!good.length) { show("Pick files, not folders. An empty file can't be added."); return; }
    const fresh = good.map((file) => ({ key: ++count, file, into }));
    setRows((rs) => [...rs.filter((r) => r.state !== "done"), ...fresh.map(({ key, file }) => ({ key, name: file.name, size: file.size, sent: 0, state: "waiting" as const }))]);
    queue.current.push(...fresh);
    pump();
  };
  const stop = (key: number) => {
    queue.current = queue.current.filter((q) => q.key !== key);
    const s = live.current.get(key);
    if (s) { s.stopped = true; s.xhr?.abort(); } else setRows((rs) => rs.filter((r) => r.key !== key));
  };
  const busy = rows.some((r) => r.state === "waiting" || r.state === "sending");
  useEffect(() => { // leaving the page would stop them
    if (!busy) return;
    const on = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", on);
    return () => window.removeEventListener("beforeunload", on);
  }, [busy]);
  useEffect(() => { if (busy || !rows.length || rows.some((r) => r.state === "failed")) return; const t = window.setTimeout(() => setRows([]), 4000); return () => window.clearTimeout(t); }, [busy, rows]);
  const done = rows.filter((r) => r.state === "done").length, left = rows.filter((r) => r.state !== "done");
  const node = rows.length > 0 && createPortal(
    <div className="dv-ups" role="status">
      <div className="h"><b>{busy ? `Uploading ${done + 1} of ${rows.length}` : left.length ? `${plural(left.length, "file")} didn't upload` : `${plural(done, "file")} added`}</b>{!busy && <button type="button" aria-label="Close" onClick={() => setRows([])}><Icon name="close" size={14} /></button>}</div>
      {left.slice(0, 5).map((r) => <div key={r.key} className="r"><span className="t"><b>{r.name}</b><span className={r.state === "failed" ? "err" : ""}>{r.state === "failed" ? r.error : r.state === "waiting" ? "Waiting" : `${bytesText(r.sent)} of ${bytesText(r.size)}`}</span></span><button type="button" aria-label={r.state === "failed" ? `Clear ${r.name}` : `Stop ${r.name}`} onClick={() => stop(r.key)}><Icon name="close" size={14} /></button><i style={{ width: `${r.size ? (100 * r.sent) / r.size : 0}%` }} /></div>)}
      {left.length > 5 && <p>And {left.length - 5} more.</p>}
    </div>, document.body);
  return { add, busy, node };
}
