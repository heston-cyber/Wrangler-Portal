// @vitest-environment node
// H4 part B (Dec 26, 2026): which GitHub environment each job with a key runs in, one test run per change, and the scan for leaked
// keys. A new job that names one of these secrets fails here until it's put in the right environment.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, test } from "vitest";

const DIR = ".github/workflows/";
const files = readdirSync(DIR).filter((f) => f.endsWith(".yml"));
const text = (f: string) => readFileSync(DIR + f, "utf8");
/** The jobs of a workflow, as text: everything under "jobs:" cut at each two-space key. */
const jobs = (f: string) => {
  const body = text(f).split(/^jobs:\n/m)[1] ?? "";
  return body.split(/^(?=  [a-z][\w-]*:\n)/m).filter((j) => /^  [a-z]/.test(j)).map((j) => ({ job: `${f} ${/^  ([\w-]+):/.exec(j)![1]}`, j, env: /^    environment: (\S+)/m.exec(j)?.[1] ?? "" }));
};
const all = files.flatMap(jobs);

describe("keys work only from the right branch", () => {
  // Held by an environment, not the repository. "production" and "production-checks" are main only; "preview" is phase2 only.
  const HELD = ["BACKUP_PASSPHRASE", "BACKUP_PASSPHRASE_NEW", "BUNNY_BACKUP_ZONE", "BUNNY_BACKUP_PASSWORD", "BUNNY_BACKUP_HOST", "DROPBOX_REFRESH_TOKEN", "CLOUDFLARE_API_TOKEN", "SENTRY_AUTH_TOKEN"];
  // The old way back goes with GitHub Pages, before the keys move.
  const LEAVING = ["hosting-way-back.yml way-back"];
  test("every job that names one runs in the environment that holds it", () => {
    const using = all.filter(({ j }) => HELD.some((s) => new RegExp(`secrets\\.${s}\\b`).test(j))).filter(({ job }) => !LEAVING.includes(job));
    expect(Object.fromEntries(using.map(({ job, env }) => [job, env]))).toEqual({
      "backup.yml backup": "production-checks", "backup-check.yml check": "production-checks", "backup-relock.yml relock": "production-checks",
      "restore-drill.yml drill": "production-checks", "cloudflare.yml deploy": "production-checks", "demo.yml demo": "production-checks",
      "sunplanner.yml deploy": "production-checks", "hosting-rollback.yml rollback": "production-checks",
      "deploy.yml build": "production", "preview.yml preview": "preview",
    });
  });
  test("no job outside those hands on every secret, and none that runs on a pull request names any", () => {
    expect(all.filter(({ j }) => /secrets: inherit/.test(j)).map((x) => x.job)).toEqual(["deploy.yml backup"]);
    for (const f of files.filter((n) => /^  pull_request/m.test(text(n)))) expect(text(f), f).not.toMatch(/secrets\./);
    for (const f of files) expect(text(f), f).not.toMatch(/pull_request_target/);
  });
});

describe("each change is tested once", () => {
  const yml = text("tests.yml");
  test("Tests runs for pull requests, for the workflows that call it, and by hand; never on a plain push", () => {
    expect(/^on:\n([\s\S]*?)\n\n/m.exec(yml)![1].match(/^  \w+/gm)!.map((s) => s.trim())).toEqual(["pull_request", "workflow_call", "workflow_dispatch"]);
  });
  test("only a pull request's older run is ever stopped; a called run has a group of its own", () => {
    expect(yml).toContain("format('tests-pr-{0}', github.event.pull_request.number) || format('tests-run-{0}', github.run_id)");
    expect(yml).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
  });
  test("Deploy and Preview still run every test before anything goes out", () => {
    for (const [f, first] of [["deploy.yml", "backup"], ["preview.yml", "preview"]]) {
      expect(text(f), f).toMatch(/  tests:\n    uses: \.\/\.github\/workflows\/tests\.yml/);
      expect(all.find((x) => x.job === `${f} ${first}`)!.j).toMatch(/needs: tests\n/);
    }
    expect(all.find((x) => x.job === "deploy.yml build")!.j).toMatch(/needs: \[tests, backup\]/);
    for (const step of ["npx vitest run", "npx tsc --noEmit -p convex", "npm run build"]) expect(yml).toContain(`run: ${step}\n`);
  });
  test("Demo follows a Deploy of main that went through, on the same commit; by hand it needs its own tests", () => {
    const y = text("demo.yml"), demo = all.find((x) => x.job === "demo.yml demo")!.j;
    expect(y).toMatch(/  workflow_run:\n    workflows: \[Deploy\]\n    types: \[completed\]\n    branches: \[main\]\n/);
    expect(y).not.toMatch(/^  push:/m);
    expect(demo).toContain("github.event_name == 'workflow_dispatch' && needs.tests.result == 'success'");
    expect(demo).toContain("github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.head_branch == 'main'");
    expect(demo).toContain("ref: ${{ github.event.workflow_run.head_sha || github.sha }}");
  });
});

describe("the scan for leaked keys", () => {
  const yml = text("tests.yml"), conf = readFileSync(".gitleaks.toml", "utf8");
  test("a fixed version, checked before it runs, before anything else is installed, and it never prints what it found", () => {
    expect(yml).toMatch(/VERSION: \d+\.\d+\.\d+\n\s+SHA256: [0-9a-f]{64}\n/);
    expect(yml.indexOf("sha256sum -c")).toBeLessThan(yml.indexOf("tar -xzf gitleaks.tgz"));
    expect(yml.indexOf("gitleaks.tgz")).toBeLessThan(yml.indexOf("run: npm ci"));
    expect(yml).toContain("--redact=100");
    expect(yml).not.toMatch(/\.(Secret|Match|Author|Email)\b/);
    expect(yml).not.toMatch(/Scan this[\s\S]{0,400}continue-on-error/);
  });
  test("allows single files only, each with a reason; only the sample data goes by file alone", () => {
    const lists = conf.split("[[allowlists]]").slice(1);
    expect(conf).toContain("useDefault = true");
    for (const l of lists) {
      expect(l).toMatch(/description = ".{10,}"/);
      expect(l).toMatch(/paths = \['''\^[^']+\\\.(ts|json)\$'''\]/);
      if (!l.includes("fixtures")) expect(l).toMatch(/condition = "AND"[\s\S]*regexes = \['''\^.+\$'''\]/);
    }
  });
});

describe("the way back finds a build by its commit", () => {
  test("Deploy puts the same tag on both live Workers, Preview tags its own, as long as the script expects", () => {
    expect(text("deploy.yml")).toContain('tag="${GITHUB_SHA:0:12}"');
    expect(text("deploy.yml").match(/wrangler@4 deploy --tag "\$tag" --message "\$note"/g)).toHaveLength(2);
    expect(text("preview.yml")).toContain('wrangler@4 deploy --tag "${GITHUB_SHA:0:12}"');
    expect(readFileSync("scripts/hosting-rollback.mjs", "utf8")).toContain("TAG_LENGTH = 12");
  });
  test("it runs from main only, with a typed confirmation, and inputs never reach the shell as text", () => {
    const y = text("hosting-rollback.yml");
    expect(y).toContain('[ "$GITHUB_REF" = refs/heads/main ]');
    expect(y).toContain('[ "$CONFIRM" = "roll back" ]');
    expect(y.split("\n").filter((l) => l.includes("${{ inputs.") && !/^\s+(CONFIRM|TARGET|VERSION|if): /.test(l))).toEqual([]);
  });
});
