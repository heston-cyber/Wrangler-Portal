#!/usr/bin/env node
// Hardening H1 (Dec 15): the daily backup freshness check (.github/workflows/backup-check.yml).
//   node scripts/backup/check-fresh.mjs <bunny.json> <dropbox.json | -> [maxDays]
// Each file is a list of {name, size}; "-" means Dropbox isn't set up yet (skipped, with a warning).
// Fails if a home has no copy, the newest is older than maxDays (default 8), or the two homes' newest differ.
import { readFileSync } from "node:fs";
import { checkFresh } from "./lib.mjs";

const [bunnyFile, dropboxFile, maxDays = "8"] = process.argv.slice(2);
const read = (f) => (f === "-" ? null : JSON.parse(readFileSync(f, "utf8")));
const today = new Date().toISOString().slice(0, 10);
const r = checkFresh({ bunny: read(bunnyFile), dropbox: read(dropboxFile) }, today, Number(maxDays));
for (const h of r.skipped) console.log(`::warning::${h}: not set up, not checked`);
console.log(`newest: ${Object.entries(r.latest).map(([h, n]) => `${h} ${n}`).join(" · ") || "none"}`);
if (!r.ok) {
  for (const p of r.problems) console.log(`::error::${p}`);
  process.exit(1);
}
console.log("backups: fresh and matching");
