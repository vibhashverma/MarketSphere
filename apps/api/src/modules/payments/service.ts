import type { Ctx } from "../../context.js";
import { withTx, type Tx } from "../../db.js";
import { conflict, notFound, unprocessable } from "../../errors.js";
import { withRetry } from "../../integrations/index.js";
import { bpsOf } from "../../lib/money.js";
import { audit } from "../../lib/audit.js";
import { consumeReservations, releaseReservations } from "../inventory/engine.js";
import { transitionOrder } from "../orders/state.js";
import { notify } from "../notifications/service.js";
import { releaseDiscount } from "../../lib/discounts.js";
import { businessEvents } from "../../metrics.js";

export interface PaymentEvent {
  provider: string;
  eventId: string;
  type: "payment.succeeded" | "payment.failed";
  providerPaymentId: string;
  amountCents: number;
}
export type EventResult = { status: "processed" | "duplicate" | "ignored"; detail?: string };

/**
 * Idempotent payment event processor (used by webhook AND sandbox confirm).
 * Dedup: webhook_events UNIQUE(provider, provider_event_id) inserted first, in the same
 * transaction as the effects — a duplicate delivery can never apply twice, a crash rolls
 * both back so the provider's retry is processed normally.
 */
export async function processPaymentEvent(ctx: Ctx, ev: PaymentEvent, requestId?: string): Promise<EventResult> {
  return withTx(ctx.db, async (tx) => {
    const ins = await tx.query(
      "INSERT INTO webhook_events(provider,provider_event_id,event_type,payload) VALUES ($1,$2,$3,$4) ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id",
      [ev.provider, ev.eventId, ev.type, JSON.stringify(ev)],
    );
    if (ins.rowCount === 0) return { status: "duplicate" as const };
    const webhookId = ins.rows[0].id;
    const mark = (status: string, error?: string) => tx.query("UPDATE webhook_events SET status=$2, error=$3 WHERE id=$1", [webhookId, status, error ?? null]);

    const p = (await tx.query("SELECT * FROM payments WHERE provider=$1 AND provider_payment_id=$2 FOR UPDATE", [ev.provider, ev.providerPaymentId])).rows[0];
    if (!p) {
      await mark("ignored", "unknown payment");
      return { status: "ignored" as const, detail: "unknown payment" };
    }
    await tx.query("INSERT INTO payment_events(payment_id,event_type,provider_event_id,amount_cents) VALUES ($1,$2,$3,$4)", [p.id, ev.type, ev.eventId, ev.amountCents]);
    const order = (await tx.query("SELECT * FROM orders WHERE id=$1 FOR UPDATE", [p.order_id])).rows[0];

    if (ev.type === "payment.succeeded") {
      if (p.status !== "initiated") {
        await mark("ignored", `payment already ${p.status}`);
        return { status: "ignored" as const, detail: `payment already ${p.status}` };
      }
      if (ev.amountCents !== p.amount_cents) {
        // payment/order mismatch: never mark paid for a wrong amount
        await tx.query("UPDATE payments SET status='failed' WHERE id=$1", [p.id]);
        await mark("failed", `amount mismatch: expected ${p.amount_cents}, got ${ev.amountCents}`);
        await audit(tx, { action: "payment.amount_mismatch", entityType: "payment", entityId: p.id, metadata: { expected: p.amount_cents, got: ev.amountCents }, requestId });
        return { status: "ignored" as const, detail: "amount mismatch" };
      }
      if (order.status === "pending_payment") {
        await tx.query("UPDATE payments SET status='captured' WHERE id=$1", [p.id]);
        await transitionOrder(tx, order.id, "paid", { reason: "payment captured" });
        await consumeReservations(tx, order.id);
        await accrueCommissions(tx, order.id);
        await tx.query("INSERT INTO jobs(type,payload,dedupe_key) VALUES ('reco_events',$1,$2) ON CONFLICT (dedupe_key) DO NOTHING", [JSON.stringify({ orderId: order.id }), `reco_events:${order.id}`]);
        await notify(tx, order.customer_id, "order.paid", `Payment received for ${order.order_number}`, "", ctx);
        await audit(tx, { action: "payment.captured", entityType: "payment", entityId: p.id, metadata: { orderId: order.id }, requestId });
        await mark("processed");
        businessEvents.inc({ event: "payment_captured" });
        return { status: "processed" as const };
      }
      // Late payment for an expired/cancelled order: capture then flag for automatic refund.
      await tx.query("UPDATE payments SET status='captured' WHERE id=$1", [p.id]);
      await tx.query("INSERT INTO jobs(type,payload,dedupe_key) VALUES ('auto_refund',$1,$2) ON CONFLICT (dedupe_key) DO NOTHING", [
        JSON.stringify({ paymentId: p.id, reason: `late payment for ${order.status} order` }), `auto_refund:${p.id}`,
      ]);
      await audit(tx, { action: "payment.late_capture", entityType: "payment", entityId: p.id, metadata: { orderStatus: order.status }, requestId });
      await mark("processed", `late payment, order ${order.status}`);
      return { status: "processed" as const, detail: "late payment queued for refund" };
    }

    // payment.failed
    if (p.status === "initiated") {
      await tx.query("UPDATE payments SET status='failed' WHERE id=$1", [p.id]);
      if (order.status === "pending_payment") {
        await transitionOrder(tx, order.id, "cancelled", { reason: "payment failed" });
        await releaseReservations(tx, order.id, "released");
        await releaseDiscount(tx, order.id);
      }
      await mark("processed");
      return { status: "processed" as const };
    }
    await mark("ignored", `payment already ${p.status}`);
    return { status: "ignored" as const };
  });
}

