#!/usr/bin/env bash
# Nightly Jobfill backup: dump PostgreSQL, encrypt the dump with age, upload it with rclone and
# prune old copies. The off-host bucket only ever holds ciphertext; the private key never touches
# this server. Exits non-zero and logs "BACKUP FAILED" to stderr if any step fails.
# Setup and restore steps: web/DEPLOY.md, "Back up and restore". Run from cron.
set -Eeuo pipefail
umask 077

main() {
  local app=${JOBFILL_APP_DIR:-/opt/jobfill/app}
  local backups=${JOBFILL_BACKUP_DIR:-/opt/jobfill/backups}
  local recipients=${JOBFILL_AGE_RECIPIENTS:-/opt/jobfill/backup-age-recipients.txt}
  local remote=${JOBFILL_BACKUP_REMOTE:-jobfill-r2:jobfill-backups}
  local keep_daily=${JOBFILL_KEEP_DAILY:-30}
  local keep_monthly=${JOBFILL_KEEP_MONTHLY:-12}
  local keep_local_days=${JOBFILL_KEEP_LOCAL_DAYS:-14}
  export RCLONE_CONFIG=${RCLONE_CONFIG:-/opt/jobfill/rclone.conf}

  trap 'on_error $? $LINENO "$BASH_COMMAND"' ERR

  local cmd
  for cmd in docker age rclone flock; do
    command -v "$cmd" >/dev/null || fail "$cmd is not installed"
  done
  [[ -s $recipients ]] || fail "age recipient file $recipients is missing or empty"
  [[ -s $RCLONE_CONFIG ]] || fail "rclone config $RCLONE_CONFIG is missing or empty"
  [[ $keep_daily =~ ^[1-9][0-9]*$ ]] || fail "JOBFILL_KEEP_DAILY must be a positive integer"
  [[ $keep_monthly =~ ^[0-9]+$ ]] || fail "JOBFILL_KEEP_MONTHLY must be a non-negative integer"
  [[ $keep_local_days =~ ^[1-9][0-9]*$ ]] || fail "JOBFILL_KEEP_LOCAL_DAYS must be a positive integer"

  mkdir -p "$backups" && chmod 700 "$backups"
  # An overlapping run (a slow upload, or pi-update.sh, which takes this same lock) waits instead
  # of skipping. This script takes no other lock, so the order in pi-update.sh cannot deadlock.
  exec 9>"$backups/.backup.lock"
  flock -w "${JOBFILL_LOCK_WAIT_SECONDS:-1800}" 9 || fail "another backup or update still holds $backups/.backup.lock"

  local stamp name dump size listing
  stamp=$(date -u +%F)
  name=jobfill-$stamp.dump.age
  dump=$backups/jobfill-$stamp.dump
  # Globals, because the EXIT trap runs after main has returned.
  plain=$(mktemp "$backups/.pending.XXXXXX")
  cipher=$(mktemp "$backups/.pending.XXXXXX")
  trap 'rm -f -- "$plain" "$cipher"' EXIT

  cd "$app"
  docker compose -f docker-compose.prod.yml exec -T db pg_dump -U jobfill -Fc jobfill >"$plain"
  [[ -s $plain ]] || fail "pg_dump produced an empty file"
  [[ $(head -c 5 "$plain") == PGDMP ]] || fail "pg_dump output is not a custom-format archive"
  mv "$plain" "$dump"
  log "dumped $(stat -c %s "$dump") bytes to $dump"

  age -R "$recipients" -o "$cipher" "$dump"
  size=$(stat -c %s "$cipher")
  rclone copyto "$cipher" "$remote/$name"
  listing=$(list_remote "$remote")
  grep -qxF "$size;$name" <<<"$listing" \
    || fail "uploaded $name is missing from $remote or differs from the $size bytes sent"
  log "uploaded $name ($size bytes) to $remote"

  prune_remote "$remote" "$keep_daily" "$keep_monthly"
  find "$backups" -type f -name 'jobfill-*.dump' -mtime +$((keep_local_days - 1)) -delete

  if [[ -n ${JOBFILL_BACKUP_PING_URL:-} ]]; then
    curl -fsS -m 15 --retry 3 -o /dev/null "$JOBFILL_BACKUP_PING_URL" \
      || log "WARNING: could not reach JOBFILL_BACKUP_PING_URL"
  fi
  log "backup finished"
}

log() { echo "$(date -Is) $*"; }
on_error() { echo "$(date -Is) BACKUP FAILED (exit $1, line $2): $3" >&2; }
fail() { echo "$(date -Is) BACKUP FAILED: $*" >&2; exit 1; }

# Prints "size;name" for every Jobfill backup in the bucket, oldest first. Other files are ignored.
list_remote() {
  local out
  out=$(rclone lsf --files-only --format 'sp' --separator ';' "$1")
  grep -E '^[0-9]+;jobfill-[0-9]{4}-[0-9]{2}-[0-9]{2}\.dump\.age$' <<<"$out" | sort -t ';' -k2 || true
}

# Keeps the newest $2 backups plus the newest backup of each of the last $3 months. Deletes the rest.
prune_remote() {
  local remote=$1 keep_daily=$2 keep_monthly=$3 names keep stale f
  names=$(list_remote "$remote" | cut -d ';' -f 2)
  keep=$({
    tail -n "$keep_daily" <<<"$names"
    # The month key is the YYYY-MM at offset 9 of the name; the last name per month is the newest.
    awk '{ last[substr($0, 9, 7)] = $0 } END { for (m in last) print last[m] }' <<<"$names" \
      | sort | tail -n "$keep_monthly"
  } | sort -u)
  [[ -n $keep ]] || fail "retention would keep nothing; refusing to delete"
  stale=$(comm -23 <(sort <<<"$names") <(sort <<<"$keep"))
  while IFS= read -r f; do
    [[ -n $f ]] || continue
    rclone deletefile "$remote/$f"
    log "pruned $f"
  done <<<"$stale"
}

# Everything runs inside main, so bash has read the whole script before git checkout rewrites it.
main "$@"
