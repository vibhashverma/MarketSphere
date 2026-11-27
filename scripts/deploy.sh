#!/usr/bin/env bash
# Deploy a published image tag to a VM running docker compose.   usage: deploy.sh <staging|production> <tag>
# Needs env: SSH_KEY (private key contents), SSH_HOST (user@host). The VM holds /opt/marketsphere with .env.<env> (never in git).
# NOT EXECUTED in this repository's development environment (no VM available) - see docs/deployment/deployment.md.
set -euo pipefail
ENVIRONMENT="${1:?environment}"; TAG="${2:?image tag}"
: "${SSH_KEY:?}"; : "${SSH_HOST:?}"

KEYFILE="$(mktemp)"; trap 'rm -f "$KEYFILE"' EXIT
printf '%s\n' "$SSH_KEY" > "$KEYFILE"; chmod 600 "$KEYFILE"
SSH=(ssh -i "$KEYFILE" -o StrictHostKeyChecking=accept-new "$SSH_HOST")

"${SSH[@]}" bash -s -- "$ENVIRONMENT" "$TAG" <<'REMOTE'
set -euo pipefail
ENVIRONMENT="$1"; TAG="$2"
cd /opt/marketsphere
PREV="$(cat .current-tag-$ENVIRONMENT 2>/dev/null || echo none)"
echo "previous tag: $PREV -> new tag: $TAG"
export IMAGE_TAG="$TAG"

# 1) pre-deploy backup (restore point)
./scripts/backup.sh "pre-deploy-$TAG" || echo "WARN: backup failed"

# 2) pull + migrate (forward-only, additive migrations) + rolling restart
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file ".env.$ENVIRONMENT" pull
docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file ".env.$ENVIRONMENT" up -d --remove-orphans

# 3) health gate; automatic rollback to the previous tag on failure
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4410/readyz >/dev/null; then echo "healthy"; echo "$TAG" > ".current-tag-$ENVIRONMENT"; exit 0; fi
  sleep 4
done
echo "UNHEALTHY after deploy - rolling back to $PREV"
if [ "$PREV" != "none" ]; then
  export IMAGE_TAG="$PREV"
  docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file ".env.$ENVIRONMENT" up -d
fi
exit 1
REMOTE
