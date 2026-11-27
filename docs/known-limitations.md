# Known limitations, mocks and honest status

## Mocked / sandbox (never presented as real integrations)
| Area | What it is | Real-integration gap |
|---|---|---|
| Payments | `sandboxPayments` adapter + `/payments/:id/confirm` + HMAC webhook processed by the *same* idempotent code a real provider webhook would use | No real provider API calls; provider-specific payloads/signature formats not implemented |
| Shipping | `sandboxShipping` label + signed callback endpoint | No carrier API, rates, label PDFs |
| Email | `sandboxEmail` logs a masked line; jobs/outbox are real | Not delivered anywhere |
| Object storage | Local-disk adapter behind an `ObjectStorage` interface | No S3/GCS adapter written |
| Recommendations | Transparent co-occurrence heuristic over synthetic events + real purchases fed by jobs. **Not machine learning.** | — |

## Not completed / not verifiable on the development machine
* **Docker** (Assessment 09): Dockerfiles, compose (dev + prod overlay) and Caddy config are written and YAML-parsed but **have not been built or run** — Docker is not installed here. CI builds them (workflow `docker` job; not yet run: no GitHub remote configured).
* **Redis** is optional: rate-limit store code path is implemented and typechecked but **not exercised** locally (no Redis installed); background jobs deliberately use a PostgreSQL queue instead of BullMQ (see ARCHITECTURE.md).
* **CI/CD** (Assessment 11): workflows written and YAML-validated; **no run evidence** because the repo has no GitHub remote. Local equivalents were run (typecheck, ruff, vitest, pytest, Playwright).
* **Deployment** (Assessment 14): runbook + scripts + backup/restore drill (the drill *was* executed against local PostgreSQL — see evidence). **No cloud VM, domain, HTTPS certificate or CDN exists**; do not claim a live URL.
* Branch protection / CODEOWNERS / PR review (Assessment 10): files and workflow documented; GitHub-side settings cannot be applied without a remote. CODEOWNERS contains a placeholder handle.

## Functional limitations
* Single currency (USD); tax and shipping are flat rules (`$5`, free ≥ `$50`); shipping/discount math lives in TS for checkout and in Python for `/cart/quote` — kept consistent by shared golden vectors (`docs/testing/pricing-vectors.json`), not by a single implementation.
* Commissions on already-**settled** items are not clawed back when a later return happens (accrued ones are adjusted).
* Orders ≠ multi-warehouse picking optimisation; reservation takes from the warehouse with most availability first and may split.
* No password reset, email verification, MFA, or account deletion flow.
* Access JWTs live 15 min and are not individually revocable.
* Delivered-but-never-confirmed shipments need manual follow-up (no carrier polling/reconciliation job).
* Search is `ILIKE` + trigram (no ranking, stemming, facets counts); fine for the demo scale.
* Frontend: no i18n; images are not resized/optimised; accessibility verified by semantic markup + RTL/Playwright checks, **not** by an automated axe audit or screen-reader test.
* Ports 3000/4000/4100/8000 were occupied on the dev machine, so defaults are web 3000, API 4410, FastAPI 8410, PostgreSQL (private cluster) 5455.
