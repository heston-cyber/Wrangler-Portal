// C-166: draws a picture through a recipe with the graphics chip, exactly as the phone's Viewfinder does: the same steps in
// the same order as the shader in the phone app's PreviewRenderer.swift, less what only a live camera needs (turning,
// mirroring, two lenses, stand-ins). The colors come from the tables recipe.ts works out. `shade` in recipe.ts is the same
// arithmetic again, for the color chart; the three are changed together.
import type { Table } from "./cube";
import { bendAmount, cast, slopes, type Fx } from "./recipe";

const VERTEX = `#version 300 es
in vec2 at; out vec2 corner;
void main() { corner = at; gl_Position = vec4(at.x * 2. - 1., 1. - at.y * 2., 0., 1.); }`;

const FRAGMENT = `#version 300 es
precision highp float; precision highp sampler3D;
in vec2 corner; out vec4 color;
uniform sampler2D picture; uniform sampler3D table, plain;
uniform vec3 lutMin, lutMax, tint; uniform float lutSize, baseSize, blend, gain, curved;
uniform float y[5], m[5];
uniform vec2 halves; uniform vec4 lens; uniform vec4 grain;

vec3 to_light(vec3 v) { vec3 up = max(v, 0.); return mix(pow((up + .055) / 1.055, vec3(2.4)), v / 12.92, lessThanEqual(v, vec3(.04045))); }
vec3 to_signal(vec3 x) { vec3 up = max(x, 0.); return mix(1.055 * pow(up, vec3(1. / 2.4)) - .055, x * 12.92, lessThanEqual(x, vec3(.0031308))); }
// Points of a table sit in the middle of its cells, so the ends are half a cell in.
vec3 look_up(sampler3D t, vec3 v, float n) { return texture(t, (clamp(v, 0., 1.) * (n - 1.) + .5) / n).rgb; }
float curve_at(float x) {
  float p = clamp(x, 0., 1.) * 4.; int i = min(3, int(p)); float t = p - float(i), b = t * t, a = b * t;
  return clamp((2. * a - 3. * b + 1.) * y[i] + (a - 2. * b + t) * m[i] * .25 + (3. * b - 2. * a) * y[i + 1] + (a - b) * m[i + 1] * .25, 0., 1.);
}
float speck(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float cloud(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(speck(i), speck(i + vec2(1, 0)), f.x), mix(speck(i + vec2(0, 1)), speck(i + vec2(1, 1)), f.x), f.y);
}
void main() {
  // From the middle of the frame, its edges at 1; and with its corners at 1, which is what a lens goes by.
  vec2 f = (corner - .5) * 2., q = f * halves, from = corner;
  if (lens.x != 0.) from = f * ((1. + lens.x * dot(q, q)) / lens.y) * .5 + .5;
  if (any(lessThan(from, vec2(0))) || any(greaterThan(from, vec2(1)))) { color = vec4(0, 0, 0, 1); return; }
  vec3 rgb = texture(picture, from).rgb;
  if (gain != 1.) rgb = to_signal(to_light(rgb) * gain);
  if (lutSize > 0.) {
    vec3 all = look_up(table, (rgb - lutMin) / (lutMax - lutMin), lutSize);
    rgb = blend < 1. ? mix(baseSize > 0. ? look_up(plain, rgb, baseSize) : rgb, all, blend) : all;
  }
  rgb = clamp(rgb * tint, 0., 1.);
  if (curved > 0.) rgb = vec3(curve_at(rgb.r), curve_at(rgb.g), curve_at(rgb.b));
  if (lens.z > 0.) rgb *= 1. - lens.z * smoothstep(lens.w, 1.05, length(q));
  if (grain.x > 0.) {
    // Measured by the frame, so a small copy has the same grain as the whole picture. Strongest in the middle tones.
    vec2 g = f * .5 * vec2(halves.x / halves.y, 1) * grain.y + vec2(speck(vec2(grain.w, 3)), speck(vec2(7, grain.w))) * 311.;
    float w = mix(cloud(g), cloud(g * 2.7 + 9.) * .6 + speck(floor(g * 3.)) * .4, grain.z) - .5, l = dot(rgb, vec3(.3, .6, .1));
    rgb += w * grain.x * (.35 + 2.6 * l * (1. - l));
  }
  color = vec4(clamp(rgb, 0., 1.), 1);
}`;

