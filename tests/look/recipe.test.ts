// The phone's own tests of this file, unchanged: a recipe has to mean the same on both (C-166).
import assert from "node:assert/strict";
import { test } from "vitest";
import { bake, parseCube, type Rgb } from "../../src/lib/look/cube";
import { LOGS } from "../../src/lib/look/logs";
import { CHART, signalOf, toScene, toTarget, toView709, type CubeFile } from "../../src/lib/look/looks";
import { PLAIN, PROFILES, STRAIGHT, bendOf, bent, curveAt, evWord, flip, fromLook, fxOf, inUse, lookOn, missing, offOf, recipeOf, sameRecipe, savedOf, shade, tablesFor, usualBend, wake, type Off, type Recipe, lookWords } from "../../src/lib/look/recipe";

const near = (a: readonly number[], b: readonly number[], most: number, say = "") => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) <= most, `${say} ${a.map((v) => v.toFixed(4))} is not ${b.map((v) => v.toFixed(4))}`));
const cube = (f: (v: Rgb) => Rgb, n = 33) => { const t = bake(n, f), rows = ["TITLE \"t\"", `LUT_3D_SIZE ${n}`]; for (let i = 0; i < t.data.length; i += 4) rows.push(`${t.data[i].toFixed(6)} ${t.data[i + 1].toFixed(6)} ${t.data[i + 2].toFixed(6)}`); return parseCube(rows.join("\n")); };
const warmer = cube((v) => [Math.min(1, v[0] * 1.1), v[1], v[2] * 0.9]), darker = cube((v) => v.map((x) => x * 0.8) as Rgb);
const files = (id: string) => (id === "lut-a" ? warmer : id === "lut-b" ? darker : null), cubes: CubeFile[] = [{ id: "lut-a", name: "Warmer", made: "slog3-cine" }, { id: "lut-b", name: "Darker", made: null }];
const run = (r: Recipe, off: Off = {}, view: "log" | "709" = "709", e: "appleLog" | "sRGB" = "appleLog") => { const t = tablesFor(r, off, view, e, files), { fx, ev } = fxOf(r, off, view, 0); return shade({ main: t.main?.make() ?? null, base: t.base?.make() ?? null }, fx, ev, e); };

