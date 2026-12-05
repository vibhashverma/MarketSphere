# Deployment (Assessments 09, 11, 14)

> **Status:** on 2026-12-05 a demo (synthetic data, sandbox payments, development mode for the sandbox Pay button) was deployed without Docker to an Azure VM: https://marketsphere-e70ddb.eastasia.cloudapp.azure.com (section G). Smoke-tested: pages, login, cart, checkout, sandbox payment. The backup/restore drill was executed locally ([evidence](../../evidence/assessment-14-deployment/restore-drill-output.txt)). The Docker runbook (sections B, D) has not been run on a server.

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

## F. CI/CD (`.github/workflows/ci.yml`, `deploy.yml`)
CI: typecheck + ruff → API tests (Postgres+Redis services) → Python tests + benchmark → web tests + build → migration validation → Playwright E2E → security (npm audit, pip-audit, gitleaks, CodeQL) → compose validation + image builds (pushed to GHCR on push events) + Trivy on pull requests.

CD: `deploy.yml` runs after CI succeeds on `main` (or manually), connects to the Azure VM over SSH and runs that commit's `scripts/vm-setup.sh`: checkout, build on the VM, `pg_dump` backup, migrate, restart, health check. **Rollback:** run the workflow manually with an older commit SHA. There is no automatic rollback; migrations are forward-only.

## G. Azure setup (Azure for Students, without Docker)
The VM runs Node, PostgreSQL 16, FastAPI (Python 3.12) and Caddy as systemd services (`ms-api`, `ms-worker`, `ms-reco`, `ms-web`); Redis is not installed (in-memory rate limiting). Logs: `journalctl -u ms-api`.
1. `DEMO_PAY=true bash scripts/azure-deploy.sh <email>` with a logged-in Azure CLI (override `SIZE`/`REGION` if capacity or policy blocks).
2. Cloud Shell: `bash azure-github-setup.sh` (`scripts/azure-github-setup.sh`).
3. GitHub repository secrets: `AZURE_VM_HOST`, `AZURE_VM_SSH_KEY`.
4. Actions → "Deploy to Azure VM" → Run workflow. Branch protection on `main` is still to be configured.
