// @vitest-environment jsdom
// C-168: Sun Planner's page, beside the server's (sunPlanner.test.ts): where it's in the menu and who opens it, a saved view
// opening as it was saved, one map at a time, the shoot's card, and an aerial photo that never says where the pin is.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const asked: unknown[][] = []; let views: unknown;
vi.mock("convex/react", () => ({ useQuery: (_: unknown, a: unknown) => { asked.push([a]); return views; }, useMutation: () => async () => undefined, useAction: () => async () => undefined }));
const opened = vi.hoisted(() => ({ openArea: vi.fn(), kept: null as unknown }));
vi.mock("../src/modules/sunplanner/area", () => ({ openArea: opened.openArea, keep: (a: unknown) => a, keptArea: () => opened.kept, aboutArea: () => "" }));
import { PERMS, type Perms } from "../convex/lib/perms";
import { canOpen, pathNeeds } from "../src/lib/teamAccess";
import { readPlace } from "../src/modules/sunplanner/engine/place";
import type { Area } from "../src/modules/sunplanner/area";
import { photosOf, photoUrl } from "../src/modules/sunplanner/photo";
import { startOf, useOpening, type View } from "../src/modules/sunplanner/opening";
import { ShootSun } from "../src/modules/sunplanner/ShootSun";
import { clockAt } from "../src/modules/sunplanner/words";
import { ownerItems, subIcon } from "../src/shell/Shell";

const only = (...on: string[]) => Object.fromEntries(PERMS.map((p) => [p, on.includes(p)])) as Perms;
const areaAt = (lat: number, lng: number) => ({ w: readPlace({ lat, lng, half: 400, grid: 2, ground: [0, 0, 0, 0], land: [], roads: [] }, [], []) }) as unknown as Area;
const VIEW = { id: "v1", name: "Porch", lat: 35.4681, lng: -97.517, up: 3, about: undefined, middle: { lat: 35.4676, lng: -97.5164 }, zone: "America/Chicago", date: "2030-01-02", minute: 990, camera: { x: 12, y: -40, dist: 310, az: 215, tilt: 42 }, layers: { look: "outdoor", detailed: true, trees: false, seasons: false, path: true, beam: false, hold: true } } as unknown as View;

let box: HTMLDivElement, root: Root;
beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; box = document.body.appendChild(document.createElement("div")); root = createRoot(box); asked.length = 0; opened.kept = null; opened.openArea.mockReset(); });
afterEach(() => { act(() => root.unmount()); box.remove(); });
const show = (x: ReactNode) => act(async () => root.render(x));

