// Phase R3 (Oct 22): render-to-review. Register names decide the video; a review export is stored and played as it
// is (Bunny Storage), anything else goes to Bunny Stream; a 360p scrub copy follows.
import { convexTest } from "convex-test";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { Writable } from "node:stream";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";
import { checkReviewExport } from "../convex/lib/mp4";
import { registerName } from "../convex/lib/dropboxPath";

// Bunny Storage uploads go through node:https (streamed). Pretend to be Bunny: count the bytes, answer 201.
const putLog: Array<{ path: string; bytes: number; length: string | undefined }> = [];
vi.mock("node:https", () => {
  const request = (opts: { path: string; headers: Record<string, string> }, cb: (res: EventEmitter & { statusCode: number; resume: () => void }) => void) => {
    let bytes = 0;
    const req = new Writable({
      write(chunk, _enc, done) { bytes += chunk.length; done(); },
      final(done) {
        putLog.push({ path: opts.path, bytes, length: opts.headers["content-length"] });
        done();
        setImmediate(() => { const res = Object.assign(new EventEmitter(), { statusCode: 201, resume: () => {} }); cb(res); res.emit("end"); });
      },
    });
    return req;
  };
  return { default: { request }, request };
});

const modules = import.meta.glob("../convex/**/*.ts");
// The real uploader (convex/lib/sttUpload.ts) talks to the network with node:https; these tests give ElevenLabs' answers through
// their stubbed fetch instead (tests/helpers/sttBridge.ts). The uploader itself is tested in sttUpload.test.ts.
vi.mock("../convex/lib/sttUpload", async (orig) => {
  const actual = await orig<typeof import("../convex/lib/sttUpload")>();
  const { bridgeToFetch } = await import("./helpers/sttBridge");
  return { ...actual, postMultipart: bridgeToFetch };
});
const fx = (name: string) => new Uint8Array(readFileSync(join(__dirname, "fixtures", name)));
const reader = (b: Uint8Array) => async (s: number, e: number) => b.subarray(s, Math.min(e + 1, b.length));

beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.DROPBOX_APP_KEY = "test-key";
  process.env.DROPBOX_APP_SECRET = "test-secret";
  process.env.BUNNY_STREAM_LIBRARY_ID = "785477";
  process.env.BUNNY_STREAM_API_KEY = "bunny-test";
  process.env.BUNNY_STORAGE_PASSWORD = "storage-test";
  process.env.BUNNY_STORAGE_HOST = "ny.storage.bunnycdn.com";
  process.env.BUNNY_STORAGE_ZONE = "wrangler-review-stills";
  process.env.BUNNY_STILLS_CDN = "wrangler-review-stills.b-cdn.net";
  process.env.BUNNY_SCRUB_LIBRARY_ID = "900001";
  process.env.BUNNY_SCRUB_API_KEY = "scrub-test";
  process.env.BUNNY_SCRUB_CDN = "vz-scrub.b-cdn.net";
  process.env.ELEVENLABS_API_KEY = "el-test";
});
afterEach(() => { vi.unstubAllGlobals(); putLog.length = 0; });

async function setup() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston" });
    const sessionId = await ctx.db.insert("authSessions", { userId, expirationTime: Date.now() + 3_600_000 });
    const projectId = await ctx.db.insert("projects", { name: "Spirit Days", jobNumber: "26122", createdAt: 0 });
    const videoId = await ctx.db.insert("videos", { projectId, title: "Spirit Intro", number: 1, shortTitle: "SpiritIntro", createdAt: 0, updatedAt: 0 });
    await ctx.db.insert("counters", { key: "videoNumber", value: 1 });
    return { userId, sessionId, videoId };
  });
  await t.mutation(internal.dropbox.saveConnection, { accountId: "dbid:x", email: "heston@wranglerproductions.com", refreshToken: "RT", accessToken: "AT", accessExpiresAt: Date.now() + 3_600_000, cursor: "c0" });
  const me = t.withIdentity({ subject: `${ids.userId}|${ids.sessionId}` });
  return { t, me, videoId: ids.videoId };
}

