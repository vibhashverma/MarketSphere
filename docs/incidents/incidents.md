# Incident simulations (Assessment 15)

All six scenarios are **reproduced by automated tests** in [apps/api/tests/incidents.test.ts](../../apps/api/tests/incidents.test.ts) (run: `npm test -w @marketsphere/api -- incidents`; captured output: [evidence/assessment-15-incidents/test-run-incidents.txt](../../evidence/assessment-15-incidents/test-run-incidents.txt)). The capstone race is in [capstone.test.ts](../../apps/api/tests/capstone.test.ts).

Method for every incident: **reproduce → inspect logs/data → root cause → fix → regression test → prevention**.
Honesty note: "reproduce" for 01 uses a throw-away table that deliberately lacks the production safeguards (the legacy pattern); for 04 it drops the index inside a rolled-back transaction. Incidents 03, 05, 06 were found by writing the failure test first; 05 and 06 revealed **real defects in the first implementation**, which were fixed (see "Root cause").

---
## 01 — Overselling (two buyers, last unit)
| | |
|---|---|
| **Scenario** | Two customers check out the last unit at the same moment. Support sees an order for stock that does not exist. |
| **Reproduce** | Test "REPRODUCE": three concurrent `SELECT on_hand` → sleep → `UPDATE on_hand - 1` on an unconstrained table: all three succeed, `on_hand = -2`. |
| **Expected** | Exactly one reservation succeeds; the rest receive `409 OUT_OF_STOCK`; stock never negative. |
| **Inspect** | `stock_ledger` (`movement='reserve'`, one row per winner), `inventory` (`on_hand`,`reserved`), `inventory_reservations`, API log line per request (`requestId`), `orders` without matching reservations. |
| **Root cause** | Check-then-act: availability was read, then written later; nothing made the two steps atomic and nothing in the schema forbade negative stock. |
| **Fix** | `UPDATE inventory SET reserved = reserved + q WHERE on_hand - reserved >= q` (atomic per row); all-or-nothing in one transaction; sorted lock order; DB `CHECK (reserved <= on_hand AND on_hand >= 0)` as last line of defence. See [engine.ts](../../apps/api/src/modules/inventory/engine.ts). |
| **Regression** | `INCIDENT 01 FIX`, `CAPSTONE: two customers…`, `20 concurrent buyers, 5 units`, multi-item opposite-order test. |
| **Prevention** | Constraints make the bug unrepresentable; ledger is append-only (trigger) so every movement is auditable; reconciliation query `sum(ledger) vs on_hand` in docs/testing. |
| **Incident report** | *Impact:* oversold orders require manual cancellation. *Detection:* negative/mismatched stock, customer complaints. *Resolution:* atomic reservation + constraints. *Follow-up:* none open. |

## 02 — Stale stock (expiry worker down)
| | |
|---|---|
| **Scenario** | Product shows "out of stock" for hours although the holding checkout was abandoned. |
| **Reproduce** | Buyer A reserves the last unit and never pays; reservation time passes; the worker is not running; buyer B tries to check out → `OUT_OF_STOCK`. |
| **Expected** | Expired holds never block sales, with or without the worker. |
| **Inspect** | `inventory_reservations WHERE status='active' AND expires_at < now()`, `orders.status='pending_payment'` older than TTL, worker log `maintenance`, `jobs` table, `/admin/system/health`. |
| **Root cause** | Release depended solely on the background worker (single point of failure). |
| **Fix** | Lazy expiry: checkout first calls `expireStaleReservations` in the same transaction; the worker remains the primary path (and also releases discounts, marks payment failed). |
| **Regression** | `INCIDENT 02`: second buyer succeeds with no worker tick; ledger shows `reserve → release → reserve`. |
| **Prevention** | Alert on `count(expired-but-active) > 0` for > 5 min; worker heartbeat; `failed_jobs` panel in Admin → System. |
| **Report** | *Impact:* lost sales while worker down. *Fix:* defence in depth. |

## 03 — Payment / order mismatch
| | |
|---|---|
| **Scenario** | Provider reports success for a different amount, or after the order expired/was cancelled. |
| **Reproduce** | Webhook with `amountCents = total-1`; then a "correct" event for the now-failed payment; late success for an expired order. |
| **Expected** | Order is never `paid` without a captured payment of the exact total; late money is refunded automatically. |
| **Inspect** | `webhook_events` (`status`, `error`: "amount mismatch"), `payments.status`, `payment_events`, audit `payment.amount_mismatch` / `payment.late_capture`, `jobs` type `auto_refund`. |
| **Root cause (class)** | Trusting the event instead of comparing it with the stored intent; no handling for out-of-lifecycle events. |
| **Fix** | Amount verified inside the same transaction that would mark paid; mismatch → payment `failed` + audit; late success → captured + `auto_refund` job (idempotent). |
| **Regression** | `INCIDENT 03` (+ invariant query "every paid order has exactly one captured payment of the exact total"), lifecycle test "late payment … refunded automatically". |
| **Prevention** | Invariant query can run as a nightly check/alert; HMAC + timestamp on webhooks; unique `(provider, provider_event_id)`. |

