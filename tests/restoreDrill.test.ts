// @vitest-environment node
// Hardening H2 (Dec 15, decision 19, H-D3): the restore drill. Its guard (it can only ever restore onto the drill
// backend), its pass line (every table's record count and every stored file match), and the workflow's shape.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
// @ts-expect-error plain JavaScript module, no types
import { LIVE_DEPLOYMENT, compareSnapshots, drillTarget, isEmptySnapshot, summarizeSnapshot } from "../scripts/backup/lib.mjs";
import { unzipSync } from "fflate";

describe("H2-T1 the drill restores only onto the drill backend", () => {
  const drill = "quiet-otter-123";
  const key = (kind: string, name: string) => `${kind}:${name}|eyJ2MiI6ImFiYyJ9`;
  it("accepts the drill backend's own key", () => {
    expect(drillTarget(key("prod", drill), drill)).toEqual({ ok: true, name: drill });
    expect(drillTarget(key("prod", drill).replace("|", "%7C"), drill).ok).toBe(true);
  });
  it("refuses live's key, even if the drill variable were set to live's name", () => {
    expect(drillTarget(key("prod", LIVE_DEPLOYMENT), drill).ok).toBe(false);
    expect(drillTarget(key("prod", LIVE_DEPLOYMENT), LIVE_DEPLOYMENT).ok).toBe(false);
    expect(LIVE_DEPLOYMENT).toBe("handsome-hummingbird-11");
  });
  it("refuses a protected deployment (the preview's), even when named as the drill", () => {
    expect(drillTarget(key("dev", "brave-fox-9"), "brave-fox-9", "brave-fox-9, other-one-2").ok).toBe(false);
  });
  it("refuses another deployment's key, a missing key, and a missing drill name", () => {
    expect(drillTarget(key("dev", "brave-fox-9"), drill).ok).toBe(false);
    expect(drillTarget("", drill).ok).toBe(false);
    expect(drillTarget("not a key", drill).ok).toBe(false);
    expect(drillTarget(key("prod", drill), "").ok).toBe(false);
  });
  it("reads a preview-style key's name", () => {
    expect(drillTarget(`preview:team-x:${drill}|abc`, drill)).toMatchObject({ ok: true, name: drill });
  });
});

/** A Convex-snapshot-shaped archive: <table>/documents.jsonl, _tables, _storage metadata and file bodies. */
function snapshot(tables: Record<string, object[]>, files: Record<string, string> = {}) {
  const entries: Record<string, Uint8Array> = { "README.md": strToU8("export") };
  for (const [t, docs] of Object.entries(tables)) {
    entries[`${t}/documents.jsonl`] = strToU8(docs.map((d) => JSON.stringify(d)).join("\n") + (docs.length ? "\n" : ""));
    entries[`${t}/generated_schema.jsonl`] = strToU8('"any"\n');
  }
  entries["_tables/documents.jsonl"] = strToU8(Object.keys(tables).map((name, i) => JSON.stringify({ name, id: i + 10 })).join("\n"));
  entries["_storage/documents.jsonl"] = strToU8(Object.keys(files).map((id) => JSON.stringify({ _id: id, size: files[id].length })).join("\n"));
  for (const [id, body] of Object.entries(files)) entries[`_storage/${id}`] = strToU8(body);
  return unzipSync(zipSync(entries)); // through a real ZIP, as the script reads it
}

