// @vitest-environment jsdom
// H3 privacy check S8 (hardening thread, Dec 16): hostile inputs through a real Sentry client started with the site's own
// options (fake transport). Every case below leaked in the first build; the report is read as the transport received it.
import { afterEach, describe, expect, it } from "vitest";
import * as Sentry from "@sentry/react";
import { sentryOptions } from "../src/lib/sentry";
import { scrub, scrubText, scrubUrl } from "../src/lib/sentryScrub";

const TOKEN = "nNhd2kkMd5O7FEDNOpgdpg";
const sent: string[] = [];
function start() {
  Sentry.init({
    ...sentryOptions("https://k@o1.ingest.us.sentry.io/1", "live", "rel1"),
    transport: () => ({ send: async (env: unknown) => { sent.push(JSON.stringify(env)); return {}; }, flush: async () => true }),
  });
}
afterEach(async () => { await Sentry.close(0); sent.length = 0; });

describe("F1 sign-host links have no /x/ prefix", () => {
  it("scrubUrl masks /<token> and /c/<token>", () => {
    expect(scrubUrl(`https://sign.wranglerportal.com/${TOKEN}`)).toBe("https://sign.wranglerportal.com/:id");
    expect(scrubUrl(`https://sign.wranglerportal.com/c/${TOKEN}`)).toBe("https://sign.wranglerportal.com/c/:id");
    expect(scrubUrl(`https://sign.wranglerportal.com/x/${TOKEN}`)).toBe("https://sign.wranglerportal.com/x/:token");
    expect(scrubUrl("https://sign.wranglerportal.com/verify")).toBe("https://sign.wranglerportal.com/verify");
  });
  it.each([`/${TOKEN}`, `/c/${TOKEN}`, `/x/${TOKEN}`, `/x/c/${TOKEN}`])("a real report from %s never holds the token (request, crumbs)", async (path) => {
    start();
    history.replaceState(null, "", `${path}?name=Zeb#frag`);
    Sentry.addBreadcrumb({ category: "navigation", data: { from: "/", to: path } });
    Sentry.captureException(new Error("Signing page failed to draw"));
    await Sentry.flush(2000);
    const all = sent.join("\n");
    expect(all).toContain("Signing page failed to draw");
    expect(all).not.toContain(TOKEN);
    expect(all).not.toMatch(/\?name=|#frag/);
  });
});

describe("F2 addresses that are themselves keys", () => {
  it("Bunny directory links and Convex stored-file addresses are masked", () => {
    const b = scrubUrl("https://vz-1a2b3c.b-cdn.net/bcdn_token=HS256-AbCdEf0123456789abcdefABCDEF_-xyz&token_path=%2Fabc%2F&expires=1798000000/abc/playlist.m3u8");
    expect(b).not.toMatch(/HS256|bcdn_token|expires/);
    expect(b.startsWith("https://vz-1a2b3c.b-cdn.net/")).toBe(true);
    const s = scrubUrl("https://handsome-hummingbird-11.convex.cloud/api/storage/3f2c1e0a-9b7d-4c1e-8f2a-1b2c3d4e5f60");
    expect(s).toBe("https://handsome-hummingbird-11.convex.cloud/api/storage/:id");
  });
  it("through a real client: fetch and navigation crumbs", async () => {
    start();
    Sentry.addBreadcrumb({ category: "fetch", type: "http", data: { method: "GET", url: "https://vz-1.b-cdn.net/bcdn_token=HS256-AbCdEf0123456789abcdef&expires=1798000000/abc/seg1.ts", status_code: 200 } });
    Sentry.addBreadcrumb({ category: "xhr", data: { method: "GET", url: "https://x.convex.cloud/api/storage/3f2c1e0a-9b7d-4c1e-8f2a-1b2c3d4e5f60", status_code: 200 } });
    Sentry.addBreadcrumb({ category: "navigation", data: { from: "/clients/Acme%20Corp", to: `/s/q8Zk3mN7vR2xT5pL9wB4cD/v/k17abc` } });
    Sentry.captureException(new Error("boom"));
    await Sentry.flush(2000);
    const all = sent.join("\n");
    for (const bad of ["HS256-", "bcdn_token", "3f2c1e0a", "Acme", "q8Zk3mN7vR2xT5pL9wB4cD", "k17abc"]) expect(all, bad).not.toContain(bad);
  });
  it("route words and bundle names stay readable", () => {
    expect(scrubUrl("/projects/payments/not-attached")).toBe("/projects/payments/not-attached");
    expect(scrubUrl("/settings/subscriptions")).toBe("/settings/subscriptions");
    const e = scrub({ exception: { values: [{ type: "Error", value: "x", stacktrace: { frames: [{ filename: "https://app.wranglerportal.com/assets/main-t80yUimY.js?v=1", lineno: 2 }] } }] } });
    expect(e.exception.values[0].stacktrace.frames[0].filename).toBe("https://app.wranglerportal.com/assets/main-t80yUimY.js");
  });
});

describe("F3 a ConvexError's text names people", () => {
  it("is cut at ConvexError, keeping the [CONVEX M(fn)] head", () => {
    const t = scrubText("[CONVEX M(inbox:send)] [Request ID: abc] Server Error\nUncaught ConvexError: Pick one of Zebediah Quillfeather's projects.");
    expect(t).toContain("[CONVEX M(inbox:send)]");
    expect(t).not.toMatch(/Zebediah|Pick one/);
  });
  it("a ConvexError exception's own value is dropped", () => {
    const e = scrub({ exception: { values: [{ type: "ConvexError", value: "The document's signer isn't Zebediah Quillfeather" }] } });
    expect(JSON.stringify(e)).not.toContain("Zebediah");
  });
  it("through a real client", async () => {
    start();
    const err = new Error("Pick one of Zebediah Quillfeather's projects.");
    err.name = "ConvexError";
    Sentry.captureException(err);
    await Sentry.flush(2000);
    expect(sent.join("\n")).not.toContain("Zebediah");
  });
});

describe("F4 a thrown plain object is not copied into the report", () => {
  it("extra.__serialized__ is gone", async () => {
    start();
    Sentry.captureException({ clientName: "Zebediah Quillfeather", note: "private note body", email: "zeb@example.com" });
    await Sentry.flush(2000);
    const all = sent.join("\n");
    for (const bad of ["Zebediah", "private note body", "zeb@example.com", "__serialized__"]) expect(all, bad).not.toContain(bad);
    expect(scrub({ extra: { __serialized__: { a: "Zebediah" }, keep: "x" } }).extra).toEqual({ keep: "x" });
  });
});

describe("F5 strings that start with / or http still get the text rules", () => {
  it("emails and phone numbers after a leading slash or http are masked", () => {
    const e = scrub({ extra: { a: "/clients/pat.test@example.com", b: "https://x.test/a pat.test@example.com called 405-555-0147" }, contexts: { state: { where: "/note for Zebediah zeb@example.com" } } });
    const j = JSON.stringify(e);
    expect(j).not.toMatch(/@example\.com|405-555|555-0147/);
  });
  it("an address with a user:password@ is cut to its host", () => {
    expect(scrubUrl("https://user:secret@app.wranglerportal.com/projects")).toBe("https://app.wranglerportal.com/projects");
  });
});

describe("stack frames keep the site's bundle names (Sentry matches source maps by them), nothing else", () => {
  const frame = (filename: string) => scrub({ exception: { values: [{ type: "Error", value: "x", stacktrace: { frames: [{ filename, abs_path: filename, lineno: 1 }] } }] } }).exception.values[0].stacktrace.frames[0];
  it("a long chunk name is kept", () => {
    expect(frame("https://app.wranglerportal.com/assets/ClientSubscription-BGpA-gjT.js?x=1").filename).toBe("https://app.wranglerportal.com/assets/ClientSubscription-BGpA-gjT.js");
    expect(frame("https://app.wranglerportal.com/assets/react-pdf.browser-JYPQFK5P.js").abs_path).toBe("https://app.wranglerportal.com/assets/react-pdf.browser-JYPQFK5P.js");
  });
  it("an inline script reports the page's address: masked", () => {
    expect(frame(`https://sign.wranglerportal.com/${TOKEN}`).filename).not.toContain(TOKEN);
    expect(frame(`https://app.wranglerportal.com/s/${TOKEN}?note=1`).abs_path).toBe("https://app.wranglerportal.com/s/:token");
    expect(frame(`https://app.wranglerportal.com/assets/../s/${TOKEN}`).filename).not.toContain(TOKEN);
  });
});

describe("S8 recheck extras", () => {
  it("a backslash in an address counts as a slash", () => {
    expect(scrubUrl(`https://app.wranglerportal.com\\${TOKEN}`)).not.toContain(TOKEN);
    expect(scrubUrl(`https://app.wranglerportal.com\\s\\${TOKEN}`)).not.toContain(TOKEN);
  });
  it("object keys are masked as well as values", () => {
    const e = scrub({ extra: { "pat.test@example.com": "x" } });
    expect(JSON.stringify(e)).not.toContain("pat.test@example.com");
  });
  it("a ConvexError keeps only its [CONVEX M(fn)] head", () => {
    const e = scrub({ exception: { values: [{ type: "ConvexError", value: "[CONVEX M(inbox:send)] Pick one of Zebediah's projects." }, { type: "ConvexError", value: "Pick one of Zebediah's projects." }] } });
    expect(e.exception.values[0].value).toBe("[CONVEX M(inbox:send)] …");
    expect(e.exception.values[1].value).toBe("…");
  });
});
