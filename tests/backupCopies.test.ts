// @vitest-environment node
// Hardening H1 (Dec 15, decision 19): the backups' second home (Dropbox) and the daily freshness check.
// The helpers are pure (scripts/backup/lib.mjs); the workflow is checked for the order that keeps copies safe:
// nothing is pruned anywhere until both homes hold the new copy.
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain JavaScript module, no types
import { BLOCK, blocksOf, checkFresh, contentHash, pickToRemove, redact } from "../scripts/backup/lib.mjs";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest();
/** An independent Dropbox content hash (node:crypto, not Web Crypto) to check lib.mjs against. */
function reference(bytes: Uint8Array) {
  const parts: Buffer[] = [];
  for (let i = 0; i < bytes.length; i += BLOCK) parts.push(sha(bytes.subarray(i, i + BLOCK)));
  return createHash("sha256").update(Buffer.concat(parts)).digest("hex");
}
const bytes = (n: number) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) % 251; return b; };

describe("H1 Dropbox fingerprint (content hash)", () => {
  it("matches an independent implementation for empty, small, exact-block and multi-block files", async () => {
    for (const n of [0, 1, 1000, BLOCK - 1, BLOCK, BLOCK + 1, 2 * BLOCK + 12345]) {
      const b = bytes(n);
      expect(await contentHash(blocksOf(b)), `size ${n}`).toBe(reference(b));
    }
  });
  it("an empty file is the SHA-256 of nothing", async () => {
    expect(await contentHash([])).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });
  it("a single changed byte changes the fingerprint", async () => {
    const a = bytes(BLOCK + 10);
    const b = a.slice(); b[BLOCK + 5] ^= 1;
    expect(await contentHash(blocksOf(a))).not.toBe(await contentHash(blocksOf(b)));
  });
});

describe("H1 clean-up keeps the newest copies (H1-T3)", () => {
  const e = (name: string, isFolder = false) => ({ name, size: 1, isFolder });
  const list = ["2026-12-01.zip.enc", "2026-12-15.zip.enc", "2026-12-08.zip.enc", "notes.txt", "2026-11-24.zip.enc"].map((n) => e(n));
  it("removes only the oldest day-named copies beyond keep", () => {
    expect(pickToRemove(list, 2)).toEqual(["2026-12-01.zip.enc", "2026-11-24.zip.enc"]);
    expect(pickToRemove(list, 12)).toEqual([]);
  });
  it("never touches folders or other files", () => {
    expect(pickToRemove([...list, e("2026-01-01.zip.enc", true)], 1)).not.toContain("notes.txt");
    expect(pickToRemove([...list, e("2026-01-01.zip.enc", true)], 1)).not.toContain("2026-01-01.zip.enc");
  });
  it("refuses keep below 1, so the copy just made can't be removed", () => {
    for (const k of [0, -1, 1.5, "x"]) expect(() => pickToRemove(list, k)).toThrow();
  });
});

describe("H1 freshness check (H1-T6)", () => {
  const today = "2026-12-15";
  const c = (name: string, size = 100) => ({ name, size });
  it("passes when both homes have the same recent copy", () => {
    const r = checkFresh({ bunny: [c("2026-12-08.zip.enc"), c("2026-12-14.zip.enc")], dropbox: [c("2026-12-14.zip.enc")] }, today);
    expect(r).toMatchObject({ ok: true, problems: [] });
  });
  it("fails when the newest copy is too old", () => {
    const r = checkFresh({ bunny: [c("2026-12-01.zip.enc")], dropbox: [c("2026-12-01.zip.enc")] }, today, 8);
    expect(r.ok).toBe(false);
    expect(r.problems.join(" ")).toMatch(/14 days old/);
  });
  it("fails when a home is empty", () => {
    expect(checkFresh({ bunny: [c("2026-12-14.zip.enc")], dropbox: [] }, today).problems).toContain("dropbox: no backup copy");
  });
  it("fails when the homes' newest copies differ in name or size", () => {
    expect(checkFresh({ bunny: [c("2026-12-14.zip.enc")], dropbox: [c("2026-12-13.zip.enc")] }, today).ok).toBe(false);
    expect(checkFresh({ bunny: [c("2026-12-14.zip.enc", 5)], dropbox: [c("2026-12-14.zip.enc", 6)] }, today).ok).toBe(false);
  });
  it("skips Dropbox, with its name, until it is set up", () => {
    const r = checkFresh({ bunny: [c("2026-12-14.zip.enc")], dropbox: null }, today);
    expect(r).toMatchObject({ ok: true, skipped: ["dropbox"] });
  });
});

