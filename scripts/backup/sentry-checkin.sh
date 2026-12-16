#!/usr/bin/env bash
# Hardening H3 (Dec 16, 2026): the daily Backup freshness check reports to Sentry Crons (monitor "backup-freshness" in
# project portal-web), so Heston hears if the check itself stops running, not only when it fails.
#
#   sentry-checkin.sh start                    first step: tells Sentry the run began; saves its check-in id
#   sentry-checkin.sh ok | error               last step: closes that check-in
#
# Needs SENTRY_DSN_WEB (a public value, the same DSN the site ships). The URL is built from it, never typed in. A problem
# here (no DSN, Sentry unreachable) is only a warning: it must never fail the backup check. Prints nothing private.
set -uo pipefail
warn() { echo "::warning::Sentry check-in: $1"; exit 0; }
phase="${1:-}"
case "$phase" in start|ok|error) ;; *) warn "usage: start | ok | error";; esac
dsn="${SENTRY_DSN_WEB:-}"
[ -n "$dsn" ] || warn "no SENTRY_DSN_WEB, skipped"
rest="${dsn#https://}"; key="${rest%%@*}"; host_path="${rest#*@}"; host="${host_path%%/*}"; project="${host_path##*/}"
[ -n "$key" ] && [ -n "$host" ] && [ -n "$project" ] && [ "$key" != "$rest" ] || warn "the DSN didn't parse, skipped"
case "$host" in *.sentry.io) ;; *) warn "unexpected Sentry host, skipped";; esac
base="${SENTRY_CRON_BASE:-https://$host}" # SENTRY_CRON_BASE: tests only
url="$base/api/$project/cron/backup-freshness/$key/"
idfile="${RUNNER_TEMP:-/tmp}/sentry-checkin-id"
if [ "$phase" = start ]; then
  # The run's check-in id is made here (Sentry takes the one the caller gives) and saved for the last step.
  # The margin is 12 h on purpose: GitHub's scheduled runs have started 7 to 15 hours late.
  rm -f "$idfile"
  id=$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen 2>/dev/null | tr 'A-Z' 'a-z' || true)
  body='{"monitor_config":{"schedule":{"type":"crontab","value":"23 13 * * *"},"checkin_margin":720,"max_runtime":30,"timezone":"UTC","failure_issue_threshold":1},"status":"in_progress"}'
  [ -n "$id" ] && body=$(printf '%s' "$body" | jq -c --arg id "$id" '. + {check_in_id: $id}')
  curl -fsS -m 20 -X POST -H "Content-Type: application/json" "$url" -d "$body" > /dev/null || warn "start didn't send"
  [ -n "$id" ] && printf '%s' "$id" > "$idfile"
  echo "sentry check-in: started"
else
  q="status=$phase"; [ -s "$idfile" ] && q="$q&check_in_id=$(cat "$idfile")"
  curl -fsS -m 20 -X POST "$url?$q" > /dev/null || warn "$phase didn't send"
  echo "sentry check-in: $phase"
fi
exit 0
