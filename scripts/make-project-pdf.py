"""Builds docs/MarketSphere-Project-Explanation.pdf (reportlab). Numbers come from the verified runs in docs/final-assessment-report.md."""
from pathlib import Path
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import cm
from reportlab.platypus import Image, KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "MarketSphere-Project-Explanation.pdf"
SH = ROOT / "evidence" / "assessment-01-storefront"
ss = getSampleStyleSheet()
B = ParagraphStyle("B", parent=ss["BodyText"], fontSize=10, leading=14, spaceAfter=6)
H1 = ParagraphStyle("H1", parent=ss["Heading1"], fontSize=16, textColor=colors.HexColor("#1e3a8a"), spaceBefore=10)
H2 = ParagraphStyle("H2", parent=ss["Heading2"], fontSize=12, textColor=colors.HexColor("#1e40af"))
BL = ParagraphStyle("BL", parent=B, leftIndent=14, bulletIndent=4, spaceAfter=2)
CELL = ParagraphStyle("C", parent=B, fontSize=8.5, leading=11, spaceAfter=0)
CAP = ParagraphStyle("CAP", parent=B, fontSize=8, textColor=colors.grey, alignment=1)


def bullets(items):
    return [Paragraph(t, BL, bulletText="•") for t in items]


def table(rows, widths, head=True):
    data = [[Paragraph(str(c), CELL) for c in r] for r in rows]
    t = Table(data, colWidths=[w * cm for w in widths], repeatRows=1 if head else 0)
    st = [("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#cbd5e1")), ("VALIGN", (0, 0), (-1, -1), "TOP"), ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f1f5f9")])]
    if head:
        st.append(("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#dbeafe")))
    t.setStyle(TableStyle(st))
    return t


def shot(name, cap):
    p = SH / name
    if not p.exists():
        return []
    from PIL import Image as PI
    import io
    im = PI.open(p).convert("RGB")
    im = im.crop((0, 0, im.width, min(im.height, int(im.width * 0.62))))
    buf = io.BytesIO(); im.save(buf, "PNG"); buf.seek(0)
    return [KeepTogether([Image(buf, width=15 * cm, height=15 * cm * im.height / im.width), Paragraph(cap, CAP), Spacer(1, 8)])]


s = []
s += [Spacer(1, 3 * cm), Paragraph("MarketSphere", ParagraphStyle("T", parent=ss["Title"], fontSize=34, textColor=colors.HexColor("#1e3a8a"))),
      Paragraph("Multi-vendor commerce, inventory and order platform", ParagraphStyle("S", parent=ss["Heading2"], alignment=1)),
      Paragraph("Project explanation: what was built, how it works, and what is verified", ParagraphStyle("S2", parent=B, alignment=1, fontSize=12)),
      Spacer(1, 1 * cm),
      Paragraph("All data is synthetic. Payment, shipping, email and storage integrations are sandbox mocks. Nothing here is deployed publicly.", ParagraphStyle("N", parent=B, alignment=1, textColor=colors.HexColor("#92400e"))),
      PageBreak()]

s += [Paragraph("1. What MarketSphere is", H1),
      Paragraph("MarketSphere is a marketplace where independent sellers list products and customers buy them. The platform handles catalog, stock, checkout, payment, fulfillment, returns, refunds, seller commissions and payouts. "
                "Its central promise is <b>correctness under concurrency</b>: two customers cannot buy the last unit, and a duplicated payment or refund event cannot create a second order or a second refund.", B),
      Paragraph("Five roles use it:", B)]
s += bullets(["<b>Customer</b> - browse, search, cart, checkout, track orders, return items, review.",
              "<b>Seller</b> - manage own products, variants, stock, orders, discounts, disputes and settlements. Sees only own data.",
              "<b>Warehouse operator</b> - pick, pack and ship; adjust and transfer stock; view the movement ledger.",
              "<b>Support agent</b> - look up orders and customers (masked), handle disputes and refunds.",
              "<b>Administrator</b> - sellers, orders, commissions and settlements, audit log, system health, job queue."])

