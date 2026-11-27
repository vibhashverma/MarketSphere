import request from "supertest";
import { app, db, env, makeUser, authed, uniq } from "./helpers.js";
import { signPayload } from "../src/integrations/index.js";

export async function makeWarehouse() {
  const code = uniq("WH").toUpperCase();
  return (await db.query("INSERT INTO warehouses(name,code) VALUES ($1,$2) RETURNING id", [code, code])).rows[0].id as string;
}
export async function makeSeller(bps = 1000) {
  const user = await makeUser(["seller", "customer"], "Seller User");
  const sid = (await db.query("INSERT INTO sellers(owner_user_id,status,commission_bps) VALUES ($1,'active',$2) RETURNING id", [user.id, bps])).rows[0].id as string;
  const slug = uniq("store");
  await db.query("INSERT INTO seller_profiles(seller_id,store_name,slug) VALUES ($1,$2,$3)", [sid, "Store " + slug, slug]);
  return { ...user, sellerId: sid };
}
export async function makeProduct(sellerId: string, o: { price?: number; stock?: number; warehouseId?: string } = {}) {
  const pid = (await db.query("INSERT INTO products(seller_id,title,status) VALUES ($1,$2,'active') RETURNING id", [sellerId, "Product " + uniq("p")])).rows[0].id as string;
  const vid = (await db.query("INSERT INTO product_variants(product_id,sku,name,price_cents) VALUES ($1,$2,'Std',$3) RETURNING id", [pid, uniq("SKU").toUpperCase(), o.price ?? 1000])).rows[0].id as string;
  const wh = o.warehouseId ?? (await makeWarehouse());
  if ((o.stock ?? 10) > 0) await db.query("INSERT INTO inventory(variant_id,warehouse_id,on_hand) VALUES ($1,$2,$3)", [vid, wh, o.stock ?? 10]);
  return { productId: pid, variantId: vid, warehouseId: wh };
}
export const ADDRESS = { name: "Cora Customer", line1: "1 Test Street", city: "Testville", postalCode: "12345", country: "US" };

export async function addToCart(token: string, variantId: string, quantity = 1) {
  return request(app).post("/api/v1/cart/items").set(authed(token)).send({ variantId, quantity });
}
export function doCheckout(token: string, key = uniq("idem") + "-key-1234") {
  return request(app).post("/api/v1/checkout").set(authed(token)).set("Idempotency-Key", key).send({ shippingAddress: ADDRESS });
}
export async function buy(token: string, variantId: string, qty = 1) {
  await addToCart(token, variantId, qty);
  return doCheckout(token);
}
export async function payOrder(token: string, order: { payment: { id: string } }) {
  return request(app).post(`/api/v1/payments/${order.payment.id}/confirm`).set(authed(token)).send({ outcome: "succeeded" });
}
export function signedWebhook(path: string, body: object, opts: { secret?: string; ts?: number } = {}) {
  const raw = JSON.stringify(body);
  return request(app).post(path).set("Content-Type", "application/json").set("X-Signature", signPayload(opts.secret ?? env.WEBHOOK_SECRET, raw, opts.ts)).send(raw);
}
export const stockOf = async (variantId: string) =>
  (await db.query("SELECT COALESCE(sum(on_hand),0)::int AS on_hand, COALESCE(sum(reserved),0)::int AS reserved FROM inventory WHERE variant_id=$1", [variantId])).rows[0] as { on_hand: number; reserved: number };
