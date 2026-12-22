// H4 (Dec 16, 2026): the portal's own Cloudflare Worker (infra/cloudflare-app) and the signing site's Worker
// (infra/cloudflare-sign) now serve from their own copy of the build (the ASSETS binding). HTMLRewriter exists only in
// Cloudflare's runtime, so a small stand-in covers the three things the Workers ask of it; the real thing is checked in
// the Workers runtime itself (docs/HOSTING.md, H4-T1 to T3).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
// @ts-expect-error plain JS Worker
import app, { fallbackPage } from "../infra/cloudflare-app/app-worker.js";
// @ts-expect-error plain JS Worker
import sign from "../infra/cloudflare-sign/sign-worker.js";

class FakeRewriter {
  private h: Array<[string, { element: (el: Record<string, (...a: unknown[]) => void>) => void }]> = [];
  on(sel: string, handler: { element: (el: Record<string, (...a: unknown[]) => void>) => void }) { this.h.push([sel, handler]); return this; }
  transform(res: Response) {
    const self = this;
    const done = res.text().then((html) => {
      let out = html;
      for (const [sel, hd] of self.h) {
        if (sel.startsWith("meta")) out = out.replace(/<meta (?:property="og:|name="twitter:)[^>]*>/g, () => { hd.element({ remove() {} }); return ""; });
        else if (sel === "title") out = out.replace(/<title>[^<]*<\/title>/, () => { let t = ""; hd.element({ setInnerContent: (x: unknown) => { t = String(x); } }); return `<title>${t}</title>`; });
        else if (sel === "head") out = out.replace("</head>", () => { let a = ""; hd.element({ append: (x: unknown) => { a = String(x); } }); return `${a}</head>`; });
      }
      return out;
    });
    return new Response(new ReadableStream({ async start(c) { c.enqueue(new TextEncoder().encode(await done)); c.close(); } }), { status: res.status, headers: res.headers });
  }
}

const PAGE = `<!doctype html><html><head><title>WranglerPortal</title><meta property="og:title" content="WranglerPortal"><meta name="twitter:card" content="summary"></head><body>app</body></html>`;
const html = (status = 200) => new Response(PAGE, { status, headers: { "content-type": "text/html; charset=utf-8", etag: '"x"' } });
const TOKEN = "nNhd2kkMd5O7FEDNOpgdpg";
let seen: string[] = [];
const assets = (fn?: (u: URL, r: Request) => Response | Promise<Response>) => ({ fetch: async (r: Request) => { const u = new URL(r.url); seen.push(`${r.method} ${u.pathname}`); return fn ? fn(u, r) : html(); } });
const realFetch = globalThis.fetch;

beforeEach(() => { seen = []; (globalThis as unknown as { HTMLRewriter: unknown }).HTMLRewriter = FakeRewriter; });
afterEach(() => { globalThis.fetch = realFetch; vi.restoreAllMocks(); });

