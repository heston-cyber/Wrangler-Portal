# Hosting (Hardening H4)

## How the site is served
- **The cutover (Heston's go Dec 16, 2026, 10:00 PM CT):** `app.wranglerportal.com` moves to the app's Cloudflare Worker (Workers static assets), where `next.wranglerportal.com` already is. The Deploy workflow's *Put the build on Cloudflare Workers* step does it, and it needs the Cloudflare token to hold **Zone › DNS › Edit** (see Cloudflare settings). Until a Deploy run's log says `removed CNAME app -> heston-cyber.github.io` followed by `app.wranglerportal.com (custom domain)`, app. is still on GitHub Pages. GitHub Pages keeps publishing the same build for 7 days after the switch as the way back.
  - `infra/cloudflare-app` is the app's Worker (`wrangler-app`): `app-worker.js` plus the built files in `dist/`, on the custom domains `app.` and `next.`. Cloudflare won't add a Worker custom domain over an existing DNS record ("already has externally managed DNS records", code 100117; wrangler's override doesn't cover it, seen in Deploy 49972967925). So Deploy first runs `scripts/cf-release-app-cname.sh`, which removes only `CNAME app → heston-cyber.github.io`, and `wrangler deploy` then adds the custom domain a few seconds later. Before it removes anything, the script prints the record it is about to remove (id, content, proxied, ttl): **that log line in the Deploy run is the record of what changed**, and what the way back puts back. If the token can't read or edit DNS, the script stops with Cloudflare's error and changes nothing. If anything fails, the step fails and the Deploy run goes red (workers-check); if `app.` is then left without a record, the way back below re-adds it.
  - `infra/cloudflare-sign` is the signing site's Worker: it serves its **own copy** of the built files. Its rules (only `/assets`, `/brand`, the icon as files; everything else the signing page; signing headers) are unchanged.
  - `public/_headers` sets the headers on built files: a year `immutable` for `/assets/*`, `no-cache` for `/`, `sw.js` and the manifest, HSTS and the other security headers on all.
  - The old link-preview Worker (`infra/cloudflare`, route `app.wranglerportal.com/s/*`) stays for the 7 days. A route runs in front of a custom domain, so it still sees `/s/` links: it fetches the page from the app's Worker (which already wrote the tags), removes the tags and writes the same ones again. That is harmless, and it keeps link previews working if the way back is ever used. It goes with the Pages jobs after the 7 days (part B).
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

## Way back to GitHub Pages (about a minute)
- **Without the dashboard (needs Zone › DNS › Edit on the Cloudflare token; without it this workflow fails and only the dashboard way works):** GitHub › Actions › **Hosting way back (app. to GitHub Pages)** › Run workflow on `main`, type `way back`. It removes the Worker's custom domain for `app.` and re-adds `CNAME app → heston-cyber.github.io` (proxied), then waits until `app.` shows GitHub Pages again. Anyone with write access to the repository can run it: Heston, or Claude from a build chat (`gh api -X POST …/actions/workflows/hosting-way-back.yml/dispatches -f ref=main -f 'inputs[confirm]=way back'`).
- **Then** merge a change that takes `app.` out of `infra/cloudflare-app/wrangler.toml` (a revert of the cutover change), or the next Deploy puts it back on the Worker.
- **With the dashboard:** Cloudflare › Workers › `wrangler-app` › Domains: remove `app.wranglerportal.com`; DNS: add `CNAME app → heston-cyber.github.io`, proxied.
- Pages keeps publishing for **7 days after the cutover**, so the old copy is current the whole time. After that the Pages jobs come out of `deploy.yml` (part B, separate pull request) and the way back is gone.

## Merges to main
Main is changed only through a pull request with Tests green, and only on Heston's "go" in the chat (D1). The branch rule (a ruleset on `main` requiring the Tests check) is set in GitHub › Settings › Rules, by hand; it needs GitHub Pro for a private repository (part B).

## Cloudflare settings
`CLOUDFLARE_API_TOKEN` (secret) and `CLOUDFLARE_ACCOUNT_ID` (variable) are used by Deploy and by the Cloudflare Worker workflow. Per D2 they move into the `production` environment, which only runs from `main`. The token needs "Edit Cloudflare Workers" **and Zone › DNS › Edit on `wranglerportal.com`**. The Workers template alone was enough for `next.` (a new name), but not to move `app.` off its old record or to run the way back (seen Dec 16: Deploy 49978650759 could not list the zone's DNS records). Add it in Cloudflare › My Profile › API Tokens › the token › Edit; the token's value doesn't change, so nothing is re-pasted in GitHub.

**Known limit (Dec 26, 2026): the preview's token isn't limited to the preview's Worker.** Cloudflare can't limit a token to one Worker when that Worker's config sets a custom domain, and `infra/cloudflare-preview/wrangler.toml` does. So the preview uses a normal Workers token, and a workflow run from `phase2` could reach the live Workers with it, as it could before. A token for `wrangler-preview` alone would need the domain line taken out of that file first; that is a separate change, once it's proven with a real token.
