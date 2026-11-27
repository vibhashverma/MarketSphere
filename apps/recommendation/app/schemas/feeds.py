from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class NormalizedItem(BaseModel):
    sku: str
    title: str
    price_cents: int
    category: str
    description: str
    stock: int


class FeedError(BaseModel):
    row: int
    field: str
    message: str


class FeedResult(BaseModel):
    total_rows: int
    valid_count: int
    error_count: int
    items: list[NormalizedItem]
    errors: list[FeedError]
    warnings: list[str]


class FeedRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    format: Literal["csv", "json"]
    content: str = Field(min_length=1, max_length=6_000_000)
    current_prices_cents: Optional[dict[str, int]] = None
