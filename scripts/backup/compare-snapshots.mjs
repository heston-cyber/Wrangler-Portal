#!/usr/bin/env node
// Hardening H2 (Dec 15): the restore drill's check (.github/workflows/restore-drill.yml).
//   node scripts/backup/compare-snapshots.mjs <backup.zip> <restored.zip> [--strict-content]
//   node scripts/backup/compare-snapshots.mjs --empty <export.zip>
// Prints totals and, on a mismatch, table NAMES only: never a record. Run logs are public while the repo is.
import { readFileSync, appendFileSync } from "node:fs";
import { unzipSync } from "fflate";
import { compareSnapshots, isEmptySnapshot, summarizeSnapshot } from "./lib.mjs";

const args = process.argv.slice(2);
const summary = (line) => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`); };
const load = async (f) => summarizeSnapshot(unzipSync(new Uint8Array(readFileSync(f))));

if (args[0] === "--empty") {
  const e = isEmptySnapshot(await load(args[1]));
  if (!e.ok && args.includes("--before")) {
    console.log(`::error::The drill backend already holds data (${e.tablesLeft.length} tables with records, ${e.filesLeft} stored files), so nothing was restored and nothing will be emptied. ` +
      "If this is the drill backend, a past drill didn't finish: clear it by hand (Convex dashboard › wrangler-restore-drill › Data and Files) and run the drill again. If it isn't, remove RESTORE_DRILL_OK from it now.");
    process.exit(1);
  }
  if (e.ok && args.includes("--before")) { console.log("drill backend: empty before the restore"); process.exit(0); }
  if (!e.ok) {
    console.log(`::error::The drill backend isn't empty: ${e.tablesLeft.length} tables still hold records, ${e.filesLeft} stored files left. ` +
      "Clear it by hand (Convex dashboard › wrangler-restore-drill › Data: clear each table; Files: select all, delete) before the next drill.");
    if (e.tablesLeft.length) console.log(`tables with records: ${e.tablesLeft.join(", ")}`);
    process.exit(1);
  }
  console.log("drill backend: empty (no records, no stored files)");
  summary("- Drill backend emptied afterwards: yes");
} else {
  const strict = args.includes("--strict-content");
  const [a, b] = args.filter((x) => !x.startsWith("--"));
  const r = compareSnapshots(await load(a), await load(b), { strictContent: strict });
  const line = `${r.totals.tables} tables · ${r.totals.records} records · ${r.totals.files} stored files · ${r.totals.exact}/${r.totals.tables} tables identical record for record`;
  console.log(`backup: ${line}`);
  summary(`- Backup: ${line}`);
  if (r.contentDiffers.length) {
    console.log(`${strict ? "::error::" : "::warning::"}same counts but different records in: ${r.contentDiffers.join(", ")}`);
  }
  if (!r.ok) {
    for (const p of r.problems) console.log(`::error::${p}`);
    summary("- Result: **failed**");
    process.exit(1);
  }
  console.log("restore: every table's record count and every stored file match the backup");
  summary("- Result: **passed**: every table's record count and every stored file match");
}