describe("Sun Planner's page", () => {
  it("is in the menu under Production tools, for those who have Shoots", () => {
    const tools = ownerItems().main.find((i) => i.label === "Production tools")!;
    expect(tools.layerHas!("/production/sun")).toBe(true);
    expect(tools.layer!.filter((x) => x.match("/production/sun")).map((x) => x.label)).toEqual(["Sun Planner"]);
    expect(subIcon("/production/sun")).toBe("cloud-sun");
    expect(pathNeeds("/production/sun")).toEqual(["shoots"]);
    expect(canOpen("/production/sun", only("shoots"), true, "producer")).toBe(true);
    expect(canOpen("/production/sun", only("production", "projects"), true, "producer")).toBe(false);
    expect(canOpen("/production/sun", only("shoots", "review"), true, "editor")).toBe(false);
  });

  it("opens a view on its own map just as it was saved, and on a neighbor map at the same spot", () => {
    const at = startOf(VIEW, areaAt(VIEW.middle.lat, VIEW.middle.lng));
    expect(at.camera!.x).toBeCloseTo(12, 6); expect(at.camera!.y).toBeCloseTo(-40, 6);
    expect(at).toMatchObject({ spot: { lat: VIEW.lat, lng: VIEW.lng, up: 3, about: "" }, date: "2030-01-02", minute: 990, camera: { dist: 310, az: 215, tilt: 42 }, layers: VIEW.layers });
    expect(startOf(VIEW, areaAt(VIEW.middle.lat - 0.001, VIEW.middle.lng)).camera!.y).toBeCloseTo(-40 + 111.2, 0); // that map's middle is 111 m south
  });

  it("the newest ask wins, a failed one can be tried again, and a map that's here isn't asked for", async () => {
    let o!: ReturnType<typeof useOpening<string>>; const Probe = () => { o = useOpening<string>(); return null; };
    await show(<Probe />);
    const p = { lat: 35, lng: -97 }, start = () => ({ spot: p }), wait: Array<(v: unknown) => void> = [], file = { zone: "UTC", file: new ArrayBuffer(0) };
    opened.openArea.mockImplementation(async () => ({ map: true }));
    await act(async () => { const slow = o.open(p, false, () => new Promise((ok) => { wait.push(ok as never); }), start, "first"); await o.open(p, false, async () => file, start, "second"); wait[0]!(file); expect(await slow).toBe(false); });
    expect(o.now!.on).toBe("second"); expect(o.busy).toBe(false);
    let n = 0; const ask = vi.fn(async () => { if (!n++) throw new Error("It isn't answering."); return file; });
    await act(async () => { expect(await o.open(p, false, ask, start, "third")).toBe(false); });
    expect(o.error!.text).toMatch(/isn't answering/); expect(o.now!.on).toBe("second"); // what was open stays
    await act(async () => { o.error!.again(); });
    expect(o.now!.on).toBe("third"); expect(o.error).toBeNull();
    opened.kept = { map: true }; ask.mockClear();
    await act(async () => { expect(await o.open(p, false, ask, start, "kept")).toBe(true); });
    expect(ask).not.toHaveBeenCalled(); expect(o.now!.on).toBe("kept");
  });

  it("the shoot's card asks for that shoot only, lists its views, and opens the planner on the shoot", async () => {
    views = []; await show(<ShootSun shootId="s1" />);
    expect(asked.at(-1)).toEqual([{ shootId: "s1" }]); expect(box.textContent).toContain("opens for its booked crew too");
    expect([...box.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/production/sun?shoot=s1"]);
    views = [VIEW]; await show(<ShootSun key="2" shootId="s1" />);
    expect(box.textContent).toContain("Porch"); expect(box.textContent).toContain("Jan 2, 2030, 4:30 PM"); expect(box.textContent).not.toContain("booked crew too");
    expect(box.querySelector("a")!.getAttribute("href")).toBe("/production/sun?view=v1");
    expect(box.innerHTML).not.toMatch(/35\.46|97\.51/); // no address on the page's links says where it is
  });

  it("asks for an aerial photo of the map's square, never the pin's spot", () => {
    const u = new URL(photoUrl({ lat: 35.4676, lng: -97.5164, half: 400 })), [w, s, e, n] = u.searchParams.get("bbox")!.split(",").map(Number);
    expect(u.origin).toBe("https://imagery.nationalmap.gov");
    expect((w! + e!) / 2).toBeCloseTo(-97.5164, 5); expect((s! + n!) / 2).toBeCloseTo(35.4676, 5); expect((n! - s!) * 111_195).toBeCloseTo(800, 0);
    expect((e! - w!) * 111_320 * Math.cos((35.4676 * Math.PI) / 180)).toBeCloseTo(800, 0);
  });

  it("shows the quick photo first, the sharp one over it, and says it failed only when neither came", async () => {
    const w = { lat: 35.4676, lng: -97.5164, half: 400 }, quick = photoUrl(w, "quick");
    expect(new URL(quick).origin).toBe("https://basemap.nationalmap.gov"); expect(new URL(quick).search).toBe(new URL(photoUrl(w)).search);
    const wait: Record<string, (r: Response | Error) => void> = {}, sent: RequestInit[] = [];
    vi.stubGlobal("fetch", (u: string, o: RequestInit) => new Promise((ok, no) => { sent.push(o); wait[u === quick ? "quick" : "sharp"] = (r) => (r instanceof Error ? no(r) : ok(r)); }));
    vi.stubGlobal("createImageBitmap", async (b: Blob) => b.text());
    const pic = (t: string) => new Response(t, { headers: { "content-type": "image/jpeg" } }), json = () => new Response("{}", { headers: { "content-type": "application/json" } });
    const run = async (steps: Array<["quick" | "sharp", Response | Error]>, stopAfter = 9) => {
      const got: unknown[] = [], stop = new AbortController(), all = photosOf(w, stop.signal, (p) => got.push(p));
      for (const [i, [k, r]] of steps.entries()) { if (i === stopAfter) stop.abort(); wait[k]!(r); await new Promise((f) => setTimeout(f, 5)); }
      await all; return got;
    };
    try {
      expect(await run([["quick", pic("q")], ["sharp", pic("s")]])).toEqual(["q", "s"]);
      expect(await run([["sharp", pic("s")], ["quick", pic("q")]])).toEqual(["s"]); // never back to the softer one
      expect(await run([["quick", pic("q")], ["sharp", new Error("timed out")]])).toEqual(["q"]);
      expect(await run([["quick", json()], ["sharp", pic("s")]])).toEqual(["s"]);
      expect(await run([["quick", json()], ["sharp", new Error("timed out")]])).toEqual(["failed"]);
      expect(await run([["quick", pic("q")], ["sharp", pic("s")]], 1)).toEqual(["q"]); // another ground was picked, or the page was left
      expect(sent.every((o) => o.credentials === "omit" && o.referrerPolicy === "no-referrer")).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });

  it("says a time the way WP does", () => expect(["07:05", "00:30", "12:00", "23:59", 0, 750, 989.6].map(clockAt)).toEqual(["7:05 AM", "12:30 AM", "12:00 PM", "11:59 PM", "12:00 AM", "12:30 PM", "4:29 PM"]));
});
