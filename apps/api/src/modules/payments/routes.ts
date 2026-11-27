import { Router, type Request } from "express";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx } from "../../db.js";
import { AppError, notFound, unauthorized } from "../../errors.js";
import { h, parse, uuidParam } from "../../lib/http.js";
import { verifySignature } from "../../integrations/index.js";
import { authenticate, requirePerm } from "../../middleware/auth.js";
import { createRefund, processPaymentEvent } from "./service.js";
import { idemKey } from "../orders/routes.js";
import { transitionOrder } from "../orders/state.js";
import { notify } from "../notifications/service.js";

const paymentWebhook = z.object({
  id: z.string().min(3).max(100),
  type: z.enum(["payment.succeeded", "payment.failed"]),
  data: z.object({ paymentId: z.string().min(3).max(100), amountCents: z.number().int().nonnegative() }),
});
const shippingWebhook = z.object({
  id: z.string().min(3).max(100),
  type: z.literal("shipment.status"),
  data: z.object({ carrier: z.string().max(50), trackingNumber: z.string().max(60), status: z.enum(["in_transit", "out_for_delivery", "delivered", "failed"]) }),
});
const SHIP_RANK: Record<string, number> = { label_created: 0, in_transit: 1, out_for_delivery: 2, delivered: 3, failed: 3 };

export function paymentRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;

  const verified = (req: Request) => {
    if (!verifySignature(env.WEBHOOK_SECRET, req.rawBody ?? "", req.header("x-signature"))) throw unauthorized("Invalid webhook signature");
  };

  r.post("/webhooks/payment", h(async (req, res) => {
    verified(req);
    const b = parse(paymentWebhook, req.body);
    const out = await processPaymentEvent(ctx, { provider: ctx.providers.payments.name, eventId: b.id, type: b.type, providerPaymentId: b.data.paymentId, amountCents: b.data.amountCents }, String(req.id));
    res.json({ received: true, result: out.status });
  }));

  r.post("/webhooks/shipping", h(async (req, res) => {
    verified(req);
    const b = parse(shippingWebhook, req.body);
    const out = await withTx(db, async (tx) => {
      const dup = await tx.query("INSERT INTO webhook_events(provider,provider_event_id,event_type,payload) VALUES ('sandbox-ship',$1,$2,$3) ON CONFLICT DO NOTHING RETURNING id", [b.id, b.type, JSON.stringify(b)]);
      if (dup.rowCount === 0) return "duplicate";
      const s = (await tx.query("SELECT * FROM shipments WHERE carrier=$1 AND tracking_number=$2 FOR UPDATE", [b.data.carrier, b.data.trackingNumber])).rows[0];
      if (!s) {
        // The callback can beat our own commit of the shipment. Do NOT consume the dedupe slot: roll back and let
        // the carrier retry the same event id once the shipment exists.
        throw new AppError(409, "SHIPMENT_NOT_FOUND_YET", "Shipment not known yet; retry later");
      }
      await tx.query("INSERT INTO shipping_events(shipment_id,provider_event_id,status) VALUES ($1,$2,$3)", [s.id, b.id, b.data.status]);
      if (SHIP_RANK[b.data.status]! < SHIP_RANK[s.status]!) { // out-of-order/late event: record but never move backwards
        await tx.query("UPDATE webhook_events SET status='ignored', error='stale status' WHERE id=$1", [dup.rows[0].id]);
        return "ignored";
      }
      await tx.query("UPDATE shipments SET status=$2 WHERE id=$1", [s.id, b.data.status]);
      if (b.data.status === "delivered") {
        await tx.query("UPDATE order_items oi SET fulfillment_status='delivered' FROM shipment_items si WHERE si.shipment_id=$1 AND si.order_item_id=oi.id AND oi.shipped_qty=oi.quantity", [s.id]);
        const o = (await tx.query("SELECT id, status, customer_id, order_number FROM orders WHERE id=$1 FOR UPDATE", [s.order_id])).rows[0];
        const pending = (await tx.query("SELECT 1 FROM order_items WHERE order_id=$1 AND fulfillment_status NOT IN ('delivered','cancelled') LIMIT 1", [o.id])).rows[0];
        if (!pending && ["shipped", "partially_shipped"].includes(o.status)) {
          await transitionOrder(tx, o.id, "delivered", { reason: "all shipments delivered" });
          await notify(tx, o.customer_id, "order.delivered", `Order ${o.order_number} delivered`, "", ctx);
        }
      }
      await tx.query("UPDATE webhook_events SET status='processed' WHERE id=$1", [dup.rows[0].id]);
      return "processed";
    });
    res.json({ received: true, result: out });
  }));

  /** Sandbox-only: customer "pays" — goes through the same idempotent processor as the real webhook. */
  r.post("/payments/:id/confirm", authenticate(env.JWT_ACCESS_SECRET), h(async (req, res) => {
    if (env.NODE_ENV === "production") throw new AppError(404, "NOT_FOUND", "Route not found");
    const id = uuidParam(req, "id");
    const { outcome } = parse(z.object({ outcome: z.enum(["succeeded", "failed"]).default("succeeded") }), req.body ?? {});
    const p = (await db.query("SELECT p.*, o.customer_id FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.id=$1", [id])).rows[0];
    if (!p || p.customer_id !== req.user!.id) throw notFound("Payment not found");
    const result = await processPaymentEvent(ctx, {
      provider: p.provider, eventId: `evt_confirm_${p.id}_${outcome}`, type: outcome === "succeeded" ? "payment.succeeded" : "payment.failed",
      providerPaymentId: p.provider_payment_id, amountCents: p.amount_cents,
    }, String(req.id));
    const order = (await db.query("SELECT id, status FROM orders WHERE id=$1", [p.order_id])).rows[0];
    res.json({ data: { result: result.status, orderStatus: order.status } });
  }));

  r.post("/refunds", authenticate(env.JWT_ACCESS_SECRET), requirePerm("refunds:issue"), h(async (req, res) => {
    const b = parse(z.object({ paymentId: z.string().uuid(), amountCents: z.number().int().positive(), reason: z.string().trim().min(3).max(300) }), req.body);
    const out = await createRefund(ctx, { ...b, idempotencyKey: idemKey(req), actor: req.user!.id, requestId: String(req.id) });
    res.status(out.replayed ? 200 : 201).json({ data: out });
  }));
  return r;
}
