// Dec 9 (Heston: "The download fails on iPhone Chrome. Fix the mobile now."). The page's side: a browser with no save
// box hands a download to its own download manager; only a small file is still gathered in the page.
import { afterEach, describe, expect, test, vi } from "vitest";
import { PHONE_MEMORY_LIMIT, canStreamToDisk, downloadWithoutSaveBox, isHandheld, saveCut, zipProblem } from "../src/lib/download";

type Tab = { closed: boolean; opener: unknown; wrote: string; went: string | null; document: { write: (s: string) => void }; location: { replace: (u: string) => void }; close: () => void };
function browser(o: { ua: string; touch?: number; picker?: boolean; popups?: boolean; mobileHint?: boolean }) {
  const tabs: Tab[] = [];
  const page = { assigned: null as string | null };
  const win: Record<string, unknown> = {
    open: () => {
      if (o.popups === false) return null;
      const t: Tab = { closed: false, opener: win, wrote: "", went: null, document: { write: (s) => { t.wrote += s; } }, location: { replace: (u) => { t.went = u; } }, close: () => { t.closed = true; } };
      tabs.push(t); return t;
    },
    location: { assign: (u: string) => { page.assigned = u; } },
  };
  if (o.picker) win.showSaveFilePicker = async () => { throw new Error("not used here"); };
  vi.stubGlobal("window", win);
  vi.stubGlobal("navigator", { userAgent: o.ua, maxTouchPoints: o.touch ?? 0, ...(o.mobileHint ? { userAgentData: { mobile: true } } : {}) });
  // What saving from the page (the old road) touches: a link clicked with the gathered bytes.
  const saved: Array<{ name: string; bytes: number }> = [];
  vi.stubGlobal("document", { createElement: () => { const a = { href: "", download: "", click: () => { saved.push({ name: a.download, bytes: Number(a.href.split(":")[1]) }); }, remove: () => {} }; return a; }, body: { appendChild: () => {} } });
  vi.stubGlobal("URL", Object.assign(function () {} as never, { createObjectURL: (b: Blob) => `blob:${b.size}`, revokeObjectURL: () => {} }));
  return { tabs, page, saved };
}
const IPHONE_CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const MAC_SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
afterEach(() => { vi.unstubAllGlobals(); });

const fileOf = (n: number) => vi.fn(async () => new Response(new Uint8Array(n), { status: 200 }));
const ANDROID_DESKTOP_MODE = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

describe("which browsers take which road", () => {
  test("M1 a save box means streaming to disk as before; an iPhone, an iPad and Safari have none", () => {
    browser({ ua: MAC_CHROME, picker: true });
    expect([canStreamToDisk(), isHandheld()]).toEqual([true, false]);
    browser({ ua: IPHONE_CHROME, touch: 5 });
    expect([canStreamToDisk(), isHandheld()]).toEqual([false, true]);
    browser({ ua: MAC_SAFARI, touch: 5 }); // an iPad says it's a Mac
    expect([canStreamToDisk(), isHandheld()]).toEqual([false, true]);
    browser({ ua: MAC_SAFARI });
    expect([canStreamToDisk(), isHandheld()]).toEqual([false, false]);
    browser({ ua: ANDROID_DESKTOP_MODE, mobileHint: true }); // an Android phone asking for the desktop site
    expect(isHandheld()).toBe(true);
    expect(PHONE_MEMORY_LIMIT).toBe(150e6);
  });
});

