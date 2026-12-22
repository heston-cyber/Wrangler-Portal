// @vitest-environment node
// Transcripts start the moment a version is ready (no fixed 1-minute wait). While Bunny's MP4 copy isn't there yet they
// check again shortly without using up a try, and if the exact frame count isn't saved yet they count the copy's frames.
import { convexTest } from "convex-test";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

// The real uploader (convex/lib/sttUpload.ts) talks to the network with node:https; these tests give ElevenLabs' answers through
// their stubbed fetch instead (tests/helpers/sttBridge.ts). The uploader itself is tested in sttUpload.test.ts.
vi.mock("../convex/lib/sttUpload", async (orig) => {
  const actual = await orig<typeof import("../convex/lib/sttUpload")>();
  const { bridgeToFetch } = await import("./helpers/sttBridge");
  return { ...actual, postMultipart: bridgeToFetch };
});
// 49 frames at 23.976 (about 2.04 s), index at the end of the file.
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/moov-end-long-audio.mp4", import.meta.url)));

beforeAll(() => { process.env.ELEVENLABS_API_KEY = "test-key"; });
afterEach(() => vi.unstubAllGlobals());

async function readyVersion(frameCount?: number) {
  const t = convexTest(schema, modules);
  const { versionId, biz } = await t.run(async (ctx) => {
    const businessId = await ctx.db.insert("businesses", { slug: "b", name: "B", createdAt: 0 }); // MT1: every record names its business
    const projectId = await ctx.db.insert("projects", { businessId, name: "26122 Spirit Days", createdAt: Date.now() });
    const videoId = await ctx.db.insert("videos", { businessId, projectId, title: "Spirit days intro", createdAt: Date.now(), updatedAt: Date.now() });
    return { versionId: await ctx.db.insert("versions", {
      businessId, videoId, number: 1, status: "ready", bunnyGuid: "guid-1", fileName: "intro.mp4", startTimecode: "01:00:00:00",
      fpsNum: 24000, fpsDen: 1001, mp4Heights: [360, 1080], createdAt: Date.now(), readyAt: Date.now(),
      ...(frameCount ? { frameCount, frameCountFrom: "file" as const } : {}),
    }), biz: businessId };
  });
  return { t, versionId, biz };
}

const transcriptRow = (t: ReturnType<typeof convexTest>, versionId: string) =>
  t.run(async (ctx) => ctx.db.query("transcripts").collect()).then((rows) => rows.find((r) => r.versionId === versionId)!);

describe("transcript start", () => {
  test("Bunny's MP4 copy isn't made yet: waits 15 s and checks again, without counting a try", async () => {
    const { t, versionId, biz } = await readyVersion();
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push(url);
      return new Response("", { status: 404 });
    });
    const r = await t.action(internal.transcribe.run, { asBusiness: biz, versionId, attempt: 0 });
    expect(r.result).toBe("waiting for MP4 (not made yet)");
    expect(seen).toEqual(["https://vz-3ba0610b-f90.b-cdn.net/guid-1/play_360p.mp4"]);
    const row = await transcriptRow(t, versionId);
    expect(row.status).toBe("pending");
    expect(row.attempts).toBe(0);
    const next = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(next.filter((s) => s.name.includes("transcribe")).length).toBe(1);
    const gap = next[0].scheduledTime - Date.now();
    expect(gap).toBeGreaterThan(10_000);
    expect(gap).toBeLessThanOrEqual(15_000);
  });

  test("no exact frame count saved yet: counts the downloaded copy's frames and keeps words inside the last one", async () => {
    const { t, versionId, biz } = await readyVersion();
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("play_360p.mp4")) return new Response(fixture, { status: 200 });
      if (url.includes("elevenlabs")) {
        return new Response(JSON.stringify({
          language_code: "eng",
          words: [
            { text: "Spirit", start: 0.5, end: 0.9, type: "word", speaker_id: "speaker_0" },
            { text: "days.", start: 1.9, end: 9.0, type: "word", speaker_id: "speaker_0" }, // runs past the end
          ],
        }), { status: 200 });
      }
      return new Response("", { status: 500 });
    });
    const r = await t.action(internal.transcribe.run, { asBusiness: biz, versionId, attempt: 0 });
    expect(r.result).toBe("done: 2 words");
    const row = await transcriptRow(t, versionId);
    expect(row.status).toBe("done");
    const file = await t.run(async (ctx) => JSON.parse(await (await ctx.storage.get(row.storageId!))!.text()));
    expect(file.frameCount).toBe(49);
    expect(file.words[1][2]).toBe(48); // clamped to the last frame
  });

  test("exact frame count already saved: uses it", async () => {
    const { t, versionId, biz } = await readyVersion(40);
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("play_360p.mp4")) return new Response(fixture, { status: 200 });
      return new Response(JSON.stringify({ words: [{ text: "end", start: 1.9, end: 9.0, type: "word" }] }), { status: 200 });
    });
    await t.action(internal.transcribe.run, { asBusiness: biz, versionId, attempt: 0 });
    const row = await transcriptRow(t, versionId);
    const file = await t.run(async (ctx) => JSON.parse(await (await ctx.storage.get(row.storageId!))!.text()));
    expect(file.frameCount).toBe(40);
    expect(file.words[0][1]).toBe(39);
  });

  test("a ready version schedules its transcript straight away", async () => {
    const src = readFileSync(new URL("../convex/uploads.ts", import.meta.url), "utf8");
    expect(src).toMatch(/runAfter\(0, internal\.transcribe\.run/);
    expect(src).not.toMatch(/runAfter\(60_000, internal\.transcribe\.run/);
  });
});