## 04 — Slow search
| | |
|---|---|
| **Scenario** | `/products?q=` slows linearly with catalog size. |
| **Reproduce** | 30k products; `title ILIKE '%x%' OR description ILIKE '%x%'`; with the pre-fix schema (description index dropped in a rolled-back tx) the plan is a `Seq Scan on products`. |
| **Expected** | Plan can use trigram indexes for both predicates (`BitmapOr`). |
| **Inspect** | `EXPLAIN (ANALYZE)`, `pg_stat_statements`/slow-query log, `http_request_duration_seconds{route="/api/v1/products"}` in `/metrics`. |
| **Root cause** | Only `title` had a `pg_trgm` GIN index; an `OR` needs an index for *each* branch. |
| **Fix** | Migration [002_search_description_index.sql](../../database/migrations/002_search_description_index.sql). |
| **Regression** | `INCIDENT 04` asserts both `Bitmap Index Scan on products_*_trgm` and absence of `Seq Scan` (with `enable_seqscan=off` to prove an index plan exists), and that the dropped-index schema falls back to Seq Scan. |
| **Prevention / trade-off** | Index writes are slower (bulk inserts of 100k rows hit the 15 s statement timeout in our scratch experiment) — acceptable for a read-heavy catalog; bulk feeds should import in batches. Planner may still choose a seq scan for tiny tables; that is correct behaviour. No speed-up claim is made beyond the plan assertions. |

## 05 — Failed / early shipping callback
| | |
|---|---|
| **Scenario** | Carrier callback "delivered" arrives before our own commit of the shipment (or while we were down). |
| **Reproduce** | Signed callback for an unknown tracking number, then create the shipment, then the carrier retries the same event id. |
| **Expected** | The event is applied exactly once, eventually. |
| **Root cause (real defect found while writing the test)** | The first implementation recorded unknown-shipment events as `ignored` — **consuming the dedupe slot**, so the carrier's retry was dropped as a duplicate and the order never reached `delivered`. |
| **Fix** | Unknown shipment → transaction rolls back and the endpoint returns `409 SHIPMENT_NOT_FOUND_YET`; the dedupe row is not stored; retry succeeds. Out-of-order (stale) statuses are recorded but never move a shipment backwards. |
| **Inspect** | `webhook_events` (provider `sandbox-ship`), `shipping_events`, `shipments.status`, API 409s with `requestId`. |
| **Regression** | `INCIDENT 05` (both tests) + lifecycle test for duplicate and stale events. |
| **Prevention** | Carrier retry policy documented; unmatched events count exposed via `http_requests_total{status="409"}`; delivered-not-confirmed reconciliation is listed under known limitations. |

## 06 — Duplicate refund
| | |
|---|---|
| **Scenario** | Provider processes a refund but the response times out; the agent clicks again. |
| **Reproduce** | Provider stub records idempotency keys, throws 3× after "processing" the refund, then succeeds. |
| **Expected** | Money leaves once. |
| **Root cause (real defect found while writing the test)** | After a failed attempt the refund row was `failed`; a retry with the *same* Idempotency-Key just replayed the failed row (stuck), and a retry with a *new* key would refund twice at the provider. |
| **Fix** | Retry with the same key **resumes the same refund row**; the provider key is derived from the row id (`refund:<id>`) so every provider call for one logical refund carries the identical key; capacity (`refunded_cents`) is released on failure and re-reserved on resume; same key + different amount → `422 IDEMPOTENCY_KEY_REUSED`; `refunded_cents <= amount_cents` enforced by `CHECK` and the payment row lock. |
| **Inspect** | `refunds` (status transitions, unique `(payment_id, idempotency_key)`), `payments.refunded_cents`, audit `refund.completed`, provider dashboard (sandbox: stub log). |
| **Regression** | `INCIDENT 06` (+ capstone: concurrent same-key and distinct-key refunds; concurrent cancel). |
| **Prevention** | UI keeps one key per form instance; unique indexes `(payment_id, idempotency_key)` and one refund per return. |
