# Security (Assessment 04)

## Controls → where enforced → test
| Requirement | Implementation | Proof |
|---|---|---|
| AuthN | scrypt password hashes (N=16384, constant-ish time on unknown user); 15-min HS256 access JWT; **rotating refresh tokens** (hashed at rest, family id, reuse ⇒ whole family revoked); logout / logout-all; deactivation revokes sessions | `auth.test.ts` (rotation, reuse, expiry, forged/expired JWT, logout), `security.test.ts` (deactivate) |
| RBAC | role→permission matrix in `packages/shared-types` (seeded to DB), `requirePerm` middleware on every non-public route | `security.test.ts › RBAC` |
| Resource-level authz / IDOR | Ownership checked in the service layer: sellers only touch own products/variants/inventory/orders lines; customers only own orders/cart/returns/disputes; foreign resources return **404** (no enumeration) | `security.test.ts › seller ownership`, `customer privacy` |
| Admin permissions | Admin-only routes; cannot demote/deactivate self; all admin/support actions audited (`audit_logs`, append-only trigger) | `security.test.ts` |
| Secure checkout | Server-side prices; client-supplied price/total fields are ignored (Zod strips unknown keys; prices are always read from the DB); `Idempotency-Key` required; stock reserved transactionally; discount redeemed atomically | `security.test.ts › cart is server-priced`, capstone |
| Validation | Zod on every body/query/param (UUIDs, enums, bounds); uniform 400 with details; JSON body limit 100 kb | all suites |
| Rate limits | Global 600/min; auth endpoints 30/15 min; Redis store when `REDIS_URL` set (fail-open) | `auth.test.ts › rate limits` |
| Uploads | multer memory ≤ 2 MB; **magic-byte sniffing** (JPEG/PNG/WebP only, extension/MIME ignored); random key; served with `nosniff`; path-traversal safe storage adapter | `security.test.ts › uploads` |
| Webhooks | HMAC-SHA256 over `t.rawBody`, timing-safe compare, 5-min tolerance, dedupe on `(provider,event_id)` | `security.test.ts › webhook verification`, capstone |
| Errors | No stack traces/SQL to clients; request id in every error; 500 body is generic | `security.test.ts › malformed JSON` |
| Secrets | `.env` git-ignored; `.env.example` placeholders; compose requires secrets with `${VAR:?}`; log redaction of `authorization`/`cookie`/passwords; gitleaks in CI | CI `security` job |
| Headers | helmet (CSP, HSTS, nosniff, frame-ancestors) on the API; Caddy adds HSTS in production | manual (`curl -I`) |
| Dependencies | `npm audit`, `pip-audit`, CodeQL, Trivy in CI | `.github/workflows/ci.yml` (not run locally) |

## Threat notes and accepted trade-offs
* **Token storage (web):** access token in memory, refresh token in `localStorage`. Simpler than a BFF with httpOnly cookies but exposed to XSS; mitigations: strict CSP on API, React escaping, no `dangerouslySetInnerHTML`, short access TTL, refresh rotation/reuse detection. Moving to httpOnly cookies + CSRF token is the recommended hardening.
* **Access tokens are not revocable before expiry (≤15 min)**; role changes apply on next login/refresh. Deactivation blocks refresh/login immediately.
* **Seller role claim** is carried in the JWT; seller *status* (suspended) is re-checked from the DB on every seller operation.
* **Payment confirm endpoint** (`/payments/:id/confirm`) exists only for the sandbox and returns 404 when `NODE_ENV=production`.
* **PII:** only synthetic data; audit lookups by support are logged; emails masked in sandbox email logs.
* **Not implemented:** MFA, password reset flow, CAPTCHA, malware scanning of uploads, field-level encryption (see known limitations).
