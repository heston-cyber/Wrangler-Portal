// C-153, C-184: what the Gallery and every "Pictures" block share that isn't a screen: small copies, uploading, and doing
// something to many pictures a few at a time (the server takes 20 a call).
import type { FunctionReturnType } from "convex/server";
import type { Id } from "../../convex/_generated/dataModel";
import type { api } from "../../convex/_generated/api";
import type { IconName } from "../ui/Icon";

export type Shown = NonNullable<FunctionReturnType<typeof api.pictures.library>>["pictures"][number];
export type Folder = FunctionReturnType<typeof api.pictures.folders>[number];
export type Groups = FunctionReturnType<typeof api.pictures.groups>;
/** Which pictures a grid shows: a folder's, a client's or project's, the loose ones, or all. */
export type Which = { folderId?: string; clientId?: string; projectId?: string; unfiled?: boolean; loose?: boolean };
export type Kind = FunctionReturnType<typeof api.pictureLinks.targets>["kinds"][number]["kind"];

export const AT_ONCE = 20, DELETE_AT_ONCE = 5;
export const KIND_ICON: Record<Kind, IconName> = {
  project: "folder", shoot: "camera", task: "flag", canvas: "canvas", client: "building", lead: "funnel", place: "map-pin",
  shotList: "shot-list", creativeDoc: "document", todoList: "check", note: "note", meeting: "users",
};
export const TOOL_NAME: Record<Shown["tool"], string> = { viewfinder: "Viewfinder", meter: "Light Meter", sun: "Sun Tracker", planner: "Sun Planner", upload: "Added on the website" };
export const pics = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "picture" : "pictures"}`;

/** Runs `go` on the ids a few at a time, in order. One that fails stops the rest. */
export async function inSteps(ids: string[], go: (some: string[]) => Promise<unknown>, step = AT_ONCE): Promise<void> {
  for (let i = 0; i < ids.length; i += step) await go(ids.slice(i, i + step));
}

const KEPT = /^image\/(jpeg|png|webp)$/;
const MAX_BYTES = 10 * 1024 * 1024, LONG = 4096, SMALL = 480;

/** The size a picture is drawn at so its long side is at most `long`; never made bigger. */
export function fitWithin(w: number, h: number, long: number): { w: number; h: number } {
  const k = Math.min(1, long / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}
async function jpeg(b: ImageBitmap, long: number, quality: number): Promise<{ blob: Blob; w: number; h: number }> {
  const to = fitWithin(b.width, b.height, long), c = document.createElement("canvas");
  c.width = to.w; c.height = to.h;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, to.w, to.h); // a see-through PNG's small copy would turn black
  g.drawImage(b, 0, 0, to.w, to.h);
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", quality));
  if (!blob) throw new Error("That picture couldn't be read.");
  return { blob, ...to };
}
/** A picked file, ready to send: itself (or a JPEG of it when it's a type or size WP doesn't keep) and a small copy. */
export async function readPicture(file: File): Promise<{ full: Blob; small: Blob; w: number; h: number; name: string; at: number }> {
  let b: ImageBitmap;
  try { b = await createImageBitmap(file); } catch { throw new Error(`This browser can't open ${file.name}. Try a JPG or PNG.`); }
  try {
    const keep = KEPT.test(file.type) && file.size <= MAX_BYTES, full = keep ? { blob: file as Blob, w: b.width, h: b.height } : await jpeg(b, LONG, 0.9);
    return { full: full.blob, w: full.w, h: full.h, small: (await jpeg(b, SMALL, 0.8)).blob, name: file.name.replace(/\.[a-z0-9]{2,5}$/i, ""), at: file.lastModified || Date.now() };
  } finally { b.close(); }
}

type Tool = Shown["tool"];
type Calls<T extends Tool> = {
  url: () => Promise<string>; put: (url: string, b: Blob) => Promise<Id<"_storage">>;
  save: (a: { storageId: Id<"_storage">; thumbId: Id<"_storage">; key: string; tool: T; name: string; facts: string[]; at: number; w: number; h: number }) => Promise<{ id: string } | { error: string }>;
};
/** Sends a picture and its small copy, and saves it; returns its id. `error` from the server becomes a thrown message. */
export async function savePictureTo<T extends Tool>(p: { full: Blob; small: Blob; w: number; h: number }, about: { tool: T; name: string; facts: string[]; at: number }, calls: Calls<T>): Promise<string> {
  const storageId = await calls.put(await calls.url(), p.full), thumbId = await calls.put(await calls.url(), p.small);
  const r = await calls.save({ storageId, thumbId, key: crypto.randomUUID(), ...about, w: p.w, h: p.h });
  if ("error" in r) throw new Error(r.error);
  return r.id;
}
/** The same for one picked file. */
export async function sendPicture(file: File, calls: Calls<"upload">): Promise<string> {
  const p = await readPicture(file);
  return savePictureTo(p, { tool: "upload", name: p.name, facts: [], at: p.at }, calls);
}

// ---------- downloading (C-184) ----------

const EXT: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp" };
/** A picture's file name: its own name and the ending of what it really is. */
export const fileName = (name: string, type: string | null) => `${name.replace(/[\\/:*?"<>|]+/g, "-").replace(/\.(jpe?g|png|webp)$/i, "").trim() || "Picture"}${EXT[(type ?? "").split(";")[0]!.trim().toLowerCase()] ?? ".jpg"}`;
/** The file's own kind, asked without taking all of it. */
export async function kindOf(url: string): Promise<string | null> {
  const stop = new AbortController(), r = await fetch(url, { signal: stop.signal });
  if (!r.ok) throw new Error("That picture couldn't be fetched. Try again.");
  const type = r.headers.get("content-type");
  stop.abort();
  return type;
}
export async function savePicture(p: { url: string | null; name: string }): Promise<void> {
  const r = p.url ? await fetch(p.url) : null;
  if (!r?.ok) throw new Error("That picture couldn't be fetched. Try again.");
  const blob = await r.blob(), url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = fileName(p.name, blob.type); document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
