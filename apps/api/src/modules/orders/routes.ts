import { Router, type Request } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx } from "../../db.js";
import { badRequest, conflict, notFound, unprocessable } from "../../errors.js";
import { h, list, paging, parse, uuidParam } from "../../lib/http.js";
import { audit } from "../../lib/audit.js";
import { releaseDiscount } from "../../lib/discounts.js";
import { sellerIdFor } from "../../lib/seller.js";
import { authenticate, can, requirePerm } from "../../middleware/auth.js";
import { checkout, checkoutSchema } from "./checkout.js";
import { restock, releaseReservations } from "../inventory/engine.js";
import { transitionOrder } from "./state.js";
import { createRefund } from "../payments/service.js";
import { notify } from "../notifications/service.js";
import { withRetry } from "../../integrations/index.js";

const shipSchema = z.object({ items: z.array(z.object({ orderItemId: z.string().uuid(), quantity: z.number().int().min(1) })).min(1).max(50) });
const idemKey = (req: Request, required = true) => {
  const k = req.header("idempotency-key");
  if (!k) {
    if (required) throw badRequest("Idempotency-Key header is required");
    return randomUUID();
  }
  if (!/^[\w.:-]{8,64}$/.test(k)) throw badRequest("Idempotency-Key must be 8-64 chars [A-Za-z0-9_.:-]");
  return k;
};
export { idemKey };