describe("the portal's Worker (infra/cloudflare-app)", () => {
  test("a page: the build's index.html, never cached, with the security headers", async () => {
    const res = await app.fetch(new Request("https://next.wranglerportal.com/projects/abc"), { ASSETS: assets() });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("app");
    expect(seen).toEqual(["GET /projects/abc"]);
    expect(res.headers.get("cache-control")).toBe("no-cache");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("strict-transport-security")).toMatch(/max-age=31536000/);
  });
  test("Google's answer (/google/callback) goes to the backend as it came, and on to where the backend says; never kept", async () => {
    const calls: Array<[string, unknown]> = [];
    for (const to of ["https://app.wranglerportal.com/settings/calendar?gcode=c1&gstate=s1", "wranglerportal://calendar-added?gcode=c1&gstate=s1", "wranglerportal-mac://calendar-added?gcode=c1&gstate=s1"]) {
      globalThis.fetch = (async (u: string, init: RequestInit) => { calls.push([String(u), init?.redirect]); return new Response(null, { status: 302, headers: { location: to } }); }) as typeof fetch;
      const res = await app.fetch(new Request("https://app.wranglerportal.com/google/callback?code=4%2Fc1&state=s1"), { ASSETS: assets() });
      expect([res.status, res.headers.get("location"), res.headers.get("cache-control"), res.headers.get("referrer-policy")]).toEqual([302, to, "no-store", "no-referrer"]);
    }
    expect(calls[0]).toEqual(["https://handsome-hummingbird-11.convex.site/calendar/callback?code=4%2Fc1&state=s1", "manual"]);
    expect(seen).toEqual([]); // the app's own page is never loaded with the code
    // The Mac app's own page comes through as it was made, with its rules.
    globalThis.fetch = (async () => new Response("<p>Back to WP</p>", { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'" } })) as typeof fetch;
    const page = await app.fetch(new Request("https://app.wranglerportal.com/google/callback?code=c1&state=s1"), { ASSETS: assets() });
    expect([page.status, await page.text(), page.headers.get("content-security-policy"), page.headers.get("cache-control"), page.headers.get("referrer-policy")]).toEqual([200, "<p>Back to WP</p>", "default-src 'none'", "no-store", "no-referrer"]);
    for (const bad of [async () => new Response("no", { status: 500 }), async () => new Response("ok"), async () => { throw new Error("down"); }]) {
      globalThis.fetch = bad as typeof fetch;
      expect((await app.fetch(new Request("https://app.wranglerportal.com/google/callback?code=c"), { ASSETS: assets() })).status).toBe(503);
    }
  });
  test("a page path the assets don't have is the app's index.html; a missing file is a plain 404", async () => {
    const onlyRoot = assets((u) => (u.pathname === "/" ? html() : new Response("Not found", { status: 404, headers: { "cache-control": "public, max-age=31536000, immutable" } })));
    for (const path of ["/projects/abc", "/settings/security", "/x/nNhd2kkMd5O7FEDNOpgdpg", "/inbox/"]) {
      seen = [];
      const res = await app.fetch(new Request(`https://next.wranglerportal.com${path}`), { ASSETS: onlyRoot });
      expect(res.status, path).toBe(200);
      expect(await res.text(), path).toContain("app");
      expect(res.headers.get("cache-control"), path).toBe("no-cache");
      expect(seen, path).toEqual([`GET ${path}`, "GET /"]);
    }
    for (const path of ["/assets/does-not-exist.js", "/lab/nothing.mp4", "/robots.txt", "/brand/gone.png"]) {
      const res = await app.fetch(new Request(`https://next.wranglerportal.com${path}`), { ASSETS: onlyRoot });
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).not.toContain("app"); // never the page in a file's place
      expect(res.headers.get("cache-control"), path).toBe("no-store"); // never kept, even under _headers' immutable
    }
    // HEAD for a page path works the same; other methods are not turned into pages
    expect((await app.fetch(new Request("https://next.wranglerportal.com/projects/abc", { method: "HEAD" }), { ASSETS: onlyRoot })).status).toBe(200);
    expect((await app.fetch(new Request("https://next.wranglerportal.com/projects/abc", { method: "POST", body: "x" }), { ASSETS: onlyRoot })).status).toBe(404);
  });
  test("a share link: the preview tags are written into the page, and it always goes out as 200", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (u: string) => { calls.push(String(u)); return new Response(JSON.stringify({ siteName: "Wrangler", title: 'Spring "launch" <cut>', description: "d", url: `https://next.wranglerportal.com/s/${TOKEN}`, image: "https://img/x.png" }), { status: 200 }); }) as typeof fetch;
    const res = await app.fetch(new Request(`https://next.wranglerportal.com/s/${TOKEN}/v/abcdefghij0123456789`), { ASSETS: assets((_, r) => (new URL(r.url).pathname === "/" ? html(200) : html(404))) });
    expect(res.status).toBe(200);
    expect(seen).toEqual(["GET /"]); // asked for the app page, not the link's own path
    expect(calls).toEqual([`https://handsome-hummingbird-11.convex.site/og/s/${TOKEN}?v=abcdefghij0123456789`]);
    const body = await res.text();
    expect(body).toContain('<meta property="og:title" content="Spring &quot;launch&quot; &lt;cut&gt;">');
    expect(body).toContain("<title>Spring \"launch\" <cut> · Wrangler</title>");
    expect(body.match(/og:title/g)).toHaveLength(1); // the app's own default tag was removed
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("etag")).toBeNull(); // index.html's etag doesn't describe a rewritten share page
  });
  test("a share link is always fetched as the full page (the visitor's cache validators are not passed on)", async () => {
    globalThis.fetch = (async () => { throw new Error("down"); }) as typeof fetch;
    let inm: string | null = "unset";
    const res = await app.fetch(new Request(`https://next.wranglerportal.com/s/${TOKEN}`, { headers: { "if-none-match": '"x"' } }), { ASSETS: assets((_, r) => { inm = r.headers.get("if-none-match"); return html(200); }) });
    expect(inm).toBeNull();
    expect(res.status).toBe(200);
  });
  test("a share link with the backend quiet: the plain page, still 200", async () => {
    globalThis.fetch = (async () => { throw new Error("down"); }) as typeof fetch;
    const res = await app.fetch(new Request(`https://next.wranglerportal.com/s/${TOKEN}`), { ASSETS: assets() });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('content="WranglerPortal"');
    globalThis.fetch = (async () => new Response("no", { status: 500 })) as typeof fetch;
    expect((await app.fetch(new Request(`https://next.wranglerportal.com/s/${TOKEN}`), { ASSETS: assets() })).status).toBe(200);
  });
  test("only GET share links are rewritten; other paths and methods are not", async () => {
    globalThis.fetch = (async () => { throw new Error("must not be called"); }) as typeof fetch;
    for (const path of ["/s/short", "/s/", `/s/${TOKEN}/x`, "/sign/home", "/settings"]) {
      const res = await app.fetch(new Request(`https://next.wranglerportal.com${path}`), { ASSETS: assets() });
      expect(res.status, path).toBe(200);
    }
    const post = await app.fetch(new Request(`https://next.wranglerportal.com/s/${TOKEN}`, { method: "POST", body: "x" }), { ASSETS: assets() });
    expect(post.status).toBe(200);
    expect(seen.at(-1)).toBe(`POST /s/${TOKEN}`);
  });
  test("the assets failing: a branded 503 page that retries, with no outside files", async () => {
    for (const env of [{ ASSETS: { fetch: async () => { throw new Error("boom"); } } }, { ASSETS: assets(() => new Response("bad gateway", { status: 502 })) }, { ASSETS: assets(() => new Response("x", { status: 500 })) }]) {
      const res = await app.fetch(new Request("https://next.wranglerportal.com/"), env);
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("30");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("content-type")).toMatch(/text\/html/);
      const body = await res.text();
      expect(body).toContain("We'll be right back");
      expect(body).not.toMatch(/(?:src|href)=["']?(?:https?:)?\/\//i); // inline only: it has to work when nothing else does
      expect(body).not.toMatch(/<link|@import|url\(/i);
    }
    expect((await fallbackPage().text())).toContain("WranglerPortal");
  });
  test("a share link when the assets fail is the branded page too", async () => {
    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
    const res = await app.fetch(new Request(`https://next.wranglerportal.com/s/${TOKEN}`), { ASSETS: { fetch: async () => { throw new Error("boom"); } } });
    expect(res.status).toBe(503);
  });
  test("a file that does reach the Worker keeps its type and gains the security headers", async () => {
    const res = await app.fetch(new Request("https://next.wranglerportal.com/x.json"), { ASSETS: assets(() => new Response("{}", { headers: { "content-type": "application/json" } })) });
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBeNull();
  });
});