s += [Paragraph("2. Architecture", H1),
      Paragraph("An npm-workspaces monorepo with four runtime parts and one database.", B),
      table([["Part", "Technology", "Responsibility"],
             ["Web (apps/web)", "Next.js App Router, TypeScript, Tailwind, TanStack Query", "Storefront and the seller, warehouse, support and admin portals"],
             ["API (apps/api)", "Express, Zod, pg", "REST <font face='Courier'>/api/v1</font>: auth, RBAC, orders, inventory, payments, returns, settlements. A modular monolith: one deployable, clear module boundaries"],
             ["Worker (apps/worker)", "Node, PostgreSQL job queue", "Reservation expiry, emails, auto-refunds, recommendation sync, settlements"],
             ["Pricing and recommendations (apps/recommendation)", "FastAPI, Python Decimal", "Pricing, promotions and commission math; CSV/JSON feed normalization; explainable recommendations"],
             ["Database", "PostgreSQL", "System of record: 42 tables, 66 foreign keys, hand-written forward-only SQL migrations"]],
            [3.6, 5.2, 8.2]),
      Spacer(1, 6),
      Paragraph("Key design decisions", H2)]
s += bullets(["<b>Integer cents everywhere</b> for money; Python uses Decimal with half-up rounding. A shared golden-vector file keeps the TypeScript and Python math identical.",
              "<b>SQL migrations with the pg driver</b> instead of an ORM, so locking and constraints stay explicit.",
              "<b>PostgreSQL-backed job queue</b> (<font face='Courier'>FOR UPDATE SKIP LOCKED</font>) instead of BullMQ, so a job commits atomically with the business write. Redis is optional (rate-limit store only).",
              "<b>Uniform API envelope</b>: <font face='Courier'>{data, meta}</font> or <font face='Courier'>{error:{code,message,details,requestId}}</font>, with a request id on every response."])

s += [PageBreak(), Paragraph("3. How the hard problems are solved", H1),
      Paragraph("3.1 No overselling", H2),
      Paragraph("Checkout reserves stock with one conditional statement: <font face='Courier'>UPDATE inventory SET reserved = reserved + q WHERE on_hand - reserved >= q</font>. The check and the write are a single atomic step, so there is no read-then-write gap. "
                "Items are locked in sorted order to avoid deadlocks, the whole reservation is all-or-nothing in one transaction, and database CHECK constraints (<font face='Courier'>reserved &lt;= on_hand</font>, <font face='Courier'>on_hand &gt;= 0</font>) are the last line of defence. "
                "Unpaid reservations expire; the worker releases them, and checkout also expires stale ones lazily so a stopped worker never blocks sales.", B),
      Paragraph("3.2 Idempotency", H2)]
s += bullets(["<b>Checkout</b>: unique (customer, idempotency key) plus a per-user advisory lock; a double submit returns the same order.",
              "<b>Webhooks</b>: a unique (provider, provider event id) row is inserted in the same transaction as the effects, so a duplicate event is a no-op, even if five arrive at once. Signatures are HMAC with a timestamp.",
              "<b>Refunds</b>: the provider key is derived from the refund row id, so a retry resumes the same refund instead of paying twice. Same key with a different amount is rejected (422). <font face='Courier'>refunded_cents &lt;= amount_cents</font> is enforced by a CHECK and a row lock.",
              "<b>Stock ledger and audit log</b> are append-only, enforced by database triggers."])
s += [Paragraph("3.3 Security", H2)]
s += bullets(["scrypt password hashing; 15-minute access JWT; opaque refresh tokens hashed at rest, rotated, with reuse detection that revokes the whole family.",
              "A role-permission matrix enforced on every route; other users' resources return 404 so ids cannot be enumerated.",
              "Zod validation on every input; upload content sniffing; rate limiting; helmet and CORS."])
s += [Paragraph("3.4 Order lifecycle", H2),
      Paragraph("pending payment &rarr; paid &rarr; processing &rarr; partially shipped / shipped &rarr; delivered &rarr; completed, with cancel and return/refund branches. Transitions are explicit; illegal ones return 409. "
                "Commission is accrued when payment is captured; settlements run idempotently per period.", B),
      Paragraph("3.5 Recommendations", H2),
      Paragraph("The FastAPI service computes an explainable co-occurrence recommender over synthetic events and real purchases, with cold-start fallbacks. "
                "<b>It is a transparent heuristic, not machine learning.</b> If the service is down, the API falls back gracefully.", B)]

