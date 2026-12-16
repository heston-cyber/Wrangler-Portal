// @vitest-environment node
// Hardening H3 (Dec 16, 2026): how Sentry is wired in. Where it runs (live and preview only), what builds publish
// (no source maps), where the upload token lives (one build step), the cron check-in, and the error page.
import { describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(p, "utf8");

describe("where Sentry runs", () => {
  it("live and preview set a DSN and environment; the demo and everything else don't", () => {
    const deploy = read(".github/workflows/deploy.yml"), preview = read(".github/workflows/preview.yml");
    expect(deploy).toMatch(/VITE_SENTRY_DSN: \$\{\{ vars\.SENTRY_DSN_WEB \}\}\n\s+VITE_SENTRY_ENV: live\n\s+VITE_SENTRY_RELEASE: \$\{\{ github\.sha \}\}/);
    expect(preview).toMatch(/VITE_SENTRY_DSN: \$\{\{ vars\.SENTRY_DSN_WEB \}\}\n\s+VITE_SENTRY_ENV: preview\n\s+VITE_SENTRY_RELEASE: \$\{\{ github\.sha \}\}/);
    for (const f of [".github/workflows/demo.yml", ".github/workflows/tests.yml", "vite.mock.config.ts"]) expect(read(f), f).not.toMatch(/SENTRY/);
    expect(read("src/lib/sentry.ts")).toMatch(/if \(dsn\) Sentry\.init/);
  });
  it("starts first in main.tsx, with the site's options (tracing off, no replay, no default breadcrumbs for console or clicks)", () => {
    expect(read("src/main.tsx").split("\n").find((l) => l.startsWith("import"))).toContain('"./lib/sentry"');
    const s = read("src/lib/sentry.ts");
    expect(s).toMatch(/tracesSampleRate: 0/);
    expect(s).toMatch(/maxBreadcrumbs: 30/);
    expect(s).toMatch(/breadcrumbsIntegration\(\{ dom: false \}\)/);
    expect(s).toMatch(/"Console"/);
    expect(s).not.toMatch(/replayIntegration|browserTracingIntegration|sendDefaultPii: true/i);
    expect(s).toMatch(/beforeSend: .*scrub/);
    expect(s).toMatch(/beforeBreadcrumb: .*scrubCrumb/);
  });
  it("the preview test trigger is compiled out of live", () => {
    expect(read("src/lib/sentryTest.tsx")).toMatch(/if \(sentryEnv !== "preview"\) return null/);
  });
});

describe("source maps and the upload token", () => {
  it("maps are made only with the token, hidden, uploaded and deleted; no telemetry", () => {
    const v = read("vite.config.ts");
    expect(v).toMatch(/sourcemap: token \? "hidden" : false/);
    expect(v).toMatch(/filesToDeleteAfterUpload: \["dist\/\*\*\/\*\.map"\]/);
    expect(v).toMatch(/telemetry: false/);
    expect(v).toMatch(/org: "wrangler-productions", project: "portal-web"/);
  });
  it("the token is in one build step's environment each, never at job level and never a VITE_ value", () => {
    for (const f of [".github/workflows/deploy.yml", ".github/workflows/preview.yml"]) {
      const y = read(f);
      expect(y, f).not.toMatch(/VITE_[A-Z_]*: \$\{\{ secrets\.SENTRY/);
      expect(y, f).not.toMatch(/^    env:\n(?:      .*\n)*      SENTRY_AUTH_TOKEN/m);
      for (const m of y.matchAll(/SENTRY_AUTH_TOKEN: \$\{\{ secrets\.SENTRY_AUTH_TOKEN \}\}/g)) {
        const before = y.slice(0, m.index);
        expect(before.slice(before.lastIndexOf("\n      - ")), f).toMatch(/^\n      - name: .*(build|Build)/s);
      }
      expect(y.match(/secrets\.SENTRY_AUTH_TOKEN/g)?.length, f).toBeGreaterThan(0);
    }
  });
  it("live and preview builds fail if any .map file is left in dist", () => {
    expect(read(".github/workflows/deploy.yml")).toMatch(/find dist -name '\*\.map'/);
    expect(read(".github/workflows/preview.yml")).toMatch(/find dist -name '\*\.map'/);
    const d = read(".github/workflows/deploy.yml");
    expect(d.indexOf("find dist -name '*.map'")).toBeLessThan(d.indexOf("upload-pages-artifact"));
  });
});

describe("the error page (H3-D3)", () => {
  it("shows a reference when a report was made, and today's line only when Sentry is off", () => {
    const b = read("src/ErrorBoundary.tsx");
    expect(b).toMatch(/captureError\(error, info\.componentStack\)/);
    expect(b).toMatch(/id\.slice\(0, 8\)/);
    expect(b).toMatch(/Reference: \{this\.state\.ref\}/);
    expect(b).toMatch(/this\.state\.ref\s*\?[\s\S]*?:\s*<code className="wp-errline">\{e\.name\}: \{e\.message\}/);
    expect(b).toMatch(/class NotAllowedBoundary/); // unchanged
  });
});

describe("the daily check reports to Sentry Crons (live only) and can never fail the check", () => {
  const y = read(".github/workflows/backup-check.yml");
  it("started first, finished last, prod only, DSN from the variable", () => {
    expect(y.indexOf("Sentry cron check-in, started")).toBeLessThan(y.indexOf("Compare the newest copies"));
    expect(y.indexOf("Sentry cron check-in, finished")).toBeGreaterThan(y.indexOf("Compare the newest copies"));
    expect(y.match(/\(inputs\.target \|\| 'prod'\) == 'prod'/g)?.length).toBe(2);
    expect(y).toMatch(/if: \$\{\{ always\(\) && /);
    expect(y).toMatch(/SENTRY_DSN_WEB: \$\{\{ vars\.SENTRY_DSN_WEB \}\}/);
  });
  const run = (phase: string, env: Record<string, string>) => new Promise<{ code: number; out: string }>((resolve) =>
    execFile("bash", ["scripts/backup/sentry-checkin.sh", phase], { env: { PATH: process.env.PATH!, RUNNER_TEMP: "/tmp", ...env } },
      (err, so, se) => resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: so + se })));
  it("posts start with the monitor settings, then ok with its check-in id, to the URL built from the DSN", async () => {
    const seen: Array<{ url: string; body: string }> = [];
    const server = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { seen.push({ url: req.url!, body: b }); res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); }); });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const env = { SENTRY_DSN_WEB: "https://pubkey123@o99.ingest.us.sentry.io/4455", SENTRY_CRON_BASE: base };
    try {
      expect((await run("start", env)).code).toBe(0);
      expect((await run("ok", env)).code).toBe(0);
      expect(seen[0].url).toBe("/api/4455/cron/backup-freshness/pubkey123/");
      const cfg = JSON.parse(seen[0].body);
      expect(cfg).toMatchObject({ status: "in_progress", monitor_config: { schedule: { type: "crontab", value: "23 13 * * *" }, checkin_margin: 720, max_runtime: 30, timezone: "UTC", failure_issue_threshold: 1 } });
      expect(cfg.check_in_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/); // made here, Sentry takes it
      expect(seen[1].url).toBe(`/api/4455/cron/backup-freshness/pubkey123/?status=ok&check_in_id=${cfg.check_in_id}`);
    } finally { server.close(); }
  }, 30_000);
  it("with no DSN, a bad DSN or Sentry down: a warning and exit 0, never a failure", async () => {
    expect(await run("start", {})).toMatchObject({ code: 0, out: expect.stringContaining("::warning::") });
    expect(await run("error", { SENTRY_DSN_WEB: "nonsense" })).toMatchObject({ code: 0 });
    expect(await run("ok", { SENTRY_DSN_WEB: "https://k@o1.ingest.us.sentry.io/1", SENTRY_CRON_BASE: "http://127.0.0.1:9" })).toMatchObject({ code: 0, out: expect.stringContaining("::warning::") });
    expect((await run("ok", { SENTRY_DSN_WEB: "https://k@evil.example.com/1" })).out).toMatch(/unexpected Sentry host/);
  }, 30_000);
});
