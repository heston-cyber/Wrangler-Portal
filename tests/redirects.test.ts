// Phase 0.5b (Oct 28): every link sent on review.wranglerportal.com forwards to the same place on app.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
// @ts-expect-error plain JS Worker module
import { target } from "../infra/cloudflare-redirects/redirect-worker.js";

test("review. links keep their path and query, permanently", () => {
  const cases = [
    "/s/AbCdEfGh12345678", "/s/AbCdEfGh12345678/v/k57abc123def456ghi789jkl?version=2&note=xyz", "/v/k57abc?version=3",
    "/x/0123456789abcdef0123", "/sign/d/k57doc", "/settings?tab=clients#dropbox", "/", "/lab/frametest",
  ];
  for (const p of cases) {
    const u = new URL(p, "https://review.wranglerportal.com");
    expect(target(u.href)).toEqual({ location: `https://app.wranglerportal.com${u.pathname}${u.search}`, status: 301 });
  }
});

// Dec 21: wranglerportal.com and www are the product site (its own Worker); a route left here would take them back.
test("only review. is forwarded: the bare domain and www belong to the product site", () => {
  const toml = readFileSync("infra/cloudflare-redirects/wrangler.toml", "utf8");
  expect([...toml.matchAll(/pattern = "([^"]+)"/g)].map((m) => m[1])).toEqual(["review.wranglerportal.com/*"]);
});
