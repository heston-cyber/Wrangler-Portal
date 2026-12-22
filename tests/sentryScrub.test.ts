// @vitest-environment node
// Hardening H3 (Dec 16, 2026): what an error report may carry out of the browser. Every rule in the brief, as a test.
import { describe, expect, it } from "vitest";
import { scrub, scrubCrumb, scrubText, scrubUrl } from "../src/lib/sentryScrub";
import { clean } from "../convex/siteWatch";

const KINDS = ["s", "q", "p", "b", "i", "m", "dl", "sub", "call", "x", "join", "cd", "kit", "cv", "pk"];
const TOKEN = "nNhd2kkMd5O7FEDNOpgdpg";

describe("path tokens", () => {
  it("every no-login kind: the segment after it becomes :token", () => {
    for (const k of KINDS) expect(scrubUrl(`https://app.wranglerportal.com/${k}/${TOKEN}`), k).toBe(`https://app.wranglerportal.com/${k}/:token`);
    expect(scrubUrl(`/team/join/${TOKEN}`)).toBe("/team/join/:token");
  });
  it("origin and path only: no query, no hash; deeper segments of a link are masked too", () => {
    expect(scrubUrl(`https://app.wranglerportal.com/s/${TOKEN}/v/vid123456?version=2&note=abc#frame=40`)).toBe("https://app.wranglerportal.com/s/:token/v/:token");
    expect(scrubUrl(`/x/c/${TOKEN}`)).toBe("/x/c/:token");
    expect(scrubUrl("/x/verify")).toBe("/x/verify");
    expect(scrubUrl("/projects/abc?tab=tasks#top")).toBe("/projects/abc");
  });
  it("other pages are left alone", () => {
    expect(scrubUrl("https://app.wranglerportal.com/payments/invoices")).toBe("https://app.wranglerportal.com/payments/invoices");
    expect(scrubUrl("/")).toBe("/");
  });
  it("the router's own no-login kinds are all covered (App.tsx)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/App.tsx", "utf8");
    const found = new Set([...src.matchAll(/\/\^\\\/(s|q|p|b|i|m|dl|sub|call|x|cd|kit|cv|guest|book|d)\\\//g)].map((m) => m[1]));
    for (const k of found) expect(scrubUrl(`/${k}/${TOKEN}`), k).toBe(`/${k}/:token`);
    expect(found.size).toBeGreaterThan(8);
  });
});

describe("text", () => {
  it("emails, keys, long tokens, phone numbers and long digit runs", () => {
    const s = scrubText("pat.test@example.com sk_test_ABCDEF1234567890 whsec_abcdefgh12 link q8Zk3mN7vR2xT5pL9wB4cD phone (555) 010-4477 and +1 555 010 4477 id 12345678 order 4521");
    expect(s).not.toMatch(/pat\.test|example\.com|ABCDEF|abcdefgh12|q8Zk3|010-4477|555 010|12345678/);
    expect(s).toContain("order 4521"); // short numbers stay
  });
  it("shares its rules with the Site watch (one shared file)", () => {
    const s = "mail a@b.co key sk_live_123456789 token Abcdefghijklmnop1234";
    expect(scrubText(s)).toBe(clean(s, 999));
  });
  it("Convex validator text is cut from Value:/Object:/Arguments: on", () => {
    const t = '[CONVEX M(shares:create)] ArgumentValidationError: Value does not match validator.\nPath: .email\nValue: "pat.test@example.com"\nValidator: v.string()';
    const out = scrubText(t);
    expect(out).toContain("Value does not match validator."); // (the long error name is masked like any 16+ character word)
    expect(out).toContain("Path: .email");
    expect(out).not.toMatch(/Value:|pat\.test|Validator/);
    expect(scrubText("Called with Arguments: {\"clientEmail\":\"x\"}")).not.toMatch(/clientEmail/);
  });
});

describe("a whole event", () => {
  const event = () => ({
    event_id: "0123456789abcdef0123456789abcdef", release: "abc", environment: "preview",
    request: { url: `https://app.wranglerportal.com/s/${TOKEN}?note=a1b2#x`, method: "GET", headers: { Cookie: "s=1", "User-Agent": "x", Referer: "https://app/s/zzz" }, cookies: { a: "b" }, data: { name: "Jane" }, query_string: "note=a1b2" },
    transaction: `/s/${TOKEN}`,
    exception: { values: [{ type: "Error", value: "failed for pat.test@example.com call 555 010 4477", stacktrace: { frames: [{ filename: "https://app.wranglerportal.com/assets/index-Ab12.js?x=1", abs_path: "https://app.wranglerportal.com/assets/index-Ab12.js?x=1", lineno: 10, colno: 5, function: "f", vars: { name: "Jane" }, context_line: "const secret = 1" }] } }] },
    breadcrumbs: [
      { category: "fetch", data: { method: "POST", url: `https://x.convex.cloud/api/s/${TOKEN}?a=1`, status_code: 200, request_body: "{\"name\":\"Jane\"}", response_body: "secret" } },
      { category: "navigation", data: { from: `/s/${TOKEN}?q=1`, to: `/i/${TOKEN}#x` } },
      { category: "ui.click", message: "button mail pat.test@example.com" },
    ],
    extra: { who: "pat.test@example.com", nested: { k: "sk_test_ABCDEF1234567890" } },
    contexts: { react: { componentStack: "at Foo (https://a/b.js?t=1)" }, device: { family: "Mac" } },
    tags: { page: `/s/${TOKEN}` },
    user: { id: "k17abc", email: "pat.test@example.com", username: "pat", ip_address: "203.0.113.9", name: "Pat" },
  });
  it("is cut down to what the brief allows", () => {
    const out = scrub(event());
    const json = JSON.stringify(out);
    expect(out.request).toEqual({ url: "https://app.wranglerportal.com/s/:token", method: "GET" });
    expect(out.transaction).toBe("/s/:token");
    for (const bad of [TOKEN, "pat.test", "example.com", "555 010", "Jane", "Cookie", "User-Agent", "secret", "ABCDEF", "?note", "#x", "note=a1b2", "203.0.113.9"]) expect(json, bad).not.toContain(bad);
    expect(out.user).toEqual({ id: "k17abc" });
    const f = out.exception.values[0].stacktrace.frames[0];
    expect(f).toMatchObject({ filename: "https://app.wranglerportal.com/assets/index-Ab12.js", lineno: 10, colno: 5, function: "f" });
    expect(out.breadcrumbs[0].data).toEqual({ method: "POST", status_code: 200, url: "https://x.convex.cloud/api/s/:token" });
    expect(out.breadcrumbs[1].data).toEqual({ from: "/s/:token", to: "/i/:token" });
    expect(out.contexts.device).toEqual({ family: "Mac" });
    expect(out.event_id).toBe("0123456789abcdef0123456789abcdef"); // ids and release are left alone
  });
  it("no user id, no user; a user with no id keeps nothing", () => {
    expect(scrub({ user: { email: "a@b.co" } }).user).toBeUndefined();
    expect(scrub({}).user).toBeUndefined();
  });
  it("contexts that could hold app data (state, response) are masked too", () => {
    const out = scrub({ contexts: { state: { state: { value: { email: "pat.test@example.com" } } }, response: { headers: { "set-cookie": "a=1" }, body: "ring 555 010 4477" } } });
    const json = JSON.stringify(out.contexts);
    for (const bad of ["pat.test", "555 010"]) expect(json, bad).not.toContain(bad);
  });
  it("a breadcrumb alone is masked", () => {
    const c = scrubCrumb({ category: "fetch", data: { method: "GET", url: `/dl/${TOKEN}?x=1`, status_code: 500, response_body_size: 12 } })!;
    expect(c.data).toEqual({ method: "GET", status_code: 500, url: "/dl/:token" });
  });
});