// Nov 28 (site watch: 15 transcripts failed, Heston approved the fix): ElevenLabs' own downloader is refused by Bunny, so a
// review render is never sent as a link. The portal downloads the render's small copy (the scrub library's MP4, with audio)
// and sends the file.
//   T1 a render is sent as a file, never a link (ElevenLabs is never given a URL to fetch)
//   T2 a brand-new render waits for its small copy (status pending, or not set yet and the render is new) and uses no try
//   T3 with no small copy the full render is downloaded and sent, and the size limit applies; so does a copy that can't be read
//   T4 retries and the key-error rule work as before
describe("review renders are downloaded and sent as a file", () => {
  async function render(scrub: { scrubStatus?: "pending" | "ready" | "failed"; scrubGuid?: string; scrubHeights?: number[] }, ago = 0) {
    process.env.BUNNY_SCRUB_CDN = "vz-scrub.b-cdn.net";
    const t = convexTest(schema, modules);
    const { versionId, biz } = await t.run(async (ctx) => {
      const businessId = await ctx.db.insert("businesses", { slug: "b", name: "B", createdAt: 0 }); // MT1: every record names its business
      const projectId = await ctx.db.insert("projects", { businessId, name: "Exploring Aging", createdAt: Date.now() });
      const videoId = await ctx.db.insert("videos", { businessId, projectId, title: "EP 38", createdAt: Date.now(), updatedAt: Date.now() });
      return { versionId: await ctx.db.insert("versions", {
        businessId, videoId, number: 2, status: "ready", bunnyGuid: "", source: "file", fileUrl: "https://review-zone.b-cdn.net/review/v1/abc/00010_EA38_v2.mp4",
        fileName: "00010_EA38_v2.mp4", startTimecode: "01:00:00:00", fpsNum: 24, fpsDen: 1, frameCount: 70421, frameCountFrom: "file" as const,
        createdAt: Date.now() - ago, readyAt: Date.now() - ago, ...scrub,
      } as never), biz: businessId };
    });
    return { t, versionId, biz };
  }
  const ORIGINAL = "https://review-zone.b-cdn.net/review/v1/abc/00010_EA38_v2.mp4";
  const COPY = "https://vz-scrub.b-cdn.net/scrub-1/play_360p.mp4";
  const MIN = 60_000;
  type Sent = { form: FormData }; type Got = { url: string; referer?: string };
  /** Bunny answers the given status per URL (200 = the fixture); ElevenLabs answers `eleven`. */
  function world(bunny: Record<string, number | { status: number; length?: number }>, eleven: (n: number) => Response = () => new Response(JSON.stringify({ language_code: "eng", words: [{ text: "Welcome", start: 0.5, end: 1, type: "word", speaker_id: "s0" }] }), { status: 200 })) {
    const sent: Sent[] = []; const got: Got[] = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("https://api.elevenlabs.io/")) { sent.push({ form: init!.body as FormData }); return eleven(sent.length); }
      got.push({ url: url.split("?")[0], referer: (init?.headers as Record<string, string> | undefined)?.Referer });
      const hit = bunny[url.split("?")[0]];
      const status = typeof hit === "number" ? hit : hit?.status ?? 404;
      const headers = typeof hit === "object" && hit.length ? { "content-length": String(hit.length) } : undefined;
      return status === 200 ? new Response(fixture, { status, headers }) : new Response("no", { status });
    });
    return { sent, got };
  }
  const scheduled = (t: ReturnType<typeof convexTest>) => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((s) => s.name.includes("transcribe")));

  test("T1: small copy ready: the copy (smallest size) is downloaded and sent as a file; ElevenLabs is never given a link", async () => {
    const { t, versionId, biz } = await render({ scrubStatus: "ready", scrubGuid: "scrub-1", scrubHeights: [720, 360] });
    const w = world({ [COPY]: 200 });
    expect((await t.action(internal.transcribe.run, { asBusiness: biz, versionId, attempt: 0 })).result).toBe("done: 1 words");
    expect(w.got.map((g) => g.url)).toEqual([COPY]); // the original isn't touched
    expect(w.sent).toHaveLength(1);
    const f = w.sent[0].form;
    expect(f.get("source_url")).toBeNull();
    expect(f.get("cloud_storage_url")).toBeNull();
    const file = f.get("file") as File;
    expect(file.size).toBe(fixture.length);
    expect(file.name).toBe("copy.mp4");
    expect(f.get("model_id")).toBe("scribe_v2");
    expect(w.got[0].referer).toMatch(/^https?:\/\//); // asks as the site, like the Stream path
    expect((await transcriptRow(t, versionId)).status).toBe("done");
  });

  test("T2: small copy still being made, or a render so new it hasn't started one: waits 15 s, uses no try, sends nothing", async () => {
    for (const scrub of [{ scrubStatus: "pending" as const, scrubGuid: "scrub-1" }, {}]) {
      const { t, versionId, biz } = await render(scrub);
      const w = world({});
      expect((await t.action(internal.transcribe.run, { asBusiness: biz, versionId, attempt: 0 })).result).toBe("waiting for the small copy");
      expect(w.got).toHaveLength(0); expect(w.sent).toHaveLength(0);
      expect(await transcriptRow(t, versionId)).toMatchObject({ status: "pending", attempts: 0 });
      const next = await scheduled(t);
      expect(next).toHaveLength(1);
      expect(next[0].scheduledTime - Date.now()).toBeLessThanOrEqual(15_000);
    }
  });

  test("T2: an old render that never got a small copy doesn't wait; after 10 minutes of waiting the full render is used", async () => {
    const old = await render({}, 20 * MIN);
    const w1 = world({ [ORIGINAL]: 200 });
    expect((await t0(old)).result).toBe("done: 1 words");
    expect(w1.got.map((g) => g.url)).toEqual([ORIGINAL]);
    const slow = await render({ scrubStatus: "pending", scrubGuid: "scrub-1" });
    const w2 = world({ [ORIGINAL]: 200 });
    expect((await slow.t.action(internal.transcribe.run, { asBusiness: slow.biz, versionId: slow.versionId, attempt: 40 })).result).toBe("done: 1 words");
    expect(w2.got.map((g) => g.url)).toEqual([ORIGINAL]);
    expect(w2.sent[0].form.get("file")).toBeTruthy();
    expect(w2.sent[0].form.get("source_url")).toBeNull();
    function t0(r: { t: ReturnType<typeof convexTest>; versionId: never; biz: never }) { return r.t.action(internal.transcribe.run, { asBusiness: r.biz, versionId: r.versionId, attempt: 0 }); }
  });

  test("T3: no small copy (never made, or failed): the full render is downloaded and sent as a file", async () => {
    for (const scrub of [{ scrubStatus: "failed" as const }, {}]) {
      const { t, versionId, biz } = await render(scrub, 20 * MIN);
      const w = world({ [ORIGINAL]: 200 });
      expect((await t.action(internal.transcribe.run, { asBusiness: biz, versionId, attempt: 0 })).result).toBe("done: 1 words");
      expect(w.got.map((g) => g.url)).toEqual([ORIGINAL]);
      expect((w.sent[0].form.get("file") as File).name).toBe("render.mp4");
      expect(w.sent[0].form.get("source_url")).toBeNull();
    }
  });

  test("T3: a small copy that can't be read falls back to the full render; a render over the size limit is refused before it is downloaded", async () => {
    const a = await render({ scrubStatus: "ready", scrubGuid: "scrub-1", scrubHeights: [360] });
    const w = world({ [COPY]: 404, [ORIGINAL]: 200 });
    expect((await a.t.action(internal.transcribe.run, { asBusiness: a.biz, versionId: a.versionId, attempt: 0 })).result).toBe("done: 1 words");
    expect(w.got.map((g) => g.url)).toEqual([COPY, ORIGINAL]);
    const b = await render({ scrubStatus: "failed" });
    const w2 = world({ [ORIGINAL]: { status: 200, length: 900_000_001 } });
    expect((await b.t.action(internal.transcribe.run, { asBusiness: b.biz, versionId: b.versionId, attempt: 0 })).result).toMatch(/failed: The cut is too big to transcribe in one go/);
    expect(w2.sent).toHaveLength(0);
    expect(await transcriptRow(b.t, b.versionId)).toMatchObject({ status: "failed", error: expect.stringMatching(/too big/) });
  });

  test("T4: a hiccup is tried again in 5 minutes (three tries in all); a key or permission problem isn't", async () => {
    const a = await render({ scrubStatus: "ready", scrubGuid: "scrub-1", scrubHeights: [360] });
    world({ [COPY]: 200 }, () => new Response("busy", { status: 503 }));
    expect((await a.t.action(internal.transcribe.run, { asBusiness: a.biz, versionId: a.versionId, attempt: 0 })).result).toMatch(/^failed: ElevenLabs 503/);
    const next = await scheduled(a.t);
    expect(next).toHaveLength(1);
    expect(next[0].scheduledTime - Date.now()).toBeGreaterThan(4 * MIN);
    expect(await transcriptRow(a.t, a.versionId)).toMatchObject({ status: "failed", attempts: 1 });
    await a.t.action(internal.transcribe.run, { asBusiness: a.biz, versionId: a.versionId, attempt: 1 });
    await a.t.action(internal.transcribe.run, { asBusiness: a.biz, versionId: a.versionId, attempt: 2 });
    expect(await transcriptRow(a.t, a.versionId)).toMatchObject({ attempts: 3 });
    expect(await scheduled(a.t)).toHaveLength(2); // the third failure schedules nothing more

    const k = await render({ scrubStatus: "ready", scrubGuid: "scrub-1", scrubHeights: [360] });
    world({ [COPY]: 200 }, () => new Response("invalid_api_key", { status: 401 }));
    expect((await k.t.action(internal.transcribe.run, { asBusiness: k.biz, versionId: k.versionId, attempt: 0 })).result).toMatch(/^failed: ElevenLabs 401/);
    expect(await scheduled(k.t)).toHaveLength(0);
  });
});

