// The same file as the phone's, mobile/src/tools/cube.ts in wrangler-portal-apps (Dec 23): change both, and their tests.
// Reads .cube LUT files (Adobe's format, with DaVinci Resolve's additions) and works out what they do to a color, the
// same way the phone's graphics chip does. The camera engine only takes one kind of table, a 3D one, so a 1D LUT, or a
// 1D and a 3D in one file, is worked out into one here. Pure and tested (cube.test.ts, T2.1).

export type Rgb = [number, number, number];
/** A 3D table for the engine: size x size x size colors, red fastest, four numbers each (r, g, b, 1). */
export type Table = { size: number; min: Rgb; max: Rgb; data: Float32Array };
export type Lut = { title: string; one: { size: number; min: Rgb; max: Rgb; rows: Float32Array } | null; three: Table | null };

/** Said to the person as it is. */
export class LutError extends Error {}

const MAX_3D = 129, MAX_1D = 65536;

export function parseCube(text: string): Lut {
  let title = "", size1 = 0, size3 = 0, min: Rgb = [0, 0, 0], max: Rgb = [1, 1, 1], range1: [number, number] | null = null, range3: [number, number] | null = null;
  const rows: number[] = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const nums = (rest: string[], n: number, line: number) => {
    const v = rest.map(Number);
    if (rest.length !== n || !v.every(Number.isFinite)) throw new LutError(`This LUT can't be read: line ${line} isn't right.`);
    return v;
  };
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s || s[0] === "#") continue;
    const [key, ...rest] = s.split(/\s+/);
    if (/^[-+.\d]/.test(key)) {
      if (!size1 && !size3) throw new LutError("This LUT can't be read: it doesn't say its size.");
      const v = nums([key, ...rest], 3, i + 1);
      rows.push(v[0], v[1], v[2]);
      if (rows.length > 3 * (size1 + size3 ** 3)) throw new LutError("This LUT can't be read: it has more colors than it says.");
      continue;
    }
    switch (key) {
      case "TITLE": title = s.slice(5).trim().replace(/^"|"$/g, "").slice(0, 120); break;
      case "LUT_1D_SIZE": case "LUT_3D_SIZE": {
        const n = nums(rest, 1, i + 1)[0], one = key === "LUT_1D_SIZE";
        if (!Number.isInteger(n) || n < 2 || n > (one ? MAX_1D : MAX_3D)) throw new LutError(`This LUT's size (${rest[0]}) isn't one WP can use.`);
        if (one) size1 = n; else size3 = n;
        break;
      }
      case "DOMAIN_MIN": min = nums(rest, 3, i + 1) as Rgb; break;
      case "DOMAIN_MAX": max = nums(rest, 3, i + 1) as Rgb; break;
      case "LUT_1D_INPUT_RANGE": range1 = nums(rest, 2, i + 1) as [number, number]; break;
      case "LUT_3D_INPUT_RANGE": range3 = nums(rest, 2, i + 1) as [number, number]; break;
      default: break; // words other programs add are left alone, as the format asks
    }
  }
  if (!size1 && !size3) throw new LutError("This isn't a .cube LUT.");
  if (rows.length !== 3 * (size1 + size3 ** 3)) throw new LutError("This LUT is cut short: some of its colors are missing.");
  const span = (r: [number, number] | null): { min: Rgb; max: Rgb } => {
    const d = r ? { min: [r[0], r[0], r[0]] as Rgb, max: [r[1], r[1], r[1]] as Rgb } : { min, max };
    if (d.min.some((v, k) => !(v < d.max[k]))) throw new LutError("This LUT can't be read: its range is empty.");
    return d;
  };
  let three: Table | null = null;
  if (size3) {
    const n = size3 ** 3, data = new Float32Array(n * 4);
    for (let k = 0; k < n; k++) { for (let c = 0; c < 3; c++) data[k * 4 + c] = rows[3 * (size1 + k) + c]; data[k * 4 + 3] = 1; }
    three = { size: size3, ...span(range3), data };
  }
  return { title, one: size1 ? { size: size1, ...span(range1), rows: Float32Array.from(rows.slice(0, 3 * size1)) } : null, three };
}

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** A color through a 3D table, blended from the eight colors around it (what the graphics chip does). */
export function sampleTable(t: Table, rgb: Rgb): Rgb {
  const n = t.size, lo = [0, 0, 0], f = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const p = clamp((rgb[c] - t.min[c]) / (t.max[c] - t.min[c]), 0, 1) * (n - 1);
    lo[c] = Math.min(n - 2, Math.floor(p)); f[c] = p - lo[c];
  }
  const out: Rgb = [0, 0, 0];
  for (let k = 0; k < 8; k++) {
    const r = k & 1, g = (k >> 1) & 1, b = k >> 2;
    const w = (r ? f[0] : 1 - f[0]) * (g ? f[1] : 1 - f[1]) * (b ? f[2] : 1 - f[2]);
    if (w === 0) continue;
    const at = 4 * (lo[0] + r + n * (lo[1] + g + n * (lo[2] + b)));
    for (let c = 0; c < 3; c++) out[c] += w * t.data[at + c];
  }
  return out;
}

/** A color through the whole file: its 1D part, then its 3D part. */
export function applyLut(l: Lut, rgb: Rgb): Rgb {
  let v = rgb;
  if (l.one) {
    const { size, min, max, rows } = l.one;
    v = rgb.map((x, c) => {
      const p = clamp((x - min[c]) / (max[c] - min[c]), 0, 1) * (size - 1), i = Math.min(size - 2, Math.floor(p));
      return rows[3 * i + c] * (1 - (p - i)) + rows[3 * (i + 1) + c] * (p - i);
    }) as Rgb;
  }
  return l.three ? sampleTable(l.three, v) : v;
}

/** Works any color change out into a 3D table for the engine. */
export function bake(size: number, change: (rgb: Rgb) => Rgb, min: Rgb = [0, 0, 0], max: Rgb = [1, 1, 1]): Table {
  const data = new Float32Array(size ** 3 * 4), at = (i: number, c: number) => min[c] + ((max[c] - min[c]) * i) / (size - 1);
  let k = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const v = change([at(r, 0), at(g, 1), at(b, 2)]);
    data[k++] = v[0]; data[k++] = v[1]; data[k++] = v[2]; data[k++] = 1;
  }
  return { size, min, max, data };
}

/** The table the engine shows for a file: its own when it is a plain 3D LUT, else worked out at 65 a side. */
export function tableOf(l: Lut): Table {
  if (l.three && !l.one) return l.three;
  return bake(65, (rgb) => applyLut(l, rgb), l.one?.min, l.one?.max);
}
