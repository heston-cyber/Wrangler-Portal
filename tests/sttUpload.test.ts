// @vitest-environment node
// Dec 16 (site watch: transcribe.run ran out of its 512 MB): the file goes to the speech-to-text service as it downloads,
// never held whole. These run the real uploader (node:http) against a local server.
//   M1 a 300 MB file goes through with a small, flat memory use (the old way held about six times the file: 1.8 GB)
//   B1 a 65 MB render (the size that crashed) arrives byte for byte, framed as multipart, with an exact Content-Length
//   B2 with no known size it goes out chunked and still arrives whole
//   L1 over the limit: refused before anything is sent when the size is known, stopped part-way when it isn't
//   E1 a download that ends short, fails, or stalls is reported (never a hang), and a server that answers early (an error) is heard
import { createServer, type IncomingMessage, type Server } from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { bodyChunks, postMultipart, TOO_BIG } from "../convex/lib/sttUpload";

const MB = 1024 * 1024;
const servers: Server[] = [];
afterEach(() => { while (servers.length) servers.pop()!.close(); });

/** A local stand-in for ElevenLabs. `onRequest` sees each request; by default it reads the body to the end and answers 200. */
async function stand(onRequest?: (req: IncomingMessage, res: import("node:http").ServerResponse) => void) {
  const seen = { bytes: 0, hash: createHash("sha256"), headers: {} as IncomingMessage["headers"], chunks: [] as Buffer[], keep: false, hits: 0 };
  const srv = createServer((req, res) => {
    seen.hits++;
    seen.headers = req.headers;
    if (onRequest) return onRequest(req, res);
    req.on("data", (d: Buffer) => { seen.bytes += d.length; if (seen.keep) seen.chunks.push(d); else seen.hash.update(d); });
    req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ language_code: "eng", words: [] })); });
  });
  servers.push(srv);
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1/speech-to-text`, seen };
}

/** `total` bytes of a repeating pattern, 64 KB at a time (made only as the upload asks for them). */
async function* pattern(total: number, hash?: ReturnType<typeof createHash>): AsyncGenerator<Uint8Array> {
  const block = new Uint8Array(65536);
  for (let i = 0; i < block.length; i++) block[i] = (i * 31 + 7) & 255;
  for (let sent = 0; sent < total;) {
    const n = Math.min(block.length, total - sent);
    const chunk = block.slice(0, n);
    hash?.update(chunk);
    sent += n;
    yield chunk;
  }
}

const fields = { model_id: "scribe_v2", timestamps_granularity: "word", diarize: "true", tag_audio_events: "false" };
const opts = { maxBytes: 900_000_000, deadlineMs: 60_000 };

describe("the upload doesn't hold the file", () => {
  test("M1: 300 MB goes through with memory use far below the file's size", async () => {
    const { url, seen } = await stand();
    const base = process.memoryUsage().rss;
    let peak = base;
    const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 5);
    const r = await postMultipart(url, { "xi-api-key": "k" }, fields, { name: "cut.mp4", type: "video/mp4", size: 300 * MB, body: pattern(300 * MB) }, opts);
    clearInterval(timer);
    peak = Math.max(peak, process.memoryUsage().rss);
    expect(r.status).toBe(200);
    expect(seen.bytes).toBeGreaterThan(300 * MB);
    const grew = Math.round((peak - base) / MB);
    // The old way needed about 6 x 300 = 1,800 MB. This stays around 50-100 MB (the runtime's own slack), so 200 is a clear line.
    expect(grew).toBeLessThan(200);
  }, 60_000);
});

describe("what arrives", () => {
  test("B1: a 65 MB render arrives byte for byte, as multipart with an exact Content-Length and the key", async () => {
    const { url, seen } = await stand();
    seen.keep = true;
    const want = createHash("sha256");
    const size = 65 * MB + 123;
    const r = await postMultipart(url, { "xi-api-key": "secret-key" }, fields, { name: "render.mp4", type: "video/mp4", size, body: pattern(size, want) }, opts);
    expect(r).toMatchObject({ status: 200 });
    expect(JSON.parse(r.text).language_code).toBe("eng");
    const body = Buffer.concat(seen.chunks);
    expect(seen.headers["xi-api-key"]).toBe("secret-key");
    expect(seen.headers["content-length"]).toBe(String(body.length));
    expect(seen.headers["transfer-encoding"]).toBeUndefined();
    const boundary = /boundary=(.+)$/.exec(String(seen.headers["content-type"]))![1];
    const text = body.subarray(0, 600).toString("latin1");
    // The fields come first, the file last.
    expect(text.indexOf('name="model_id"')).toBeLessThan(text.indexOf('name="timestamps_granularity"'));
    expect(text).toContain('name="model_id"\r\n\r\nscribe_v2\r\n');
    expect(text).toContain('name="diarize"\r\n\r\ntrue\r\n');
    const marker = Buffer.from('name="file"; filename="render.mp4"\r\nContent-Type: video/mp4\r\n\r\n');
    const at = body.indexOf(marker);
    expect(at).toBeGreaterThan(0);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    expect(body.subarray(body.length - tail.length).equals(tail)).toBe(true);
    const file = body.subarray(at + marker.length, body.length - tail.length);
    expect(file.length).toBe(size);
    expect(createHash("sha256").update(file).digest("hex")).toBe(want.digest("hex"));
  }, 60_000);

  test("B2: with no known size it goes out chunked and still arrives whole", async () => {
    const { url, seen } = await stand();
    const want = createHash("sha256");
    const r = await postMultipart(url, {}, fields, { name: "cut.mp4", type: "video/mp4", size: null, body: pattern(5 * MB, want) }, opts);
    expect(r.status).toBe(200);
    expect(seen.headers["transfer-encoding"]).toBe("chunked");
    expect(seen.headers["content-length"]).toBeUndefined();
    expect(seen.bytes).toBeGreaterThan(5 * MB);
  });

  test("a response body can be read as chunks and stops the download when the reader stops early", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) { c.enqueue(new Uint8Array(10)); },
      cancel() { cancelled = true; },
    });
    let n = 0;
    for await (const c of bodyChunks(stream)) { n += c.length; if (n >= 30) break; }
    expect(n).toBe(30);
    expect(cancelled).toBe(true);
    for await (const _ of bodyChunks(null)) throw new Error("nothing to read");
  });
});

describe("the size limit", () => {
  test("L1: a known size over the limit is refused before anything is sent", async () => {
    const { url, seen } = await stand();
    await expect(postMultipart(url, {}, fields, { name: "x.mp4", type: "video/mp4", size: 900_000_001, body: pattern(10) }, opts)).rejects.toThrow(TOO_BIG);
    expect(seen.hits).toBe(0);
  });

  test("L1: with no known size, a file that runs past the limit is stopped part-way", async () => {
    const { url, seen } = await stand();
    await expect(postMultipart(url, {}, fields, { name: "x.mp4", type: "video/mp4", size: null, body: pattern(20 * MB) }, { maxBytes: 5 * MB, deadlineMs: 30_000 })).rejects.toThrow(/too big to transcribe/);
    expect(seen.bytes).toBeLessThan(8 * MB);
  });
});

describe("when things go wrong", () => {
  test("E1: a download that ends before its declared size is an error, not a hang", async () => {
    const { url } = await stand();
    await expect(postMultipart(url, {}, fields, { name: "x.mp4", type: "video/mp4", size: 1000, body: pattern(500) }, opts)).rejects.toThrow(/ended before the whole file/);
  });

  test("E1: a download that fails part-way reports why", async () => {
    const { url } = await stand();
    async function* broken(): AsyncGenerator<Uint8Array> { yield new Uint8Array(1000); throw new Error("Bunny hung up."); }
    await expect(postMultipart(url, {}, fields, { name: "x.mp4", type: "video/mp4", size: 5000, body: broken() }, opts)).rejects.toThrow("Bunny hung up.");
  });

  test("E1: a download that stalls is given up on at the deadline", async () => {
    const { url } = await stand();
    async function* stalled(): AsyncGenerator<Uint8Array> { yield new Uint8Array(1000); await new Promise(() => {}); }
    const t = Date.now();
    await expect(postMultipart(url, {}, fields, { name: "x.mp4", type: "video/mp4", size: 5000, body: stalled() }, { maxBytes: 1e9, deadlineMs: 300 })).rejects.toThrow(/took too long/);
    expect(Date.now() - t).toBeLessThan(3000);
  });

  test("E1: a server that answers early (a 401 before the upload ends) is heard, not a broken-pipe error", async () => {
    const { url } = await stand((req, res) => {
      res.writeHead(401, { "content-type": "application/json", connection: "close" });
      res.end(JSON.stringify({ detail: { status: "invalid_api_key" } }), () => req.destroy());
    });
    const r = await postMultipart(url, {}, fields, { name: "x.mp4", type: "video/mp4", size: 200 * MB, body: pattern(200 * MB) }, opts);
    expect(r.status).toBe(401);
    expect(r.text).toContain("invalid_api_key");
  }, 30_000);

  test("E1: a server that can't be reached is an error", async () => {
    const { url } = await stand();
    servers.pop()!.close();
    await expect(postMultipart(url.replace(/:\d+\//, ":1/"), {}, fields, { name: "x.mp4", type: "video/mp4", size: 10, body: pattern(10) }, opts)).rejects.toThrow();
  });
});
