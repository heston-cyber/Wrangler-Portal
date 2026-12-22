// The portal's own host (Hardening H4, Dec 16, 2026): serves the built site from Workers static assets and, for share
// links, writes the link-preview tags into the page (this is the old og-worker folded in: infra/cloudflare/og-worker.js).
// Runs only for paths with no built file: app pages, share links, and missing files (see wrangler.toml).
//
// If anything fails (the assets binding throws, or answers with a server error) the visitor gets a small branded
// "We'll be right back" page with a 503 and retry-after, not a raw error page.
const BACKEND = "https://handsome-hummingbird-11.convex.site";
// A path whose last part ends in ".js", ".png", ".mp4" and so on is a file, never a page.
const FILE = /\.[a-z0-9]{1,12}$/i;
const SHARE = /^\/s\/([A-Za-z0-9_-]{8,64})(?:\/v\/([a-z0-9]{20,40}))?\/?$/;

/** Headers every page carries. (Static files get theirs from public/_headers.) */
export const SECURITY = {
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
};

/** The page shown when the site itself can't answer. Inline, no files: it has to work when nothing else does. */
export function fallbackPage() {
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>We'll be right back · WranglerPortal</title>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#030104 radial-gradient(120% 70% at 50% -10%,rgba(160,10,0,.55),rgba(3,1,4,0) 70%);color:#F4F1E9;font:15px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Inter,Helvetica,Arial,sans-serif;padding:16px;box-sizing:border-box">
<div style="width:100%;max-width:420px;padding:32px;border-radius:24px;border:1px solid rgba(244,241,233,.75);background:rgba(3,1,4,.34);display:grid;gap:14px">
<span style="font:500 12px/1 Helvetica,Arial,sans-serif;letter-spacing:.48px;text-transform:uppercase;color:#FF0000">WranglerPortal</span>
<h1 style="margin:0;font:600 24px/1.1 Helvetica,Arial,sans-serif">We'll be right back.</h1>
<p style="margin:0;color:rgba(244,241,233,.78)">The portal is taking a moment. Your work is safe. This page tries again by itself in a few seconds.</p>
<button onclick="location.reload()" style="height:44px;border:0;border-radius:12px;background:#FF0000;color:#F4F1E9;font:15px Helvetica,Arial,sans-serif;cursor:pointer">Try again</button>
</div><script>setTimeout(function(){location.reload()},30000)</script></body></html>`;
  return new Response(html, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": "30", "x-robots-tag": "noindex, nofollow", ...SECURITY } });
}

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The link-preview tags for a share link, from the backend. null if the backend doesn't answer. */
async function previewData(m) {
  try {
    const q = m[2] ? `?v=${m[2]}` : "";
    const r = await fetch(`${BACKEND}/og/s/${m[1]}${q}`, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (r.ok) return await r.json();
  } catch (e) { /* backend quiet: the plain page */ }
  return null;
}

/** Google's answer to "Connect Google Calendar" (Dec 22): Google verifies only return addresses on our own domain, so it
 *  comes here and the backend's own callback says where to go next (Settings › Calendar, or back to the iPhone or Mac
 *  app; for the Mac app, with a small page that opens it). Its one-time code is never kept or passed on in a referrer. */
async function googleCallback(url) {
  const r = await fetch(`${BACKEND}/calendar/callback${url.search}`, { redirect: "manual" });
  const to = r.headers.get("location"), rules = r.headers.get("content-security-policy");
  // The Mac app's page: only one that came with its own rules (the backend's plain answers have none).
  if (r.status === 200 && rules && (r.headers.get("content-type") || "").startsWith("text/html")) {
    return new Response(r.body, { status: 200, headers: { ...SECURITY, "content-type": "text/html; charset=utf-8", "content-security-policy": rules, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  }
  if (r.status !== 302 || !to) return fallbackPage();
  return new Response(null, { status: 302, headers: { location: to, ...SECURITY, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/google/callback") return await googleCallback(url);
  const share = request.method === "GET" ? SHARE.exec(url.pathname) : null;
  // A share link is the app's page (index.html), asked for as "/" so the answer is always the page, never a 404.
  let upstream = await env.ASSETS.fetch(share ? new Request(new URL("/", request.url)) : request);
  // Pages are the app's index.html at any path (the app draws the page from the address). This is done here, not by the
  // assets' own single-page fallback: that fallback also answers a missing /assets/*.js with the page, under the year-long
  // "immutable" cache header (H4 test, local Workers runtime). A path that looks like a file and isn't there is a plain 404.
  if (upstream.status === 404 && !share && (request.method === "GET" || request.method === "HEAD") && !FILE.test(url.pathname)) {
    upstream = await env.ASSETS.fetch(new Request(new URL("/", request.url), request));
  }
  if (upstream.status >= 500) return fallbackPage();
  const isHtml = (upstream.headers.get("content-type") || "").includes("text/html");
  const headers = new Headers(upstream.headers);
  for (const [k, v] of Object.entries(SECURITY)) headers.set(k, v);
  // A missing file is never kept: _headers' year-long "immutable" for /assets/* also lands on a 404, and a browser that kept
  // it would fail on that file for a year even once it exists (a tab racing a deploy). Missing built files reach this
  // Worker because the assets layer hands over any path it has no file for.
  if (upstream.status === 404) headers.set("cache-control", "no-store");
  if (!isHtml) return new Response(upstream.body, { status: upstream.status, headers });
  headers.set("cache-control", share ? "public, max-age=60" : "no-cache");
  if (!share) return new Response(upstream.body, { status: upstream.status, headers });

  // Chat apps skip previews on a non-200 answer, so a share page always goes out as 200. Every share link is a different
  // page made from the same index.html, so index.html's own etag and length don't describe it.
  headers.delete("etag");
  headers.delete("content-length");
  const data = await previewData(share);
  if (!data) return new Response(upstream.body, { status: 200, headers });
  const tags = [
    `<meta property="og:site_name" content="${esc(data.siteName)}">`,
    `<meta property="og:type" content="video.other">`,
    `<meta property="og:title" content="${esc(data.title)}">`,
    `<meta property="og:description" content="${esc(data.description)}">`,
    `<meta property="og:url" content="${esc(data.url)}">`,
    `<meta property="og:image" content="${esc(data.image)}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(data.title)}">`,
    `<meta name="twitter:description" content="${esc(data.description)}">`,
    `<meta name="twitter:image" content="${esc(data.image)}">`,
  ].join("\n    ");
  const rewritten = new HTMLRewriter()
    .on('meta[property^="og:"], meta[name^="twitter:"]', { element(el) { el.remove(); } })
    .on("title", { element(el) { el.setInnerContent(`${data.title} · ${data.siteName}`); } })
    .on("head", { element(el) { el.append(tags, { html: true }); } })
    .transform(new Response(upstream.body, { status: 200, headers }));
  return new Response(rewritten.body, { status: 200, headers });
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); } catch (e) { return fallbackPage(); }
  },
};
