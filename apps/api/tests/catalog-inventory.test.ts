import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { app, db, makeUser, authed, uniq } from "./helpers.js";
import { makeSeller, makeProduct, makeWarehouse, buy, payOrder, stockOf } from "./fixtures.js";
import { bpsOf, percentOf, proportion } from "../src/lib/money.js";
import { canTransition } from "../src/modules/orders/state.js";
import { signPayload, verifySignature } from "../src/integrations/index.js";

afterAll(() => db.end());
const api = (m: "get" | "post" | "patch" | "delete", url: string, token?: string) => {
  const r = request(app)[m]("/api/v1" + url);
  return token ? r.set(authed(token)) : r;
};

describe("catalog discovery", () => {
  it("search, filter, sort and paginate with correct totals; hides draft/suspended/out-of-scope items", async () => {
    const seller = await makeSeller();
    const tag = uniq("zq").replace(/[^a-z0-9]/g, "");
    const mk = async (title: string, price: number, stock: number, status = "active") => {
      const p = await makeProduct(seller.sellerId, { price, stock });
      await db.query("UPDATE products SET title=$2, status=$3 WHERE id=$1", [p.productId, `${tag} ${title}`, status]);
      return p;
    };
    await mk("Cheap widget", 500, 5);
    await mk("Mid widget", 1500, 0); // out of stock
    await mk("Pricey widget", 9000, 5);
    await mk("Draft widget", 700, 5, "draft");
    const all = await api("get", `/products?q=${tag}&sort=price_asc`);
    expect(all.body.meta.total).toBe(3);
    expect(all.body.data.map((p: { min_price: number }) => p.min_price)).toEqual([500, 1500, 9000]);
    expect((await api("get", `/products?q=${tag}&minPrice=1000&maxPrice=2000`)).body.data).toHaveLength(1);
    expect((await api("get", `/products?q=${tag}&inStock=true`)).body.meta.total).toBe(2);
    const p1 = await api("get", `/products?q=${tag}&pageSize=2&page=2&sort=price_asc`);
    expect(p1.body.data).toHaveLength(1);
    expect(p1.body.meta).toMatchObject({ page: 2, pageSize: 2, total: 3 });
    expect((await api("get", "/products?pageSize=1000")).status).toBe(400);
    expect((await api("get", "/products?sort=hax")).status).toBe(400);
    // suspended seller's products disappear from storefront
    await db.query("UPDATE sellers SET status='suspended' WHERE id=$1", [seller.sellerId]);
    expect((await api("get", `/products?q=${tag}`)).body.meta.total).toBe(0);
    await db.query("UPDATE sellers SET status='active' WHERE id=$1", [seller.sellerId]);
  });

  it("product detail exposes variants/availability but never drafts", async () => {
    const seller = await makeSeller();
    const p = await makeProduct(seller.sellerId, { stock: 7, price: 1234 });
    const d = await api("get", `/products/${p.productId}`);
    expect(d.status).toBe(200);
    expect(d.body.data.variants[0]).toMatchObject({ price_cents: 1234, available: 7 });
    await db.query("UPDATE products SET status='draft' WHERE id=$1", [p.productId]);
    expect((await api("get", `/products/${p.productId}`)).status).toBe(404);
  });

  it("seller product CRUD validates input and enforces unique SKU", async () => {
    const seller = await makeSeller();
    expect((await api("post", "/seller/products", seller.token).send({ title: "x" })).status).toBe(400);
    const p = await api("post", "/seller/products", seller.token).send({ title: "Great Lamp", status: "active" });
    expect(p.status).toBe(201);
    const sku = uniq("LMP").toUpperCase();
    expect((await api("post", `/seller/products/${p.body.data.id}/variants`, seller.token).send({ sku, name: "Std", priceCents: 1999 })).status).toBe(201);
    expect((await api("post", `/seller/products/${p.body.data.id}/variants`, seller.token).send({ sku, name: "Dup", priceCents: 1 })).status).toBe(409);
    expect((await api("post", `/seller/products/${p.body.data.id}/variants`, seller.token).send({ sku: "bad sku!", name: "Bad", priceCents: 1 })).status).toBe(400);
    expect((await api("post", `/seller/products/${p.body.data.id}/variants`, seller.token).send({ sku: uniq("N"), name: "Neg", priceCents: -5 })).status).toBe(400);
    expect((await api("delete", `/seller/products/${p.body.data.id}`, seller.token)).status).toBe(204);
    expect((await api("get", `/products/${p.body.data.id}`)).status).toBe(404);
  });
});

