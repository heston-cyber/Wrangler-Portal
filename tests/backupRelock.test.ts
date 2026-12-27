// @vitest-environment node
// Dec 16, 2026: re-lock every backup copy with the new passphrase Heston keeps (relock brief, R-T1 and R-T2b's guards).
// scripts/backup/relock.sh runs end to end against local stand-ins for Bunny and Dropbox, with real openssl and unzip
// and stand-in passphrases: dry run changes nothing but the proof copy; a real run needs the proof confirmed, re-locks
// every old copy (opens with NEW, no longer with OLD, same contents), skips copies already on NEW, leaves a copy that
// opens with neither byte for byte as it was and fails the run, and removes the proof at the end.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
// @ts-expect-error plain JavaScript module, no types
import { BLOCK } from "../scripts/backup/lib.mjs";

const OLD = "old-passphrase-".padEnd(40, "o");
const NEW = "new-passphrase-".padEnd(40, "n");
const OTHER = "nobody-holds-this-".padEnd(40, "x");
const ZONE = "zone1";
const dir = mkdtempSync(join(tmpdir(), "relock-"));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const dbxHash = (b: Buffer) => {
  const parts: Buffer[] = [];
  for (let i = 0; i < b.length; i += BLOCK) parts.push(createHash("sha256").update(b.subarray(i, i + BLOCK)).digest());
  return createHash("sha256").update(Buffer.concat(parts)).digest("hex");
};
const plains = new Map<string, Buffer>(); // one archive per day (a ZIP carries its own time, so made once)
const plain = (day: string) => {
  if (!plains.has(day)) plains.set(day, Buffer.from(zipSync({ "clients/documents.jsonl": strToU8(`{"_id":"${day}"}\n`), "_tables/documents.jsonl": strToU8("{}") })));
  return plains.get(day)!;
};
let n = 0;
const lock = (data: Buffer, pass: string) => {
  const p = join(dir, `p${n++}`), e = `${p}.enc`;
  writeFileSync(p, data);
  execFileSync("openssl", ["enc", "-aes-256-cbc", "-pbkdf2", "-iter", "600000", "-salt", "-in", p, "-out", e, "-pass", "env:PP"], { env: { ...process.env, PP: pass } });
  return readFileSync(e);
};
const opensWith = (data: Buffer, pass: string): Buffer | null => {
  const e = join(dir, `c${n++}`);
  writeFileSync(e, data);
  try { return execFileSync("openssl", ["enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "600000", "-in", e, "-pass", "env:PP"], { env: { ...process.env, PP: pass }, stdio: ["ignore", "pipe", "ignore"] }); }
  catch { return null; }
};

// One stand-in for both homes: Bunny under /<zone>/..., Dropbox under /oauth2 and /2/.
const bunny = new Map<string, Buffer>(); // "convex/prod/2026-12-16.zip.enc"
const dropbox = new Map<string, Buffer>(); // "/convex/prod/2026-12-16.zip.enc"
let bunnyRefuses = false;
let breakPut = ""; // this path's next upload is stored cut short, once
let server: Server;
let base = "";
const body = (req: IncomingMessage) => new Promise<Buffer>((res) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => res(Buffer.concat(c))); });
beforeAll(() => new Promise<void>((resolve) => {
  server = createServer(async (req, res) => {
    const b = await body(req);
    const url = decodeURIComponent(req.url ?? "");
    const json = (o: unknown, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (url.startsWith(`/${ZONE}/`)) {
      if (bunnyRefuses || req.headers.accesskey !== "zone-pass") return json({ Message: "Unauthorized" }, 401);
      const path = url.slice(ZONE.length + 2);
      if (req.method === "PUT") { const cut = breakPut === path; if (cut) breakPut = ""; bunny.set(path, cut ? b.subarray(0, b.length - 16) : b); return json({ Message: "File uploaded." }, 201); }
      if (path.endsWith("/")) {
        const items = [...bunny].filter(([p]) => p.startsWith(path) && !p.slice(path.length).includes("/")).map(([p, d]) => ({ ObjectName: p.slice(path.length), Length: d.length, IsDirectory: false }));
        return items.length ? json(items) : json({ Message: "Not found" }, 404);
      }
      const d = bunny.get(path);
      if (!d) return json({ Message: "Not found" }, 404);
      res.writeHead(200); return res.end(d);
    }
    if (url === "/oauth2/token") return json({ access_token: "test-access" });
    if (req.headers.authorization !== "Bearer test-access") return json({ error_summary: "invalid_access_token" }, 401);
    const arg = req.headers["dropbox-api-arg"] ? JSON.parse(String(req.headers["dropbox-api-arg"])) : null;
    const meta = (path: string, d: Buffer) => ({ name: path.split("/").pop(), size: d.length, content_hash: dbxHash(d) });
    switch (url) {
      case "/2/files/upload": dropbox.set(arg.path, b); return json(meta(arg.path, b));
      case "/2/files/list_folder": {
        const { path } = JSON.parse(String(b));
        const entries = [...dropbox].filter(([p]) => p.startsWith(`${path}/`)).map(([p, d]) => ({ ".tag": "file", name: p.slice(path.length + 1), size: d.length }));
        return entries.length ? json({ entries, has_more: false }) : json({ error_summary: "path/not_found/." }, 409);
      }
      case "/2/files/download": { const d = dropbox.get(arg.path); if (!d) return json({ error_summary: "path/not_found/" }, 409); res.writeHead(200, { "dropbox-api-result": JSON.stringify(meta(arg.path, d)) }); return res.end(d); }
      case "/2/files/delete_v2": {
        const { path } = JSON.parse(String(b));
        const hit = [...dropbox.keys()].filter((p) => p === path || p.startsWith(`${path}/`));
        if (!hit.length) return json({ error_summary: "path_lookup/not_found/" }, 409);
        hit.forEach((p) => dropbox.delete(p)); return json({});
      }
    }
    json({ error_summary: "unknown" }, 404);
  });
  server.listen(0, "127.0.0.1", () => { const a = server.address(); base = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`; resolve(); });
}));
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });

const run = (env: Record<string, string>) => new Promise<{ code: number; out: string }>((resolve) => {
  execFile("bash", ["scripts/backup/relock.sh"], {
    env: {
      PATH: process.env.PATH!, HOME: process.env.HOME ?? "/tmp", TMPDIR: dir,
      ZONE, ZONE_PASSWORD: "zone-pass", HOST: "unused.example", BUNNY_TEST_BASE: base,
      DROPBOX_TEST_BASE: base, DROPBOX_APP_KEY: "testkey", DROPBOX_REFRESH_TOKEN: "test-refresh-secret",
      OLD, NEW, ...env,
    },
  }, (err, stdout, stderr) => resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }));
});
const snapshot = () => JSON.stringify([[...bunny].map(([k, v]) => [k, sha(v)]).sort(), [...dropbox].map(([k, v]) => [k, sha(v)]).sort()]);
const copies = () => [...[...bunny].map(([k, v]) => [`bunny:${k}`, v] as const), ...[...dropbox].filter(([k]) => !k.includes("relock-proof")).map(([k, v]) => [`dropbox:${k}`, v] as const)];
const day = (k: string) => k.split("/").pop()!.slice(0, 10);

describe("R-T1 re-lock every copy (stand-ins for Bunny and Dropbox)", () => {
  it("dry run, refused real run, real run, rerun, check after the swap", async () => {
    bunny.set("convex/prod/2026-12-15.zip.enc", lock(plain("2026-12-15"), OLD));
    bunny.set("convex/prod/2026-12-16.zip.enc", lock(plain("2026-12-16"), OLD));
    bunny.set("convex/prod/notes.txt", Buffer.from("not a copy"));
    bunny.set("convex/dev/2026-12-14.zip.enc", lock(plain("2026-12-14"), OLD));
    bunny.set("convex/dev/2026-12-16.zip.enc", lock(plain("2026-12-16"), NEW)); // already on the new passphrase
    dropbox.set("/convex/prod/2026-12-16.zip.enc", lock(plain("2026-12-16"), OLD));
    dropbox.set("/convex/dev/2026-12-16.zip.enc", lock(plain("2026-12-16"), OLD));

    // Dry run: nothing replaced; one proof copy, the newest practice copy, locked with NEW
    const before = snapshot();
    const dry = await run({});
    expect(dry.code, dry.out).toBe(0);
    expect(dry.out).toMatch(/mode: re-lock · dry run/);
    expect(dry.out).toMatch(/bunny · convex\/prod\/2026-12-16\.zip\.enc · would re-lock/);
    expect(dry.out).toMatch(/bunny · convex\/dev\/2026-12-16\.zip\.enc · already new/);
    expect(dry.out).toMatch(/dropbox · convex\/dev\/2026-12-16\.zip\.enc · would re-lock/);
    expect(dry.out).not.toMatch(/notes\.txt/);
    expect(dry.out).toMatch(/totals: already new 1 · re-locked 0 · would re-lock 5 · opens 0 · failed 0/);
    const proof = dropbox.get("/convex/relock-proof/2026-12-16.zip.enc")!;
    expect(proof).toBeTruthy();
    expect(opensWith(proof, NEW)).toEqual(plain("2026-12-16"));
    dropbox.delete("/convex/relock-proof/2026-12-16.zip.enc");
    expect(snapshot()).toBe(before);
    dropbox.set("/convex/relock-proof/2026-12-16.zip.enc", proof);

    // A real run without the proof confirmed is refused before anything is read
    const refused = await run({ DRY_RUN: "false" });
    expect(refused.code).not.toBe(0);
    expect(refused.out).toMatch(/needs confirm_proof_opened/);

    // Real run: every old copy re-locked and checked; contents unchanged; the proof removed
    const real = await run({ DRY_RUN: "false", CONFIRM_PROOF: "true" });
    expect(real.code, real.out).toBe(0);
    expect(real.out).toMatch(/totals: already new 1 · re-locked 5 · would re-lock 0 · opens 0 · failed 0/);
    for (const [k, v] of copies()) {
      if (k.endsWith("notes.txt")) continue;
      expect(opensWith(v, NEW), k).toEqual(plain(day(k)));
      const withOld = opensWith(v, OLD);
      expect(withOld === null || !withOld.equals(plain(day(k))), k).toBe(true);
    }
    expect(bunny.get("convex/prod/notes.txt")?.toString()).toBe("not a copy");
    expect([...dropbox.keys()].some((k) => k.includes("relock-proof"))).toBe(false);

    // Rerun: nothing left to do
    const again = await run({ DRY_RUN: "false", CONFIRM_PROOF: "true" });
    expect(again.code, again.out).toBe(0);
    expect(again.out).toMatch(/totals: already new 6 · re-locked 0/);

    // After the swap (NEW pasted into BACKUP_PASSPHRASE, BACKUP_PASSPHRASE_NEW deleted): a check that changes nothing
    const swapped = snapshot();
    const check = await run({ OLD: NEW, NEW: "" });
    expect(check.code, check.out).toBe(0);
    expect(check.out).toMatch(/mode: check only/);
    expect(check.out).toMatch(/totals: already new 0 · re-locked 0 · would re-lock 0 · opens 6 · failed 0/);
    expect(snapshot()).toBe(swapped);
    expect([...dropbox.keys()].some((k) => k.includes("relock-proof"))).toBe(false); // no proof in a check
    const noReal = await run({ OLD: NEW, NEW: "", DRY_RUN: "false", CONFIRM_PROOF: "true" });
    expect(noReal.out).toMatch(/A real run needs BACKUP_PASSPHRASE_NEW/);
    expect(noReal.code).not.toBe(0);
  }, 120_000);

  it("a copy that opens with neither is left byte for byte as it was, the rest carry on, and the run fails", async () => {
    bunny.clear(); dropbox.clear();
    const stray = lock(plain("2026-12-01"), OTHER);
    bunny.set("convex/prod/2026-12-01.zip.enc", stray);
    bunny.set("convex/prod/2026-12-08.zip.enc", lock(plain("2026-12-08"), OLD));
    bunny.set("convex/dev/2026-12-08.zip.enc", lock(plain("2026-12-08"), OLD));
    dropbox.set("/convex/relock-proof/2026-12-08.zip.enc", lock(plain("2026-12-08"), NEW));
    const r = await run({ DRY_RUN: "false", CONFIRM_PROOF: "true" });
    expect(r.code).toBe(1);
    expect([...dropbox.keys()]).toContain("/convex/relock-proof/2026-12-08.zip.enc"); // a failed run keeps the proof for the rerun
    expect(r.out).toMatch(/convex\/prod\/2026-12-01\.zip\.enc · opens with neither \(left as it is\)/);
    expect(r.out).toMatch(/re-locked 2 · would re-lock 0 · opens 0 · failed 1/);
    expect(bunny.get("convex/prod/2026-12-01.zip.enc")!.equals(stray)).toBe(true);
    expect(opensWith(bunny.get("convex/prod/2026-12-08.zip.enc")!, NEW)).toEqual(plain("2026-12-08"));
  }, 120_000);

  it("a real run replaces nothing without a proof copy that opens with the new passphrase", async () => {
    for (const proof of [null, lock(plain("2026-12-08"), OTHER)]) { // no proof; a proof made with some other passphrase
      bunny.clear(); dropbox.clear();
      bunny.set("convex/prod/2026-12-08.zip.enc", lock(plain("2026-12-08"), OLD));
      bunny.set("convex/dev/2026-12-08.zip.enc", lock(plain("2026-12-08"), NEW));
      if (proof) dropbox.set("/convex/relock-proof/2026-12-08.zip.enc", proof);
      const before = snapshot();
      const r = await run({ DRY_RUN: "false", CONFIRM_PROOF: "true" });
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/convex\/prod\/2026-12-08\.zip\.enc · not re-locked \(run a dry run and open the proof copy first\)/);
      expect(r.out).toMatch(/convex\/dev\/2026-12-08\.zip\.enc · already new/);
      expect(snapshot()).toBe(before);
    }
  }, 120_000);

  it("an upload that comes back wrong: the original is put back, the run fails, the rest carry on", async () => {
    bunny.clear(); dropbox.clear();
    const original = lock(plain("2026-12-08"), OLD);
    bunny.set("convex/prod/2026-12-08.zip.enc", original);
    bunny.set("convex/dev/2026-12-08.zip.enc", lock(plain("2026-12-08"), OLD));
    dropbox.set("/convex/relock-proof/2026-12-08.zip.enc", lock(plain("2026-12-08"), NEW));
    breakPut = "convex/prod/2026-12-08.zip.enc";
    const r = await run({ DRY_RUN: "false", CONFIRM_PROOF: "true" });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/convex\/prod\/2026-12-08\.zip\.enc · failed the check after upload \(original put back, still on the old passphrase\)/);
    expect(bunny.get("convex/prod/2026-12-08.zip.enc")!.equals(original)).toBe(true);
    expect(opensWith(bunny.get("convex/dev/2026-12-08.zip.enc")!, NEW)).toEqual(plain("2026-12-08"));
    // the rerun finishes the job
    const again = await run({ DRY_RUN: "false", CONFIRM_PROOF: "true" });
    expect(again.code, again.out).toBe(0);
    expect(again.out).toMatch(/already new 1 · re-locked 1/);
    expect(opensWith(bunny.get("convex/prod/2026-12-08.zip.enc")!, NEW)).toEqual(plain("2026-12-08"));
  }, 120_000);

  it("refuses a weak or unchanged new passphrase, and a Bunny that refuses is an error, not an empty home", async () => {
    expect((await run({ NEW: "short" })).out).toMatch(/at least 24 characters/);
    expect((await run({ NEW: OLD })).out).toMatch(/the same as BACKUP_PASSPHRASE/);
    bunnyRefuses = true;
    const r = await run({});
    bunnyRefuses = false;
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/couldn't list convex\/prod \(HTTP 401\)/);
    expect((await run({ BUNNY_TEST_BASE: "http://10.0.0.5:80" })).out).toMatch(/must be this machine/);
  }, 60_000);

  it("never prints a passphrase or token", async () => {
    bunny.clear(); dropbox.clear();
    bunny.set("convex/dev/2026-12-16.zip.enc", lock(plain("2026-12-16"), OLD));
    const r = await run({});
    expect(r.code, r.out).toBe(0);
    for (const s of [OLD, NEW, "test-refresh-secret", "test-access", "zone-pass"]) expect(r.out).not.toContain(s);
  }, 60_000);
});

describe("R-T1 the workflow and scripts", () => {
  const wf = readFileSync(".github/workflows/backup-relock.yml", "utf8");
  const scripts = readFileSync("scripts/backup/relock.sh", "utf8") + readFileSync("scripts/backup/relock-copy.sh", "utf8");
  it("is started by hand only, from main, dry run by default, in the shared backup line", () => {
    expect(wf).toMatch(/^on:\n  workflow_dispatch:/m);
    expect(wf).not.toMatch(/schedule:|push:|pull_request|workflow_call/);
    expect(wf).toMatch(/dry_run:[\s\S]*?default: true/);
    expect(wf).toMatch(/confirm_proof_opened:[\s\S]*?default: false/);
    expect(wf).toMatch(/refs\/heads\/main/);
    expect(wf).toMatch(/group: backup\b[^\n]*\n\s+cancel-in-progress: false\n\s+queue: max/);
    expect(wf).toMatch(/if: always\(\)\n\s+run: rm -rf "\$RUNNER_TEMP"\/relock\*/);
    expect(wf).not.toMatch(/secrets\.CONVEX|secrets:\s*inherit/); // never holds a Convex key
    expect(wf.match(/^\s+environment: \S+/gm)).toEqual(["    environment: production-checks"]); // main only
  });
  it("passphrases reach openssl only through the environment", () => {
    expect(scripts).toMatch(/-pass env:NEW/);
    expect(scripts).not.toMatch(/-pass (pass|file|fd|stdin)|-k |echo "\$(OLD|NEW)"|\$\{?(OLD|NEW)\}? *>|set -x/);
  });
  it("the Dropbox helper deletes only the proof", async () => {
    dropbox.set("/convex/prod/2026-12-16.zip.enc", Buffer.from("keep me"));
    const del = (path: string) => new Promise<{ code: number; out: string }>((resolve) => execFile("node", ["scripts/backup/dropbox.mjs", "delete", path], {
      env: { PATH: process.env.PATH!, DROPBOX_TEST_BASE: base, DROPBOX_APP_KEY: "testkey", DROPBOX_REFRESH_TOKEN: "test-refresh-secret" },
    }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, out: stdout + stderr })));
    for (const p of ["/convex/prod", "/convex/prod/2026-12-16.zip.enc", "/convex", "/convex/relock-proof/../prod"]) {
      const r = await del(p);
      expect(r.code, p).toBe(1);
      expect(r.out).toMatch(/delete is only for \/convex\/relock-proof/);
    }
    expect(dropbox.get("/convex/prod/2026-12-16.zip.enc")?.toString()).toBe("keep me");
    dropbox.set("/convex/relock-proof/2026-12-16.zip.enc", Buffer.from("proof"));
    expect((await del("/convex/relock-proof")).out).toMatch(/removed \/convex\/relock-proof/);
    expect([...dropbox.keys()].some((k) => k.includes("relock-proof"))).toBe(false);
    expect((await del("/convex/relock-proof")).out).toMatch(/nothing at \/convex\/relock-proof/); // already gone is fine
  });
});
