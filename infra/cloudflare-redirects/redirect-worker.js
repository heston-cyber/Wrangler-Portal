// Wrangler Portal — forwarding (Phase 0.5b, Oct 28).
// review.wranglerportal.com → app.wranglerportal.com, same path and query, permanently (links already sent keep
// working: /s/<token>, /s/<token>/v/<id>?version=&note=, /v/<id>, /x/<token>, /sign/…). Until Dec 21 the bare domain and
// www came here too; they are the product site now, and never reach this Worker.
export const APP = "https://app.wranglerportal.com";

export function target(url) {
  const u = new URL(url);
  return { location: `${APP}${u.pathname}${u.search}`, status: 301 };
}

export default {
  async fetch(request) {
    const { location, status } = target(request.url);
    return new Response(null, { status, headers: { location, "cache-control": "public, max-age=3600" } });
  },
};
