// The 3D map itself, drawn with three.js. It draws only when something changes, so a phone stays cool. Everything it
// needs comes in through its methods; it never fetches anything and knows nothing about the page round it.
import * as T from "three";
import { sunAt, sunDay, type SunAt } from "../sun";
import { between, keepIn, LENS, pan, twoFingers, twoOf, type Cam, type Two } from "./camera";
import { leafOn } from "./crown";
import { edgeColor, paintGround, type Look } from "./ground";
import { wayTo, type Spot } from "./light";
import { groundAt, type Place } from "./place";
import { solidOf, type Solid } from "./solid";

export type Shown = { look: Look; detailed: boolean; trees: boolean; seasons: boolean; path: boolean; beam: boolean; /** The sun's path stays on the spot instead of the middle of the screen. */ hold: boolean };
export type Free = { /** Pixels the page's own panels cover on the left and at the bottom. */ left: number; bottom: number; top: number };
export type Hooks = {
  free: () => Free;
  onPick: (spot: Spot, name: string) => void;
  /** After each drawing: the view, and where the letters and the sun's label go on the screen (null: not to be seen). */
  onDraw: (cam: Cam, labels: Record<"N" | "E" | "S" | "W" | "sun", [number, number] | null>) => void;
};
export type Labels = Parameters<Hooks["onDraw"]>[1];
type Rgb = [number, number, number];
const RAD = Math.PI / 180, mix = (a: number, b: number, k: number) => a + (b - a) * k, clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const HOUSES: Rgb[] = [[0.5, 0.33, 0.24], [0.42, 0.3, 0.24], [0.56, 0.39, 0.28], [0.36, 0.29, 0.26]], TOWN: Rgb[] = [[0.62, 0.58, 0.52], [0.52, 0.49, 0.46], [0.68, 0.62, 0.54], [0.56, 0.5, 0.44]], WALL: Rgb = [0.92, 0.88, 0.82];
const v3 = (p: { x: number; y: number; z: number }) => new T.Vector3(p.x, p.y, p.z);
const dayOfYear = (date: string) => Math.round((Date.parse(date) - Date.parse(`${date.slice(0, 4)}-01-01`)) / 86_400_000) + 1;

// ---------- shapes every tree shares
/** The same number for the same input, so the trees look alike on every visit. */
const odd = (a: number, b = 0) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };
/** Half a ball with an uneven skin: the crown's dome (1) or its bowl (-1). The two meet at the edge. */
function halfCrown(side: 1 | -1) {
  const g = new T.SphereGeometry(1, 9, 3, 0, Math.PI * 2, 0, Math.PI / 2), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), s = 0.88 + odd(Math.round(x * 50), Math.round(z * 50)) * 0.2; p.setXYZ(i, x * s, y * s * side, z * s); }
  if (side < 0) { const ix = g.index!; for (let i = 0; i < ix.count; i += 3) { const a = ix.getX(i); ix.setX(i, ix.getX(i + 1)); ix.setX(i + 1, a); } }
  g.computeVertexNormals(); return g;
}
function branches() { // in a ball of radius 1 round the crown's middle, all from its foot
  const pos: number[] = [], up = new T.Vector3(0, 1, 0), stick = (a: T.Vector3, b: T.Vector3, w: number, e: number) => {
    const d = b.clone().sub(a).normalize(), s = new T.Vector3().crossVectors(d, Math.abs(d.y) > 0.9 ? new T.Vector3(1, 0, 0) : up).normalize(), t = new T.Vector3().crossVectors(d, s);
    const ring = (o: T.Vector3, r: number) => [0, 1, 2].map((i) => o.clone().addScaledVector(s, Math.cos(i * 2.094) * r).addScaledVector(t, Math.sin(i * 2.094) * r)), A = ring(a, w), B = ring(b, e);
    for (let i = 0; i < 3; i++) { const j = (i + 1) % 3; for (const v of [A[i], A[j], B[j], A[i], B[j], B[i]]) pos.push(v.x, v.y, v.z); }
  };
  for (let i = 0; i < 9; i++) {
    const a = i * 0.7 + odd(i, 1) * 0.5, out = 0.3 + odd(i, 2) * 0.6, from = new T.Vector3(0, -1 + odd(i, 3) * 0.5, 0), tip = new T.Vector3(Math.cos(a) * out, 0.15 + (1 - out) * 0.75 + odd(i, 4) * 0.15, Math.sin(a) * out);
    stick(from, tip, 0.05, 0.018);
    for (let k = 0; k < 4; k++) { const at = from.clone().lerp(tip, 0.35 + k * 0.17), b = a + (k % 2 ? 1 : -1) * (0.6 + odd(i, 5 + k) * 0.6); stick(at, at.clone().add(new T.Vector3(Math.cos(b) * 0.4, 0.12 + odd(i, 9 + k) * 0.3, Math.sin(b) * 0.4)), 0.026, 0.011); }
  }
  return new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(pos, 3));
}