test("T4: S-Log3, S-Gamut3.Cine and a LUT on top match the same sum done exactly, within 3% on every patch", () => {
  // The exact way round: light, to S-Gamut3.Cine and S-Log3 by the makers' formulas, then the LUT itself.
  const r = { ...PLAIN, log: "slog3-cine", lut: "lut-a" }, out = run(r), exact = (v: Rgb): Rgb => { const s = toTarget("slog3-cine")(toScene("appleLog")(v)); return [Math.min(1, s[0] * 1.1), s[1], s[2] * 0.9]; };
  for (const hex of CHART) near(out(signalOf("appleLog", hex)), exact(signalOf("appleLog", hex)), 0.03, hex);
  // 18% grey lands on S-Log3's own 41.06%.
  const grey = LOGS.apple.encode(0.18);
  near([lookOn({ ...r, lut: "lut-none" }, "appleLog", () => cube((v) => v))([grey, grey, grey])[1]], [0.4106], 0.002);
});
test("two LUTs are done one after the other", () => {
  const v: Rgb = [0.5, 0.45, 0.4], out = lookOn({ ...PLAIN, lut: "lut-a", second: "lut-b" }, "appleLog", files)(v);
  near(out, [0.55 * 0.8, 0.45 * 0.8, 0.36 * 0.8], 0.004);
});
test("strength goes from the plain picture to the whole look, and never to flat log", () => {
  const v = signalOf("appleLog", CHART[1]), plain = toView709(toScene("appleLog")(v)), r = { ...PLAIN, log: "slog3-cine", lut: "lut-a" }, whole = run(r)(v);
  near(run({ ...r, mix: 1 })(v), plain, 0.02); near(run({ ...r, mix: 50 })(v), plain.map((x, i) => (x + whole[i]) / 2), 0.01);
  near(run(PLAIN)(v), plain, 0.01);
});
test("exposure is on the light: one stop up is twice the light, before any color", () => {
  const e = LOGS.apple, v: Rgb = [e.encode(0.09), e.encode(0.09), e.encode(0.09)];
  near(run({ ...PLAIN, ev: 1 })(v), toView709(toScene("appleLog")([e.encode(0.18), e.encode(0.18), e.encode(0.18)])), 0.006);
  assert.equal(evWord(1), "+1.0 stop"); assert.equal(evWord(-0.7), "−0.7 stops");
});
test("each effect alone, then together; switches leave the recipe as it is", () => {
  const all: Recipe = { ...PLAIN, ev: 0.3, log: "slog3-cine", lut: "lut-a", mix: 80, warm: 20, tint: -5, curve: [3, 20, 52, 80, 98], bend: 30, vignette: 40, grain: 25 }, keys = ["ev", "lut", "color", "curve", "bend", "vignette", "grain"] as const;
  assert.deepEqual(inUse(all, 30, cubes).map((x) => x.key), keys); assert.equal(inUse(all, 30, cubes)[1].sub, "Warmer, 80%, on S-Log3, S-Gamut3.Cine");
  assert.deepEqual(inUse(PLAIN, 0, cubes), []); assert.deepEqual(inUse(PLAIN, 25, cubes).map((x) => x.sub), ["Barrel 25, from the lens"]);
  const off = fxOf(all, { grain: true, color: true }, "709", 30); assert.equal(off.fx.grain, 0); assert.equal(off.fx.warm, 0); assert.equal(off.fx.vignette, 0.4); assert.equal(off.fx.bend, 0.3); assert.equal(off.ev, 0.3);
  const none = fxOf(all, { all: true }, "709", 30); assert.deepEqual([none.ev, none.fx.mix, none.fx.bend, none.fx.vignette, none.fx.grain, none.fx.curve], [0, 1, 0, 0, 0, undefined]);
  const v = signalOf("appleLog", CHART[4]); near(run(all, { all: true })(v), run(PLAIN)(v), 1e-9);
  assert.equal(tablesFor(all, { lut: true }, "709", "appleLog", files).main?.key, "vf-plain-appleLog");
});
test("the switches: all off, one back on alone, and a slider that wakes its effect", () => {
  assert.deepEqual(flip({}, "all", ["ev", "lut"]), { all: true }); assert.deepEqual(flip({ all: true }, "all", []), {}); assert.deepEqual(flip({ all: true }, "lut", ["ev", "lut", "grain"]), { ev: true, grain: true });
  assert.deepEqual(flip({}, "ev", ["ev"]), { ev: true }); assert.deepEqual(flip({ ev: true }, "ev", ["ev"]), { ev: false }); assert.deepEqual(wake({ all: true, ev: true, lut: true }, "ev"), { lut: true });
});
test("the log view shows only what is recorded, through the profile that was picked", () => {
  const v = signalOf("appleLog", CHART[9]), r = { ...PLAIN, ev: 1, log: "slog3-cine", lut: "lut-a", warm: 40 };
  near(run(r, {}, "log")(v), toTarget("slog3-cine")(toScene("appleLog")(v)), 0.01); near(run(PLAIN, {}, "log")(v), v, 1e-9);
  assert.equal(tablesFor(PLAIN, {}, "log", "appleLog", files).main, null);
});
test("a phone without Apple Log: the plain picture is the camera's own, and a finished-picture LUT goes on it untouched", () => {
  assert.equal(tablesFor(PLAIN, {}, "709", "sRGB", files).main, null);
  const t = tablesFor({ ...PLAIN, lut: "lut-b", log: "709", mix: 40 }, {}, "709", "sRGB", files); assert.equal(t.mixed, true); assert.equal(t.base, null); assert.equal(t.main?.make(), darker.three);
});
test("the curve goes through its points, never turns back between rising ones, and straight changes nothing", () => {
  const y = [0.05, 0.1, 0.6, 0.62, 0.95]; y.forEach((v, i) => assert.ok(Math.abs(curveAt(y, i / 4) - v) < 1e-9));
  let last = -1; for (let i = 0; i <= 400; i++) { const v = curveAt(y, i / 400); assert.ok(v >= last - 1e-9); last = v; }
  for (let i = 0; i <= 20; i++) assert.ok(Math.abs(curveAt(STRAIGHT.map((v) => v / 100), i / 20) - i / 20) < 1e-9);
});
test("anamorphic lenses start with their usual barrel: more when wider or squeezing more, corrected once", () => {
  assert.equal(usualBend(1, 35), 0); assert.equal(usualBend(1.5, 35), 35); assert.ok(usualBend(1.5, 35) > usualBend(1.5, 100)); assert.ok(usualBend(2, 50) > usualBend(1.33, 50));
  assert.equal(bendOf(PLAIN, 1.5, 35), 35); assert.equal(bendOf(PLAIN, 1.5, 35, 12), 12); assert.equal(bendOf({ bend: -8 }, 1.5, 35, 12), -8);
  // The framing stays: the middle of the long side is where it was, whatever the bend; it never folds over.
  const edge = 2.39 / Math.hypot(2.39, 1);
  for (const b of [-1, -0.4, 0, 0.35, 1]) { assert.ok(Math.abs(bent(edge, b, edge) - edge) < 1e-9); let last = -1; for (let r = 0; r <= 1.0001; r += 0.05) { const p = bent(r, b, edge); assert.ok(p > last && p < 1.06, `${b} ${r} ${p}`); last = p; } }
  // Where the phone's picture ends with the frame, nothing is asked for from beyond it.
  assert.ok(bent(1, 1, edge, 1) <= 1 + 1e-9);
});
test("recipes are read back; what is odd starts over, and a file that is gone is left out", () => {
  const r: Recipe = { ...PLAIN, ev: -0.5, log: "logc3", lut: "lut-a", mix: 60, curve: [0, 20, 55, 80, 100], bend: 12, grain: 9 };
  assert.deepEqual(recipeOf(JSON.parse(JSON.stringify(r)), cubes), r); assert.deepEqual(recipeOf({ ev: 99, log: "x", lut: "gone", mix: 0, curve: [1, 2], bend: "a", own: "nope" }, cubes), PLAIN);
  assert.equal(recipeOf({ ...r, lut: "gone" }, null).lut, "gone"); assert.ok(missing({ ...r, lut: "gone" }, cubes)); assert.ok(!missing(r, cubes)); assert.ok(sameRecipe(r, { ...r, curve: [...r.curve] })); assert.ok(!sameRecipe(r, PLAIN));
  assert.equal(savedOf([{ id: "r1", at: 5, name: " Harbor ", star: true, recipe: r }, { name: "no id" }]).length, 1); assert.deepEqual(offOf({ all: true, x: true, grain: 1 }), { all: true });
});
test("looks from build 19 become the recipe that shows the same", () => {
  assert.deepEqual(fromLook({ kind: "own", key: "linen" }, "709"), { ...PLAIN, own: "linen" }); assert.deepEqual(fromLook({ kind: "off" }, "log"), PLAIN);
  assert.deepEqual(fromLook({ kind: "cube", id: "lut-a", name: "W", made: "slog3-cine" }, "log"), { ...PLAIN, lut: "lut-a", log: "slog3-cine" }); assert.equal(fromLook({ kind: "cube", id: "lut-b", name: "D", made: null }, "709").log, "709"); assert.equal(fromLook({ kind: "cube", id: "lut-b", name: "D", made: null }, "log").log, null);
  assert.equal(PROFILES[1].name, "S-Log3, S-Gamut3.Cine");
});

test("a photo's words say only what is on its picture", () => {
  const cubes = [{ id: "lut-a", name: "Kodak 2383", made: null }], r: Recipe = { ...PLAIN, log: "slog3-cine", lut: "lut-a", mix: 80, warm: 12, grain: 20 };
  assert.equal(lookWords(r, {}, "709", 9, cubes), "Kodak 2383, 80%, on S-Log3, S-Gamut3.Cine, warmth and tint +12 and 0, grain 20%");
  assert.equal(lookWords(r, { lut: true, grain: true }, "709", 9, cubes), "warmth and tint +12 and 0");
  assert.equal(lookWords(r, {}, "log", 9, cubes), "grain 20%");
  assert.equal(lookWords(r, { all: true }, "709", 9, cubes), "");
  assert.equal(lookWords({ ...PLAIN, bend: 30 }, {}, "log", 30, []), "distortion barrel 30");
});
