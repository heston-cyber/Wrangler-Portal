// H4 (Dec 16): a tab left open across a deploy reloads once when a script file is gone, never in a loop.
// Dec 17 (Sentry PORTAL-WEB-2): the page never gets an undefined module; nothing throws while it reloads; when the guard
// says no, the error reaches the error page and Sentry unchanged.
import { afterEach, describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { chunkSafe, installChunkReload, isChunkError, resetChunkReloadForTests, shouldReload } from "../src/lib/chunkReload";

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
afterEach(() => resetChunkReloadForTests());

/** A fake window, and Vite's preload helper as built (vite 5.4 handlePreloadError): it fires vite:preloadError and,
 *  unless a listener called preventDefault, rejects with the same error; if one did, it resolves to undefined. */
function fakeSite() {
  let handler: ((e: Event) => void) | null = null;
  const win = { addEventListener: (n: string, h: (e: Event) => void) => { if (n === "vite:preloadError") handler = h; }, sessionStorage: mem(), location: { reload: () => { site.reloads++; } } } as unknown as Window;
  const site = {
    win, reloads: 0,
    vitePreload<T>(fails: boolean, mod: T): Promise<T | undefined> {
      if (!fails) return Promise.resolve(mod);
      const err = new TypeError("Failed to fetch dynamically imported module: https://app.example/assets/PaymentsOverview-old.js");
      return Promise.reject(err).catch((e) => {
        const ev = { payload: e, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
        handler?.(ev as unknown as Event);
        if (!ev.defaultPrevented) throw e;
        return undefined;
      });
    },
  };
  return site;
}
const settled = async (p: Promise<unknown>) => {
  const r = await Promise.race([p.then((v) => ({ v }), (e) => ({ e })), new Promise((res) => setTimeout(() => res("pending"), 30))]);
  return r;
};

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

  test("PORTAL-WEB-2: a missing file reloads once and the page never gets undefined; nothing throws", async () => {
    const site = fakeSite();
    installChunkReload(site.win);
    const Recurring = () => null;
    // What OwnerHome does: lazy(() => import(...).then((m) => ({ default: m.Recurring }))), through chunkSafe.
    const read: unknown[] = [];
    const page = chunkSafe(site.vitePreload(true, { Recurring }).then((m) => { read.push(m); return { default: (m as { Recurring: unknown }).Recurring }; }));
    expect(await settled(page)).toBe("pending"); // never settles: the reload takes over
    expect(site.reloads).toBe(1);
    expect(read).toEqual([]); // the page's own code never ran on an undefined module
  });

  test("a second missing file within 10 minutes goes on to the error page (and Sentry) as Vite's own error", async () => {
    const site = fakeSite();
    installChunkReload(site.win);
    expect(await settled(chunkSafe(site.vitePreload(true, {})))).toBe("pending");
    resetChunkReloadForTests(); // the reloaded tab: fresh page, same sessionStorage
    installChunkReload(site.win);
    const r = await settled(chunkSafe(site.vitePreload(true, {})));
    expect(r).toMatchObject({ e: expect.any(TypeError) });
    expect(String((r as { e: Error }).e.message)).toMatch(/Failed to fetch dynamically imported module/);
    expect(site.reloads).toBe(1);
  });

  test("other errors and good loads pass through untouched", async () => {
    const site = fakeSite();
    installChunkReload(site.win);
    expect(await chunkSafe(site.vitePreload(false, { ok: 1 }))).toEqual({ ok: 1 });
    const boom = new Error("boom");
    expect(await settled(chunkSafe(Promise.reject(boom)))).toEqual({ e: boom });
    expect(site.reloads).toBe(0);
    expect(isChunkError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkError(new Error("Cannot read properties of undefined"))).toBe(false);
  });

  test("Vite's error is never stopped, Sentry has no filter, and every dynamic import in the site goes through chunkSafe", () => {
    const src = readFileSync("src/lib/chunkReload.ts", "utf8");
    expect(src).not.toMatch(/\.preventDefault\(\)/);
    expect(readFileSync("src/lib/sentry.ts", "utf8")).not.toMatch(/chunkReload|reloading/);
    expect(readFileSync("src/main.tsx", "utf8")).toMatch(/installChunkReload\(\);/);
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|jsx?)$/.test(n) ? [p] : []; });
    const bad: string[] = [];
    for (const f of walk("src")) {
      const s = readFileSync(f, "utf8");
      if (f !== join("src", "lib", "lazy.ts") && /import\s*\{[^}]*\blazy\b[^}]*\}\s*from\s*"react"/.test(s)) bad.push(`${f}: lazy from react`);
      for (const line of s.split("\n")) {
        if (!/\bimport\(\s*["'`]/.test(line)) continue; // type-only import("x").T has no quote-free call form we use
        if (/:\s*import\(|<import\(/.test(line)) continue; // a type annotation
        if (/chunkSafe\(import\(|lazy\(\s*\(\)\s*=>\s*import\(/.test(line)) continue;
        bad.push(`${f}: ${line.trim()}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
