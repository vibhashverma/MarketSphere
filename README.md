# MarketSphere
Multi-vendor commerce platform (Next.js · Express · FastAPI · PostgreSQL). Synthetic data / sandbox services only.
See [ARCHITECTURE.md](ARCHITECTURE.md), [PROJECT_STATUS.md](PROJECT_STATUS.md), [docs/architecture/phase0-analysis.md](docs/architecture/phase0-analysis.md).

## Run locally without Docker (Windows PowerShell)
Prereqs: Node 22+, Python 3.11+, PostgreSQL 16+. Redis not required.
```powershell
npm install
copy .env.example .env        # edit DATABASE_URL password + secrets
# create DB/user once (as postgres superuser):
#   CREATE USER marketsphere WITH PASSWORD '...'; CREATE DATABASE marketsphere OWNER marketsphere;
npm run dev:api               # http://localhost:4410/healthz , /readyz
npm run dev:web               # http://localhost:3000
npm run dev:reco              # http://localhost:8410/healthz (creates venv on first run)
npm run dev:worker
```
## Tests
`npm test` (Node workspaces) · `cd apps/recommendation; .\.venv\Scripts\python -m pytest`

Git workflow: [docs/git-workflow.md](docs/git-workflow.md).