describe("a download with no save box, on a phone", () => {
  test("M2 iPhone Chrome, a 1 GB cut that comes back as a download: a tab opens at the tap and is sent to the link; nothing is held in the page", async () => {
    const b = browser({ ua: IPHONE_CHROME, touch: 5 });
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    let asked = 0;
    const p = downloadWithoutSaveBox(async () => { asked++; return { url: "https://cdn.example/cut.mp4?token=t&download=1&expires=9", attachment: true }; }, "United Turf Track_v4.mp4", 1_000_558_934, () => {});
    expect(b.tabs.length).toBe(1); // opened before the link was asked for, so the tap still counts
    expect(await p).toBe("browser");
    expect(asked).toBe(1);
    expect(b.tabs[0]).toMatchObject({ went: "https://cdn.example/cut.mp4?token=t&download=1&expires=9", closed: false, opener: null });
    expect(b.tabs[0].wrote).toContain("Starting your download");
    expect(fetched).not.toHaveBeenCalled();
    expect(b.page.assigned).toBeNull(); // the review page stays where it is
  });

  test("M3 the same cut before the CDN marks it as a download: too big to hold, so the tab shows the file to save from there", async () => {
    const b = browser({ ua: IPHONE_CHROME, touch: 5 });
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    expect(await downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/cut.mp4", attachment: false }), "cut.mp4", 1_000_558_934, () => {})).toBe("opened");
    expect(b.tabs[0].went).toBe("https://cdn.example/cut.mp4");
    expect(fetched).not.toHaveBeenCalled();
    expect(b.page.assigned).toBeNull();
    // A size nobody knows is treated as big.
    const c = browser({ ua: IPHONE_CHROME, touch: 5 });
    vi.stubGlobal("fetch", fetched);
    expect(await downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/copy.mp4" }), "copy.mp4", null, () => {})).toBe("opened");
    expect(c.tabs[0].went).toBe("https://cdn.example/copy.mp4");
    expect(fetched).not.toHaveBeenCalled();
  });

  test("M4 a small clip that doesn't come as a download is saved from the page as before, and the tab is closed", async () => {
    const b = browser({ ua: IPHONE_CHROME, touch: 5 });
    vi.stubGlobal("fetch", fileOf(2048));
    expect(await downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/clip.mp4", attachment: false }), "SocialClip1_v1.mp4", 24_000_000, () => {})).toBe("saved");
    expect(b.saved).toEqual([{ name: "SocialClip1_v1.mp4", bytes: 2048 }]);
    expect(b.tabs[0]).toMatchObject({ closed: true, went: null });
    // …and if saving it here fails, the tab shows it instead.
    const c = browser({ ua: IPHONE_CHROME, touch: 5 });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 403 })));
    expect(await downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/clip.mp4", attachment: false }), "clip.mp4", 24_000_000, () => {})).toBe("opened");
    expect(c.tabs[0]).toMatchObject({ closed: false, went: "https://cdn.example/clip.mp4" });
  });

  test("M5 the page itself is never sent to a file that would play: with the new tab blocked or closed, a real download goes ahead and anything else says why", async () => {
    // Blocked, and a real download: the page goes to the link (a download leaves the page where it is).
    let b = browser({ ua: IPHONE_CHROME, touch: 5, popups: false });
    expect(await downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/cut.mp4?download=1", attachment: true }), "cut.mp4", 1e9, () => {})).toBe("browser");
    expect(b.page.assigned).toBe("https://cdn.example/cut.mp4?download=1");
    // Blocked, and it would only play: nothing navigates (a half-written note stays), and the message says what to do.
    b = browser({ ua: IPHONE_CHROME, touch: 5, popups: false });
    vi.stubGlobal("fetch", vi.fn());
    await expect(downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/cut.mp4", attachment: false }), "cut.mp4", 1e9, () => {})).rejects.toThrow(/blocked the new tab/);
    expect(b.page.assigned).toBeNull();
    // The person closed the tab while the link was being made: the same.
    b = browser({ ua: IPHONE_CHROME, touch: 5 });
    await expect(downloadWithoutSaveBox(async () => { b.tabs[0].closed = true; return { url: "https://cdn.example/cut.mp4", attachment: false }; }, "cut.mp4", null, () => {})).rejects.toThrow(/blocked the new tab/);
    expect([b.page.assigned, b.tabs[0].went]).toEqual([null, null]);
  });

  test("M6 the link can't be made: the tab is closed and the reason is passed on", async () => {
    const b = browser({ ua: IPHONE_CHROME, touch: 5 });
    await expect(downloadWithoutSaveBox(async () => { throw new Error("Downloads aren't on for this link."); }, "cut.mp4", 1e9, () => {})).rejects.toThrow(/Downloads aren't on/);
    expect(b.tabs[0].closed).toBe(true);
    expect(b.tabs[0].went).toBeNull();
  });

  test("M7 a set of cuts isn't zipped in a phone's memory; a computer, or a phone with the save box, zips as before", () => {
    browser({ ua: IPHONE_CHROME, touch: 5 });
    expect(zipProblem([{ bytes: 1e9 }, { bytes: 2e9 }])).toMatch(/one at a time/);
    expect(zipProblem([{ bytes: 20e6 }, { bytes: null }])).toMatch(/one at a time/); // a size nobody knows counts as big
    expect(zipProblem([{ bytes: 20e6 }, { bytes: 30e6 }])).toBeNull();
    browser({ ua: MAC_SAFARI });
    expect(zipProblem([{ bytes: 1e9 }, { bytes: 2e9 }])).toBeNull();
    browser({ ua: IPHONE_CHROME, touch: 5, picker: true });
    expect(zipProblem([{ bytes: 1e9 }])).toBeNull();
  });
});

describe("a download with no save box, on a computer (Safari, Firefox)", () => {
  test("M8 a real download goes to the browser with no extra tab; anything else is saved from the page exactly as before", async () => {
    let b = browser({ ua: MAC_SAFARI });
    vi.stubGlobal("fetch", vi.fn());
    expect(await downloadWithoutSaveBox(async () => ({ url: "https://dl.dropboxusercontent.com/master.mov", attachment: true }), "4MLC_26_v1.mov", 21e9, () => {})).toBe("browser");
    expect([b.tabs.length, b.page.assigned]).toEqual([0, "https://dl.dropboxusercontent.com/master.mov"]);
    b = browser({ ua: MAC_SAFARI });
    vi.stubGlobal("fetch", fileOf(4096));
    expect(await downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/render.mp4?download=1", attachment: false }), "4MLC_26_v3.mp4", 1_041_000_000, () => {})).toBe("saved");
    expect([b.tabs.length, b.page.assigned, b.saved]).toEqual([0, null, [{ name: "4MLC_26_v3.mp4", bytes: 4096 }]]);
  });
  test("M9 stopped part way: nothing is saved and nothing says it was; an older browser with no throwIfAborted still saves", async () => {
    const { cancelDownload } = await import("../src/lib/downloads");
    let b = browser({ ua: MAC_SAFARI });
    vi.stubGlobal("fetch", fileOf(4096));
    let id = 0;
    const stop = () => { while (id < 40) cancelDownload(`p${++id}`); };
    expect(await downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/render.mp4", attachment: false }), "Cut.mp4", 1e9, stop)).toBeNull();
    expect(await saveCut({ get: async () => ({ url: "https://cdn.example/render.mp4", name: "Cut.mp4", fallback: false }), name: "Cut.mp4", bytes: 1e9, onProgress: () => { id = 0; stop(); }, ask: async () => true })).toBeNull();
    expect(b.saved).toEqual([]);
    b = browser({ ua: MAC_SAFARI });
    const was = AbortSignal.prototype.throwIfAborted;
    (AbortSignal.prototype as { throwIfAborted?: unknown }).throwIfAborted = undefined;
    try { expect(await downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/render.mp4", attachment: false }), "Cut.mp4", 1e9, () => {})).toBe("saved"); }
    finally { AbortSignal.prototype.throwIfAborted = was; }
    expect(b.saved).toHaveLength(1);
  });
});