export type Made = { main: Table | null; base: Table | null };
export type Drawer = {
  /** The picture to draw. */
  picture: (p: TexImageSource) => void;
  /** Draws it `w` by `h` pixels. `made` keeps its table on the chip until another one comes. */
  draw: (w: number, h: number, made: Made, fx: Fx, ev: number) => void;
  end: () => void;
};

/** null: this browser can't (no WebGL 2, or the chip was taken away). */
export function drawer(canvas: HTMLCanvasElement): Drawer | null {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  const shader = (type: number, code: string) => { const s = gl.createShader(type); if (s) { gl.shaderSource(s, code); gl.compileShader(s); } return s; };
  const program = gl.createProgram(), v = shader(gl.VERTEX_SHADER, VERTEX), fr = shader(gl.FRAGMENT_SHADER, FRAGMENT);
  if (!program || !v || !fr) return null;
  gl.attachShader(program, v); gl.attachShader(program, fr); gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.error("The look shader didn't build", gl.getShaderInfoLog(fr), gl.getProgramInfoLog(program)); return null; }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  const at = gl.getAttribLocation(program, "at");
  gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
  const u = (n: string) => gl.getUniformLocation(program, n), side = (t: number, flat: boolean) => { for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, ...(flat ? [] : [gl.TEXTURE_WRAP_R])]) gl.texParameteri(t, k, gl.CLAMP_TO_EDGE); gl.texParameteri(t, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(t, gl.TEXTURE_MIN_FILTER, gl.LINEAR); };
  const image = gl.createTexture(), tables = [gl.createTexture(), gl.createTexture()], held: Array<Table | null | undefined> = [undefined, undefined];
  gl.uniform1i(u("picture"), 0); gl.uniform1i(u("table"), 1); gl.uniform1i(u("plain"), 2);
  const put = (i: 0 | 1, t: Table | null) => {
    if (held[i] === t) return;
    held[i] = t;
    gl.activeTexture(gl.TEXTURE1 + i); gl.bindTexture(gl.TEXTURE_3D, tables[i]!);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    // Half floats, as on the phone: 32-bit ones can't be blended between points on every chip.
    if (t) gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, t.size, t.size, t.size, 0, gl.RGBA, gl.FLOAT, t.data);
    else gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, 1, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(4));
    side(gl.TEXTURE_3D, false);
  };
  let tall = false;
  return {
    picture(p) {
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, image);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, p);
      side(gl.TEXTURE_2D, true); tall = true;
    },
    draw(w, h, made, fx, ev) {
      if (!tall || gl.isContextLost()) return;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      gl.viewport(0, 0, w, h);
      put(0, made.main); put(1, made.base);
      const corner = Math.hypot(w, h), half = [w / corner, h / corner] as const, edge = Math.max(...half), k = bendAmount(fx.bend);
      // As `bent` in recipe.ts with the whole picture as the frame: no corner is taken from beyond it.
      const by = k > 0 ? Math.min(1 + k, Math.max(1 + k * edge * edge, 1 + k)) : 1 + k * edge * edge, y = fx.curve ?? [0, 0.25, 0.5, 0.75, 1];
      gl.uniform1f(u("lutSize"), made.main?.size ?? 0); gl.uniform1f(u("baseSize"), made.base?.size ?? 0);
      gl.uniform3fv(u("lutMin"), made.main?.min ?? [0, 0, 0]); gl.uniform3fv(u("lutMax"), made.main?.max ?? [1, 1, 1]);
      gl.uniform1f(u("blend"), fx.mix); gl.uniform1f(u("gain"), 2 ** ev); gl.uniform3fv(u("tint"), cast(fx.warm, fx.tint));
      gl.uniform1f(u("curved"), fx.curve ? 1 : 0); gl.uniform1fv(u("y"), y); gl.uniform1fv(u("m"), slopes(y));
      gl.uniform2f(u("halves"), half[0], half[1]);
      gl.uniform4f(u("lens"), k, by, fx.vignette * 0.92, 0.9 - 0.85 * fx.feather);
      gl.uniform4f(u("grain"), fx.grain * 0.55, 420 / (0.7 + fx.size * 3.1), fx.rough, 1);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    end() { gl.getExtension("WEBGL_lose_context")?.loseContext(); },
  };
}
