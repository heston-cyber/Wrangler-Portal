# Hosting (Hardening H4)

## How the site is served
- **Today (until the cutover):** `app.wranglerportal.com` is served by GitHub Pages behind Cloudflare. The Worker in `infra/cloudflare` answers only `app.wranglerportal.com/s/*` (link previews); everything else is Pages.
- **Cloudflare Workers static assets (built Dec 16, goes live on Heston's cutover go):** the same build is put on Cloudflare by the Deploy workflow's *Put the build on Cloudflare Workers* step, with no new tool and no new build.
  - `infra/cloudflare-app` is the app's Worker (`wrangler-app`): `app-worker.js` plus the built files in `dist/`. Until the cutover it answers **next.wranglerportal.com** only.
  - `infra/cloudflare-sign` is the signing site's Worker: it now serves its **own copy** of the built files, so signing no longer depends on Pages. Its rules (only `/assets`, `/brand`, the icon as files; everything else the signing page; signing headers) are unchanged.
  - `public/_headers` sets the headers on built files: a year `immutable` for `/assets/*`, `no-cache` for `sw.js` and the manifest, HSTS and the other security headers on all.
- **Which requests reach the Worker:** any path that is a built file (`/`, `/assets`, `/brand`, the icon, `sw.js`, the manifest) is served straight from the static-assets layer (fast, free, headers from `_headers`). Only paths with no file reach `app-worker.js`: app pages (it returns the app page), `/s/<token>` links (it writes the link-preview tags), and missing files. It adds the same security headers and answers a **branded "We'll be right back" page (503, not cached)** if anything fails.
- **Missing files:** a missing `/assets/*.js` is a plain 404 with `no-store`, never the app page and never kept by the browser. (Cloudflare's own single-page fallback answered 200 with the app page under a year `immutable`; and with `/assets` listed as a `run_worker_first` exception the assets layer's own 404 carried `immutable`. Both were seen in the local Workers runtime.) Page paths such as `/projects/x` return the app page.
- **Tabs left open across a deploy** (`src/lib/chunkReload.ts`): when a script file of the old build is gone, the tab reloads once (at most once in 10 minutes), then shows the error page if the file is really missing.
- **Checked from outside** by `scripts/hosting-check.mjs` (Smoke test, after every deploy and every morning): home page and headers, deep link, a built file's cache header, a missing file's 404, a share link's preview tags, the signing site's headers.

## Cutover (needs Heston's go, after the hardening thread has checked next.)
1. Merge the one-line cutover change (a separate pull request): add `{ pattern = "app.wranglerportal.com", custom_domain = true }` to `infra/cloudflare-app/wrangler.toml`, and set the Deploy step to stop on failure.
2. In Cloudflare, remove the DNS record for `app` that points at `heston-cyber.github.io` (the Worker's custom domain replaces it) and the `/s/*` route of the old link-preview Worker.
3. Run Deploy. Run Smoke test. Open a client link, a signing link, the app signed in and signed out.

## Way back (about a minute)
In Cloudflare › Workers › `wrangler-app` › Domains, remove `app.wranglerportal.com`; in DNS add `CNAME app → heston-cyber.github.io` (proxied). GitHub Pages keeps publishing for **7 days after the cutover**, so the old copy is current the whole time. After 7 days the Pages jobs come out of `deploy.yml` (separate pull request).

## Merges to main
Main is changed only through a pull request with Tests green, and only on Heston's "go" in the chat (D1). The branch rule (a ruleset on `main` requiring the Tests check) is set in GitHub › Settings › Rules, by hand; it needs GitHub Pro for a private repository (part B).

## Cloudflare settings
`CLOUDFLARE_API_TOKEN` (secret) and `CLOUDFLARE_ACCOUNT_ID` (variable) are used by Deploy and by the Cloudflare Worker workflow. Per D2 they move into the `production` environment, which only runs from `main`. The token needs "Edit Cloudflare Workers" and DNS edit on `wranglerportal.com` (the custom domain creates its own DNS record).
