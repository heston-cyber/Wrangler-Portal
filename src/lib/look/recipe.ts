// The same file as the phone's, mobile/src/tools/recipe.ts in wrangler-portal-apps (Dec 23): change both, and their tests.
// A recipe (C-142 to C-144): everything that changes how the Viewfinder's picture looks, in the order it is done. Exposure
// on the light itself, a log profile, a LUT made for it (and a second on top) or one of WP's own looks, how strongly, then
// warmth and tint, a curve, and what a lens does: distortion, vignette, grain. The colors come from 3D tables worked out
// here (looks.ts, cube.ts); everything on a slider is done by the graphics chip on every frame, so it moves with the
// finger. `shade` below is the same arithmetic as the shader's (PreviewRenderer.swift): change both.
// Pure, tested in recipe.test.ts.
import { applyLut, bake, sampleTable, tableOf, type Lut, type Rgb, type Table } from "./cube";
import { LOGS } from "./logs";
import { LOOKS, TARGETS, keptLook, targetName, toScene, toTarget, toView709, type CubeFile, type Look, type TargetKey, type View } from "./looks";
import type { Encoding } from "./encoding";

/** What a LUT is handed: a camera's log, the finished picture ("709"), or Apple Log as it comes (null). */
export type Profile = TargetKey | "709" | null;
export type Recipe = {
  /** Stops, on the light. */ ev: number; log: Profile; /** .cube files, by id. */ lut: string | null; second: string | null; /** One of WP's looks, in place of the LUTs. */ own: string | null; /** 1 to 100, from the plain picture to the whole look. */ mix: number;
  /** -100 to 100: cooler to warmer, greener to more magenta. */ warm: number; tint: number; /** How bright five steps from black to white come out, 0 to 100. */ curve: number[];
  /** -100 (pincushion) to 100 (barrel); null: what the lens in use does. */ bend: number | null; /** 0 to 100, all of these. */ vignette: number; feather: number; grain: number; size: number; rough: number;
};
export const STRAIGHT = [0, 25, 50, 75, 100];
export const PLAIN: Recipe = { ev: 0, log: null, lut: null, second: null, own: null, mix: 100, warm: 0, tint: 0, curve: STRAIGHT, bend: null, vignette: 0, feather: 60, grain: 0, size: 30, rough: 50 };
export type Effect = "ev" | "lut" | "color" | "curve" | "bend" | "vignette" | "grain";
/** Switched off for now (C-144). The recipe itself keeps what it says. */
export type Off = Partial<Record<Effect | "all", boolean>>;
export type SavedRecipe = { id: string; at: number; name: string; star: boolean; recipe: Recipe };
export const PROFILES: ReadonlyArray<{ key: Profile; name: string }> = [{ key: null, name: "Apple Log, as it is" }, ...TARGETS.map((t) => ({ key: t.key as Profile, name: t.name })), { key: "709", name: "Rec.709, a finished picture" }];
export const profileName = (p: Profile) => (p === null ? "Apple Log" : p === "709" ? "Rec.709" : targetName(p) ?? "Apple Log");

// ---- what a lens does to straight lines

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** What an anamorphic lens of this squeeze usually does: more of a barrel the wider it is and the more it squeezes. */
export const usualBend = (squeeze: number, mm: number) => (squeeze > 1.01 && mm > 0 ? Math.round(clamp((squeeze - 1) * 70 * (35 / mm) ** 0.7, 4, 90)) : 0);
/** `known`: what this very lens was corrected to by hand. */
export const bendOf = (r: Pick<Recipe, "bend">, squeeze: number, mm: number, known?: number) => r.bend ?? known ?? usualBend(squeeze, mm);

// ---- the effects in use, and which are switched off

