#!/usr/bin/env bash
# Starts n8n and loads the Gmail workflow. Safe to run again: it keeps a connected Gmail account.
set -euo pipefail
cd "$(dirname "$0")"

token=$(sed -n 's/^INGEST_TOKEN=//p' ../web/.env.local)
[ -n "$token" ] || { echo "Set INGEST_TOKEN in web/.env.local first."; exit 1; }

docker compose up -d
echo "Waiting for n8n..."
for _ in $(seq 60); do
  curl -fsS -o /dev/null http://127.0.0.1:5678/healthz/readiness 2>/dev/null && break
  sleep 1
done
curl -fsS -o /dev/null http://127.0.0.1:5678/healthz/readiness

# Credentials go through stdin so they never appear in the process list or on disk unencrypted.
load() { docker compose exec -T n8n sh -c 'umask 077; f=$(mktemp); trap "rm -f $f" EXIT; cat > $f; n8n import:credentials --input=$f'; }

printf '[{"id":"jobfillToken0001","name":"Jobfill web app","type":"httpHeaderAuth","data":{"name":"Authorization","value":"Bearer %s"}}]' "$token" | load

if ! docker compose exec -T n8n n8n export:credentials --id=jobfillGmail0001 >/dev/null 2>&1; then
  printf '[{"id":"jobfillGmail0001","name":"Gmail, read only","type":"gmailOAuth2","data":{"customScopes":true,"enabledScopes":"https://www.googleapis.com/auth/gmail.readonly"}}]' | load
fi

docker compose exec -T n8n n8n import:workflow --input=/dev/stdin < workflow.json
echo "n8n is ready at http://localhost:5678"
