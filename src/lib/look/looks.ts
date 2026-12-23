// The same file as the phone's, mobile/src/tools/looks.ts in wrangler-portal-apps (Dec 23): change both, and their tests.
// What the Viewfinder's recipes (recipe.ts) are made of (C-116): the plain view (Apple Log, or Rec.709 for viewing), WP's
// own looks, and the logs a person's own .cube LUT can be made for (S-Log3 and so on). On a phone without Apple Log the ordinary picture is turned into log here;
// that is close, but bright parts end sooner than a real log camera's. Pure, tested in looks.test.ts.
import type { Rgb } from "./cube";
import { LOGS, type LogKey } from "./logs";
import type { Encoding } from "./encoding";

// ---- color spaces, worked out from the primaries their makers publish (white is D65 in all of them)

type M3 = [Rgb, Rgb, Rgb];
type Gamut = [number, number, number, number, number, number];
const WHITE: Rgb = [0.3127 / 0.329, 1, (1 - 0.3127 - 0.329) / 0.329];
const mul = (m: M3, v: Rgb): Rgb => [m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2], m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2], m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2]];
function inverse([[a, b, c], [d, e, f], [g, h, i]]: M3): M3 {
  const t = 1 / (a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g));
  return [[(e * i - f * h) * t, (c * h - b * i) * t, (b * f - c * e) * t], [(f * g - d * i) * t, (a * i - c * g) * t, (c * d - a * f) * t], [(d * h - e * g) * t, (b * g - a * h) * t, (a * e - b * d) * t]];
}
const times = (a: M3, b: M3): M3 => { const col = (n: number) => mul(a, [b[0][n], b[1][n], b[2][n]]), [x, y, z] = [col(0), col(1), col(2)]; return [[x[0], y[0], z[0]], [x[1], y[1], z[1]], [x[2], y[2], z[2]]]; };
/** Red, green and blue light to CIE XYZ. */
function toXyz([rx, ry, gx, gy, bx, by]: Gamut): M3 {
  const m: M3 = [[rx / ry, gx / gy, bx / by], [1, 1, 1], [(1 - rx - ry) / ry, (1 - gx - gy) / gy, (1 - bx - by) / by]], s = mul(inverse(m), WHITE);
  return m.map((r) => [r[0] * s[0], r[1] * s[1], r[2] * s[2]]) as M3;
}
const BT2020: Gamut = [0.708, 0.292, 0.17, 0.797, 0.131, 0.046], BT709: Gamut = [0.64, 0.33, 0.3, 0.6, 0.15, 0.06];
const across = (a: Gamut, b: Gamut) => times(inverse(toXyz(b)), toXyz(a));

/** What a LUT can be made for: the log and the color space that goes with it. */
export const TARGETS: ReadonlyArray<{ key: string; name: string; log: LogKey; gamut: Gamut }> = [
  { key: "slog3-cine", name: "S-Log3, S-Gamut3.Cine", log: "slog3", gamut: [0.766, 0.275, 0.225, 0.8, 0.089, -0.087] },
  { key: "slog3", name: "S-Log3, S-Gamut3", log: "slog3", gamut: [0.73, 0.28, 0.14, 0.855, 0.1, -0.05] },
  { key: "logc3", name: "ARRI LogC3", log: "logc3", gamut: [0.684, 0.313, 0.221, 0.848, 0.0861, -0.102] },
  { key: "logc4", name: "ARRI LogC4", log: "logc4", gamut: [0.7347, 0.2653, 0.1424, 0.8576, 0.0991, -0.0308] },
  { key: "log3g10", name: "RED Log3G10", log: "log3g10", gamut: [0.780308, 0.304253, 0.121595, 1.493994, 0.095612, -0.084589] },
  { key: "clog2", name: "Canon Log 2", log: "clog2", gamut: [0.74, 0.27, 0.17, 1.14, 0.08, -0.1] },
  { key: "clog3", name: "Canon Log 3", log: "clog3", gamut: [0.74, 0.27, 0.17, 1.14, 0.08, -0.1] },
  { key: "film5", name: "Blackmagic Film Gen 5", log: "film5", gamut: [0.7177215, 0.3171181, 0.228041, 0.861569, 0.1005841, -0.0820452] },
  { key: "vlog", name: "Panasonic V-Log", log: "vlog", gamut: [0.73, 0.28, 0.165, 0.84, 0.1, -0.03] },
  { key: "flog2", name: "Fujifilm F-Log2", log: "flog2", gamut: BT2020 }, { key: "nlog", name: "Nikon N-Log", log: "nlog", gamut: BT2020 },
  { key: "dlog", name: "DJI D-Log", log: "dlog", gamut: [0.71, 0.31, 0.21, 0.88, 0.09, -0.08] },
];
export type TargetKey = string;
export const targetName = (k: TargetKey | null) => TARGETS.find((t) => t.key === k)?.name ?? null;

