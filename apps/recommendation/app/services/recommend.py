"""Explainable recommendations.

NOT machine learning. This is a transparent item-item co-occurrence (cosine) heuristic over
weighted events (purchase=3, view=1) with deterministic tie-breaking and popularity fallbacks.
Every returned item carries a human-readable `reason` and the `strategy` that produced it.
"""

from __future__ import annotations

import math
import threading
from collections import defaultdict

WEIGHTS = {"view": 1, "purchase": 3}


class Store:
    def __init__(self) -> None:
        self.products: dict[str, dict] = {}
        self.events: list[tuple[str, str, str]] = []
        self._lock = threading.Lock()
        self._dirty = True
        self._user_items: dict[str, dict[str, int]] = {}
        self._popularity: dict[str, int] = {}
        self._sim: dict[str, dict[str, float]] = {}
        self._purchases: dict[str, set[str]] = {}

    # ---------- loading ----------
    def load(self, products: list[dict], events: list[dict]) -> None:
        with self._lock:
            self.products = {p["id"]: p for p in products}
            self.events = [(e["user_id"], e["product_id"], e["type"]) for e in events if e["product_id"] in self.products]
            self._dirty = True

    def sync_products(self, products: list[dict], replace: bool = False) -> int:
        with self._lock:
            if replace:
                self.products = {}
                self.events = []
            for p in products:
                self.products[p["id"]] = p
            self._dirty = True
            return len(self.products)

    def ingest(self, events: list[dict]) -> int:
        n = 0
        with self._lock:
            for e in events:
                if e["product_id"] in self.products:
                    self.events.append((e["user_id"], e["product_id"], e["type"]))
                    n += 1
            if len(self.events) > 500_000:  # bounded memory
                self.events = self.events[-500_000:]
            self._dirty = True
        return n

    # ---------- index ----------
    def _build(self) -> None:
        with self._lock:
            if not self._dirty:
                return
            ui: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
            pop: dict[str, int] = defaultdict(int)
            buys: dict[str, set[str]] = defaultdict(set)
            for u, p, t in self.events:
                if t == "purchase":
                    buys[u].add(p)
                w = WEIGHTS[t]
                ui[u][p] += w
                pop[p] += w
            users_per_item: dict[str, int] = defaultdict(int)
            cooc: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
            for items in ui.values():
                keys = sorted(items)
                for a in keys:
                    users_per_item[a] += 1
                for i, a in enumerate(keys):
                    for b in keys[i + 1 :]:
                        cooc[a][b] += 1
                        cooc[b][a] += 1
            sim: dict[str, dict[str, float]] = {}
            for a, row in cooc.items():
                sim[a] = {b: c / math.sqrt(users_per_item[a] * users_per_item[b]) for b, c in row.items()}
            self._user_items = {u: dict(v) for u, v in ui.items()}
            self._popularity = dict(pop)
            self._purchases = dict(buys)
            self._sim = sim
            self._dirty = False

    # ---------- queries ----------
    def _rank_key(self, pid: str, score: float):
        return (-round(score, 9), -self._popularity.get(pid, 0), pid)

    def _item(self, pid: str, score: float, reason: str, strategy: str) -> dict:
        p = self.products[pid]
        return {
            "product_id": pid,
            "title": p["title"],
            "category": p["category"],
            "score": round(score, 6),
            "reason": reason,
            "strategy": strategy,
        }

    def popular(self, limit: int, category: str | None = None, exclude: set[str] | None = None, strategy: str = "popular") -> list[dict]:
        self._build()
        exclude = exclude or set()
        cands = [pid for pid, p in self.products.items() if pid not in exclude and (category is None or p["category"] == category)]
        cands.sort(key=lambda pid: (-self._popularity.get(pid, 0), pid))
        label = f"Popular in {category}" if category else "Popular across the marketplace"
        return [self._item(pid, float(self._popularity.get(pid, 0)), label, strategy) for pid in cands[:limit]]

    def related(self, product_id: str, limit: int) -> list[dict] | None:
        self._build()
        if product_id not in self.products:
            return None
        src = self.products[product_id]
        scored = sorted(self._sim.get(product_id, {}).items(), key=lambda kv: self._rank_key(kv[0], kv[1]))
        out = [self._item(pid, s, f"Often viewed or bought together with '{src['title']}'", "co_occurrence") for pid, s in scored[:limit]]
        if len(out) < limit:
            have = {o["product_id"] for o in out} | {product_id}
            out += self.popular(limit - len(out), src["category"], have, "category_popular_fallback")
            for o in out:
                if o["strategy"] == "category_popular_fallback":
                    o["reason"] = f"Popular in the same category ({src['category']})"
        return out

    def recommend(self, user_id: str, limit: int, category: str | None = None) -> dict:
        self._build()
        hist = self._user_items.get(user_id)
        if not hist:
            items = self.popular(limit, category, strategy="cold_start_popular")
            for it in items:
                it["reason"] = "No history yet for this customer — showing " + (
                    "popular items in " + category if category else "the most popular items"
                )
            return {"user_id": user_id, "strategy": "cold_start_popular", "items": items}
        purchased = self._purchased(user_id)
        score: dict[str, float] = defaultdict(float)
        why: dict[str, tuple[float, str]] = {}
        for h, w in hist.items():
            for cand, s in self._sim.get(h, {}).items():
                if cand in purchased or (category and self.products[cand]["category"] != category):
                    continue
                contrib = w * s
                score[cand] += contrib
                if cand not in why or contrib > why[cand][0] or (contrib == why[cand][0] and h < why[cand][1]):
                    why[cand] = (contrib, h)
        ranked = sorted(score.items(), key=lambda kv: self._rank_key(kv[0], kv[1]))[:limit]
        items = [
            self._item(
                pid,
                s,
                f"Because you {'bought' if why[pid][1] in purchased else 'viewed'} '{self.products[why[pid][1]]['title']}'",
                "co_occurrence",
            )
            for pid, s in ranked
        ]
        strategy = "co_occurrence"
        if len(items) < limit:  # sparse history: top up with category-popular then global popular
            have = {i["product_id"] for i in items} | purchased
            fav = max(
                {self.products[p]["category"] for p in hist if p in self.products},
                key=lambda c: (sum(w for p, w in hist.items() if self.products[p]["category"] == c), c),
            )
            fill = self.popular(limit - len(items), category or fav, have, "category_popular_fallback")
            for f in fill:
                f["reason"] = f"Popular in {category or fav}, a category you browse"
            items += fill
            have |= {f["product_id"] for f in fill}
            if len(items) < limit:
                more = self.popular(limit - len(items), category, have, "popular_fallback")
                items += more
            if not ranked:
                strategy = "history_fallback_popular"
            else:
                strategy = "co_occurrence_with_fallback"
        return {"user_id": user_id, "strategy": strategy, "items": items}

    def _purchased(self, user_id: str) -> set[str]:
        return set(self._purchases.get(user_id, ()))


store = Store()
