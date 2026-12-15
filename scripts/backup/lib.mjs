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