describe("inventory management", () => {
  it("adjustments are idempotent, ledgered, and cannot break the reserved<=on_hand invariant", async () => {
    const seller = await makeSeller();
    const p = await makeProduct(seller.sellerId, { stock: 3 });
    const adj = (delta: number, key: string) => api("post", "/inventory/adjustments", seller.token).set("Idempotency-Key", key).send({ variantId: p.variantId, warehouseId: p.warehouseId, delta, reason: "cycle count", kind: "adjustment" });
    const key = "adj-" + uniq("k");
    const [a, b] = await Promise.all([adj(5, key), adj(5, key)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect((await stockOf(p.variantId)).on_hand).toBe(8);
    expect((await adj(-100, "adj-" + uniq("k"))).status).toBe(422);
    expect((await adj(0, "adj-" + uniq("k"))).status).toBe(400);
    expect((await api("post", "/inventory/adjustments", seller.token).send({})).status).toBe(400);
    // reserve 3 via a purchase, then try to cut below reserved
    const cust = await makeUser();
    await buy(cust.token, p.variantId, 3);
    expect((await adj(-6, "adj-" + uniq("k"))).status).toBe(422);
    expect((await stockOf(p.variantId))).toEqual({ on_hand: 8, reserved: 3 });
    const ledger = await api("get", `/inventory/ledger?variantId=${p.variantId}`, seller.token);
    expect(ledger.body.data.map((l: { movement: string }) => l.movement)).toEqual(expect.arrayContaining(["reserve", "adjustment"]));
    // ledger is append-only
    await expect(db.query("UPDATE stock_ledger SET qty = 999 WHERE variant_id=$1", [p.variantId])).rejects.toThrow(/append-only/);
    await expect(db.query("DELETE FROM audit_logs")).rejects.toThrow(/append-only/);
    // sum(ledger) reconciles with on_hand + (reserved handled separately)
    const sum = (await db.query("SELECT COALESCE(sum(qty) FILTER (WHERE movement IN ('receipt','adjustment','consume','return_restock','transfer_in','transfer_out')),0)::int AS s FROM stock_ledger WHERE variant_id=$1", [p.variantId])).rows[0].s;
    expect(sum).toBe(5); // seed stock bypasses ledger in fixtures; +5 adjustment recorded
  });

  it("warehouse transfers move stock atomically and refuse to move reserved units", async () => {
    const seller = await makeSeller();
    const wh = await makeUser(["warehouse"]);
    const p = await makeProduct(seller.sellerId, { stock: 4 });
    const dest = await makeWarehouse();
    const xfer = (q: number, k: string) => api("post", "/inventory/transfers", wh.token).set("Idempotency-Key", k).send({ variantId: p.variantId, fromWarehouseId: p.warehouseId, toWarehouseId: dest, quantity: q });
    const k = "xfer-" + uniq("k");
    expect((await xfer(2, k)).status).toBe(201);
    expect((await xfer(2, k)).status).toBe(200); // replay
    expect((await db.query("SELECT on_hand FROM inventory WHERE variant_id=$1 AND warehouse_id=$2", [p.variantId, dest])).rows[0].on_hand).toBe(2);
    expect((await xfer(5, "xfer-" + uniq("k"))).status).toBe(422);
    expect((await stockOf(p.variantId)).on_hand).toBe(4);
  });
});

describe("pure logic", () => {
  it("money math is integer-exact with half-up rounding", () => {
    expect(bpsOf(999, 1000)).toBe(100); // 99.9 -> 100
    expect(bpsOf(995, 1000)).toBe(100); // 99.5 -> 100 (half up)
    expect(bpsOf(994, 1000)).toBe(99);
    expect(percentOf(1999, 10)).toBe(200);
    expect(proportion(3000, 8000, 10000)).toBe(2400);
    expect(proportion(1, 1, 0)).toBe(0);
  });
  it("order state machine allows only declared transitions", () => {
    expect(canTransition("pending_payment", "paid")).toBe(true);
    expect(canTransition("paid", "delivered")).toBe(false);
    expect(canTransition("cancelled", "paid")).toBe(false);
    expect(canTransition("expired", "paid")).toBe(false);
    expect(canTransition("shipped", "cancelled")).toBe(false);
    expect(canTransition("returned", "delivered")).toBe(false);
  });
  it("webhook signatures: valid, tampered, stale, malformed", () => {
    const body = '{"a":1}';
    const sig = signPayload("s3cretsecret", body);
    expect(verifySignature("s3cretsecret", body, sig)).toBe(true);
    expect(verifySignature("s3cretsecret", '{"a":2}', sig)).toBe(false);
    expect(verifySignature("other-secret", body, sig)).toBe(false);
    expect(verifySignature("s3cretsecret", body, signPayload("s3cretsecret", body, 1))).toBe(false);
    expect(verifySignature("s3cretsecret", body, "garbage")).toBe(false);
    expect(verifySignature("s3cretsecret", body, undefined)).toBe(false);
  });
});

describe("reporting and notifications", () => {
  it("admin overview and seller summary reflect paid orders; notifications are per-user", async () => {
    const seller = await makeSeller();
    const admin = await makeUser(["admin"]);
    const cust = await makeUser();
    const { variantId } = await makeProduct(seller.sellerId, { price: 2000 });
    const order = (await buy(cust.token, variantId)).body.data;
    await payOrder(cust.token, order);
    const ov = await api("get", "/admin/reports/overview", admin.token);
    expect(ov.status).toBe(200);
    expect(ov.body.data.kpi.orders_30d).toBeGreaterThan(0);
    const sum = await api("get", "/seller/reports/summary", seller.token);
    expect(sum.body.data).toMatchObject({ gross_cents: 2000, orders: 1, units: 1 });
    const n = await api("get", "/notifications", cust.token);
    expect(n.body.data.some((x: { kind: string }) => x.kind === "order.paid")).toBe(true);
    expect(n.body.unread).toBeGreaterThan(0);
    expect((await api("get", "/notifications", seller.token)).body.data.some((x: { kind: string }) => x.kind === "order.paid")).toBe(false);
    await api("post", "/notifications/read-all", cust.token).expect(204);
    expect((await api("get", "/notifications", cust.token)).body.unread).toBe(0);
  });
  it("disputes: only parties and staff can see; seller reply moves status; staff resolve", async () => {
    const seller = await makeSeller();
    const other = await makeSeller();
    const support = await makeUser(["support"]);
    const cust = await makeUser();
    const { variantId } = await makeProduct(seller.sellerId);
    const order = (await buy(cust.token, variantId)).body.data;
    const d = await api("post", "/disputes", cust.token).send({ orderId: order.id, subject: "Item not as described", message: "Please help" });
    expect(d.status).toBe(201);
    expect((await api("get", `/disputes/${d.body.data.id}`, other.token)).status).toBe(404);
    expect((await api("get", `/disputes/${d.body.data.id}`, seller.token)).status).toBe(200);
    await api("post", `/disputes/${d.body.data.id}/messages`, seller.token).send({ body: "We will check" }).expect(201);
    expect((await api("get", `/disputes/${d.body.data.id}`, support.token)).body.data.status).toBe("seller_responded");
    expect((await api("post", `/disputes/${d.body.data.id}/resolve`, seller.token).send({ outcome: "seller", note: "mine" })).status).toBe(403);
    expect((await api("post", `/disputes/${d.body.data.id}/resolve`, support.token).send({ outcome: "customer", note: "refund approved" })).status).toBe(200);
    expect((await api("post", `/disputes/${d.body.data.id}/messages`, cust.token).send({ body: "thanks" })).status).toBe(409);
  });
});

describe("partial updates", () => {
  it("PATCH changes only the supplied fields (schema defaults never overwrite stored values)", async () => {
    const seller = await makeSeller();
    const p = await api("post", "/seller/products", seller.token).send({ title: "Keep Me", description: "original text", status: "active" });
    const v = await api("post", `/seller/products/${p.body.data.id}/variants`, seller.token)
      .send({ sku: uniq("PAT").toUpperCase(), name: "Std", priceCents: 1000, attributes: { color: "red" }, isActive: false });
    expect((await api("patch", `/seller/products/${p.body.data.id}`, seller.token).send({ title: "Renamed" })).status).toBe(200);
    expect((await api("patch", `/seller/variants/${v.body.data.id}`, seller.token).send({ priceCents: 1200 })).status).toBe(200);
    const prod = (await db.query("SELECT title,description,status FROM products WHERE id=$1", [p.body.data.id])).rows[0];
    expect(prod).toEqual({ title: "Renamed", description: "original text", status: "active" });
    const variant = (await db.query("SELECT price_cents,attributes,is_active FROM product_variants WHERE id=$1", [v.body.data.id])).rows[0];
    expect(variant).toEqual({ price_cents: 1200, attributes: { color: "red" }, is_active: false });
  });
});
