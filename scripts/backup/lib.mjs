// Hardening H1 (Dec 15, decision 19): helpers shared by the backup scripts. Pure functions only (no network, no files),
// so tests/backupCopies.test.ts can check them. Web Crypto only, so they run the same in Node and in the tests.

/** Dropbox's content hash works on 4 MiB blocks (https://www.dropbox.com/developers/reference/content-hash). */
export const BLOCK = 4 * 1024 * 1024;

/** A backup copy's file name: one per day, e.g. 2026-12-15.zip.enc. Anything else in a folder is never touched. */
export const COPY_NAME = /^\d{4}-\d{2}-\d{2}\.zip\.enc$/;

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Dropbox's content hash: SHA-256 of each 4 MiB block, the digests joined, then SHA-256 of that, as hex.
 * `blocks` are the file's bytes in order, each exactly BLOCK long except the last. An empty file has no blocks.
 */
export async function contentHash(blocks) {
  const digests = [];
  for await (const b of blocks) {
    if (b.length === 0) continue;
    digests.push(new Uint8Array(await crypto.subtle.digest("SHA-256", b)));
  }
  const all = new Uint8Array(digests.length * 32);
  digests.forEach((d, i) => all.set(d, i * 32));
  return hex(await crypto.subtle.digest("SHA-256", all));
}

/** Cuts bytes into Dropbox's 4 MiB blocks (for tests and small files). */
export function* blocksOf(bytes, size = BLOCK) {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, Math.min(i + size, bytes.length));
}

/**
 * Which copies to delete so only the newest `keep` remain. Only day-named copies count; folders and other files are
 * never chosen. `keep` below 1 is refused, so the copy just made can never be the one removed.
 */
export function pickToRemove(entries, keep) {
  const k = Number(keep);
  if (!Number.isInteger(k) || k < 1) throw new Error("keep must be a whole number of at least 1");
  return entries
    .filter((e) => !e.isFolder && COPY_NAME.test(e.name))
    .map((e) => e.name)
    .sort()
    .reverse()
    .slice(k);
}

const dayOf = (name) => Date.parse(`${name.slice(0, 10)}T00:00:00Z`);

/** The newest day-named copy in a list, or null. */
export function newest(entries) {
  const copies = entries.filter((e) => !e.isFolder && COPY_NAME.test(e.name)).sort((a, b) => (a.name < b.name ? 1 : -1));
  return copies[0] ?? null;
}

/**
 * The daily freshness check (H1 step 3). Each home is a list of {name, size}; a home that isn't set up is null and
 * named in `skipped`. Problems: a home with no copy, a newest copy older than `maxDays`, or the two homes' newest
 * copies not the same file (name and size).
 */
export function checkFresh(homes, today, maxDays = 8) {
  const problems = [];
  const skipped = [];
  const latest = {};
  for (const [home, entries] of Object.entries(homes)) {
    if (entries === null) { skipped.push(home); continue; }
    const n = newest(entries);
    if (!n) { problems.push(`${home}: no backup copy`); continue; }
    latest[home] = n;
    const age = Math.floor((Date.parse(`${today}T00:00:00Z`) - dayOf(n.name)) / 86_400_000);
    if (age > maxDays) problems.push(`${home}: newest copy is ${n.name}, ${age} days old (limit ${maxDays})`);
  }
  const named = Object.entries(latest);
  for (let i = 1; i < named.length; i++) {
    const [h0, a] = named[0];
    const [h1, b] = named[i];
    if (a.name !== b.name) problems.push(`newest copies differ: ${h0} ${a.name}, ${h1} ${b.name}`);
    else if (Number(a.size) !== Number(b.size)) problems.push(`${a.name} differs in size: ${h0} ${a.size}, ${h1} ${b.size}`);
  }
  return { ok: problems.length === 0, problems, skipped, latest: Object.fromEntries(named.map(([h, n]) => [h, n.name])) };
}

/** Run logs are public while the repo is: anything that looks like a key or token is cut out of an error line. */
export function redact(text) {
  return String(text ?? "")
    .replace(/(Bearer\s+)\S+/gi, "$1<redacted>")
    .replace(/[A-Za-z0-9_\-.=]{24,}/g, "<redacted>")
    .slice(0, 300);
}

// ---- Hardening H2 (Dec 15): the restore drill ----

/** Live's deployment. The drill refuses it whatever else is set. */
export const LIVE_DEPLOYMENT = "handsome-hummingbird-11";

/**
 * Which deployment a deploy key points at ("prod:<name>|…", "dev:<name>|…", "preview:<team>:<name>|…"), and whether the
 * drill may restore onto it: only the drill deployment named in CONVEX_DRILL_DEPLOYMENT, never live, never a name on
 * the protected list (the preview's). The deployment's own RESTORE_DRILL_OK marker is checked separately, on the server.
 */
