// preview.wranglerportal.com (Phase 1, Oct 29): a password page in front of the preview build. Every request, files
// included, needs the cookie a right password sets. No password set (the PREVIEW_PASSWORD secret) = locked for all.
const COOKIE = "wp_preview";
const DAYS = 30;

const enc = new TextEncoder();
async function proof(secret) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode("wrangler-preview-v1"));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
const cookieOf = (req) => (req.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) || "";
const SEC = { "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "strict-transport-security": "max-age=31536000" };

// Dec 21 (Heston: "this is wrong design ... its the old design"): the page wears the portal's current sign-in look (S9):
// a white card with a hairline (dark grey in dark mode), the WP logo with its red dot, a serif heading, Inter text, the
// red button. The logo is the public /brand image emails use, so it loads before the password is typed.
const CSS = `:root{color-scheme:light dark;--page:#fff;--card:#fff;--line:#e9e9e7;--text:#37352f;--sub:#666561;--label:#5f5e5b;--field:#f7f6f3;--accent:#e10600;--logo:invert(1) brightness(.2)}
@media (prefers-color-scheme:dark){:root{--page:#191919;--card:#252525;--line:#2f2f2f;--text:#e6e6e5;--sub:#a8a7a4;--label:#b5b4b1;--field:#252525;--logo:none}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:32px 16px;background:var(--page);color:var(--text);font:14px/21px Inter,system-ui,-apple-system,Helvetica,Arial,sans-serif}
form{width:100%;max-width:460px;padding:36px 32px 32px;border-radius:8px;background:var(--card);box-shadow:inset 0 0 0 1px var(--line);display:flex;flex-direction:column;gap:16px}
.logo{display:inline-flex;align-items:center;gap:12px}.logo i{width:12px;height:12px;border-radius:50%;background:var(--accent)}.logo img{height:24px;width:auto;display:block;filter:var(--logo)}
h1{margin:0;font:400 20px/26px "Instrument Serif",Georgia,"Times New Roman",serif;-webkit-text-stroke:.03em currentColor}
p{margin:0;color:var(--sub)}label{display:flex;flex-direction:column;gap:6px;font:500 13px/18px Inter,system-ui,-apple-system,Helvetica,Arial,sans-serif;color:var(--label)}
input[type=password]{height:44px;border-radius:12px;border:1px solid var(--line);background:var(--field);color:var(--text);padding:0 14px;font:15px/21px Inter,system-ui,-apple-system,Helvetica,Arial,sans-serif;outline:none}
input[type=password]:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(225,6,0,.15)}
button{height:44px;border:0;border-radius:12px;background:var(--accent);color:#fff;font:500 15px/15px industry,Saira,Helvetica,Arial,sans-serif;cursor:pointer}button:hover{filter:brightness(.94)}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}`;
function page(msg, status = 401) {
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Preview · WP</title>
<link rel="preconnect" href="https://use.typekit.net" crossorigin><link rel="stylesheet" href="https://use.typekit.net/hst8uud.css"><style>${CSS}</style>
<body><form method="post" action="/__preview">
<span class="logo"><i aria-hidden="true"></i><img src="/brand/wp-logo-email.png" alt="WP"></span>
<h1>Preview</h1>
<p>${msg}</p>
<label>Password<input name="password" type="password" autocomplete="current-password" autofocus></label>
<input type="hidden" name="next" value="">
<button>Open</button>
</form><script>document.querySelector('[name=next]').value=location.pathname+location.search</script></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...SEC } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!env.PREVIEW_PASSWORD) return page("This preview is locked until its password is set.", 503);
    const want = await proof(env.PREVIEW_PASSWORD);
    if (url.pathname === "/__preview" && request.method === "POST") {
      const form = await request.formData().catch(() => null);
      const pw = String(form?.get("password") || "");
      const next = String(form?.get("next") || "/");
      if (!same(await proof(pw), want)) { await new Promise((r) => setTimeout(r, 1200)); return page("That password didn't match. Try again."); }
      const to = next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
      return new Response(null, { status: 303, headers: { location: to, "set-cookie": `${COOKIE}=${want}; Path=/; Max-Age=${DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`, ...SEC } });
    }
    // The logo images emails load (/brand/*.png|svg) are public: an email can't carry the preview cookie. Images only.
    const publicImage = request.method === "GET" && /^\/brand\/[\w.-]+\.(png|svg|jpg)$/.test(url.pathname);
    if (!publicImage && !same(cookieOf(request), want)) return page("Type the preview password.");
    const res = await env.ASSETS.fetch(request);
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SEC)) out.headers.set(k, v);
    if ((out.headers.get("content-type") || "").includes("text/html")) out.headers.set("cache-control", "no-store");
    return out;
  },
};
