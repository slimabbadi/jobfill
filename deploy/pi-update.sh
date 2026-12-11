#!/usr/bin/env bash
# Moves this server to the newest GitHub release (or the tag given), using the images CI built.
# Backs up the database first and goes back to the previous version if the new one isn't healthy.
# Run from cron; safe to run often, it does nothing when already up to date.
set -euo pipefail

main() {
  local app=${JOBFILL_APP_DIR:-/opt/jobfill/app}
  local backups=${JOBFILL_BACKUP_DIR:-/opt/jobfill/backups}
  local repo=slimabbadi/jobfill
  local keep_before=${JOBFILL_KEEP_BEFORE_DUMPS:-5}
  [[ $keep_before =~ ^[1-9][0-9]*$ ]] || { echo "JOBFILL_KEEP_BEFORE_DUMPS must be a positive integer" >&2; exit 1; }
  cd "$app"
  exec 9>"$app/.update.lock"
  flock -n 9 || exit 0

  local want=${1:-$(curl -fsSL "https://api.github.com/repos/$repo/releases/latest" \
    | python3 -c 'import json,sys; print(json.load(sys.stdin)["tag_name"])')}
  local current
  current=$(sed -n 's/^JOBFILL_TAG=//p' .env)
  [[ "$want" == "$current" ]] && exit 0
  echo "$(date -Is) updating ${current:-local build} -> $want"

  local compose=(docker compose -f docker-compose.prod.yml)
  local before
  before=$(git rev-parse HEAD)

  mkdir -p "$backups" && chmod 700 "$backups"
  # Share backup.sh's lock so a nightly backup never dumps mid-update, and hold it until the end.
  # Order is always update lock (fd 9, non-blocking) then backup lock (fd 8); backup.sh takes only
  # the backup lock, so the two cannot deadlock. Backups are 0600 via mktemp, not a umask, so
  # git checkout and .env keep their normal permissions.
  exec 8>"$backups/.backup.lock"
  flock -w "${JOBFILL_LOCK_WAIT_SECONDS:-1800}" 8 || {
    echo "$(date -Is) a backup is still running; not updating" >&2
    exit 1
  }
  # The EXIT trap runs after main's local variables have gone out of scope.
  dump=$(mktemp "$backups/.update-dump.XXXXXX")
  trap 'rm -f -- "$dump"' EXIT
  "${compose[@]}" exec -T db pg_dump -U jobfill -Fc jobfill >"$dump"
  if [[ $(head -c 5 "$dump") != PGDMP ]]; then
    echo "pg_dump did not produce a custom-format archive" >&2
    exit 1
  fi
  mv -f -- "$dump" "$backups/before-$want.dump"
  trap - EXIT

  git fetch -q --tags origin
  git checkout -q "refs/tags/$want"
  set_tag "$want"
  if "${compose[@]}" pull -q && "${compose[@]}" up -d --no-build --wait --wait-timeout 300; then
    echo "$(date -Is) running $want"
    docker image prune -f >/dev/null
    # Only after a healthy update, so a failed one never costs a restore point.
    prune_before_dumps "$backups" "$keep_before" "before-$want.dump" \
      || echo "$(date -Is) WARNING: could not prune old before-*.dump files" >&2
    return
  fi

  echo "$(date -Is) $want did not come up healthy; going back to ${current:-$before}" >&2
  git checkout -q "$before"
  set_tag "$current"
  if [[ -n "$current" ]]; then "${compose[@]}" up -d --no-build --wait; else "${compose[@]}" up -d --build --wait; fi
  echo "If a migration ran, restore $backups/before-$want.dump (see web/DEPLOY.md)." >&2
  exit 1
}

# Keeps the newest $2 before-*.dump files in $1 (by mtime), and always $3, this update's rollback
# point. Candidates are only regular files directly in $1 with that name pattern.
prune_before_dumps() {
  local dir=$1 keep=$2 protect=$3 n=0 mtime name
  while IFS=$'\t' read -r -d '' mtime name; do
    n=$((n + 1))
    if ((n > keep)) && [[ $name != "$protect" ]]; then
      rm -f -- "$dir/$name" && echo "$(date -Is) pruned $name"
    fi
  done < <(find "$dir" -maxdepth 1 -type f -name 'before-*.dump' -printf '%T@\t%f\0' | sort -z -r)
}

set_tag() {
  if grep -q '^JOBFILL_TAG=' .env; then sed -i "s/^JOBFILL_TAG=.*/JOBFILL_TAG=$1/" .env; else echo "JOBFILL_TAG=$1" >>.env; fi
}

# Everything runs inside main, so bash has read the whole script before git checkout rewrites it.
main "$@"
