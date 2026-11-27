import { Router } from "express";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx } from "../../db.js";
import { conflict, notFound } from "../../errors.js";
import { h, list, paging, parse, uuidParam } from "../../lib/http.js";
import { audit } from "../../lib/audit.js";
import { sellerIdFor } from "../../lib/seller.js";
import { authenticate, requirePerm } from "../../middleware/auth.js";
import { ROLES } from "@marketsphere/shared-types";

export function adminRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;
  r.use(["/admin", "/seller/reports"], authenticate(env.JWT_ACCESS_SECRET));

  r.get("/admin/users", requirePerm("users:manage"), h(async (req, res) => {
    const pg = paging(req.query);
    const q = typeof req.query.q === "string" && req.query.q ? `%${req.query.q.replace(/[%_]/g, "")}%` : null;
    const total = (await db.query("SELECT count(*)::int n FROM users WHERE deleted_at IS NULL AND ($1::text IS NULL OR email ILIKE $1 OR full_name ILIKE $1)", [q])).rows[0].n;
    const rows = (await db.query(
      `SELECT u.id,u.email,u.full_name,u.is_active,u.created_at, COALESCE(array_agg(r.name) FILTER (WHERE r.name IS NOT NULL), '{}') AS roles
         FROM users u LEFT JOIN user_roles ur ON ur.user_id=u.id LEFT JOIN roles r ON r.id=ur.role_id
        WHERE u.deleted_at IS NULL AND ($1::text IS NULL OR u.email ILIKE $1 OR u.full_name ILIKE $1) GROUP BY u.id ORDER BY u.created_at DESC LIMIT $2 OFFSET $3`,
      [q, pg.limit, pg.offset],
    )).rows;
    res.json(list(rows, total, pg));
  }));

  r.patch("/admin/users/:id", requirePerm("users:manage"), h(async (req, res) => {
    const id = uuidParam(req, "id");
    const b = parse(z.object({ isActive: z.boolean().optional(), roles: z.array(z.enum(ROLES)).min(1).optional() }), req.body);
    if (id === req.user!.id && (b.isActive === false || (b.roles && !b.roles.includes("admin")))) throw conflict("SELF_LOCKOUT", "You cannot deactivate or demote yourself");
    await withTx(db, async (tx) => {
      const u = (await tx.query("SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE", [id])).rows[0];
      if (!u) throw notFound("User not found");
      if (b.isActive !== undefined) {
        await tx.query("UPDATE users SET is_active=$2 WHERE id=$1", [id, b.isActive]);
        if (!b.isActive) await tx.query("UPDATE refresh_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [id]);
      }
      if (b.roles) {
        await tx.query("DELETE FROM user_roles WHERE user_id=$1", [id]);
        await tx.query("INSERT INTO user_roles(user_id, role_id) SELECT $1, id FROM roles WHERE name = ANY($2)", [id, b.roles]);
      }
      await audit(tx, { actor: req.user!.id, action: "user.updated", entityType: "user", entityId: id, metadata: b, requestId: String(req.id) });
    });
    res.json({ data: { id, ...b } });
  }));

  r.get("/admin/audit-logs", requirePerm("audit:view"), h(async (req, res) => {
    const pg = paging(req.query);
    const action = typeof req.query.action === "string" ? req.query.action : null;
    const entityType = typeof req.query.entityType === "string" ? req.query.entityType : null;
    const from = "FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE ($1::text IS NULL OR a.action ILIKE $1||'%') AND ($2::text IS NULL OR a.entity_type=$2)";
    const total = (await db.query(`SELECT count(*)::int n ${from}`, [action, entityType])).rows[0].n;
    const rows = (await db.query(`SELECT a.id,a.action,a.entity_type,a.entity_id,a.metadata,a.request_id,a.created_at,u.email AS actor ${from} ORDER BY a.id DESC LIMIT $3 OFFSET $4`, [action, entityType, pg.limit, pg.offset])).rows;
    res.json(list(rows, total, pg));
  }));

  r.get("/admin/reports/overview", requirePerm("reports:view_all"), h(async (_req, res) => {
    const q = async (sql: string) => (await db.query(sql)).rows;
    const [kpi] = await q(`SELECT
        (SELECT COALESCE(sum(total_cents),0)::bigint FROM orders WHERE status NOT IN ('pending_payment','cancelled','expired') AND created_at > now() - interval '30 days') AS gmv_30d_cents,
        (SELECT count(*)::int FROM orders WHERE status NOT IN ('pending_payment','cancelled','expired') AND created_at > now() - interval '30 days') AS orders_30d,
        (SELECT count(*)::int FROM seller_applications WHERE status='submitted') AS pending_applications,
        (SELECT count(*)::int FROM disputes WHERE status IN ('open','seller_responded')) AS open_disputes,
        (SELECT count(*)::int FROM returns WHERE status IN ('requested','approved','received')) AS open_returns,
        (SELECT count(*)::int FROM inventory WHERE on_hand - reserved <= 5) AS low_stock_rows,
        (SELECT COALESCE(sum(commission_cents),0)::bigint FROM commissions WHERE status IN ('accrued','settled')) AS commission_total_cents,
        (SELECT count(*)::int FROM jobs WHERE status='failed') AS failed_jobs`);
    const byStatus = await q("SELECT status, count(*)::int AS n FROM orders GROUP BY status ORDER BY n DESC");
    const daily = await q("SELECT created_at::date AS day, count(*)::int AS orders, COALESCE(sum(total_cents),0)::bigint AS gmv_cents FROM orders WHERE status NOT IN ('pending_payment','cancelled','expired') AND created_at > now() - interval '14 days' GROUP BY 1 ORDER BY 1");
    const topSellers = await q(`SELECT sp.store_name, sum(oi.unit_price_cents * oi.quantity)::bigint AS gross_cents, count(DISTINCT oi.order_id)::int AS orders
        FROM order_items oi JOIN orders o ON o.id=oi.order_id AND o.status NOT IN ('pending_payment','cancelled','expired') JOIN seller_profiles sp ON sp.seller_id=oi.seller_id GROUP BY sp.store_name ORDER BY gross_cents DESC LIMIT 5`);
    res.json({ data: { kpi, ordersByStatus: byStatus, daily, topSellers } });
  }));

  r.get("/seller/reports/summary", requirePerm("reports:view_own"), h(async (req, res) => {
    const sid = await sellerIdFor(db, req.user!.id, { requireActive: false });
    const row = (await db.query(
      `SELECT COALESCE(sum(oi.unit_price_cents * oi.quantity),0)::bigint AS gross_cents, count(DISTINCT oi.order_id)::int AS orders,
              COALESCE(sum(oi.quantity),0)::int AS units
         FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.seller_id=$1 AND o.status NOT IN ('pending_payment','cancelled','expired')`, [sid])).rows[0];
    const low = (await db.query("SELECT count(*)::int n FROM inventory i JOIN product_variants v ON v.id=i.variant_id JOIN products p ON p.id=v.product_id WHERE p.seller_id=$1 AND i.on_hand - i.reserved <= 5", [sid])).rows[0].n;
    res.json({ data: { ...row, lowStockRows: low } });
  }));

  // ---- failed-job recovery (controlled path) ----
  r.get("/admin/jobs", requirePerm("jobs:manage"), h(async (req, res) => {
    const pg = paging(req.query);
    const status = typeof req.query.status === "string" ? req.query.status : "failed";
    const total = (await db.query("SELECT count(*)::int n FROM jobs WHERE status=$1", [status])).rows[0].n;
    const rows = (await db.query("SELECT id,type,status,attempts,max_attempts,last_error,run_at,updated_at FROM jobs WHERE status=$1 ORDER BY updated_at DESC LIMIT $2 OFFSET $3", [status, pg.limit, pg.offset])).rows;
    res.json(list(rows, total, pg));
  }));
  r.post("/admin/jobs/:id/retry", requirePerm("jobs:manage"), h(async (req, res) => {
    const id = uuidParam(req, "id");
    const upd = await db.query("UPDATE jobs SET status='queued', attempts=0, run_at=now(), last_error=NULL WHERE id=$1 AND status='failed' RETURNING id", [id]);
    if (!upd.rows[0]) throw conflict("NOT_RETRYABLE", "Only failed jobs can be retried");
    await audit(db, { actor: req.user!.id, action: "job.retried", entityType: "job", entityId: id, requestId: String(req.id) });
    res.json({ data: { id, status: "queued" } });
  }));

  r.get("/admin/system/health", requirePerm("reports:view_all"), h(async (_req, res) => {
    const t0 = Date.now();
    await db.query("SELECT 1");
    const jobs = (await db.query("SELECT status, count(*)::int n FROM jobs GROUP BY status")).rows;
    const webhooks = (await db.query("SELECT status, count(*)::int n FROM webhook_events GROUP BY status")).rows;
    res.json({ data: { db: { ok: true, latencyMs: Date.now() - t0 }, jobs, webhooks } });
  }));
  return r;
}