async function drop(t: ReturnType<typeof convexTest>, name: string, size: number) {
  await t.mutation(internal.dropbox.recordFiles, { files: [{ pathLower: `/renders/${name.toLowerCase()}`, pathDisplay: `/Renders/${name}`, rev: "r1", size }] });
  return (await t.run((ctx) => ctx.db.query("dropFiles").order("desc").first()))!._id;
}

// A pretend Dropbox, Bunny Stream, scrub library, CDN and ElevenLabs.
function fakeServices(file: Uint8Array) {
  const calls: Array<{ url: string; method: string; body: any }> = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (() => { try { return JSON.parse(init!.body as string); } catch { return init!.body; } })() : init?.body;
    calls.push({ url, method, body });
    const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init?.headers).get("range") ?? "");
    if (url === "https://api.dropboxapi.com/oauth2/token") return json({ access_token: "at", expires_in: 14400 });
    if (url.endsWith("/files/get_metadata")) return json({ ".tag": "file", rev: "r1", size: file.length });
    if (url.endsWith("/files/get_temporary_link")) return json({ link: "https://dl.example/file" });
    if (url.endsWith("/sharing/create_shared_link_with_settings")) return json({ url: "https://www.dropbox.com/scl/fi/abc/x.mp4?rlkey=xyz&dl=0" });
    if (url.endsWith("/sharing/revoke_shared_link")) return json(null);
    if (url === "https://dl.example/file") {
      const s = +range![1], e = Math.min(+range![2], file.length - 1);
      return s >= file.length ? new Response(null, { status: 416 }) : new Response(file.slice(s, e + 1), { status: 206 });
    }
    if (url === "https://content.dropboxapi.com/2/files/download") return new Response(file, { status: 200, headers: { "content-length": String(file.length) } });
    if (url.startsWith("https://wrangler-review-stills.b-cdn.net/review/")) return new Response(file.slice(0, 2), { status: 206 });
    if (url.startsWith("https://ny.storage.bunnycdn.com/") && method === "DELETE") return new Response(null, { status: 200 });
    if (url.includes("/library/900001/videos/fetch")) return json({ id: "scrub-guid", success: true });
    if (url.includes("/library/900001/videos/scrub-guid") && method === "GET") return json({ status: 4, availableResolutions: "360p", storageSize: 5_000_000 });
    if (url.includes("/library/900001/videos/scrub-guid") && method === "DELETE") return json({ success: true });
    if (url === "https://vz-scrub.b-cdn.net/scrub-guid/play_360p.mp4") return new Response(new Uint8Array(2), { status: 206 });
    if (url.includes("video.bunnycdn.com/library/785477/videos/fetch")) return json({ id: "stream-guid", success: true });
    if (url.includes("video.bunnycdn.com/library/785477/videos/stream-guid")) return json({ success: true });
    if (url === "https://api.elevenlabs.io/v1/speech-to-text") return json({ language_code: "eng", words: [{ text: "Hello", start: 0.5, end: 0.9, type: "word", speaker_id: "speaker_0" }] });
    return json({ error_summary: `unexpected ${method} ${url}` }, 500);
  });
  return calls;
}

const scheduled = (t: ReturnType<typeof convexTest>) => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((s) => s.name));
/** Waits until everything already due has started and ended. finishInProgressScheduledFunctions alone misses what's due but
 *  hasn't started yet: on a busy machine the waveform's or the transcript's own run then saves a file in the middle of the
 *  test's, which trips convex-test ("Write outside of transaction"), not Convex. */
