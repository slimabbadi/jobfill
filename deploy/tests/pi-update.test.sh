#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/app" "$work/backups" "$work/bin"
printf 'JOBFILL_TAG=v1\n' > "$work/app/.env"
printf 'previous backup' > "$work/backups/before-v2.dump"

cat > "$work/bin/git" <<'EOF'
#!/usr/bin/env bash
if [[ $1 == rev-parse ]]; then echo previous-commit; else exit 1; fi
EOF
cat > "$work/bin/docker" <<'EOF'
#!/usr/bin/env bash
# Records whether the shared backup lock is held while a script talks to docker.
if flock -n "$JOBFILL_BACKUP_DIR/.backup.lock" true; then echo free; else echo held; fi >>"$LOCK_PROBE"
case "$DUMP_CASE" in
  failed) printf 'partial'; exit 1 ;;
  invalid) printf 'not a dump' ;;
  valid) printf 'PGDMP valid archive' ;;
esac
EOF
cat > "$work/bin/age" <<'EOF'
#!/usr/bin/env bash
while [[ $1 != -o ]]; do shift; done
printf cipher >"$2"
EOF
cat > "$work/bin/rclone" <<'EOF'
#!/usr/bin/env bash
if [[ $1 == lsf ]]; then echo "6;jobfill-$(date -u +%F).dump.age"; fi
EOF
chmod +x "$work/bin/git" "$work/bin/docker" "$work/bin/age" "$work/bin/rclone"
printf 'recipient' > "$work/recipients"
printf '[r]' > "$work/rclone.conf"
export PATH="$work/bin:$PATH" JOBFILL_APP_DIR="$work/app" JOBFILL_BACKUP_DIR="$work/backups"
export LOCK_PROBE="$work/probe" JOBFILL_LOCK_WAIT_SECONDS=1
export JOBFILL_AGE_RECIPIENTS="$work/recipients" RCLONE_CONFIG="$work/rclone.conf"
: >"$work/probe"

for DUMP_CASE in failed invalid valid; do
  export DUMP_CASE
  if bash "$root/deploy/pi-update.sh" v2 >"$work/log" 2>&1; then
    echo "unexpected success for $DUMP_CASE" >&2
    exit 1
  fi
  if [[ $DUMP_CASE == valid ]]; then
    [[ $(cat "$work/backups/before-v2.dump") == 'PGDMP valid archive' ]]
    [[ $(stat -c %a "$work/backups/before-v2.dump") == 600 ]]
  else
    [[ $(cat "$work/backups/before-v2.dump") == 'previous backup' ]]
  fi
  [[ -z $(find "$work/backups" -name '.update-dump.*' -print -quit) ]]
done
# pi-update.sh held the shared backup lock every time it ran docker.
[[ -s $work/probe && -z $(grep -v '^held$' "$work/probe") ]]
# No global umask: files git checks out and .env keep the caller's permissions.
[[ $(stat -c %a "$work/app/.env") == 644 ]]

export DUMP_CASE=valid

# Retention. Stubs here let an update succeed or fail at `compose up`.
mkdir -p "$work/retain-bin"
cat > "$work/retain-bin/docker" <<'EOF'
#!/usr/bin/env bash
if [[ $* == *"pg_dump"* ]]; then printf 'PGDMP valid archive'; fi
if [[ $* == *"up -d"* && -n ${UPDATE_FAILS:-} ]]; then exit 1; fi
exit 0
EOF
printf '#!/usr/bin/env bash\nexit 0\n' > "$work/retain-bin/git"
chmod +x "$work/retain-bin/docker" "$work/retain-bin/git"
seed_backups() {
  rm -f "$work"/backups/before-* "$work"/backups/xbefore-* "$work"/backups/jobfill-*
  local i
  for i in 1 2 3 4 5 6; do
    printf "old$i" >"$work/backups/before-old$i.dump"
    touch -d "2026-01-0$i" "$work/backups/before-old$i.dump"
  done
  for f in jobfill-2026-01-01.dump before-note.txt xbefore-old0.dump; do
    printf keep >"$work/backups/$f"; touch -d 2020-01-01 "$work/backups/$f"
  done
  : >"$work/outside.dump"
  ln -sf "$work/outside.dump" "$work/backups/before-link.dump"
  touch -h -d 2020-01-01 "$work/backups/before-link.dump"
}
retain_run() { # args: tag; env passed through
  printf 'JOBFILL_TAG=v1\n' >"$work/app/.env"
  PATH="$work/retain-bin:$PATH" JOBFILL_KEEP_BEFORE_DUMPS=${KEEP:-3} bash "$root/deploy/pi-update.sh" "$1" >"$work/log" 2>&1
}
old_left() { (cd "$work/backups" && { ls before-old*.dump 2>/dev/null || true; } | tr "\n" " "); }

