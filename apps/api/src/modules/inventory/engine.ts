/**
 * Inventory reservation engine.
 *
 * Concurrency design: every reservation is a single conditional UPDATE
 *   UPDATE inventory SET reserved = reserved + $q WHERE ... AND on_hand - reserved >= $q
 * which Postgres serialises per row, so two buyers of the last unit cannot both succeed
 * (the loser sees 0 rows). DB CHECK (reserved <= on_hand) is the last line of defence.
 * Items are processed in sorted order to avoid deadlocks between multi-item checkouts.
 * Ledger rows carry idempotency keys so retries never double-apply.
 */
import type { Tx } from "../../db.js";
import { conflict } from "../../errors.js";
import { releaseDiscount } from "../../lib/discounts.js";

export interface ReserveItem {
  variantId: string;
  quantity: number;
}

export async function reserveStock(tx: Tx, orderId: string, items: ReserveItem[], expiresAt: Date, actor?: string) {
  const sorted = [...items].sort((a, b) => a.variantId.localeCompare(b.variantId));
  const shortages: { variantId: string; requested: number; available: number }[] = [];
  for (const it of sorted) {
    let remaining = it.quantity;
    const { rows: stock } = await tx.query(
      "SELECT warehouse_id, on_hand - reserved AS avail FROM inventory i JOIN warehouses w ON w.id=i.warehouse_id AND w.is_active WHERE variant_id=$1 AND on_hand - reserved > 0 ORDER BY avail DESC, warehouse_id",
      [it.variantId],
    );
    for (const s of stock) {
      if (remaining === 0) break;
      const take = Math.min(remaining, s.avail);
      const upd = await tx.query(
        "UPDATE inventory SET reserved = reserved + $3, updated_at = now() WHERE variant_id=$1 AND warehouse_id=$2 AND on_hand - reserved >= $3",
        [it.variantId, s.warehouse_id, take],
      );
      if (upd.rowCount === 0) continue; // lost a race on this row; try next warehouse
      await tx.query(
        "INSERT INTO inventory_reservations(order_id,variant_id,warehouse_id,quantity,expires_at) VALUES ($1,$2,$3,$4,$5)",
        [orderId, it.variantId, s.warehouse_id, take, expiresAt],
      );
      await tx.query(
        "INSERT INTO stock_ledger(variant_id,warehouse_id,movement,qty,ref_type,ref_id,idempotency_key,actor_user_id) VALUES ($1,$2,'reserve',$3,'order',$4,$5,$6)",
        [it.variantId, s.warehouse_id, take, orderId, `reserve:${orderId}:${it.variantId}:${s.warehouse_id}`, actor ?? null],
      );
      remaining -= take;
    }
    if (remaining > 0) {
      const avail = await tx.query("SELECT COALESCE(sum(on_hand - reserved),0)::int AS a FROM inventory WHERE variant_id=$1", [it.variantId]);
      shortages.push({ variantId: it.variantId, requested: it.quantity, available: avail.rows[0].a });
    }
  }
  if (shortages.length) throw conflict("OUT_OF_STOCK", "One or more items are out of stock", shortages); // caller's tx rolls back all holds
}

/** Release active reservations of an order (cancel / expiry / failed payment). Idempotent. */
export async function releaseReservations(tx: Tx, orderId: string, finalStatus: "released" | "expired") {
  const { rows } = await tx.query(
    "UPDATE inventory_reservations SET status=$2 WHERE order_id=$1 AND status='active' RETURNING variant_id, warehouse_id, quantity, id",
    [orderId, finalStatus],
  );
  for (const r of rows) {
    await tx.query("UPDATE inventory SET reserved = reserved - $3, updated_at = now() WHERE variant_id=$1 AND warehouse_id=$2", [r.variant_id, r.warehouse_id, r.quantity]);
    await tx.query(
      "INSERT INTO stock_ledger(variant_id,warehouse_id,movement,qty,ref_type,ref_id,idempotency_key) VALUES ($1,$2,'release',$3,'order',$4,$5) ON CONFLICT (idempotency_key) DO NOTHING",
      [r.variant_id, r.warehouse_id, r.quantity, orderId, `release:${r.id}`],
    );
  }
  return rows.length;
}