describe("H1 run logs stay clean (H1-T7)", () => {
  it("cuts tokens out of error lines", () => {
    const line = redact("invalid_grant: refresh token sl.u.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 Bearer abc.def");
    expect(line).not.toMatch(/AbCdEfGh/);
    expect(line).not.toMatch(/abc\.def/);
    expect(redact("uploaded /convex/prod/2026-12-15.zip.enc")).toBe("uploaded /convex/prod/2026-12-15.zip.enc");
  });
  it("the no-Node connect helper talks only to Dropbox and never shows the token", () => {
    const sh = readFileSync("scripts/backup/dropbox-connect.sh", "utf8");
    // every address in it is Dropbox's
    const hosts = [...sh.matchAll(/https:\/\/([a-z0-9.-]+)/g)].map((m) => m[1]);
    expect(hosts.length).toBeGreaterThan(1);
    for (const h of hosts) expect(h).toMatch(/^(www\.dropbox\.com|api\.dropbox\.com)$/);
    // the token is used once, piped to the clipboard; no line prints it, saves it or sends it
    const uses = sh.split("\n").filter((l) => /\$\{?TOKEN\b/.test(l));
    expect(uses).toEqual([`if [ -z "$TOKEN" ]; then`, `printf '%s' "$TOKEN" | pbcopy`]);
    // a refused answer is shown with any access token hidden
    expect(sh).toMatch(/sed -E 's\/"access_token": \*"\[\^"\]\+"\/"access_token": "\(hidden\)"\/'/);
    // PKCE: a challenge made from a random verifier, and no app secret anywhere
    expect(sh).toContain("code_challenge_method=S256");
    expect(sh).not.toMatch(/client_secret/);
  });
  it("the Dropbox scripts never print the refresh or access token", () => {
    const src = readFileSync("scripts/backup/dropbox.mjs", "utf8");
    const printing = src.split("\n").filter((l) => /console\.(log|error)|fail\(/.test(l));
    expect(printing.length).toBeGreaterThan(5);
    for (const l of printing) expect(l, l).not.toMatch(/\$\{\s*(refresh|token|key|j\.access_token|process\.env\.[A-Z_]+)\s*\}/);
  });
});

describe("H1 backup workflow order", () => {
  const yml = readFileSync(".github/workflows/backup.yml", "utf8");
  it("uploads to Dropbox before pruning either home", () => {
    const upload = yml.indexOf("dropbox.mjs upload");
    expect(upload).toBeGreaterThan(0);
    expect(upload).toBeLessThan(yml.indexOf('-X DELETE -H "AccessKey'));
    expect(upload).toBeLessThan(yml.indexOf("dropbox.mjs prune"));
  });
  it("the in-pieces test switch applies to practice copies only, and nothing else can set it (H1-T9)", () => {
    expect(yml).toMatch(/unset DROPBOX_FORCE_SESSION\n\s+if \[ "\$TARGET" = "dev" \] && \[ "\$\{SESSION_INPUT:-false\}" = "true" \]; then export DROPBOX_FORCE_SESSION=1;/);
    expect(yml.match(/DROPBOX_FORCE_SESSION/g)).toHaveLength(2);
    expect(yml.indexOf("export DROPBOX_FORCE_SESSION=1")).toBeLessThan(yml.indexOf("dropbox.mjs upload"));
  });
  it("the wrong-token test switch applies to practice copies only, and sits before the Dropbox copy (H1-T4)", () => {
    expect(yml).toMatch(/if \[ "\$TARGET" = "dev" \] && \[ "\$\{FAULT_INPUT:-false\}" = "true" \] && \[ "\$dropbox" = 1 \]; then\n\s+DROPBOX_REFRESH_TOKEN="wrong-on-purpose";/);
    expect(yml.match(/DROPBOX_REFRESH_TOKEN="/g)).toHaveLength(1);
    const swap = yml.indexOf('DROPBOX_REFRESH_TOKEN="wrong-on-purpose"');
    expect(swap).toBeLessThan(yml.indexOf("dropbox.mjs upload"));
    // the Bunny copy is uploaded and checked before the Dropbox copy is tried, and both clean-ups come after it
    expect(yml.indexOf('echo "uploaded: $dir/$name')).toBeLessThan(yml.indexOf("dropbox.mjs upload"));
  });
  it("a smaller keep applies to practice copies only", () => {
    expect(yml).toMatch(/if \[ "\$TARGET" = "dev" \] && \[ -n "\$\{KEEP_INPUT:-\}" \]/);
  });
  it("keep can't become zero through 00 or an octal-looking number", () => {
    expect(yml).toContain('KEEP="$((10#$KEEP_INPUT))"');
    expect(yml).toMatch(/\[ "\$KEEP" -ge 1 \] \|\| \{ echo "keep must be/);
  });
  it("once Dropbox is set up, a missing token fails the run instead of skipping", () => {
    expect(yml).toMatch(/DROPBOX_APP_KEY is set but DROPBOX_REFRESH_TOKEN is missing"; exit 1/);
  });
  it("the freshness check never overlaps a backup", () => {
    expect(readFileSync(".github/workflows/backup-check.yml", "utf8")).toMatch(/concurrency:\n\s+group: backup/);
  });
});

// The script itself against a local stand-in for Dropbox (DROPBOX_TEST_BASE, 127.0.0.1 only): upload in one go and in
// a session, fingerprint check, a damaged upload caught, clean-up, download, and a refused sign-in. H1-T1, T3, T4 logic.

describe("H1 Dropbox script against a stand-in", () => {
  let server: Server;
  let base = "";
  const files = new Map<string, Buffer>();
  const sessions = new Map<string, Buffer[]>();
  let corrupt = false;
  let tokenOk = true;
  let appends = 0;
  let extraEnv: Record<string, string> = {};
  const held = (id: string) => sessions.get(id)!.reduce((n, p) => n + p.length, 0);
  const body = (req: IncomingMessage) => new Promise<Buffer>((res) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => res(Buffer.concat(c))); });
  const meta = async (path: string, b: Buffer) => ({ name: path.split("/").pop(), path_lower: path.toLowerCase(), size: b.length, content_hash: reference(new Uint8Array(b)) });

  const start = () => new Promise<void>((resolve) => {
    server = createServer(async (req, res) => {
      const b = await body(req);
      const arg = req.headers["dropbox-api-arg"] ? JSON.parse(String(req.headers["dropbox-api-arg"])) : null;
      const json = (o: unknown, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (req.url === "/oauth2/token") return tokenOk ? json({ access_token: "test-access" }) : json({ error: "invalid_grant" }, 400);
      if (req.headers.authorization !== "Bearer test-access") return json({ error_summary: "invalid_access_token" }, 401);
      const store = async (path: string, data: Buffer) => { const saved = corrupt ? Buffer.concat([data, Buffer.from("x")]) : data; files.set(path, saved); return json(await meta(path, saved)); };
      switch (req.url) {
        case "/2/files/upload": return store(arg.path, b);
        case "/2/files/upload_session/start": { const id = `s${sessions.size}`; sessions.set(id, [b]); return json({ session_id: id }); }
        // Like Dropbox, a piece is refused unless its offset is exactly what the session already holds.
        case "/2/files/upload_session/append_v2": { if (arg.cursor.offset !== held(arg.cursor.session_id)) return json({ error_summary: "incorrect_offset/" }, 409); appends++; sessions.get(arg.cursor.session_id)!.push(b); return json(null); }
        case "/2/files/upload_session/finish": { if (arg.cursor.offset !== held(arg.cursor.session_id)) return json({ error_summary: "lookup_failed/incorrect_offset/" }, 409); const parts = sessions.get(arg.cursor.session_id)!; parts.push(b); return store(arg.commit.path, Buffer.concat(parts)); }
        case "/2/files/list_folder": {
          const { path } = JSON.parse(String(b));
          const entries = [...files].filter(([p]) => p.startsWith(`${path}/`)).map(([p, d]) => ({ ".tag": "file", name: p.slice(path.length + 1), size: d.length }));
          return entries.length ? json({ entries, has_more: false }) : json({ error_summary: "path/not_found/." }, 409);
        }
        case "/2/files/delete_v2": { const { path } = JSON.parse(String(b)); files.delete(path); return json({}); }
        case "/2/files/download": { const d = files.get(arg.path)!; res.writeHead(200, { "dropbox-api-result": JSON.stringify(await meta(arg.path, d)) }); return res.end(d); }
      }
      json({ error_summary: "unknown" }, 404);
    });
    server.listen(0, "127.0.0.1", () => { const a = server.address(); base = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`; resolve(); });
  });

  const run = (...args: string[]) => new Promise<{ code: number; out: string }>((resolve) => {
    execFile("node", ["scripts/backup/dropbox.mjs", ...args], {
      env: { ...process.env, DROPBOX_TEST_BASE: base, DROPBOX_TEST_SINGLE_MAX: String(BLOCK * 2), DROPBOX_APP_KEY: "testkey", DROPBOX_REFRESH_TOKEN: "test-refresh-secret-value", ...extraEnv },
    }, (err, stdout, stderr) => resolve({ code: err ? (err as NodeJS.ErrnoException & { code: number }).code ?? 1 : 0, out: stdout + stderr }));
  });

  it("uploads, checks, prunes and downloads", async () => {
    await start();
    const dir = mkdtempSync(join(tmpdir(), "h1-"));
    try {
      const small = join(dir, "small"); writeFileSync(small, bytes(5000));
      const big = join(dir, "big"); writeFileSync(big, bytes(BLOCK * 9 + 17)); // above the lowered limit: a session
      for (const day of ["2026-12-01", "2026-12-08", "2026-12-15"]) {
        const r = await run("upload", small, "/convex/dev", `${day}.zip.enc`);
        expect(r, r.out).toMatchObject({ code: 0 });
        expect(r.out).toMatch(/fingerprint checked/);
      }
      const s = await run("upload", big, "/convex/dev", "2026-12-16.zip.enc");
      expect(s.code, s.out).toBe(0);
      expect(sessions.size).toBe(1);
      expect(files.get("/convex/dev/2026-12-16.zip.enc")?.length).toBe(BLOCK * 9 + 17);

      const l = await run("list", "/convex/dev");
      expect(JSON.parse(l.out).map((e: { name: string }) => e.name).sort()).toEqual(["2026-12-01.zip.enc", "2026-12-08.zip.enc", "2026-12-15.zip.enc", "2026-12-16.zip.enc"]);

      const p = await run("prune", "/convex/dev", "2");
      expect(p.out).toMatch(/kept 2 copies · removed 2 older/);
      expect([...files.keys()].sort()).toEqual(["/convex/dev/2026-12-15.zip.enc", "/convex/dev/2026-12-16.zip.enc"]);

      const back = join(dir, "back");
      const d = await run("download", "/convex/dev/2026-12-16.zip.enc", back);
      expect(d.code, d.out).toBe(0);
      expect(reference(new Uint8Array(readFileSync(back)))).toBe(reference(bytes(BLOCK * 9 + 17)));

      expect((await run("list", "/convex/prod")).out.trim()).toBe("[]"); // no copies yet is not an error

      // H1-T9: the practice switch sends even a small copy as a session in 1 MiB pieces (start, append, finish)
      const mid = join(dir, "mid"); writeFileSync(mid, bytes(BLOCK + 100)); // under the stand-in's limit: one go without the switch
      extraEnv = { DROPBOX_FORCE_SESSION: "1" };
      const forced = await run("upload", mid, "/convex/dev", "2026-12-16.zip.enc");
      extraEnv = {};
      expect(forced.code, forced.out).toBe(0);
      expect(forced.out).toMatch(/sent in 5 pieces · size and fingerprint checked/); // four of 1 MiB and one of 100 bytes
      expect(sessions.size).toBe(2);
      expect(appends).toBe(1 + 4); // the big file went as two pieces (one append); this one adds four
      expect(files.get("/convex/dev/2026-12-16.zip.enc")?.length).toBe(BLOCK + 100);

      corrupt = true; // Dropbox stores something else: the fingerprint check must catch it
      const bad = await run("upload", small, "/convex/dev", "2026-12-17.zip.enc");
      expect(bad.code).not.toBe(0);
      expect(bad.out).toMatch(/size doesn't match|fingerprint doesn't match/);
      corrupt = false;

      tokenOk = false; // a broken key (H1-T4): a clear message, the token never printed
      const refused = await run("upload", small, "/convex/dev", "2026-12-18.zip.enc");
      expect(refused.code).not.toBe(0);
      expect(refused.out).toMatch(/sign-in refused/);
      expect(refused.out).not.toMatch(/test-refresh-secret-value|test-access/);
      expect(files.has("/convex/dev/2026-12-18.zip.enc")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      server.close();
    }
  }, 60_000);

  it("ignores a stand-in address that isn't this machine", () => {
    expect(readFileSync("scripts/backup/dropbox.mjs", "utf8")).toMatch(/\^http:\\\/\\\/127\\\.0\\\.0\\\.1:\\d\+\$/);
  });
});