s += [PageBreak(), Paragraph("4. The interfaces", H1)]
for n, c in [("01-home.png", "Storefront home"), ("03-product-detail.png", "Product detail with variants"), ("07-order-paid-tracking.png", "Order tracking after sandbox payment"),
             ("10-seller-dashboard.png", "Seller dashboard"), ("17-admin-overview.png", "Administrator overview")]:
    s += shot(n, c)

s += [PageBreak(), Paragraph("5. Verification (run on the development machine)", H1),
      table([["Suite", "Result"],
             ["API: Vitest + Supertest against real PostgreSQL", "77 of 77 passed"],
             ["Python: pytest (+ ruff clean)", "58 of 58 passed"],
             ["Web unit/component tests", "13 of 13 passed"],
             ["Playwright end-to-end (desktop + mobile)", "6 of 6 passed"],
             ["Type check and production build", "clean"],
             ["Backup to restore drill", "PASS"]], [11, 6]),
      Spacer(1, 6),
      Paragraph("Capstone scenario, proven by tests", H2)]
s += bullets(["Two buyers, one unit: one order (201) and one rejection (409).",
              "Twenty buyers, five units: exactly five orders.",
              "Five concurrent identical payment webhooks: processed once.",
              "Concurrent duplicate refunds: one refund."])
s += [Paragraph("Incident simulations", H2),
      Paragraph("Six incidents are reproduced as regression tests with root-cause write-ups: overselling, stale stock when the worker is down, payment/order mismatch, slow search (missing trigram index), early shipping callback, and duplicate refund. "
                "Writing them exposed two real defects that were fixed: a shipping callback arriving before our commit was silently dropped, and a failed refund retried with the same key got stuck.", B),
      Paragraph("6. Documentation and tooling", H1)]
s += bullets(["OpenAPI (94 endpoints), Swagger UI and a Postman collection, generated from one endpoint table; a test fails if any route is undocumented.",
              "ER diagram generated from the live schema; Prometheus <font face='Courier'>/metrics</font>; structured logs with request ids.",
              "ARCHITECTURE.md, security, testing, deployment and incident documents; an evidence folder per assessment.",
              "Dockerfiles, compose files, Caddy config, GitHub Actions workflows, rollback workflow, health-gated deploy script, backup and restore scripts."])

s += [Paragraph("7. Honest status", H1),
      table([["Area", "Status"],
             ["Application, API, database, worker, FastAPI service, tests", "<b>Built and verified locally</b>"],
             ["Payments, shipping, email, object storage", "<b>Sandbox mocks</b>, labelled as such. No real provider calls"],
             ["Docker images and compose stack", "Written, <b>not built or run</b> (Docker not installed on the dev machine)"],
             ["GitHub Actions CI/CD, branch protection, PR reviews", "Written, <b>never run</b> (no GitHub remote)"],
             ["Live deployment, domain, HTTPS, CDN", "<b>Not done</b>"],
             ["Redis rate-limit path", "Implemented, <b>not exercised</b>"],
             ["Accessibility", "Semantic markup and component tests only; no automated axe audit"],
             ["Not implemented", "Password reset, email verification, MFA, multi-currency"]], [8, 9]),
      Spacer(1, 8),
      Paragraph("To finish: push to a GitHub remote and set branch protection and secrets; build the stack on a machine with Docker; provision a VM, domain and HTTPS for a live deployment.", B)]


def footer(c, d):
    c.saveState()
    c.setFont("Helvetica", 8)
    c.setFillColor(colors.grey)
    c.drawString(2 * cm, 1.2 * cm, "MarketSphere - project explanation (synthetic data, sandbox integrations)")
    c.drawRightString(A4[0] - 2 * cm, 1.2 * cm, f"Page {d.page}")
    c.restoreState()


SimpleDocTemplate(str(OUT), pagesize=A4, leftMargin=2 * cm, rightMargin=2 * cm, topMargin=2 * cm, bottomMargin=2 * cm, title="MarketSphere - Project Explanation").build(s, onFirstPage=footer, onLaterPages=footer)
print(OUT)