describe("H2-T2/T3 the pass line", () => {
  const backup = snapshot(
    { clients: [{ _id: "a", name: "A" }, { _id: "b", name: "B" }], invoices: [{ _id: "i", total: 5 }], empty: [] },
    { s1: "first file", s2: "second file" },
  );
  it("a faithful restore passes, whatever order records and fields come back in", async () => {
    const restored = snapshot(
      { invoices: [{ total: 5, _id: "i" }], clients: [{ name: "B", _id: "b" }, { _id: "a", name: "A" }] },
      { s2: "second file", s1: "first file" },
    );
    const r = compareSnapshots(await summarizeSnapshot(backup), await summarizeSnapshot(restored));
    expect(r.problems).toEqual([]);
    // 4 tables (clients, invoices, empty, _storage); 5 records (3 + the 2 stored files' entries); all identical
    expect(r.totals).toEqual({ tables: 4, exact: 4, records: 5, files: 2 });
    expect(r.ok).toBe(true);
  });
  it("stored files are matched by contents, so new storage ids still pass (with a content warning on _storage)", async () => {
    const restored = snapshot({ invoices: [{ _id: "i", total: 5 }], clients: [{ _id: "a", name: "A" }, { _id: "b", name: "B" }] }, { n1: "second file", n2: "first file" });
    const r = compareSnapshots(await summarizeSnapshot(backup), await summarizeSnapshot(restored));
    expect(r).toMatchObject({ ok: true, contentDiffers: ["_storage"] });
  });
  it("a missing record fails, naming only the table", async () => {
    const r = compareSnapshots(await summarizeSnapshot(backup), await summarizeSnapshot(snapshot({ clients: [{ _id: "a", name: "A" }], invoices: [{ _id: "i", total: 5 }] }, { s1: "first file", s2: "second file" })));
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual(["clients: 2 records in the backup, 1 after restore"]);
    expect(r.problems.join(" ")).not.toMatch(/"name"|A"|B"/);
  });
  it("a missing table fails; an extra table with records fails", async () => {
    const s = await summarizeSnapshot(backup);
    expect(compareSnapshots(s, await summarizeSnapshot(snapshot({ clients: [{ _id: "a" }, { _id: "b" }] }, { s1: "first file", s2: "second file" }))).problems).toContain("invoices: missing after restore");
    const extra = snapshot({ clients: [{ _id: "a", name: "A" }, { _id: "b", name: "B" }], invoices: [{ _id: "i", total: 5 }], stray: [{ x: 1 }] }, { s1: "first file", s2: "second file" });
    expect(compareSnapshots(s, await summarizeSnapshot(extra)).ok).toBe(false);
  });
  it("a missing or changed stored file fails", async () => {
    const s = await summarizeSnapshot(backup);
    const tables = { clients: [{ _id: "a", name: "A" }, { _id: "b", name: "B" }], invoices: [{ _id: "i", total: 5 }] };
    expect(compareSnapshots(s, await summarizeSnapshot(snapshot(tables, { s1: "first file" }))).ok).toBe(false);
    expect(compareSnapshots(s, await summarizeSnapshot(snapshot(tables, { s1: "first file", s2: "second filE" }))).ok).toBe(false);
  });
  it("same counts but changed records: a warning, or a failure in strict mode", async () => {
    const s = await summarizeSnapshot(backup);
    const changed = await summarizeSnapshot(snapshot({ clients: [{ _id: "a", name: "A" }, { _id: "b", name: "C" }], invoices: [{ _id: "i", total: 5 }] }, { s1: "first file", s2: "second file" }));
    const loose = compareSnapshots(s, changed);
    expect(loose).toMatchObject({ ok: true, contentDiffers: ["clients"] });
    expect(compareSnapshots(s, changed, { strictContent: true }).ok).toBe(false);
  });
  it("the table list itself (_tables) is left out: a restore may renumber it", async () => {
    expect(Object.keys((await summarizeSnapshot(backup)).tables)).not.toContain("_tables");
  });
});

describe("H2-T5 the drill backend ends empty", () => {
  it("is empty with only empty tables and no files", async () => {
    expect(isEmptySnapshot(await summarizeSnapshot(snapshot({ drill_wiped: [] })))).toMatchObject({ ok: true });
  });
  it("is not empty with records or files left", async () => {
    expect(isEmptySnapshot(await summarizeSnapshot(snapshot({ clients: [{ _id: "a" }] })))).toMatchObject({ ok: false, tablesLeft: ["clients"] });
    expect(isEmptySnapshot(await summarizeSnapshot(snapshot({}, { s1: "x" })))).toMatchObject({ ok: false, filesLeft: 1 });
  });
});