export function drillTarget(rawKey, expected, protectedNames = "") {
  const key = String(rawKey ?? "").replace(/%7c/gi, "|").trim();
  const m = /^(prod|dev|preview):(?:[^:|]+:)?([a-z0-9-]+)\|./.exec(key);
  if (!m) return { ok: false, why: "the drill key is missing or isn't a Convex deploy key" };
  const name = m[2];
  const want = String(expected ?? "").trim();
  const guarded = new Set([LIVE_DEPLOYMENT, ...String(protectedNames ?? "").split(",").map((s) => s.trim()).filter(Boolean)]);
  if (guarded.has(name)) return { ok: false, name, why: `refused: ${name} is live or protected` };
  if (!want) return { ok: false, name, why: "CONVEX_DRILL_DEPLOYMENT isn't set" };
  if (name !== want) return { ok: false, name, why: `refused: the key is for ${name}, not the drill deployment ${want}` };
  return { ok: true, name };
}

const TABLE_FILE = /^(.*\/)?([^/]+)\/documents\.jsonl$/;

/** Keys sorted at every level, so the same record reads the same whichever order its fields come in. */
function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

const sha256hex = async (bytes) => hex(await crypto.subtle.digest("SHA-256", bytes));

/**
 * What a Convex snapshot ZIP holds, from its entries ({path: Uint8Array}): per table, the record count and a fingerprint
 * of its records (order and field order ignored); per stored file, its SHA-256. `_tables` (the table list, which a
 * restore may renumber) and generated schemas are left out. Paths only, never contents, leave this function.
 */
export async function summarizeSnapshot(entries) {
  const tables = {};
  const files = [];
  const dec = new TextDecoder();
  for (const [path, bytes] of Object.entries(entries)) {
    if (path.endsWith("/")) continue;
    const t = TABLE_FILE.exec(path);
    if (t) {
      if (t[2] === "_tables") continue;
      const lines = dec.decode(bytes).split("\n").filter((l) => l.trim() !== "");
      const canon = lines.map((l) => { try { return canonical(JSON.parse(l)); } catch { return l; } }).sort();
      tables[path.slice(0, -"/documents.jsonl".length)] = { count: lines.length, fp: await sha256hex(new TextEncoder().encode(canon.join("\n"))) };
    } else if (/^(.*\/)?_storage\/[^/]+$/.test(path) && !path.endsWith(".jsonl")) {
      files.push(await sha256hex(bytes));
    }
  }
  files.sort();
  return { tables, files };
}

/**
 * The drill's pass line: the restored copy holds every table of the backup with the same number of records, and the
 * same stored files byte for byte. Tables that differ only in content are listed in `contentDiffers` (names only);
 * they fail the drill only with `strictContent`.
 */
export function compareSnapshots(backup, restored, { strictContent = false } = {}) {
  const problems = [];
  const contentDiffers = [];
  let records = 0;
  for (const [name, t] of Object.entries(backup.tables)) {
    const r = restored.tables[name];
    records += t.count;
    if (!r) { if (t.count > 0) problems.push(`${name}: missing after restore`); continue; }
    if (r.count !== t.count) problems.push(`${name}: ${t.count} records in the backup, ${r.count} after restore`);
    else if (r.fp !== t.fp) contentDiffers.push(name);
  }
  for (const [name, r] of Object.entries(restored.tables)) {
    if (!backup.tables[name] && r.count > 0) problems.push(`${name}: ${r.count} records after restore that the backup doesn't have`);
  }
  if (backup.files.length !== restored.files.length) problems.push(`stored files: ${backup.files.length} in the backup, ${restored.files.length} after restore`);
  else if (backup.files.some((f, i) => f !== restored.files[i])) problems.push("stored files: the same number, but not the same contents");
  if (strictContent) for (const n of contentDiffers) problems.push(`${n}: same count, different records`);
  const names = Object.keys(backup.tables);
  const exact = names.filter((n) => {
    const r = restored.tables[n];
    return r ? r.count === backup.tables[n].count && r.fp === backup.tables[n].fp : backup.tables[n].count === 0;
  }).length;
  return { ok: problems.length === 0, problems, contentDiffers, totals: { tables: names.length, exact, records, files: backup.files.length } };
}

/** After the wipe: no records in any table and no stored files. */
export function isEmptySnapshot(s) {
  const left = Object.entries(s.tables).filter(([, t]) => t.count > 0).map(([n]) => n);
  return { ok: left.length === 0 && s.files.length === 0, tablesLeft: left, filesLeft: s.files.length };
}
