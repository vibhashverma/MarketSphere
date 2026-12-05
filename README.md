# MarketSphere

Multi-vendor commerce, inventory & order platform — Next.js (App Router, TypeScript, Tailwind) · Express REST API · FastAPI pricing/feeds/recommendations · PostgreSQL · PostgreSQL-backed worker. **Synthetic data and sandbox mocks only** (see [known limitations](docs/known-limitations.md)).

## Live demo
**https://marketsphere-e70ddb.eastasia.cloudapp.azure.com** · [API docs](https://marketsphere-e70ddb.eastasia.cloudapp.azure.com/api/docs/)

Single Azure VM without Docker ([deployment notes](docs/deployment/deployment.md)). Synthetic data and sandbox payments only — do not enter real personal or payment information. You can browse without an account or register a new one; the demo account passwords on the live site differ from the local one below and are not published. The site may be offline when the VM is stopped.

| Doc | |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | services, data ownership, concurrency design, trade-offs |
| [docs/final-assessment-report.md](docs/final-assessment-report.md) | **what is completed / verified / mocked / not done** per assessment |
| [docs/deployment/deployment.md](docs/deployment/deployment.md) | run locally (with/without Docker), environments, deploy, backups |
| [docs/security/security.md](docs/security/security.md), [docs/testing/testing.md](docs/testing/testing.md), [docs/incidents/incidents.md](docs/incidents/incidents.md) | security controls, test map, incident RCAs |
| API | Swagger UI `http://localhost:4410/api/docs` · [docs/api/openapi.json](docs/api/openapi.json) · [Postman collection](docs/api/marketsphere.postman_collection.json) |
| Diagrams | [ER diagram (generated from live schema)](database/diagrams/er.md) · architecture/data flow in ARCHITECTURE.md |
| Evidence | [evidence/](evidence/) (one folder per assessment: test runs, screenshots, API docs, drill output) |

## Quick start (Windows PowerShell, no Docker)
```powershell
npm install
python -m venv apps\recommendation\.venv; apps\recommendation\.venv\Scripts\pip install -r apps\recommendation\requirements-dev.txt
copy .env.example .env            # fill DATABASE_URL password + two secrets
npm run db:migrate; npm run db:seed
npm run dev:api; npm run dev:web; npm run dev:reco; npm run dev:worker     # 4 terminals
```
Open http://localhost:3000 — demo logins (password `Passw0rd!demo`): `customer@`, `seller1@`, `seller2@`, `warehouse@`, `support@`, `admin@marketsphere.test`.

Ports (chosen because 3000/4000/4100/8000 were busy on the dev machine): web 3000 · API 4410 · FastAPI 8410 · PostgreSQL 5455 (private dev cluster, `scripts/pg-local.ps1`) or 5432.

## Commands
| | |
|---|---|
| `npm test` / `npm run typecheck` | API + web tests / TypeScript |
| `npm run test:py` | Python tests (pytest) |
| `cd apps/web; npx playwright test --project=desktop --project=mobile` | E2E (needs built web: `npm run build -w @marketsphere/web`) |
| `npm run db:migrate` · `npm run db:seed` | forward-only SQL migrations (`database/migrations`) · reference + demo data |
| `npm run docs:api` · `npm run docs:er` | regenerate OpenAPI/Postman · ER diagram |
| `docker compose up --build` | Docker stack (**not verified on the dev machine**) |

## Repository layout
`apps/web` UI · `apps/api` Express (modules/ per domain, middleware/, integrations/, jobs/) · `apps/recommendation` FastAPI · `apps/worker` job runner · `packages/shared-*` types/config/validation · `database/migrations` · `docker/` · `scripts/` · `docs/` · `evidence/` · `.github/workflows`.

## Roles
Customer · Seller · Warehouse operator · Support agent · Marketplace administrator — role/permission matrix in `packages/shared-types`, enforced server-side.

Git workflow: [docs/git-workflow.md](docs/git-workflow.md) (`main` ← `develop` ← feature branches, PR template, CODEOWNERS, migration review checklist).