export async function accrueCommissions(tx: Tx, orderId: string) {
  const items = (await tx.query(
    "SELECT oi.id, oi.seller_id, oi.unit_price_cents * oi.quantity AS gross, s.commission_bps FROM order_items oi JOIN sellers s ON s.id=oi.seller_id WHERE oi.order_id=$1",
    [orderId],
  )).rows;
  for (const it of items) {
    await tx.query(
      "INSERT INTO commissions(order_item_id,seller_id,gross_cents,rate_bps,commission_cents) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (order_item_id) DO NOTHING",
      [it.id, it.seller_id, it.gross, it.commission_bps, bpsOf(it.gross, it.commission_bps)],
    );
  }
}

export interface RefundInput {
  paymentId: string;
  amountCents: number;
  reason: string;
  idempotencyKey: string;
  actor?: string | null;
  returnId?: string | null;
  requestId?: string;
}

/**
 * Idempotent refund. Step 1 (tx): lock payment, reserve refundable capacity, insert PENDING refund.
 * Step 2: call provider with the refund's idempotency key (safe to retry).
 * Step 3 (tx): mark completed — or failed + give capacity back.
 * Replaying the same (paymentId, idempotencyKey) returns the existing refund and never refunds twice.
 */
export async function createRefund(ctx: Ctx, r: RefundInput) {
  const step1 = await withTx(ctx.db, async (tx) => {
    const p = (await tx.query("SELECT * FROM payments WHERE id=$1 FOR UPDATE", [r.paymentId])).rows[0];
    if (!p) throw notFound("Payment not found");
    const existing = (await tx.query("SELECT * FROM refunds WHERE payment_id=$1 AND idempotency_key=$2", [r.paymentId, r.idempotencyKey])).rows[0];
    if (existing) {
      if (existing.amount_cents !== r.amountCents) throw unprocessable("IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used with a different amount");
      if (existing.status === "completed") return { refund: existing, replayed: true, payment: p };
      if (existing.status === "pending") return { refund: existing, replayed: false, payment: p }; // crashed mid-flight: resume, provider call is idempotent
      // previously failed: retry with the SAME refund id (=> same provider idempotency key), re-reserving capacity
      if (r.amountCents > p.amount_cents - p.refunded_cents) throw unprocessable("REFUND_EXCEEDS_PAYMENT", "Refund exceeds remaining refundable amount", { refundable: p.amount_cents - p.refunded_cents });
      const again = (await tx.query("UPDATE refunds SET status='pending' WHERE id=$1 RETURNING *", [existing.id])).rows[0];
      const nr = p.refunded_cents + r.amountCents;
      await tx.query("UPDATE payments SET refunded_cents=$2, status=$3 WHERE id=$1", [p.id, nr, nr === p.amount_cents ? "refunded" : "partially_refunded"]);
      return { refund: again, replayed: false, payment: p };
    }
    if (!["captured", "partially_refunded"].includes(p.status)) throw conflict("PAYMENT_NOT_REFUNDABLE", `Payment is ${p.status}`);
    if (r.amountCents <= 0) throw unprocessable("INVALID_AMOUNT", "Refund amount must be positive");
    if (r.amountCents > p.amount_cents - p.refunded_cents) throw unprocessable("REFUND_EXCEEDS_PAYMENT", "Refund exceeds remaining refundable amount", { refundable: p.amount_cents - p.refunded_cents });
    const refund = (await tx.query(
      "INSERT INTO refunds(payment_id,return_id,amount_cents,status,reason,idempotency_key,created_by) VALUES ($1,$2,$3,'pending',$4,$5,$6) RETURNING *",
      [r.paymentId, r.returnId ?? null, r.amountCents, r.reason, r.idempotencyKey, r.actor ?? null],
    )).rows[0];
    const newRefunded = p.refunded_cents + r.amountCents;
    await tx.query("UPDATE payments SET refunded_cents=$2, status=$3 WHERE id=$1", [p.id, newRefunded, newRefunded === p.amount_cents ? "refunded" : "partially_refunded"]);
    return { refund, replayed: false, payment: p };
  });
  if (step1.replayed) return { ...step1.refund, replayed: true };

  try {
    // provider key is derived from the refund row id, so every retry of the same logical refund is deduplicated by the provider
    const key = `refund:${step1.refund.id}`;
    await withRetry(() => ctx.providers.payments.refund({ providerPaymentId: step1.payment.provider_payment_id, amountCents: r.amountCents, idempotencyKey: key }), { attempts: 3 });
  } catch (e) {
    await withTx(ctx.db, async (tx) => {
      await tx.query("UPDATE refunds SET status='failed' WHERE id=$1 AND status='pending'", [step1.refund.id]);
      const p = (await tx.query("SELECT * FROM payments WHERE id=$1 FOR UPDATE", [r.paymentId])).rows[0];
      const back = p.refunded_cents - r.amountCents;
      await tx.query("UPDATE payments SET refunded_cents=$2, status=$3 WHERE id=$1", [p.id, back, back === 0 ? "captured" : "partially_refunded"]);
    });
    throw conflict("REFUND_PROVIDER_FAILED", "Refund could not be completed with the payment provider; it was rolled back and can be retried with the same Idempotency-Key");
  }
  const done = await withTx(ctx.db, async (tx) => {
    const row = (await tx.query("UPDATE refunds SET status='completed' WHERE id=$1 RETURNING *", [step1.refund.id])).rows[0];
    await audit(tx, { actor: r.actor, action: "refund.completed", entityType: "refund", entityId: row.id, metadata: { amountCents: r.amountCents, paymentId: r.paymentId }, requestId: r.requestId });
    return row;
  });
  businessEvents.inc({ event: "refund_completed" });
  return { ...done, replayed: false };
}