export const isStraight = (c: readonly number[]) => c.every((y, i) => Math.abs(y - STRAIGHT[i]) < 0.5);
const signed = (v: number, d = 0) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(d)}`;
export const evWord = (v: number) => (v ? `${signed(v, 1)} stop${Math.abs(v) === 1 ? "" : "s"}` : "0");
export const bendWord = (v: number) => (v ? `${v > 0 ? "Barrel" : "Pincushion"} ${Math.abs(v)}` : "None");
export const warmWord = (v: number) => (v ? `${signed(v)} ${v > 0 ? "warmer" : "cooler"}` : "0");
export const tintWord = (v: number) => (v ? `${signed(v)} ${v > 0 ? "magenta" : "green"}` : "0");
const cubeName = (id: string | null, cubes: readonly CubeFile[]) => (id ? cubes.find((c) => c.id === id)?.name ?? null : null);
export const ownName = (key: string | null) => LOOKS.find((l) => l.key === key)?.name ?? "";
/** The look in a few words; empty: none. */
export const lutWord = (r: Recipe, cubes: readonly CubeFile[]) => (r.own ? ownName(r.own) : [cubeName(r.lut, cubes), cubeName(r.second, cubes)].filter(Boolean).join(" + "));
export const hasLut = (r: Recipe) => !!(r.own || r.lut || r.second);

export type InUse = { key: Effect; name: string; sub: string };
/** What this recipe does, in order: the switches of the Effects menu. `bend`: as `bendOf` says. */
export function inUse(r: Recipe, bend: number, cubes: readonly CubeFile[]): InUse[] {
  const out: InUse[] = [], put = (key: Effect, name: string, sub: string) => out.push({ key, name, sub }), look = lutWord(r, cubes);
  if (r.ev) put("ev", "Exposure", evWord(r.ev));
  if (hasLut(r) && look) put("lut", r.own ? "WP look" : r.lut && r.second ? "LUTs" : "LUT", `${look}, ${r.mix}%${r.own ? "" : `, on ${profileName(r.log)}`}`);
  if (r.warm || r.tint) put("color", "Warmth and tint", `${signed(r.warm)} and ${signed(r.tint)}`);
  if (!isStraight(r.curve)) put("curve", "Curve", "Your own");
  if (bend) put("bend", "Distortion", `${bendWord(bend)}${r.bend === null ? ", from the lens" : ""}`);
  if (r.vignette) put("vignette", "Vignette", `${r.vignette}%`);
  if (r.grain) put("grain", "Grain", `${r.grain}%`);
  return out;
}
export const works = (off: Off, e: Effect) => !off.all && !off[e];
/** For the words under a photo: only what is on the picture it was taken with. */
export function lookWords(r: Recipe, off: Off, view: View, bend: number, cubes: readonly CubeFile[]): string {
  const lens: Effect[] = ["bend", "vignette", "grain"], on = inUse(r, bend, cubes).filter((e) => works(off, e.key) && (view === "709" || lens.includes(e.key)) && !(e.key === "bend" && r.bend === null));
  return on.map((e) => (e.key === "lut" ? e.sub : `${e.name.toLowerCase()} ${e.sub.charAt(0).toLowerCase()}${e.sub.slice(1)}`)).join(", ");
}
/** One switch turned. With everything off, turning one on leaves the others off. */
export function flip(off: Off, e: Effect | "all", now: readonly Effect[]): Off {
  if (e === "all") return off.all ? {} : { all: true };
  return off.all ? Object.fromEntries(now.filter((x) => x !== e).map((x) => [x, true])) : { ...off, [e]: !off[e] };
}
/** A slider moved is an effect wanted. */
export const wake = (off: Off, e: Effect): Off => { const { all: _, [e]: __, ...rest } = off; return rest; };

// ---- the tables

type Files = (id: string) => Lut | null;
export type Tables = {
  /** The look, or the picture without one. null: the camera's picture is already that. */ main: { key: string; make: () => Table } | null;
  /** The plain picture, where the look is only partly on. `plain`: that is the camera's picture as it is. */ base: { key: string; make: () => Table } | null; mixed: boolean;
};
const normal = (e: Encoding) => { const scene = toScene(e); return e === "appleLog" ? (v: Rgb) => toView709(scene(v)) : (v: Rgb) => v; };
/** The camera's color as a LUT made for `p` wants it. */
export function toProfile(p: Profile, e: Encoding): (v: Rgb) => Rgb {
  const scene = toScene(e);
  if (p === "709") return normal(e);
  if (p === null) return e === "appleLog" ? (v) => v : (v) => scene(v).map(LOGS.apple.encode) as Rgb;
  const into = toTarget(p);
  return (v) => into(scene(v));
}
/** The recipe's look on one of the camera's colors, all of it. */
export function lookOn(r: Recipe, e: Encoding, files: Files): (v: Rgb) => Rgb {
  const plain = normal(e);
  if (r.own) { const own = LOOKS.find((l) => l.key === r.own); return own ? (v) => own.change(plain(v)) : plain; }
  const a = r.lut ? files(r.lut) : null, b = r.second ? files(r.second) : null, into = toProfile(r.log, e);
  if (!a && !b) return plain;
  return (v) => { let x = into(v); if (a) x = applyLut(a, x); if (b) x = applyLut(b, x); return x; };
}
/** What the engine needs for this recipe. `view` "log": only what the camera records. */
export function tablesFor(r: Recipe, off: Off, view: View, e: Encoding, files: Files): Tables {
  const base = e === "appleLog" ? { key: `vf-plain-${e}`, make: () => bake(25, normal(e)) } : null;
  if (view === "log") return { main: r.log === null && e === "appleLog" ? null : r.log === "709" ? base : { key: `vf-log-${r.log ?? "apple"}-${e}`, make: () => bake(33, toProfile(r.log, e)) }, base: null, mixed: false };
  if (!hasLut(r) || !works(off, "lut")) return { main: base, base: null, mixed: false };
  const mixed = r.mix < 100;
  if (r.own) return { main: { key: `vf-own-${r.own}-${e}`, make: () => bake(25, lookOn(r, e, files)) }, base: mixed ? base : null, mixed };
  // A file over a picture that is already what it wants goes to the chip as it is, with nothing lost.
  const straight = !(r.lut && r.second) && (r.log === null ? e === "appleLog" : r.log === "709" && e === "sRGB");
  return {
    main: { key: `vf-lut-${r.lut ?? ""}-${r.second ?? ""}-${r.log ?? "apple"}-${e}`, make: () => { const one = straight ? files((r.lut ?? r.second)!) : null; return one ? tableOf(one) : bake(33, lookOn(r, e, files)); } },
    base: mixed ? base : null, mixed,
  };
}

/** The recipe's whole look at a few points, for a small picture of it; as `putLut` takes them. */
export function smallTable(r: Recipe, e: Encoding, files: Files): [number, number[], number[], Float32Array] { const t = bake(11, lookOn(r, e, files)); return [t.size, t.min, t.max, t.data]; }

// ---- what the graphics chip does after the tables

/** As CameraPreview's `fx`. */
export type Fx = { mix: number; warm: number; tint: number; curve?: number[]; bend: number; vignette: number; feather: number; grain: number; size: number; rough: number };
export function fxOf(r: Recipe, off: Off, view: View, bend: number): { fx: Fx; ev: number } {
  const on = (e: Effect) => works(off, e), color = view !== "log";
  return {
    ev: color && on("ev") ? r.ev : 0,
    fx: {
      mix: color && hasLut(r) && on("lut") ? r.mix / 100 : 1, warm: color && on("color") ? r.warm / 100 : 0, tint: color && on("color") ? r.tint / 100 : 0,
      ...(color && on("curve") && !isStraight(r.curve) ? { curve: r.curve.map((y) => y / 100) } : {}),
      bend: on("bend") ? bend / 100 : 0, vignette: on("vignette") ? r.vignette / 100 : 0, feather: r.feather / 100, grain: on("grain") ? r.grain / 100 : 0, size: r.size / 100, rough: r.rough / 100,
    },
  };
}
/** The slopes at the five points, so the line between them never overshoots (Fritsch and Carlson's way). */
export function slopes(y: readonly number[]): number[] {
  const d = [0, 1, 2, 3].map((i) => (y[i + 1] - y[i]) * 4);
  return [d[0], ...[1, 2, 3].map((i) => (d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]))), d[3]];
}
/** `y`: five heights from 0 to 1. */
export function curveAt(y: readonly number[], x: number, m = slopes(y)): number {
  const p = clamp(x, 0, 1) * 4, i = Math.min(3, Math.floor(p)), t = p - i, a = t * t * t, b = t * t;
  return clamp((2 * a - 3 * b + 1) * y[i] + (a - 2 * b + t) * m[i] * 0.25 + (3 * b - 2 * a) * y[i + 1] + (a - b) * m[i + 1] * 0.25, 0, 1);
}
/** Warmth and tint: red and blue apart, and green against both. */
export const cast = (warm: number, tint: number): Rgb => [1 + 0.26 * warm + 0.05 * tint, 1 + 0.02 * warm - 0.16 * tint, 1 - 0.3 * warm + 0.05 * tint];
/** A camera's color through the whole recipe but the lens's part: for the color chart, the skin tones and the tests. */
export function shade(t: { main: Table | null; base: Table | null }, fx: Fx, ev: number, e: Encoding): (v: Rgb) => Rgb {
  const light = toLight(e), signal = toSignal(e), by = cast(fx.warm, fx.tint), m = fx.curve ? slopes(fx.curve) : null, gain = 2 ** ev;
  return (v) => {
    const s = ev ? (v.map((x) => signal(light(x) * gain)) as Rgb) : v, whole = t.main ? sampleTable(t.main, s) : s;
    const some = fx.mix < 1 ? (() => { const b = t.base ? sampleTable(t.base, s) : s; return b.map((x, c) => x + (whole[c] - x) * fx.mix) as Rgb; })() : whole;
    return some.map((x, c) => { const y = clamp(x * by[c], 0, 1); return fx.curve && m ? curveAt(fx.curve, y, m) : y; }) as Rgb;
  };
}
const toLight = (e: Encoding) => (e === "appleLog" ? LOGS.apple.decode : (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
const toSignal = (e: Encoding) => (e === "appleLog" ? LOGS.apple.encode : (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
/** What the bend is worth: a whole barrel pulls far more than a whole pincushion. */
export const bendAmount = (bend: number) => bend * (bend > 0 ? 0.42 : 0.3);
/** Where a point of the finished frame is taken from, both from its middle with 1 at the corners. The lens still sees just as
 *  far at the middle of its long sides (`edge`, from the middle), so the framing stays right; a barrel's corners then reach
 *  a little past the frame, unless the phone's own picture ends there (`room`: how much of it the frame takes up). */
export function bent(r: number, bend: number, edge: number, room = 0): number {
  const k = bendAmount(bend), by = k > 0 ? Math.min(1 + k, Math.max(1 + k * edge * edge, (1 + k) * room)) : 1 + k * edge * edge;
  return (r * (1 + k * r * r)) / by;
}

// ---- read back from the phone

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown, lo: number, hi: number, start: number) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : start);
/** `cubes`: the files there are; one that is gone is left out, which `missing` tells. */
export function recipeOf(v: unknown, cubes: readonly CubeFile[] | null): Recipe {
  const o = obj(v), p = PLAIN, file = (x: unknown) => (typeof x === "string" && /^[\w-]{1,40}$/.test(x) && (!cubes || cubes.some((c) => c.id === x)) ? x : null), own = LOOKS.some((l) => l.key === o.own) ? (o.own as string) : null;
  return {
    ev: num(o.ev, -5, 5, 0), log: o.log === "709" || TARGETS.some((t) => t.key === o.log) ? (o.log as string) : null, lut: own ? null : file(o.lut), second: own ? null : file(o.second), own, mix: num(o.mix, 1, 100, p.mix), warm: num(o.warm, -100, 100, 0), tint: num(o.tint, -100, 100, 0),
    curve: Array.isArray(o.curve) && o.curve.length === 5 && o.curve.every((y) => typeof y === "number" && y >= 0 && y <= 100) ? (o.curve as number[]) : STRAIGHT,
    bend: typeof o.bend === "number" ? num(o.bend, -100, 100, 0) : null, vignette: num(o.vignette, 0, 100, 0), feather: num(o.feather, 0, 100, p.feather), grain: num(o.grain, 0, 100, 0), size: num(o.size, 1, 100, p.size), rough: num(o.rough, 0, 100, p.rough),
  };
}
export const missing = (r: Recipe, cubes: readonly CubeFile[]) => [r.lut, r.second].some((id) => !!id && !cubes.some((c) => c.id === id));
/** A look from before recipes (build 19 and older), with the view it was seen in. */
export function fromLook(v: unknown, view: View): Recipe {
  const l: Look = keptLook(v);
  return l.kind === "own" ? { ...PLAIN, own: l.key } : l.kind === "cube" ? { ...PLAIN, lut: l.id, log: l.made ?? (view === "log" ? null : "709") } : PLAIN;
}
export const savedOf = (v: unknown): SavedRecipe[] => (Array.isArray(v) ? v.slice(0, 200).flatMap((x) => { const o = obj(x), name = typeof o.name === "string" ? o.name.trim().slice(0, 60) : ""; return typeof o.id === "string" && o.id && name ? [{ id: o.id.slice(0, 40), at: num(o.at, 0, 1e14, 0), name, star: o.star === true, recipe: recipeOf(o.recipe, null) }] : []; }) : []);
/** By glass, a whole number from -100 to 100 each. */
export const bendsOf = (v: unknown): Record<string, number> => Object.fromEntries(Object.entries(obj(v)).slice(0, 300).flatMap(([k, x]) => (typeof x === "number" && Math.abs(x) <= 100 ? [[k.slice(0, 60), Math.round(x)]] : [])));
export const sameRecipe = (a: Recipe, b: Recipe) => (Object.keys(PLAIN) as Array<keyof Recipe>).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
export const offOf = (v: unknown): Off => { const o = obj(v); return Object.fromEntries((["all", "ev", "lut", "color", "curve", "bend", "vignette", "grain"] as const).flatMap((k) => (o[k] === true ? [[k, true]] : []))); };
