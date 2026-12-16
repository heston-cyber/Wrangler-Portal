"use node";
// Sends a file to a speech-to-text service as a multipart upload WITHOUT holding the file in memory (Dec 16, site watch:
// transcribe.run ran out of its 512 MB). The old way downloaded the whole MP4, copied it into a Blob and then into a
// FormData: about six times the file's size at once, so anything over ~50 MB crashed. Here the download is piped straight
// into the request, a chunk at a time, with the request's own back-pressure, so memory stays flat at any size.
//
// Why node:https and not fetch: Node's fetch (undici) reads a streamed request body into memory in full before it sends
// (measured Dec 16: a 600 MB stream peaked at 660 MB), so piping a download into fetch saves nothing.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { randomBytes } from "node:crypto";
import { once } from "node:events";

export const TOO_BIG = "The cut is too big to transcribe in one go.";

export type UploadFile = {
  name: string;
  type: string;
  /** Bytes the body will hold (from Content-Length). null = not known: the upload then goes out chunked. */
  size: number | null;
  body: AsyncIterable<Uint8Array>;
};

/** A fetch response's body as chunks (read with a reader: the stream types here don't promise async iteration). Stops the download if the reader stops early. */
export async function* bodyChunks(body: ReadableStream<Uint8Array> | null): AsyncGenerator<Uint8Array> {
  if (!body) return;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (value) yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export type PostResult = { status: number; text: string };

/**
 * POSTs multipart/form-data: `fields` first, then the file as the last part. Resolves with the response (any status,
 * including an error answer the server gave before the upload finished). Rejects, with a message safe to show, when the
 * file is over `maxBytes`, ends short of its declared size, can't be read, or the whole thing takes longer than
 * `deadlineMs`. Never keeps more than a few chunks in memory.
 */
export async function postMultipart(
  url: string,
  headers: Record<string, string>,
  fields: Record<string, string>,
  file: UploadFile,
  opts: { maxBytes: number; deadlineMs: number },
): Promise<PostResult> {
  const u = new URL(url);
  const boundary = `----wrangler${randomBytes(12).toString("hex")}`;
  const enc = new TextEncoder();
  const head = enc.encode(
    Object.entries(fields).map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join("")
    + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  if (file.size !== null && file.size > opts.maxBytes) throw new Error(TOO_BIG);

  const reqHeaders: Record<string, string> = { ...headers, "content-type": `multipart/form-data; boundary=${boundary}` };
  if (file.size !== null) reqHeaders["content-length"] = String(head.length + file.size + tail.length);

  return await new Promise<PostResult>((resolve, reject) => {
    let finished = false;
    let responded = false;
    const finish = (fn: () => void) => { if (finished) return; finished = true; clearTimeout(timer); fn(); };
    const fail = (e: unknown) => finish(() => reject(e instanceof Error ? e : new Error(String(e))));

    const req = (u.protocol === "http:" ? httpRequest : httpsRequest)(u, { method: "POST", headers: reqHeaders }, (res) => {
      responded = true;
      const parts: Buffer[] = [];
      res.on("data", (d: Buffer) => parts.push(d));
      res.on("end", () => { finish(() => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString("utf8") })); req.destroy(); });
      res.on("error", fail);
    });
    // The server may answer (say a 401) and hang up while we are still sending; its answer is what matters then.
    req.on("error", (e) => { if (!responded) fail(e); });
    const timer = setTimeout(() => { req.destroy(); fail(new Error("Sending the file took too long.")); }, opts.deadlineMs);

    const send = async () => {
      // Waits for the socket to take more, or for the request to end (answered, failed or timed out).
      const room = async () => {
        if (finished || responded || req.destroyed) return;
        const stop = new AbortController(); // so the listener that didn't win doesn't stay behind
        try { await Promise.race([once(req, "drain", { signal: stop.signal }), once(req, "close", { signal: stop.signal })]); }
        catch (e) { if (!responded && !finished) throw e; }
        finally { stop.abort(); }
      };
      let n = 0;
      if (!req.write(head)) await room();
      for await (const chunk of file.body) {
        if (finished || responded) break; // answered early (an error, usually): stop sending
        n += chunk.length;
        if (n > opts.maxBytes) throw new Error(TOO_BIG);
        if (!req.write(chunk)) await room();
      }
      if (finished || responded) return;
      if (file.size !== null && n !== file.size) throw new Error("The download ended before the whole file arrived.");
      req.end(tail);
    };
    send().catch((e) => { if (responded) return; req.destroy(); fail(e); });
  });
}
