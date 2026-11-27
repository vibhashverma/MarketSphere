"""Deterministic pricing, promotion and commission engine.

All money in/out is integer cents. Percentages are applied with Decimal and rounded
ROUND_HALF_UP, so results never depend on binary floating point.
Rules (documented, deterministic):
  * Only ONE promotion applies per quote: the one giving the largest discount; ties -> lexicographically smallest code.
  * Seller-scoped promotions only discount that seller's lines.
  * Discount is allocated to lines proportionally with the largest-remainder method, so line discounts
    always sum exactly to the total discount.
  * Shipping: flat fee unless discounted subtotal >= free-shipping threshold.
  * Commission default basis is GROSS line value (pre-discount: platform-funded promos), matching the Express API.
"""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal

from app.schemas.pricing import (
    CommissionLine,
    CommissionRequest,
    CommissionResponse,
    LineResult,
    Promotion,
    QuoteLine,
    QuoteRequest,
    QuoteResponse,
)

SHIPPING_FLAT_CENTS = 500
FREE_SHIPPING_THRESHOLD_CENTS = 5000


def round_half_up(x: Decimal) -> int:
    return int(x.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def percent_of(cents: int, pct: int) -> int:
    return round_half_up(Decimal(cents) * Decimal(pct) / Decimal(100))


def bps_of(cents: int, bps: int) -> int:
    return round_half_up(Decimal(cents) * Decimal(bps) / Decimal(10000))


def _active(p: Promotion, now: datetime) -> bool:
    if p.starts_at and p.starts_at > now:
        return False
    if p.ends_at and p.ends_at < now:
        return False
    return True


def allocate(total: int, weights: list[int]) -> list[int]:
    """Largest-remainder allocation: result sums to `total` exactly and is deterministic."""
    wsum = sum(weights)
    if total <= 0 or wsum <= 0:
        return [0] * len(weights)
    base = [total * w // wsum for w in weights]
    rem = total - sum(base)
    # remainders as exact integers; ties broken by index for determinism
    order = sorted(range(len(weights)), key=lambda i: (-(total * weights[i] % wsum), i))
    for i in order[:rem]:
        base[i] += 1
    return base


def evaluate_promotion(p: Promotion, lines: list[QuoteLine]) -> tuple[int, list[int]]:
    """Returns (discount_cents, per-line eligible mask weights). Discount is 0 when not applicable."""
    elig = [(ln.unit_price_cents * ln.quantity) if (p.seller_id is None or ln.seller_id == p.seller_id) else 0 for ln in lines]
    base = sum(elig)
    if base == 0 or base < p.min_subtotal_cents:
        return 0, elig
    if p.kind == "percent":
        d = percent_of(base, p.value)
    elif p.kind == "fixed":
        d = p.value
    else:  # bulk: percent off lines with quantity >= min_quantity
        d = sum(percent_of(e, p.value) for ln, e in zip(lines, elig, strict=True) if e and ln.quantity >= p.min_quantity)
        elig = [e if (e and ln.quantity >= p.min_quantity) else 0 for ln, e in zip(lines, elig, strict=True)]
    return min(d, base), elig


def quote(req: QuoteRequest) -> QuoteResponse:
    now = req.now or datetime.now(UTC)
    subtotal = sum(ln.unit_price_cents * ln.quantity for ln in req.lines)

    best: tuple[int, str, Promotion, list[int]] | None = None
    rejected: list[str] = []
    for p in sorted(req.promotions, key=lambda x: x.code):
        if req.promo_code is not None and p.code.upper() != req.promo_code.upper():
            continue
        if not _active(p, now):
            rejected.append(f"{p.code}: not active")
            continue
        d, elig = evaluate_promotion(p, req.lines)
        if d == 0:
            rejected.append(f"{p.code}: not applicable")
            continue
        if best is None or d > best[0]:  # sorted by code => first of equal discounts wins
            best = (d, p.code, p, elig)

    discount = best[0] if best else 0
    line_disc = allocate(discount, best[3]) if best else [0] * len(req.lines)

    shipping = 0 if (subtotal - discount) >= FREE_SHIPPING_THRESHOLD_CENTS else SHIPPING_FLAT_CENTS
    if not req.lines:
        shipping = 0
    results = [
        LineResult(
            sku=ln.sku,
            seller_id=ln.seller_id,
            gross_cents=ln.unit_price_cents * ln.quantity,
            discount_cents=d,
            net_cents=ln.unit_price_cents * ln.quantity - d,
        )
        for ln, d in zip(req.lines, line_disc, strict=True)
    ]
    return QuoteResponse(
        subtotal_cents=subtotal,
        discount_cents=discount,
        shipping_cents=shipping,
        total_cents=subtotal - discount + shipping,
        applied_promotion=best[1] if best else None,
        lines=results,
        explanations=([f"applied {best[1]} ({best[2].kind} {best[2].value})"] if best else ["no promotion applied"]) + rejected,
    )


def commission(req: CommissionRequest) -> CommissionResponse:
    out: list[CommissionLine] = []
    per_seller: dict[str, int] = {}
    for ln in req.lines:
        basis = ln.gross_cents if req.basis == "gross" else ln.gross_cents - ln.discount_cents
        rate = (
            req.category_overrides_bps.get(ln.category, req.rate_bps.get(ln.seller_id, req.default_bps))
            if ln.category
            else req.rate_bps.get(ln.seller_id, req.default_bps)
        )
        c = bps_of(max(basis, 0), rate)
        out.append(
            CommissionLine(
                sku=ln.sku, seller_id=ln.seller_id, basis_cents=basis, rate_bps=rate, commission_cents=c, seller_net_cents=basis - c
            )
        )
        per_seller[ln.seller_id] = per_seller.get(ln.seller_id, 0) + c
    return CommissionResponse(
        lines=out, commission_by_seller=dict(sorted(per_seller.items())), total_commission_cents=sum(per_seller.values())
    )
