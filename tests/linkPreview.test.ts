// @vitest-environment node
// C-181: an address in a message, opened by the server for its card (lib/linkTags.ts, lib/safeFetch.ts).
//   LP1  which addresses are looked at at all
//   LP2  only public addresses are ever connected to, whatever the name says and whenever it changes its answer
//   LP3  redirects are checked each time; size, time, kind and packed answers have limits
//   LP4  a card is plain text; a picture is what its first bytes say
// LP2 and LP3 run against a real HTTPS server on this machine, reached only because the test hands in its own lookup.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createServer as tlsServer, type Server as TlsServer } from "node:tls";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { cardOf, cardOfOembed, linkIn, mayLook, oembedOf, okUrl, pictureSize, pictureType, plain, showable } from "../convex/lib/linkTags";
import { guarded, isPublic, safeGet } from "../convex/lib/safeFetch";

describe("LP1: which addresses", () => {
  test("only https, a public name, the usual port and no sign-in", () => {
    for (const u of ["https://vimeo.com/1", "https://www.bbc.co.uk/news?id=2#top", "https://xn--bcher-kva.example.org/"]) expect(okUrl(u), u).toBeTruthy();
    for (const u of ["http://vimeo.com/1", "ftp://vimeo.com", "javascript:alert(1)", "file:///etc/passwd", "https://vimeo.com:8443/", "https://a:b@vimeo.com/", "https://a@vimeo.com/", "https://localhost/", "https://localhost./",
      "https://127.0.0.1/", "https://127.1/", "https://2130706433/", "https://0x7f.0.0.1/", "https://0177.0.0.1/", "https://169.254.169.254/latest/meta-data/", "https://[::1]/", "https://[::ffff:10.0.0.1]/", "https://[fd00::1]/",
      "https://router/", "https://db.internal/", "https://nas.local/", "https://x.localhost/", "https://1.0.0.10.in-addr.arpa/", "https://metadata.google.internal/", "https://１２７.0.0.1/", "https://", "nope", `https://a.com/${"x".repeat(2100)}`]) expect(okUrl(u), u).toBeNull();
    expect(okUrl("https://a.com/x#secret")!.href).toBe("https://a.com/x"); expect(okUrl("https://a.com./x")!.href).toBe("https://a.com/x"); expect(mayLook("https://a.com/x")).toBeTruthy();
  });
  test("the first one in a message, without what ends the sentence; never the portal's own, nor one with a key in it", () => {
    expect(linkIn("See (https://vimeo.com/123), ok?")).toBe("https://vimeo.com/123");
    expect(linkIn("https://youtu.be/abc?t=30 and https://b.com")).toBe("https://youtu.be/abc?t=30");
    for (const s of ["", "no links", "http://a.com/x", "https://app.wranglerportal.com/v/1", "https://wranglerportal.com", "https://brave-cat-1.convex.site/fl/x/1/y/z", "https://a.com/reset?token=1", "https://a.com/magic/xyz", "https://a.com/?sig=1", "https://a.com/unsubscribe/9", "https://a.com/x#access_token=1"]) expect(linkIn(s), s).toBeNull();
    for (const s of ["https://a.com/unsubscribe?id=9", "https://a.com/verify?t=abc", "https://a.com/confirm-email/abc", "https://a.com/reset-password/abc", "https://a.com/magic-link/abc", "https://a.com/activate/abc", "https://a.com/?api_key=1", "https://a.com/?id_token=1",
      "https://a.com/?session_id=1", "https://a.com/?X-Amz-Signature=1", "https://a.com/?%74oken=1", "https://a.com/%72eset/abc?x=%E9", "https://a.com/invites/abc", "https://a.com/invitation/abc", "https://pwpush.com/p/abc", "https://u1.ct.sendgrid.net/ls/x", "https://app.wranglerportal.com./s/abc", "https://x.convex.site./fl/1"]) expect(linkIn(s), s).toBeNull();
    for (const s of ["https://a.com/keynote/2026", "https://a.com/passengers", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://a.com/clicks-and-mortar", "https://a.com/authors/9"]) expect(linkIn(s), s).toBe(s);
    expect(linkIn("https://site.org/app#/page/2")).toBe("https://site.org/app#/page/2"); // the card leads where they meant
    const t0 = Date.now(); linkIn(`https://${"a.".repeat(50_000)}`); linkIn("https://".repeat(20_000)); expect(Date.now() - t0).toBeLessThan(500);
  });
});

test("LP2: which numbers are public", () => {
  for (const ip of ["8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "100.63.0.1", "2606:4700::1111", "2a00:1450:4009::200e"]) expect(isPublic(ip), ip).toBe(true);
  for (const ip of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.9.9.9", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "192.0.0.8", "198.18.0.1", "224.0.0.1", "240.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "fe80::1", "fe80::1%eth0", "fc00::1", "fd12::1", "ff02::1", "64:ff9b::7f00:1", "2001::1", "2001:db8::1", "2002:7f00:1::", "nope", ""]) expect(isPublic(ip), ip).toBe(false);
});

let server: Server, port = 0, ca = "", dir = "";
const asked: string[] = [];
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "lp-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"), "-subj", "/CN=site.test.org", "-addext", "subjectAltName=DNS:*.test.org"], { stdio: "ignore" });
  ca = readFileSync(join(dir, "c.pem"), "utf8");
  server = createServer({ key: readFileSync(join(dir, "k.pem")), cert: ca }, (req, res) => {
    asked.push(`${req.headers.host} ${req.url}`);
    const go = (to: string) => { res.writeHead(302, { location: to, "set-cookie": "a=1" }); res.end(); };
    const html = (b: string | Buffer, more = {}) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...more }); res.end(b); };
    if (req.url === "/ok") html(`<title>Hi</title>${JSON.stringify(req.headers)}`);
    else if (req.url === "/hop") go("/ok");
    else if (req.url === "/loop") go("/loop");
    else if (req.url === "/inside") go("https://169.254.169.254/latest/meta-data/");
    else if (req.url === "/inside2") go("https://secret.test.org/ok");
    else if (req.url === "/plain") go("http://site.test.org/ok");
    else if (req.url === "/file") go("file:///etc/passwd");
    else if (req.url === "/keyed") go("/reset?token=one-time");
    else if (req.url === "/ours") go("https://app.wranglerportal.com/s/abc");
    else if (req.url === "/gzip") html(gzipSync("x".repeat(9_000_000)), { "content-encoding": "gzip" });
    else if (req.url === "/endless") { res.writeHead(200, { "content-type": "text/html" }); const h = setInterval(() => res.write("y".repeat(65_536)), 1); res.on("close", () => clearInterval(h)); }
    else if (req.url === "/slow") { res.writeHead(200, { "content-type": "text/html" }); res.write("<title>S"); }
    else if (req.url === "/silent") { /* never answers */ }
    else if (req.url === "/png") { res.writeHead(200, { "content-type": "image/png" }); res.end(PNG); }
    else if (req.url === "/exe") { res.writeHead(200, { "content-type": "application/x-msdownload" }); res.end("MZ"); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });

