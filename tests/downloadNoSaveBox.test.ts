// Dec 9 (Heston: "The download fails on iPhone Chrome. Fix the mobile now."). The page's side: a browser with no save
// box hands a download to its own download manager; only a small file is still gathered in the page.
import { afterEach, describe, expect, test, vi } from "vitest";
import { MEMORY_LIMIT, canStreamToDisk, downloadWithoutSaveBox, isHandheld } from "../src/lib/download";

type Tab = { closed: boolean; wrote: string; went: string | null; document: { write: (s: string) => void }; location: { replace: (u: string) => void }; close: () => void };
function browser(o: { ua: string; touch?: number; picker?: boolean; popups?: boolean }) {
  const tabs: Tab[] = [];
  const page = { assigned: null as string | null };
  const win: Record<string, unknown> = {
    open: () => {
      if (o.popups === false) return null;
      const t: Tab = { closed: false, wrote: "", went: null, document: { write: (s) => { t.wrote += s; } }, location: { replace: (u) => { t.went = u; } }, close: () => { t.closed = true; } };
      tabs.push(t); return t;
    },
    location: { assign: (u: string) => { page.assigned = u; } },
  };
  if (o.picker) win.showSaveFilePicker = async () => { throw new Error("not used here"); };
  vi.stubGlobal("window", win);
  vi.stubGlobal("navigator", { userAgent: o.ua, maxTouchPoints: o.touch ?? 0 });
  return { tabs, page };
}
const IPHONE_CHROME = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1";
const MAC_SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
afterEach(() => { vi.unstubAllGlobals(); });

describe("which browsers take which road", () => {
  test("M1 a save box means streaming to disk as before; an iPhone, an iPad and Safari have none", () => {
    browser({ ua: MAC_CHROME, picker: true });
    expect([canStreamToDisk(), isHandheld()]).toEqual([true, false]);
    browser({ ua: IPHONE_CHROME, touch: 5 });
    expect([canStreamToDisk(), isHandheld()]).toEqual([false, true]);
    expect(MEMORY_LIMIT()).toBe(150e6);
    browser({ ua: MAC_SAFARI, touch: 5 }); // an iPad says it's a Mac
    expect([canStreamToDisk(), isHandheld()]).toEqual([false, true]);
    browser({ ua: MAC_SAFARI });
    expect([canStreamToDisk(), isHandheld()]).toEqual([false, false]);
    expect(MEMORY_LIMIT()).toBe(700e6);
  });
});

describe("a download with no save box", () => {
  test("M2 iPhone Chrome, a 1 GB cut that comes back as a download: a tab opens at the tap and is sent to the link; nothing is held in the page", async () => {
    const b = browser({ ua: IPHONE_CHROME, touch: 5 });
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    let asked = 0;
    const p = downloadWithoutSaveBox(async () => { asked++; return { url: "https://cdn.example/cut.mp4?token=t&download=1&expires=9", attachment: true }; }, "United Turf Track_v4.mp4", 1_000_558_934, () => {});
    expect(b.tabs.length).toBe(1); // opened before the link was asked for, so the tap still counts
    expect(await p).toBe("browser");
    expect(asked).toBe(1);
    expect(b.tabs[0]).toMatchObject({ went: "https://cdn.example/cut.mp4?token=t&download=1&expires=9", closed: false });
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
    // A size nobody knows is treated as big.
    const c = browser({ ua: IPHONE_CHROME, touch: 5 });
    expect(await downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/copy.mp4" }), "copy.mp4", null, () => {})).toBe("opened");
    expect(c.tabs[0].went).toBe("https://cdn.example/copy.mp4");
  });

  test("M4 a pop-up blocker in the way: the page itself goes to the download link (a real download leaves the page where it is)", async () => {
    const b = browser({ ua: IPHONE_CHROME, touch: 5, popups: false });
    expect(await downloadWithoutSaveBox(async () => ({ url: "https://cdn.example/cut.mp4?download=1", attachment: true }), "cut.mp4", 1e9, () => {})).toBe("browser");
    expect(b.page.assigned).toBe("https://cdn.example/cut.mp4?download=1");
  });

  test("M5 the link can't be made: the tab is closed and the reason is passed on", async () => {
    const b = browser({ ua: IPHONE_CHROME, touch: 5 });
    await expect(downloadWithoutSaveBox(async () => { throw new Error("Downloads aren't on for this link."); }, "cut.mp4", 1e9, () => {})).rejects.toThrow(/Downloads aren't on/);
    expect(b.tabs[0].closed).toBe(true);
    expect(b.tabs[0].went).toBeNull();
  });
});
