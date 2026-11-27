# Phase 0 — Analysis

## 0. Environment findings (checked 2026-11-28)
Repo empty, not a git repo. Node 22.23, npm 10.9, Python 3.13.5, Git 2.51, PostgreSQL 18.4 (psql present). **Missing: Docker, Redis.**
Consequences: Docker assets can be written but **not run/verified locally**; Redis-dependent features need fallback (see Risks).

## 1. Requirement checklist (15 assessments → deliverables)
| # | Assessment | Primary deliverable | Phase |
|---|---|---|---|
| 01 | Storefront & seller UI | Next.js customer/seller/warehouse/support/admin screens on real API + tests | 4 |
| 02 | Backend APIs | Express modules for all domains, state transitions | 3 |
| 03 | DB model | Prisma schema + SQL migrations, constraints, indexes | 2 |
| 04 | Security | RBAC, ownership, IDOR tests, rate limit, uploads, webhook sig | 2/8 |
| 05 | Python pricing/feeds | FastAPI/pure-module Decimal engine, CSV/JSON, benchmark | 6 |
| 06 | Recommendation svc | FastAPI, synthetic data, cold-start explainable fallback | 6 |
| 07 | Reservation engine | atomic reserve/expire/release, ledger, race tests | 5 |
| 08 | Integrations | mock payment/shipping/email/storage adapters, HMAC webhooks, dedupe | 7 |
| 09 | Docker | Dockerfiles, compose, healthchecks (unverified locally) + non-Docker guide | 9 |
| 10 | Git workflow | branches, PR template, CODEOWNERS, migration review checklist | 1 |
| 11 | CI/CD | GitHub Actions: lint/type/test/scan/build/staging/prod approval | 10 |
| 12 | Test suite | unit/API/integration/E2E/security/concurrency | 8 |
| 13 | API docs | OpenAPI + Swagger UI + Postman | 8/12 |
| 14 | Deployment | docs + scripts; claim only if actually deployed | 11 |
| 15 | Incidents | 6 simulations w/ RCA + regression tests | 12 |
| – | Capstone | last-unit race, duplicate payment/refund | 5/8 |
Deliverables also: ER diagram, architecture/dataflow diagrams, README, known-limitations.

## 2. Database entity list (Express/Prisma owns)
Identity: `users, roles, permissions, role_permissions, user_roles, refresh_tokens(sessions)`
Sellers: `sellers, seller_profiles, seller_applications`
Catalog: `categories, products, product_variants(skus), product_images`
Stock: `warehouses, inventory, stock_ledger, inventory_reservations`
Shopping: `carts, cart_items, discounts(promotions), discount_redemptions`
Orders: `orders, order_items, order_status_history, payments, payment_events, shipments, shipment_items, shipping_events`
After-sale: `returns, return_items, refunds, reviews, disputes`
Money: `commissions, settlements, settlement_items`
Platform: `notifications, audit_logs, webhook_events, idempotency_keys, jobs, failed_jobs, uploads`
Conventions: uuid PKs, `created_at/updated_at`, `deleted_at` on users/products/skus/sellers, money as integer cents, enum via text+CHECK.

