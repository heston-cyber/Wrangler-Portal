# Link previews: the old Worker (gone since Hardening H4 part B)

This folder held `wrangler-review-og` (C8, Oct 26, 2026), a Worker in front of `/s/*` that wrote the link-preview tags into the
page while the site was on GitHub Pages. The portal's own Worker does that now: `infra/cloudflare-app/app-worker.js`. The tags and
the picture still come from the backend's `/og/s/<token>` (`convex/og.ts`).

Taking the code out doesn't take the Worker or its route (`app.wranglerportal.com/s/*`) off Cloudflare: that is done once by hand,
in the dashboard, after this is live. Until then it writes the same tags a second time, which is harmless.

## What a preview shows

- Anyone-with-the-link shares: the latest version's picture (first non-black frame + wordmark), the video title.
- Passcode or invited links: the title and the generic Wrangler card, never a frame, since a link can be forwarded before its
  passcode is.
- Off, expired, unknown: the generic card, no title.
