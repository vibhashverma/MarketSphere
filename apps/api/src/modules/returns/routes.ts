import { Router, type Request } from "express";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx } from "../../db.js";
import { conflict, notFound, unprocessable } from "../../errors.js";
import { h, list, paging, parse, uuidParam } from "../../lib/http.js";
import { audit } from "../../lib/audit.js";
import { bpsOf, proportion } from "../../lib/money.js";
import { sellerIdFor } from "../../lib/seller.js";
import { authenticate, can, requirePerm } from "../../middleware/auth.js";
import { restock } from "../inventory/engine.js";
import { transitionOrder } from "../orders/state.js";
import { createRefund } from "../payments/service.js";
import { notify } from "../notifications/service.js";

const createSchema = z.object({
  orderId: z.string().uuid(),
  reason: z.string().trim().min(3).max(500),
  items: z.array(z.object({ orderItemId: z.string().uuid(), quantity: z.number().int().min(1) })).min(1).max(50),
});

export function returnRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;
  r.use("/returns", authenticate(env.JWT_ACCESS_SECRET));

  /** Customer-owned, seller-owned (all items are theirs) or staff. Everything else is a 404. */
  async function loadReturn(req: Request, id: string, mode: "view" | "decide" | "receive") {
    const ret = (await db.query("SELECT * FROM returns WHERE id=$1", [id])).rows[0];
    if (!ret) throw notFound("Return not found");
    const items = (await db.query("SELECT ri.order_item_id, ri.quantity, oi.seller_id, oi.title_snapshot, oi.unit_price_cents FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id WHERE ri.return_id=$1", [id])).rows;
    const u = req.user!;
    const order = (await db.query("SELECT customer_id FROM orders WHERE id=$1", [ret.order_id])).rows[0];
    let ok = false;
    if (mode === "view") ok = order.customer_id === u.id || can(u, "returns:manage_all") || can(u, "returns:receive");
    if (mode === "decide") ok = can(u, "returns:manage_all");
    if (mode === "receive") ok = can(u, "returns:receive") || can(u, "returns:manage_all");
    if (!ok && (mode === "view" || mode === "decide") && can(u, "returns:manage_seller")) {
      const sid = await sellerIdFor(db, u.id, { requireActive: false }).catch(() => null);
      ok = !!sid && items.every((i) => i.seller_id === sid) || (mode === "view" && !!sid && items.some((i) => i.seller_id === sid));
    }
    if (!ok) throw notFound("Return not found");
    return { ret, items, order };
  }

  r.post("/returns", requirePerm("returns:create"), h(async (req, res) => {
    const b = parse(createSchema, req.body);
    const out = await withTx(db, async (tx) => {
      const o = (await tx.query("SELECT id, status, customer_id, order_number FROM orders WHERE id=$1 FOR UPDATE", [b.orderId])).rows[0];
      if (!o || o.customer_id !== req.user!.id) throw notFound("Order not found");
      if (!["delivered", "completed", "return_requested"].includes(o.status)) throw conflict("ORDER_NOT_RETURNABLE", `Order is ${o.status}; only delivered orders can be returned`);
      const ret = (await tx.query("INSERT INTO returns(order_id,requested_by,reason) VALUES ($1,$2,$3) RETURNING id,status", [o.id, req.user!.id, b.reason])).rows[0];
      for (const line of b.items) {
        const it = (await tx.query("SELECT id, shipped_qty, returned_qty, fulfillment_status FROM order_items WHERE id=$1 AND order_id=$2 FOR UPDATE", [line.orderItemId, o.id])).rows[0];
        if (!it) throw notFound("Order item not found");
        if (it.fulfillment_status !== "delivered") throw unprocessable("ITEM_NOT_DELIVERED", "Only delivered items can be returned");
        const pending = (await tx.query(
          "SELECT COALESCE(sum(ri.quantity),0)::int AS n FROM return_items ri JOIN returns r ON r.id=ri.return_id WHERE ri.order_item_id=$1 AND r.status IN ('requested','approved','received')", [it.id])).rows[0].n;
        const available = it.shipped_qty - it.returned_qty - pending;
        if (line.quantity > available) throw unprocessable("RETURN_QTY_EXCEEDED", "Return quantity exceeds what is returnable", { orderItemId: it.id, returnable: available });
        await tx.query("INSERT INTO return_items(return_id,order_item_id,quantity) VALUES ($1,$2,$3)", [ret.id, it.id, line.quantity]);
      }
      if (o.status !== "return_requested") await transitionOrder(tx, o.id, "return_requested", { actor: req.user!.id, reason: "return requested" });
      await audit(tx, { actor: req.user!.id, action: "return.requested", entityType: "return", entityId: ret.id, requestId: String(req.id) });
      return ret;
    });
    res.status(201).json({ data: out });
  }));

  r.get("/returns", h(async (req, res) => {
    const pg = paging(req.query);
    const u = req.user!;
    let where = "o.customer_id=$1";
    let param: string = u.id;
    if (can(u, "returns:manage_all") || can(u, "returns:receive")) { where = "$1::uuid IS NOT NULL"; }
    else if (can(u, "returns:manage_seller")) {
      param = await sellerIdFor(db, u.id, { requireActive: false });
      where = "EXISTS (SELECT 1 FROM return_items ri JOIN order_items oi ON oi.id=ri.order_item_id WHERE ri.return_id=r.id AND oi.seller_id=$1)";
    }
    const status = typeof req.query.status === "string" ? req.query.status : null;
    const from = `FROM returns r JOIN orders o ON o.id=r.order_id WHERE ${where} AND ($2::text IS NULL OR r.status=$2)`;
    const total = (await db.query(`SELECT count(*)::int n ${from}`, [param, status])).rows[0].n;
    const rows = (await db.query(`SELECT r.id,r.status,r.reason,r.created_at,o.order_number,r.order_id ${from} ORDER BY r.created_at DESC LIMIT $3 OFFSET $4`, [param, status, pg.limit, pg.offset])).rows;
    res.json(list(rows, total, pg));
  }));

  r.get("/returns/:id", h(async (req, res) => {
    const { ret, items } = await loadReturn(req, uuidParam(req, "id"), "view");
    res.json({ data: { ...ret, items } });
  }));

  for (const [action, to] of [["approve", "approved"], ["reject", "rejected"]] as const) {
    r.post(`/returns/:id/${action}`, requirePerm("returns:manage_seller", "returns:manage_all"), h(async (req, res) => {
      const { ret, order } = await loadReturn(req, uuidParam(req, "id"), "decide");
      await withTx(db, async (tx) => {
        const upd = await tx.query("UPDATE returns SET status=$2 WHERE id=$1 AND status='requested' RETURNING id", [ret.id, to]);
        if (!upd.rows[0]) throw conflict("INVALID_TRANSITION", `Return is ${ret.status}`);
        if (to === "rejected") { // nothing else pending -> order back to delivered
          const pend = (await tx.query("SELECT 1 FROM returns WHERE order_id=$1 AND status IN ('requested','approved','received') LIMIT 1", [ret.order_id])).rows[0];
          if (!pend) await transitionOrder(tx, ret.order_id, "delivered", { actor: req.user!.id, reason: "return rejected" });
        }
        await audit(tx, { actor: req.user!.id, action: `return.${to}`, entityType: "return", entityId: ret.id, requestId: String(req.id) });
        await notify(tx, order.customer_id, `return.${to}`, `Your return was ${to}`, "", ctx);
      });
      res.json({ data: { id: ret.id, status: to } });
    }));
  }

  /** Goods received -> restock -> refund. Safe to retry: each step is idempotent. */
  r.post("/returns/:id/receive", requirePerm("returns:receive", "returns:manage_all"), h(async (req, res) => {
    const id = uuidParam(req, "id");
    const { ret, items } = await loadReturn(req, id, "receive");
    if (!["approved", "received"].includes(ret.status)) throw conflict("INVALID_TRANSITION", `Return is ${ret.status}`);

    if (ret.status === "approved") {
      await withTx(db, async (tx) => {
        const upd = await tx.query("UPDATE returns SET status='received' WHERE id=$1 AND status='approved' RETURNING id", [id]);
        if (!upd.rows[0]) return; // concurrent receive already did it
        for (const it of items) {
          const oi = (await tx.query("UPDATE order_items SET returned_qty = returned_qty + $2 WHERE id=$1 RETURNING variant_id, quantity, returned_qty, unit_price_cents, seller_id", [it.order_item_id, it.quantity])).rows[0];
          await restock(tx, { orderId: ret.order_id, variantId: oi.variant_id, qty: it.quantity, key: `return-restock:${id}:${it.order_item_id}`, movement: "return_restock", actor: req.user!.id });
          const c = (await tx.query("SELECT id, rate_bps, status FROM commissions WHERE order_item_id=$1 FOR UPDATE", [it.order_item_id])).rows[0];
          if (c && c.status === "accrued") {
            const gross = oi.unit_price_cents * (oi.quantity - oi.returned_qty);
            await tx.query("UPDATE commissions SET gross_cents=$2, commission_cents=$3, status=$4 WHERE id=$1", [c.id, gross, bpsOf(gross, c.rate_bps), gross === 0 ? "reversed" : "accrued"]);
          }
        }
        await audit(tx, { actor: req.user!.id, action: "return.received", entityType: "return", entityId: id, requestId: String(req.id) });
      });
    }

    // refund: items value, minus proportional order discount; shipping is non-refundable
    const o = (await db.query("SELECT id, subtotal_cents, discount_cents, customer_id FROM orders WHERE id=$1", [ret.order_id])).rows[0];
    const gross = items.reduce((s, i) => s + i.unit_price_cents * i.quantity, 0);
    const amount = proportion(gross, o.subtotal_cents - o.discount_cents, o.subtotal_cents);
    const pay = (await db.query("SELECT id FROM payments WHERE order_id=$1 AND status IN ('captured','partially_refunded','refunded') ORDER BY created_at DESC LIMIT 1", [ret.order_id])).rows[0];
    let refund = null;
    if (pay && amount > 0) {
      refund = await createRefund(ctx, { paymentId: pay.id, amountCents: amount, reason: `return ${id}`, idempotencyKey: `return:${id}`, returnId: id, actor: req.user!.id, requestId: String(req.id) });
    }
    await withTx(db, async (tx) => {
      const upd = await tx.query("UPDATE returns SET status='refunded' WHERE id=$1 AND status='received' RETURNING id", [id]);
      if (!upd.rows[0]) return;
      const rem = (await tx.query("SELECT bool_and(returned_qty = quantity) AS all_returned FROM order_items WHERE order_id=$1", [ret.order_id])).rows[0];
      const pend = (await tx.query("SELECT 1 FROM returns WHERE order_id=$1 AND status IN ('requested','approved','received') LIMIT 1", [ret.order_id])).rows[0];
      if (rem.all_returned) await transitionOrder(tx, ret.order_id, "returned", { actor: req.user!.id, reason: "all items returned" });
      else if (!pend) await transitionOrder(tx, ret.order_id, "delivered", { actor: req.user!.id, reason: "return completed" });
      await notify(tx, o.customer_id, "return.refunded", "Your return was refunded", `Refund: ${(amount / 100).toFixed(2)} USD`, ctx);
    });
    res.json({ data: { id, status: "refunded", refundCents: amount, refundId: refund?.id ?? null, replayed: refund?.replayed ?? false } });
  }));
  return r;
}
