#!/usr/bin/env node
// Hardening H1 (Dec 15, decision 19, H-D1): the backups' second home, a Dropbox app that sees only its own folder
// (Dropbox › Apps › Wrangler Portal Backups). The same encrypted copy that goes to Bunny goes here too.
//
//   node scripts/backup/dropbox.mjs upload <local file> <folder> <name>   upload, then check size and Dropbox's fingerprint
//   node scripts/backup/dropbox.mjs list <folder>                          the folder's copies as JSON [{name,size}]
//   node scripts/backup/dropbox.mjs prune <folder> <keep>                  keep the newest <keep> day-named copies
//   node scripts/backup/dropbox.mjs download <folder>/<name> <local file>  fetch a copy (restore drill, H2)
//   node scripts/backup/dropbox.mjs delete /convex/relock-proof[/<name>]   remove the re-lock proof (nothing else can be deleted)
//
// Needs DROPBOX_APP_KEY (repo variable, not secret) and DROPBOX_REFRESH_TOKEN (repo secret, made once with
// scripts/backup/dropbox-connect.sh, or dropbox-connect.mjs with Node, on Heston's Mac). Folders are inside the app's own folder, e.g. /convex/prod.
// Prints names, sizes and counts only: run logs are public while the repo is.
import { createWriteStream, openSync, readSync, closeSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { BLOCK, contentHash, pickToRemove, redact } from "./lib.mjs";

// DROPBOX_TEST_BASE points every call at a local stand-in, for checking this script without Dropbox. Never set in CI.
const BASE = /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.DROPBOX_TEST_BASE ?? "") ? process.env.DROPBOX_TEST_BASE : undefined;
const AUTH = BASE ?? "https://api.dropbox.com";
const API = BASE ?? "https://api.dropboxapi.com";
const CONTENT = BASE ?? "https://content.dropboxapi.com";
// files/upload takes up to 150 MB; above this, an upload session. Lowered only with the local stand-in.
// DROPBOX_FORCE_SESSION=1 (backup.yml sets it for a practice run only, H1-T9) sends any copy as a session in 1 MiB
// pieces, so the large-file path meets real Dropbox long before a live copy grows past the limit. (1 MiB because a
// practice copy is about 2.5 MB: at 4 MiB it would go as one piece and never reach "append".)
const FORCE_SESSION = process.env.DROPBOX_FORCE_SESSION === "1";
const SINGLE_MAX = FORCE_SESSION ? 0 : BASE && process.env.DROPBOX_TEST_SINGLE_MAX ? Number(process.env.DROPBOX_TEST_SINGLE_MAX) : 140 * 1024 * 1024;
const CHUNK = FORCE_SESSION ? BLOCK / 4 : 8 * BLOCK; // 32 MiB, a multiple of Dropbox's 4 MiB block; 1 MiB for the test switch

function fail(msg) {
  console.error(`Dropbox: ${msg}`);
  process.exit(1);
}

/** fetch with three tries for a dropped connection, "too many requests" or a Dropbox server error. */
async function request(url, init) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, init);
      if ((r.status === 429 || r.status >= 500) && attempt < 3) { await r.body?.cancel(); throw new Error(`HTTP ${r.status}`); }
      return r;
    } catch (e) {
      if (attempt >= 3) fail(`couldn't reach Dropbox (${redact(e?.cause?.message || e?.message || e)})`);
      await new Promise((res) => setTimeout(res, 2000 * attempt));
    }
  }
}