describe("the signing site's Worker (infra/cloudflare-sign) serves its own copy", () => {
  const env = (fn?: (u: URL) => Response) => ({ ASSETS: assets((u) => (fn ? fn(u) : html())) });
  test("every page path is the app's page with the signing headers, and the title is Wrangler Sign", async () => {
    for (const path of [`/${TOKEN}`, `/c/${TOKEN}`, `/x/${TOKEN}`, "/verify", "/"]) {
      seen = [];
      const res = await sign.fetch(new Request(`https://sign.wranglerportal.com${path}`), env());
      expect(res.status, path).toBe(200);
      expect(seen, path).toEqual(["GET /"]);
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const body = await res.text();
      expect(body).toContain("<title>Wrangler Sign</title>");
      expect(body).not.toMatch(/og:title|twitter:card/);
      expect(body).toContain('<meta name="robots" content="noindex, nofollow">');
    }
  });
  test("only /assets, /brand and the icon are served as files; everything else is 404, from the Worker", async () => {
    const ok = await sign.fetch(new Request("https://sign.wranglerportal.com/assets/main-AbC123.js"), env(() => new Response("code", { headers: { "content-type": "text/javascript" } })));
    expect(ok.status).toBe(200);
    expect(seen).toEqual(["GET /assets/main-AbC123.js"]);
    expect(ok.headers.get("x-frame-options")).toBe("DENY");
    for (const path of ["/lab/frametest_23976_h264.mp4", "/sw.js", "/index.html", "/404.html"]) {
      seen = [];
      expect((await sign.fetch(new Request(`https://sign.wranglerportal.com${path}`), env())).status, path).toBe(404);
      expect(seen, path).toEqual([]);
    }
    expect((await sign.fetch(new Request("https://sign.wranglerportal.com/favicon.png"), env(() => new Response("png")))).status).toBe(200);
  });
  test("a missing build file is a real 404 (no page in its place); other methods are refused", async () => {
    const miss = await sign.fetch(new Request("https://sign.wranglerportal.com/assets/gone.js"), env(() => new Response("Not found", { status: 404 })));
    expect(miss.status).toBe(404);
    expect(await miss.text()).not.toContain("<html");
    expect((await sign.fetch(new Request("https://sign.wranglerportal.com/", { method: "POST", body: "x" }), env())).status).toBe(405);
  });
});

