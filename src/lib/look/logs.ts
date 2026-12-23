// The same file as the phone's, mobile/src/tools/logs.ts in wrangler-portal-apps (Dec 23): change both, and their tests.
// The camera makers' published log curves, for the Viewfinder: Apple Log in, and out to the log a LUT was built for.
// Each takes scene light (0.18 is an 18% grey card, 1 is a perfect white) to the signal, 0 to 1 over the full code range,
// and back. Curves only: the color spaces that go with them come with the Viewfinder (PT5). Tested against the makers'
// figures for 18% grey and an independent color library's values (logs.test.ts, T2.1).

export type LogCurve = { name: string; encode: (x: number) => number; decode: (y: number) => number };
const log10 = Math.log10, log2 = Math.log2;

/** A curve that is a straight line below `cut` and logarithmic above it (most of them). */
function lined(name: string, cut: number, line: { m: number; b: number }, up: (x: number) => number, down: (y: number) => number): LogCurve {
  const at = line.m * cut + line.b;
  return { name, encode: (x) => (x < cut ? line.m * x + line.b : up(x)), decode: (y) => (y < at ? (y - line.b) / line.m : down(y)) };
}

const apple = ((): LogCurve => {
  const R0 = -0.05641088, Rt = 0.01, c = 47.28711236, b = 0.00964052, g = 0.08550479, d = 0.69336945, Pt = c * (Rt - R0) ** 2;
  return {
    name: "Apple Log",
    encode: (x) => (x >= Rt ? g * log2(x + b) + d : x >= R0 ? c * (x - R0) ** 2 : 0),
    decode: (y) => (y >= Pt ? 2 ** ((y - d) / g) - b : y >= 0 ? Math.sqrt(y / c) + R0 : R0),
  };
})();

const slog3 = lined("S-Log3", 0.01125, { m: (171.2102946929 - 95) / 0.01125 / 1023, b: 95 / 1023 },
  (x) => (420 + log10((x + 0.01) / 0.19) * 261.5) / 1023, (y) => 10 ** ((y * 1023 - 420) / 261.5) * 0.19 - 0.01);

/** ARRI LogC3 at EI 800, what LUTs are made for. */
const logc3 = lined("LogC3", 0.010591, { m: 5.367655, b: 0.092809 },
  (x) => 0.24719 * log10(5.555556 * x + 0.052272) + 0.385537, (y) => (10 ** ((y - 0.385537) / 0.24719) - 0.052272) / 5.555556);

const logc4 = ((): LogCurve => {
  const a = (2 ** 18 - 16) / 117.45, b = (1023 - 95) / 1023, c = 95 / 1023;
  const s = (7 * Math.LN2 * 2 ** (7 - (14 * c) / b)) / (a * b), t = (2 ** (14 * (-c / b) + 6) - 64) / a;
  return lined("LogC4", t, { m: 1 / s, b: -t / s }, (x) => ((log2(a * x + 64) - 6) / 14) * b + c, (y) => (2 ** (14 * ((y - c) / b) + 6) - 64) / a);
})();

const vlog = lined("V-Log", 0.01, { m: 5.6, b: 0.125 }, (x) => 0.241514 * log10(x + 0.00873) + 0.598206, (y) => 10 ** ((y - 0.598206) / 0.241514) - 0.00873);

/** Canon's curves mirror below black and count light with white at 0.9. */
const clog3 = ((): LogCurve => {
  const m = 0.36726845, k = 14.98325, cut = 0.014, lo = 1.9754798 * -cut + 0.12512219, hi = 1.9754798 * cut + 0.12512219;
  return {
    name: "Canon Log 3",
    encode: (x) => { const v = x / 0.9; return v < -cut ? -m * log10(1 - v * k) + 0.12783901 : v <= cut ? 1.9754798 * v + 0.12512219 : m * log10(v * k + 1) + 0.12240537; },
    decode: (y) => 0.9 * (y < lo ? (1 - 10 ** ((0.12783901 - y) / m)) / k : y <= hi ? (y - 0.12512219) / 1.9754798 : (10 ** ((y - 0.12240537) / m) - 1) / k),
  };
})();
const clog2 = ((): LogCurve => {
  const m = 0.24136077, k = 87.09937546, b = 0.092864125;
  return {
    name: "Canon Log 2",
    encode: (x) => { const v = x / 0.9; return v < 0 ? b - m * log10(1 - v * k) : m * log10(v * k + 1) + b; },
    decode: (y) => 0.9 * (y < b ? (1 - 10 ** ((b - y) / m)) / k : (10 ** ((y - b) / m) - 1) / k),
  };
})();

const film5 = lined("Blackmagic Film Gen 5", 0.005, { m: 8.283605932402494, b: 0.09246575342465753 },
  (x) => 0.08692876065491224 * Math.log(x + 0.005494072432257808) + 0.5300133392291939, (y) => Math.exp((y - 0.5300133392291939) / 0.08692876065491224) - 0.005494072432257808);

const log3g10 = lined("Log3G10", -0.01, { m: 15.1927, b: 0.151927 }, (x) => 0.224282 * log10((x + 0.01) * 155.975327 + 1), (y) => (10 ** (y / 0.224282) - 1) / 155.975327 - 0.01);

const flog2 = lined("F-Log2", 0.000889, { m: 8.799461, b: 0.092864 }, (x) => 0.245281 * log10(5.555556 * x + 0.064829) + 0.384316, (y) => (10 ** ((y - 0.384316) / 0.245281) - 0.064829) / 5.555556);
const flog = lined("F-Log", 0.00089, { m: 8.735631, b: 0.092864 }, (x) => 0.344676 * log10(0.555556 * x + 0.009468) + 0.790453, (y) => (10 ** ((y - 0.790453) / 0.344676) - 0.009468) / 0.555556);

const nlog: LogCurve = {
  name: "N-Log",
  encode: (x) => (x < 0.328 ? 650 * Math.cbrt(x + 0.0075) : 150 * Math.log(x) + 619) / 1023,
  decode: (y) => (y * 1023 < 452 ? ((y * 1023) / 650) ** 3 - 0.0075 : Math.exp((y * 1023 - 619) / 150)),
};

const dlog = lined("D-Log", 0.0078, { m: 6.025, b: 0.0929 }, (x) => 0.256663 * log10(0.9892 * x + 0.0108) + 0.584555, (y) => (10 ** ((y - 0.584555) / 0.256663) - 0.0108) / 0.9892);

export const LOGS = { apple, slog3, logc3, logc4, vlog, clog2, clog3, film5, log3g10, flog, flog2, nlog, dlog } as const;
export type LogKey = keyof typeof LOGS;