// ---- the camera's picture to light and back

const srgbIn = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const TO_709 = across(BT2020, BT709), TO_2020 = across(BT709, BT2020);
const UP = 0.72, MID = 0.4614, logit = (v: number) => Math.log(v / (1 - v)), DARK = 0.004;
/** A finished picture (what the phone gives with a stand-in or depth of field, or any photo) has been given contrast already: an S like `tone`'s, with
 *  middle grey where sRGB has it. Taken as plain light, a log LUT's own contrast came on top of that and the look seemed put on twice (C-185). So the S comes
 *  out again on the way to light. It is a likeness: Apple doesn't publish theirs. White ends some six stops up, as Apple Log does. */
const unfinished = (v: number): number => (v < DARK ? (Math.max(0, v) / DARK) * unfinished(DARK) : 0.18 * 2 ** ((logit(Math.min(0.985, v)) - logit(MID)) / UP));
const finished = (x: number): number => { const least = unfinished(DARK); return x <= least ? (Math.max(0, x) / least) * DARK : 1 / (1 + Math.exp(-(UP * Math.log2(x / 0.18) + logit(MID)))); };
/** The camera's own numbers as scene light in BT.2020, Apple Log's space (0.18 is middle grey). */
export const toScene = (e: Encoding) => (e === "appleLog" ? (v: Rgb): Rgb => v.map(LOGS.apple.decode) as Rgb : (v: Rgb): Rgb => mul(TO_2020, v.map(unfinished) as Rgb));
/** Scene light to a picture for an ordinary screen: middle grey at 41%, as Rec.709 has it, then about seven stops up and
 *  down rolled off softly, so a bright window keeps its shape. */
export const tone = (x: number) => (x <= 0 ? 0 : 1 / (1 + Math.exp(-(0.72 * Math.log2(x / 0.18) - 0.364))));
export const toView709 = (scene: Rgb): Rgb => mul(TO_709, scene).map(tone) as Rgb;
/** Scene light as the log a LUT was made for. */
export function toTarget(key: TargetKey): (scene: Rgb) => Rgb {
  const t = TARGETS.find((x) => x.key === key) ?? TARGETS[0], m = across(BT2020, t.gamut), log = LOGS[t.log];
  return (scene) => mul(m, scene).map(log.encode) as Rgb;
}

// ---- WP's own looks, made for the Rec.709 picture