## 3. ER diagram (core; full copy in database/diagrams/er.md)
```mermaid
erDiagram
  USERS ||--o{ USER_ROLES : has
  ROLES ||--o{ USER_ROLES : grants
  USERS ||--o{ REFRESH_TOKENS : owns
  USERS ||--o| SELLERS : "is owner of"
  SELLERS ||--|| SELLER_PROFILES : has
  SELLERS ||--o{ SELLER_APPLICATIONS : submits
  SELLERS ||--o{ PRODUCTS : lists
  CATEGORIES ||--o{ PRODUCTS : classifies
  PRODUCTS ||--o{ PRODUCT_VARIANTS : "has SKUs"
  PRODUCTS ||--o{ PRODUCT_IMAGES : has
  PRODUCT_VARIANTS ||--o{ INVENTORY : "stocked in"
  WAREHOUSES ||--o{ INVENTORY : holds
  INVENTORY ||--o{ STOCK_LEDGER : records
  PRODUCT_VARIANTS ||--o{ INVENTORY_RESERVATIONS : reserved
  USERS ||--o{ CARTS : owns
  CARTS ||--o{ CART_ITEMS : contains
  USERS ||--o{ ORDERS : places
  ORDERS ||--o{ ORDER_ITEMS : contains
  SELLERS ||--o{ ORDER_ITEMS : fulfills
  PRODUCT_VARIANTS ||--o{ ORDER_ITEMS : snapshot
  ORDERS ||--o{ PAYMENTS : paid_by
  PAYMENTS ||--o{ PAYMENT_EVENTS : receives
  PAYMENTS ||--o{ REFUNDS : refunded_by
  ORDERS ||--o{ SHIPMENTS : ships
  SHIPMENTS ||--o{ SHIPPING_EVENTS : tracks
  ORDER_ITEMS ||--o{ RETURN_ITEMS : returned
  RETURNS ||--o{ RETURN_ITEMS : includes
  RETURNS ||--o| REFUNDS : yields
  ORDER_ITEMS ||--o| COMMISSIONS : earns
  SELLERS ||--o{ SETTLEMENTS : paid
  SETTLEMENTS ||--o{ COMMISSIONS : includes
  PRODUCTS ||--o{ REVIEWS : reviewed
  ORDERS ||--o{ DISPUTES : disputed
  DISCOUNTS ||--o{ DISCOUNT_REDEMPTIONS : used
```

## 4. Role–permission matrix (C=create R=read U=update D=delete; "own"=resource ownership enforced)
| Resource | Customer | Seller | Warehouse | Support | Admin |
|---|---|---|---|---|---|
| Catalog (public read) | R | R | R | R | R |
| Own products/SKUs | – | CRUD own | R | R | CRUD |
| Seller application | C own | R/U own | – | R | approve/reject/suspend |
| Inventory/ledger | – | R own, adjust own | R, adjust, move | R | R, adjust |
| Cart/checkout | CRUD own | – | – | – | – |
| Orders | R own | R own items, fulfill | R, pick/pack/ship | R (lookup, audited) | R all |
| Payments/refunds | R own | R own | – | request/issue refund ≤ limit | all |
| Returns | C/R own | R/approve own items | receive | R/U | R/U |
| Reviews | C (verified buyer), U own | R, reply | – | moderate | moderate |
| Discounts | apply | CRUD own-scope | – | – | CRUD global |
| Disputes | C/R own | R/respond own | – | R/U/resolve | all |
| Commissions/settlements | – | R own | – | – | CRUD/approve |
| Users/roles | R/U own profile | own | – | R (limited) | CRUD |
| Audit logs/reports/health | – | own report | – | R (own actions) | R all |

## 5. API route plan (`/api/v1`)
- auth: `POST register|login|refresh|logout|logout-all`, `GET me`
- sellers: `POST /sellers/applications`, `GET/PATCH /sellers/me`, `GET /admin/seller-applications`, `POST …/{id}/approve|reject`, `POST /admin/sellers/{id}/suspend`
- catalog: `GET /products` (q, category, price, seller, sort, page), `GET /products/{id}`, seller `POST/PATCH/DELETE /seller/products`, `…/variants`, `POST /seller/products/{id}/images` (upload), `GET /categories`
- inventory: `GET /inventory`, `POST /inventory/adjustments`, `POST /inventory/transfers`, `GET /inventory/ledger`, `GET /warehouses`
- cart: `GET/DELETE /cart`, `POST /cart/items`, `PATCH|DELETE /cart/items/{id}`, `POST /cart/discount`
- checkout: `POST /checkout` (Idempotency-Key; reserves stock, creates order pending_payment, payment intent)
- orders: `GET /orders`, `GET /orders/{id}`, `POST /orders/{id}/cancel`, seller/warehouse: `POST /orders/{id}/items/{id}/pack|ship`, `GET /seller/orders`
- payments: `POST /payments/{id}/confirm` (sandbox), `POST /webhooks/payment` (HMAC)
- shipping: `POST /shipments`, `POST /webhooks/shipping`, `GET /orders/{id}/tracking`
- returns/refunds: `POST /returns`, `POST /returns/{id}/approve|reject|receive`, `POST /refunds` (Idempotency-Key)
- reviews: `POST/GET /products/{id}/reviews`
- discounts: `/discounts` CRUD, `/discounts/validate`
- commissions/settlements: `GET /seller/settlements`, `POST /admin/settlements/run|{id}/approve|{id}/pay`
- disputes, notifications, audit-logs (`GET /admin/audit-logs`), reports (`/admin/reports/*`), `/healthz /readyz /metrics`, `/docs` (Swagger)
- FastAPI: `POST /pricing/quote`, `POST /pricing/commission`, `POST /feeds/validate|import` (CSV/JSON), `GET /recommendations/{customerId}`, `GET /products/{id}/related`, `GET /popular`, `GET /categories/{id}/discover`, `/healthz`

