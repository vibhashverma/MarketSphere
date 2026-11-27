# MarketSphere — Architecture

## 1. Topology
```mermaid
flowchart LR
  B[Browser<br/>customer · seller · warehouse · support · admin] -->|HTTPS| P[Caddy reverse proxy<br/>prod only]
  P --> W[Next.js web :3000]
  P -->|/api/*| A[Express API :4410<br/>modular monolith]
  W -->|REST /api/v1 + JWT| A
  A -->|SQL, transactions| D[(PostgreSQL<br/>system of record)]
  A -->|timeout 2s, fallback| R[FastAPI :8410<br/>pricing · feeds · recommendations]
  A -. optional rate-limit store .-> X[(Redis)]
  K[Worker] -->|jobs table: FOR UPDATE SKIP LOCKED| D
  K -->|purchase events, catalog sync| R
  A -->|sandbox adapters| S[payment · shipping · email · object storage MOCKS]
  S -. signed webhooks .-> A
```

## 2. Service boundaries & data ownership
| Owner | Entities |
|---|---|
| **Express API** (only writer to PostgreSQL) | users, roles/permissions, refresh tokens, sellers/profiles/applications, categories, products/variants/images, warehouses, inventory, stock_ledger, reservations, carts, discounts/redemptions, orders/items/history, payments/payment_events/webhook_events, shipments/events, returns, refunds, reviews, disputes, commissions, settlements, notifications, audit_logs, jobs |
| **FastAPI** | **no authoritative data.** Stateless pricing/commission/feed computation; in-memory *mirror* of the catalog and event stream for ranking (rebuilt from the API: hourly `reco_sync` job + purchase events) |
| **Worker** | none of its own; runs jobs through the API's service layer (shared code) |
| **Redis** | ephemeral rate-limit counters only |

Degraded modes: FastAPI/Redis down ⇒ checkout still works (checkout prices in-process; `/cart/quote`, `/recommendations`, `/products/:id/related` fall back and say so in `meta.source`).

## 3. Key decisions and trade-offs
| Decision | Why / trade-off |
|---|---|
| **`pg` + hand-written SQL migrations instead of Prisma** (brief: "ORM/query layer selected and justified") | The correctness-critical paths are explicit SQL (`UPDATE … WHERE on_hand - reserved >= q`, `FOR UPDATE`, partial unique indexes, `CHECK`s, triggers, `ON CONFLICT`). An ORM would hide or fight those. Cost: no generated types; mitigated by Zod validation at the edges and integration tests on a real DB. *(Phase-0 plan said Prisma; changed deliberately.)* |
| **PostgreSQL job queue instead of BullMQ** (brief: "BullMQ or a suitable mechanism") | Jobs are enqueued in the *same transaction* as the business write (outbox ⇒ no lost/phantom jobs), `SKIP LOCKED` gives safe multi-worker pull, failed jobs are rows with an admin retry endpoint. Redis would add a second source of truth. Cost: lower throughput than Redis (fine at this scale). |
| **Modular monolith** (Express modules) + one separate Python service | Single transactional boundary for orders/inventory/payments; Python only where the brief wants it (pricing, feeds, recommendations). |
| **Integer cents everywhere**; Python `Decimal` with `ROUND_HALF_UP` | No float drift; golden vectors shared by TS and Python tests. |
| **Access JWT (15 min) + rotating refresh with reuse detection** | Stateless request auth; revocable sessions; trade-offs in security.md. |
| **404 instead of 403 for foreign resources** | Prevents enumeration of other users' orders/products. |
| **tsx at runtime in containers** | No build step to break; slower cold start than compiled JS. |

## 4. Concurrency & idempotency design
* **Reservation**: one conditional `UPDATE inventory SET reserved = reserved + q WHERE on_hand - reserved >= q` per (variant, warehouse); 0 rows ⇒ try next warehouse ⇒ shortage ⇒ whole transaction rolls back. Variants processed in sorted order (deadlock avoidance; `withTx` also retries `40001/40P01`). `CHECK (reserved <= on_hand AND on_hand >= 0)` guarantees the invariant even against bugs.
* **Checkout idempotency**: `UNIQUE (customer_id, idempotency_key)` + per-user advisory lock; replays return the same order (`200`, `meta.replayed`).
* **Payments**: `webhook_events UNIQUE (provider, provider_event_id)` inserted *in the same transaction* as the effects (a crash rolls both back so the provider retry is processed); amount verified; payment row `FOR UPDATE`; late/mismatched payments never mark orders paid.
* **Refunds**: reserve capacity under the payment row lock → provider call with a key derived from the refund row → mark completed; failures release capacity; same key resumes the same refund (see incident 06).
* **Discounts**: advisory lock per (discount,user) + conditional UPDATE for the global cap; redemption returned on cancel/expiry/failed payment.
* **Order state machine**: `ORDER_TRANSITIONS` map + compare-and-set `transitionOrder` + `order_status_history`; invalid moves ⇒ `409 INVALID_TRANSITION`.
* **Stock ledger and audit log** are append-only (DB triggers).

## 5. State machines
Order: `pending_payment → paid → processing → partially_shipped ⇄ → shipped → delivered → completed`; `pending_payment → cancelled | expired`; `paid|processing → cancelled (restock + refund)`; `delivered|completed → return_requested → returned | delivered`.
Payment: `initiated → captured | failed`; `captured → partially_refunded → refunded`. Reservation: `active → consumed | released | expired`. Return: `requested → approved | rejected → received → refunded`. Settlement: `draft → approved → paid`. Seller: `pending → active ⇄ suspended | rejected`. Dispute: `open → seller_responded → resolved_* | closed`.

## 6. Checkout data flow
```mermaid
sequenceDiagram
  participant U as Browser
  participant A as Express API
  participant D as PostgreSQL
  participant P as Payment sandbox
  U->>A: POST /checkout (Idempotency-Key)
  A->>D: BEGIN; lock user; load cart + server prices
  A->>D: INSERT order + items; redeem discount; reserve stock (conditional UPDATE); INSERT payment
  A->>D: COMMIT
  A-->>U: 201 order (pending_payment)
  U->>A: POST /payments/:id/confirm (sandbox) / provider webhook
  A->>D: BEGIN; INSERT webhook_event (dedupe); verify amount; payment captured; order paid; consume reservation; accrue commission; enqueue jobs; COMMIT
  Note over A,D: worker: send_email, reco_events, expire stale reservations, auto_refund
```

## 7. Observability & operations
Structured JSON logs (pino / python json) with `requestId` (also returned as `X-Request-Id`), `/healthz` (liveness), `/readyz` (DB), Prometheus `/metrics` (HTTP count/latency by route template, business events, Node defaults), graceful SIGTERM in API and worker, timeouts + bounded retries only on idempotent/keyed calls, failed jobs recorded with controlled retry.
