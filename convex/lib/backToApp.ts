// The page a browser tab shows after a Google sign-in that the Mac app started (Dec 22, Heston: "the Google sign-in page on
// the web is still loading, looks like"). Sent straight to the app's address, the tab stayed on Google's dimmed page. This
// page opens the app itself and says the tab can be closed; its button is the way back when a browser won't open an app
// without a click. The one-time code is in it, so it's never kept, sends no referrer, loads nothing and leaves the
// address bar (and history) at once. The iPhone doesn't get it: its sign-in sheet only ends on the direct redirect.
import { base64url } from "./hash";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** `to`: the app's own address with Google's answer. `error`: Google's word for why there's no answer (null: there is one). */
export function backToApp(to: string, name: string, error: string | null): Response {
  // The app still has to finish it, so this never says it's connected; and the browser may be asking "Open WP?" over it.
  const [title, text] = !error ? [`Back to ${name}`, `Google said yes. ${name} finishes adding your calendar once it opens. Then you can close this tab.`]
    : error === "access_denied" ? ["Nothing was connected", `The Google sign-in was cancelled. You can close this tab and try again from ${name}.`]
    : ["Google couldn't finish the sign-in", `Nothing was connected. You can close this tab and try again from ${name}.`];
  const nonce = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><title>${esc(title)}</title>
<style nonce="${nonce}">
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:#f6f6f4;color:#141414;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif}
main{width:100%;max-width:400px;padding:32px;border-radius:20px;background:#fff;border:1px solid rgba(0,0,0,.08);box-sizing:border-box;display:grid;gap:12px}
h1{margin:0;font-size:22px;line-height:1.2;font-weight:600}p{margin:0;opacity:.75}
a{margin-top:8px;display:block;padding:12px;border-radius:12px;background:#e10600;color:#fff;text-align:center;text-decoration:none;font-weight:500}
@media (prefers-color-scheme:dark){body{background:#0c0c0d;color:#f4f1e9}main{background:#17171a;border-color:rgba(255,255,255,.1)}}
</style></head><body><main><h1>${esc(title)}</h1><p>${esc(text)}</p><a id="open" href="${esc(to)}">Open ${esc(name)}</a></main>
<script nonce="${nonce}">history.replaceState(null,"",location.pathname);addEventListener("load",function(){location.href=document.getElementById("open").href});</script></body></html>`;
  return new Response(html, { status: 200, headers: {
    "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "x-frame-options": "DENY",
    "content-security-policy": `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  } });
}
