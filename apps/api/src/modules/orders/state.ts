import type { Tx } from "../../db.js";
import { conflict } from "../../errors.js";

export type OrderStatus =
  | "pending_payment" | "paid" | "processing" | "partially_shipped" | "shipped" | "delivered"
  | "completed" | "cancelled" | "expired" | "return_requested" | "returned";

/** Explicit state machine: from -> allowed targets. */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending_payment: ["paid", "cancelled", "expired"],
  paid: ["processing", "partially_shipped", "shipped", "cancelled"],
  processing: ["partially_shipped", "shipped", "cancelled"],
  partially_shipped: ["partially_shipped", "shipped", "delivered"],
  shipped: ["delivered"],
  delivered: ["completed", "return_requested"],
  completed: ["return_requested"],
  return_requested: ["returned", "delivered", "completed"],
  returned: [],
  cancelled: [],
  expired: [],
};

export function canTransition(from: OrderStatus, to: OrderStatus) {
  return from === to ? false : ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Atomically move an order to a new status (compare-and-set) and record history. */
export async function transitionOrder(tx: Tx, orderId: string, to: OrderStatus, opts: { actor?: string; reason?: string } = {}) {
  const cur = await tx.query("SELECT status FROM orders WHERE id=$1 FOR UPDATE", [orderId]);
  if (!cur.rows[0]) throw conflict("ORDER_NOT_FOUND", "Order not found");
  const from = cur.rows[0].status as OrderStatus;
  if (!canTransition(from, to)) throw conflict("INVALID_TRANSITION", `Cannot move order from ${from} to ${to}`);
  await tx.query("UPDATE orders SET status=$2 WHERE id=$1", [orderId, to]);
  await tx.query("INSERT INTO order_status_history(order_id,from_status,to_status,actor_user_id,reason) VALUES ($1,$2,$3,$4,$5)", [
    orderId, from, to, opts.actor ?? null, opts.reason ?? null,
  ]);
  return from;
}