/** Names as this test's own lookup answers them: "secret" and "turns" are checked by the real rule, the rest let in to this machine. */
const lookups: string[] = [];
const via = () => ({ port, ca, lookup: ((host: string, o: { all?: boolean }, done: never) => {
  lookups.push(host);
  if (/^(secret|turns|mixed|nobody)\./.test(host)) { guarded((h, d) => d(null, h.startsWith("nobody") ? [] : h.startsWith("mixed") ? [{ address: "8.8.8.8", family: 4 }, { address: "127.0.0.1", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]))(host, o as never, done); return; }
  (done as (e: null, a: unknown, f?: number) => void)(null, o.all ? [{ address: "127.0.0.1", family: 4 }] : "127.0.0.1", 4);
}) as never });
const get = (url: string, more: object = {}) => safeGet(url, { types: /^text\/html/i, max: 200_000, part: true, until: AbortSignal.timeout(3000), via: via(), ...more });
const text = (r: Awaited<ReturnType<typeof get>>) => (r ? Buffer.from(r.body).toString() : null);

describe("LP2, LP3: opening one", () => {
  test("a page, without telling it who asked", async () => {
    const r = text(await get("https://site.test.org/ok"))!;
    expect(r).toMatch(/<title>Hi/); expect(r).toMatch(/LinkPreview\/1\.0/); expect(r).not.toMatch(/cookie|authorization|referer|forwarded|wrangler/i);
  });
  test("a name with any address that isn't public is never connected to", async () => {
    const n = asked.length;
    for (const h of ["secret", "turns", "mixed", "nobody"]) expect(await get(`https://${h}.test.org/ok`), h).toBeNull();
    expect(asked).toHaveLength(n);
    expect(await safeGet("https://localhost/ok", { types: /./, max: 10, until: AbortSignal.timeout(2000), via: via() })).toBeNull();
    // The name is looked up by the connection itself, once: there's no second answer to swap in.
    lookups.length = 0; await get("https://site.test.org/ok"); expect(lookups).toEqual(["site.test.org"]);
  });
  test("redirects: followed at most three times, each checked, cookies never carried", async () => {
    expect(text(await get("https://site.test.org/hop"))).toMatch(/<title>Hi/); expect(text(await get("https://site.test.org/hop"))).not.toMatch(/a=1/);
    asked.length = 0; expect(await get("https://site.test.org/loop")).toBeNull(); expect(asked).toHaveLength(4);
    asked.length = 0;
    for (const p of ["inside", "inside2", "plain", "file", "keyed", "ours"]) expect(await get(`https://site.test.org/${p}`), p).toBeNull();
    expect(asked).toEqual(["inside", "inside2", "plain", "file", "keyed", "ours"].map((p) => `site.test.org /${p}`));
  });
  test("limits: size, time, kind, packed", async () => {
    expect((await get("https://site.test.org/endless"))!.body).toHaveLength(200_000); // a page: its first part
    expect(await get("https://site.test.org/endless", { part: false })).toBeNull();
    expect(await get("https://site.test.org/gzip")).toBeNull();
    for (const p of ["slow", "silent"]) { const t0 = Date.now(); expect(await get(`https://site.test.org/${p}`, { until: AbortSignal.timeout(400) })).toBeNull(); expect(Date.now() - t0).toBeLessThan(1500); }
    for (const p of ["exe", "png", "missing"]) expect(await get(`https://site.test.org/${p}`), p).toBeNull();
    expect((await get("https://site.test.org/png", { types: /^image\//, part: false }))!.body).toHaveLength(11);
    expect(await safeGet("https://site.test.org/ok", { types: /./, max: 99, until: AbortSignal.timeout(2000), via: { ...via(), ca: undefined } })).toBeNull(); // a certificate nobody vouches for
  });
});

test("LP3: a site that answers in a way that is no answer doesn't keep the server waiting", async () => {
  let s: TlsServer | null = null;
  for (const said of ["HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n", "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 99\r\n\r\nshort", "garbage\r\n\r\n", ""]) {
    s = tlsServer({ key: readFileSync(join(dir, "k.pem")), cert: ca }, (c) => { c.on("error", () => undefined); c.once("data", () => c.end(said)); });
    await new Promise<void>((r) => s!.listen(0, "127.0.0.1", r));
    const t0 = Date.now(), r = await safeGet("https://site.test.org/x", { types: /./, max: 1000, until: AbortSignal.timeout(1500), via: { ...via(), port: (s.address() as AddressInfo).port } });
    expect(r, said).toBeNull(); expect(Date.now() - t0).toBeLessThan(2500);
    s.close();
  }
});

describe("LP4: what's kept", () => {
  test("a page's title, line and picture, as plain text", () => {
    const at = "https://site.org/a/b";
    expect(cardOf(`<html><head><title>Plain</title><meta property="og:title" content="A &amp; B &#x1F3AC; &quot;Cut&quot;"><meta content='A line' name=description><meta property=og:image content="/p.jpg?a=1&amp;b=2"></head>`, at)).toEqual({ title: 'A & B 🎬 "Cut"', text: "A line", image: "https://site.org/p.jpg?a=1&b=2" });
    expect(cardOf("<title>Only\n this </title>", at)).toEqual({ title: "Only this", text: "", image: null });
    expect(cardOf("<p>nothing</p>", at)).toBeNull();
    expect(cardOf(`<title>x</title><meta property="og:image" content="http://169.254.169.254/x.png">`, at)!.image).toBeNull();
    for (const src of ["javascript:alert(1)", "data:image/svg+xml,<svg/>", "https://127.0.0.1/a.png", "//localhost/a.png"]) expect(cardOf(`<title>x</title><meta property="og:image" content="${src}">`, at)!.image, src).toBeNull();
    expect(plain("a\u202eb\u200bc\u0000d\n\ne", 50)).toBe("a b c d e"); expect(plain("x".repeat(500), 20)).toHaveLength(20); expect(plain("a\u3164\u061c\u{E0041}b", 9)).toBe("a b"); expect(plain(`${"a".repeat(7)}🎬`, 1).isWellFormed()).toBe(true); expect(plain(7, 5)).toBe("");
    expect(plain("&lt;script&gt;", 50)).toBe("<script>"); // shown as text by the pages
  });
  test("a page made to be slow to read isn't", () => {
    const t0 = Date.now();
    for (const s of ["<meta ".repeat(200_000), `<meta ${"a=".repeat(400_000)}>`, `<meta ${"a = ".repeat(1000)}>`.repeat(250), "<title".repeat(200_000), `<title>${"&#".repeat(500_000)}`]) cardOf(s, "https://a.org/");
    expect(Date.now() - t0).toBeLessThan(3000);
  });
  test("a picture that says it's enormous, or nothing at all, isn't kept", () => {
    const png = (w: number, h: number) => { const b = Buffer.alloc(33); PNG.copy(b, 0, 0, 8); b.writeUInt32BE(13, 8); b.write("IHDR", 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return new Uint8Array(b); };
    const jpg = (w: number, h: number) => { const b = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc4, 0, 3, 9, 0xff, 0xc2, 0, 17, 8, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0]); b.writeUInt16BE(h, 18); b.writeUInt16BE(w, 20); return new Uint8Array(b); };
    const gif = Buffer.from("GIF89a\0\0\0\0\0\0"); gif.writeUInt16LE(320, 6); gif.writeUInt16LE(200, 8);
    const x = Buffer.alloc(34); x.write("RIFF", 0); x.write("WEBPVP8X", 8); x.writeUIntLE(1199, 24, 3); x.writeUIntLE(629, 27, 3);
    const l = Buffer.alloc(34); l.write("RIFF", 0); l.write("WEBPVP8L", 8); l.writeUInt32LE((99 | (49 << 14)) >>> 0, 21);
    const o = Buffer.alloc(34); o.write("RIFF", 0); o.write("WEBPVP8 ", 8); o.writeUInt16LE(640, 26); o.writeUInt16LE(360, 28);
    expect([png(1200, 630), jpg(4000, 3000), gif, x, l, o].map((b) => pictureSize(new Uint8Array(b)))).toEqual([{ w: 1200, h: 630 }, { w: 4000, h: 3000 }, null, { w: 1200, h: 630 }, { w: 100, h: 50 }, { w: 640, h: 360 }]);
    // A length read where a decoder reads none would hide the real size further on.
    const rst = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xd0]), Buffer.from(jpg(60_000, 60_000)).subarray(2)]), two = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from(jpg(9, 9))]);
    expect([rst, two].map((b) => pictureSize(new Uint8Array(b)))).toEqual([{ w: 60_000, h: 60_000 }, null]);
    expect([png(1200, 630), jpg(960, 720)].every((b) => showable(b, 2000))).toBe(true);
    for (const b of [png(30_000, 30_000), png(0, 5), png(5999, 5999), jpg(65_000, 10), png(1, 1).subarray(0, 18), new Uint8Array(), new Uint8Array(Buffer.from("<svg/>")), jpg(9, 9).subarray(0, 12)]) expect(showable(b, 6000)).toBe(false);
  });
  test("YouTube and Vimeo; what a picture really is", () => {
    expect(oembedOf("https://www.youtube.com/watch?v=1&t=2")).toBe("https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3D1%26t%3D2");
    expect(oembedOf("https://vimeo.com/1")).toMatch(/^https:\/\/vimeo\.com\/api/); expect(oembedOf("https://notyoutube.com/1")).toBeNull();
    expect(cardOfOembed(`{"title":"T","author_name":"Me","thumbnail_url":"https://i.ytimg.com/a.jpg","html":"<script>"}`, "https://y.org")).toEqual({ title: "T", text: "Me", image: "https://i.ytimg.com/a.jpg" });
    for (const j of ["", "null", "[]", "3", '{"title":5}']) expect(cardOfOembed(j, "https://y.org")).toBeNull();
    expect(pictureType(PNG)).toBe("image/png"); expect(pictureType(Buffer.from("<svg onload=1>"))).toBeNull(); expect(pictureType(Buffer.from("<html>"))).toBeNull(); expect(pictureType(new Uint8Array())).toBeNull();
  });
});
