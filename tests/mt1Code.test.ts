// MT1 T1.2 (Heston, Dec 21): no code falls back to a default business or treats an email list as an owner. The names that
// did it are gone from the backend and the site, except in the few places that must still name them.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  if (f === "_generated" || f === "node_modules") return [];
  return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
});
const ALL = [...files("convex"), ...files("src")];
const hits = (re: RegExp, allow: (path: string, line: string) => boolean) =>
  ALL.flatMap((p) => readFileSync(p, "utf8").split("\n").map((line, i) => ({ p, line, n: i + 1 })))
    .filter((x) => re.test(x.line) && !allow(x.p, x.line)).map((x) => `${x.p}:${x.n}: ${x.line.trim().slice(0, 120)}`);

test("T1.2a: no default business anywhere", () => {
  expect(hits(/\b(defaultBusiness|ensureDefaultBusiness|DEFAULT_SLUG|LIVE_DEFAULT|defaultBiz)\b/, () => false)).toEqual([]);
});

test("T1.2b: the old owner list is read only by the MT1 migration (and named in the demo's list of live-only settings)", () => {
  expect(hits(/\b(allowedEmails|ALLOWED_EMAILS)\b/, (p, line) => p === "convex/migrations.ts" || (p === "convex/lib/demo.ts" && line.includes('"ALLOWED_EMAILS"')))).toEqual([]);
});

test("T1.2c: isDefault means only a document style's default (wsStyles), never a business", () => {
  const styles = new Set(["convex/builder.ts", "convex/signing.ts", "convex/schema.ts", "src/modules/docs/builder/StylePanel.tsx"]);
  expect(hits(/\bisDefault\b/, (p) => styles.has(p))).toEqual([]);
});

test("T1.2d: only the MT1 migration names the wrangler slug", () => {
  expect(hits(/slug[^\n]{0,20}["']wrangler["']|["']wrangler["'][^\n]{0,20}slug/, (p) => p === "convex/migrations.ts" || p === "convex/demo.ts")).toEqual([]);
});
