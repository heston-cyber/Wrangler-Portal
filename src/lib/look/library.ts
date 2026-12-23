// C-166: what the LUTs and recipes pages share that isn't a screen: the files behind the LUTs, the tables for a recipe, the
// picture recipes are shown on, bringing a .cube in, and changes that aren't saved yet.
import { useEffect, useState } from "react";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
import type { api } from "../../../convex/_generated/api";
import { LutError, parseCube, type Lut } from "./cube";
import type { Made } from "./draw";
import type { CubeFile } from "./looks";
import { PLAIN, recipeOf, tablesFor, type Off, type Recipe } from "./recipe";

export type Library = FunctionReturnType<typeof api.looks.list>;
export type LutRow = Library["luts"][number];
export type RecipeRow = Library["recipes"][number];
/** As the phone makes them. */
export const newId = (start: "rx-" | "lut-") => `${start}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const cubesFrom = (luts: readonly LutRow[]): CubeFile[] => luts.map((l) => ({ id: l.id, name: l.name, made: l.made }));

/** What a kept recipe says. A LUT that's gone stays named in it, so it comes back if the LUT does. */
export function readRecipe(text: string): Recipe { try { return recipeOf(JSON.parse(text), null); } catch { return PLAIN; } }
/** To keep: what was there before with the changes on it, so a field only a newer phone knows isn't lost. */
export function writeRecipe(r: Recipe, before?: string): string {
  let was: Record<string, unknown> = {};
  try { const o = before ? JSON.parse(before) : null; if (o && typeof o === "object" && !Array.isArray(o)) was = o; } catch { /* starts over */ }
  return JSON.stringify({ ...was, ...r });
}

// ---- the files

const files = new Map<string, Promise<Lut>>(), read = new Map<string, Lut>();
/** Reads a LUT's file once; the last few stay read. */
function readLut(l: LutRow): Promise<Lut> {
  const key = l.url ?? "";
  let p = files.get(key);
  if (!p) {
    p = fetch(key).then(async (r) => { if (!r.ok) throw new Error("gone"); const lut = parseCube(await r.text()); read.set(key, lut); return lut; });
    files.set(key, p);
    p.catch(() => files.delete(key));
    for (const old of [...files.keys()].slice(0, -12)) { files.delete(old); read.delete(old); }
  }
  return p;
}
const tables = new Map<string, NonNullable<Made["main"]>>();
/** The tables for a recipe on an ordinary picture. null: a LUT in it is gone or can't be read, so it's shown without. */
export async function madeFor(r: Recipe, off: Off, luts: readonly LutRow[]): Promise<{ made: Made; without: boolean }> {
  const by = new Map<string, Lut>();
  let without = false;
  if (!off.all && !off.lut) for (const id of [r.lut, r.second]) {
    const row = id ? luts.find((l) => l.id === id) : null;
    if (!id) continue;
    try { if (!row) throw new Error("gone"); by.set(id, await readLut(row)); } catch { without = true; }
  }
  const has = (id: string | null) => (id && by.has(id) ? id : null), t = tablesFor({ ...r, lut: has(r.lut), second: has(r.second) }, off, "709", "sRGB", (id) => by.get(id) ?? null);
  const get = (x: { key: string; make: () => NonNullable<Made["main"]> } | null) => {
    if (!x) return null;
    // A key names LUTs by their ids, which only mean something in one business: the files' own addresses do.
    const key = [x.key, ...[...by.keys()].map((id) => luts.find((l) => l.id === id)?.url ?? "")].join("|");
    const had = tables.get(key) ?? x.make();
    tables.delete(key); tables.set(key, had);
    for (const old of [...tables.keys()].slice(0, -12)) tables.delete(old);
    return had;
  };
  return { made: { main: get(t.main), base: get(t.base) }, without };
}
/** The same for a screen: the last ones stay up while a new LUT is read. */
export function useMade(r: Recipe, off: Off, luts: readonly LutRow[] | undefined) {
  const [now, setNow] = useState<{ made: Made; without: boolean } | null>(null), [busy, setBusy] = useState(false);
  const key = JSON.stringify([r.lut, r.second, r.own, r.log, r.mix < 100, !!off.all, !!off.lut, (luts ?? []).map((l) => l.url)]);
  useEffect(() => {
    if (!luts) return;
    let on = true;
    const slow = setTimeout(() => { if (on) setBusy(true); }, 250);
    void madeFor(r, off, luts).then((m) => { if (on) { setNow(m); setBusy(false); clearTimeout(slow); } });
    return () => { on = false; clearTimeout(slow); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...(now ?? { made: null, without: false }), busy };
}

// ---- the picture they're shown on

export type Still = { id: string; name: string; url: string; small: string };
/** The built-in test portrait (Heston, Dec 23): a face in even, neutral light, standard color bars at 75% on the left and
 *  eleven even gray steps on the right. The bars go through the recipe with the rest of the picture. */
export const PORTRAIT: Still = { id: "wp-portrait", name: "Test portrait", url: "/looks/portrait.jpg", small: "/looks/portrait-small.jpg" };
const images = new Map<string, Promise<ImageBitmap>>();
/** A picture ready for the graphics chip, no longer than `long`. */
export function imageFor(url: string, long: number): Promise<ImageBitmap> {
  const key = `${long} ${url}`;
  let p = images.get(key);
  if (!p) {
    p = fetch(url).then(async (r) => {
      if (!r.ok) throw new Error("gone");
      const b = await createImageBitmap(await r.blob()), k = long / Math.max(b.width, b.height);
      if (k >= 1) return b;
      const small = await createImageBitmap(b, { resizeWidth: Math.max(1, Math.round(b.width * k)), resizeHeight: Math.max(1, Math.round(b.height * k)), resizeQuality: "high" });
      b.close();
      return small;
    });
    images.set(key, p);
    p.catch(() => images.delete(key));
    for (const old of [...images.keys()].slice(0, -4)) images.delete(old);
  }
  return p;
}
let picked: Still | null = null;
const watching = new Set<(s: Still | null) => void>();
/** The picture someone chose, until the page is loaded again; before that, the newest one there is. */
export function usePicked(): [Still | null, (s: Still | null) => void] {
  const [s, setS] = useState(picked);
  useEffect(() => { watching.add(setS); setS(picked); return () => { watching.delete(setS); }; }, []);
  return [s, (next) => { picked = next; watching.forEach((f) => f(next)); }];
}

// ---- bringing a file in

export const MAX_FILE = 60 * 1024 * 1024;
/** Reads a picked file. Throws a LutError that can be shown as it is. */
export async function readCube(f: File): Promise<{ name: string; points: number }> {
  if (!/\.cube$/i.test(f.name)) throw new LutError(`${f.name} isn't a .cube file.`);
  if (f.size > MAX_FILE) throw new LutError(`${f.name} is too large. WP keeps LUTs up to 60 MB.`);
  let lut: Lut;
  try { lut = parseCube(await f.text()); } catch (e) { throw new LutError(`${f.name}: ${e instanceof LutError ? e.message : "This LUT can't be read."}`); }
  return { name: f.name.replace(/\.cube$/i, "").trim().slice(0, 60) || lut.title || "LUT", points: lut.three?.size ?? lut.one!.size };
}
export async function sendCube(f: File, calls: {
  url: () => Promise<string>; put: (url: string, b: Blob) => Promise<Id<"_storage">>;
  save: (a: { id: string; name: string; points: number; storageId: Id<"_storage"> }) => Promise<{ id: string } | { error: string }>;
}): Promise<string> {
  const { name, points } = await readCube(f), storageId = await calls.put(await calls.url(), new Blob([f], { type: "text/plain" }));
  const r = await calls.save({ id: newId("lut-"), name, points, storageId });
  if ("error" in r) throw new LutError(r.error);
  return r.id;
}

// ---- changes that aren't saved yet: they wait here while someone looks at another page

const drafts = new Map<string, Recipe>();
export const draftOf = (id: string) => drafts.get(id);
export function keepDraft(id: string, r: Recipe | null) { if (r) drafts.set(id, r); else drafts.delete(id); }
if (typeof window !== "undefined") window.addEventListener("beforeunload", (e) => { if (drafts.size) e.preventDefault(); }); // closing the tab would lose them
