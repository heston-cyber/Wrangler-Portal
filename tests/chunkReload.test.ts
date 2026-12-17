// H4 (Dec 16): a tab left open across a deploy reloads once when a script file is gone, never in a loop.
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { installChunkReload, reloadingForNewBuild, shouldReload } from "../src/lib/chunkReload";

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

describe("reload once on a missing script file", () => {
  test("first failure reloads; a second within 10 minutes does not; after 10 minutes it may again", () => {
    const s = mem(), t = 1_000_000_000_000;
    expect(shouldReload(s, t)).toBe(true);
    expect(shouldReload(s, t + 5_000)).toBe(false);
    expect(shouldReload(s, t + 9 * 60_000)).toBe(false);
    expect(shouldReload(s, t + 11 * 60_000)).toBe(true);
  });
  test("blocked storage never reloads (no way to guard against a loop)", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(shouldReload(broken, Date.now())).toBe(false);
  });
  test("the event handler reloads and stops Vite's error the first time, then lets the error through", () => {
    let handler: ((e: Event) => void) | null = null, reloads = 0;
    const store = mem();
    const win = { addEventListener: (n: string, h: (e: Event) => void) => { if (n === "vite:preloadError") handler = h; }, sessionStorage: store, location: { reload: () => { reloads++; } } } as unknown as Window;
    expect(reloadingForNewBuild()).toBe(false);
    installChunkReload(win);
    const fire = () => { let prevented = false; handler!({ preventDefault: () => { prevented = true; } } as Event); return prevented; };
    expect(fire()).toBe(true);
    expect(reloads).toBe(1);
    expect(reloadingForNewBuild()).toBe(true); // Sentry PORTAL-WEB-2: reports from the moment before the reload are dropped
    expect(readFileSync("src/lib/sentry.ts", "utf8")).toMatch(/beforeSend: \(event\) => \(reloadingForNewBuild\(\) \? null/);
    expect(fire()).toBe(false);
    expect(reloads).toBe(1);
  });
  test("main.tsx installs it", () => {
    expect(readFileSync("src/main.tsx", "utf8")).toMatch(/installChunkReload\(\);/);
  });
});