async function accessToken() {
  const key = process.env.DROPBOX_APP_KEY;
  const refresh = process.env.DROPBOX_REFRESH_TOKEN;
  if (!key || !refresh) fail("DROPBOX_APP_KEY or DROPBOX_REFRESH_TOKEN is missing");
  // A PKCE app's refresh needs only the app key, no app secret.
  const r = await request(`${AUTH}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh, client_id: key }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) fail(`sign-in refused (HTTP ${r.status}: ${redact(j.error_description || j.error || "")}). Run scripts/backup/dropbox-connect.sh again (or dropbox-connect.mjs with Node) and paste the new token into GitHub as DROPBOX_REFRESH_TOKEN.`);
  return j.access_token;
}

async function rpc(token, path, body) {
  const r = await request(`${API}/2/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let j = {};
  try { j = JSON.parse(text); } catch { /* not JSON */ }
  return { ok: r.ok, status: r.status, j, summary: j.error_summary || text };
}

async function content(token, path, arg, bytes) {
  const r = await request(`${CONTENT}/2/${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/octet-stream",
      "dropbox-api-arg": JSON.stringify(arg),
    },
    body: bytes,
  });
  const text = await r.text();
  if (!r.ok) fail(`${path} failed (HTTP ${r.status}: ${redact(text)})`);
  return text ? JSON.parse(text) : {};
}

function* fileChunks(file, size) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(size);
    for (;;) {
      const n = readSync(fd, buf, 0, size, null);
      if (n === 0) return;
      yield new Uint8Array(buf.subarray(0, n)); // a copy, so the next read can't change it
    }
  } finally {
    closeSync(fd);
  }
}

async function upload(token, file, folder, name) {
  const bytes = statSync(file).size;
  const path = `${folder.replace(/\/+$/, "")}/${name}`;
  const commit = { path, mode: "overwrite", autorename: false, mute: true, strict_conflict: false };
  let meta;
  let pieces = 1;
  if (bytes <= SINGLE_MAX) {
    const all = new Uint8Array(bytes);
    let at = 0;
    for (const c of fileChunks(file, BLOCK)) { all.set(c, at); at += c.length; }
    meta = await content(token, "files/upload", commit, all);
  } else {
    let offset = 0;
    let session = null;
    pieces = 0;
    for (const c of fileChunks(file, CHUNK)) {
      pieces++;
      if (!session) session = (await content(token, "files/upload_session/start", { close: false }, c)).session_id;
      else await content(token, "files/upload_session/append_v2", { cursor: { session_id: session, offset }, close: false }, c);
      offset += c.length;
    }
    meta = await content(token, "files/upload_session/finish", { cursor: { session_id: session, offset }, commit }, new Uint8Array(0));
  }
  const want = await contentHash(fileChunks(file, BLOCK));
  if (Number(meta.size) !== bytes) fail(`uploaded size doesn't match (${meta.size} vs ${bytes})`);
  if (meta.content_hash !== want) fail("uploaded fingerprint doesn't match the local copy");
  console.log(`dropbox: uploaded ${path} · ${bytes} bytes${pieces > 1 || FORCE_SESSION ? ` · sent in ${pieces} piece${pieces === 1 ? "" : "s"}` : ""} · size and fingerprint checked`);
}

async function list(token, folder) {
  const out = [];
  let res = await rpc(token, "files/list_folder", { path: folder, limit: 2000 });
  if (!res.ok && /not_found/.test(res.summary)) return out; // no copies yet
  for (;;) {
    if (!res.ok) fail(`list failed (HTTP ${res.status}: ${redact(res.summary)})`);
    for (const e of res.j.entries) out.push({ name: e.name, size: e.size ?? 0, isFolder: e[".tag"] === "folder" });
    if (!res.j.has_more) return out;
    res = await rpc(token, "files/list_folder/continue", { cursor: res.j.cursor });
  }
}

async function prune(token, folder, keep) {
  const entries = await list(token, folder);
  const old = pickToRemove(entries, keep);
  let removed = 0;
  for (const name of old) {
    const r = await rpc(token, "files/delete_v2", { path: `${folder.replace(/\/+$/, "")}/${name}` });
    if (!r.ok) fail(`couldn't remove ${name} (HTTP ${r.status}: ${redact(r.summary)})`);
    removed++;
  }
  const copies = entries.filter((e) => !e.isFolder).length - removed;
  console.log(`dropbox: kept ${copies} copies · removed ${removed} older`);
}

async function download(token, path, out) {
  const r = await request(`${CONTENT}/2/files/download`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "dropbox-api-arg": JSON.stringify({ path }) },
  });
  if (!r.ok || !r.body) fail(`download failed (HTTP ${r.status}: ${redact(await r.text())})`);
  const meta = JSON.parse(r.headers.get("dropbox-api-result") || "{}");
  await pipeline(Readable.fromWeb(r.body), createWriteStream(out));
  const bytes = statSync(out).size;
  if (Number(meta.size) !== bytes) fail(`downloaded size doesn't match (${bytes} vs ${meta.size})`);
  if (meta.content_hash && meta.content_hash !== (await contentHash(fileChunks(out, BLOCK)))) fail("downloaded fingerprint doesn't match");
  console.log(`dropbox: downloaded ${path} · ${bytes} bytes · checked`);
}

// Only the re-lock proof can be deleted this way; copies are removed only by prune, which keeps the newest.
async function remove(token, path) {
  if (!/^\/convex\/relock-proof(\/[0-9]{4}-[0-9]{2}-[0-9]{2}\.zip\.enc)?$/.test(path)) fail("delete is only for /convex/relock-proof");
  const r = await rpc(token, "files/delete_v2", { path });
  if (!r.ok && /not_found/.test(r.summary)) { console.log(`dropbox: nothing at ${path}`); return; }
  if (!r.ok) fail(`couldn't remove ${path} (HTTP ${r.status}: ${redact(r.summary)})`);
  console.log(`dropbox: removed ${path}`);
}

const [cmd, ...args] = process.argv.slice(2);
const token = await accessToken();
if (cmd === "upload" && args.length === 3) await upload(token, ...args);
else if (cmd === "list" && args.length === 1) console.log(JSON.stringify((await list(token, args[0])).filter((e) => !e.isFolder).map(({ name, size }) => ({ name, size }))));
else if (cmd === "prune" && args.length === 2) await prune(token, args[0], args[1]);
else if (cmd === "download" && args.length === 2) await download(token, args[0], args[1]);
else if (cmd === "delete" && args.length === 1) await remove(token, args[0]);
else fail("usage: upload <file> <folder> <name> | list <folder> | prune <folder> <keep> | download <path> <file> | delete /convex/relock-proof");
