// Screenshot harness only: Sun Planner (C-168). A made-up neighborhood worked out here, no real place's map.
const HALF = 320, GRID = 33, LAT = 36.15, LNG = -95.99;
type P = [number, number];
const box = (x: number, y: number, w: number, d: number): P[] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
const rnd = (() => { let s = 7; return () => (s = (s * 16807) % 2147483647) / 2147483647; })();
function town() {
  const hill = (x: number, y: number) => 3 * Math.sin(x / 190) + 2 * Math.cos(y / 150), ground: number[] = [];
  for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) ground.push(Math.round(hill(-HALF + (i * 2 * HALF) / (GRID - 1), -HALF + (j * 2 * HALF) / (GRID - 1)) * 10));
  const roads = [-240, -80, 80, 240].flatMap((v, i) => [{ c: i === 1 ? "primary" : "residential", n: ["Elm Street", "Main Street", "Oak Street", "Cedar Street"][i], p: [[-HALF, v], [HALF, v]] }, { c: "residential", n: ["First Avenue", "Second Avenue", "Third Avenue", "Fourth Avenue"][i], p: [[v, -HALF], [v, HALF]] }]);
  const buildings: object[] = [], trees: number[][] = [];
  for (let a = -4; a < 4; a++) for (let b = -4; b < 4; b++) {
    const x = a * 80 + 14, y = b * 80 + 14; if (a % 2 === 0 && b === 0) continue;
    const w = 26 + rnd() * 24, d = 22 + rnd() * 26, z = hill(x + w / 2, y + d / 2), tall = b === -1 || b === 0 ? 10 + rnd() * 22 : 5 + rnd() * 3, p = box(x, y, w, d), top = z + tall, ridge = top + 2.6, m = y + d / 2;
    buildings.push({ b: z, s: tall, h: tall, p, n: a === 1 && b === -1 ? "Harbor Coffee" : undefined, f: tall > 9 ? [[p.map(([q, r]) => [q, r, top])]] : [[[[x, y, top], [x + w, y, top], [x + w, m, ridge], [x, m, ridge]]], [[[x, m, ridge], [x + w, m, ridge], [x + w, y + d, top], [x, y + d, top]]]] });
    for (let k = 0; k < 4; k++) { const tx = x + rnd() * 60 - 4, ty = y + 52 + rnd() * 8, h = 7 + rnd() * 7; trees.push([tx, ty, hill(tx, ty), h, h * 0.3, h * 0.38, 0.3]); }
  }
  return { map: { lat: LAT, lng: LNG, half: HALF, grid: GRID, ground, roads, land: [{ c: "park", n: "Harbor Park", p: box(14, 14, 52, 52) }] }, buildings, trees, source: { scan: "Sample scan", date: "2025-03-09", summer: false, new: 1, unknown: 0 } };
}
const zip = async (d: unknown) => new Response(new Blob([JSON.stringify(d)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
const day = new Date(Date.now() + 6 * 864e5).toISOString().slice(0, 10), shoot = { id: "s1", name: "Harbor Coffee Launch", date: day, call: "07:30", wrap: "17:00" };
const layers = { look: "streets", detailed: true, trees: true, seasons: true, path: true, beam: true, hold: true };
const view = (id: string, name: string, minute: number, on: typeof shoot | null) => ({ id, name, lat: LAT + 0.0002, lng: LNG + 0.0004, up: 0, about: "Harbor Coffee", middle: { lat: LAT, lng: LNG }, zone: "America/Chicago", date: day, minute, camera: { x: 36, y: 22, dist: 300, az: 320, tilt: 54 }, layers, shoot: on, by: "Heston", changedBy: "Heston", at: 1_766_400_000_000, mine: true });
let views = [view("sv1", "Patio at call time", 450, shoot), view("sv2", "Storefront, last light", 985, shoot), view("sv3", "Rooftop idea", 900, null)];

/** The crew's side of the site (add ?ascrew to the address). */
export function crewQuery(name: string) {
  if (name === "users:me") return { id: "u3", email: "gaffer@crew.example", name: "Sam Ortiz", allowed: false, role: "vendor" };
  if (name === "vendorPortal:businesses") return { name: "Sam Ortiz", email: "gaffer@crew.example", list: [{ businessId: "b1", name: "Wrangler Productions", accent: null, background: null, logoUrl: null }] };
  if (name === "vendorPortal:counts") return { offered: 0, toRead: 0, total: 0 };
  return undefined;
}
export function sunQuery(name: string, a: { shootId?: string }) {
  if (name === "shootPage:get") return { _id: "s1", project: { _id: "p1", name: shoot.name, label: shoot.name }, client: null, day: 1, days: 1, date: shoot.date, call: shoot.call, wrap: shoot.wrap, location: "412 Main St", parking: null, crew: [], prepare: [], confirmed: null, askConfirm: null, sheet: null, shotList: null, gear: null, releases: null, canGear: false, places: 1 };
  if (name === "sunPlanner:shoots") return [shoot, { ...shoot, id: "s2", name: "Bakery test shoot" }];
  if (name === "sunPlanner:shoot") return { ...shoot, location: "412 Main St", places: [{ id: "pl1", name: "Harbor Coffee patio", address: "412 Main St", lat: LAT + 0.0002, lng: LNG + 0.0004, main: true }] };
  return views.filter((v) => (name === "vendorSun:views" ? !!v.shoot : a.shootId === undefined || v.shoot?.id === a.shootId));
}
export function sunMutation(name: string, a: Record<string, unknown> & { id?: string; name?: string; shootId?: string | null }) {
  const on = a.shootId === undefined ? {} : { shoot: a.shootId ? { ...shoot, id: a.shootId } : null };
  if (name === "sunPlanner:deleteView") views = views.filter((v) => v.id !== a.id);
  else if (a.id) views = views.map((v) => (v.id === a.id ? { ...v, ...a, ...on } as typeof v : v));
  else { const id = `sv${Date.now()}`; views = [{ ...view(id, a.name ?? "", 0, null), ...a, ...on, id } as (typeof views)[number], ...views]; return { id }; }
  return { id: a.id };
}
export async function sunAction(name: string, a: { text?: string }) {
  if (name === "sunPlanner:find") return /\d/.test(a.text ?? "") ? { lat: LAT, lng: LNG } : null;
  const real = (globalThis as { __sunArea?: string }).__sunArea; // a script driving the harness can hand it another map
  return { zone: "America/Chicago", file: await zip(real ? await (await fetch(real)).json() : town()) };
}