/** On successful payment: active reservations become permanent stock deductions. Idempotent. */
export async function consumeReservations(tx: Tx, orderId: string) {
  const { rows } = await tx.query(
    "UPDATE inventory_reservations SET status='consumed' WHERE order_id=$1 AND status='active' RETURNING variant_id, warehouse_id, quantity, id",
    [orderId],
  );
  for (const r of rows) {
    await tx.query(
      "UPDATE inventory SET on_hand = on_hand - $3, reserved = reserved - $3, updated_at = now() WHERE variant_id=$1 AND warehouse_id=$2",
      [r.variant_id, r.warehouse_id, r.quantity],
    );
    await tx.query(
      "INSERT INTO stock_ledger(variant_id,warehouse_id,movement,qty,ref_type,ref_id,idempotency_key) VALUES ($1,$2,'consume',$3,'order',$4,$5) ON CONFLICT (idempotency_key) DO NOTHING",
      [r.variant_id, r.warehouse_id, -r.quantity, orderId, `consume:${r.id}`],
    );
  }
  return rows.length;
}

/** Put consumed stock back (paid order cancelled before shipping, or returned goods). */
export async function restock(tx: Tx, p: { orderId: string; variantId: string; warehouseId?: string; qty: number; key: string; movement: "return_restock" | "adjustment"; actor?: string }) {
  let wh = p.warehouseId;
  if (!wh) {
    const r = await tx.query("SELECT warehouse_id FROM inventory_reservations WHERE order_id=$1 AND variant_id=$2 ORDER BY quantity DESC LIMIT 1", [p.orderId, p.variantId]);
    wh = r.rows[0]?.warehouse_id ?? (await tx.query("SELECT id FROM warehouses WHERE is_active ORDER BY code LIMIT 1")).rows[0].id;
  }
  const led = await tx.query(
    "INSERT INTO stock_ledger(variant_id,warehouse_id,movement,qty,ref_type,ref_id,idempotency_key,actor_user_id) VALUES ($1,$2,$3,$4,'order',$5,$6,$7) ON CONFLICT (idempotency_key) DO NOTHING",
    [p.variantId, wh, p.movement, p.qty, p.orderId, p.key, p.actor ?? null],
  );
  if (led.rowCount === 0) return false; // already applied
  await tx.query(
    "INSERT INTO inventory(variant_id,warehouse_id,on_hand) VALUES ($1,$2,$3) ON CONFLICT (variant_id,warehouse_id) DO UPDATE SET on_hand = inventory.on_hand + $3, updated_at = now()",
    [p.variantId, wh, p.qty],
  );
  return true;
}

/** Expire stale reservations whose orders never got paid. Returns number of orders expired. */
export async function expireStaleReservations(tx: Tx, limit = 100): Promise<string[]> {
  const { rows } = await tx.query(
    `SELECT o.id AS order_id FROM orders o WHERE o.status='pending_payment'
       AND EXISTS (SELECT 1 FROM inventory_reservations r WHERE r.order_id=o.id AND r.status='active' AND r.expires_at < now())
     ORDER BY o.created_at LIMIT $1 FOR UPDATE OF o SKIP LOCKED`,
    [limit],
  );
  const ids: string[] = [];
  for (const { order_id } of rows) {
    const upd = await tx.query("UPDATE orders SET status='expired' WHERE id=$1 AND status='pending_payment'", [order_id]);
    if (upd.rowCount === 0) continue;
    await tx.query("INSERT INTO order_status_history(order_id,from_status,to_status,reason) VALUES ($1,'pending_payment','expired','reservation expired')", [order_id]);
    await releaseReservations(tx, order_id, "expired");
    await tx.query("UPDATE payments SET status='failed' WHERE order_id=$1 AND status='initiated'", [order_id]);
    await releaseDiscount(tx, order_id);
    ids.push(order_id);
  }
  return ids;
}
