#!/usr/bin/env bash
# Install or update the GitHub Actions self-hosted runner for slimbabbadi/jobfill
# on this Linux x64 machine.
#
# What it does, idempotently:
#   * fetches the latest actions/runner linux-x64 release and verifies the
#     SHA-256 GitHub publishes for that asset
#   * installs it into ~/.local/share/actions-runner-jobfill
#   * registers it once with the `jobfill` label (token never printed)
#   * runs it as a systemd *user* service, so no root and no sudo are needed
#   * enables linger only when it can be done without privileges
#
# The repo is public, so workflows only route the owner's own pushes (and tag
# pushes) here; fork pull requests stay on GitHub-hosted runners. If this laptop
# is off, queued jobs simply wait until the runner comes back.
#
# Remove everything:
#   systemctl --user disable --now actions-runner-jobfill.service
#   token=$(gh api -X POST repos/slimabbadi/jobfill/actions/runners/remove-token -q .token)
#   ~/.local/share/actions-runner-jobfill/config.sh remove --token "$token"
#   rm -rf ~/.local/share/actions-runner-jobfill \
#          ~/.config/systemd/user/actions-runner-jobfill.service
#   systemctl --user daemon-reload
#
# Requires: gh (authenticated as slimabbadi), curl, tar, sha256sum. The release
# image build also needs docker access, i.e. membership in the docker group.

set -euo pipefail

REPO="${JOBFILL_REPO:-slimabbadi/jobfill}"
INSTALL_DIR="${ACTIONS_RUNNER_DIR:-$HOME/.local/share/actions-runner-jobfill}"
SERVICE="actions-runner-jobfill"
LABELS="jobfill"
RUNNER_NAME="${ACTIONS_RUNNER_NAME:-$(hostname -s)-jobfill}"
UNIT="$HOME/.config/systemd/user/$SERVICE.service"
VERSION_FILE="$INSTALL_DIR/.runner-version"

log() { printf '==> %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

for cmd in gh curl tar sha256sum; do
  command -v "$cmd" >/dev/null 2>&1 || die "$cmd is required but not installed"
done

gh auth status >/dev/null 2>&1 || die "gh is not authenticated; run: gh auth login"

if ! id -nG | tr ' ' '\n' | grep -qx docker; then
  warn "user $USER is not in the docker group; the amd64 release image build will fail."
  warn "fix later with: sudo usermod -aG docker $USER, then log out and back in."
fi

tag="$(gh api repos/actions/runner/releases/latest --jq .tag_name)"
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "unexpected actions/runner tag: $tag"
version="${tag#v}"
asset="actions-runner-linux-x64-${version}.tar.gz"
asset_url="https://github.com/actions/runner/releases/download/${tag}/${asset}"
expected="$(gh api "repos/actions/runner/releases/tags/${tag}" \
  --jq ".assets[] | select(.name == \"${asset}\") | .digest")"
[[ "$expected" == sha256:* ]] || die "GitHub publishes no sha256 for $asset"
expected="${expected#sha256:}"

mkdir -p "$INSTALL_DIR"

installed_version="$(cat "$VERSION_FILE" 2>/dev/null || true)"
if [[ "$installed_version" == "$version" && -x "$INSTALL_DIR/run.sh" ]]; then
  log "actions/runner $version already installed"
else
  if systemctl --user is-active --quiet "$SERVICE.service"; then
    log "stopping $SERVICE to update actions/runner"
    systemctl --user stop "$SERVICE.service"
  fi
  tmp="$(mktemp "$INSTALL_DIR/.runner-${version}.XXXXXX.tar.gz")"
  trap 'rm -f "$tmp"' EXIT
  log "downloading actions/runner $version"
  curl -fL --retry 3 --retry-delay 2 -o "$tmp" "$asset_url"
  log "verifying sha256"
  printf '%s  %s\n' "$expected" "$tmp" | sha256sum -c -
  tar -xzf "$tmp" -C "$INSTALL_DIR"
  rm -f "$tmp"
  trap - EXIT
  printf '%s\n' "$version" > "$VERSION_FILE"
fi

if [[ ! -f "$INSTALL_DIR/.runner" ]]; then
  log "registering $RUNNER_NAME with labels $LABELS"
  token="$(gh api -X POST "repos/${REPO}/actions/runners/registration-token" --jq .token)"
  [[ -n "$token" ]] || die "could not obtain a registration token"
  # The runner reads ACTIONS_RUNNER_INPUT_TOKEN and unsets it, so the token
  # stays out of the process list and out of the log.
  ACTIONS_RUNNER_INPUT_TOKEN="$token" "$INSTALL_DIR/config.sh" \
    --unattended --replace \
    --url "https://github.com/${REPO}" \
    --name "$RUNNER_NAME" \
    --labels "$LABELS" \
    --work "$INSTALL_DIR/_work"
  unset token
else
  log "runner already registered"
fi

log "writing systemd user unit $UNIT"
mkdir -p "$(dirname "$UNIT")"
cat > "$UNIT" <<EOF
[Unit]
Description=GitHub Actions runner ($REPO)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=$INSTALL_DIR/run.sh
WorkingDirectory=$INSTALL_DIR
Environment=RUNNER_MANUALLY_TRAP_SIG=1
Environment=RUNNER_WAIT_FOR_DOCKER_IN_SECONDS=60
Restart=always
RestartSec=5
KillMode=process
KillSignal=SIGTERM
TimeoutStopSec=5min

[Install]
WantedBy=default.target
EOF

if [[ "$(loginctl show-user "$USER" -p Linger --value 2>/dev/null || echo no)" == "yes" ]]; then
  log "linger already enabled for $USER"
elif loginctl --no-ask-password enable-linger "$USER" 2>/dev/null; then
  log "enabled linger for $USER"
else
  warn "linger is off: the runner stops when you log out."
  warn "enable it once with: sudo loginctl enable-linger $USER"
fi

systemctl --user daemon-reload
systemctl --user enable --now "$SERVICE.service"

log "done"
printf 'service: %s\nrunner:  %s\ninstall: %s\n' "$SERVICE.service" "$RUNNER_NAME" "$INSTALL_DIR"
