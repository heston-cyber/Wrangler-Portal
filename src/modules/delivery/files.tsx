// Delivery redraw (C-095, C-098, C-099): a file's address, its picture, its watermark, and downloading one, several or a
// whole folder. A file's address is asked for only when it's needed and checked on the server each time (a link's
// password, its end and whether downloads are on), so nothing here decides what somebody may have.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAction, useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Icon, type IconName } from "../../ui/Icon";
import { useConfirm } from "../../ui/kit";
import { errText } from "../../lib/errText";
import { bytesText, canStreamToDisk, copiesText, downloadZip, isHandheld, PHONE_MEMORY_LIMIT, saveCut, savedText, saveToFolder, ZIP_LIMIT, type Progress } from "../../lib/download";
import { plural, tagOf, type GFile, type Kind, type Mark } from "./model";

/** How this page reaches files: with a link's token (and its password's proof), or as whoever is signed in. */
export type Access = { token?: string; proof?: string };
export const AccessCtx = createContext<Access>({});
const useAccess = () => useContext(AccessCtx);

type FileLink = { url: string; name: string; download: boolean; fallback?: boolean; copy?: boolean };
const links = new Map<string, Promise<FileLink>>();

/** An address to look at or play a file (kept three hours; it works for four). `bad`: there's no preview of it. */
export function useView(assetId: string | null, versionId?: string, on = true) {
  const get = useAction(api.delivery.assetUrl);
  const { token, proof } = useAccess();
  const key = assetId ? [assetId, versionId, token, proof].join(":") : null;
  const [got, setGot] = useState<{ key: string; link: FileLink | null } | null>(null);
  useEffect(() => {
    if (!on || !assetId || !key) return;
    let asked = links.get(key);
    if (!asked) {
      asked = get({ assetId: assetId as Id<"deliveryAssets">, use: "view", ...(token ? { token } : {}), ...(proof ? { proof } : {}), ...(versionId ? { versionId: versionId as Id<"versions"> } : {}) });
      links.set(key, asked);
      window.setTimeout(() => links.delete(key), 3 * 3_600_000);
    }
    let live = true;
    asked.then((link) => { if (live) setGot({ key, link }); }, () => { links.delete(key); if (live) setGot({ key, link: null }); });
    return () => { live = false; };
  }, [key, on]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = got && got.key === key ? got : null;
  return { url: mine?.link?.url ?? null, bad: !!mine && !mine.link };
}

export const KIND_ICON: Record<Kind, IconName> = { video: "video", photo: "image", audio: "volume", file: "document" };

/** A file's picture on a card: the small one made for it; without one (yet), the photo itself, or the video's own frame,
 *  once it's on screen; else an icon of what it is. */
export function Pic({ file, big, small: only }: { file: Pick<GFile, "_id" | "name" | "thumb" | "media">; big?: boolean; /** never fetch the whole file for this one */ small?: boolean }) {
  const box = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  const [bad, setBad] = useState<string | null>(null);
  const small = file.thumb && file.thumb !== bad ? file.thumb : null;
  const own = !small && !only && (file.media === "photo" || file.media === "video");
  const { url } = useView(file._id, undefined, own && seen);
  const src = small ?? (own && url && url !== bad ? url : null);
  useEffect(() => {
    const el = box.current;
    if (!el || seen || !own) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect(); } }, { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [seen, own]);
  return (
    <span className="dv-pic" ref={box}>
      {!src ? <span className="none"><Icon name={KIND_ICON[file.media]} size={big ? 24 : 20} />{big && <b>{tagOf(file.name)}</b>}</span>
        : small || file.media === "photo" ? <img src={src} alt="" loading="lazy" draggable={false} onError={() => setBad(src)} />
        : <video src={`${src}#t=1`} muted playsInline preload="metadata" tabIndex={-1} aria-hidden onError={() => setBad(src)} /> /* #t: an iPhone draws nothing without it, and it's past a black first frame */}
    </span>
  );
}

/** Words over the pictures and videos on the page (never on a downloaded file). */
export function Watermark({ mark, scale = 1 }: { mark: Mark | null | undefined; scale?: number }) {
  if (!mark?.text) return null;
  const size = Math.max(8, Math.round(mark.size * scale));
  if (mark.position !== "tile") return <span className={`dv-mark ${mark.position}`} style={{ fontSize: size }} aria-hidden>{mark.text}</span>;
  return <span className="dv-mark tile" style={{ fontSize: size }} aria-hidden>{Array.from({ length: 14 }, (_, i) => <i key={i}>{Array.from({ length: 10 }, () => mark.text).join("   ")}</i>)}</span>;
}

// ---------- downloads ----------

type Take = { file: GFile; dir?: string[] };

/** Downloads for a page (C-202): one file comes as itself; a set, or a folder, as one zip that opens into one folder of
 *  its own name. The zip is built in the browser (nothing is zipped on the server). A set too big for one zip is saved
 *  into a folder the person picks, where the browser can do that. */
export function useDownloads(show: (m: string) => void) {
  const get = useAction(api.delivery.assetUrl);
  const noted = useMutation(api.delivery.downloaded); // for the owner's list of who downloaded what
  const access = useAccess();
  const [ask, askNode] = useConfirm();
  const [busy, setBusy] = useState<Progress | null>(null);
  const args = (f: GFile, versionId?: string) => ({ assetId: f._id as Id<"deliveryAssets">, ...(access.token ? { token: access.token } : {}), ...(access.proof ? { proof: access.proof } : {}), ...(versionId ? { versionId: versionId as Id<"versions"> } : {}) });
  const note = (f: GFile, versionId?: string) => void noted(args(f, versionId)).catch(() => null);
  const failed = (e: unknown) => show(`The download didn't work: ${errText(e, "Try again.")}`);

  const one = async (f: GFile, versionId?: string) => {
    if (busy) return;
    setBusy({ done: 0, total: f.size ?? 0, file: f.name, files: 1, ofFiles: 1 });
    try {
      const r = await saveCut({
        get: async (how) => { const l = await get({ ...args(f, versionId), use: "download", ...(how.attach ? { attach: true } : {}) }); return { url: l.url, name: l.name, fallback: !!l.fallback, attachment: l.attachment }; },
        name: f.name, bytes: versionId ? null : f.size, onProgress: setBusy, ask,
      });
      if (r) { note(f, versionId); show(savedText(r)); }
    } catch (e) { failed(e); } finally { setBusy(null); }
  };

  /** `folder`: a folder was asked for, so it comes as one even with a single file in it. */
  const many = async (set: Take[], name: string, folder = false) => {
    if (busy || !set.length) return;
    const lone = set.length === 1 ? set[0].file : null;
    if (lone && !folder) return one(lone);
    const sizes = set.map((x) => x.file.size), total = sizes.every((n) => n) ? sizes.reduce((a: number, n) => a + (n ?? 0), 0) : null;
    const files = set.map(({ file, dir }) => ({
      url: async () => { const l = await get({ ...args(file), use: "download" }); return { url: l.url, name: l.name, fallback: l.fallback }; },
      name: file.name, dir, bytes: file.size, done: () => note(file),
    }));
    const inMemory = !canStreamToDisk();
    if (inMemory && isHandheld() && (total ?? Infinity) > PHONE_MEMORY_LIMIT) {
      if (lone) return one(lone); // a folder of one big file: the file itself still saves
      show(`That's ${total ? bytesText(total) : "a lot"}, more than a phone can save in one go. Save files one at a time, or open this on a computer to take them all.`);
      return;
    }
    const tooBig = (total ?? 0) > (inMemory ? 2e9 : ZIP_LIMIT); // a browser that can't save as it goes holds the whole zip in memory
    if (tooBig && lone && (inMemory || !("showDirectoryPicker" in window))) return one(lone);
    if (tooBig && !inMemory && !("showDirectoryPicker" in window)) { show("That's more than one zip can hold. Download the folders one at a time."); return; }
    if (tooBig && inMemory) { show(`That's ${bytesText(total ?? 0)}, more than this browser can save in one go. Use Chrome or Edge, or download the folders one at a time.`); return; }
    setBusy({ done: 0, total: total ?? 0, file: name, files: 1, ofFiles: files.length });
    try {
      const r = tooBig ? await saveToFolder(files, name, setBusy) : await downloadZip(files.map((f) => ({ ...f, dir: [name, ...(f.dir ?? [])] })), `${name}.zip`, setBusy, { skip: true });
      if (r) show(`Downloaded the folder “${name}” with ${plural(files.length - r.missed.length, "file")}${tooBig ? "" : ". Open the zip to see it"}${r.missed.length ? `. ${plural(r.missed.length, "file")} couldn't be reached: ${r.missed.slice(0, 3).join(", ")}${r.missed.length > 3 ? " and more" : ""}` : ""}${copiesText(r.copies)}`);
    } catch (e) { failed(e); } finally { setBusy(null); }
  };

  const pct = busy?.total ? Math.min(100, Math.round((100 * busy.done) / busy.total)) : null;
  const node = <>{askNode}{busy && createPortal(
    <div className="dv-prog" role="status">
      <span className="t"><b>{busy.ofFiles > 1 ? `Downloading ${busy.files} of ${busy.ofFiles}` : "Downloading"}</b><span>{busy.file}</span></span>
      <span className="n">{pct !== null ? `${pct}%` : bytesText(busy.done)}</span>
      <span className="bar" aria-hidden><i style={{ width: `${pct ?? 30}%` }} /></span>
    </div>, document.body)}</>;
  return { one, many, busy: !!busy, node };
}
export type Downloads = ReturnType<typeof useDownloads>;