async function settled(t: ReturnType<typeof convexTest>) {
  for (;;) {
    await t.finishInProgressScheduledFunctions();
    const due = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).some((s) => s.state.kind === "inProgress" || (s.state.kind === "pending" && s.scheduledTime <= Date.now())));
    if (!due) return;
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("what a review export is", () => {
  test("H.264 + AAC with the index at the front passes, with its exact frame count; anything else says why", async () => {
    const good = fx("moov-start-long-audio.mp4");
    expect(await checkReviewExport(reader(good), good.length)).toMatchObject({ ok: true, frames: 49, fpsNum: 24000, fpsDen: 1001, width: 64, height: 36, audio: "aac" });
    const end = fx("moov-end-long-audio.mp4");
    expect(await checkReviewExport(reader(end), end.length)).toMatchObject({ ok: false, reason: expect.stringMatching(/index is at the end/) });
    const hevc = fx("hevc-start.mp4");
    expect(await checkReviewExport(reader(hevc), hevc.length)).toMatchObject({ ok: false, reason: expect.stringMatching(/H\.265|HEVC|hvc1/i) });
  });
  test("register names", () => {
    expect(registerName("00001_LCArizona_v4.mp4")).toEqual({ number: 1, shortTitle: "LCArizona", version: 4 });
    expect(registerName("00012_Spirit-Intro_V10.mov")).toEqual({ number: 12, shortTitle: "Spirit-Intro", version: 10 });
    expect(registerName("00003_Teaser.mp4")).toEqual({ number: 3, shortTitle: "Teaser", version: null });
    expect(registerName("0001_Short_v1.mp4")).toBeNull();
    expect(registerName("SpiritIntro_v4.mp4")).toBeNull();
    expect(registerName("00001 LCArizona v4.mp4")).toBeNull();
  });
});

