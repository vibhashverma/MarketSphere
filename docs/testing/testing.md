# Testing (Assessments 12 + all)

## Commands
| Layer | Command | Tooling | Count (last local run) |
|---|---|---|---|
| API unit + integration + security + concurrency (real PostgreSQL `marketsphere_test`, schema rebuilt per run, refuses non-`_test` DBs) | `npm test -w @marketsphere/api` | Vitest, Supertest | **77 passed / 10 files** |
| Python pricing/feeds/recommendations | `npm run test:py` | pytest, FastAPI TestClient (HTTPX) | **58 passed** |
| Web unit/component | `npm test -w @marketsphere/web` | Vitest, React Testing Library | **13 passed** |
| End-to-end (real API + FastAPI + Next prod build + DB) | `cd apps/web; npx playwright test --project=desktop --project=mobile` | Playwright (Chromium) | **6 passed** |
| Type check / lint | `npm run typecheck`, `ruff check apps/recommendation` | tsc, ruff | clean |
| Benchmarks | `python apps/recommendation/benchmarks/bench.py` | — | feed 20k rows ≈ 1 s; quote ≈ 3 ms; recommend ≈ 1–4 ms |

Captured outputs live in `evidence/assessment-12-testing/` (+ per-assessment folders). Playwright HTML report: `evidence/assessment-12-testing/playwright-report/`.

## Required scenarios (Assessment 12) → tests
| Scenario | Test |
|---|---|
| Overselling / concurrent checkout | `capstone.test.ts` (2 buyers/1 unit; 20 buyers/5 units; multi-item deadlock check; double-submit with same key) |
| Abandoned carts | `capstone`: expiry releases stock; lazy expiry (`incidents`); cart stays active after a failed checkout |
| Discount abuse | `lifecycle.test.ts › discounts` (per-customer limit under concurrency, global cap with 5 users/2 redemptions, redemption returned on cancel, seller-scoped codes) |
| Duplicate webhooks | `capstone`: 5 concurrent identical events → 1 processed; different event ids, same payment → state guard; shipping duplicates/stale |
| Refunds | `capstone` (same key ×3, distinct keys racing), `lifecycle` (provider failure rollback + retry; cancel refund; return refund), `incidents` |
| Partial fulfillment | `lifecycle`: 2-of-3 shipment → `partially_shipped`, over-shipment rejected, second shipment by warehouse → `shipped` |
| Seller isolation | `security.test.ts › seller ownership` |
| Payment failures | amount mismatch, failed outcome, provider refund failure, late payment |
| Reservation expiry | `capstone`, `incidents` |
| Duplicate order requests | idempotency key tests |
| Invalid state transitions | pure state-machine test + API 409s (pack unpaid, cancel shipped, double cancel, pay→approve ordering for settlements) |
| Failure paths | provider down (recommendation/pricing fallbacks), network errors in the web client, bad JSON, oversize body |

## Strategy notes
* **No DB mocks.** Concurrency bugs only show against a real database, so API tests use PostgreSQL; time-dependent behaviour (expiry) is driven by updating `expires_at` rather than sleeping.
* Provider adapters are injectable (`ctx.providers`), letting tests simulate timeouts/failures without monkey-patching HTTP.
* Parity: `docs/testing/pricing-vectors.json` is consumed by both pytest and Vitest so the TS and Python money logic cannot diverge silently.
* Docs drift guard: `docs.test.ts` walks the live Express router and fails if any route is undocumented in the OpenAPI source (or documented but missing).
* Coverage: `vitest --coverage` runs in CI (no coverage percentage is claimed from local runs).

## Data-integrity invariant queries (also run mentally in incident docs)
```sql
-- ledger reconciles with stock movements (excluding opening balances)
SELECT variant_id, sum(qty) FILTER (WHERE movement IN ('receipt','adjustment','consume','return_restock','transfer_in','transfer_out')) FROM stock_ledger GROUP BY 1;
-- no oversold stock
SELECT * FROM inventory WHERE reserved > on_hand OR on_hand < 0;
-- paid orders have exactly one captured payment of the exact total
SELECT o.id FROM orders o LEFT JOIN payments p ON p.order_id=o.id AND p.status IN ('captured','partially_refunded','refunded')
 WHERE o.status IN ('paid','processing','shipped','delivered','completed') GROUP BY o.id HAVING count(p.id)<>1 OR max(p.amount_cents)<>max(o.total_cents);
```
