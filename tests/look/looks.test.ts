// The phone's own tests of this file, unchanged: a recipe has to mean the same on both (C-166).
import assert from "node:assert/strict";
import { test } from "vitest";
import type { Rgb } from "../../src/lib/look/cube";
import { LOGS } from "../../src/lib/look/logs";
import { CHART, LOOKS, OFF, SKIN, TARGETS, cubesOf, lookOf, signalOf, toScene, toTarget, toView709 } from "../../src/lib/look/looks";

const near = (a: Rgb, b: Rgb, by: number, what = "") => a.forEach((x, i) => assert.ok(Math.abs(x - b[i]) <= by, `${what} ${a} is not ${b}`));

test("each log's color space matches an independent color library (T5.3)", () => {
  // BT.2020 light (0.5, 0.18, 0.05) in each space, from Python's colour-science.
  const want: Record<string, Rgb> = {
    "slog3-cine": [0.50476, 0.17478, 0.06887], slog3: [0.45905, 0.17189, 0.05644], logc3: [0.49613, 0.14343, 0.05751], logc4: [0.45863, 0.18112, 0.05335], vlog: [0.47004, 0.17533, 0.05738],
    clog2: [0.45068, 0.17099, 0.07707], clog3: [0.45068, 0.17099, 0.07707], film5: [0.51222, 0.15167, 0.07164], log3g10: [0.44433, 0.16841, 0.10026], flog2: [0.5, 0.18, 0.05], nlog: [0.5, 0.18, 0.05], dlog: [0.48738, 0.15356, 0.06701],
  };
  for (const t of TARGETS) near(toTarget(t.key)([0.5, 0.18, 0.05]).map(LOGS[t.log].decode) as Rgb, want[t.key], 2e-4, t.name);
});
test("grey stays grey, in every log and look", () => {
  for (const t of TARGETS) { const v = toTarget(t.key)([0.18, 0.18, 0.18]); near(v, [v[0], v[0], v[0]], 1e-9, t.name); assert.ok(Math.abs(v[0] - LOGS[t.log].encode(0.18)) < 1e-6); }
  const g = toView709([0.18, 0.18, 0.18]); near(g, [0.41, 0.41, 0.41], 0.002);
  const print = LOOKS.find((l) => l.key === "newsprint")!.change([0.7, 0.3, 0.2]); assert.equal(print[0], print[1]); assert.equal(print[1], print[2]);
});
test("the viewing picture: brighter light is always brighter, and nothing leaves 0 to 1", () => {
  let last = -1;
  for (let s = -8; s <= 7; s++) { const v = toView709([0.18 * 2 ** s, 0.18 * 2 ** s, 0.18 * 2 ** s])[1]; assert.ok(v > last && v < 1); last = v; }
  for (const l of LOOKS) {
    let before = -1;
    for (let i = 0; i <= 20; i++) { const v = l.change([i / 20, i / 20, i / 20]); assert.ok(v.every((x) => x >= 0 && x <= 1), l.name); assert.ok(v[1] >= before - 1e-9, `${l.name} turns back at ${i}`); before = v[1]; }
  }
});
test("saved files and looks are read back carefully", () => {
  const cubes = cubesOf([{ id: "a1", name: " Film ", made: "logc3" }, { id: "../x", name: "bad" }, { id: "b", name: "B", made: "nonsense" }, 4]);
  assert.deepEqual(cubes, [{ id: "a1", name: "Film", made: "logc3" }, { id: "b", name: "B", made: null }]);
  assert.deepEqual(lookOf({ kind: "cube", id: "a1" }, cubes), { kind: "cube", id: "a1", name: "Film", made: "logc3" });
  assert.deepEqual(lookOf({ kind: "cube", id: "gone" }, cubes), OFF); assert.deepEqual(lookOf({ kind: "own", key: "linen" }, []), { kind: "own", key: "linen" }); assert.deepEqual(lookOf(null, []), OFF);
});
test("the chart and the skin tones look nearly the same from either kind of camera picture", () => {
  for (const hex of [...CHART, ...SKIN]) {
    const log = toScene("appleLog")(signalOf("appleLog", hex)), plain = toScene("sRGB")(signalOf("sRGB", hex));
    near(log, plain, 2e-4, hex);
  }
});

test("a finished picture comes out of a log LUT as Apple Log does: its contrast isn't put on twice (C-185)", () => {
  for (const key of ["slog3-cine", "logc3"] as const) for (const x of [0.01, 0.03, 0.09, 0.18, 0.36, 0.72, 1.4]) {
    const into = toTarget(key), log = into([x, x, x])[1], shown = toView709([x, x, x])[1], back = into(toScene("sRGB")([shown, shown, shown]))[1];
    assert.ok(Math.abs(back - log) < 0.04, `${key} ${x}: ${log.toFixed(3)} and ${back.toFixed(3)}`);
  }
  let last = -1;
  for (let i = 0; i <= 200; i++) { const v = toScene("sRGB")([i / 200, i / 200, i / 200])[1]; assert.ok(Number.isFinite(v) && v >= last - 1e-12, `at ${i}`); last = v; }
  assert.ok(last > 8 && last < 13, `white: ${last}`);
});
