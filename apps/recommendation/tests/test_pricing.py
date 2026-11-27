import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from app.schemas.pricing import CommissionRequest, QuoteRequest
from app.services import pricing

VECTORS = json.loads((Path(__file__).resolve().parents[3] / "docs" / "testing" / "pricing-vectors.json").read_text())
NOW = datetime(2026, 6, 1, tzinfo=UTC)


def q(**kw):
    kw.setdefault("now", NOW)
    return pricing.quote(QuoteRequest(**kw))


def line(sku="A", seller="s1", price=1000, qty=1):
    return {"sku": sku, "seller_id": seller, "unit_price_cents": price, "quantity": qty}


def test_basic_percent_and_shipping():
    r = q(lines=[line(price=3000, qty=1)], promotions=[{"code": "TEN", "kind": "percent", "value": 10}])
    assert (r.subtotal_cents, r.discount_cents, r.shipping_cents, r.total_cents) == (3000, 300, 500, 3200)
    assert r.applied_promotion == "TEN"


def test_free_shipping_threshold_uses_discounted_subtotal():
    r = q(lines=[line(price=5000)], promotions=[{"code": "TEN", "kind": "percent", "value": 10}])
    assert r.shipping_cents == 500  # 4500 < 5000
    assert q(lines=[line(price=5000)]).shipping_cents == 0


def test_rounding_is_half_up_not_bankers():
    # 10% of 1005 = 100.5 -> 101 (banker's would give 100)
    r = q(lines=[line(price=1005)], promotions=[{"code": "T", "kind": "percent", "value": 10}])
    assert r.discount_cents == 101


def test_best_single_promotion_wins_and_ties_break_by_code():
    promos = [
        {"code": "B", "kind": "fixed", "value": 200},
        {"code": "A", "kind": "fixed", "value": 200},
        {"code": "C", "kind": "percent", "value": 5},  # 50 on 1000
    ]
    r = q(lines=[line(price=1000)], promotions=promos)
    assert r.applied_promotion == "A"
    assert r.discount_cents == 200


def test_fixed_discount_never_exceeds_eligible_amount():
    r = q(lines=[line(price=300)], promotions=[{"code": "BIG", "kind": "fixed", "value": 5000}])
    assert r.discount_cents == 300 and r.total_cents == 500  # only shipping remains


def test_seller_scoped_and_min_subtotal_and_dates():
    lines = [line("A", "s1", 2000), line("B", "s2", 2000)]
    r = q(lines=lines, promotions=[{"code": "S1", "kind": "percent", "value": 50, "seller_id": "s1"}])
    assert r.discount_cents == 1000
    assert [ln.discount_cents for ln in r.lines] == [1000, 0]
    assert (
        q(lines=lines, promotions=[{"code": "MIN", "kind": "percent", "value": 10, "min_subtotal_cents": 9999}]).applied_promotion is None
    )
    expired = {"code": "OLD", "kind": "percent", "value": 10, "ends_at": (NOW - timedelta(days=1)).isoformat()}
    future = {"code": "NEW", "kind": "percent", "value": 10, "starts_at": (NOW + timedelta(days=1)).isoformat()}
    r = q(lines=lines, promotions=[expired, future])
    assert r.applied_promotion is None
    assert any("OLD: not active" in e for e in r.explanations)


def test_bulk_promotion_only_applies_to_qualifying_lines():
    r = q(
        lines=[line("A", price=1000, qty=5), line("B", price=1000, qty=1)],
        promotions=[{"code": "BULK", "kind": "bulk", "value": 20, "min_quantity": 3}],
    )
    assert r.discount_cents == 1000
    assert [ln.discount_cents for ln in r.lines] == [1000, 0]


def test_allocation_sums_exactly_and_is_deterministic():
    lines = [line(f"S{i}", "s1", 333, 1) for i in range(7)]
    promos = [{"code": "X", "kind": "fixed", "value": 100}]
    a = q(lines=lines, promotions=promos)
    b = q(lines=lines, promotions=promos)
    assert a == b
    assert sum(ln.discount_cents for ln in a.lines) == a.discount_cents == 100
    assert all(ln.net_cents == ln.gross_cents - ln.discount_cents for ln in a.lines)


@pytest.mark.parametrize("v", VECTORS["quote"], ids=lambda v: v["name"])
def test_golden_vectors_shared_with_typescript(v):
    r = q(**v["input"])
    for k, expected in v["expect"].items():
        assert getattr(r, k) == expected


@pytest.mark.parametrize("v", VECTORS["bps"], ids=lambda v: f"{v['cents']}@{v['bps']}")
def test_bps_vectors(v):
    assert pricing.bps_of(v["cents"], v["bps"]) == v["expect"]


def test_commission_default_override_and_basis():
    lines = [
        {"sku": "A", "seller_id": "s1", "gross_cents": 10000, "discount_cents": 1000},
        {"sku": "B", "seller_id": "s2", "gross_cents": 999, "category": "books"},
    ]
    r = pricing.commission(CommissionRequest(lines=lines, default_bps=1000, rate_bps={"s1": 1500}, category_overrides_bps={"books": 500}))
    assert [ln.commission_cents for ln in r.lines] == [1500, 50]  # gross basis; 999*5% = 49.95 -> 50
    assert r.total_commission_cents == 1550
    net = pricing.commission(CommissionRequest(lines=lines[:1], basis="net", rate_bps={"s1": 1500}))
    assert net.lines[0].commission_cents == 1350 and net.lines[0].seller_net_cents == 7650


def test_commission_by_seller_sums_match_lines():
    lines = [{"sku": f"K{i}", "seller_id": "s1", "gross_cents": 333} for i in range(10)]
    r = pricing.commission(CommissionRequest(lines=lines, default_bps=1000))
    assert r.total_commission_cents == sum(ln.commission_cents for ln in r.lines) == 330  # 10 * round(33.3)


def test_http_validation_and_auth(client, monkeypatch):
    body = {"lines": [line(price=1000)], "promotions": [], "now": NOW.isoformat()}
    assert client.post("/v1/pricing/quote", json=body).status_code == 200
    bad = client.post("/v1/pricing/quote", json={"lines": [line(price=-1)]})
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "VALIDATION_ERROR"
    assert client.post("/v1/pricing/quote", json={"lines": [line(qty=0)]}).status_code == 422
    assert client.post("/v1/pricing/quote", json={"lines": [], "evil": 1}).status_code == 422  # extra fields forbidden
    pct = client.post("/v1/pricing/quote", json={"lines": [line()], "promotions": [{"code": "X", "kind": "percent", "value": 150}]})
    assert pct.status_code == 422
    monkeypatch.setenv("INTERNAL_API_KEY", "k-secret")
    assert client.post("/v1/pricing/quote", json=body).status_code == 401
    assert client.post("/v1/pricing/quote", json=body, headers={"X-Internal-Key": "wrong"}).status_code == 401
    assert client.post("/v1/pricing/quote", json=body, headers={"X-Internal-Key": "k-secret"}).status_code == 200
    assert client.get("/healthz").status_code == 200  # health stays open
