"""Regenerates sample input/output files:  python samples/gen_samples.py  (from apps/recommendation)."""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.schemas.pricing import CommissionRequest, QuoteRequest  # noqa: E402
from app.services import feeds, pricing  # noqa: E402
from app.services.recommend import store  # noqa: E402
from app.data.synthetic import generate  # noqa: E402

here = Path(__file__).parent
res = feeds.process_csv((here / "feed.csv").read_text())
(here / "feed-output.json").write_text(res.model_dump_json(indent=2))

quote_in = {
    "now": "2026-06-01T00:00:00Z",
    "lines": [
        {"sku": "LAMP-001", "seller_id": "s1", "unit_price_cents": 3499, "quantity": 2},
        {"sku": "MUG-002", "seller_id": "s2", "unit_price_cents": 1250, "quantity": 4},
    ],
    "promotions": [
        {"code": "TEN", "kind": "percent", "value": 10},
        {"code": "S2BULK", "kind": "bulk", "value": 20, "seller_id": "s2", "min_quantity": 3},
        {"code": "FIVEOFF", "kind": "fixed", "value": 500},
    ],
}
(here / "quote-input.json").write_text(json.dumps(quote_in, indent=2))
(here / "quote-output.json").write_text(pricing.quote(QuoteRequest(**quote_in)).model_dump_json(indent=2))

comm_in = {
    "lines": [
        {"sku": "LAMP-001", "seller_id": "s1", "gross_cents": 6998},
        {"sku": "MUG-002", "seller_id": "s2", "gross_cents": 5000, "category": "books"},
    ],
    "default_bps": 1000,
    "rate_bps": {"s1": 1500},
    "category_overrides_bps": {"books": 500},
}
(here / "commission-input.json").write_text(json.dumps(comm_in, indent=2))
(here / "commission-output.json").write_text(pricing.commission(CommissionRequest(**comm_in)).model_dump_json(indent=2))

products, events = generate(seed=42)
store.load(products, events)
(here / "recommendations-user-with-history.json").write_text(json.dumps(store.recommend("u001", 5), indent=2))
(here / "recommendations-cold-start.json").write_text(json.dumps(store.recommend("brand-new-visitor", 5), indent=2))
print("samples written")
