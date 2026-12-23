// A picture's or a video's small picture, made here before it's sent (C-181), so a conversation doesn't load a 20 MB photo
// to show it at the size of a stamp. Whatever can't be made is left out and the file goes as it is.
const SIDE = 960, WAIT_MS = 8000;
export type Small = { blob?: Blob; w?: number; h?: number; secs?: number };

async function draw(from: CanvasImageSource, w: number, h: number): Promise<Blob | undefined> {
  const k = Math.min(1, SIDE / Math.max(w, h)), c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const x = c.getContext("2d");
  if (!x) return undefined;
  x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); // see-through parts, on paper
  x.drawImage(from, 0, 0, c.width, c.height);
  return await new Promise((r) => c.toBlob((b) => r(b ?? undefined), "image/jpeg", 0.8));
}
async function ofPicture(f: File): Promise<Small> {
  const p = await createImageBitmap(f);
  try { return { blob: await draw(p, p.width, p.height), w: p.width, h: p.height }; } finally { p.close(); }
}
/** A frame from just after the start: the first is often black. */
async function ofVideo(f: File): Promise<Small> {
  const v = document.createElement("video"), url = URL.createObjectURL(f);
  const once = (e: string) => new Promise<void>((ok, no) => { v.addEventListener(e, () => ok(), { once: true }); v.addEventListener("error", () => no(new Error("can't be read here")), { once: true }); });
  try {
    v.muted = true; v.playsInline = true; v.preload = "auto";
    const known = once("loadeddata"); v.src = url; await known;
    const secs = Number.isFinite(v.duration) ? v.duration : undefined, seen = once("seeked");
    v.currentTime = Math.min(1, (secs ?? 0) / 4); await seen;
    if (!v.videoWidth) return { secs };
    return { blob: await draw(v, v.videoWidth, v.videoHeight), w: v.videoWidth, h: v.videoHeight, secs };
  } finally { v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); }
}
export async function smallOf(f: File): Promise<Small> {
  const kind = /^image\/(?!svg)/.test(f.type) ? ofPicture : f.type.startsWith("video/") ? ofVideo : null;
  if (!kind || typeof createImageBitmap === "undefined") return {};
  let t = 0;
  try { return await Promise.race([kind(f), new Promise<Small>((r) => { t = window.setTimeout(() => r({}), WAIT_MS); })]); } catch { return {}; } finally { clearTimeout(t); }
}
