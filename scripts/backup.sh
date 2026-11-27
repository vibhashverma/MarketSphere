#!/usr/bin/env bash
# Logical backup of the marketplace database (docker compose deployment).  usage: backup.sh [label]
# Cron (daily 02:15):  15 2 * * * cd /opt/marketsphere && ./scripts/backup.sh daily
set -euo pipefail
LABEL="${1:-manual}"; DIR="${BACKUP_DIR:-/var/backups/marketsphere}"; KEEP_DAYS="${KEEP_DAYS:-14}"
mkdir -p "$DIR"
FILE="$DIR/marketsphere-$(date -u +%Y%m%dT%H%M%SZ)-$LABEL.sql.gz"
docker compose exec -T db pg_dump -U marketsphere --no-owner --format=plain marketsphere | gzip -9 > "$FILE"
sha256sum "$FILE" > "$FILE.sha256"
find "$DIR" -name 'marketsphere-*' -mtime +"$KEEP_DAYS" -delete
echo "backup written: $FILE ($(du -h "$FILE" | cut -f1))"