const luma = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const clip = (v: number) => Math.min(1, Math.max(0, v));
type Grade = { /** 1 leaves it. */ sat: number; /** Above 0: more contrast around middle grey. */ con: number; /** Lifts black, as faded print does. */ lift: number; /** Added in the dark and the bright parts. */ dark: Rgb; bright: Rgb };
const grade = (r: Grade) => (v: Rgb): Rgb => {
  const y = luma(v), dark = (1 - y) ** 2, bright = y * y;
  return v.map((x, c) => {
    let o = y + (x - y) * r.sat;
    o += r.con * (o - 0.42) * (1 - Math.abs(2 * clip(o) - 1)) * 1.6; // an S: steeper in the middle, the ends stay put
    return clip(r.lift + o * (1 - r.lift) + r.dark[c] * dark + r.bright[c] * bright);
  }) as Rgb;
};
export type OwnLook = { key: string; name: string; sub: string; change: (v: Rgb) => Rgb };
export const LOOKS: readonly OwnLook[] = [
  { key: "homestead", name: "Homestead", sub: "Warm and soft", change: grade({ sat: 0.94, con: 0.12, lift: 0.02, dark: [0.012, 0, -0.012], bright: [0.05, 0.015, -0.06] }) },
  { key: "headlights", name: "Headlights", sub: "Teal shade, warm skin", change: grade({ sat: 1.06, con: 0.26, lift: 0, dark: [-0.045, 0.01, 0.045], bright: [0.05, 0.01, -0.045] }) },
  { key: "redbed", name: "Red Bed", sub: "Dusty and earthy", change: grade({ sat: 0.78, con: 0.18, lift: 0.03, dark: [0.03, 0.004, -0.02], bright: [0.035, 0.012, -0.05] }) },
  { key: "bluehour", name: "Blue Hour", sub: "Cool night", change: (v) => grade({ sat: 0.72, con: 0.2, lift: 0, dark: [-0.02, 0, 0.05], bright: [-0.05, -0.01, 0.035] })(v.map((x) => x * 0.82) as Rgb) },
  { key: "linen", name: "Linen", sub: "Faded and light", change: grade({ sat: 0.82, con: -0.18, lift: 0.075, dark: [0.012, 0.006, 0.012], bright: [0.012, 0.006, -0.014] }) },
  { key: "newsprint", name: "Newsprint", sub: "Black and white", change: (v) => { const y = 0.34 * v[0] + 0.56 * v[1] + 0.1 * v[2]; return grade({ sat: 0, con: 0.3, lift: 0.012, dark: [0, 0, 0], bright: [0, 0, 0] })([y, y, y]); } },
];

// ---- a look as build 19 and older kept it; recipe.ts turns it into a recipe

export type View = "log" | "709";
/** `cube`: a file of theirs. `made`: what it was made for; null: the picture as it is being viewed. */
export type Look = { kind: "off" } | { kind: "own"; key: string } | { kind: "cube"; id: string; name: string; made: TargetKey | null };
export const OFF: Look = { kind: "off" };

// ---- the color chart and the skin tones a look is judged on: surfaces in even light, exposed as they should be

export const CHART = ["#735244", "#c29682", "#627a9d", "#576c43", "#8580b1", "#67bdaa", "#d67e2c", "#505ba6", "#c15a63", "#5e3c6c", "#9dbc40", "#e0a32e", "#383d96", "#469449", "#af363c", "#e7c71f", "#bb5695", "#0885a1", "#f3f3f2", "#c8c8c8", "#a0a0a0", "#7a7a79", "#555555", "#343434"] as const;
export const SKIN = ["#f6e0d2", "#eac4ab", "#d9a88a", "#c68a68", "#ab6f4d", "#8c573a", "#6e412b", "#50301f", "#3a2318"] as const;
/** A surface's color as this camera would hand it over. */
export function signalOf(e: Encoding, hex: string): Rgb {
  const n = parseInt(hex.slice(1), 16), v: Rgb = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  return e === "appleLog" ? mul(TO_2020, v.map(srgbIn) as Rgb).map(LOGS.apple.encode) as Rgb : v.map((x) => finished(srgbIn(x))) as Rgb;
}
export const cssOf = (v: Rgb) => `rgb(${v.map((x) => Math.round(clip(x) * 255)).join(",")})`;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export type CubeFile = { id: string; name: string; made: TargetKey | null };
export const cubesOf = (v: unknown): CubeFile[] => (Array.isArray(v) ? v.slice(0, 100).flatMap((x) => { const o = obj(x); return typeof o.id === "string" && /^[\w-]{1,40}$/.test(o.id) && typeof o.name === "string" && o.name.trim() ? [{ id: o.id, name: o.name.trim().slice(0, 60), made: TARGETS.some((t) => t.key === o.made) ? (o.made as string) : null }] : []; }) : []);
/** A look as a favorite keeps it. Its LUT may be gone by now, which `lookOf` tells when the favorite is loaded. */
export const keptLook = (v: unknown): Look => lookOf(v, cubesOf([v]));
export function lookOf(v: unknown, cubes: readonly CubeFile[]): Look {
  const o = obj(v);
  if (o.kind === "own" && LOOKS.some((l) => l.key === o.key)) return { kind: "own", key: o.key as string };
  const c = o.kind === "cube" ? cubes.find((x) => x.id === o.id) : undefined;
  return c ? { kind: "cube", ...c } : OFF;
}
