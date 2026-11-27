# Deployment (Assessments 09, 11, 14)

> **Status honesty:** nothing in this document has been deployed. The backup/restore drill *was* executed locally ([evidence](../../evidence/assessment-14-deployment/restore-drill-output.txt)). Docker, CI, VM, DNS and HTTPS steps are a tested-on-paper runbook until someone provides a VM/domain/GitHub remote.

## A. Run locally WITHOUT Docker (Windows PowerShell) — verified on this machine
```powershell
# 0. prerequisites: Node 22+, Python 3.11+, PostgreSQL 16+ (Redis NOT required)
npm install
python -m venv apps\recommendation\.venv; apps\recommendation\.venv\Scripts\pip install -r apps\recommendation\requirements-dev.txt
copy .env.example .env      # set DATABASE_URL password, JWT_ACCESS_SECRET (>=16 chars), WEBHOOK_SECRET

# 1. database (own the DB with a dedicated role)
#    psql -U postgres -c "CREATE USER marketsphere WITH PASSWORD '...'" -c "CREATE DATABASE marketsphere OWNER marketsphere" -c "CREATE DATABASE marketsphere_test OWNER marketsphere"
#    (this repo's dev machine instead uses a private cluster: scripts\pg-local.ps1 start  -> port 5455)
npm run db:migrate
npm run db:seed                         # reference data + synthetic demo users/products (password Passw0rd!demo)

# 2. processes (4 terminals)
npm run dev:api                         # http://localhost:4410  (Swagger: /api/docs, metrics: /metrics)
npm run dev:web                         # http://localhost:3000
npm run dev:reco                        # http://localhost:8410
npm run dev:worker

# 3. tests
npm test; npm run test:py
cd apps\web; npx playwright install chromium; npx playwright test --project=desktop --project=mobile
```

## B. Docker (written, NOT built here)
```powershell
copy .env.example .env   # add POSTGRES_PASSWORD, JWT_ACCESS_SECRET, WEBHOOK_SECRET, INTERNAL_API_KEY
docker compose up --build -d                  # start (SEED_DEMO=true in .env to load demo data)
docker compose ps; docker compose logs -f api worker
docker compose restart api                    # restart one service
docker compose up -d --build api worker       # rebuild after code changes
docker compose exec db psql -U marketsphere marketsphere   # debug DB
docker compose down                           # stop (keeps volumes)
docker compose down -v                        # DESTRUCTIVE: wipes pgdata/redisdata/uploads
```
Design: `edge` network (web, api) and an `internal: true` network (db, redis, recommendation, worker — unreachable from the host); named volumes for Postgres/Redis/uploads; healthchecks on every service; `depends_on: service_healthy`; one-shot `migrate` service gates api/worker; non-root users (`node`, uid 10001); `stop_grace_period` for graceful shutdown (API drains, worker finishes the current job).

## C. Environments
| | local | staging | production |
|---|---|---|---|
| Config | `.env` | `.env.staging` on VM | `.env.production` on VM |
| Secrets | dev values | generated, GitHub Environment secrets for SSH only | generated; rotated; never in git |
| DB | private cluster / compose | own compose project + DB | own VM or managed Postgres, private network only |
| Demo data | yes | optional | **never** (`bootstrap.ts` refuses `SEED_DEMO` in production) |
| Payments etc. | sandbox mocks | sandbox | **sandbox only — this project must not process real payments** |

## D. Production target (single VM + Caddy)
1. VM (Ubuntu 24.04, 2 vCPU/4 GB), firewall: only 22 (your IP), 80, 443. Install Docker + compose ≥ 2.24 (`!reset` tags).
2. DNS: `A shop.example.com → VM IP`. Caddy obtains/renews Let's Encrypt certificates automatically (HTTPS, HSTS); `/metrics` is blocked at the proxy.
3. `/opt/marketsphere/.env.production`: `SITE_DOMAIN`, `ACME_EMAIL`, secrets, `IMAGE_TAG`.
4. `docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env.production up -d` — DB/Redis/FastAPI/worker have **no published ports**.
5. Asset caching: `/_next/static/*` is `immutable, max-age=1y` (hashed); put Cloudflare (or similar) in front for CDN.
6. Monitoring: Prometheus scrape `api:4410/metrics` from inside the network (or Grafana Agent); external uptime check on `https://domain/healthz`; alert on `/readyz` ≠ 200, `failed_jobs > 0`, 5xx rate, p95 latency, disk > 80 %.
7. Logs: JSON to stdout → `docker logs` / Loki; every line has `requestId`.

## E. Backups & restore (executed locally; cron on the VM)
* `scripts/backup.sh` — daily `pg_dump | gzip`, sha256, 14-day retention; also run automatically before each deploy.
* **Restore drill** (`scripts/restore-drill.ps1`, run 2026-11-28): dump → fresh DB → identical row counts for users/products/orders/stock_ledger/audit_logs and payment sum, inventory invariants hold. Output in `evidence/assessment-14-deployment/`.
* Production restore: stop api/worker → `gunzip -c backup.sql.gz | docker compose exec -T db psql -U marketsphere marketsphere_restored` → verify → swap → start. Quarterly drill recommended. Off-site copy (e.g. object storage with versioning) is **not** configured.

## F. CI/CD (`.github/workflows/ci.yml`, `rollback.yml`)
Pipeline: typecheck + ruff → API tests (Postgres+Redis services) → Python tests + benchmark → web tests + build → migration validation (apply twice, second is a no-op) → Playwright E2E → security (npm audit, pip-audit, gitleaks, CodeQL) → compose validation + image builds + Trivy → push to GHCR (push events) → **staging** auto-deploy from `develop` → **production** from `main` guarded by a GitHub Environment with required reviewers (manual approval). `scripts/deploy.sh` takes a pre-deploy backup, switches the image tag, health-gates on `/readyz` and **auto-rolls back** to the previous tag; `rollback.yml` is the manual redeploy of any previous tag. Migrations are additive and forward-only so rolling back code is safe for one release; a destructive migration needs a restore-based rollback plan.

Required GitHub setup (not yet done — no remote): protect `main`/`develop` (PR + 1 approval + CI green + CODEOWNERS), create environments `staging`/`production` with reviewers, secrets `STAGING_SSH_*`, `PRODUCTION_SSH_*`, vars `STAGING_URL`, `PRODUCTION_URL`.
