// C-088: the Mac app's download status. What each row says, the ring, the time left, and the x.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
type Mod = typeof import("../src/lib/downloads");
const GB = 1e9;
let m: Mod, tell: (list: unknown) => void, cancelled: string[];
beforeEach(async () => {
  vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(1_000_000);
  cancelled = [];
  vi.stubGlobal("window", { wranglerDesktop: { v: 1, onDownloads: (h: typeof tell) => { tell = h; }, cancelDownload: (id: string) => { cancelled.push(id); } } });
  m = await import("../src/lib/downloads");
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const row = (o: object = {}) => ({ id: "d1", name: "Cut.mp4", received: 0, total: null, state: "downloading" as const, startedAt: 1, ...o });

describe("download status (C-088)", () => {
  it("DL-T1 writes sizes and the time left as Finder does", () => {
    expect(m.sizeText(6.23 * GB)).toBe("6.23 GB"); expect(m.sizeText(47_100_000)).toBe("47.1 MB"); expect(m.sizeText(0)).toBe("0 KB");
    expect([3, 22, 70, 660, 4000, 7300].map(m.leftText)).toEqual(["A few seconds", "About 20 seconds", "About a minute", "About 11 minutes", "About an hour", "About 2 hours"]);
    expect(m.leftText(null)).toBe("");
  });
  it("DL-T2 says Preparing until bytes come, then how much of how much", () => {
    expect(m.rowText(row())).toEqual({ title: "Preparing to download “Cut.mp4”", line: "Preparing…" });
    expect(m.rowText(row({ received: 2 * GB, total: 4 * GB })).line).toBe("2.00 GB of 4.00 GB");
    expect(m.rowText(row({ received: 2 * GB })).line).toBe("2.00 GB");
    expect(m.rowText(row({ received: 4 * GB, state: "done" }))).toEqual({ title: "Downloaded “Cut.mp4”", line: "4.00 GB" });
  });
  it("DL-T3 the ring is every running download together; unknown sizes give no figure", () => {
    expect(m.overall([row({ received: 1, total: 4 }), row({ id: "d2", received: 3, total: 4 })])).toBe(0.5);
    expect(m.overall([row({ received: 1, total: 4 }), row({ id: "d2", received: 3 })])).toBeNull();
    expect(m.overall([row({ received: 1, total: 4 }), row({ id: "d2", received: 9, total: 9, state: "done" })])).toBe(0.25);
    expect(m.overall([row({ state: "done" })])).toBe(1);
  });
  it("DL-T4 a file the page saves: its x stops it, and it leaves the list a minute later", () => {
    const t = m.trackDownload("A.mov", 100);
    t.progress(40); expect(t.signal.aborted).toBe(false);
    m.cancelDownload("p1"); expect(t.signal.aborted).toBe(true); expect(cancelled).toEqual([]);
    t.end("cancelled");
    vi.advanceTimersByTime(m.KEEP_MS + 1);
    m.cancelDownload("p1"); expect(cancelled).toEqual(["p1"]); // no longer the page's: only the app could know it
  });
  it("DL-T5 the x on one of the app's goes to the app", () => { m.cancelDownload("d7"); expect(cancelled).toEqual(["d7"]); });
  it("DL-T6 nothing is drawn in a plain browser", async () => {
    expect(m.showsDownloads()).toBe(true);
    vi.stubGlobal("window", {}); expect(m.showsDownloads()).toBe(false);
  });
  describe("Reveal in Finder (C-119)", () => {
    let asked: unknown[][], shown: string[], cleared: unknown[], saved: unknown[], takes: boolean;
    const app = () => ({
      v: 1, onDownloads: (...a: unknown[]) => { tell = a[0] as typeof tell; asked.push(a.slice(1)); }, cancelDownload: () => {},
      revealDownload: async (id: string) => { shown.push(id); if (id === "boom") throw new Error("gone"); return id === "d1"; },
      clearDownloads: (ids?: string[]) => { cleared.push(ids); }, savedDownload: async (f: unknown) => { saved.push(f); return takes; },
    });
    beforeEach(() => { asked = []; shown = []; cleared = []; saved = []; takes = true; vi.stubGlobal("window", { wranglerDesktop: app() }); });

    it("DL-T7 the button is only on a finished file the app saved", async () => {
      m.hearApp(); m.hearApp(); expect(asked).toEqual([[{ keep: true }]]);
      const done = row({ state: "done" }), going = row({ id: "d2" }), failed = row({ id: "d3", state: "failed" as const });
      tell([done, going, failed]);
      expect([done, going, failed, row({ id: "p1", state: "done" })].map((r) => m.canReveal(r))).toEqual([true, false, false, false]);
      expect([await m.reveal("d1"), await m.reveal("d9"), await m.reveal("boom")]).toEqual([true, false, false]);
      expect(shown).toEqual(["d1", "d9", "boom"]);
    });
    it("DL-T8 an older app isn't asked to keep files, and gets no button", () => {
      vi.stubGlobal("window", { wranglerDesktop: { v: 1, onDownloads: (...a: unknown[]) => { tell = a[0] as typeof tell; asked.push(a.slice(1)); } } });
      m.hearApp(); expect(asked).toEqual([[]]);
      tell([row({ state: "done" })]); expect(m.canReveal(row({ state: "done" }))).toBe(false); expect(m.canReveal()).toBe(false);
      expect(() => m.clearFinished()).not.toThrow();
    });
    it("DL-T9 Clear takes the finished ones off, never one that's still going", () => {
      const a = m.trackDownload("A.mov", 10), b = m.trackDownload("B.mov", 10);
      b.progress(4); a.end("failed"); m.clearFinished();
      expect(m.downloads().map((r) => r.name)).toEqual(["B.mov"]); expect(cleared).toEqual([undefined]);
    });
    it("DL-T10 a file from the save box becomes the app's row when the app knows where it went", async () => {
      const a = m.trackDownload("A.mov", 10); a.progress(10); a.end("done", undefined, "Renamed.mov");
      await vi.advanceTimersByTimeAsync(500);
      expect(saved).toEqual([{ name: "Renamed.mov", received: 10 }]); expect(m.downloads()).toEqual([]);
      takes = false;
      const b = m.trackDownload("B.mov", 10); b.progress(10); b.end("done", undefined, "B.mov");
      await vi.advanceTimersByTimeAsync(500);
      expect(m.downloads().map((r) => [r.name, r.state])).toEqual([["B.mov", "done"]]);
      await vi.advanceTimersByTimeAsync(m.KEEP_MS); expect(m.downloads()).toEqual([]);
      const c = m.trackDownload("C.mov", 10); c.end("cancelled"); await vi.advanceTimersByTimeAsync(500); expect(saved).toHaveLength(2);
    });
    it("DL-T11 a file that was moved or deleted isn't offered again when the list is opened again (C-134)", async () => {
      const here = row({ state: "done" }), gone = row({ id: "d9", state: "done" });
      m.hearApp(); tell([here, gone]);
      expect([m.canReveal(here), m.canReveal(gone)]).toEqual([true, true]);
      await m.reveal("d1"); await m.reveal("d9");
      for (let i = 0; i < 2; i++) { // now, and after the app has sent its list again
        expect([m.canReveal(here), m.canReveal(gone)]).toEqual([true, false]); expect([m.isMissing("d1"), m.isMissing("d9")]).toEqual([false, true]);
        tell([here, gone]);
      }
      tell([here]); expect(m.isMissing("d9")).toBe(false); // off the list: forgotten
    });
  });
});