## 6. Workflows
Checkout: cart → validate prices/stock → (FastAPI quote) → TX{create order+items, reserve stock, ledger, payment initiated} → pay (sandbox) → webhook (dedupe) → TX{payment captured, order paid, reservation consumed, stock on_hand−, commission rows} → email job.
Failure/expiry: reservation TTL 15m → worker expires → order `expired`, stock released.
Fulfillment: per-seller items → pack → shipment → shipping webhook → delivered.
Return: request → approve → receive → refund (idempotent) → restock ledger.
Settlement: periodic job aggregates delivered, non-returned commissions past hold window → draft → admin approve → paid.

## 7. Security plan
Argon2id/bcrypt; JWT 15m + rotating refresh w/ reuse detection; helmet, CORS allowlist; Zod validation on every route; rate limits (auth strict, global); RBAC middleware + `assertOwnership` in services (404 instead of 403 for foreign resources to avoid enumeration); upload: MIME sniff + size + extension allowlist, random names, outside web root; HMAC-SHA256 + timestamp tolerance on webhooks; no secrets in repo; log redaction; audit log for admin/support actions; `npm audit`/`pip-audit`/CodeQL in CI.

## 8. Testing plan
API: Vitest + Supertest against a dedicated test PG database (real DB, no DB mocks). Concurrency: `Promise.all` N parallel reserves on stock=1. Python: pytest + HTTPX TestClient, Decimal property cases. Web: Vitest + RTL; Playwright E2E (browse→checkout→track). Security suite: IDOR, expired/invalid token, webhook signature. CI runs all.

## 9. Local setup without Docker (Windows PowerShell)
PG 18 present → `createdb marketsphere`; `npm i`; `copy .env.example .env`; `npx prisma migrate deploy`; `npm run seed`; processes: `npm run dev:api` (4410), `dev:web` (3000), `uvicorn` in venv (8410), `dev:worker`. No Redis needed (in-memory fallback; Memurai optional).

## 10. Docker plan
Services: web, api, recommendation, worker, postgres, redis; two networks (`edge`: web+api exposed, `internal`: db/redis/reco/worker), named volumes, healthchecks, non-root users, multi-stage builds, `depends_on: condition: service_healthy`. **Not runnable on this machine (no Docker)** → will be marked "written, unverified" until run in CI/another host.

## 11. Deployment plan
Single VM (e.g. small cloud VM) + Caddy reverse proxy (auto HTTPS) + Docker Compose prod overlay; DB not published; nightly `pg_dump` + restore drill; Cloudflare/Caddy asset caching; uptime check + `/metrics`. Staging/prod separate env files and compose projects. Requires user's cloud account/domain — will not claim done until verified.

## 12. Risks
| Risk | Mitigation |
|---|---|
| No Docker locally | Write assets; verify in GitHub Actions; label unverified |
| No Redis locally | PG job queue; in-memory rate limit fallback |
| Huge scope (15 assessments) | vertical slices; status files; prioritize correctness-critical core (inventory/payments) before UI polish |
| Deployment needs user's account/domain/GitHub repo | defer to Phase 11, ask then |
| Race/idempotency bugs | DB constraints + real-DB concurrency tests |
| BullMQ expectation | documented trade-off, adapter seam |
| Float money errors | integer cents / Decimal only |

## 13. Roadmap
P1 init monorepo → P2 schema+auth → P3 backend modules → P5 inventory/order engine (pulled early, it's the capstone) → P6 Python → P7 integrations → P4 frontend → P8 tests/security → P9–P11 infra/CI/deploy → P12 evidence → P13 review.
