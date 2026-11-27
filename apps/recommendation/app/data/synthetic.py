"""Deterministic synthetic catalog + browsing/purchase events (no real customer data)."""

from __future__ import annotations

import random

CATEGORIES = ["electronics", "home", "fashion", "books", "sports"]


def generate(seed: int = 42, n_products: int = 40, n_users: int = 60):
    rng = random.Random(seed)
    products = []
    for i in range(1, n_products + 1):
        cat = CATEGORIES[(i - 1) % len(CATEGORIES)]
        products.append({"id": f"p{i:03d}", "title": f"{cat.title()} Item {i}", "category": cat, "seller_id": f"s{(i % 4) + 1}"})
    by_cat: dict[str, list[dict]] = {}
    for p in products:
        by_cat.setdefault(p["category"], []).append(p)
    events = []
    for u in range(1, n_users + 1):
        fav = rng.choice(CATEGORIES)
        second = rng.choice(CATEGORIES)
        for _ in range(rng.randint(5, 25)):
            cat = fav if rng.random() < 0.7 else second
            prod = rng.choice(by_cat[cat])
            kind = "purchase" if rng.random() < 0.2 else "view"
            events.append({"user_id": f"u{u:03d}", "product_id": prod["id"], "type": kind})
    return products, events