export function orderRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;
  r.use(["/checkout", "/orders", "/seller/orders", "/admin/orders"], authenticate(env.JWT_ACCESS_SECRET));

  /** Returns the order with items filtered to what this user may see, or throws 404 (never 403: no enumeration). */
  async function visibleOrder(req: Request, orderId: string) {
    const u = req.user!;
    const o = (await db.query("SELECT * FROM orders WHERE id=$1", [orderId])).rows[0];
    if (!o) throw notFound("Order not found");
    let items = (await db.query("SELECT oi.*, v.product_id FROM order_items oi JOIN product_variants v ON v.id=oi.variant_id WHERE oi.order_id=$1 ORDER BY oi.id", [orderId])).rows;
    if (o.customer_id === u.id || can(u, "orders:view_all") || can(u, "orders:view_warehouse")) {
      /* full view */
    } else if (can(u, "orders:view_seller")) {
      const sid = await sellerIdFor(db, u.id, { requireActive: false }).catch(() => null);
      items = items.filter((i) => i.seller_id === sid);
      if (!items.length) throw notFound("Order not found");
    } else throw notFound("Order not found");
    return { order: o, items };
  }

  r.post("/checkout", requirePerm("checkout:create"), h(async (req, res) => {
    const input = parse(checkoutSchema, req.body);
    const out = await checkout(ctx, req.user!.id, idemKey(req), input, String(req.id));
    res.status(out.replayed ? 200 : 201).json({ data: out.order, meta: { replayed: out.replayed } });
  }));

  r.get("/orders", h(async (req, res) => {
    const pg = paging(req.query);
    const status = typeof req.query.status === "string" ? req.query.status : null;
    const where = "customer_id=$1 AND ($2::text IS NULL OR status=$2)";
    const total = (await db.query(`SELECT count(*)::int n FROM orders WHERE ${where}`, [req.user!.id, status])).rows[0].n;
    const rows = (await db.query(`SELECT * FROM orders WHERE ${where} ORDER BY created_at DESC LIMIT $3 OFFSET $4`, [req.user!.id, status, pg.limit, pg.offset])).rows;
    res.json(list(rows, total, pg));
  }));

  r.get("/seller/orders", requirePerm("orders:view_seller"), h(async (req, res) => {
    const sid = await sellerIdFor(db, req.user!.id, { requireActive: false });
    const pg = paging(req.query);
    const total = (await db.query("SELECT count(DISTINCT order_id)::int n FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.seller_id=$1 AND o.status NOT IN ('pending_payment','expired')", [sid])).rows[0].n;
    const rows = (await db.query(
      `SELECT o.id, o.order_number, o.status, o.created_at, o.shipping_address->>'city' AS ship_city,
              json_agg(json_build_object('id',oi.id,'title',oi.title_snapshot,'sku',oi.sku_snapshot,'quantity',oi.quantity,'shipped',oi.shipped_qty,'unitPriceCents',oi.unit_price_cents,'fulfillment',oi.fulfillment_status) ORDER BY oi.id) AS items
         FROM orders o JOIN order_items oi ON oi.order_id=o.id AND oi.seller_id=$1
        WHERE o.status NOT IN ('pending_payment','expired') GROUP BY o.id ORDER BY o.created_at DESC LIMIT $2 OFFSET $3`,
      [sid, pg.limit, pg.offset],
    )).rows;
    res.json(list(rows, total, pg));
  }));

  r.get("/admin/orders", requirePerm("orders:view_all", "orders:view_warehouse"), h(async (req, res) => {
    const pg = paging(req.query);
    const status = typeof req.query.status === "string" ? req.query.status : null;
    const q = typeof req.query.q === "string" ? req.query.q : null;
    const total = (await db.query("SELECT count(*)::int n FROM orders WHERE ($1::text IS NULL OR status=$1) AND ($2::text IS NULL OR order_number ILIKE '%'||$2||'%')", [status, q])).rows[0].n;
    const rows = (await db.query(
      "SELECT o.id,o.order_number,o.status,o.total_cents,o.created_at,u.email AS customer_email FROM orders o JOIN users u ON u.id=o.customer_id WHERE ($1::text IS NULL OR o.status=$1) AND ($2::text IS NULL OR o.order_number ILIKE '%'||$2||'%') ORDER BY o.created_at DESC LIMIT $3 OFFSET $4",
      [status, q, pg.limit, pg.offset],
    )).rows;
    if (can(req.user, "support:lookup")) await audit(db, { actor: req.user!.id, action: "support.order_lookup", entityType: "order", metadata: { q, status }, requestId: String(req.id) });
    res.json(list(rows, total, pg));
  }));

  r.get("/orders/:id", h(async (req, res) => {
    const { order, items } = await visibleOrder(req, uuidParam(req, "id"));
    const history = (await db.query("SELECT from_status,to_status,reason,created_at FROM order_status_history WHERE order_id=$1 ORDER BY id", [order.id])).rows;
    const shipments = (await db.query("SELECT s.id,s.carrier,s.tracking_number,s.status,s.created_at FROM shipments s WHERE s.order_id=$1 ORDER BY s.created_at", [order.id])).rows;
    const payment = order.customer_id === req.user!.id || can(req.user, "orders:view_all")
      ? (await db.query("SELECT id,status,amount_cents,refunded_cents FROM payments WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1", [order.id])).rows[0] ?? null
      : null;
    res.json({ data: { ...order, items, history, shipments, payment } });
  }));

  r.get("/orders/:id/tracking", h(async (req, res) => {
    const { order } = await visibleOrder(req, uuidParam(req, "id"));
    const rows = (await db.query(
      `SELECT s.id, s.carrier, s.tracking_number, s.status,
              COALESCE((SELECT json_agg(json_build_object('status',e.status,'at',e.occurred_at) ORDER BY e.occurred_at) FROM shipping_events e WHERE e.shipment_id=s.id),'[]') AS events
         FROM shipments s WHERE s.order_id=$1 ORDER BY s.created_at`,
      [order.id],
    )).rows;
    res.json({ data: rows });
  }));

  r.post("/orders/:id/cancel", h(async (req, res) => {
    const id = uuidParam(req, "id");
    const { order } = await visibleOrder(req, id);
    const privileged = can(req.user, "orders:view_all");
    if (order.customer_id !== req.user!.id && !privileged) throw notFound("Order not found");
    const result = await withTx(db, async (tx) => {
      const from = await transitionOrder(tx, id, "cancelled", { actor: req.user!.id, reason: "cancelled by " + (privileged ? "staff" : "customer") });
      if (from === "pending_payment") {
        await releaseReservations(tx, id, "released");
        await tx.query("UPDATE payments SET status='failed' WHERE order_id=$1 AND status='initiated'", [id]);
        await releaseDiscount(tx, id);
        return { refundPaymentId: null as string | null };
      }
      const shipped = (await tx.query("SELECT 1 FROM order_items WHERE order_id=$1 AND shipped_qty>0 LIMIT 1", [id])).rows[0];
      if (shipped) throw conflict("ORDER_ALREADY_SHIPPED", "Order has shipped items; request a return instead");
      for (const it of (await tx.query("SELECT id, variant_id, quantity FROM order_items WHERE order_id=$1", [id])).rows) {
        await restock(tx, { orderId: id, variantId: it.variant_id, qty: it.quantity, key: `cancel-restock:${it.id}`, movement: "adjustment", actor: req.user!.id });
      }
      await tx.query("UPDATE order_items SET fulfillment_status='cancelled' WHERE order_id=$1", [id]);
      await tx.query("UPDATE commissions SET status='reversed' WHERE order_item_id IN (SELECT id FROM order_items WHERE order_id=$1) AND status='accrued'", [id]);
      await releaseDiscount(tx, id);
      await audit(tx, { actor: req.user!.id, action: "order.cancelled", entityType: "order", entityId: id, requestId: String(req.id) });
      const pay = (await tx.query("SELECT id FROM payments WHERE order_id=$1 AND status='captured'", [id])).rows[0];
      return { refundPaymentId: (pay?.id as string) ?? null };
    });
    if (result.refundPaymentId) {
      const p = (await db.query("SELECT amount_cents, refunded_cents FROM payments WHERE id=$1", [result.refundPaymentId])).rows[0];
      try {
        await createRefund(ctx, { paymentId: result.refundPaymentId, amountCents: p.amount_cents - p.refunded_cents, reason: "order cancelled", idempotencyKey: `cancel:${id}`, actor: req.user!.id, requestId: String(req.id) });
      } catch {
        await db.query("INSERT INTO jobs(type,payload,dedupe_key) VALUES ('auto_refund',$1,$2) ON CONFLICT (dedupe_key) DO NOTHING", [JSON.stringify({ paymentId: result.refundPaymentId, reason: "order cancelled", key: `cancel:${id}` }), `auto_refund:cancel:${id}`]);
      }
    }
    res.json({ data: (await visibleOrder(req, id)).order });
  }));

  /** Fulfillment: pack */
  r.post("/orders/:id/items/:itemId/pack", requirePerm("orders:fulfill_own", "orders:fulfill_warehouse"), h(async (req, res) => {
    const orderId = uuidParam(req, "id");
    const itemId = uuidParam(req, "itemId");
    const sellerScope = can(req.user, "orders:fulfill_warehouse") ? null : await sellerIdFor(db, req.user!.id);
    await withTx(db, async (tx) => {
      const it = (await tx.query("SELECT oi.*, o.status AS order_status FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.id=$1 AND oi.order_id=$2 FOR UPDATE OF oi", [itemId, orderId])).rows[0];
      if (!it || (sellerScope && it.seller_id !== sellerScope)) throw notFound("Order item not found");
      if (!["paid", "processing", "partially_shipped"].includes(it.order_status)) throw conflict("INVALID_TRANSITION", `Order is ${it.order_status}`);
      if (it.fulfillment_status !== "unfulfilled") throw conflict("INVALID_TRANSITION", `Item is already ${it.fulfillment_status}`);
      await tx.query("UPDATE order_items SET fulfillment_status='packed' WHERE id=$1", [itemId]);
      if (it.order_status === "paid") await transitionOrder(tx, orderId, "processing", { actor: req.user!.id, reason: "first item packed" });
      await audit(tx, { actor: req.user!.id, action: "order_item.packed", entityType: "order_item", entityId: itemId, requestId: String(req.id) });
    });
    res.json({ data: { id: itemId, fulfillmentStatus: "packed" } });
  }));

  /** Fulfillment: create shipment (supports partial fulfillment by item/quantity) */
  r.post("/orders/:id/shipments", requirePerm("orders:fulfill_own", "orders:fulfill_warehouse"), h(async (req, res) => {
    const orderId = uuidParam(req, "id");
    const body = parse(shipSchema, req.body);
    const key = idemKey(req, false);
    const sellerScope = can(req.user, "orders:fulfill_warehouse") ? null : await sellerIdFor(db, req.user!.id);

    const existing = (await db.query("SELECT id FROM shipments WHERE order_id=$1 AND provider_shipment_id=$2", [orderId, `key:${key}`])).rows[0];
    if (existing) return res.json({ data: { id: existing.id, replayed: true } });

    const label = await withRetry(() => ctx.providers.shipping.createShipment({ orderId, idempotencyKey: `${orderId}:${key}` }), { attempts: 3 });
    const out = await withTx(db, async (tx) => {
      const o = (await tx.query("SELECT status, customer_id, order_number FROM orders WHERE id=$1 FOR UPDATE", [orderId])).rows[0];
      if (!o) throw notFound("Order not found");
      if (!["paid", "processing", "partially_shipped"].includes(o.status)) throw conflict("INVALID_TRANSITION", `Cannot ship an order that is ${o.status}`);
      const items = (await tx.query("SELECT * FROM order_items WHERE order_id=$1 FOR UPDATE", [orderId])).rows;
      let sellerId: string | null = null;
      for (const line of body.items) {
        const it = items.find((i) => i.id === line.orderItemId);
        if (!it || (sellerScope && it.seller_id !== sellerScope)) throw notFound("Order item not found");
        if (it.shipped_qty + line.quantity > it.quantity) throw unprocessable("OVER_SHIPMENT", "Cannot ship more than ordered", { orderItemId: it.id, remaining: it.quantity - it.shipped_qty });
        if (sellerId && sellerId !== it.seller_id) throw unprocessable("MIXED_SELLERS", "A shipment may only contain one seller's items");
        sellerId = it.seller_id;
      }
      const ship = (await tx.query(
        "INSERT INTO shipments(order_id,seller_id,carrier,tracking_number,provider_shipment_id) VALUES ($1,$2,$3,$4,$5) RETURNING id, carrier, tracking_number",
        [orderId, sellerId, label.carrier, label.trackingNumber, `key:${key}`],
      )).rows[0];
      for (const line of body.items) {
        await tx.query("INSERT INTO shipment_items(shipment_id,order_item_id,quantity) VALUES ($1,$2,$3)", [ship.id, line.orderItemId, line.quantity]);
        await tx.query(
          "UPDATE order_items SET shipped_qty = shipped_qty + $2, fulfillment_status = CASE WHEN shipped_qty + $2 = quantity THEN 'shipped' ELSE fulfillment_status END WHERE id=$1",
          [line.orderItemId, line.quantity],
        );
      }
      const fresh = (await tx.query("SELECT quantity, shipped_qty FROM order_items WHERE order_id=$1", [orderId])).rows;
      const all = fresh.every((i) => i.shipped_qty === i.quantity);
      await transitionOrder(tx, orderId, all ? "shipped" : "partially_shipped", { actor: req.user!.id, reason: "shipment created" }).catch((e) => {
        if (!(e.code === "INVALID_TRANSITION" && !all)) throw e; // partially_shipped -> partially_shipped is a no-op
      });
      await notify(tx, o.customer_id, "order.shipped", `Your order ${o.order_number} has shipped`, `Tracking ${ship.tracking_number}`, ctx);
      await audit(tx, { actor: req.user!.id, action: "shipment.created", entityType: "shipment", entityId: ship.id, requestId: String(req.id) });
      return ship;
    });
    res.status(201).json({ data: out });
  }));
  return r;
}
