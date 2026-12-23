// Sun Planner's area service (infra/sunplanner): who may ask, what is kept, and what happens when the builder fails.
import { beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain JS Worker
import { handle, refresh, snap } from "../infra/sunplanner/handle.js";

class Store {
  kept = new Map<string, { at: number; body: ArrayBuffer }>();
  async get(k: string) { const v = this.kept.get(k); return v ? { uploaded: new Date(v.at), body: v.body, arrayBuffer: async () => v.body } : null; }
  async put(k: string, body: ArrayBuffer) { this.kept.set(k, { at: Date.now(), body }); }
}
const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer, KEY = "test-key";
let store: Store, env: { STORE: Store; KEY?: string }, build: ReturnType<typeof vi.fn>;
const ask = (path = "/area?lat=35.4676&lng=-97.5164", key: string | null = `Bearer ${KEY}`, method = "GET") => handle(new Request(`https://areas.test${path}`, { method, headers: key ? { authorization: key } : {} }), env, build) as Promise<Response>;

beforeEach(() => {
  store = new Store(); env = { STORE: store, KEY };
  build = vi.fn(async (_: string, path: string) => new Response(path === "/data" ? "index" : `made ${path}`));
});

describe("who may ask", () => {
  it("turns away everyone without the key, and everyone when no key is set", async () => {
    for (const k of [null, "", KEY, "Bearer ", "Bearer test-kez", `Bearer ${KEY} `.repeat(2)]) expect((await ask(undefined, k)).status).toBe(401);
    env.KEY = undefined;
    for (const k of [null, "Bearer undefined", "Bearer "]) expect((await ask(undefined, k)).status).toBe(401);
    expect(build).not.toHaveBeenCalled();
  });
  it("only answers for real places", async () => {
    for (const q of ["", "?lat=35", "?lat=&lng=", "?lat=abc&lng=1", "?lat=85&lng=1", "?lat=1&lng=181", "?lat=NaN&lng=NaN", "?lat=Infinity&lng=0"]) expect((await ask(`/area${q}`)).status).toBe(400);
    expect((await ask("/data")).status).toBe(404); expect((await ask(undefined, undefined, "POST")).status).toBe(404); expect(build).not.toHaveBeenCalled();
  });
});

describe("making and keeping areas", () => {
  it("makes the index once and the area once; neighbors share it", async () => {
    expect(await (await ask()).text()).toMatch(/^made \/area\?lat=35\.468&lng=-97\.51/);
    expect(build.mock.calls.map((c) => c[1].split("?")[0])).toEqual(["/data", "/area"]);
    expect((await ask("/area?lat=35.4679&lng=-97.5163")).status).toBe(200); expect(build).toHaveBeenCalledTimes(2);
  });
  it("makes an old area again, and keeps the old one if that fails", async () => {
    await ask(); const key = [...store.kept.keys()].find((k) => k.startsWith("areas/"))!, old = { at: Date.now() - 400 * 86_400_000, body: bytes("old") };
    store.kept.set(key, old); build.mockImplementationOnce(async () => new Response("no", { status: 500 }));
    expect(await (await ask()).text()).toBe("old"); expect(await (await ask()).text()).toMatch(/^made/);
  });
  it("says so and keeps nothing when a new area can't be made", async () => {
    await store.put("data/index.zip", bytes("index")); build.mockImplementation(async () => { throw new Error("asleep"); });
    expect((await ask()).status).toBe(502); expect([...store.kept.keys()]).toEqual(["data/index.zip"]);
  });
  it("leaves the last good index when a new one fails", async () => {
    await store.put("data/index.zip", bytes("good")); build.mockImplementation(async () => new Response("no", { status: 500 }));
    await expect(refresh(env, build)).rejects.toThrow("500"); expect(new TextDecoder().decode(store.kept.get("data/index.zip")!.body)).toBe("good");
  });
});

it("finds the same middle as the builder's own rule", () => {
  // From snap() in area.py.
  const same: Array<[number, number, number, number]> = [[35.4676, -97.5164, 35.468, -97.515474], [61.2176, -149.8997, 61.218, -149.898016], [-33.8591, 151.2093, -33.86, 151.20907], [0.001, 0.0, 0.0, 0.0], [-0.0004, 179.9999, 0.0, 180.0], [83.9, -12.3, 83.9, -12.3], [44.5, -93.2, 44.5, -93.199347], [-44.34392, -142.86023, -44.344, -142.861552], [-17.46222, -124.20998, -17.462, -124.209358], [-72.82546, -35.42723, -72.826, -35.427505], [70.21645, 108.16285, 70.216, 108.16322], [44.54732, -100.10586, 44.548, -100.106521], [6.16224, -80.39425, 6.162, -80.394409], [-54.99236, -141.77401, -54.992, -141.773607], [-47.98073, 153.89123, -47.98, 153.892228], [55.25857, 110.39484, 55.258, 110.395051], [50.47524, -110.36318, 50.476, -110.363048], [-31.94521, 45.71122, -31.946, 45.71203], [38.95831, 127.67341, 38.958, 127.672284], [63.84853, -148.78143, 63.848, -148.782602]];
  for (const [lat, lng, a, b] of same) expect(snap(lat, lng)).toEqual([a, b]);
});
