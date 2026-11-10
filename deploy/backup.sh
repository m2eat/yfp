#!/bin/sh
# Dumps the database to /backups every BACKUP_INTERVAL_HOURS (first dump at start) and removes dumps older than
# BACKUP_KEEP_DAYS. `backup.sh once` dumps a single time and exits with its result.
# A dump is written under a temporary name and kept only once pg_restore can read its table of contents.
set -u
umask 077
interval_hours="${BACKUP_INTERVAL_HOURS:-24}"
keep_days="${BACKUP_KEEP_DAYS:-14}"

log() { printf '{"event":"%s","at":"%s"%s}\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${2:-}"; }

dump() {
  name="yfp-$(date -u +%Y%m%dT%H%M%SZ).dump"
  partial="/backups/.${name}.partial"
  if pg_dump --format=custom --no-owner --file="$partial" && pg_restore --list "$partial" > /dev/null; then
    mv "$partial" "/backups/$name"
    log backup_completed ",\"file\":\"$name\",\"bytes\":$(wc -c < "/backups/$name")"
  else
    rm -f "$partial"
    log backup_failed
    return 1
  fi
  find /backups -maxdepth 1 -name 'yfp-*.dump' -mtime +"$keep_days" -print -delete | while read -r old; do
    log backup_removed ",\"file\":\"$(basename "$old")\""
  done
}

if [ "${1:-}" = once ]; then dump; exit $?; fi
while true; do
  dump || true
  sleep "$((interval_hours * 3600))"
done
