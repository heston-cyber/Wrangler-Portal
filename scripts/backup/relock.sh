#!/usr/bin/env bash
# Re-lock every backup copy with the new passphrase (Dec 16, 2026; run by .github/workflows/backup-relock.yml).
# For each day-named copy in Bunny and Dropbox (convex/prod and convex/dev), scripts/backup/relock-copy.sh says whether
# it already opens with NEW, opens with OLD (then re-locks it), or opens with neither (left untouched, run fails).
#
# Dry run (the default): nothing is replaced. One proof file is uploaded: the newest practice (dev) copy locked with NEW,
# to Dropbox /convex/relock-proof/<date>.zip.enc, for Heston to open on his Mac with the passphrase he saved.
# Real run (DRY_RUN=false): refused unless CONFIRM_PROOF=true, and no copy is replaced unless the proof copy is still in
# Dropbox and opens with NEW (so NEW can't have changed since Heston opened the proof). Each re-locked copy is uploaded
# over the same name in one home at a time, downloaded again, compared byte for byte and opened with NEW before it
# counts. If that check fails, the original copy (still held by this run) is put back and checked. At the end, with
# nothing failed, the proof folder is removed.
# With NEW empty (after the swap) it only checks that every copy opens with OLD (= BACKUP_PASSPHRASE).
# Rerunnable: copies already on NEW are skipped. Prints dates, sizes and results only (run logs are public).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
fail() { echo "::error::$1"; exit 1; }
for n in ZONE ZONE_PASSWORD HOST OLD DROPBOX_APP_KEY DROPBOX_REFRESH_TOKEN; do [ -n "${!n:-}" ] || fail "Missing $n"; done
export OLD NEW="${NEW:-}"
if [ -n "$NEW" ]; then
  [ "${#NEW}" -ge 24 ] || fail "BACKUP_PASSPHRASE_NEW must be at least 24 characters"
  [ "$NEW" != "$OLD" ] || fail "BACKUP_PASSPHRASE_NEW is the same as BACKUP_PASSPHRASE"
  mode=relock
else
  mode=check
fi
dry=true; [ "${DRY_RUN:-true}" = false ] && dry=false # anything but an explicit false is a dry run
if [ "$dry" = false ]; then
  [ "$mode" = relock ] || fail "A real run needs BACKUP_PASSPHRASE_NEW"
  [ "${CONFIRM_PROOF:-false}" = true ] || fail "A real run needs confirm_proof_opened ticked: open the proof copy with your saved passphrase first (docs/BACKUPS.md)"
fi
# BUNNY_TEST_BASE points Bunny calls at a local stand-in, for tests only. Never set in CI.
if [ -n "${BUNNY_TEST_BASE:-}" ]; then
  [[ "$BUNNY_TEST_BASE" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || fail "BUNNY_TEST_BASE must be this machine"
  BB="$BUNNY_TEST_BASE/$ZONE"
else
  BB="https://$HOST/$ZONE"
fi
echo "mode: $([ "$mode" = check ] && echo "check only (no BACKUP_PASSPHRASE_NEW)" || echo "re-lock") · $([ "$dry" = true ] && echo "dry run" || echo "real run")"

work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/relock-run.XXXXXX")"
chmod 700 "$work"
trap 'rm -rf "$work"' EXIT
DAY='^[0-9]{4}-[0-9]{2}-[0-9]{2}\.zip\.enc$'
rows=""; failed=0; proof=""; n_new=0; n_done=0; n_would=0; n_open=0; n_bad=0

bunny_list() { # a folder that isn't there yet is empty; any other refusal stops the run
  local code
  code=$(curl -sS -o "$work/list.json" -w '%{http_code}' -H "AccessKey: $ZONE_PASSWORD" -H "Accept: application/json" "$BB/$1/" || true)
  case "$code" in 200) cat "$work/list.json";; 404) echo "[]";; *) echo "::error::bunny: couldn't list $1 (HTTP $code)" >&2; return 1;; esac
}
bunny_get() { # dir name file: download and check the size against the listing
  local want got
  want=$(bunny_list "$1" | jq -r --arg n "$2" '.[] | select(.ObjectName == $n) | .Length')
  curl -sS --fail -o "$3" -H "AccessKey: $ZONE_PASSWORD" "$BB/$1/$2"
  got=$(stat -c %s "$3")
  [ -n "$want" ] && [ "$got" = "$want" ] || { echo "::error::bunny: $1/$2 downloaded size doesn't match ($got vs $want)"; return 1; }
}
bunny_put() { # dir name file
  local code
  code=$(curl -sS -o /dev/null -w '%{http_code}' -X PUT -H "AccessKey: $ZONE_PASSWORD" -H "Content-Type: application/octet-stream" --data-binary @"$3" "$BB/$1/$2" || true)
  [ "$code" = 201 ] || { echo "::error::bunny: upload of $1/$2 failed (HTTP $code)"; return 1; }
}

# fetch home dir name file
fetch() { if [ "$1" = bunny ]; then bunny_get "$2" "$3" "$4"; else node "$here/dropbox.mjs" download "/$2/$3" "$4" > /dev/null; fi; }
put() { if [ "$1" = bunny ]; then bunny_put "$2" "$3" "$4"; else node "$here/dropbox.mjs" upload "$4" "/$2" "$3" > /dev/null; fi; }

