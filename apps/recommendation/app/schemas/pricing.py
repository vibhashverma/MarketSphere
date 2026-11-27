from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class QuoteLine(Strict):
    sku: str = Field(min_length=1, max_length=64)
    seller_id: str = Field(min_length=1, max_length=64)
    unit_price_cents: int = Field(ge=0, le=100_000_000)
    quantity: int = Field(ge=1, le=999)


class Promotion(Strict):
    code: str = Field(min_length=1, max_length=40)
    kind: Literal["percent", "fixed", "bulk"]
    value: int = Field(ge=1, le=100_000_000)
    seller_id: Optional[str] = None
    min_subtotal_cents: int = Field(default=0, ge=0)
    min_quantity: int = Field(default=1, ge=1)
    starts_at: Optional[datetime] = None
    ends_at: Optional[datetime] = None

    @model_validator(mode="after")
    def _check(self) -> "Promotion":
        if self.kind in ("percent", "bulk") and self.value > 100:
            raise ValueError("percent value must be <= 100")
        return self


class QuoteRequest(Strict):
    lines: list[QuoteLine] = Field(max_length=500)
    promotions: list[Promotion] = Field(default_factory=list, max_length=200)
    promo_code: Optional[str] = Field(default=None, max_length=40)
    now: Optional[datetime] = None  # injectable clock => deterministic tests


class LineResult(Strict):
    sku: str
    seller_id: str
    gross_cents: int
    discount_cents: int
    net_cents: int


class QuoteResponse(Strict):
    subtotal_cents: int
    discount_cents: int
    shipping_cents: int
    total_cents: int
    applied_promotion: Optional[str]
    lines: list[LineResult]
    explanations: list[str]


class CommissionInputLine(Strict):
    sku: str
    seller_id: str
    gross_cents: int = Field(ge=0)
    discount_cents: int = Field(default=0, ge=0)
    category: Optional[str] = None


class CommissionRequest(Strict):
    lines: list[CommissionInputLine] = Field(max_length=2000)
    default_bps: int = Field(default=1000, ge=0, le=5000)
    rate_bps: dict[str, int] = Field(default_factory=dict)
    category_overrides_bps: dict[str, int] = Field(default_factory=dict)
    basis: Literal["gross", "net"] = "gross"

    @model_validator(mode="after")
    def _rates(self) -> "CommissionRequest":
        for v in [*self.rate_bps.values(), *self.category_overrides_bps.values()]:
            if not 0 <= v <= 5000:
                raise ValueError("commission rates must be within 0..5000 bps")
        return self


class CommissionLine(Strict):
    sku: str
    seller_id: str
    basis_cents: int
    rate_bps: int
    commission_cents: int
    seller_net_cents: int


class CommissionResponse(Strict):
    lines: list[CommissionLine]
    commission_by_seller: dict[str, int]
    total_commission_cents: int
