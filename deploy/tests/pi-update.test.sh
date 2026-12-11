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
