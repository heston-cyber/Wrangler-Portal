# Hosting (Hardening H4)

## How the site is served
- `app.wranglerportal.com` and `next.wranglerportal.com` are one Cloudflare Worker (Workers static assets), `sign.wranglerportal.com` is another. The Deploy workflow's *Put the build on Cloudflare Workers* step puts the same build on both, after the backend. If either fails, the run fails. GitHub Pages served the site until Dec 17, 2026, and was taken out with part B.
  - `infra/cloudflare-app` is the app's Worker (`wrangler-app`): `app-worker.js` plus the built files in `dist/`, on the custom domains `app.` and `next.`.
  - `infra/cloudflare-sign` is the signing site's Worker: it serves its **own copy** of the built files. Its rules (only `/assets`, `/brand`, the icon as files; everything else the signing page; signing headers) are unchanged.
  - `public/_headers` sets the headers on built files: a year `immutable` for `/assets/*`, `no-cache` for `/`, `sw.js` and the manifest, HSTS and the other security headers on all.
- **Which requests reach the Worker:** any path that is a built file (`/`, `/assets`, `/brand`, the icon, `sw.js`, the manifest) is served straight from the static-assets layer (fast, free, headers from `_headers`). Only paths with no file reach `app-worker.js`: app pages (it returns the app page), `/s/<token>` links (it writes the link-preview tags), and missing files. It adds the same security headers and answers a **branded "We'll be right back" page (503, not cached)** if anything fails.
- **Missing files:** a missing `/assets/*.js` is a plain 404 with `no-store`, never the app page and never kept by the browser. (Cloudflare's own single-page fallback answered 200 with the app page under a year `immutable`; and with `/assets` listed as a `run_worker_first` exception the assets layer's own 404 carried `immutable`. Both were seen in the local Workers runtime.) Page paths such as `/projects/x` return the app page.
- **Tabs left open across a deploy** (`src/lib/chunkReload.ts`): when a script file of the old build is gone, the tab reloads once (at most once in 10 minutes), then shows the error page if the file is really missing.
- **Checked from outside** by `scripts/hosting-check.mjs` (Smoke test, after every deploy and every morning): home page and headers, deep link, a built file's cache header, a missing file's 404, a share link's preview tags, the signing site's headers.

## Put an earlier build back (Cloudflare, about a minute)
Use it when a Deploy broke the site and the fix isn't ready. GitHub › Actions › **Hosting rollback** › Run workflow on `main`:
- **target**: `live` moves `wrangler-app` (app. and next.) and `wrangler-sign` together, always to the same Deploy. `preview` moves `wrangler-preview` only.
- **version**: blank goes to the build before the one that's up. Or a commit (7 or more characters), or a Worker version id from an earlier run's log.
- **confirm**: type `roll back`.

What it does (`scripts/hosting-rollback.mjs`): prints the version it leaves and the one it goes to, moves the Workers, reads them back, and prints what to type to go forward again. If the second Worker refuses, the first is put back, so the two never stay on different builds.

What to know before using it:
- **It moves the site only.** The Convex backend stays on the newest code, so an old page can call a function that has changed. It's a stopgap until a fix or a revert is merged.
- **The next Deploy replaces it**, including one that is already waiting for approval. The next preview run does the same on the preview.
- It can go back to builds Deploy has labelled with their commit (all since this was added), among the 100 newest versions on each Worker.
- If a Worker's secret changed since that build, Cloudflare refuses (code 10220). The run fails and changes nothing; it is never forced. Use a revert instead.
- Domains and DNS aren't touched.
- It is tried on the preview's Worker, never on `next.`, because `next.` and `app.` are the same Worker.

## Merges to main
Main is changed only through a pull request with Tests green, and only on Heston's "go" in the chat (D1). The branch rule (a ruleset on `main` requiring the Tests check) is set in GitHub › Settings › Rules, by hand; it needs GitHub Pro for a private repository (part B).

## Cloudflare settings
`CLOUDFLARE_API_TOKEN` (secret) and `CLOUDFLARE_ACCOUNT_ID` (variable) are used by Deploy and by the Cloudflare Worker workflow. Per D2 the token is held by GitHub environments, not the repository (Settings › Environments): `production` (main only, needs Approve) for Deploy; `production-checks` (main only, no approval) for backups, the restore drill, the re-lock, Demo, the Cloudflare and Sun Planner workflows and Hosting rollback; `preview` (phase2 only) for Preview. The backup keys are in `production-checks`, and the Sentry token is in `production` and `preview`. A new job that uses one of them must name its environment (`tests/workflows.test.ts` checks). The token needs "Edit Cloudflare Workers" for `wranglerportal.com` (plus Account › Containers › Edit for the Sun Planner map maker). It also holds Zone › DNS › Edit from the move off GitHub Pages; nothing here changes DNS records any more.

**Known limit (Dec 26, 2026): the preview's token isn't limited to the preview's Worker.** Cloudflare can't limit a token to one Worker when that Worker's config sets a custom domain, and `infra/cloudflare-preview/wrangler.toml` does. So the preview uses a normal Workers token, and a workflow run from `phase2` could reach the live Workers with it, as it could before. A token for `wrangler-preview` alone would need the domain line taken out of that file first; that is a separate change, once it's proven with a real token.