describe("H2-T6 the drill workflow never holds live's or the preview's key", () => {
  const yml = readFileSync(".github/workflows/restore-drill.yml", "utf8");
  it("names only the drill key, and runs in the main-only environment without the live key", () => {
    expect(yml).toContain("secrets.CONVEX_DRILL_DEPLOY_KEY");
    expect(yml).not.toMatch(/secrets\.CONVEX_DEPLOY_KEY\b/);
    expect(yml).not.toMatch(/secrets\.CONVEX_DEV_DEPLOY_KEY/);
    expect(yml.match(/^\s+environment:.*$/gm)).toEqual(["    environment: production-checks"]); // for the passphrase and the homes' keys
    expect(yml).not.toMatch(/secrets:\s*inherit/);
  });
  it("checks the name and the deployment's own marker before restoring, and again before emptying", () => {
    const guard = yml.indexOf("drillTarget(");
    const marker = yml.indexOf("RESTORE_DRILL_OK 2>/dev/null");
    const restore = yml.indexOf('npx convex import -y "$WORK/backup.zip"');
    const wipe = yml.indexOf("npx convex import --replace-all");
    expect(guard).toBeGreaterThan(0);
    expect(marker).toBeGreaterThan(guard);
    expect(restore).toBeGreaterThan(marker);
    expect(yml.lastIndexOf("drillTarget(")).toBeGreaterThan(restore);
    expect(yml.lastIndexOf("drillTarget(")).toBeLessThan(wipe);
  });
  it("restores with Convex's default mode, which refuses a deployment that already holds data", () => {
    // -y answers the CLI's question (a run can't type); the mode stays the default, with no replace or append flag
    expect(yml).toMatch(/npx convex import -y "\$WORK\/backup\.zip" >/);
    expect(yml).not.toMatch(/convex import[^\n]*--(replace|append)\b(?!-all -y "\$WORK\/wipe)/);
    // the only --replace-all imports are the two tries at emptying, both after the second guard
    expect(yml.match(/npx convex import --replace-all -y "\$WORK\/wipe(-files)?\.zip"/g)).toHaveLength(2);
    expect(yml.match(/npx convex import /g)).toHaveLength(3);
  });
  it("checks the backend is empty before restoring, and only then marks it as safe to empty", () => {
    const check = yml.indexOf('compare-snapshots.mjs --empty "$RUNNER_TEMP/before.zip" --before');
    const mark = yml.indexOf('echo "WAS_EMPTY=1" >> "$GITHUB_ENV"');
    expect(check).toBeGreaterThan(yml.indexOf("RESTORE_DRILL_OK 2>/dev/null"));
    expect(mark).toBeGreaterThan(check);
    expect(mark).toBeLessThan(yml.indexOf('npx convex import -y "$WORK/backup.zip"'));
  });
  it("empties the backend even when a later step failed, but never one this run didn't find empty", () => {
    expect(yml).toMatch(/- name: Empty the drill backend[^\n]*\n(\s+#[^\n]*\n)*\s+if: always\(\) && env\.WAS_EMPTY == '1'/);
    expect(yml).toContain('[ "${WAS_EMPTY:-}" = 1 ] || { echo "Not found empty by this run: nothing emptied"; exit 0; }');
  });
  it("backups, the freshness check and the drill wait in line: a waiting backup is never dropped", () => {
    for (const f of ["backup.yml", "backup-check.yml", "restore-drill.yml"]) {
      expect(readFileSync(`.github/workflows/${f}`, "utf8"), f).toMatch(/concurrency:\n\s+group: backup[^\n]*\n\s+cancel-in-progress: false\n\s+queue: max/);
    }
  });
  it("Deploy refuses to ship while live carries the drill marker", () => {
    expect(readFileSync(".github/workflows/deploy.yml", "utf8")).toMatch(/\*" RESTORE_DRILL_OK "\*\) echo "::error::RESTORE_DRILL_OK is set on live/);
  });
});
