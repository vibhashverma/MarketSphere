import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx } from "../../db.js";
import { unprocessable } from "../../errors.js";
import { applyDiscount } from "../../lib/discounts.js";
import { shippingFor } from "../../lib/money.js";
import { audit } from "../../lib/audit.js";
import { expireStaleReservations, reserveStock } from "../inventory/engine.js";
import { businessEvents } from "../../metrics.js";
import { withRetry } from "../../integrations/index.js";

export const checkoutSchema = z.object({
  shippingAddress: z.object({
    name: z.string().trim().min(2).max(100),
    line1: z.string().trim().min(3).max(200),
    line2: z.string().trim().max(200).optional(),
    city: z.string().trim().min(2).max(100),
    region: z.string().trim().max(100).optional(),
    postalCode: z.string().trim().min(3).max(12),
    country: z.string().trim().length(2),
  }),
});

const orderNumber = () => `MS-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex").toUpperCase()}`;

async function loadOrder(q: { query: Ctx["db"]["query"] }, id: string) {
  const o = (await q.query("SELECT * FROM orders WHERE id=$1", [id])).rows[0];
  const items = (await q.query("SELECT * FROM order_items WHERE order_id=$1 ORDER BY id", [id])).rows;
  const pay = (await q.query("SELECT id, provider, provider_payment_id, status, amount_cents FROM payments WHERE order_id=$1 ORDER BY created_at DESC LIMIT 1", [id])).rows[0];
  return { ...o, items, payment: pay };
}

/**
 * Checkout: one transaction creates the order, reserves stock (all-or-nothing), records discount
 * redemption and a payment intent. Idempotent on (customer, Idempotency-Key): replays return the same order.
 */
export async function checkout(ctx: Ctx, userId: string, key: string, input: z.infer<typeof checkoutSchema>, requestId?: string) {
  const prior = (await ctx.db.query("SELECT id FROM orders WHERE customer_id=$1 AND idempotency_key=$2", [userId, key])).rows[0];
  if (prior) return { order: await loadOrder(ctx.db, prior.id), replayed: true };

  let orderId: string;
  try {
    orderId = await withTx(ctx.db, async (tx) => {
      // serialise concurrent checkouts of the same user (double-click / retry storms)
      await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`checkout:${userId}`]);
      const again = (await tx.query("SELECT id FROM orders WHERE customer_id=$1 AND idempotency_key=$2", [userId, key])).rows[0];
      if (again) return again.id as string;

      const cart = (await tx.query("SELECT id, discount_code FROM carts WHERE user_id=$1 AND status='active' FOR UPDATE", [userId])).rows[0];
      const lines = cart
        ? (await tx.query(
            `SELECT ci.variant_id, ci.quantity, v.price_cents, v.sku, p.title || ' - ' || v.name AS title, p.seller_id
               FROM cart_items ci JOIN product_variants v ON v.id=ci.variant_id AND v.is_active AND v.deleted_at IS NULL
               JOIN products p ON p.id=v.product_id AND p.status='active' AND p.deleted_at IS NULL
               JOIN sellers s ON s.id=p.seller_id AND s.status='active' WHERE ci.cart_id=$1`,
            [cart.id],
          )).rows
        : [];
      const cartCount = cart ? (await tx.query("SELECT count(*)::int AS n FROM cart_items WHERE cart_id=$1", [cart.id])).rows[0].n : 0;
      if (!lines.length) throw unprocessable("CART_EMPTY", "Your cart is empty");
      if (lines.length !== cartCount) throw unprocessable("CART_STALE", "Some items in your cart are no longer available; please review your cart");

      const subtotal = lines.reduce((s, l) => s + l.price_cents * l.quantity, 0); // server-side prices only
      const orderId = (await tx.query(
        `INSERT INTO orders(order_number,customer_id,subtotal_cents,discount_cents,shipping_cents,total_cents,shipping_address,idempotency_key)
         VALUES ($1,$2,$3,0,0,$3,$4,$5) RETURNING id`,
        [orderNumber(), userId, subtotal, JSON.stringify(input.shippingAddress), key],
      )).rows[0].id as string;

      let discount = 0;
      if (cart.discount_code) {
        const d = await applyDiscount(tx, {
          code: cart.discount_code, userId, redeemForOrder: orderId,
          lines: lines.map((l) => ({ sellerId: l.seller_id, lineCents: l.price_cents * l.quantity })),
        });
        discount = d.amountCents;
        await tx.query("UPDATE orders SET discount_code=$2 WHERE id=$1", [orderId, cart.discount_code]);
      }
      const shipping = shippingFor(subtotal - discount);
      const total = subtotal - discount + shipping;
      await tx.query("UPDATE orders SET discount_cents=$2, shipping_cents=$3, total_cents=$4 WHERE id=$1", [orderId, discount, shipping, total]);

      for (const l of lines) {
        await tx.query(
          "INSERT INTO order_items(order_id,seller_id,variant_id,title_snapshot,sku_snapshot,unit_price_cents,quantity) VALUES ($1,$2,$3,$4,$5,$6,$7)",
          [orderId, l.seller_id, l.variant_id, l.title, l.sku, l.price_cents, l.quantity],
        );
      }
      // Lazy expiry: if the worker is down, stale holds must not make sellable stock look sold out.
      await expireStaleReservations(tx, 50);
      const expires = new Date(Date.now() + ctx.env.RESERVATION_TTL_MINUTES * 60_000);
      await reserveStock(tx, orderId, lines.map((l) => ({ variantId: l.variant_id, quantity: l.quantity })), expires, userId);

      if (total > 0) {
        const intent = await withRetry(() => ctx.providers.payments.createPayment({ orderId, amountCents: total, currency: "USD" }), { attempts: 2 });
        await tx.query("INSERT INTO payments(order_id,provider,provider_payment_id,amount_cents) VALUES ($1,$2,$3,$4)", [orderId, ctx.providers.payments.name, intent.providerPaymentId, total]);
      }
      await tx.query("UPDATE carts SET status='converted' WHERE id=$1", [cart.id]);
      await tx.query("INSERT INTO order_status_history(order_id,from_status,to_status,actor_user_id,reason) VALUES ($1,NULL,'pending_payment',$2,'checkout')", [orderId, userId]);
      await audit(tx, { actor: userId, action: "order.created", entityType: "order", entityId: orderId, metadata: { total }, requestId });
      return orderId;
    });
  } catch (e) {
    // concurrent request with the same key committed first
    if ((e as { code?: string }).code === "23505" && /idempotency|customer_id/.test(String((e as { constraint?: string }).constraint ?? ""))) {
      const o = (await ctx.db.query("SELECT id FROM orders WHERE customer_id=$1 AND idempotency_key=$2", [userId, key])).rows[0];
      if (o) return { order: await loadOrder(ctx.db, o.id), replayed: true };
    }
    throw e;
  }
  businessEvents.inc({ event: "order_created" });
  return { order: await loadOrder(ctx.db, orderId), replayed: false };
}
