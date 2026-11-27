import { Router } from "express";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { withTx, type Q } from "../../db.js";
import { notFound, unprocessable } from "../../errors.js";
import { h, parse, uuidParam } from "../../lib/http.js";
import { applyDiscount } from "../../lib/discounts.js";
import { authenticate, requirePerm } from "../../middleware/auth.js";

const addSchema = z.object({ variantId: z.string().uuid(), quantity: z.number().int().min(1).max(99) });
const patchSchema = z.object({ quantity: z.number().int().min(1).max(99) });
const codeSchema = z.object({ code: z.string().trim().min(2).max(40) });

export async function getOrCreateCart(q: Q, userId: string): Promise<string> {
  const ins = await q.query("INSERT INTO carts(user_id) VALUES ($1) ON CONFLICT (user_id) WHERE status='active' DO NOTHING RETURNING id", [userId]);
  if (ins.rows[0]) return ins.rows[0].id;
  return (await q.query("SELECT id FROM carts WHERE user_id=$1 AND status='active'", [userId])).rows[0].id;
}

export async function cartView(q: Q, userId: string) {
  const cartId = await getOrCreateCart(q, userId);
  const cart = (await q.query("SELECT id, discount_code FROM carts WHERE id=$1", [cartId])).rows[0];
  const { rows } = await q.query(
    `SELECT ci.id, ci.variant_id, ci.quantity, v.name AS variant_name, v.sku, v.price_cents, v.is_active AS variant_active,
            p.id AS product_id, p.title, p.status AS product_status, p.seller_id, sp.store_name,
            COALESCE((SELECT sum(on_hand - reserved) FROM inventory i WHERE i.variant_id=v.id),0)::int AS available
       FROM cart_items ci JOIN product_variants v ON v.id=ci.variant_id JOIN products p ON p.id=v.product_id
       JOIN seller_profiles sp ON sp.seller_id=p.seller_id WHERE ci.cart_id=$1 ORDER BY ci.id`,
    [cartId],
  );
  const items = rows.map((r) => ({ ...r, lineCents: r.price_cents * r.quantity, purchasable: r.variant_active && r.product_status === "active" && r.available >= r.quantity }));
  const subtotal = items.reduce((s, i) => s + i.lineCents, 0);
  let discountCents = 0;
  let discountError: string | undefined;
  if (cart.discount_code) {
    try {
      discountCents = (await applyDiscount(q, { code: cart.discount_code, userId, lines: items.map((i) => ({ sellerId: i.seller_id, lineCents: i.lineCents })) })).amountCents;
    } catch (e) {
      discountError = (e as Error).message;
    }
  }
  return { id: cartId, items, subtotalCents: subtotal, discountCode: cart.discount_code, discountCents, discountError, totalCents: subtotal - discountCents };
}

export function cartRoutes(ctx: Ctx) {
  const r = Router();
  const { db, env } = ctx;
  r.use(authenticate(env.JWT_ACCESS_SECRET), requirePerm("cart:use"));

  r.get("/", h(async (req, res) => res.json({ data: await cartView(db, req.user!.id) })));

  r.post("/items", h(async (req, res) => {
    const b = parse(addSchema, req.body);
    const v = (await db.query(
      "SELECT v.id FROM product_variants v JOIN products p ON p.id=v.product_id JOIN sellers s ON s.id=p.seller_id WHERE v.id=$1 AND v.is_active AND v.deleted_at IS NULL AND p.status='active' AND p.deleted_at IS NULL AND s.status='active'",
      [b.variantId],
    )).rows[0];
    if (!v) throw notFound("Product variant not available");
    await withTx(db, async (tx) => {
      const cartId = await getOrCreateCart(tx, req.user!.id);
      const cur = (await tx.query("SELECT quantity FROM cart_items WHERE cart_id=$1 AND variant_id=$2", [cartId, b.variantId])).rows[0];
      const qty = Math.min(99, (cur?.quantity ?? 0) + b.quantity);
      await tx.query(
        "INSERT INTO cart_items(cart_id,variant_id,quantity) VALUES ($1,$2,$3) ON CONFLICT (cart_id,variant_id) DO UPDATE SET quantity=$3",
        [cartId, b.variantId, qty],
      );
      await tx.query("UPDATE carts SET updated_at=now() WHERE id=$1", [cartId]);
    });
    res.status(201).json({ data: await cartView(db, req.user!.id) });
  }));

  r.patch("/items/:id", h(async (req, res) => {
    const b = parse(patchSchema, req.body);
    const upd = await db.query(
      "UPDATE cart_items ci SET quantity=$3 FROM carts c WHERE ci.id=$1 AND ci.cart_id=c.id AND c.user_id=$2 AND c.status='active'",
      [uuidParam(req, "id"), req.user!.id, b.quantity],
    );
    if (upd.rowCount === 0) throw notFound("Cart item not found");
    res.json({ data: await cartView(db, req.user!.id) });
  }));

  r.delete("/items/:id", h(async (req, res) => {
    const del = await db.query("DELETE FROM cart_items ci USING carts c WHERE ci.id=$1 AND ci.cart_id=c.id AND c.user_id=$2 AND c.status='active'", [uuidParam(req, "id"), req.user!.id]);
    if (del.rowCount === 0) throw notFound("Cart item not found");
    res.json({ data: await cartView(db, req.user!.id) });
  }));

  r.delete("/", h(async (req, res) => {
    await db.query("DELETE FROM cart_items WHERE cart_id IN (SELECT id FROM carts WHERE user_id=$1 AND status='active')", [req.user!.id]);
    res.json({ data: await cartView(db, req.user!.id) });
  }));

  r.post("/discount", h(async (req, res) => {
    const { code } = parse(codeSchema, req.body);
    const view = await cartView(db, req.user!.id);
    if (!view.items.length) throw unprocessable("CART_EMPTY", "Cart is empty");
    await applyDiscount(db, { code, userId: req.user!.id, lines: view.items.map((i) => ({ sellerId: i.seller_id, lineCents: i.lineCents })) }); // throws if invalid
    await db.query("UPDATE carts SET discount_code=upper($2) WHERE id=$1", [view.id, code]);
    res.json({ data: await cartView(db, req.user!.id) });
  }));
  r.delete("/discount", h(async (req, res) => {
    await db.query("UPDATE carts SET discount_code=NULL WHERE user_id=$1 AND status='active'", [req.user!.id]);
    res.json({ data: await cartView(db, req.user!.id) });
  }));
  return r;
}
