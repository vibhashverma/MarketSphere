import { Router, type Request } from "express";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx } from "../../db.js";
import { conflict, forbidden, notFound } from "../../errors.js";
import { h, list, paging, parse, uuidParam } from "../../lib/http.js";
import { audit } from "../../lib/audit.js";
import { sellerIdFor } from "../../lib/seller.js";
import { authenticate, can, requirePerm } from "../../middleware/auth.js";
import { notify } from "../notifications/service.js";

const openSchema = z.object({ orderId: z.string().uuid(), subject: z.string().trim().min(3).max(150), message: z.string().trim().min(3).max(2000) });
const msgSchema = z.object({ body: z.string().trim().min(1).max(2000) });
const resolveSchema = z.object({ outcome: z.enum(["customer", "seller", "closed"]), note: z.string().trim().min(3).max(1000) });

const discountSchema = z.object({
  code: z.string().trim().toUpperCase().min(3).max(32).regex(/^[A-Z0-9_-]+$/),
  kind: z.enum(["percent", "fixed"]),
  value: z.number().int().min(1).max(10_000_000),
  minSubtotalCents: z.number().int().min(0).default(0),
  maxRedemptions: z.number().int().min(1).nullable().default(null),
  perCustomerLimit: z.number().int().min(1).max(100).default(1),
  startsAt: z.string().datetime().nullable().default(null),
  endsAt: z.string().datetime().nullable().default(null),
}).refine((d) => d.kind !== "percent" || d.value <= 100, { message: "percent must be <= 100", path: ["value"] });

