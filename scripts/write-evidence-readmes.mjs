// Writes the per-assessment evidence checklists. Only items whose artifact exists are ticked; gaps are stated explicitly.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../evidence");
const T = (ok, text) => `- [${ok ? "x" : " "}] ${text}`;
const A = {
  "assessment-01-storefront": ["Assessment 01 — Storefront & seller/admin UI", [
    [1, "Screenshots of storefront, search, product, cart, checkout, order tracking, account (01–09 *.png)"],
    [1, "Seller dashboard/products/inventory/orders/settlements/editor (10–15), support (16), admin (17–21)"],
    [1, "Playwright E2E: `../assessment-12-testing/test-run-e2e.txt` (6 journeys incl. validation failure, authorization, mobile viewport)"],
    [1, "Component tests: `../assessment-12-testing/test-run-web-unit.txt` (13)"],
    [0, "Short screen recording (not recorded)"], [0, "Automated axe/screen-reader accessibility audit (not run)"]]],
  "assessment-02-backend-apis": ["Assessment 02 — Commerce backend APIs", [
    [1, "`test-run-lifecycle-catalog.txt` (pay→pack→partial ship→deliver→review→return→refund→settle, discounts, catalog, discovery)"],
    [1, "OpenAPI/Postman in `../assessment-13-api-documentation/`"], [1, "State machines in ARCHITECTURE.md §5"]]],
  "assessment-03-database": ["Assessment 03 — Database model", [
    [1, "`er-diagram.md` generated from the live schema (42 tables, 66 FKs)"], [1, "Migrations: `database/migrations/001_init.sql`, `002_*.sql`"],
    [1, "Constraint/invariant tests: `../assessment-07-inventory-reservation/`, `../assessment-15-incidents/`"], [1, "Restore drill: `../assessment-14-deployment/restore-drill-output.txt`"]]],
  "assessment-04-security": ["Assessment 04 — Marketplace security", [
    [1, "`test-run-security.txt` (IDOR, privacy, RBAC, uploads, webhook signatures, token rotation/reuse, rate limit)"],
    [1, "Screenshots: `01-audit-log.png`, `02-customer-denied-admin-area.png`"], [1, "docs/security/security.md"], [0, "Penetration test / third-party scan results (CI-only, not run)"]]],
  "assessment-05-python-pricing-feeds": ["Assessment 05 — Python pricing & feed engine", [
    [1, "`pytest-all.txt` (58 passed)"], [1, "`benchmark.txt` (20k-row feed, quote, determinism check)"], [1, "Shared golden vectors `docs/testing/pricing-vectors.json` (TS parity test)"], [1, "Sample data: `apps/recommendation/samples/`"]]],
  "assessment-06-recommendation-service": ["Assessment 06 — FastAPI recommendation service", [
    [1, "`pytest-all.txt`, `benchmark.txt`"], [1, "Cold-start fallback with explanations (tests in `test_recommend.py`)"], [1, "Integration + degraded fallback tests: `../assessment-02-backend-apis/test-run-lifecycle-catalog.txt` (discovery.test.ts)"], [0, "Real-traffic evaluation of recommendation quality (synthetic data only; heuristic, not ML)"]]],
  "assessment-07-inventory-reservation": ["Assessment 07 — Inventory reservation engine", [
    [1, "`test-run-capstone.txt` (concurrent checkout, expiry, idempotent movements)"], [1, "Warehouse screenshots 01–03"], [1, "Code: `apps/api/src/modules/inventory/engine.ts`"]]],
  "assessment-08-integrations": ["Assessment 08 — Third-party integrations (ALL SANDBOX MOCKS)", [
    [1, "Webhook signature/dedupe/out-of-order tests: `../assessment-04-security/test-run-security.txt`, `../capstone/`"], [1, "Provider adapters with timeout/retry: `apps/api/src/integrations/`"],
    [0, "Real payment/shipping/email/storage provider calls — NOT implemented; mocks are labelled in code, UI footer and docs"]]],
  "assessment-09-docker": ["Assessment 09 — Docker environment", [
    [1, "Dockerfiles (`docker/`), `docker-compose.yml`, `docker-compose.prod.yml`, Caddyfile — YAML parsed locally"], [1, "`worker-boot.log` (worker run outside Docker)"],
    [0, "`docker compose up` output — **Docker is not installed on the dev machine; images NOT built or run**"]]],
  "assessment-10-git-reviews": ["Assessment 10 — Git collaboration", [
    [1, "`git-log.txt` (history incl. feature-branch merge commits)"], [1, "`.github/pull_request_template.md`, `CODEOWNERS` (placeholder handle), docs/git-workflow.md"],
    [0, "Protected-branch settings / real PR reviews (no GitHub remote)"]]],
  "assessment-11-cicd": ["Assessment 11 — CI/CD", [
    [1, "Workflows: `.github/workflows/ci.yml`, `rollback.yml`, `dependabot.yml` (YAML parsed)"], [1, "Local equivalents run: typecheck, ruff, vitest, pytest, Playwright (see assessment-12)"],
    [0, "GitHub Actions run history / registry publish / staging+production deployments — **never executed (no remote)**"]]],
  "assessment-12-testing": ["Assessment 12 — Commerce test suite", [
    [1, "`test-run-api-all.txt` (77), `test-run-web-unit.txt` (13), `test-run-e2e.txt` (6), Python (`../assessment-05-…/pytest-all.txt`, 58)"], [1, "`playwright-report/` HTML report"], [1, "Scenario→test map: docs/testing/testing.md"], [0, "Coverage percentage report (configured for CI; not claimed locally)"]]],
  "assessment-13-api-documentation": ["Assessment 13 — API documentation", [
    [1, "`openapi.json` (82 paths), `marketsphere.postman_collection.json` (94 requests)"], [1, "`01-swagger-ui.png`"], [1, "Drift test: `test-run-docs-drift.txt` (docs ⇄ live router)"]]],
  "assessment-14-deployment": ["Assessment 14 — Deployment", [
    [1, "Runbook: docs/deployment/deployment.md; scripts: `scripts/deploy.sh`, `backup.sh`, `restore-drill.ps1`"], [1, "`restore-drill-output.txt` — backup→restore validation PASSED locally"],
    [0, "Live URL, HTTPS certificate, DNS, CDN, private-DB network proof, monitoring dashboards — **NOT deployed**"]]],
  "assessment-15-incidents": ["Assessment 15 — Incident simulation", [
    [1, "`test-run-incidents.txt` (6 scenarios reproduced + regression)"], [1, "RCA/reports: docs/incidents/incidents.md"], [1, "Two real defects found and fixed (shipping callback dedupe, resumable refunds)"]]],
  capstone: ["Capstone — last unit + duplicate payment/refund events", [
    [1, "`test-run-capstone-and-incidents.txt`: 2 buyers/1 unit → one 201 + one 409; 20 buyers/5 units → exactly 5; 5 concurrent identical webhooks → 1 processed; concurrent duplicate refunds → 1"], [1, "RCA/fix narrative: docs/incidents/incidents.md (01, 06)"]]],
};
for (const [dir, [title, items]] of Object.entries(A)) {
  const body = `# ${title}\n\nEvidence checklist (ticked ⇒ the file/artifact exists in this folder or the referenced path).\n\n${items.map(([ok, t]) => T(ok, t)).join("\n")}\n`;
  fs.writeFileSync(path.join(root, dir, "README.md"), body);
}
console.log("evidence READMEs written:", Object.keys(A).length);
