"""Bulk product-feed parsing, validation and catalog normalization (CSV / JSON). Deterministic."""

from __future__ import annotations

import csv
import io
import json
import re
from collections.abc import Iterable
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from app.schemas.feeds import FeedError, FeedResult, NormalizedItem

MAX_ROWS = 20_000
MAX_BYTES = 5 * 1024 * 1024
SKU_RE = re.compile(r"^[A-Za-z0-9._-]{2,64}$")
PRICE_RE = re.compile(r"^\$?\s*\d{1,3}(,\d{3})*(\.\d{1,4})?$|^\$?\s*\d+(\.\d{1,4})?$")
ALIASES = {
    "sku": "sku",
    "id": "sku",
    "product_sku": "sku",
    "title": "title",
    "name": "title",
    "product_name": "title",
    "price": "price",
    "unit_price": "price",
    "price_usd": "price",
    "category": "category",
    "cat": "category",
    "description": "description",
    "desc": "description",
    "stock": "stock",
    "qty": "stock",
    "quantity": "stock",
    "inventory": "stock",
}


def parse_price_cents(raw: Any) -> int:
    """'$1,299.50' -> 129950. Rejects negatives, junk and >2 meaningful decimals after rounding rules."""
    if isinstance(raw, bool):
        raise ValueError("price must be a number")
    if isinstance(raw, (int, float, Decimal)):
        s = str(raw)
    else:
        s = str(raw).strip()
    if s.startswith("-") or s.startswith("("):
        raise ValueError("price must not be negative")
    if not PRICE_RE.match(s.replace(" ", "")) and not re.match(r"^\d+(\.\d+)?$", s):
        raise ValueError(f"invalid price '{s}'")
    try:
        d = Decimal(s.replace("$", "").replace(",", "").strip())
    except InvalidOperation as e:  # pragma: no cover - guarded by regex
        raise ValueError(f"invalid price '{s}'") from e
    cents = (d * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP)
    if cents > 100_000_000:
        raise ValueError("price too large")
    return int(cents)


def normalize_title(t: str) -> str:
    return re.sub(r"\s+", " ", t).strip()


def normalize_category(c: str) -> str:
    c = re.sub(r"[^a-z0-9]+", "-", c.strip().lower()).strip("-")
    return c


def _canon_row(row: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k, v in row.items():
        if k is None:
            continue
        key = ALIASES.get(re.sub(r"[\s-]+", "_", str(k).strip().lower()))
        if key and key not in out:
            out[key] = v
    return out


def _process(rows: Iterable[dict[str, Any]], current_prices: dict[str, int] | None = None) -> FeedResult:
    valid: list[NormalizedItem] = []
    errors: list[FeedError] = []
    warnings: list[str] = []
    seen: dict[str, int] = {}
    total = 0
    for idx, raw in enumerate(rows, start=1):
        total += 1
        if total > MAX_ROWS:
            errors.append(FeedError(row=idx, field="*", message=f"feed exceeds {MAX_ROWS} rows; remaining rows ignored"))
            break
        r = _canon_row(raw)
        row_errs: list[FeedError] = []
        sku = str(r.get("sku", "")).strip()
        if not SKU_RE.match(sku):
            row_errs.append(FeedError(row=idx, field="sku", message="sku must be 2-64 chars [A-Za-z0-9._-]"))
        title = normalize_title(str(r.get("title", "")))
        if not 2 <= len(title) <= 200:
            row_errs.append(FeedError(row=idx, field="title", message="title must be 2-200 characters"))
        cents = 0
        try:
            if r.get("price") in (None, ""):
                raise ValueError("price is required")
            cents = parse_price_cents(r["price"])
        except ValueError as e:
            row_errs.append(FeedError(row=idx, field="price", message=str(e)))
        stock = 0
        if r.get("stock") not in (None, ""):
            try:
                stock = int(str(r["stock"]).strip())
                if stock < 0 or stock > 1_000_000:
                    raise ValueError
            except ValueError:
                row_errs.append(FeedError(row=idx, field="stock", message="stock must be an integer 0..1000000"))
        category = normalize_category(str(r.get("category", "") or "")) or "uncategorized"
        desc = re.sub(r"\s+", " ", str(r.get("description", "") or "")).strip()[:5000]
        key = sku.upper()
        if key in seen and not any(e.field == "sku" for e in row_errs):
            row_errs.append(FeedError(row=idx, field="sku", message=f"duplicate sku (first seen on row {seen[key]})"))
        if row_errs:
            errors.extend(row_errs)
            continue
        seen[key] = idx
        if current_prices and key in current_prices and current_prices[key] > 0:
            old = current_prices[key]
            if abs(cents - old) * 2 > old:  # > 50% change
                warnings.append(f"row {idx}: price for {sku} changes by more than 50% ({old} -> {cents} cents)")
        valid.append(NormalizedItem(sku=key, title=title, price_cents=cents, category=category, description=desc, stock=stock))
    valid.sort(key=lambda i: i.sku)  # deterministic output regardless of input order
    return FeedResult(total_rows=total, valid_count=len(valid), error_count=len(errors), items=valid, errors=errors, warnings=warnings)


def process_csv(text: str, current_prices: dict[str, int] | None = None) -> FeedResult:
    if len(text.encode("utf-8", "ignore")) > MAX_BYTES:
        raise ValueError("feed too large")
    text = text.lstrip("﻿")
    sniff = text[:2048]
    delimiter = ";" if sniff.count(";") > sniff.count(",") else ("\t" if sniff.count("\t") > sniff.count(",") else ",")
    reader = csv.DictReader(io.StringIO(text), delimiter=delimiter)
    if not reader.fieldnames:
        raise ValueError("CSV has no header row")
    canon = {ALIASES.get(re.sub(r"[\s-]+", "_", (f or "").strip().lower())) for f in reader.fieldnames}
    missing = {"sku", "title", "price"} - canon
    if missing:
        raise ValueError(f"CSV is missing required column(s): {', '.join(sorted(missing))}")
    return _process((dict(r) for r in reader), current_prices)


def process_json(text: str, current_prices: dict[str, int] | None = None) -> FeedResult:
    if len(text.encode("utf-8", "ignore")) > MAX_BYTES:
        raise ValueError("feed too large")
    try:
        data = json.loads(text)
    except json.JSONDecodeError as e:
        raise ValueError(f"invalid JSON: {e.msg}") from e
    if isinstance(data, dict):
        data = data.get("items") or data.get("products")
    if not isinstance(data, list) or not all(isinstance(x, dict) for x in data):
        raise ValueError("JSON feed must be an array of objects (or {items: [...]})")
    return _process(data, current_prices)
