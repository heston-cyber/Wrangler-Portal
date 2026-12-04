// demo.wranglerportal.com (D212): serves the demo build as it is, kept out of search engines.
const SEC = { "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "strict-transport-security": "max-age=31536000" };
export default {
  async fetch(request, env) {
    const r = await env.ASSETS.fetch(request);
    const out = new Response(r.body, r);
    for (const [k, v] of Object.entries(SEC)) out.headers.set(k, v);
    return out;
  },
};
