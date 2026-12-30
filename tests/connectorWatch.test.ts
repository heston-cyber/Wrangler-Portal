// Nov 25 (Heston, approved): Claude keeps watching for what Heston does on the site, so it notices without him saying so
// in chat. C-197: there's no Confirm page to watch any more; it watches a contract he approves and sends himself.
//   C1 get_document with wait answers within moments of Heston approving
//   C2 with nothing happening, one watch ends after 50 seconds still waiting, and says to keep watching
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import schema from "../convex/schema";
import { portalKeyFor } from "./portalKeyHelper";
import { POLL_MS, WATCH_MS, keepWatching, watchUntil } from "../convex/lib/watch";
import { PDFDocument, StandardFonts } from "@cantoo/pdf-lib";

const api = anyApi;
beforeAll(() => {
  process.env.ALLOWED_EMAILS = "heston@wranglerproductions.com";
  process.env.SITE_URL = "https://app.wranglerportal.com";
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_ONLY_TO = "";
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fakeFetch = () => vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  return url === "https://api.resend.com/emails" ? new Response(JSON.stringify({ id: "em" }), { status: 200 }) : new Response("{}", { status: 500 });
}));

describe("watching one request", () => {
  test("C2 a watch ends after 50 seconds still busy; it stops the moment the request moves on", async () => {
    let t = 0; const sleeps: number[] = [];
    const clock = { now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms; } };
    const still = await watchUntil(async () => "waiting", (s) => s === "waiting", clock);
    expect(still).toEqual({ last: "waiting", still: true });
    expect(t).toBe(WATCH_MS);
    expect(sleeps.every((ms) => ms <= POLL_MS)).toBe(true);
    t = 0; let reads = 0;
    const moved = await watchUntil(async () => (++reads >= 4 ? "done" : "waiting"), (s) => s === "waiting", clock);
    expect(moved).toEqual({ last: "done", still: false });
    expect(t).toBe(3 * POLL_MS); // answered on the first read after it changed
    expect(keepWatching("waiting for the owner")).toMatch(/^Still waiting for the owner\. Call this again with wait: true .* up to 10 minutes/);
  });
});

describe("watching a contract", () => {
  async function contractPdf() {
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    const p = d.addPage([612, 792]);
    p.drawText("CLIENT: {{sign:client}}   Date: {{date:client}}", { x: 72, y: 300, size: 11, font: f });
    p.drawText("WRANGLER: {{sign:heston}}   Date: {{date:heston}}", { x: 72, y: 240, size: 11, font: f });
    const bytes = await d.save(); let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s);
  }
  test("C1 get_document with wait sees Heston approve it within moments", async () => {
    const t = convexTest(schema, import.meta.glob("../convex/**/*.ts"));
    fakeFetch();
    const sub = await t.run(async (ctx) => {
      const owner = await ctx.db.insert("users", { email: "heston@wranglerproductions.com", name: "Heston", role: "owner" });
      return `${owner}|${await ctx.db.insert("authSessions", { userId: owner, expirationTime: Date.now() + 3_600_000 })}`;
    });
    const me = t.withIdentity({ subject: sub });
    const key = await portalKeyFor(t, me);
    const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (ch) => ch.charCodeAt(0));
    const store = () => t.run((ctx) => ctx.storage.store(new Blob([PNG], { type: "image/png" })));
    await me.action(api.sign.adoptSignature, { name: "Heston Hill", title: "Founder", method: "typed", signatureStorageId: await store(), initialsStorageId: await store() });
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const j = await (await t.fetch("/portal-mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json();
      return { error: j.result.isError === true, text: j.result.content[0].text as string, data: j.result.structuredContent as Record<string, any> };
    };
    const c = await call("create_document", { title: "CO", pdf_base64: await contractPdf(), signers: [{ name: "Dillon Ripley", email: "dillon@example.com" }] });
    expect(c.error, c.text).toBe(false);
    const watching = call("get_document", { document: "WS-00001", wait: true });
    await pause(600);
    const ver = (await t.run((ctx) => ctx.db.query("wsVersions").first()))!;
    const t0 = Date.now();
    await me.mutation(api.sign.approve, { versionId: ver._id });
    const seen = await watching;
    expect(Date.now() - t0).toBeLessThan(POLL_MS + 1500);
    expect(seen.data.status).toBe("approved");
    expect(seen.data.next).toBe("Tell the owner what changed.");
  }, 30_000);
});
