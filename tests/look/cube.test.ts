// The phone's own tests of this file, unchanged: a recipe has to mean the same on both (C-166).
import { test } from "vitest";
import assert from "node:assert/strict";
import { applyLut, bake, parseCube, sampleTable, tableOf, type Rgb } from "../../src/lib/look/cube";

const close = (a: Rgb, b: Rgb, by = 1e-5) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= by, `${a} is not ${b}`));
/** A .cube of a color change, red fastest, as every program writes it. */
const cube = (n: number, f: (c: Rgb) => Rgb, head = "") => {
  const at = (i: number) => i / (n - 1), out = [`TITLE "Test"`, "# made by the test", head, `LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) out.push(f([at(r), at(g), at(b)]).map((v) => v.toFixed(6)).join(" "));
  return out.join("\n");
};

test("a LUT that changes nothing gives every color back", () => {
  const l = parseCube(cube(3, (c) => c));
  assert.equal(l.title, "Test"); assert.equal(l.three?.size, 3);
  for (const c of [[0, 0, 0], [1, 1, 1], [0.18, 0.41, 0.93]] as Rgb[]) close(applyLut(l, c), c);
});

test("red, green and blue aren't mixed up, and colors between points blend", () => {
  const l = parseCube(cube(2, ([r, g, b]) => [g, b, r]));
  close(applyLut(l, [1, 0, 0]), [0, 0, 1]); close(applyLut(l, [0.25, 0.5, 0.75]), [0.5, 0.75, 0.25]);
  // one corner lit: the middle of the cube is an eighth of it
  const c = parseCube(cube(2, ([r, g, b]) => [r * g * b, 0, 0]));
  close(applyLut(c, [0.5, 0.5, 0.5]), [0.125, 0, 0]);
});

test("ranges other than 0 to 1, colors past the ends, Windows line ends and other programs' words", () => {
  const text = cube(2, (c) => c, "DOMAIN_MIN 0 0 0\nDOMAIN_MAX 2 2 2\nMADE_UP_WORD yes").replace(/\n/g, "\r\n");
  const l = parseCube(`\uFEFF${text}`);
  close(applyLut(l, [1, 2, 5]), [0.5, 1, 1]); close(applyLut(l, [-1, 0, 0]), [0, 0, 0]);
  const resolve = parseCube(cube(2, (c) => c, "LUT_3D_INPUT_RANGE 0.0 4.0"));
  close(applyLut(resolve, [1, 2, 4]), [0.25, 0.5, 1]);
});

test("a 1D LUT, and a 1D with a 3D after it, become one table", () => {
  const one = parseCube("LUT_1D_SIZE 3\n0 0 0\n0.25 0.5 0.75\n1 1 1");
  close(applyLut(one, [0.5, 0.5, 0.5]), [0.25, 0.5, 0.75]); close(applyLut(one, [0.75, 0.25, 0]), [0.625, 0.25, 0]);
  const t = tableOf(one);
  assert.equal(t.size, 65); close(sampleTable(t, [0.5, 0.75, 0.25]), [0.25, 0.75, 0.375]);
  const both = parseCube("LUT_1D_SIZE 2\nLUT_3D_SIZE 2\n1 1 1\n0 0 0\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1");
  close(applyLut(both, [0.2, 0.5, 1]), [0.8, 0.5, 0]);
  close(sampleTable(tableOf(both), [0.25, 0.5, 1]), [0.75, 0.5, 0]);
});

test("a plain 3D LUT goes to the engine as it is, four numbers a color", () => {
  const l = parseCube(cube(17, (c) => c)), t = tableOf(l);
  assert.equal(t, l.three); assert.equal(t.data.length, 17 ** 3 * 4); assert.equal(t.data[3], 1); assert.equal(t.data[4], 0.0625);
  close(sampleTable(bake(9, ([r, g, b]) => [1 - r, g, b]), [0.3, 0.3, 0.3]), [0.7, 0.3, 0.3]);
});

test("files that aren't right say so in plain words", () => {
  assert.throws(() => parseCube("hello"), /isn't a \.cube LUT/);
  assert.throws(() => parseCube("0 0 0"), /doesn't say its size/);
  assert.throws(() => parseCube("LUT_3D_SIZE 2\n0 0 0"), /cut short/);
  assert.throws(() => parseCube("LUT_3D_SIZE 500"), /isn't one WP can use/);
  assert.throws(() => parseCube("LUT_1D_SIZE 2\n0 0 0\n1 1 1\n1 1 1"), /more colors than it says/);
  assert.throws(() => parseCube("LUT_1D_SIZE 2\n0 0 0\n1 x 1"), /line 3/);
  assert.throws(() => parseCube("DOMAIN_MIN 1 1 1\nLUT_1D_SIZE 2\n0 0 0\n1 1 1"), /range is empty/);
});
