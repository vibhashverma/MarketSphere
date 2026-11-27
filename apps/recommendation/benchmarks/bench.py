"""Small correctness + performance benchmark. Run: python benchmarks/bench.py  (from apps/recommendation)."""

import statistics
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.data.synthetic import generate  # noqa: E402
from app.schemas.pricing import QuoteRequest  # noqa: E402
from app.services import feeds, pricing  # noqa: E402
from app.services.recommend import Store  # noqa: E402


def timed(fn, n=1):
    ts = []
    for _ in range(n):
        t = time.perf_counter()
        out = fn()
        ts.append(time.perf_counter() - t)
    return out, statistics.median(ts)


def main() -> None:
    rows = "\n".join(f"SKU-{i:06d},Product number {i},{(i % 9000) / 100 + 1:.2f},cat{i % 20},{i % 50},desc" for i in range(20_000))
    csv_text = "sku,title,price,category,stock,description\n" + rows
    res, t = timed(lambda: feeds.process_csv(csv_text), 3)
    assert res.valid_count == 20_000 and res.error_count == 0
    print(
        f"feed: 20,000 rows normalized in {t * 1000:.0f} ms ({20_000 / t:,.0f} rows/s); deterministic={res == feeds.process_csv(csv_text)}"
    )

    lines = [{"sku": f"S{i}", "seller_id": f"s{i % 5}", "unit_price_cents": 100 + i, "quantity": 1 + i % 3} for i in range(200)]
    promos = [{"code": f"P{i}", "kind": "percent", "value": 1 + i % 30} for i in range(50)]
    req = QuoteRequest(lines=lines, promotions=promos)
    out, t = timed(lambda: pricing.quote(req), 200)
    assert sum(ln.discount_cents for ln in out.lines) == out.discount_cents
    print(f"quote: 200 lines x 50 promos in {t * 1000:.2f} ms; line discounts sum exactly to total")

    products, events = generate(seed=1, n_products=2000, n_users=3000)
    s = Store()
    s.load(products, events)
    _, build = timed(s._build)
    s._dirty = True
    _, build = timed(s._build)
    _, rec = timed(lambda: s.recommend("u0100", 10), 50)
    print(f"recs: index of {len(events):,} events / 2,000 products built in {build * 1000:.0f} ms; recommend() median {rec * 1000:.2f} ms")


if __name__ == "__main__":
    main()