// Dec 16 (site watch: transcribe.run ran out of memory, 11 failures): a job that is killed (out of memory or out of time)
// never reaches its own error handling, so its row said "running" for ever. A sweep every 15 minutes finds the ones that
// died (a Node action stops at 10 minutes, so "running" for 20 is dead), tries them again, and after three tries says failed.
//   T4a a row that died is tried again (pending + a new run)   T4b one still inside its time is left alone
//   T4c after three tries it is marked failed, nothing scheduled   T4d finished, failed and waiting rows are never touched
//   T4e the sweep is on the clock every 15 minutes
describe("a transcript job that was killed is tried again", () => {
  const MIN = 60_000;
  async function rows(specs: Array<{ status: "pending" | "running" | "done" | "failed"; attempts: number; agoMin: number }>) {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const businessId = await ctx.db.insert("businesses", { slug: "b", name: "B", createdAt: 0 }); // MT1: every record names its business
      const projectId = await ctx.db.insert("projects", { businessId, name: "UTT Web Headers", createdAt: Date.now() });
      const videoId = await ctx.db.insert("videos", { businessId, projectId, title: "Design Header", createdAt: Date.now(), updatedAt: Date.now() });
      const out: string[] = [];
      for (const [i, s] of specs.entries()) {
        // "processing": a run that gets scheduled by the sweep stops at once ("version not ready") and changes nothing.
        const versionId = await ctx.db.insert("versions", { businessId, videoId, number: i + 1, status: "processing", bunnyGuid: "", fileName: `h${i}.mp4`, startTimecode: "01:00:00:00", createdAt: Date.now() } as never);
        out.push(await ctx.db.insert("transcripts", { businessId, versionId, status: s.status, attempts: s.attempts, updatedAt: Date.now() - s.agoMin * MIN }));
      }
      return out;
    });
    const get = (i: number) => t.run(async (ctx) => (await ctx.db.get(ids[i] as never)) as { status: string; attempts: number; error?: string; versionId: string } | null);
    return { t, get };
  }
  const runs = (t: ReturnType<typeof convexTest>) => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((s) => s.name.includes("transcribe")));

  test("T4a: a row that has said \"running\" for over 20 minutes is put back to pending and run again from the start", async () => {
    const { t, get } = await rows([{ status: "running", attempts: 1, agoMin: 25 }]);
    expect(await t.mutation(internal.transcripts.sweepStuck, {})).toEqual({ retried: 1, failed: 0 });
    expect(await get(0)).toMatchObject({ status: "pending", attempts: 1, error: expect.stringMatching(/Trying again/) });
    const next = await runs(t);
    expect(next).toHaveLength(1);
    expect(next[0].args[0]).toMatchObject({ versionId: (await get(0))!.versionId, attempt: 0, asBusiness: expect.any(String) }); // MT1: as the row's business
  });

  test("T4b: a row still inside its time is left alone", async () => {
    const { t, get } = await rows([{ status: "running", attempts: 1, agoMin: 8 }, { status: "running", attempts: 1, agoMin: 19 }]);
    expect(await t.mutation(internal.transcripts.sweepStuck, {})).toEqual({ retried: 0, failed: 0 });
    expect(await get(0)).toMatchObject({ status: "running" });
    expect(await get(1)).toMatchObject({ status: "running" });
    expect(await runs(t)).toHaveLength(0);
  });

  test("T4c: after three tries (the one that died counts) it is marked failed and nothing more is scheduled", async () => {
    const { t, get } = await rows([{ status: "running", attempts: 3, agoMin: 40 }, { status: "running", attempts: 2, agoMin: 40 }]);
    expect(await t.mutation(internal.transcripts.sweepStuck, {})).toEqual({ retried: 1, failed: 1 });
    expect(await get(0)).toMatchObject({ status: "failed", error: expect.stringMatching(/stopped before it finished/) });
    expect(await get(1)).toMatchObject({ status: "pending" });
    expect(await runs(t)).toHaveLength(1);
  });

  test("T4d: done, failed and waiting rows are never touched, however old", async () => {
    const { t, get } = await rows([{ status: "done", attempts: 1, agoMin: 600 }, { status: "failed", attempts: 3, agoMin: 600 }, { status: "pending", attempts: 0, agoMin: 600 }]);
    expect(await t.mutation(internal.transcripts.sweepStuck, {})).toEqual({ retried: 0, failed: 0 });
    expect([(await get(0))!.status, (await get(1))!.status, (await get(2))!.status]).toEqual(["done", "failed", "pending"]);
    expect(await runs(t)).toHaveLength(0);
  });

  test("T4e: the sweep runs every 15 minutes on live (not on the demo deployment)", () => {
    const src = readFileSync(new URL("../convex/crons.ts", import.meta.url), "utf8");
    expect(src).toMatch(/crons\.interval\("transcripts that stopped", \{ minutes: 15 \}, internal\.transcripts\.sweepStuck, \{\}\)/);
    expect(src.indexOf("transcripts that stopped")).toBeGreaterThan(src.indexOf("} else {"));
  });
});
