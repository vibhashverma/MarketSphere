import { Router } from "express";
import jwt from "jsonwebtoken";
import type { Ctx } from "../../context.js";
import { h, parse, uuidParam } from "../../lib/http.js";
import { z } from "zod";
import { authenticate, requirePerm } from "../../middleware/auth.js";
import { cartView } from "../cart/routes.js";
import { logger } from "../../logger.js";
import { badRequest } from "../../errors.js";

interface RecoItem { product_id: string; reason: string; strategy: string; score: number }

/** Optional auth: identifies the caller when a valid token is present, otherwise anonymous (cold start). */
function optionalUserId(secret: string, header: string | undefined): string | null {
  if (!header?.startsWith("Bearer ")) return null;
  try {
    return String((jwt.verify(header.slice(7), secret, { algorithms: ["HS256"] }) as jwt.JwtPayload).sub);
  } catch {
    return null;
  }
}

export async function syncCatalogToReco(ctx: Ctx): Promise<number> {
  const { rows } = await ctx.db.query(
    `SELECT p.id, p.title, COALESCE(c.slug,'uncategorized') AS category, p.seller_id
       FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.status='active' AND p.deleted_at IS NULL`,
  );
  const out = await ctx.providers.reco.post<{ products: number }>("/v1/catalog/sync", { replace: true, products: rows.map((r) => ({ id: r.id, title: r.title, category: r.category, seller_id: r.seller_id })) });
  return out.products;
}

export function discoveryRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env, providers } = ctx;

  /** Hydrate recommendation ids with live catalog data; drop anything no longer purchasable. */
  async function hydrate(items: RecoItem[]) {
    if (!items.length) return [];
    const { rows } = await db.query(
      `SELECT p.id, p.title, p.rating_avg, sp.store_name,
              (SELECT min(v.price_cents) FROM product_variants v WHERE v.product_id=p.id AND v.is_active AND v.deleted_at IS NULL) AS min_price,
              (SELECT '/api/v1/media/' || pi.storage_key FROM product_images pi WHERE pi.product_id=p.id ORDER BY pi.position LIMIT 1) AS image_url
         FROM products p JOIN sellers s ON s.id=p.seller_id AND s.status='active' JOIN seller_profiles sp ON sp.seller_id=s.id
        WHERE p.id = ANY($1::uuid[]) AND p.status='active' AND p.deleted_at IS NULL`,
      [items.map((i) => i.product_id).filter((id) => /^[0-9a-f-]{36}$/i.test(id))],
    );
    const byId = new Map(rows.map((x) => [x.id, x]));
    return items.flatMap((i) => (byId.has(i.product_id) ? [{ ...byId.get(i.product_id), reason: i.reason, strategy: i.strategy }] : []));
  }

  /** Local, honest fallback when the recommendation service is unavailable. */
  async function localPopular(limit: number, excludeId?: string, categoryOf?: string) {
    const { rows } = await db.query(
      `SELECT p.id, p.title, p.rating_avg, sp.store_name,
              (SELECT min(v.price_cents) FROM product_variants v WHERE v.product_id=p.id AND v.is_active AND v.deleted_at IS NULL) AS min_price,
              (SELECT '/api/v1/media/' || pi.storage_key FROM product_images pi WHERE pi.product_id=p.id ORDER BY pi.position LIMIT 1) AS image_url
         FROM products p JOIN sellers s ON s.id=p.seller_id AND s.status='active' JOIN seller_profiles sp ON sp.seller_id=s.id
        WHERE p.status='active' AND p.deleted_at IS NULL AND ($1::uuid IS NULL OR p.id <> $1)
          AND ($2::uuid IS NULL OR p.category_id = (SELECT category_id FROM products WHERE id=$2))
        ORDER BY p.rating_count DESC, p.rating_avg DESC, p.created_at DESC LIMIT $3`,
      [excludeId ?? null, categoryOf ?? null, limit],
    );
    return rows.map((x) => ({ ...x, reason: "Top-rated items (recommendation service unavailable)", strategy: "local_fallback" }));
  }

  r.get("/recommendations", h(async (req, res) => {
    const limit = parse(z.coerce.number().int().min(1).max(24).default(8), req.query.limit);
    const uid = optionalUserId(env.JWT_ACCESS_SECRET, req.header("authorization")) ?? "anonymous";
    try {
      const out = await providers.reco.get<{ strategy: string; items: RecoItem[] }>(`/v1/recommendations/${encodeURIComponent(uid)}?limit=${limit}`);
      const data = await hydrate(out.items);
      if (data.length) return res.json({ data, meta: { source: "recommendation-service", strategy: out.strategy } });
    } catch (e) {
      logger.warn({ err: String(e) }, "recommendation service unavailable; using fallback");
    }
    res.json({ data: await localPopular(limit), meta: { source: "local-fallback", strategy: "local_fallback" } });
  }));

  r.get("/products/:id/related", h(async (req, res) => {
    const id = uuidParam(req, "id");
    try {
      const out = await providers.reco.get<{ items: RecoItem[] }>(`/v1/products/${id}/related?limit=8`);
      const data = await hydrate(out.items);
      if (data.length) return res.json({ data, meta: { source: "recommendation-service" } });
    } catch (e) {
      logger.warn({ err: String(e) }, "related lookup failed; using fallback");
    }
    res.json({ data: await localPopular(8, id, id), meta: { source: "local-fallback" } });
  }));

  /** Quote via the Python pricing engine; falls back to the in-process calculator so checkout never depends on FastAPI. */
  r.get("/cart/quote", authenticate(env.JWT_ACCESS_SECRET), requirePerm("cart:use"), h(async (req, res) => {
    const view = await cartView(db, req.user!.id);
    const promos = (await db.query(
      "SELECT code, kind, value, seller_id, min_subtotal_cents FROM discounts WHERE is_active AND ($1::text IS NULL OR upper(code)=upper($1))",
      [view.discountCode],
    )).rows.filter(() => !!view.discountCode);
    try {
      const q = await providers.reco.post("/v1/pricing/quote", {
        lines: view.items.map((i) => ({ sku: i.sku, seller_id: i.seller_id, unit_price_cents: i.price_cents, quantity: i.quantity })),
        promotions: promos.map((p) => ({ code: p.code, kind: p.kind, value: p.value, seller_id: p.seller_id, min_subtotal_cents: Number(p.min_subtotal_cents) })),
        promo_code: view.discountCode ?? undefined,
      });
      return res.json({ data: q, meta: { source: "pricing-service" } });
    } catch (e) {
      logger.warn({ err: String(e) }, "pricing service unavailable; local calculator");
      const { shippingFor } = await import("../../lib/money.js");
      const ship = view.items.length ? shippingFor(view.subtotalCents - view.discountCents) : 0;
      return res.json({
        data: { subtotal_cents: view.subtotalCents, discount_cents: view.discountCents, shipping_cents: ship, total_cents: view.subtotalCents - view.discountCents + ship },
        meta: { source: "local-fallback" },
      });
    }
  }));

  r.post("/admin/recommendations/sync", authenticate(env.JWT_ACCESS_SECRET), requirePerm("jobs:manage"), h(async (_req, res) => {
    try {
      res.json({ data: { products: await syncCatalogToReco(ctx) } });
    } catch {
      throw badRequest("Recommendation service is unreachable");
    }
  }));
  return r;
}
