import { Router, type Request } from "express";
import multer from "multer";
import { fileTypeFromBuffer } from "file-type";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { badRequest, notFound, unprocessable } from "../../errors.js";
import { h, list, paging, parse, uuidParam } from "../../lib/http.js";
import { audit } from "../../lib/audit.js";
import { sellerIdFor } from "../../lib/seller.js";
import { authenticate, can, requirePerm } from "../../middleware/auth.js";

// PATCH schemas carry no defaults: Zod applies them even under .partial(), which would overwrite stored values.
const productPatch = z.object({
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(5000),
  categoryId: z.string().uuid().nullable().optional(),
  status: z.enum(["draft", "active", "archived"]),
});
const productBody = productPatch.extend({
  description: productPatch.shape.description.default(""),
  status: productPatch.shape.status.default("draft"),
});
const variantPatch = z.object({
  sku: z.string().trim().min(2).max(64).regex(/^[A-Za-z0-9._-]+$/),
  name: z.string().trim().min(1).max(100),
  attributes: z.record(z.string().max(50), z.string().max(100)),
  priceCents: z.number().int().min(0).max(100_000_000),
  isActive: z.boolean(),
});
const variantBody = variantPatch.extend({
  attributes: variantPatch.shape.attributes.default({}),
  isActive: variantPatch.shape.isActive.default(true),
});
const searchSchema = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.string().max(80).optional(),
  seller: z.string().max(80).optional(),
  minPrice: z.coerce.number().int().min(0).optional(),
  maxPrice: z.coerce.number().int().min(0).optional(),
  inStock: z.enum(["true", "false"]).optional(),
  sort: z.enum(["newest", "price_asc", "price_desc", "rating"]).default("newest"),
});
const ALLOWED_IMAGES = new Set(["image/jpeg", "image/png", "image/webp"]);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

