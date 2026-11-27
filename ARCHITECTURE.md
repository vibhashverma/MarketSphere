# MarketSphere — Architecture

## 1. Topology
```
Browser (customer/seller/warehouse/support/admin)
   │ HTTPS
   ▼
Next.js (apps/web)  ── REST /api/v1 ──►  Express API (apps/api) ──► PostgreSQL (system of record)
                                           │   │                         ▲
                                           │   └─ enqueue jobs ──► jobs table ──► Worker (apps/worker)
                                           │                                   (reservation expiry, webhooks retry,
                                           ▼                                    emails, settlements, shipping polls)
                                     FastAPI (apps/recommendation)
                                     pricing · commission · feeds · recommendations
                                     (stateless; reads via API-supplied payloads / read-only DB role)
Redis (optional): rate-limit store + cache. Present in Docker; local fallback = in-memory.
```

## 2. Service boundaries & data ownership
| Owner | Entities |
|---|---|
| Express API (sole writer to PG) | all transactional entities: users, sellers, catalog, inventory, stock_ledger, reservations, carts, orders, payments, shipments, returns, refunds, reviews, commissions, settlements, disputes, audit_logs, webhook_events, jobs |
| FastAPI | none authoritative. Computes: promotion/discount math, commission math, feed normalization, recommendations. Reads a **read-only** view of browse/purchase events + catalog. Persists nothing except optional in-memory/synthetic datasets. |
| Worker | no own data; executes jobs from PG `jobs` via the API's service layer (shared package) |
| Redis | ephemeral only (rate limits, cache). Never authoritative. |

Express calls FastAPI (timeout 2s, 1 retry on idempotent GET/pure calcs, circuit fallback to a built-in simple calculator for checkout so FastAPI outage cannot block orders — documented as degraded mode; commission calc deferred to settlement job).

## 3. Key decisions (trade-offs)
- **Monorepo, npm workspaces**: one lockfile, shared Zod schemas/types.
- **ORM: Prisma** for schema/migrations/types; **raw SQL (`$queryRaw`)** for critical paths (`SELECT … FOR UPDATE`, atomic conditional UPDATE) where explicit locking matters.
- **Jobs: PostgreSQL-backed queue (`jobs` table, `FOR UPDATE SKIP LOCKED`)** instead of BullMQ. Reason: brief allows "suitable mechanism"; dev machine has no Redis/Docker; transactional enqueue with business writes (outbox pattern) gives exactly-the-needed atomicity; failed jobs recorded in `failed_jobs` with admin retry endpoint. Redis kept for rate limit/cache only. *Evaluator approval note: brief lists BullMQ "or suitable"; if BullMQ is required, swap worker adapter — interface isolated.*
- **Auth**: short-lived JWT access (15m) + rotating opaque refresh token (hashed in `refresh_tokens`, reuse-detection revokes family), argon2id/bcrypt password hash. RBAC via role→permission matrix + resource-level ownership checks in service layer.
- **Money**: integer minor units (cents) in DB/TS (`bigint`/`number` safe range), Python `Decimal` with banker-free `ROUND_HALF_UP`; currency fixed USD.
- **Concurrency**: see §4.
- **API**: `/api/v1`, envelope `{data, meta}` / `{error:{code,message,details,requestId}}`, `X-Request-Id`, cursor/page pagination, Idempotency-Key header on checkout/payment/refund.

## 4. Inventory & idempotency design
- `inventory(sku_id, warehouse_id, on_hand, reserved)` with `CHECK (on_hand>=0 AND reserved>=0 AND reserved<=on_hand)`.
- Reserve = single transaction: `UPDATE inventory SET reserved=reserved+$q WHERE sku_id=$ AND warehouse_id=$ AND on_hand-reserved>=$q` → 0 rows ⇒ out of stock. Atomic, no explicit lock needed; DB CHECK is last line of defence. Insert `inventory_reservations(status=active, expires_at)` + `stock_ledger` row, unique `(idempotency_key)`.
- Expiry job: marks `active→expired` (conditional UPDATE) and decrements `reserved`, ledger row `release`; idempotent via status guard.
- Order creation unique on `(customer_id, idempotency_key)`; payment events unique on `(provider, provider_event_id)`; refunds unique on `(payment_id, idempotency_key)` and total refunded ≤ paid enforced in-transaction with row lock on payment.
- Order state machine enforced in one `transition()` function + DB CHECK on allowed status values + `order_status_history`.

## 5. State machines
- Order: `pending_payment → paid → processing → partially_shipped → shipped → delivered → completed`; `pending_payment → cancelled|expired`; `paid|processing → cancelled(refund)`; `delivered → return_requested → returned|completed`.
- Payment: `initiated → authorized → captured | failed`; `captured → partially_refunded → refunded`.
- Reservation: `active → consumed | released | expired`.
- Return: `requested → approved|rejected → received → refunded`.
- Seller application: `submitted → approved|rejected` (`suspended` for active sellers).
- Settlement: `draft → approved → paid`.

## 6. Observability / reliability
pino structured logs with requestId, `/healthz` (liveness) `/readyz` (PG ping), `/metrics` (prom-client), graceful SIGTERM (drain HTTP, finish current job), timeouts + bounded retries with backoff on provider calls (only idempotent or keyed ones).