describe("the folder decides, nothing is guessed (Dec 9: the register is paused)", () => {
  test("a file that isn't in a video's folder isn't picked up, whatever it's called, and says why", async () => {
    const { t, me, videoId } = await setup();
    const file = fx("moov-start-long-audio.mp4");
    const calls = fakeServices(file);
    const a = await drop(t, "Spirit Intro final.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: a })).result).toMatch(/^skipped: It isn't in a video's folder/);
    // A register name whose number doesn't exist, or whose version is already there, goes by its folder too.
    const b = await drop(t, "00042_Mystery_v1.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: b })).result).toMatch(/^skipped/);
    await t.run(async (ctx) => { await ctx.db.insert("versions", { videoId, number: 1, status: "ready", bunnyGuid: "g1", fileName: "00001_SpiritIntro_v1.mp4", startTimecode: "01:00:00:00", createdAt: 0 } as never); });
    const c = await drop(t, "00001_SpiritIntro_v1.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: c })).result).toMatch(/^skipped/);
    const rows = await t.run(async (ctx) => Promise.all([a, b, c].map((id) => ctx.db.get(id))));
    expect(rows.map((r) => r!.status)).toEqual(["skipped", "skipped", "skipped"]);
    for (const r of rows) expect(r!.reason).toMatch(/isn't in a video's folder \(Clients\/Client\/Project\/Video\/ or Projects\/Project\/Video\/\)/);
    // Nothing was shared, sent to Bunny or stored, no video was made, and nothing waits to be registered.
    expect(calls.some((c) => /sharing|bunnycdn|storage/.test(c.url))).toBe(false);
    expect(putLog).toHaveLength(0);
    expect((await t.run((ctx) => ctx.db.query("videos").collect())).length).toBe(1);
    expect(await me.query(api.dropbox.flagged, {})).toEqual([]);
  });
});

describe("a review export", () => {
  test("is copied into Bunny Storage as it is, plays from there, and then gets its transcript, waveform, Slack note and scrub copy", async () => {
    const { t, me, videoId } = await setup();
    const file = fx("moov-start-long-audio.mp4");
    const calls = fakeServices(file);
    const fileId = await drop(t, "00001_SpiritIntro_v3.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId })).result).toBe("copying a review export");
    // No share link and nothing sent to Bunny Stream.
    expect(calls.some((c) => c.url.includes("sharing") || c.url.includes("library/785477"))).toBe(false);
    let ver = (await t.run((ctx) => ctx.db.query("versions").first()))!;
    expect([ver.number, ver.source, ver.status, ver.bunnyGuid, ver.frameCount, ver.frameCountFrom, ver.fpsNum, ver.fpsDen, ver.width, ver.height]).toEqual([3, "file", "processing", "", 49, "file", 24000, 1001, 64, 36]);
    expect(ver.storagePath).toMatch(new RegExp(`^review/${videoId}/[0-9a-f]{16}/00001_SpiritIntro_v3\\.mp4$`));
    expect(await scheduled(t)).toContain("reviewFiles:copy");

    expect((await t.action(internal.reviewFiles.copy, { versionId: ver._id, dropboxPath: "/renders/00001_spiritintro_v3.mp4", size: file.length, attempt: 0 })).result).toMatch(/^copied/);
    // (convex-test also runs the copy the import scheduled; a second run finds it done and does nothing.)
    expect(putLog.length).toBeGreaterThanOrEqual(1);
    for (const p of putLog) expect(p).toEqual({ path: `/wrangler-review-stills/${ver.storagePath}`, bytes: file.length, length: String(file.length) });
    expect((await t.action(internal.reviewFiles.copy, { versionId: ver._id, dropboxPath: "/x", size: file.length, attempt: 0 })).result).toBe("already copied");
    ver = (await t.run((ctx) => ctx.db.get(ver._id)))!;
    expect([ver.status, ver.fileUrl, ver.storageBytes]).toEqual(["ready", `https://wrangler-review-stills.b-cdn.net/${ver.storagePath}`, file.length]);
    const names = await scheduled(t);
    for (const n of ["slack:versionReady", "transcribe:run", "waveform:run", "reviewFiles:startScrub"]) expect(names).toContain(n);

    // The page gets the file to play; no scrub copy or thumbnail yet.
    let v = (await me.query(api.library.video, { videoId }))!.versions[0];
    expect([v.source, v.fileUrl, v.scrub, v.thumbUrl]).toEqual(["file", ver.fileUrl, null, null]);

    // The scrub library fetches the stored render by URL and makes its 360p copy.
    expect((await t.action(internal.reviewFiles.startScrub, { versionId: ver._id })).result).toMatch(/^(scrub copy started|already has one)$/);
    expect((await t.action(internal.reviewFiles.startScrub, { versionId: ver._id })).result).toBe("already has one");
    expect(calls.find((c) => c.url.includes("/library/900001/videos/fetch"))!.body.url).toBe(ver.fileUrl);
    expect((await t.action(internal.reviewFiles.pollScrub, { versionId: ver._id })).result).toBe("scrub copy ready");
    v = (await me.query(api.library.video, { videoId }))!.versions[0];
    expect(v.scrub).toEqual({ mp4: "https://vz-scrub.b-cdn.net/scrub-guid/play_360p.mp4", hls: "https://vz-scrub.b-cdn.net/scrub-guid/playlist.m3u8" });
    expect([v.scrubStatus, v.thumbUrl, v.storageBytes]).toEqual(["ready", "https://vz-scrub.b-cdn.net/scrub-guid/thumbnail.jpg", file.length + 5_000_000]);
    const ov = await me.query(api.library.overview, {});
    expect(ov.videos[0].latest).toMatchObject({ isFile: true, thumbUrl: "https://vz-scrub.b-cdn.net/scrub-guid/thumbnail.jpg" });

    // Nov 28: the portal downloads the render's small copy itself and sends ElevenLabs the file, never a link (Bunny refuses
    // ElevenLabs' own downloader).
    await settled(t); // the runs the copy scheduled end first
    const before = calls.length;
    expect((await t.action(internal.transcribe.run, { versionId: ver._id, attempt: 0 })).result).toBe("done: 1 words");
    const stt = calls.slice(before).filter((c) => c.url.includes("elevenlabs"));
    expect(stt.length).toBeGreaterThanOrEqual(1); // (plus the run the copy scheduled, which convex-test also runs)
    for (const c of stt) expect([(c.body as FormData).get("source_url"), (c.body as FormData).get("cloud_storage_url"), (c.body as FormData).get("file") instanceof Blob]).toEqual([null, null, true]);
    expect(calls.slice(before).some((c) => c.url === "https://vz-scrub.b-cdn.net/scrub-guid/play_360p.mp4")).toBe(true);
    expect(calls.slice(before).some((c) => c.url.startsWith("https://wrangler-review-stills.b-cdn.net/") && !/Range/.test(""))).toBe(false);

    // Deleting the version removes the stored render and the scrub copy.
    await me.mutation(api.library.deleteVersion, { versionId: ver._id });
    const cleanup = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).filter((s) => s.name.includes("cleanup")).map((s) => (s.args[0] as { bunnyGuid: string | null }).bunnyGuid));
    expect(cleanup.sort()).toEqual([`scrub:scrub-guid`, `storage:${ver.storagePath}`].sort());
    for (const g of cleanup) await t.action(internal.stills.cleanup, { bunnyGuid: g, stillUrls: [] });
    // (convex-test runs the scheduled cleanups too, so each DELETE may appear twice.)
    expect([...new Set(calls.filter((c) => c.method === "DELETE").map((c) => c.url))].sort()).toEqual([
      `https://ny.storage.bunnycdn.com/wrangler-review-stills/${ver.storagePath}`,
      "https://video.bunnycdn.com/library/900001/videos/scrub-guid",
    ].sort());
  }, 30_000);

  test("cleanup never deletes outside review/ in the storage zone", async () => {
    const { t } = await setup();
    const calls = fakeServices(new Uint8Array(1));
    expect(await t.action(internal.stills.cleanup, { bunnyGuid: "storage:stills/2026/10/a.jpg", stillUrls: [] })).toMatchObject({ video: "kept" });
    expect(await t.action(internal.stills.cleanup, { bunnyGuid: "storage:review/../stills/a.jpg", stillUrls: [] })).toMatchObject({ video: "kept" });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  test("a .mov, or an MP4 with its index at the end, goes to Bunny Stream with the version number from its name", async () => {
    const { t } = await setup();
    const file = fx("moov-end-long-audio.mp4");
    const calls = fakeServices(file);
    const fileId = await drop(t, "00001_SpiritIntro_v2.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId })).result).toBe("imported");
    expect(calls.some((c) => c.url.includes("library/785477/videos/fetch"))).toBe(true);
    const ver = (await t.run((ctx) => ctx.db.query("versions").first()))!;
    expect([ver.number, ver.source ?? "stream", ver.bunnyGuid]).toEqual([2, "stream", "stream-guid"]);
    expect((await t.run((ctx) => ctx.db.get(fileId)))!.reason).toMatch(/Converted by Bunny \(not a review export: The index is at the end/);
    expect(putLog).toHaveLength(0);
  }, 20_000);

  test("a copy that keeps failing marks the version failed with the reason; earlier tries are retried", async () => {
    const { t } = await setup();
    const file = fx("moov-start-long-audio.mp4");
    fakeServices(file);
    const fileId = await drop(t, "00001_SpiritIntro_v1.mp4", file.length);
    await t.action(internal.dropbox.importFile, { fileId });
    const ver = (await t.run((ctx) => ctx.db.query("versions").first()))!;
    vi.stubGlobal("fetch", async () => new Response("nope", { status: 503 }));
    expect((await t.action(internal.reviewFiles.copy, { versionId: ver._id, dropboxPath: "/x", size: file.length, attempt: 0 })).result).toMatch(/^retrying: Dropbox download 503/);
    expect((await t.action(internal.reviewFiles.copy, { versionId: ver._id, dropboxPath: "/x", size: file.length, attempt: 2 })).result).toMatch(/^failed/);
    expect((await t.run((ctx) => ctx.db.get(ver._id)))).toMatchObject({ status: "failed", error: expect.stringMatching(/Couldn't copy the render/) });
  });
});

// R2 (Dec 9, Heston): a folder per video. Clients/<Client>/<Project>/<Video>/ and Projects/<Project>/<Video>/.
describe("R2: a file in a video's folder is that video's next version", () => {
  const inFolder = async (t: ReturnType<typeof convexTest>, path: string, size: number, rev = "r1") => {
    await t.mutation(internal.dropbox.recordFiles, { files: [{ pathLower: path.toLowerCase(), pathDisplay: path, rev, size }] });
    return (await t.run((ctx) => ctx.db.query("dropFiles").order("desc").first()))!._id;
  };
  const F = (display: string) => ({ pathLower: display.toLowerCase(), pathDisplay: display });
  const versions = (t: ReturnType<typeof convexTest>, videoId: string) => t.run(async (ctx) => (await ctx.db.query("versions").collect()).filter((x) => x.videoId === videoId).map((x) => x.number).sort((a, b) => a - b));

  test("R2.1 whatever the file is called; the portal's title stays; _vN is honoured when it's free; a project holds many videos", async () => {
    const { t, videoId } = await setup();
    const file = fx("moov-start-long-audio.mp4");
    fakeServices(file);
    // The project made on the site is matched by its folder; the video already called Spirit Intro takes its folder.
    await t.mutation(internal.dropbox.recordFolders, { folders: [F("/Projects/26122 Spirit Days"), F("/Projects/26122 Spirit Days/Spirit Intro"), F("/Projects/26122 Spirit Days/Recap")], gone: [] });
    const vids = await t.run((ctx) => ctx.db.query("videos").collect());
    expect(vids.map((x) => [x.title, x.dropboxFolder]).sort()).toEqual([["Recap", "/projects/26122 spirit days/recap"], ["Spirit Intro", "/projects/26122 spirit days/spirit intro"]]);
    const recap = vids.find((x) => x.title === "Recap")!._id;

    const a = await inFolder(t, "/Projects/26122 Spirit Days/Spirit Intro/Totally Different Name FINAL.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: a })).result).toBe("copying a review export");
    const b = await inFolder(t, "/Projects/26122 Spirit Days/Spirit Intro/Cut_v5.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: b })).result).toBe("copying a review export");
    const c = await inFolder(t, "/Projects/26122 Spirit Days/Spirit Intro/another.mp4", file.length);
    await t.action(internal.dropbox.importFile, { fileId: c });
    const d = await inFolder(t, "/Projects/26122 Spirit Days/Spirit Intro/again_v5.mp4", file.length); // v5 is taken: the next number
    await t.action(internal.dropbox.importFile, { fileId: d });
    expect(await versions(t, videoId)).toEqual([1, 5, 6, 7]);
    // The other video in the same project gets its own versions.
    const e = await inFolder(t, "/Projects/26122 Spirit Days/Recap/recap.mp4", file.length);
    await t.action(internal.dropbox.importFile, { fileId: e });
    expect(await versions(t, recap)).toEqual([1]);
    // A file's name never renames the video, and no extra video was made.
    const after = await t.run((ctx) => ctx.db.query("videos").collect());
    expect(after.map((x) => x.title).sort()).toEqual(["Recap", "Spirit Intro"]);
    // The same path saved again (a new revision) is the next version.
    const f = await inFolder(t, "/Projects/26122 Spirit Days/Recap/recap.mp4", file.length, "r2");
    vi.stubGlobal("fetch", ((orig) => async (i: string | URL | Request, init?: RequestInit) => {
      const url = typeof i === "string" ? i : i instanceof URL ? i.toString() : i.url;
      return url.endsWith("/files/get_metadata") ? new Response(JSON.stringify({ ".tag": "file", rev: "r2", size: file.length }), { status: 200, headers: { "content-type": "application/json" } }) : orig(i, init);
    })(globalThis.fetch));
    await t.action(internal.dropbox.importFile, { fileId: f });
    expect(await versions(t, recap)).toEqual([1, 2]);
  }, 30_000);

  test("R2.2 loose in a project's folder, or deeper than a video's folder: not picked up, with the reason", async () => {
    const { t } = await setup();
    const file = fx("moov-start-long-audio.mp4");
    const calls = fakeServices(file);
    await t.mutation(internal.dropbox.recordFolders, { folders: [F("/Projects/26122 Spirit Days"), F("/Projects/26122 Spirit Days/Spirit Intro")], gone: [] });
    const loose = await inFolder(t, "/Projects/26122 Spirit Days/loose.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: loose })).result).toMatch(/^skipped: It's loose in a project's folder/);
    const deep = await inFolder(t, "/Projects/26122 Spirit Days/Spirit Intro/old/deep.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: deep })).result).toMatch(/^skipped: It's in a folder inside a video's folder/);
    const scratch = await inFolder(t, "/Projects/26122 Spirit Days/_scratch/x.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: scratch })).result).toMatch(/^skipped: It isn't in a video's folder/);
    expect((await t.run((ctx) => ctx.db.query("versions").collect())).length).toBe(0);
    expect(calls.some((c) => /sharing|bunnycdn|storage/.test(c.url))).toBe(false);
    // Settings › Dropbox lists them with why.
    expect((await t.run(async (ctx) => (await ctx.db.query("dropFiles").collect()).map((r) => r.status)))).toEqual(["skipped", "skipped", "skipped"]);
  });

  test("R2.3 a file in a folder the portal hasn't made a video for makes the video; one whose project isn't known waits, then is left", async () => {
    const { t } = await setup();
    const file = fx("moov-start-long-audio.mp4");
    fakeServices(file);
    await t.mutation(internal.dropbox.recordFolders, { folders: [F("/Projects/26122 Spirit Days")], gone: [] });
    const a = await inFolder(t, "/Projects/26122 Spirit Days/Teaser Cut/t.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: a })).result).toBe("copying a review export");
    const teaser = (await t.run((ctx) => ctx.db.query("videos").collect())).find((x) => x.title === "Teaser Cut")!;
    expect(teaser.dropboxFolder).toBe("/projects/26122 spirit days/teaser cut");
    expect(await versions(t, teaser._id)).toEqual([1]);
    const b = await inFolder(t, "/Projects/Nobody Knows/Vid/a.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: b })).result).toBe("waiting for its folder");
    expect(await t.run((ctx) => ctx.db.get(b))).toMatchObject({ status: "waiting", checks: 1 });
    await t.run((ctx) => ctx.db.patch(b, { checks: 9 }));
    expect((await t.action(internal.dropbox.importFile, { fileId: b })).result).toMatch(/^skipped/);
  }, 20_000);

  test("R2.4 a render still named for the register goes to its number's video, wherever it's saved", async () => {
    const { t, videoId } = await setup();
    const file = fx("moov-start-long-audio.mp4");
    fakeServices(file);
    await t.mutation(internal.dropbox.recordFolders, { folders: [F("/Projects/26122 Spirit Days"), F("/Projects/26122 Spirit Days/Recap")], gone: [] });
    const a = await inFolder(t, "/Projects/26122 Spirit Days/Recap/00001_SpiritIntro_v4.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: a })).result).toBe("copying a review export");
    expect(await versions(t, videoId)).toEqual([4]);
    // A name that only looks like the register's (it has a space in it): the folder decides.
    const b = await inFolder(t, "/Projects/26122 Spirit Days/Recap/00001_SpiritIntro_v4 copy.mp4", file.length);
    await t.action(internal.dropbox.importFile, { fileId: b });
    const recap = (await t.run((ctx) => ctx.db.query("videos").collect())).find((x) => x.title === "Recap")!._id;
    expect(await versions(t, recap)).toEqual([1]);
    // A true register name whose version is already there (review: this half wasn't exercised): the folder decides
    // too. Saved in another video's folder, it's that video's v4 (free there); the register's video keeps one v4.
    await t.mutation(internal.dropbox.recordFolders, { folders: [F("/Projects/26122 Spirit Days/Teaser")], gone: [] });
    const c = await inFolder(t, "/Projects/26122 Spirit Days/Teaser/00001_SpiritIntro_v4.mp4", file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: c })).result).toBe("copying a review export");
    const teaser = (await t.run((ctx) => ctx.db.query("videos").collect())).find((x) => x.title === "Teaser")!._id;
    expect(await versions(t, teaser)).toEqual([4]);
    expect(await versions(t, videoId)).toEqual([4]);
  }, 20_000);

  test("R2.5 a file that only moved (its folder was renamed, or it was dragged elsewhere) isn't a new render", async () => {
    const { t, videoId } = await setup();
    const file = fx("moov-start-long-audio.mp4");
    fakeServices(file);
    await t.mutation(internal.dropbox.recordFolders, { folders: [F("/Projects/26122 Spirit Days"), F("/Projects/26122 Spirit Days/Spirit Intro")], gone: [] });
    const old = "/Projects/26122 Spirit Days/Spirit Intro/cut.mp4";
    await t.mutation(internal.dropbox.recordFiles, { files: [{ ...F(old), rev: "r1", size: file.length, id: "id:file1", contentHash: "h1" }] });
    const row = (await t.run((ctx) => ctx.db.query("dropFiles").first()))!._id;
    await t.action(internal.dropbox.importFile, { fileId: row });
    expect(await versions(t, videoId)).toEqual([1]);
    // The folder is renamed in Dropbox: the same file arrives at a new path (and the old path as deleted).
    const now = "/Projects/26122 Spirit Days/Spirit Intro 2026/cut.mp4";
    // (Review H2: with a new revision, which a move may give it. Its id and what's in it are what count.)
    expect(await t.mutation(internal.dropbox.recordFiles, { files: [{ ...F(now), rev: "r2", size: file.length, id: "id:file1", contentHash: "h1" }] })).toBe(0);
    await t.mutation(internal.dropbox.recordRemoved, { pathsLower: ["/projects/26122 spirit days/spirit intro"] });
    const rows = await t.run((ctx) => ctx.db.query("dropFiles").collect());
    expect(rows.map((r) => [r.pathDisplay, r.status])).toEqual([[now, "imported"]]);
    expect((await t.run((ctx) => ctx.db.query("versions").first()))!.dropboxPath).toBe(now);
    expect(await versions(t, videoId)).toEqual([1]);
    // With no id to go by (a file from before ids were kept): the same name and size in the same video's folder is the
    // same render, so it's never imported a second time and no "new cut" email goes out.
    await t.mutation(internal.dropbox.recordFolders, { folders: [F("/Projects/26122 Spirit Days/Spirit Intro 2026")], gone: ["/projects/26122 spirit days/spirit intro"] });
    await t.run(async (ctx) => { for (const r of await ctx.db.query("dropFiles").collect()) await ctx.db.delete(r._id); });
    const again = await inFolder(t, now, file.length);
    expect((await t.action(internal.dropbox.importFile, { fileId: again })).result).toMatch(/^skipped: Already on the portal as v1/);
    expect(await versions(t, videoId)).toEqual([1]);
    // Review H2: what's in the file decides. A copy of a render already on the portal, under another name and with
    // its own id, in the same video's folder: the same content, so not a second version.
    await t.run(async (ctx) => { const r = (await ctx.db.get(again))!; await ctx.db.patch(again, { status: "imported", contentHash: "h1", versionId: (await ctx.db.query("versions").first())!._id, reason: undefined }); void r; });
    await t.mutation(internal.dropbox.recordFiles, { files: [{ ...F("/Projects/26122 Spirit Days/Spirit Intro 2026/cut copy.mp4"), rev: "r1", size: file.length, id: "id:file2", contentHash: "h1" }] });
    const copy = (await t.run((ctx) => ctx.db.query("dropFiles").order("desc").first()))!._id;
    expect((await t.action(internal.dropbox.importFile, { fileId: copy })).result).toMatch(/^skipped: Already on the portal as v1 \(the same file\)/);
    expect(await versions(t, videoId)).toEqual([1]);
    // The same id with different content at a new path IS a new render (a copy that was re-exported).
    expect(await t.mutation(internal.dropbox.recordFiles, { files: [{ ...F("/Projects/26122 Spirit Days/Spirit Intro 2026/cut b.mp4"), rev: "r9", size: file.length + 1, id: "id:file1", contentHash: "h2" }] })).toBe(1);
  }, 20_000);
});