export class SunMap {
  cam: Cam = { x: 0, y: 0, dist: 270, az: 0, tilt: 54 };
  spot: Spot | null = null;
  sun: SunAt = { az: 180, high: 30, true: 30 };
  shown: Shown = { look: "streets", detailed: true, trees: true, seasons: true, path: true, beam: true, hold: true };
  place: Place | null = null;
  /** The roofs from the scan, and the plain blocks. The sun test reads the one on show. */
  solids: { real: Solid; plain: Solid } | null = null;

  private gl: T.WebGLRenderer; private scene = new T.Scene(); private eye = new T.PerspectiveCamera(LENS, 1, 1, 9000);
  private sky = new T.HemisphereLight(0xffffff, 0xcfc4b2, 1.4); private lamp = new T.DirectionalLight(0xffffff, 2);
  private parts: { land: T.Group; ground: T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>; apron: T.Mesh<T.CircleGeometry, T.MeshBasicMaterial>; real: T.Group; plain: T.Group; trees: T.Group; dome: T.InstancedMesh; bowl: T.InstancedMesh; twig: T.InstancedMesh; trunk: T.InstancedMesh } | null = null;
  private dial = new T.Group(); private rings: Record<"today" | "june" | "dec" | "ray" | "ball", T.Mesh>; private pin = new T.Group();
  private photo: CanvasImageSource | null = null; private busy = false; private gone = false; private dressed = ""; private covered = ""; private doy = 1; private back: [string, string] = ["#fff", "#fff"];
  private flight: { to: Cam } | null = null; private stopHands: () => void; private still = matchMedia("(prefers-reduced-motion: reduce)"); private coarse = matchMedia("(pointer: coarse)").matches; private watch: ResizeObserver;