# A failed update prunes nothing, and keeps its own dump.
seed_backups
if UPDATE_FAILS=1 retain_run v9; then echo "failed update succeeded" >&2; exit 1; fi
[[ $(old_left | wc -w) == 6 && -e $work/backups/before-v9.dump ]]
# A healthy update keeps the newest 3 (v9, old6, old5) and touches nothing else.
seed_backups
retain_run v9 || { cat "$work/log" >&2; exit 1; }
[[ $(old_left) == 'before-old5.dump before-old6.dump ' ]]
[[ -e $work/backups/before-v9.dump && -e $work/backups/jobfill-2026-01-01.dump \
  && -e $work/backups/before-note.txt && -e $work/backups/xbefore-old0.dump \
  && -L $work/backups/before-link.dump && -e $work/outside.dump ]]
# The smallest setting (1) still keeps the update's own dump and removes every older one.
seed_backups
KEEP=1 retain_run v9 || { cat "$work/log" >&2; exit 1; }
[[ -e $work/backups/before-v9.dump && $(old_left | wc -w) == 0 ]]
# Idempotent: repeating the same update removes nothing more.
seed_backups; retain_run v9
snapshot=$(cd "$work/backups" && ls -l --time-style=+ | md5sum)
retain_run v9
[[ $(cd "$work/backups" && ls -l --time-style=+ | md5sum) == "$snapshot" ]]
# A bad setting is refused before anything is dumped or deleted.
seed_backups; rm -f "$work/backups/before-v10.dump"
if KEEP=0 retain_run v10; then echo "accepted 0" >&2; exit 1; fi
grep -q JOBFILL_KEEP_BEFORE_DUMPS "$work/log"
[[ ! -e $work/backups/before-v10.dump && $(old_left | wc -w) == 6 ]]
seed_backups; rm -f "$work/backups/before-v9.dump" "$work/backups/before-v10.dump"

# Either script gives up, without touching docker, while the other's lock is held.
for script in backup.sh pi-update.sh; do
  : >"$work/probe"
  flock "$work/backups/.backup.lock" sleep 2 & holder=$!
  sleep 0.3
  if bash "$root/deploy/$script" v2 >"$work/log" 2>&1; then
    echo "$script ran while the lock was held" >&2
    exit 1
  fi
  grep -qE 'still holds|still running' "$work/log"
  [[ ! -s $work/probe ]] || { echo "$script used docker without the lock" >&2; exit 1; }
  wait "$holder"
done

# A full backup.sh run holds the same lock while it dumps.
: >"$work/probe"
bash "$root/deploy/backup.sh" >"$work/log" 2>&1 || { cat "$work/log" >&2; exit 1; }
grep -q 'backup finished' "$work/log"
[[ $(cat "$work/probe") == held ]]

# pi-update.sh waits for a running backup, then proceeds once the lock frees.
: >"$work/probe"
flock "$work/backups/.backup.lock" sleep 1 & holder=$!
sleep 0.3
JOBFILL_LOCK_WAIT_SECONDS=10 bash "$root/deploy/pi-update.sh" v2 >"$work/log" 2>&1 || true
wait "$holder"
[[ $(cat "$work/probe") == held ]]
echo 'pi-update backup fixture cases passed'
