import { Router } from "express";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx } from "../../db.js";
import { conflict, notFound } from "../../errors.js";
import { h, list, paging, parse, uuidParam } from "../../lib/http.js";
import { audit } from "../../lib/audit.js";
import { sellerIdFor } from "../../lib/seller.js";
import { authenticate, requirePerm } from "../../middleware/auth.js";

const periodSchema = z.object({ periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), periodEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).refine((p) => p.periodStart <= p.periodEnd, "periodStart must be <= periodEnd");

/** Aggregate delivered, accrued commissions into one draft settlement per seller. Re-running a period is a no-op. */
export async function runSettlements(ctx: Ctx, periodStart: string, periodEnd: string, actor?: string) {
  return withTx(ctx.db, async (tx) => {
    const sellers = (await tx.query(
      `SELECT c.seller_id FROM commissions c JOIN order_items oi ON oi.id=c.order_item_id JOIN orders o ON o.id=oi.order_id
        WHERE c.status='accrued' AND c.settlement_id IS NULL AND oi.fulfillment_status='delivered' AND o.status IN ('delivered','completed')
          AND c.created_at::date BETWEEN $1 AND $2 GROUP BY c.seller_id`, [periodStart, periodEnd])).rows;
    const created: string[] = [];
    for (const { seller_id } of sellers) {
      const ins = await tx.query(
        `INSERT INTO settlements(seller_id,period_start,period_end,gross_cents,commission_cents,net_cents)
         SELECT $1,$2,$3, COALESCE(sum(c.gross_cents),0), COALESCE(sum(c.commission_cents),0), COALESCE(sum(c.gross_cents - c.commission_cents),0)
           FROM commissions c JOIN order_items oi ON oi.id=c.order_item_id JOIN orders o ON o.id=oi.order_id
          WHERE c.seller_id=$1 AND c.status='accrued' AND c.settlement_id IS NULL AND oi.fulfillment_status='delivered' AND o.status IN ('delivered','completed') AND c.created_at::date BETWEEN $2 AND $3
         ON CONFLICT (seller_id, period_start, period_end) DO NOTHING RETURNING id`,
        [seller_id, periodStart, periodEnd],
      );
      const sid = ins.rows[0]?.id;
      if (!sid) continue;
      await tx.query(
        `UPDATE commissions SET status='settled', settlement_id=$4 WHERE seller_id=$1 AND status='accrued' AND settlement_id IS NULL AND created_at::date BETWEEN $2 AND $3
            AND order_item_id IN (SELECT oi.id FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.fulfillment_status='delivered' AND o.status IN ('delivered','completed'))`,
        [seller_id, periodStart, periodEnd, sid],
      );
      created.push(sid);
    }
    if (created.length) await audit(tx, { actor, action: "settlement.run", entityType: "settlement", metadata: { periodStart, periodEnd, created: created.length } });
    return created;
  });
}

export function settlementRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;
  r.use(["/seller/settlements", "/admin/settlements"], authenticate(env.JWT_ACCESS_SECRET));

  r.get("/seller/settlements", requirePerm("settlements:view_own"), h(async (req, res) => {
    const sid = await sellerIdFor(db, req.user!.id, { requireActive: false });
    const pg = paging(req.query);
    const total = (await db.query("SELECT count(*)::int n FROM settlements WHERE seller_id=$1", [sid])).rows[0].n;
    const rows = (await db.query("SELECT * FROM settlements WHERE seller_id=$1 ORDER BY period_end DESC, created_at DESC LIMIT $2 OFFSET $3", [sid, pg.limit, pg.offset])).rows;
    const pending = (await db.query("SELECT COALESCE(sum(gross_cents),0)::bigint AS gross, COALESCE(sum(commission_cents),0)::bigint AS commission FROM commissions WHERE seller_id=$1 AND status='accrued'", [sid])).rows[0];
    res.json({ ...list(rows, total, pg), summary: { accruedGrossCents: pending.gross, accruedCommissionCents: pending.commission, accruedNetCents: pending.gross - pending.commission } });
  }));

  const admin = requirePerm("settlements:manage");
  r.get("/admin/settlements", admin, h(async (req, res) => {
    const pg = paging(req.query);
    const total = (await db.query("SELECT count(*)::int n FROM settlements")).rows[0].n;
    const rows = (await db.query("SELECT st.*, sp.store_name FROM settlements st JOIN seller_profiles sp ON sp.seller_id=st.seller_id ORDER BY st.created_at DESC LIMIT $1 OFFSET $2", [pg.limit, pg.offset])).rows;
    res.json(list(rows, total, pg));
  }));
  r.post("/admin/settlements/run", admin, h(async (req, res) => {
    const p = parse(periodSchema, req.body);
    const created = await runSettlements(ctx, p.periodStart, p.periodEnd, req.user!.id);
    res.status(created.length ? 201 : 200).json({ data: { created } });
  }));
  for (const [action, from, to] of [["approve", "draft", "approved"], ["pay", "approved", "paid"]] as const) {
    r.post(`/admin/settlements/:id/${action}`, admin, h(async (req, res) => {
      const id = uuidParam(req, "id");
      const upd = await db.query("UPDATE settlements SET status=$2 WHERE id=$1 AND status=$3 RETURNING id,status", [id, to, from]);
      if (!upd.rows[0]) {
        const ex = (await db.query("SELECT status FROM settlements WHERE id=$1", [id])).rows[0];
        if (!ex) throw notFound("Settlement not found");
        throw conflict("INVALID_TRANSITION", `Settlement is ${ex.status}; expected ${from}`);
      }
      await audit(db, { actor: req.user!.id, action: `settlement.${action}`, entityType: "settlement", entityId: id, requestId: String(req.id) });
      res.json({ data: upd.rows[0] });
    }));
  }
  return r;
}