describe("the wiring", () => {
  const t = (p: string) => readFileSync(p, "utf8");
  test("both Workers read the same dist; the portal's runs only for paths with no file and on next. and (since the cutover) app.", () => {
    const a = t("infra/cloudflare-app/wrangler.toml"), s = t("infra/cloudflare-sign/wrangler.toml");
    for (const f of [a, s]) { expect(f).toMatch(/directory = "\.\.\/\.\.\/dist"/); expect(f).toMatch(/binding = "ASSETS"/); }
    expect(a).toMatch(/pattern = "next\.wranglerportal\.com", custom_domain = true/);
    expect(a).toMatch(/pattern = "app\.wranglerportal\.com", custom_domain = true/); // cutover, Heston's go Dec 16 10:00 PM CT
    expect(a).toMatch(/not_found_handling = "none"/); // the Worker, not the assets, answers page paths with index.html
    expect(a).not.toMatch(/^run_worker_first/m); // built files straight from the assets; only paths with no file reach the Worker
    expect(s).toMatch(/run_worker_first = true/);
    expect(s).not.toMatch(/not_found_handling/); // a missing file on the signing host stays a 404
  });
  test("public/_headers: long cache for hashed files, fresh checks for sw.js and the manifest, security headers everywhere", () => {
    const h = t("public/_headers");
    expect(h).toMatch(/\/assets\/\*\n {2}Cache-Control: public, max-age=31536000, immutable/);
    expect(h).toMatch(/\/sw\.js\n {2}Cache-Control: no-cache/);
    expect(h).toMatch(/\/manifest\.webmanifest\n {2}Cache-Control: no-cache/);
    expect(h).toMatch(/\n\/\n {2}Cache-Control: no-cache/); // the app page itself
    for (const k of ["Strict-Transport-Security", "X-Content-Type-Options", "Referrer-Policy: strict-origin-when-cross-origin", "X-Frame-Options: DENY"]) expect(h).toContain(k);
    expect(h.split("\n").filter((l) => /^\S/.test(l) && !l.startsWith("#")).length).toBeLessThan(100);
  });
  test("Deploy puts the build on Cloudflare after the no-source-map check; a failure turns the run red without stopping Pages; the old workflow no longer deploys the signing Worker", () => {
    const d = t(".github/workflows/deploy.yml"), c = t(".github/workflows/cloudflare.yml"), sm = t(".github/workflows/smoke.yml");
    expect(d.indexOf("No source map may be published")).toBeLessThan(d.indexOf("Put the build on Cloudflare Workers"));
    expect(d).toMatch(/id: cf\n[\s\S]*continue-on-error: true/);
    expect(d).toContain("cd infra/cloudflare-app && npx --yes wrangler@4 deploy");
    expect(d.indexOf("bash scripts/cf-release-app-cname.sh")).toBeLessThan(d.indexOf("cd infra/cloudflare-app && npx")); // frees app. first
    const rel = t("scripts/cf-release-app-cname.sh");
    expect(rel).toContain('select(.content == "heston-cyber.github.io")'); // only the old Pages record, nothing else on app.
    expect(rel).toContain('type=CNAME&name=app.wranglerportal.com');
    expect(rel).toContain("{id, type, name, content, proxied, ttl}");
    expect(rel.indexOf("The Cloudflare token needs Zone > DNS > Edit")).toBeLessThan(rel.indexOf("-X DELETE")); // an unreadable list stops it before any delete // the removed record is logged for the way back
    expect(d.indexOf("npx --yes wrangler@4 --version")).toBeLessThan(d.indexOf("bash scripts/cf-release-app-cname.sh")); // no install inside the gap
    expect(d).toContain("cd infra/cloudflare-sign && npx --yes wrangler@4 deploy");
    expect(d).toMatch(/workers-check:\n {4}needs: build\n {4}if: \$\{\{ needs\.build\.outputs\.workers == 'failure' \}\}/);
    expect(d).toMatch(/deploy:\n {4}needs: build\n/); // Pages still waits for the build only
    expect(c).not.toContain("infra/cloudflare-sign");
    expect(sm).toContain("node scripts/hosting-check.mjs");
  });
  test("the way back: dispatch only, main only, typed confirmation; removes the Worker's app. domain and re-adds the Pages CNAME; the hosting check covers app.", () => {
    const w = t(".github/workflows/hosting-way-back.yml"), hc = t("scripts/hosting-check.mjs"), og = t("infra/cloudflare/wrangler.toml");
    expect(w).toMatch(/on:\n {2}workflow_dispatch:/);
    expect(w).not.toMatch(/\n {2}push:/);
    expect(w).toContain("github.ref == 'refs/heads/main' && inputs.confirm == 'way back'");
    expect(w).toContain("workers/domains?hostname=app.wranglerportal.com");
    expect(w).toContain('"type":"CNAME","name":"app.wranglerportal.com","content":"heston-cyber.github.io","proxied":true');
    expect(hc).toContain('"next.wranglerportal.com app.wranglerportal.com"');
    expect(hc).toContain("x-github-request-id");
    expect(og).toContain('pattern = "app.wranglerportal.com/s/*"'); // kept 7 days: harmless in front of the Worker, and the way back needs it
  });
});