export function catalogRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env, providers } = ctx;
  const authn = authenticate(env.JWT_ACCESS_SECRET);

  // ---------- public ----------
  r.get("/categories", h(async (_req, res) => {
    res.json({ data: (await db.query("SELECT id,parent_id,name,slug FROM categories ORDER BY name")).rows });
  }));

  r.get("/products", h(async (req, res) => {
    const f = parse(searchSchema, req.query);
    const pg = paging(req.query);
    const order = { newest: "p.created_at DESC", price_asc: "min_price ASC, p.id", price_desc: "min_price DESC, p.id", rating: "p.rating_avg DESC, p.rating_count DESC, p.id" }[f.sort];
    const params = [f.q ?? null, f.category ?? null, f.seller ?? null, f.minPrice ?? null, f.maxPrice ?? null, f.inStock ?? null];
    const base = `
      FROM products p
      JOIN sellers s ON s.id=p.seller_id AND s.status='active' AND s.deleted_at IS NULL
      JOIN seller_profiles sp ON sp.seller_id=s.id
      LEFT JOIN categories c ON c.id=p.category_id
      JOIN LATERAL (SELECT min(v.price_cents) AS min_price, max(v.price_cents) AS max_price, count(*) AS variant_count,
                           COALESCE(sum((SELECT COALESCE(sum(i.on_hand - i.reserved),0) FROM inventory i WHERE i.variant_id=v.id)),0) AS stock
                      FROM product_variants v WHERE v.product_id=p.id AND v.is_active AND v.deleted_at IS NULL) agg ON agg.variant_count > 0
      WHERE p.status='active' AND p.deleted_at IS NULL
        AND ($1::text IS NULL OR p.title ILIKE '%'||$1||'%' OR p.description ILIKE '%'||$1||'%')
        AND ($2::text IS NULL OR c.slug=$2) AND ($3::text IS NULL OR sp.slug=$3)
        AND ($4::int IS NULL OR agg.max_price >= $4) AND ($5::int IS NULL OR agg.min_price <= $5)
        AND ($6::text IS NULL OR ($6='true') = (agg.stock > 0))`;
    const total = (await db.query(`SELECT count(*)::int n ${base}`, params)).rows[0].n;
    const rows = (await db.query(
      `SELECT p.id,p.title,p.rating_avg,p.rating_count,c.name AS category,sp.store_name,sp.slug AS seller_slug,
              agg.min_price,agg.max_price,(agg.stock > 0) AS in_stock,
              (SELECT '/api/v1/media/' || pi.storage_key FROM product_images pi WHERE pi.product_id=p.id ORDER BY pi.position, pi.created_at LIMIT 1) AS image_url
       ${base} ORDER BY ${order} LIMIT $7 OFFSET $8`,
      [...params, pg.limit, pg.offset],
    )).rows;
    res.json(list(rows, total, pg));
  }));

  r.get("/products/:id", h(async (req, res) => {
    const id = uuidParam(req, "id");
    const p = (await db.query(
      `SELECT p.id,p.title,p.description,p.rating_avg,p.rating_count,p.status,p.seller_id,c.name AS category,c.slug AS category_slug,sp.store_name,sp.slug AS seller_slug
         FROM products p JOIN sellers s ON s.id=p.seller_id JOIN seller_profiles sp ON sp.seller_id=s.id LEFT JOIN categories c ON c.id=p.category_id
        WHERE p.id=$1 AND p.deleted_at IS NULL AND p.status='active' AND s.status='active'`,
      [id],
    )).rows[0];
    if (!p) throw notFound("Product not found");
    const variants = (await db.query(
      `SELECT v.id,v.sku,v.name,v.attributes,v.price_cents,
              COALESCE((SELECT sum(i.on_hand - i.reserved) FROM inventory i WHERE i.variant_id=v.id),0)::int AS available
         FROM product_variants v WHERE v.product_id=$1 AND v.is_active AND v.deleted_at IS NULL ORDER BY v.price_cents, v.name`,
      [id],
    )).rows;
    const images = (await db.query("SELECT id, '/api/v1/media/' || storage_key AS url FROM product_images WHERE product_id=$1 ORDER BY position, created_at", [id])).rows;
    res.json({ data: { ...p, variants, images } });
  }));

  r.get("/media/*", h(async (req, res) => {
    const key = (req.params as Record<string, string>)[0] ?? "";
    const img = (await db.query("SELECT mime_type FROM product_images WHERE storage_key=$1", [key])).rows[0];
    if (!img) throw notFound();
    const data = await providers.storage.get(key).catch(() => { throw notFound(); });
    res.set({ "Content-Type": img.mime_type, "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=86400", "Cross-Origin-Resource-Policy": "cross-origin" });
    res.send(data);
  }));

  // ---------- seller / admin management ----------
  const manage = [authn, requirePerm("catalog:manage_own", "catalog:manage_all")];

  /** Seller may only touch own products; catalog:manage_all (admin) may touch any. Others get 404. */
  async function assertProduct(req: Request, productId: string) {
    const p = (await db.query("SELECT id, seller_id FROM products WHERE id=$1 AND deleted_at IS NULL", [productId])).rows[0];
    if (!p) throw notFound("Product not found");
    if (!can(req.user, "catalog:manage_all")) {
      const sid = await sellerIdFor(db, req.user!.id);
      if (p.seller_id !== sid) throw notFound("Product not found");
    }
    return p as { id: string; seller_id: string };
  }
  async function assertVariant(req: Request, variantId: string) {
    const v = (await db.query("SELECT v.id, v.product_id FROM product_variants v WHERE v.id=$1 AND v.deleted_at IS NULL", [variantId])).rows[0];
    if (!v) throw notFound("Variant not found");
    await assertProduct(req, v.product_id);
    return v as { id: string; product_id: string };
  }

  r.get("/seller/products", ...manage, h(async (req, res) => {
    const pg = paging(req.query);
    const all = can(req.user, "catalog:manage_all");
    const sid = all ? null : await sellerIdFor(db, req.user!.id);
    const total = (await db.query("SELECT count(*)::int n FROM products WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR seller_id=$1)", [sid])).rows[0].n;
    const rows = (await db.query(
      `SELECT p.id,p.title,p.status,p.created_at,p.seller_id,
              (SELECT count(*)::int FROM product_variants v WHERE v.product_id=p.id AND v.deleted_at IS NULL) AS variant_count
         FROM products p WHERE p.deleted_at IS NULL AND ($1::uuid IS NULL OR p.seller_id=$1) ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`,
      [sid, pg.limit, pg.offset],
    )).rows;
    res.json(list(rows, total, pg));
  }));

  r.post("/seller/products", ...manage, h(async (req, res) => {
    const b = parse(productBody, req.body);
    const sid = await sellerIdFor(db, req.user!.id);
    const row = (await db.query(
      "INSERT INTO products(seller_id,category_id,title,description,status) VALUES ($1,$2,$3,$4,$5) RETURNING id,title,status",
      [sid, b.categoryId ?? null, b.title, b.description, b.status],
    )).rows[0];
    await audit(db, { actor: req.user!.id, action: "product.created", entityType: "product", entityId: row.id, requestId: String(req.id) });
    res.status(201).json({ data: row });
  }));

  r.patch("/seller/products/:id", ...manage, h(async (req, res) => {
    const p = await assertProduct(req, uuidParam(req, "id"));
    const b = parse(productPatch.partial(), req.body);
    const row = (await db.query(
      "UPDATE products SET title=COALESCE($2,title), description=COALESCE($3,description), category_id=COALESCE($4,category_id), status=COALESCE($5,status) WHERE id=$1 RETURNING id,title,status",
      [p.id, b.title ?? null, b.description ?? null, b.categoryId ?? null, b.status ?? null],
    )).rows[0];
    await audit(db, { actor: req.user!.id, action: "product.updated", entityType: "product", entityId: p.id, metadata: b, requestId: String(req.id) });
    res.json({ data: row });
  }));

  r.delete("/seller/products/:id", ...manage, h(async (req, res) => {
    const p = await assertProduct(req, uuidParam(req, "id"));
    await db.query("UPDATE products SET deleted_at=now(), status='archived' WHERE id=$1", [p.id]); // soft delete keeps order history intact
    await audit(db, { actor: req.user!.id, action: "product.deleted", entityType: "product", entityId: p.id, requestId: String(req.id) });
    res.status(204).end();
  }));

  r.get("/seller/products/:id", ...manage, h(async (req, res) => {
    const p = await assertProduct(req, uuidParam(req, "id"));
    const prod = (await db.query("SELECT id,title,description,status,category_id FROM products WHERE id=$1", [p.id])).rows[0];
    const variants = (await db.query("SELECT id,sku,name,attributes,price_cents,is_active FROM product_variants WHERE product_id=$1 AND deleted_at IS NULL ORDER BY created_at", [p.id])).rows;
    const images = (await db.query("SELECT id, '/api/v1/media/' || storage_key AS url FROM product_images WHERE product_id=$1 ORDER BY position", [p.id])).rows;
    res.json({ data: { ...prod, variants, images } });
  }));

  r.post("/seller/products/:id/variants", ...manage, h(async (req, res) => {
    const p = await assertProduct(req, uuidParam(req, "id"));
    const b = parse(variantBody, req.body);
    const row = (await db.query(
      "INSERT INTO product_variants(product_id,sku,name,attributes,price_cents,is_active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,sku,name,price_cents",
      [p.id, b.sku, b.name, JSON.stringify(b.attributes), b.priceCents, b.isActive],
    )).rows[0];
    await audit(db, { actor: req.user!.id, action: "variant.created", entityType: "variant", entityId: row.id, requestId: String(req.id) });
    res.status(201).json({ data: row });
  }));

  r.patch("/seller/variants/:id", ...manage, h(async (req, res) => {
    const v = await assertVariant(req, uuidParam(req, "id"));
    const b = parse(variantPatch.omit({ sku: true }).partial(), req.body);
    const row = (await db.query(
      "UPDATE product_variants SET name=COALESCE($2,name), attributes=COALESCE($3,attributes), price_cents=COALESCE($4,price_cents), is_active=COALESCE($5,is_active) WHERE id=$1 RETURNING id,sku,name,price_cents,is_active",
      [v.id, b.name ?? null, b.attributes ? JSON.stringify(b.attributes) : null, b.priceCents ?? null, b.isActive ?? null],
    )).rows[0];
    await audit(db, { actor: req.user!.id, action: "variant.updated", entityType: "variant", entityId: v.id, metadata: b, requestId: String(req.id) });
    res.json({ data: row });
  }));

  r.delete("/seller/variants/:id", ...manage, h(async (req, res) => {
    const v = await assertVariant(req, uuidParam(req, "id"));
    await db.query("UPDATE product_variants SET deleted_at=now(), is_active=false WHERE id=$1", [v.id]);
    res.status(204).end();
  }));

  r.post("/seller/products/:id/images", ...manage, upload.single("file"), h(async (req, res) => {
    const p = await assertProduct(req, uuidParam(req, "id"));
    if (!req.file) throw badRequest("Attach an image as multipart field 'file'");
    const type = await fileTypeFromBuffer(req.file.buffer); // sniff magic bytes; never trust client MIME/extension
    if (!type || !ALLOWED_IMAGES.has(type.mime)) throw unprocessable("UNSUPPORTED_FILE", "Only JPEG, PNG or WebP images are allowed");
    const key = `products/${p.id}/${randomUUID()}.${type.ext}`;
    await providers.storage.put(key, req.file.buffer);
    const row = (await db.query(
      "INSERT INTO product_images(product_id,storage_key,mime_type,size_bytes,position) VALUES ($1,$2,$3,$4,(SELECT count(*) FROM product_images WHERE product_id=$1)) RETURNING id",
      [p.id, key, type.mime, req.file.size],
    )).rows[0];
    res.status(201).json({ data: { id: row.id, url: `/api/v1/media/${key}` } });
  }));
  return r;
}
