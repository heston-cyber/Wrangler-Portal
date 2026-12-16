#!/usr/bin/env bash
# Re-lock one backup copy (Dec 16, 2026: Heston chose a new passphrase he keeps, with every old copy re-locked).
#
#   relock-copy.sh <copy.zip.enc> <out.zip.enc>
#
# Passphrases come only from the environment, never the command line: OLD (BACKUP_PASSPHRASE) and NEW
# (BACKUP_PASSPHRASE_NEW; may be empty, which only checks that copies open with OLD). The copy itself is never written.
# Prints one word and exits:
#   already-new  opens with NEW (and is a sound ZIP): nothing to do               exit 0
#   relocked     opened with OLD, <out> now holds it locked with NEW, checked      exit 0
#   opens        NEW is empty and the copy opens with OLD                         exit 0
#   neither      opens with neither: <out> is not written                         exit 3
# Any other failure exits 4 with no <out>. The decrypted ZIP lives in a private temp folder, removed on exit.
set -euo pipefail
[ $# -eq 2 ] || { echo "usage: relock-copy.sh <copy> <out>" >&2; exit 4; }
in="$1"; out="$2"
[ -f "$in" ] || { echo "no such copy" >&2; exit 4; }
tmp="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/relock.XXXXXX")"
chmod 700 "$tmp"
trap 'rm -rf "$tmp"' EXIT
P=(-aes-256-cbc -pbkdf2 -iter 600000) # the same settings backup.yml locks with

# opens VAR: decrypt the copy with the passphrase in $VAR into $tmp/plain.zip; true only if that is a sound ZIP
# (a wrong passphrase can still get past openssl's padding check now and then; unzip -t catches it).
opens() {
  rm -f "$tmp/plain.zip"
  [ -n "${!1:-}" ] || return 1
  openssl enc -d "${P[@]}" -in "$in" -out "$tmp/plain.zip" -pass "env:$1" 2>/dev/null || return 1
  unzip -tq "$tmp/plain.zip" > /dev/null 2>&1 || return 1
}

if opens NEW; then echo already-new; exit 0; fi
if ! opens OLD; then echo neither; exit 3; fi
if [ -z "${NEW:-}" ]; then echo opens; exit 0; fi

rm -f "$out"
openssl enc "${P[@]}" -salt -in "$tmp/plain.zip" -out "$tmp/new.enc" -pass env:NEW 2>/dev/null || { echo "couldn't re-lock" >&2; exit 4; }
openssl enc -d "${P[@]}" -in "$tmp/new.enc" -out "$tmp/check.zip" -pass env:NEW 2>/dev/null || { echo "the re-locked copy didn't open" >&2; exit 4; }
[ "$(sha256sum < "$tmp/plain.zip")" = "$(sha256sum < "$tmp/check.zip")" ] || { echo "the re-locked copy doesn't match" >&2; exit 4; }
mv "$tmp/new.enc" "$out"
echo relocked