export function supportRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;
  r.use(["/disputes", "/support", "/discounts", "/notifications"], authenticate(env.JWT_ACCESS_SECRET));

  // ================= disputes =================
  async function loadDispute(req: Request, id: string) {
    const d = (await db.query("SELECT d.*, o.customer_id FROM disputes d JOIN orders o ON o.id=d.order_id WHERE d.id=$1", [id])).rows[0];
    if (!d) throw notFound("Dispute not found");
    const u = req.user!;
    const staff = can(u, "disputes:manage");
    const sid = !staff && can(u, "disputes:respond") ? await sellerIdFor(db, u.id, { requireActive: false }).catch(() => null) : null;
    const isSeller = !!sid && d.seller_id === sid;
    if (!(d.customer_id === u.id || staff || isSeller)) throw notFound("Dispute not found");
    return { d, staff, isSeller, isCustomer: d.customer_id === u.id };
  }

  r.post("/disputes", requirePerm("disputes:create"), h(async (req, res) => {
    const b = parse(openSchema, req.body);
    const out = await withTx(db, async (tx) => {
      const o = (await tx.query("SELECT id, customer_id FROM orders WHERE id=$1", [b.orderId])).rows[0];
      if (!o || o.customer_id !== req.user!.id) throw notFound("Order not found");
      const sellers = (await tx.query("SELECT DISTINCT seller_id FROM order_items WHERE order_id=$1", [o.id])).rows;
      const d = (await tx.query("INSERT INTO disputes(order_id,opened_by,seller_id,subject) VALUES ($1,$2,$3,$4) RETURNING id,status", [o.id, req.user!.id, sellers.length === 1 ? sellers[0].seller_id : null, b.subject])).rows[0];
      await tx.query("INSERT INTO dispute_messages(dispute_id,author_id,body) VALUES ($1,$2,$3)", [d.id, req.user!.id, b.message]);
      await audit(tx, { actor: req.user!.id, action: "dispute.opened", entityType: "dispute", entityId: d.id, requestId: String(req.id) });
      return d;
    });
    res.status(201).json({ data: out });
  }));

  r.get("/disputes", h(async (req, res) => {
    const pg = paging(req.query);
    const u = req.user!;
    let where = "o.customer_id=$1";
    let param = u.id;
    if (can(u, "disputes:manage")) where = "$1::uuid IS NOT NULL";
    else if (can(u, "disputes:respond")) { param = await sellerIdFor(db, u.id, { requireActive: false }); where = "d.seller_id=$1"; }
    const status = typeof req.query.status === "string" ? req.query.status : null;
    const from = `FROM disputes d JOIN orders o ON o.id=d.order_id WHERE ${where} AND ($2::text IS NULL OR d.status=$2)`;
    const total = (await db.query(`SELECT count(*)::int n ${from}`, [param, status])).rows[0].n;
    const rows = (await db.query(`SELECT d.id,d.status,d.subject,d.created_at,o.order_number ${from} ORDER BY d.updated_at DESC LIMIT $3 OFFSET $4`, [param, status, pg.limit, pg.offset])).rows;
    res.json(list(rows, total, pg));
  }));

  r.get("/disputes/:id", h(async (req, res) => {
    const { d } = await loadDispute(req, uuidParam(req, "id"));
    const messages = (await db.query("SELECT m.id,m.body,m.created_at,m.author_id,u.full_name AS author FROM dispute_messages m JOIN users u ON u.id=m.author_id WHERE m.dispute_id=$1 ORDER BY m.created_at", [d.id])).rows;
    res.json({ data: { ...d, messages } });
  }));

  r.post("/disputes/:id/messages", h(async (req, res) => {
    const { d, isSeller, staff } = await loadDispute(req, uuidParam(req, "id"));
    const b = parse(msgSchema, req.body);
    if (["resolved_customer", "resolved_seller", "closed"].includes(d.status)) throw conflict("DISPUTE_CLOSED", "Dispute is closed");
    await withTx(db, async (tx) => {
      await tx.query("INSERT INTO dispute_messages(dispute_id,author_id,body) VALUES ($1,$2,$3)", [d.id, req.user!.id, b.body]);
      if (isSeller && d.status === "open") await tx.query("UPDATE disputes SET status='seller_responded' WHERE id=$1", [d.id]);
      else await tx.query("UPDATE disputes SET updated_at=now() WHERE id=$1", [d.id]);
      if (staff || isSeller) await notify(tx, d.opened_by, "dispute.reply", "New reply on your dispute", "", ctx);
    });
    res.status(201).json({ data: { ok: true } });
  }));

  r.post("/disputes/:id/resolve", requirePerm("disputes:manage"), h(async (req, res) => {
    const { d } = await loadDispute(req, uuidParam(req, "id"));
    const b = parse(resolveSchema, req.body);
    const status = { customer: "resolved_customer", seller: "resolved_seller", closed: "closed" }[b.outcome];
    const upd = await db.query("UPDATE disputes SET status=$2, resolution_note=$3, assigned_to=$4 WHERE id=$1 AND status NOT IN ('resolved_customer','resolved_seller','closed') RETURNING id,status", [d.id, status, b.note, req.user!.id]);
    if (!upd.rows[0]) throw conflict("DISPUTE_CLOSED", "Dispute is already resolved");
    await audit(db, { actor: req.user!.id, action: "dispute.resolved", entityType: "dispute", entityId: d.id, metadata: { outcome: b.outcome }, requestId: String(req.id) });
    res.json({ data: upd.rows[0] });
  }));

  // ================= support lookup (audited) =================
  r.get("/support/customers", requirePerm("support:lookup"), h(async (req, res) => {
    const q = z.string().trim().min(3).max(100).parse(req.query.q);
    await audit(db, { actor: req.user!.id, action: "support.customer_lookup", entityType: "user", metadata: { q }, requestId: String(req.id) });
    const rows = (await db.query(
      "SELECT u.id, u.email, u.full_name, (SELECT count(*)::int FROM orders o WHERE o.customer_id=u.id) AS order_count FROM users u WHERE u.deleted_at IS NULL AND (u.email ILIKE $1 OR u.full_name ILIKE $1) ORDER BY u.created_at DESC LIMIT 20",
      [`%${q.replace(/[%_]/g, "")}%`],
    )).rows;
    res.json({ data: rows });
  }));

  // ================= discounts =================
  const scope = async (req: Request) => (can(req.user, "discounts:manage_all") ? null : await sellerIdFor(db, req.user!.id));
  r.get("/discounts", requirePerm("discounts:manage_own", "discounts:manage_all"), h(async (req, res) => {
    const sid = await scope(req);
    res.json({ data: (await db.query("SELECT * FROM discounts WHERE ($1::uuid IS NULL OR seller_id=$1) ORDER BY created_at DESC LIMIT 200", [sid])).rows });
  }));
  r.post("/discounts", requirePerm("discounts:manage_own", "discounts:manage_all"), h(async (req, res) => {
    const b = parse(discountSchema, req.body);
    const sid = await scope(req); // sellers can only create seller-scoped discounts; admins create platform-wide
    const row = (await db.query(
      "INSERT INTO discounts(code,seller_id,kind,value,min_subtotal_cents,max_redemptions,per_customer_limit,starts_at,ends_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *",
      [b.code, sid, b.kind, b.value, b.minSubtotalCents, b.maxRedemptions, b.perCustomerLimit, b.startsAt, b.endsAt],
    )).rows[0];
    await audit(db, { actor: req.user!.id, action: "discount.created", entityType: "discount", entityId: row.id, requestId: String(req.id) });
    res.status(201).json({ data: row });
  }));
  r.patch("/discounts/:id", requirePerm("discounts:manage_own", "discounts:manage_all"), h(async (req, res) => {
    const sid = await scope(req);
    const { isActive } = parse(z.object({ isActive: z.boolean() }), req.body);
    const upd = await db.query("UPDATE discounts SET is_active=$2 WHERE id=$1 AND ($3::uuid IS NULL OR seller_id=$3) RETURNING *", [uuidParam(req, "id"), isActive, sid]);
    if (!upd.rows[0]) throw notFound("Discount not found");
    res.json({ data: upd.rows[0] });
  }));

  // ================= notifications =================
  r.get("/notifications", requirePerm("notifications:own"), h(async (req, res) => {
    const pg = paging(req.query);
    const total = (await db.query("SELECT count(*)::int n FROM notifications WHERE user_id=$1", [req.user!.id])).rows[0].n;
    const rows = (await db.query("SELECT id,kind,title,body,read_at,created_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2 OFFSET $3", [req.user!.id, pg.limit, pg.offset])).rows;
    const unread = (await db.query("SELECT count(*)::int n FROM notifications WHERE user_id=$1 AND read_at IS NULL", [req.user!.id])).rows[0].n;
    res.json({ ...list(rows, total, pg), unread });
  }));
  r.post("/notifications/read-all", requirePerm("notifications:own"), h(async (req, res) => {
    await db.query("UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL", [req.user!.id]);
    res.status(204).end();
  }));
  r.post("/notifications/:id/read", requirePerm("notifications:own"), h(async (req, res) => {
    const upd = await db.query("UPDATE notifications SET read_at=COALESCE(read_at,now()) WHERE id=$1 AND user_id=$2", [uuidParam(req, "id"), req.user!.id]);
    if (upd.rowCount === 0) throw notFound();
    res.status(204).end();
  }));
  void forbidden;
  return r;
}
