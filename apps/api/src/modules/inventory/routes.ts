import { Router, type Request } from "express";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx } from "../../db.js";
import { notFound, unprocessable } from "../../errors.js";
import { h, list, paging, parse, uuidParam } from "../../lib/http.js";
import { audit } from "../../lib/audit.js";
import { sellerIdFor } from "../../lib/seller.js";
import { authenticate, can, requirePerm } from "../../middleware/auth.js";
import { idemKey } from "../orders/routes.js";

const adjustSchema = z.object({
  variantId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  delta: z.number().int().refine((n) => n !== 0, "delta must be non-zero").refine((n) => Math.abs(n) <= 1_000_000),
  reason: z.string().trim().min(3).max(200),
  kind: z.enum(["receipt", "adjustment"]).default("adjustment"),
});
const transferSchema = z.object({ variantId: z.string().uuid(), fromWarehouseId: z.string().uuid(), toWarehouseId: z.string().uuid(), quantity: z.number().int().min(1).max(1_000_000) });

export function inventoryRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;
  r.use(["/warehouses", "/inventory"], authenticate(env.JWT_ACCESS_SECRET), requirePerm("inventory:view_own", "inventory:view_all"));

  const scope = async (req: Request) => (can(req.user, "inventory:view_all") ? null : await sellerIdFor(db, req.user!.id));

  r.get("/warehouses", h(async (_req, res) => {
    res.json({ data: (await db.query("SELECT id,name,code,is_active FROM warehouses ORDER BY code")).rows });
  }));

  r.get("/inventory", h(async (req, res) => {
    const sid = await scope(req);
    const pg = paging(req.query);
    const low = req.query.lowStock ? Number(req.query.lowStock) : null;
    const where = "($1::uuid IS NULL OR p.seller_id=$1) AND ($2::int IS NULL OR (i.on_hand - i.reserved) <= $2) AND v.deleted_at IS NULL";
    const from = "FROM inventory i JOIN product_variants v ON v.id=i.variant_id JOIN products p ON p.id=v.product_id JOIN warehouses w ON w.id=i.warehouse_id";
    const total = (await db.query(`SELECT count(*)::int n ${from} WHERE ${where}`, [sid, low])).rows[0].n;
    const rows = (await db.query(
      `SELECT i.variant_id,i.warehouse_id,w.code AS warehouse,v.sku,p.title,v.name AS variant,i.on_hand,i.reserved,(i.on_hand - i.reserved) AS available ${from} WHERE ${where} ORDER BY p.title, v.sku, w.code LIMIT $3 OFFSET $4`,
      [sid, low, pg.limit, pg.offset],
    )).rows;
    res.json(list(rows, total, pg));
  }));

  r.post("/inventory/adjustments", requirePerm("inventory:adjust_own", "inventory:adjust_all"), h(async (req, res) => {
    const b = parse(adjustSchema, req.body);
    const key = `adj:${req.user!.id}:${idemKey(req)}`;
    const sid = await scope(req);
    const out = await withTx(db, async (tx) => {
      const v = (await tx.query("SELECT v.id, p.seller_id FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.id=$1 AND v.deleted_at IS NULL", [b.variantId])).rows[0];
      if (!v || (sid && v.seller_id !== sid)) throw notFound("Variant not found");
      const wh = (await tx.query("SELECT id FROM warehouses WHERE id=$1 AND is_active", [b.warehouseId])).rows[0];
      if (!wh) throw notFound("Warehouse not found");
      const led = await tx.query(
        "INSERT INTO stock_ledger(variant_id,warehouse_id,movement,qty,ref_type,idempotency_key,actor_user_id,note) VALUES ($1,$2,$3,$4,'manual',$5,$6,$7) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id",
        [b.variantId, b.warehouseId, b.delta > 0 ? b.kind : "adjustment", b.delta, key, req.user!.id, b.reason],
      );
      if (led.rowCount === 0) return { replayed: true };
      if (b.delta > 0) {
        await tx.query("INSERT INTO inventory(variant_id,warehouse_id,on_hand) VALUES ($1,$2,$3) ON CONFLICT (variant_id,warehouse_id) DO UPDATE SET on_hand = inventory.on_hand + $3, updated_at=now()", [b.variantId, b.warehouseId, b.delta]);
      } else {
        const upd = await tx.query("UPDATE inventory SET on_hand = on_hand + $3, updated_at=now() WHERE variant_id=$1 AND warehouse_id=$2 AND on_hand + $3 >= reserved", [b.variantId, b.warehouseId, b.delta]);
        if (upd.rowCount === 0) throw unprocessable("INSUFFICIENT_STOCK", "Adjustment would drop on-hand below reserved or below zero");
      }
      await audit(tx, { actor: req.user!.id, action: "inventory.adjusted", entityType: "variant", entityId: b.variantId, metadata: { delta: b.delta, reason: b.reason, warehouseId: b.warehouseId }, requestId: String(req.id) });
      return { replayed: false };
    });
    const row = (await db.query("SELECT on_hand, reserved, on_hand - reserved AS available FROM inventory WHERE variant_id=$1 AND warehouse_id=$2", [b.variantId, b.warehouseId])).rows[0];
    res.status(out.replayed ? 200 : 201).json({ data: row, meta: { replayed: out.replayed } });
  }));

  r.post("/inventory/transfers", requirePerm("inventory:adjust_all"), h(async (req, res) => {
    const b = parse(transferSchema, req.body);
    if (b.fromWarehouseId === b.toWarehouseId) throw unprocessable("SAME_WAREHOUSE", "Source and destination must differ");
    const key = `xfer:${idemKey(req)}`;
    const replayed = await withTx(db, async (tx) => {
      const out = await tx.query(
        "INSERT INTO stock_ledger(variant_id,warehouse_id,movement,qty,ref_type,idempotency_key,actor_user_id) VALUES ($1,$2,'transfer_out',$3,'transfer',$4,$5) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id",
        [b.variantId, b.fromWarehouseId, -b.quantity, `${key}:out`, req.user!.id],
      );
      if (out.rowCount === 0) return true;
      const dec = await tx.query("UPDATE inventory SET on_hand = on_hand - $3, updated_at=now() WHERE variant_id=$1 AND warehouse_id=$2 AND on_hand - $3 >= reserved", [b.variantId, b.fromWarehouseId, b.quantity]);
      if (dec.rowCount === 0) throw unprocessable("INSUFFICIENT_STOCK", "Not enough unreserved stock to transfer");
      await tx.query("INSERT INTO stock_ledger(variant_id,warehouse_id,movement,qty,ref_type,idempotency_key,actor_user_id) VALUES ($1,$2,'transfer_in',$3,'transfer',$4,$5)", [b.variantId, b.toWarehouseId, b.quantity, `${key}:in`, req.user!.id]);
      await tx.query("INSERT INTO inventory(variant_id,warehouse_id,on_hand) VALUES ($1,$2,$3) ON CONFLICT (variant_id,warehouse_id) DO UPDATE SET on_hand = inventory.on_hand + $3, updated_at=now()", [b.variantId, b.toWarehouseId, b.quantity]);
      await audit(tx, { actor: req.user!.id, action: "inventory.transferred", entityType: "variant", entityId: b.variantId, metadata: b, requestId: String(req.id) });
      return false;
    });
    res.status(replayed ? 200 : 201).json({ data: { ok: true }, meta: { replayed } });
  }));

  r.get("/inventory/ledger", h(async (req, res) => {
    const sid = await scope(req);
    const pg = paging(req.query);
    const variantId = typeof req.query.variantId === "string" ? uuidParam({ params: { v: req.query.variantId } } as unknown as Request, "v") : null;
    const from = "FROM stock_ledger l JOIN product_variants v ON v.id=l.variant_id JOIN products p ON p.id=v.product_id WHERE ($1::uuid IS NULL OR p.seller_id=$1) AND ($2::uuid IS NULL OR l.variant_id=$2)";
    const total = (await db.query(`SELECT count(*)::int n ${from}`, [sid, variantId])).rows[0].n;
    const rows = (await db.query(`SELECT l.id,l.variant_id,v.sku,l.warehouse_id,l.movement,l.qty,l.ref_type,l.ref_id,l.note,l.created_at ${from} ORDER BY l.id DESC LIMIT $3 OFFSET $4`, [sid, variantId, pg.limit, pg.offset])).rows;
    res.json(list(rows, total, pg));
  }));

  r.get("/inventory/reservations", requirePerm("inventory:view_all"), h(async (req, res) => {
    const pg = paging(req.query);
    const total = (await db.query("SELECT count(*)::int n FROM inventory_reservations WHERE status='active'")).rows[0].n;
    const rows = (await db.query(
      "SELECT r.id,r.order_id,o.order_number,v.sku,r.quantity,r.status,r.expires_at FROM inventory_reservations r JOIN orders o ON o.id=r.order_id JOIN product_variants v ON v.id=r.variant_id WHERE r.status='active' ORDER BY r.expires_at LIMIT $1 OFFSET $2",
      [pg.limit, pg.offset],
    )).rows;
    res.json(list(rows, total, pg));
  }));
  return r;
}
