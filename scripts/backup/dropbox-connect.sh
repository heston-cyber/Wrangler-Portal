#!/bin/bash
# Connects the Wrangler Portal backups to Dropbox. Run once on a Mac:
#
#   bash ~/Downloads/dropbox-connect.sh
#
# Needs nothing installed. It opens Dropbox in your browser, you press Allow and paste the code back here.
# The token then goes straight to your clipboard: it is never shown, never saved, and never sent anywhere
# but Dropbox. Paste it into GitHub as the repository secret DROPBOX_REFRESH_TOKEN.
# (Same job as dropbox-connect.mjs, for a Mac without Node. Uses PKCE, so no app secret is needed.)
set -u
KEY="ykczr5trz8ruxof"   # the public App key of "Wrangler Portal Backups" (not a secret)

VERIFIER="$(openssl rand -hex 32)"
CHALLENGE="$(printf '%s' "$VERIFIER" | openssl dgst -sha256 -binary | openssl base64 | tr '+/' '-_' | tr -d '=\n')"
URL="https://www.dropbox.com/oauth2/authorize?client_id=${KEY}&response_type=code&token_access_type=offline&code_challenge=${CHALLENGE}&code_challenge_method=S256"

echo
echo "Dropbox is opening in your browser. Check it shows the right Dropbox, press Allow,"
echo "then copy the code it shows. If nothing opens, paste this link into Chrome:"
echo
echo "$URL"
echo
open "$URL" 2>/dev/null

read -r -p "Paste the code from Dropbox here and press Return: " CODE
CODE="$(printf '%s' "$CODE" | tr -d '[:space:]')"
if [ -z "$CODE" ]; then echo "No code entered. Run this again."; exit 1; fi

RESPONSE="$(curl -sS https://api.dropbox.com/oauth2/token \
  --data-urlencode "code=${CODE}" \
  -d "grant_type=authorization_code" \
  -d "client_id=${KEY}" \
  -d "code_verifier=${VERIFIER}")"

TOKEN="$(printf '%s' "$RESPONSE" | sed -n -E 's/.*"refresh_token": *"([^"]+)".*/\1/p')"
if [ -z "$TOKEN" ]; then
  echo
  echo "Dropbox did not give a token. It said:"
  printf '%s\n' "$RESPONSE" | sed -E 's/"access_token": *"[^"]+"/"access_token": "(hidden)"/'
  echo "Run this again to retry (each code works once)."
  exit 1
fi

printf '%s' "$TOKEN" | pbcopy
echo
echo "Connected. The token is on your clipboard (it is not shown here)."
echo "Now in GitHub: New repository secret, name DROPBOX_REFRESH_TOKEN, click the Secret box,"
echo "press Cmd-V, then Add secret."
