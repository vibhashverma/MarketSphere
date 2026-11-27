import type { Tx, Q } from "../db.js";
import { unprocessable } from "../errors.js";
import { percentOf } from "./money.js";

export interface PricedLine {
  sellerId: string;
  lineCents: number;
}

/**
 * Validate a discount code against the cart. Seller-scoped codes apply only to that seller's lines.
 * When `redeem` is true (inside checkout tx) the redemption is recorded atomically:
 *  - per-customer limit guarded by an advisory xact lock on (discount,user)
 *  - global cap guarded by a conditional UPDATE
 */
export async function applyDiscount(
  q: Q | Tx,
  p: { code: string; userId: string; lines: PricedLine[]; redeemForOrder?: string },
): Promise<{ discountId: string; amountCents: number }> {
  const d = (await q.query("SELECT * FROM discounts WHERE upper(code)=upper($1)", [p.code])).rows[0];
  if (!d || !d.is_active) throw unprocessable("DISCOUNT_INVALID", "Discount code is not valid");
  const now = Date.now();
  if ((d.starts_at && new Date(d.starts_at).getTime() > now) || (d.ends_at && new Date(d.ends_at).getTime() < now)) {
    throw unprocessable("DISCOUNT_EXPIRED", "Discount code is not active");
  }
  const eligible = p.lines.filter((l) => !d.seller_id || l.sellerId === d.seller_id).reduce((s, l) => s + l.lineCents, 0);
  if (eligible === 0) throw unprocessable("DISCOUNT_NOT_APPLICABLE", "Discount does not apply to items in your cart");
  if (eligible < d.min_subtotal_cents) throw unprocessable("DISCOUNT_MIN_SUBTOTAL", "Cart does not meet the minimum for this discount", { minSubtotalCents: Number(d.min_subtotal_cents) });
  const amount = Math.min(eligible, d.kind === "percent" ? percentOf(eligible, d.value) : d.value);

  if (p.redeemForOrder) {
    await q.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`discount:${d.id}:${p.userId}`]);
    const used = (await q.query("SELECT count(*)::int AS n FROM discount_redemptions WHERE discount_id=$1 AND user_id=$2", [d.id, p.userId])).rows[0].n;
    if (used >= d.per_customer_limit) throw unprocessable("DISCOUNT_LIMIT_REACHED", "You have already used this discount");
    const upd = await q.query(
      "UPDATE discounts SET redeemed_count = redeemed_count + 1 WHERE id=$1 AND (max_redemptions IS NULL OR redeemed_count < max_redemptions)",
      [d.id],
    );
    if (upd.rowCount === 0) throw unprocessable("DISCOUNT_EXHAUSTED", "This discount has been fully redeemed");
    await q.query("INSERT INTO discount_redemptions(discount_id,order_id,user_id) VALUES ($1,$2,$3)", [d.id, p.redeemForOrder, p.userId]);
  }
  return { discountId: d.id, amountCents: amount };
}

/** Give a redemption back when its order is cancelled/expired/failed (prevents discount exhaustion abuse). */
export async function releaseDiscount(tx: Tx, orderId: string) {
  const del = await tx.query("DELETE FROM discount_redemptions WHERE order_id=$1 RETURNING discount_id", [orderId]);
  for (const r of del.rows) await tx.query("UPDATE discounts SET redeemed_count = redeemed_count - 1 WHERE id=$1 AND redeemed_count > 0", [r.discount_id]);
}
