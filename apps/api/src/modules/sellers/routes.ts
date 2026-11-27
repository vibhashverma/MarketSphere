import { Router } from "express";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx } from "../../db.js";
import { conflict, notFound } from "../../errors.js";
import { h, list, paging, parse, uuidParam } from "../../lib/http.js";
import { audit } from "../../lib/audit.js";
import { authenticate, requirePerm } from "../../middleware/auth.js";
import { notify } from "../notifications/service.js";

const applySchema = z.object({
  businessName: z.string().trim().min(2).max(120),
  storeName: z.string().trim().min(2).max(80),
  slug: z.string().trim().min(3).max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, digits and dashes"),
  description: z.string().trim().max(1000).default(""),
  taxIdLast4: z.string().regex(/^\d{4}$/).optional(),
});
const decisionSchema = z.object({ notes: z.string().trim().max(500).optional() });

export function sellerRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;
  const authn = authenticate(env.JWT_ACCESS_SECRET);

  r.get("/stores/:slug", h(async (req, res) => {
    const s = (await db.query(
      "SELECT sp.store_name, sp.slug, sp.description FROM seller_profiles sp JOIN sellers s ON s.id=sp.seller_id WHERE sp.slug=$1 AND s.status='active'",
      [String(req.params.slug)],
    )).rows[0];
    if (!s) throw notFound("Store not found");
    res.json({ data: s });
  }));

  r.post("/sellers/applications", authn, requirePerm("sellers:apply"), h(async (req, res) => {
    const b = parse(applySchema, req.body);
    const out = await withTx(db, async (tx) => {
      const exists = (await tx.query("SELECT id FROM sellers WHERE owner_user_id=$1 AND deleted_at IS NULL", [req.user!.id])).rows[0];
      if (exists) throw conflict("SELLER_EXISTS", "You already have a seller account or application");
      const s = (await tx.query("INSERT INTO sellers(owner_user_id) VALUES ($1) RETURNING id", [req.user!.id])).rows[0];
      await tx.query("INSERT INTO seller_profiles(seller_id,store_name,slug,description) VALUES ($1,$2,$3,$4)", [s.id, b.storeName, b.slug, b.description]);
      const a = (await tx.query("INSERT INTO seller_applications(seller_id,business_name,tax_id_last4) VALUES ($1,$2,$3) RETURNING id,status", [s.id, b.businessName, b.taxIdLast4 ?? null])).rows[0];
      await audit(tx, { actor: req.user!.id, action: "seller.applied", entityType: "seller", entityId: s.id, requestId: String(req.id) });
      return { sellerId: s.id, applicationId: a.id, status: a.status };
    }).catch((e) => {
      if (e.code === "23505" && /slug/.test(e.constraint ?? "")) throw conflict("SLUG_TAKEN", "That store URL is already taken");
      throw e;
    });
    res.status(201).json({ data: out });
  }));

  r.get("/sellers/me", authn, h(async (req, res) => {
    const s = (await db.query(
      `SELECT s.id, s.status, s.commission_bps, sp.store_name, sp.slug, sp.description, sp.support_email,
              (SELECT status FROM seller_applications a WHERE a.seller_id=s.id ORDER BY created_at DESC LIMIT 1) AS application_status
         FROM sellers s JOIN seller_profiles sp ON sp.seller_id=s.id WHERE s.owner_user_id=$1 AND s.deleted_at IS NULL`,
      [req.user!.id],
    )).rows[0];
    if (!s) throw notFound("No seller account");
    res.json({ data: s });
  }));

  r.patch("/sellers/me", authn, requirePerm("catalog:manage_own"), h(async (req, res) => {
    const b = parse(z.object({ storeName: z.string().trim().min(2).max(80), description: z.string().trim().max(1000), supportEmail: z.string().email().nullable() }).partial(), req.body);
    const row = (await db.query(
      `UPDATE seller_profiles sp SET store_name=COALESCE($2,store_name), description=COALESCE($3,description), support_email=COALESCE($4,support_email), updated_at=now()
         FROM sellers s WHERE s.id=sp.seller_id AND s.owner_user_id=$1 RETURNING sp.store_name, sp.description, sp.support_email`,
      [req.user!.id, b.storeName ?? null, b.description ?? null, b.supportEmail ?? null],
    )).rows[0];
    if (!row) throw notFound("No seller account");
    res.json({ data: row });
  }));

  // ----- admin -----
  const admin = [authn, requirePerm("sellers:approve")];

  r.get("/admin/seller-applications", ...admin, h(async (req, res) => {
    const pg = paging(req.query);
    const status = typeof req.query.status === "string" ? req.query.status : null;
    const total = (await db.query("SELECT count(*)::int n FROM seller_applications WHERE ($1::text IS NULL OR status=$1)", [status])).rows[0].n;
    const rows = (await db.query(
      `SELECT a.id, a.status, a.business_name, a.created_at, s.id AS seller_id, s.status AS seller_status, sp.store_name, u.email
         FROM seller_applications a JOIN sellers s ON s.id=a.seller_id JOIN seller_profiles sp ON sp.seller_id=s.id JOIN users u ON u.id=s.owner_user_id
        WHERE ($1::text IS NULL OR a.status=$1) ORDER BY a.created_at DESC LIMIT $2 OFFSET $3`,
      [status, pg.limit, pg.offset],
    )).rows;
    res.json(list(rows, total, pg));
  }));

  for (const [action, appStatus, sellerStatus] of [["approve", "approved", "active"], ["reject", "rejected", "rejected"]] as const) {
    r.post(`/admin/seller-applications/:id/${action}`, ...admin, h(async (req, res) => {
      const { notes } = parse(decisionSchema, req.body ?? {});
      const out = await withTx(db, async (tx) => {
        const a = (await tx.query("SELECT a.*, s.owner_user_id FROM seller_applications a JOIN sellers s ON s.id=a.seller_id WHERE a.id=$1 FOR UPDATE OF a", [uuidParam(req, "id")])).rows[0];
        if (!a) throw notFound("Application not found");
        if (a.status !== "submitted") throw conflict("ALREADY_DECIDED", `Application is already ${a.status}`);
        await tx.query("UPDATE seller_applications SET status=$2, notes=$3, reviewed_by=$4, reviewed_at=now() WHERE id=$1", [a.id, appStatus, notes ?? null, req.user!.id]);
        await tx.query("UPDATE sellers SET status=$2 WHERE id=$1", [a.seller_id, sellerStatus]);
        if (action === "approve") await tx.query("INSERT INTO user_roles(user_id, role_id) SELECT $1, id FROM roles WHERE name='seller' ON CONFLICT DO NOTHING", [a.owner_user_id]);
        await audit(tx, { actor: req.user!.id, action: `seller.application_${appStatus}`, entityType: "seller", entityId: a.seller_id, metadata: { notes }, requestId: String(req.id) });
        await notify(tx, a.owner_user_id, `seller.${appStatus}`, `Your seller application was ${appStatus}`, notes ?? "", ctx);
        return { id: a.id, status: appStatus };
      });
      res.json({ data: out });
    }));
  }

  for (const [action, to, from] of [["suspend", "suspended", "active"], ["reactivate", "active", "suspended"]] as const) {
    r.post(`/admin/sellers/:id/${action}`, ...admin, h(async (req, res) => {
      const id = uuidParam(req, "id");
      const upd = await db.query("UPDATE sellers SET status=$2 WHERE id=$1 AND status=$3 RETURNING id,status", [id, to, from]);
      if (!upd.rows[0]) throw conflict("INVALID_TRANSITION", `Seller must be ${from} to ${action}`);
      await audit(db, { actor: req.user!.id, action: `seller.${action}`, entityType: "seller", entityId: id, requestId: String(req.id) });
      res.json({ data: upd.rows[0] });
    }));
  }

  r.patch("/admin/sellers/:id/commission", ...admin, h(async (req, res) => {
    const { bps } = parse(z.object({ bps: z.number().int().min(0).max(5000) }), req.body);
    const id = uuidParam(req, "id");
    const upd = await db.query("UPDATE sellers SET commission_bps=$2 WHERE id=$1 RETURNING id, commission_bps", [id, bps]);
    if (!upd.rows[0]) throw notFound("Seller not found");
    await audit(db, { actor: req.user!.id, action: "seller.commission_changed", entityType: "seller", entityId: id, metadata: { bps }, requestId: String(req.id) });
    res.json({ data: upd.rows[0] });
  }));

  r.get("/admin/sellers", ...admin, h(async (req, res) => {
    const pg = paging(req.query);
    const total = (await db.query("SELECT count(*)::int n FROM sellers WHERE deleted_at IS NULL")).rows[0].n;
    const rows = (await db.query(
      "SELECT s.id,s.status,s.commission_bps,sp.store_name,sp.slug,u.email FROM sellers s JOIN seller_profiles sp ON sp.seller_id=s.id JOIN users u ON u.id=s.owner_user_id WHERE s.deleted_at IS NULL ORDER BY s.created_at DESC LIMIT $1 OFFSET $2",
      [pg.limit, pg.offset],
    )).rows;
    res.json(list(rows, total, pg));
  }));
  return r;
}
