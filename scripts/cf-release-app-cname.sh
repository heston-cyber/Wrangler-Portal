#!/usr/bin/env bash
# H4 cutover (Dec 16): Cloudflare won't put a Worker custom domain on a hostname that still has its own DNS record
# ("already has externally managed DNS records", code 100117; wrangler's override doesn't cover it). So, only while
# infra/cloudflare-app/wrangler.toml asks for app.wranglerportal.com, this removes the one old record that stands in the
# way: CNAME app -> heston-cyber.github.io. Deploy runs it right before `wrangler deploy` adds the custom domain, so app.
# is without a record for a few seconds. Anything else on app. is left alone. The way back re-adds the record
# (.github/workflows/hosting-way-back.yml). Needs CLOUDFLARE_API_TOKEN with DNS edit on wranglerportal.com.
set -euo pipefail
grep -q 'pattern = "app.wranglerportal.com", custom_domain = true' infra/cloudflare-app/wrangler.toml || { echo "app. is not on the Worker: nothing to release"; exit 0; }
# One bad answer from Cloudflare turned a good deploy red on Dec 23: busy and server errors are tried again.
api() { curl -sS --retry 4 --retry-delay 2 -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H "Content-Type: application/json" "$@"; }
zone="$(api "https://api.cloudflare.com/client/v4/zones?name=wranglerportal.com" | jq -r '.result[0].id // empty')"
[ -n "$zone" ] || { echo "::error::Couldn't find the wranglerportal.com zone with this token."; exit 1; }
list="$(api "https://api.cloudflare.com/client/v4/zones/$zone/dns_records?type=CNAME&name=app.wranglerportal.com")"
# A token without Zone > DNS > Edit can see the zone but not its records (Deploy 49978650759, Dec 16): say so, delete nothing.
[ "$(printf '%s' "$list" | jq -r '.success')" = true ] || { echo "::error::Couldn't read the DNS records of wranglerportal.com: $(printf '%s' "$list" | jq -c '.errors'). The Cloudflare token needs Zone > DNS > Edit. Nothing was changed."; exit 1; }
records="$(printf '%s' "$list" | jq -c '[.result[] | select(.content == "heston-cyber.github.io")]')"
ids="$(printf '%s' "$records" | jq -r '.[].id')"
if [ -z "$ids" ]; then echo "no CNAME app -> heston-cyber.github.io: nothing to release"; exit 0; fi
# Logged so the way back can put it back exactly as it was (no token, no secret in it).
echo "record being removed: $(printf '%s' "$records" | jq -c '[.[] | {id, type, name, content, proxied, ttl}]')"
for id in $ids; do
  out="$(api -X DELETE "https://api.cloudflare.com/client/v4/zones/$zone/dns_records/$id")"
  [ "$(printf '%s' "$out" | jq -r .success)" = true ] || { echo "::error::Couldn't remove the app CNAME: $(printf '%s' "$out" | jq -c .errors)"; exit 1; }
  echo "removed CNAME app -> heston-cyber.github.io (the Worker's custom domain takes its place next)"
done
