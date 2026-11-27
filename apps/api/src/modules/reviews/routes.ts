import { Router } from "express";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx, type Tx } from "../../db.js";
import { notFound, unprocessable } from "../../errors.js";
import { h, list, paging, parse, uuidParam } from "../../lib/http.js";
import { audit } from "../../lib/audit.js";
import { authenticate, requirePerm } from "../../middleware/auth.js";

const reviewSchema = z.object({ orderItemId: z.string().uuid(), rating: z.number().int().min(1).max(5), body: z.string().trim().max(2000).default("") });

async function recomputeRating(tx: Tx, productId: string) {
  await tx.query(
    "UPDATE products SET rating_avg=COALESCE((SELECT round(avg(rating)::numeric,2) FROM reviews WHERE product_id=$1 AND status='published'),0), rating_count=(SELECT count(*) FROM reviews WHERE product_id=$1 AND status='published') WHERE id=$1",
    [productId],
  );
}

export function reviewRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;
  const authn = authenticate(env.JWT_ACCESS_SECRET);

  r.get("/products/:id/reviews", h(async (req, res) => {
    const id = uuidParam(req, "id");
    const pg = paging(req.query);
    const total = (await db.query("SELECT count(*)::int n FROM reviews WHERE product_id=$1 AND status='published'", [id])).rows[0].n;
    const rows = (await db.query(
      "SELECT r.id,r.rating,r.body,r.created_at,split_part(u.full_name,' ',1) AS author FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.product_id=$1 AND r.status='published' ORDER BY r.created_at DESC LIMIT $2 OFFSET $3",
      [id, pg.limit, pg.offset],
    )).rows;
    res.json(list(rows, total, pg));
  }));

  /** Verified-buyer reviews only: the order item must be the caller's and delivered. */
  r.post("/products/:id/reviews", authn, requirePerm("reviews:create"), h(async (req, res) => {
    const productId = uuidParam(req, "id");
    const b = parse(reviewSchema, req.body);
    const row = await withTx(db, async (tx) => {
      const it = (await tx.query(
        "SELECT oi.id, oi.fulfillment_status, o.customer_id, v.product_id FROM order_items oi JOIN orders o ON o.id=oi.order_id JOIN product_variants v ON v.id=oi.variant_id WHERE oi.id=$1",
        [b.orderItemId],
      )).rows[0];
      if (!it || it.customer_id !== req.user!.id || it.product_id !== productId) throw notFound("Order item not found");
      if (it.fulfillment_status !== "delivered") throw unprocessable("NOT_DELIVERED", "You can review a product after it has been delivered");
      const ins = await tx.query("INSERT INTO reviews(product_id,user_id,order_item_id,rating,body) VALUES ($1,$2,$3,$4,$5) RETURNING id,rating,body", [productId, req.user!.id, b.orderItemId, b.rating, b.body]);
      await recomputeRating(tx, productId);
      return ins.rows[0];
    });
    res.status(201).json({ data: row });
  }));

  r.post("/admin/reviews/:id/hide", authn, requirePerm("reviews:moderate"), h(async (req, res) => {
    const id = uuidParam(req, "id");
    await withTx(db, async (tx) => {
      const rv = (await tx.query("UPDATE reviews SET status='hidden' WHERE id=$1 RETURNING product_id", [id])).rows[0];
      if (!rv) throw notFound("Review not found");
      await recomputeRating(tx, rv.product_id);
      await audit(tx, { actor: req.user!.id, action: "review.hidden", entityType: "review", entityId: id, requestId: String(req.id) });
    });
    res.status(204).end();
  }));
  return r;
}
