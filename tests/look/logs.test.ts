// The phone's own tests of this file, unchanged: a recipe has to mean the same on both (C-166).
import { test } from "vitest";
import assert from "node:assert/strict";
import { LOGS, type LogKey } from "../../src/lib/look/logs";

// What the makers print for an 18% grey card, in percent of the signal's code range (10-bit code over 1023).
const GREY: Record<LogKey, number> = { apple: 48.8, slog3: 41.1, logc3: 39.1, logc4: 27.8, vlog: 42.3, clog2: 39.8, clog3: 34.3, film5: 38.4, log3g10: 33.3, flog: 45.9, flog2: 39.1, nlog: 36.4, dlog: 39.9 };

// The same curves in the independent "Colour" library for Python (0.4.x), at these amounts of light.
const LIGHT = [0, 0.005, 0.02, 0.18, 0.5, 0.9, 2, 6];
const COLOUR: Record<LogKey, number[]> = {
  apple: [0.150476, 0.178334, 0.259323, 0.488272, 0.61022, 0.681687, 0.779467, 0.914594],
  slog3: [0.092864, 0.125974, 0.205643, 0.410557, 0.520172, 0.584453, 0.672426, 0.794019],
  logc3: [0.092809, 0.119647, 0.19105, 0.391007, 0.497216, 0.559432, 0.644542, 0.762146],
  logc4: [0.092864, 0.107889, 0.142327, 0.278396, 0.365294, 0.417959, 0.491003, 0.592816],
  vlog: [0.125, 0.153, 0.225872, 0.423311, 0.527319, 0.588167, 0.671366, 0.786293],
  clog3: [0.125122, 0.136097, 0.168247, 0.343389, 0.47851, 0.564474, 0.686252, 0.858353],
  clog2: [0.092864, 0.134233, 0.205746, 0.398255, 0.501639, 0.562304, 0.645349, 0.760147],
  film5: [0.092466, 0.133884, 0.211045, 0.383562, 0.470709, 0.521384, 0.590506, 0.685848],
  log3g10: [0.091551, 0.117456, 0.169174, 0.333333, 0.427493, 0.483361, 0.560175, 0.666654],
  flog2: [0.092864, 0.130853, 0.199218, 0.391007, 0.495604, 0.557132, 0.64144, 0.758056],
  flog: [0.092864, 0.131428, 0.209132, 0.459318, 0.603726, 0.689503, 0.807495, 0.971101],
  nlog: [0.124373, 0.14746, 0.191785, 0.363668, 0.503449, 0.589634, 0.706718, 0.867804],
  dlog: [0.0929, 0.123025, 0.195837, 0.398765, 0.508489, 0.572944, 0.661215, 0.78327],
};
const keys = Object.keys(LOGS) as LogKey[];

test("18% grey lands where each maker says", () => {
  for (const k of keys) assert.ok(Math.abs(LOGS[k].encode(0.18) * 100 - GREY[k]) <= 0.06, `${LOGS[k].name}: ${LOGS[k].encode(0.18) * 100}`);
});

test("every curve matches the independent library from black to well over white", () => {
  for (const k of keys) LIGHT.forEach((x, i) => assert.ok(Math.abs(LOGS[k].encode(x) - COLOUR[k][i]) < 2e-5, `${LOGS[k].name} at ${x}: ${LOGS[k].encode(x)} against ${COLOUR[k][i]}`));
});

test("there and back gives the same light, and brighter is always higher", () => {
  for (const k of keys) {
    let last = -Infinity;
    for (let i = 0; i <= 400; i++) {
      const x = -0.004 + 0.02 * i ** 1.2 / 10, y = LOGS[k].encode(x);
      assert.ok(Math.abs(LOGS[k].decode(y) - x) < 1e-3 * Math.max(0.1, Math.abs(x)), `${LOGS[k].name} at ${x}: back to ${LOGS[k].decode(y)}`);
      assert.ok(y > last - 1e-6, `${LOGS[k].name} falls at ${x}`); last = y;
    }
  }
});