  constructor(private canvas: HTMLCanvasElement, private hooks: Hooks) {
    const gl = (this.gl = new T.WebGLRenderer({ canvas, antialias: true, alpha: true }));
    gl.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); gl.shadowMap.enabled = true; gl.shadowMap.type = T.PCFSoftShadowMap; gl.shadowMap.autoUpdate = false;
    this.scene.fog = new T.Fog(0xdfe6ea, 900, 4200); this.lamp.castShadow = true; this.lamp.shadow.mapSize.setScalar(Math.min(gl.capabilities.maxTextureSize, this.coarse ? 3072 : 4096));
    this.rings = this.makeDial(); this.makePin(); this.scene.add(this.sky, this.lamp, this.lamp.target, this.dial, this.pin);
    this.stopHands = this.hands(); this.watch = new ResizeObserver(() => this.draw()); this.watch.observe(canvas);
  }

  /** Lets go of the graphics memory. The map can't be used after. */
  dispose() { this.gone = true; this.stopHands(); this.watch.disconnect(); this.clear(); this.gl.dispose(); }

  /** The aerial photo of the place's whole square, once it's here. Until then its ground is drawn as streets. */
  setPhoto(photo: CanvasImageSource | null) { this.photo = photo; if (this.shown.look === "aerial") this.repaint(); }

  setPlace(w: Place, view: Cam, photo: CanvasImageSource | null = null) {
    this.clear(); this.place = w; this.photo = photo; this.cam = { ...view }; this.flight = null; this.dressed = this.covered = "";
    const solids = (this.solids = { real: solidOf(w.buildings, true), plain: solidOf(w.buildings, false) });
    const ground = new T.PlaneGeometry(2 * w.half, 2 * w.half, w.grid - 1, w.grid - 1).rotateX(-Math.PI / 2), p = ground.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, groundAt(w, p.getX(i), -p.getZ(i)));
    const land = new T.Group(), top = new T.Mesh(ground, new T.MeshBasicMaterial({ polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 })), shade = new T.Mesh(ground, new T.ShadowMaterial({ color: 0x141c3c, opacity: 0.55 }));
    shade.receiveShadow = true;
    const apron = new T.Mesh(new T.CircleGeometry(6000, 48).rotateX(-Math.PI / 2), new T.MeshBasicMaterial()); apron.position.y = w.ground.reduce((a, b) => Math.min(a, b), Infinity) / 10 - 1.5;
    land.add(apron, top, shade);
    const colors = w.half > 500 ? TOWN : HOUSES, real = this.solidMesh(solids.real, colors), plain = this.solidMesh(solids.plain, colors);
    const n = Math.max(1, w.trees.length), leaf = () => new T.MeshLambertMaterial({ flatShading: true }), bark = (side: T.Side = T.FrontSide) => new T.MeshLambertMaterial({ color: 0x7a6858, flatShading: true, side });
    const dome = new T.InstancedMesh(halfCrown(1), leaf(), n), bowl = new T.InstancedMesh(halfCrown(-1), leaf(), n), twig = new T.InstancedMesh(branches(), bark(T.DoubleSide), n), trunk = new T.InstancedMesh(new T.CylinderGeometry(0.7, 1, 1, 5).translate(0, 0.5, 0), bark(), n), trees = new T.Group();
    for (const m of [dome, bowl, twig, trunk]) { m.castShadow = true; m.receiveShadow = m !== twig; m.frustumCulled = false; m.count = 0; trees.add(m); }
    this.parts = { land, ground: top, apron, real, plain, trees, dome, bowl, twig, trunk };
    this.scene.add(land, real, plain, trees); this.repaint();
  }

  /** The day: the leaves and the sun's path across the sky, with the longest and shortest day's beside it. */
  setDay(date: string, tz: string) {
    if (!this.place) return;
    this.doy = dayOfYear(date); const y = date.slice(0, 4);
    this.dress(); this.arc(this.rings.today, date, tz, 0.009); this.arc(this.rings.june, `${y}-06-21`, tz, 0.004); this.arc(this.rings.dec, `${y}-12-21`, tz, 0.004); this.draw();
  }
  setMoment(ms: number) { if (this.place) { this.sun = sunAt(this.place, ms); this.gl.shadowMap.needsUpdate = true; this.draw(); } }
  show(next: Partial<Shown>) {
    const was = this.shown; this.shown = { ...was, ...next };
    if (this.shown.look !== was.look) this.repaint();
    this.dress(); this.gl.shadowMap.needsUpdate = true; this.draw();
  }
  setSpot(spot: Spot | null) { this.spot = spot; this.draw(); }
  get solid(): Solid | null { return this.solids ? this.solids[this.shown.detailed ? "real" : "plain"] : null; }
  get dayNumber() { return this.doy; }

  /** Glides to a view. A second call keeps what the first was still doing. */
  fly(next: Partial<Cam>, ms = 280) {
    const from = { ...this.cam }, to = { ...(this.flight?.to ?? this.cam), ...next }, me = { to }, t0 = performance.now();
    if (this.still.matches) { this.cam = to; this.flight = null; this.draw(); return; }
    const go = (t: number) => { if (this.flight !== me || this.gone) return; const k = clamp((t - t0) / ms, 0, 1); this.cam = between(from, to, k); this.draw(); if (k < 1) requestAnimationFrame(go); else this.flight = null; };
    this.flight = me; requestAnimationFrame(go);
  }
  draw() { if (!this.busy && !this.gone) { this.busy = true; requestAnimationFrame(() => { this.busy = false; if (!this.gone) this.frame(); }); } }

  /** The view as it is now, drawn once at another size with nothing of the page over it. `take` gets the canvas while its
   *  picture is there (a browser clears it after the task), the sky's two colors, and where the compass letters go. */
  picture(W: number, H: number, take: (canvas: HTMLCanvasElement, sky: [string, string], labels: Labels) => void): boolean {
    if (this.gone || !this.parts) return false;
    const was = this.gl.getPixelRatio();
    this.gl.setPixelRatio(1);
    try { const labels = this.frame([W, H]); if (!labels) return false; take(this.canvas, this.back, labels); return true; }
    finally { this.gl.setPixelRatio(was); this.frame(); }
  }

  // ---------- making the parts
  private clear() {
    if (!this.parts) return;
    for (const g of [this.parts.land, this.parts.real, this.parts.plain, this.parts.trees]) {
      this.scene.remove(g);
      g.traverse((o) => { if (o instanceof T.Mesh || o instanceof T.LineSegments) { o.geometry.dispose(); (o.material as T.MeshBasicMaterial).map?.dispose(); (o.material as T.Material).dispose(); } if (o instanceof T.InstancedMesh) o.dispose(); });
    }
    this.parts = null;
  }
  private solidMesh(s: Solid, colors: Rgb[]) {
    const col = new Float32Array(s.tris.length); let k = 0;
    for (let i = 0; i < s.tris.length; i += 9) { while (i >= s.at[k + 1]) k++; const c = s.roof[i / 9] ? colors[k % 4] : WALL; for (let j = 0; j < 9; j++) col[i + j] = c[j % 3]; }
    const g = new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(s.tris, 3)).setAttribute("color", new T.Float32BufferAttribute(col, 3)); g.computeVertexNormals();
    const m = new T.Mesh(g, new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide })); m.castShadow = m.receiveShadow = true;
    const box = new T.Group(); box.add(m, new T.LineSegments(new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(s.lines, 3)), new T.LineBasicMaterial({ color: 0x5b5248, transparent: true, opacity: 0.35 })));
    return box;
  }
  private repaint() {
    const p = this.parts, w = this.place; if (!p || !w) return;
    p.ground.material.map?.dispose(); const t = new T.CanvasTexture(paintGround(w, this.shown.look, Math.min(this.gl.capabilities.maxTextureSize, this.coarse ? 3072 : 4096), this.photo));
    t.colorSpace = T.SRGBColorSpace; t.anisotropy = this.gl.capabilities.getMaxAnisotropy(); p.ground.material.map = t; p.ground.material.needsUpdate = true; this.draw();
  }
  /** Leaves or bare branches on every tree, for the day. */
  private dress() {
    const p = this.parts, w = this.place; if (!p || !w) return;
    const key = `${this.shown.seasons}:${this.doy}`; if (key === this.dressed) return; this.dressed = key;
    const M = new T.Matrix4(), q = new T.Quaternion(), Y = new T.Vector3(0, 1, 0), c = new T.Color(); let a = 0, b = 0;
    w.trees.forEach((t, i) => {
      const L = leafOn(t, this.doy, w.lat, this.shown.seasons), thick = 0.09 + t.r * 0.045, mid = (t.top + t.under) / 2, half = (t.top - t.under) / 2;
      q.setFromAxisAngle(Y, i * 1.7);
      p.trunk.setMatrixAt(i, M.compose(new T.Vector3(t.x, t.z - 0.2, -t.y), q, new T.Vector3(thick, (L.leaf ? t.edge : t.under + half * 0.4) + 0.2, thick)));
      if (!L.leaf) { p.twig.setMatrixAt(b++, M.compose(new T.Vector3(t.x, t.z + mid, -t.y), q, new T.Vector3(t.r, half, t.r))); return; }
      if (L.tint === 0) c.setRGB(0.22, 0.34, 0.22); else if (L.tint >= 2) c.setHSL(mix(0.2, 0.07, L.tint - 2), 0.5, 0.42); else c.setHSL(0.25 + (i % 7) * 0.006, L.tint === 1.5 ? 0.42 : 0.3, 0.34 + (i % 5) * 0.012);
      const at = new T.Vector3(t.x, t.z + t.edge, -t.y);
      p.dome.setMatrixAt(a, M.compose(at, q, new T.Vector3(t.r, t.top - t.edge, t.r))); p.bowl.setMatrixAt(a, M.compose(at, q, new T.Vector3(t.r, t.edge - t.under, t.r)));
      p.dome.setColorAt(a, c); p.bowl.setColorAt(a++, c);
    });
    p.dome.count = p.bowl.count = a; p.twig.count = b; p.trunk.count = w.trees.length;
    for (const m of [p.dome, p.bowl, p.twig, p.trunk]) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
    this.gl.shadowMap.needsUpdate = true;
  }
  private makeDial() {
    const top = { transparent: true, depthTest: false, fog: false }, tick: number[] = [];
    for (let a = 0; a < 360; a += 15) { const r = a % 90 ? 0.955 : 0.9; tick.push(Math.sin(a * RAD) * r, 0, -Math.cos(a * RAD) * r, Math.sin(a * RAD), 0, -Math.cos(a * RAD)); }
    this.dial.add(new T.Mesh(new T.RingGeometry(0.985, 1, 96).rotateX(-Math.PI / 2), new T.MeshBasicMaterial({ ...top, color: 0xffffff, opacity: 0.85, side: T.DoubleSide })), new T.LineSegments(new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(tick, 3)), new T.LineBasicMaterial({ ...top, color: 0xffffff, opacity: 0.85 })));
    const line = (color: number, opacity: number, g: T.BufferGeometry = new T.BufferGeometry()) => { const m = new T.Mesh(g, new T.MeshBasicMaterial({ ...top, color, opacity })); this.dial.add(m); return m; };
    // The beam is one straight tube turned to the sun, so nothing is made again while the time slides.
    const out = { june: line(0xffffff, 0.45), dec: line(0xffffff, 0.45), today: line(0xffd400, 1), ray: line(0xffd400, 0.8, new T.CylinderGeometry(0.008, 0.008, 0.93, 6).translate(0, 0.465, 0)), ball: line(0xffd400, 1, new T.SphereGeometry(0.075, 24, 16)) };
    this.dial.traverse((o) => { o.renderOrder = 10; }); return out;
  }
  private makePin() {
    const red = new T.MeshBasicMaterial({ color: 0xe10600, depthTest: false, fog: false });
    this.pin.add(new T.Mesh(new T.ConeGeometry(0.55, 1.5, 20).rotateX(Math.PI).translate(0, 0.75, 0), red), new T.Mesh(new T.SphereGeometry(0.62, 20, 14).translate(0, 1.75, 0), red));
    this.pin.children.forEach((o) => { o.renderOrder = 11; });
  }
  private arc(m: T.Mesh, date: string, tz: string, thick: number) {
    const w = this.place!, d = sunDay(w, date, tz), from = d.sunrise ?? (d.kind === "up" ? d.from : null), to = d.sunset ?? (d.kind === "up" ? d.to : null), pts: T.Vector3[] = [];
    if (from !== null && to !== null && to > from) for (let i = 0; i <= 48; i++) pts.push(v3(wayTo(sunAt(w, mix(from, to, i / 48)))));
    m.geometry.dispose(); m.geometry = pts.length ? new T.TubeGeometry(new T.CatmullRomCurve3(pts), 64, thick, 6) : new T.BufferGeometry();
  }

  // ---------- drawing
  private frame(as?: [number, number]): Labels | null {
    const w = this.place, p = this.parts; if (!w || !p) return null;
    const { gl, scene, eye, lamp, sun, shown } = this, [W, H] = as ?? [this.canvas.clientWidth, this.canvas.clientHeight]; if (!W || !H) return null;
    const size = gl.getSize(new T.Vector2()); if (size.x !== W || size.y !== H) gl.setSize(W, H, false);
    const cam = (this.cam = keepIn(this.cam, w.half)), g = groundAt(w, cam.x, cam.y), t = cam.tilt * RAD, a = cam.az * RAD, free = as ? { left: 0, bottom: 0, top: 0 } : this.hooks.free();
    eye.aspect = W / H; eye.near = Math.max(0.5, cam.dist / 60); eye.far = cam.dist + 7000; eye.setViewOffset(W, H, -free.left / 2, (free.bottom - free.top) / 2, W, H);
    eye.position.set(cam.x - Math.sin(a) * Math.sin(t) * cam.dist, g + Math.cos(t) * cam.dist, -(cam.y - Math.cos(a) * Math.sin(t) * cam.dist));
    eye.up.set(Math.sin(a), 0.0001 + Math.sin(t), -Math.cos(a)).normalize(); eye.lookAt(cam.x, g, -cam.y); eye.updateMatrixWorld();
    const h = sun.high, up = h > 0, sky = this.color(h, up);
    const fog = scene.fog as T.Fog; fog.near = cam.dist * 2 + 500; fog.far = cam.dist * 4 + 2600; fog.color.setRGB(sky[0], sky[1], sky[2], T.SRGBColorSpace);
    // The shadow picture covers what is on screen and no more, so shadows stay sharp up close.
    const R = Math.min(w.half * 1.45, cam.dist * (1.1 + cam.tilt / 70) + 30), ahead = R * 0.3 * (cam.tilt / 80), mid = new T.Vector3(cam.x + Math.sin(a) * ahead, g, -(cam.y + Math.cos(a) * ahead)), key = `${R.toFixed()}:${mid.x.toFixed()}:${mid.z.toFixed()}`;
    if (key !== this.covered) { this.covered = key; gl.shadowMap.needsUpdate = true; }
    lamp.target.position.copy(mid); lamp.position.copy(mid).addScaledVector(v3(wayTo({ az: sun.az, high: Math.max(h, 0.3) })), 2600);
    const c = lamp.shadow.camera; c.left = c.bottom = -R; c.right = c.top = R; c.near = 100; c.far = 5200; c.updateProjectionMatrix(); lamp.shadow.normalBias = ((2 * R) / lamp.shadow.mapSize.x) * 1.3; lamp.shadow.bias = -0.00012;
    p.real.visible = shown.detailed; p.plain.visible = !shown.detailed; p.trees.visible = shown.trees;
    // The sun's path, always about as big on screen.
    const on: Spot = this.spot && shown.hold ? this.spot : [cam.x, cam.y, g], r = cam.dist * (W >= 860 ? 0.2 : 0.13), way = v3(wayTo(sun)), d = this.rings;
    this.dial.visible = shown.path || shown.beam; this.dial.position.set(on[0], on[2] + 0.5, -on[1]); this.dial.scale.setScalar(r); this.dial.children.forEach((o) => { o.visible = shown.path; });
    d.ball.visible = shown.path && h > -1; d.ball.position.copy(way); d.ray.visible = shown.beam && up; d.ray.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), way);
    this.pin.visible = !!this.spot; if (this.spot) { this.pin.position.set(this.spot[0], this.spot[2], -this.spot[1]); this.pin.scale.setScalar(cam.dist * 0.011); }
    gl.render(scene, eye);
    const put = (x: number, y: number, z: number): [number, number] | null => { const s = new T.Vector3(x, y, z).multiplyScalar(r).add(this.dial.position).project(eye); return shown.path && s.z < 1 ? [((s.x + 1) / 2) * W, ((1 - s.y) / 2) * H] : null; };
    const labels: Labels = { N: put(0, 0, -1.12), E: put(1.12, 0, 0), S: put(0, 0, 1.12), W: put(-1.12, 0, 0), sun: put(way.x, way.y + 0.2, way.z) };
    if (!as) this.hooks.onDraw(cam, labels);
    return labels;
  }
  /** The light of the hour: warm and low near the horizon, white at noon, blue after sunset. Returns the horizon's color. */
  private color(h: number, up: boolean): Rgb {
    const { lamp, sky } = this, p = this.parts!, warm = clamp(1 - h / 18, 0, 1), dark = clamp(-h / 6, 0, 1), css = (c: Rgb) => `rgb(${c.map((v) => Math.round(v * 255)).join()})`;
    lamp.visible = up; lamp.color.setRGB(1, mix(0.98, 0.66, warm), mix(0.93, 0.36, warm)); lamp.intensity = up ? mix(2.9, 4.2, warm) * clamp(h / 1.2, 0.25, 1) : 0;
    sky.intensity = up ? mix(1.9, 1.5, warm) : mix(1.1, 0.55, dark); sky.color.setRGB(mix(1, 0.62, Math.max(warm * 0.5, dark)), mix(1, 0.7, Math.max(warm * 0.45, dark)), 1);
    const tint = p.ground.material.color; if (up) tint.setRGB(1, mix(1, 0.93, warm), mix(1, 0.8, warm)); else tint.setRGB(mix(0.5, 0.28, dark), mix(0.55, 0.33, dark), mix(0.74, 0.5, dark));
    p.apron.material.color.set(edgeColor(this.shown.look)).multiply(tint);
    const hi: Rgb = up ? [mix(0.55, 0.62, warm), mix(0.72, 0.66, warm), mix(0.88, 0.76, warm)] : [mix(0.2, 0.06, dark), mix(0.26, 0.09, dark), mix(0.46, 0.22, dark)], lo: Rgb = up ? [mix(0.9, 1, warm), mix(0.92, 0.8, warm), mix(0.92, 0.6, warm)] : [mix(0.75, 0.2, dark), mix(0.55, 0.25, dark), mix(0.55, 0.42, dark)];
    this.back = [css(hi), css(lo)]; this.canvas.style.background = `linear-gradient(${this.back[0]},${this.back[1]} 55%)`; return lo;
  }

  // ---------- fingers, mouse and keys
  private hands(): () => void {
    const m = this.canvas, P = new Map<number, { x: number; y: number; turn: boolean }>(), off = new AbortController(), on = <K extends keyof HTMLElementEventMap>(k: K, f: (e: HTMLElementEventMap[K]) => void, passive = true) => m.addEventListener(k, f, { signal: off.signal, passive });
    let moved = 0, last: Two | null = null, both = false;
    const two = () => { const [a, b] = [...P.values()]; return twoOf(a, b); }, tall = () => m.clientHeight || 1;
    on("contextmenu", (e) => e.preventDefault(), false);
    on("pointerdown", (e) => { this.flight = null; try { m.setPointerCapture(e.pointerId); } catch { /* the finger is already up */ } P.set(e.pointerId, { x: e.clientX, y: e.clientY, turn: e.button === 2 || e.ctrlKey || e.shiftKey }); if (P.size === 1) moved = 0; last = P.size === 2 ? two() : null; });
    on("pointermove", (e) => {
      const p = P.get(e.pointerId); if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
      if (P.size === 1) { if (p.turn) this.cam = { ...this.cam, az: this.cam.az - dx * 0.35, tilt: this.cam.tilt - dy * 0.3 }; else if (moved > 5) this.cam = pan(this.cam, dx, dy, tall()); }
      // Each finger reports on its own, so two are read together, once a frame.
      else if (P.size === 2 && !both) { both = true; requestAnimationFrame(() => { both = false; if (P.size !== 2) return; const n = two(); if (last) this.cam = twoFingers(this.cam, last, n, tall()); last = n; this.draw(); }); }
      this.draw();
    });
    const up = (e: PointerEvent) => { const p = P.get(e.pointerId); P.delete(e.pointerId); last = null; if (p && e.type === "pointerup" && moved < 6 && !P.size && !p.turn) this.pick(e.clientX, e.clientY); };
    on("pointerup", up); on("pointercancel", up);
    on("wheel", (e) => { e.preventDefault(); this.flight = null; this.cam = { ...this.cam, dist: this.cam.dist * Math.exp(clamp(e.deltaY, -120, 120) * (e.ctrlKey ? 0.01 : 0.0022)) }; this.draw(); }, false);
    on("keydown", (e) => {
      const c = this.cam, step = (dx: number, dy: number) => pan(c, dx * 40, dy * 40, tall()), K: Record<string, () => Cam> = { ArrowLeft: () => step(1, 0), ArrowRight: () => step(-1, 0), ArrowUp: () => step(0, 1), ArrowDown: () => step(0, -1), "+": () => ({ ...c, dist: c.dist * 0.85 }), "=": () => ({ ...c, dist: c.dist * 0.85 }), "-": () => ({ ...c, dist: c.dist * 1.18 }), q: () => ({ ...c, az: c.az - 8 }), e: () => ({ ...c, az: c.az + 8 }) };
      if (K[e.key] && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); this.cam = K[e.key](); this.draw(); }
    }, false);
    return () => off.abort();
  }
  private pick(px: number, py: number) {
    const w = this.place, p = this.parts, s = this.solid; if (!w || !p || !s) return;
    const box = this.canvas.getBoundingClientRect(), ray = new T.Raycaster(); ray.setFromCamera(new T.Vector2(((px - box.left) / box.width) * 2 - 1, 1 - ((py - box.top) / box.height) * 2), this.eye);
    const solid = (this.shown.detailed ? p.real : p.plain).children[0], hit = ray.intersectObjects([solid, p.ground], false)[0]; if (!hit) return;
    const { x, y, z } = hit.point; if (hit.object !== solid) return this.hooks.onPick([x, -z, y], "This spot");
    const i = hit.faceIndex ?? 0; let k = 0; while (i * 9 >= s.at[k + 1]) k++;
    const b = w.buildings[k];
    if (s.roof[i]) return this.hooks.onPick([x, -z, y], b?.n ? `On ${b.n}` : b?.new ? "On a building newer than the scan" : "On this roof");
    // A tap on a wall means the ground in front of it.
    const n = hit.face!.normal, out = n.dot(ray.ray.direction) > 0 ? -1 : 1, sx = x + n.x * out, sy = -(z + n.z * out); this.hooks.onPick([sx, sy, groundAt(w, sx, sy)], b?.n ? `By ${b.n}` : "By this wall");
  }
}