# A real run replaces copies only while the proof Heston opened still opens with NEW.
proof_ok=0
if [ "$dry" = false ]; then
  pname=$(node "$here/dropbox.mjs" list /convex/relock-proof | jq -r --arg d "$DAY" '[.[] | select(.name | test($d)) | .name] | sort | last // empty')
  if [ -n "$pname" ]; then
    node "$here/dropbox.mjs" download "/convex/relock-proof/$pname" "$work/proof-check.enc" > /dev/null
    if [ "$(bash "$here/relock-copy.sh" "$work/proof-check.enc" "$work/none.enc" || true)" = already-new ]; then proof_ok=1; echo "proof: /convex/relock-proof/$pname opens with the new passphrase"; fi
    rm -f "$work/proof-check.enc"
  fi
  [ "$proof_ok" = 1 ] || echo "::warning::No proof copy that opens with the new passphrase: copies already re-locked are reported, nothing is replaced"
fi

for home in bunny dropbox; do
  for target in prod dev; do
    dir="convex/$target"
    if [ "$home" = bunny ]; then
      names=$(bunny_list "$dir" | jq -r --arg d "$DAY" '[.[] | select(.IsDirectory == false and (.ObjectName | test($d))) | .ObjectName] | sort | reverse | .[]')
    else
      names=$(node "$here/dropbox.mjs" list "/$dir" | jq -r --arg d "$DAY" '[.[] | select(.name | test($d)) | .name] | sort | reverse | .[]')
    fi
    for name in $names; do
      in="$work/in.enc"; out="$work/out.enc"; back="$work/back.enc"; rm -f "$in" "$out" "$back"
      fetch "$home" "$dir" "$name" "$in"
      bytes=$(stat -c %s "$in")
      set +e; res=$(bash "$here/relock-copy.sh" "$in" "$out"); rc=$?; set -e
      locked="" # the copy as locked with NEW, for the proof
      case "$rc:$res" in
        0:already-new) result="already new"; n_new=$((n_new+1)); locked="$in";;
        0:opens) result="opens"; n_open=$((n_open+1));;
        3:neither) result="opens with neither (left as it is)"; n_bad=$((n_bad+1)); failed=1;;
        0:relocked)
          locked="$out"
          if [ "$dry" = true ]; then
            result="would re-lock"; n_would=$((n_would+1))
          elif [ "$proof_ok" != 1 ]; then
            result="not re-locked (run a dry run and open the proof copy first)"; n_bad=$((n_bad+1)); failed=1
          elif put "$home" "$dir" "$name" "$out" && fetch "$home" "$dir" "$name" "$back" && cmp -s "$out" "$back" \
              && [ "$(bash "$here/relock-copy.sh" "$back" "$work/none.enc" || true)" = already-new ]; then
            result="re-locked"; bytes=$(stat -c %s "$back"); n_done=$((n_done+1))
          else
            # The home may now hold a broken copy. This run still has the original: put it back and check it.
            rm -f "$back"
            if put "$home" "$dir" "$name" "$in" && fetch "$home" "$dir" "$name" "$back" && cmp -s "$in" "$back"; then
              result="failed the check after upload (original put back, still on the old passphrase)"
            else
              result="FAILED the check after upload and the original could not be put back"
              echo "::error::$home: $dir/$name may be damaged in this home. Check the other home's copy of the same day before anything else."
            fi
            n_bad=$((n_bad+1)); failed=1
          fi;;
        *) result="error ($rc)"; n_bad=$((n_bad+1)); failed=1;;
      esac
      echo "$home · $dir/$name · $result · $bytes bytes"
      rows+="| $home | $dir | $name | $result | $bytes |"$'\n'
      if [ "$mode" = relock ] && [ "$dry" = true ] && [ "$target" = dev ] && [ -z "$proof" ] && [ -n "$locked" ]; then
        cp "$locked" "$work/proof.enc"; proof="$name"
      fi
    done
  done
done

if [ "$mode" = relock ] && [ "$dry" = true ]; then
  if [ -n "$proof" ]; then
    node "$here/dropbox.mjs" upload "$work/proof.enc" /convex/relock-proof "$proof" > /dev/null
    echo "proof: uploaded /convex/relock-proof/$proof · $(stat -c %s "$work/proof.enc") bytes · locked with the new passphrase"
  else
    echo "::error::No practice copy to make the proof from"; failed=1
  fi
fi
if [ "$dry" = false ] && [ "$failed" = 0 ]; then node "$here/dropbox.mjs" delete /convex/relock-proof; fi

summary="already new $n_new · re-locked $n_done · would re-lock $n_would · opens $n_open · failed $n_bad"
echo "totals: $summary"
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  { echo "### Re-lock backups ($([ "$dry" = true ] && echo "dry run" || echo "real run"))"; echo
    echo "| Home | Folder | Copy | Result | Bytes |"; echo "|---|---|---|---|---|"; printf '%s' "$rows"; echo; echo "$summary"
    [ -n "$proof" ] && echo && echo "Proof copy: Dropbox › Apps › Wrangler Portal Backups › convex › relock-proof › $proof"
  } >> "$GITHUB_STEP_SUMMARY"
fi
exit "$failed"
