// Pictures and uploads for a post: sending a file with its progress, and making the small picture of a photo or a video
// frame in the browser (a cover, or the thumbnail of a file from Dropbox or an upload).
import type { Id } from "../../../../convex/_generated/dataModel";

export function send(url: string, file: Blob, onProgress?: (part: number) => void): Promise<Id<"_storage">> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("POST", url);
    x.setRequestHeader("Content-Type", file.type);
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onload = () => { try { resolve(JSON.parse(x.responseText).storageId); } catch { reject(new Error("The file didn't upload. Try again.")); } };
    x.onerror = () => reject(new Error("The connection dropped, so the file didn't upload. Try again."));
    x.send(file);
  });
}

/** What's drawn now, as a JPEG at most `max` px on its longer side. Null when the browser won't read it (another site's
 *  picture that doesn't allow it). */
export async function pictureOf(el: HTMLVideoElement | HTMLImageElement, max: number): Promise<Blob | null> {
  const w = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth, h = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
  if (!w || !h) return null;
  const s = Math.min(1, max / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * s); c.height = Math.round(h * s);
  try {
    c.getContext("2d")!.drawImage(el, 0, 0, c.width, c.height);
    return await new Promise((done) => c.toBlob((b) => done(b), "image/jpeg", 0.86));
  } catch { return null; }
}

const once = (el: HTMLElement, good: string, ms: number) => new Promise<boolean>((done) => {
  const end = (ok: boolean) => { window.clearTimeout(t); el.removeEventListener(good, yes); el.removeEventListener("error", no); done(ok); };
  const yes = () => end(true), no = () => end(false), t = window.setTimeout(no, ms);
  el.addEventListener(good, yes); el.addEventListener("error", no);
});

/** The small picture of a file, and a video's length. Null when it can't be made; the tile then shows an icon. */
export async function smallPicture(url: string, kind: "photo" | "video"): Promise<{ blob: Blob; seconds?: number } | null> {
  if (kind === "photo") {
    const i = new Image(); i.crossOrigin = "anonymous";
    const ready = once(i, "load", 30_000); i.src = url;
    const blob = (await ready) ? await pictureOf(i, 640) : null;
    return blob && { blob };
  }
  const v = document.createElement("video");
  v.crossOrigin = "anonymous"; v.muted = true; v.playsInline = true; v.preload = "auto";
  try {
    const ready = once(v, "loadeddata", 30_000); v.src = url;
    if (!(await ready)) return null;
    const seconds = Number.isFinite(v.duration) ? v.duration : undefined;
    const there = once(v, "seeked", 15_000); v.currentTime = Math.min(1, (seconds ?? 0) / 3);
    if (!(await there)) return null;
    const blob = await pictureOf(v, 640);
    return blob && { blob, ...(seconds ? { seconds } : {}) };
  } finally { v.removeAttribute("src"); v.load(); }
}

const IG_PHOTO = 8 * 1024 * 1024; // the biggest photo Instagram takes from an app
/** A photo Instagram will take (MK4): it accepts only JPGs up to 8 MB from apps, so anything else is made into one here,
 *  before it's sent. A picture this browser can't read (an iPhone's HEIC, outside Safari) goes up as it is. */
export async function asJpg(f: File): Promise<File> {
  const photo = f.type.startsWith("image/") || /\.(png|webp|jpe?g|heic|heif)$/i.test(f.name);
  if (!photo || (/^image\/jpe?g$/.test(f.type) && f.size <= IG_PHOTO)) return f;
  const url = URL.createObjectURL(f), i = new Image();
  try {
    const ready = once(i, "load", 30_000); i.src = url;
    if (!(await ready) || !i.naturalWidth) return f;
    const s = Math.min(1, 2880 / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(i.naturalWidth * s)); c.height = Math.max(1, Math.round(i.naturalHeight * s));
    const g = c.getContext("2d");
    if (!g) return f;
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); // a JPG has no see-through parts
    g.drawImage(i, 0, 0, c.width, c.height);
    for (const q of [0.92, 0.8, 0.65]) {
      const b = await new Promise<Blob | null>((done) => c.toBlob(done, "image/jpeg", q));
      if (b && b.type === "image/jpeg" && b.size <= IG_PHOTO) return new File([b], `${f.name.replace(/\.[a-z0-9]+$/i, "") || "photo"}.jpg`, { type: "image/jpeg" });
    }
    return f;
  } catch { return f; } finally { URL.revokeObjectURL(url); }
}
