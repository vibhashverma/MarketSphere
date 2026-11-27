from __future__ import annotations

import hmac
import logging
import os
import time
import uuid
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Path, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.data.synthetic import generate
from app.schemas.feeds import FeedRequest, FeedResult
from app.schemas.pricing import CommissionRequest, CommissionResponse, QuoteRequest, QuoteResponse
from app.services import feeds, pricing
from app.services.recommend import store

log = logging.getLogger("marketsphere.reco")
logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format='{"ts":"%(asctime)s","level":"%(levelname)s","msg":"%(message)s"}')

ID = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{1,64}$")]

app = FastAPI(
    title="MarketSphere Pricing, Feeds & Recommendations",
    version="0.2.0",
    description="Internal service. Pricing/commission/feeds are deterministic; recommendations are a co-occurrence heuristic (no ML).",
)


def _load_synthetic() -> None:
    products, events = generate(seed=int(os.getenv("SYNTHETIC_SEED", "42")))
    store.load(products, events)


_load_synthetic()


def require_key(x_internal_key: Annotated[str | None, Header()] = None) -> None:
    """Service-to-service auth. Enabled when INTERNAL_API_KEY is set (always set it outside local dev)."""
    expected = os.getenv("INTERNAL_API_KEY")
    if expected and not hmac.compare_digest(x_internal_key or "", expected):
        raise HTTPException(status_code=401, detail="invalid internal key")


def err(request: Request, status: int, code: str, message: str, details=None) -> JSONResponse:
    body: dict = {"error": {"code": code, "message": message, "requestId": getattr(request.state, "request_id", "-")}}
    if details:
        body["error"]["details"] = details
    return JSONResponse(status_code=status, content=body)


@app.middleware("http")
async def request_context(request: Request, call_next):
    rid = (request.headers.get("x-request-id") or str(uuid.uuid4()))[:64]
    request.state.request_id = rid
    t0 = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:  # never leak internals
        log.exception("unhandled error rid=%s", rid)
        return err(request, 500, "INTERNAL", "Internal server error")
    response.headers["X-Request-Id"] = rid
    log.info("%s %s %s %.1fms rid=%s", request.method, request.url.path, response.status_code, (time.perf_counter() - t0) * 1000, rid)
    return response


@app.exception_handler(RequestValidationError)
async def on_validation(request: Request, exc: RequestValidationError):
    details = [{"path": ".".join(str(p) for p in e["loc"][1:]), "message": e["msg"]} for e in exc.errors()]
    return err(request, 422, "VALIDATION_ERROR", "Request validation failed", details)


@app.exception_handler(StarletteHTTPException)
async def on_http(request: Request, exc: StarletteHTTPException):
    code = {401: "UNAUTHORIZED", 404: "NOT_FOUND", 413: "PAYLOAD_TOO_LARGE"}.get(exc.status_code, "ERROR")
    return err(request, exc.status_code, code, str(exc.detail))


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok", "service": "recommendation"}


@app.get("/readyz")
def readyz() -> dict:
    return {"status": "ok", "service": "recommendation", "products": len(store.products), "events": len(store.events)}


# ---------------- pricing ----------------
@app.post("/v1/pricing/quote", response_model=QuoteResponse, dependencies=[Depends(require_key)])
def pricing_quote(req: QuoteRequest) -> QuoteResponse:
    return pricing.quote(req)


@app.post("/v1/pricing/commission", response_model=CommissionResponse, dependencies=[Depends(require_key)])
def pricing_commission(req: CommissionRequest) -> CommissionResponse:
    return pricing.commission(req)


# ---------------- feeds ----------------
@app.post("/v1/feeds/process", response_model=FeedResult, dependencies=[Depends(require_key)])
def feeds_process(req: FeedRequest, request: Request):
    prices = {k.upper(): v for k, v in (req.current_prices_cents or {}).items()}
    try:
        return feeds.process_csv(req.content, prices) if req.format == "csv" else feeds.process_json(req.content, prices)
    except ValueError as e:
        return err(request, 400, "INVALID_FEED", str(e))


# ---------------- recommendations ----------------
class EventIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    product_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    type: Literal["view", "purchase"]


class EventsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    events: list[EventIn] = Field(min_length=1, max_length=1000)


class ProductIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    title: str = Field(min_length=1, max_length=200)
    category: str = Field(min_length=1, max_length=80)
    seller_id: str = Field(min_length=1, max_length=64)


class CatalogSync(BaseModel):
    model_config = ConfigDict(extra="forbid")
    products: list[ProductIn] = Field(max_length=50_000)
    replace: bool = False


@app.post("/v1/catalog/sync", dependencies=[Depends(require_key)])
def catalog_sync(body: CatalogSync):
    """Mirror of the authoritative catalog (owned by the Express API). Read-only copy used for ranking."""
    return {"products": store.sync_products([p.model_dump() for p in body.products], body.replace)}


@app.get("/v1/recommendations/{user_id}", dependencies=[Depends(require_key)])
def recommendations(user_id: ID, limit: int = Query(10, ge=1, le=50), category: str | None = Query(None, pattern=r"^[a-z0-9-]{1,50}$")):
    return store.recommend(user_id, limit, category)


@app.get("/v1/products/{product_id}/related", dependencies=[Depends(require_key)])
def related(product_id: ID, request: Request, limit: int = Query(10, ge=1, le=50)):
    items = store.related(product_id, limit)
    if items is None:
        return err(request, 404, "NOT_FOUND", "Unknown product")
    return {"product_id": product_id, "items": items}


@app.get("/v1/popular", dependencies=[Depends(require_key)])
def popular(limit: int = Query(10, ge=1, le=50), category: str | None = Query(None, pattern=r"^[a-z0-9-]{1,50}$")):
    return {"items": store.popular(limit, category)}


@app.get("/v1/categories/{category}/discover", dependencies=[Depends(require_key)])
def discover(category: Annotated[str, Path(pattern=r"^[a-z0-9-]{1,50}$")], request: Request, limit: int = Query(10, ge=1, le=50)):
    if not any(p["category"] == category for p in store.products.values()):
        return err(request, 404, "NOT_FOUND", "Unknown category")
    return {"category": category, "items": store.popular(limit, category)}


@app.post("/v1/events", status_code=202, dependencies=[Depends(require_key)])
def ingest(body: EventsIn):
    return {"accepted": store.ingest([e.model_dump() for e in body.events])}
