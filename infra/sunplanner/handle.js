// What the Sun Planner's area Worker does with a request, apart from Cloudflare's own container class (worker.js), so it
// can be tested. Areas are made once, kept in R2 and shared: they are public map data and say nothing about who looked.
const VERSION = "v2"; // a new number makes every area again
const DATA = "data/index.zip";
const YEAR = 365 * 86_400_000;

/** The middle of the shared area for a spot. The same rule as snap() in area.py. */
export function snap(lat, lng) {
  const even = (v) => { const f = Math.floor(v), d = v - f; return d === 0.5 ? f + (f % 2 ? 1 : 0) : Math.round(v); }; // as Python rounds
  const wide = 0.002 / Math.max(0.2, Math.cos((even(lat) * Math.PI) / 180)), six = (v) => Number(v.toFixed(6)) + 0;
  return [six(even(lat / 0.002) * 0.002), six(even(lng / wide) * wide)];
}

const same = async (a, b) => { // takes as long for a near miss as for a far one
  const h = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), [x, y] = [await h(a), await h(b)];
  return x.reduce((n, v, i) => n | (v ^ y[i]), 0) === 0;
};
const say = (status, error) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
const area = (body) => new Response(body, { headers: { "content-type": "application/gzip", "cache-control": "private, max-age=86400" } });

/** `build(name, path, body)` runs the area builder and gives its answer. */
export async function handle(request, env, build) {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.pathname !== "/area") return say(404, "Nothing here.");
  const secret = env.KEY?.trim(); // a pasted key can carry the line end it was copied with, and a header never does
  if (!secret || !(await same(request.headers.get("authorization") ?? "", `Bearer ${secret}`))) return say(401, "Not allowed.");
  const q = (k) => (url.searchParams.get(k)?.trim() ? Number(url.searchParams.get(k)) : NaN), lat = q("lat"), lng = q("lng");
  if (!(Math.abs(lat) <= 84 && Math.abs(lng) <= 180)) return say(400, "That isn't a place.");
  const [a, b] = snap(lat, lng), name = `${a}_${b}`, key = `areas/${VERSION}/${name}.json.gz`, kept = await env.STORE.get(key);
  // New buildings and newer scans turn up over time, so an area is made again after a year. If that fails, the old one stays.
  if (kept && Date.now() - kept.uploaded.getTime() < YEAR) return area(kept.body);
  const data = await env.STORE.get(DATA) ?? (await refresh(env, build), await env.STORE.get(DATA));
  const made = data && await build(name, `/area?lat=${a}&lng=${b}`, await data.arrayBuffer()).catch(() => null);
  if (!made?.ok) return kept ? area(kept.body) : say(502, "This area couldn't be made. Try again in a minute.");
  const body = await made.arrayBuffer();
  await env.STORE.put(key, body);
  return area(body);
}

/** Once a week: Overture keeps only its last two monthly releases, so the index has to follow. */
export async function refresh(env, build) {
  const made = await build("data", "/data", null);
  if (!made.ok) throw new Error(`The map index wasn't made: ${made.status}`);
  await env.STORE.put(DATA, await made.arrayBuffer());
}

const BUILDERS = 5; // at most this many containers at once, so a rush can't run up a bill

/** Which builder makes this area. Always the same one, so two people opening a new place together share one build. */
export function builderFor(name) {
  if (name === "data") return "data";
  let n = 0;
  for (const c of name) n = (n * 31 + c.charCodeAt(0)) % 1_000_003;
  return `builder-${n % BUILDERS}`;
}

/** One container: awake only while it has something to make, because Cloudflare charges for every second. */
export class Builder {
  #making = new Map();
  constructor(container, wait = (ms) => new Promise((r) => setTimeout(r, ms))) { this.container = container; this.wait = wait; }

  make(path, body) {
    let made = this.#making.get(path);
    if (!made) {
      made = this.#run(path, body).finally(async () => {
        this.#making.delete(path);
        if (!this.#making.size) await this.container.destroy().catch(() => {});
      });
      this.#making.set(path, made);
    }
    return made;
  }

  async #run(path, body) {
    const port = await this.#ready();
    const r = await port.fetch(`http://builder${path}`, { method: "POST", body: body ?? "" });
    return [r.status, await r.arrayBuffer()];
  }

  async #ready() {
    for (let tries = 0; tries < 120; tries++) { // a minute: a first start has to fetch the image
      if (!this.container.running) this.container.start({ image: this.container.images.base, instance: "standard-4", enableInternet: true });
      const port = this.container.getTcpPort(8080);
      if (await port.fetch("http://builder/").then((r) => r.ok, () => false)) return port;
      await this.wait(500);
    }
    throw new Error("The area builder didn't start.");
  }
}
