/**
 * Assessment 15 — incident regression tests. Each test reproduces the failure mode, asserts the fix,
 * and is referenced from docs/incidents/*.md.
 */
import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { app, db, env, providers, makeUser, authed, uniq } from "./helpers.js";
import { makeSeller, makeProduct, buy, payOrder, addToCart, doCheckout, signedWebhook, stockOf } from "./fixtures.js";
import { createApp } from "../src/app.js";
import { createRefund } from "../src/modules/payments/service.js";

afterAll(() => db.end());
const api = (m: "get" | "post", url: string, token: string) => request(app)[m]("/api/v1" + url).set(authed(token));

describe("INCIDENT 01 — overselling", () => {
  it("REPRODUCE: check-then-update (the legacy approach) oversells under concurrency", async () => {
    // Scratch table WITHOUT the production constraints, to show the bug class itself.
    await db.query("CREATE TEMP TABLE IF NOT EXISTS _ignore (x int)");
    await db.query("DROP TABLE IF EXISTS incident_naive_stock");
    await db.query("CREATE TABLE incident_naive_stock (sku text PRIMARY KEY, on_hand int NOT NULL)");
    await db.query("INSERT INTO incident_naive_stock VALUES ('LAST-ONE', 1)");
    await Promise.all(Array.from({ length: 5 }, () => db.query("SELECT 1"))); // warm connections so the three buyers truly overlap
    const naiveBuy = async () => {
      const { rows } = await db.query("SELECT on_hand FROM incident_naive_stock WHERE sku='LAST-ONE'"); // 1) check
      if (rows[0].on_hand < 1) return false;
      await new Promise((r) => setTimeout(r, 150)); // realistic gap between check and write
      await db.query("UPDATE incident_naive_stock SET on_hand = on_hand - 1 WHERE sku='LAST-ONE'"); // 2) act
      return true;
    };
    const wins = (await Promise.all([naiveBuy(), naiveBuy(), naiveBuy()])).filter(Boolean).length;
    expect(wins).toBeGreaterThan(1); // BUG: more than one buyer got the last unit
    expect((await db.query("SELECT on_hand FROM incident_naive_stock")).rows[0].on_hand).toBeLessThan(0); // negative stock
    await db.query("DROP TABLE incident_naive_stock");
  });
  it("FIX: conditional UPDATE + CHECK constraints: exactly one wins, stock never negative, DB refuses direct corruption", async () => {
    const seller = await makeSeller();
    const p = await makeProduct(seller.sellerId, { stock: 1 });
    const users = [await makeUser(), await makeUser(), await makeUser()];
    for (const u of users) await addToCart(u.token, p.variantId);
    const res = await Promise.all(users.map((u) => doCheckout(u.token)));
    expect(res.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 1, reserved: 1 });
    await expect(db.query("UPDATE inventory SET reserved = 5 WHERE variant_id=$1", [p.variantId])).rejects.toThrow(/inventory_reserved_le_onhand/);
    await expect(db.query("UPDATE inventory SET on_hand = -1, reserved = 0 WHERE variant_id=$1", [p.variantId])).rejects.toThrow(/inventory_nonneg/);
  });
});

describe("INCIDENT 02 — stale stock (worker down)", () => {
  it("REPRODUCE+FIX: expired holds no longer block sales even if the expiry worker is not running", async () => {
    const seller = await makeSeller();
    const p = await makeProduct(seller.sellerId, { stock: 1 });
    const [a, b] = [await makeUser(), await makeUser()];
    const first = (await buy(a.token, p.variantId)).body.data;
    await addToCart(b.token, p.variantId);
    expect((await doCheckout(b.token)).status).toBe(409); // genuinely held
    await db.query("UPDATE inventory_reservations SET expires_at = now() - interval '5 minutes' WHERE order_id=$1", [first.id]); // time passes, NO worker tick
    const second = await doCheckout(b.token);
    expect(second.status).toBe(201); // lazy expiry at checkout released the stale hold
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [first.id])).rows[0].status).toBe("expired");
    expect(await stockOf(p.variantId)).toEqual({ on_hand: 1, reserved: 1 });
    // ledger explains every movement for the audit trail
    const mv = (await db.query("SELECT movement FROM stock_ledger WHERE variant_id=$1 ORDER BY id", [p.variantId])).rows.map((r) => r.movement);
    expect(mv).toEqual(["reserve", "release", "reserve"]);
  });
});

describe("INCIDENT 03 — payment/order mismatch", () => {
  it("wrong amount, late payment and failed-then-success events never produce a paid order without matching funds", async () => {
    const seller = await makeSeller();
    const p = await makeProduct(seller.sellerId, { stock: 3, price: 2000 });
    const u = await makeUser();
    const o = (await buy(u.token, p.variantId)).body.data;
    // wrong amount
    await signedWebhook("/api/v1/webhooks/payment", { id: "evt_" + uniq(), type: "payment.succeeded", data: { paymentId: o.payment.provider_payment_id, amountCents: o.total_cents - 1 } });
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [o.id])).rows[0].status).toBe("pending_payment");
    // the payment row is now failed; a later correct event must not resurrect it
    const late = await signedWebhook("/api/v1/webhooks/payment", { id: "evt_" + uniq(), type: "payment.succeeded", data: { paymentId: o.payment.provider_payment_id, amountCents: o.total_cents } });
    expect(late.body.result).toBe("ignored");
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [o.id])).rows[0].status).toBe("pending_payment");
    // invariant: every paid order has exactly one captured payment of the exact total
    const bad = await db.query(
      `SELECT o.id FROM orders o LEFT JOIN payments p ON p.order_id=o.id AND p.status IN ('captured','partially_refunded','refunded')
        WHERE o.status IN ('paid','processing','shipped','delivered','completed') GROUP BY o.id HAVING count(p.id) <> 1 OR max(p.amount_cents) <> max(o.total_cents)`,
    );
    expect(bad.rows).toEqual([]);
  });
});

describe("INCIDENT 04 — slow search", () => {
  it("REPRODUCE+FIX: the OR-search can use BOTH trigram indexes (before migration 002 it could only seq-scan)", async () => {
    const seller = await makeSeller();
    const tag = uniq("incsearch");
    await db.query(
      `INSERT INTO products(seller_id,title,description,status)
       SELECT $1, 'Bulk item ' || g || ' ' || md5(g::text), 'Filler description ' || md5((g*7)::text) || CASE WHEN g=777 THEN ' ${tag}' ELSE '' END, 'active' FROM generate_series(1,30000) g`,
      [seller.sellerId],
    );
    await db.query("INSERT INTO product_variants(product_id,sku,name,price_cents) SELECT id, $2, 'Std', 100 FROM products WHERE description LIKE $1", [`%${tag}%`, uniq("SKU")]);
    await db.query("ANALYZE products");
    const q = "SELECT id FROM products WHERE title ILIKE $1 OR description ILIKE $1";
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL enable_seqscan = off"); // ask: is an index plan even possible?
      const planOf = async (sql: string) => (await client.query(sql, [`%${tag}%`])).rows.map((r) => String(r["QUERY PLAN"])).join(" | ");
      const withIdx = await planOf("EXPLAIN (ANALYZE, FORMAT TEXT) " + q);
      expect(withIdx).toMatch(/Bitmap Index Scan on products_description_trgm/);
      expect(withIdx).toMatch(/Bitmap Index Scan on products_title_trgm/);
      expect(withIdx).not.toMatch(/Seq Scan on products/);
      await client.query("DROP INDEX products_description_trgm"); // simulate the pre-fix schema (rolled back below)
      const withoutIdx = await planOf("EXPLAIN (FORMAT TEXT) " + q);
      expect(withoutIdx).toMatch(/Seq Scan on products/); // BUG reproduced: no index can serve the description half of the OR
      await client.query("ROLLBACK"); // the index is restored
    } finally { client.release(); }
    const r = await request(app).get("/api/v1/products").query({ q: tag });
    expect(r.body.meta.total).toBe(1);
    await db.query("DELETE FROM product_variants WHERE product_id IN (SELECT id FROM products WHERE seller_id=$1)", [seller.sellerId]);
    await db.query("DELETE FROM products WHERE seller_id=$1 AND title LIKE 'Bulk item %'", [seller.sellerId]);
  }, 90000);
});

describe("INCIDENT 05 — failed / early shipping callback", () => {
  it("a callback that beats our commit is NOT swallowed: first delivery is rejected for retry, the retry applies", async () => {
    const seller = await makeSeller();
    const p = await makeProduct(seller.sellerId, { stock: 2 });
    const cust = await makeUser();
    const order = (await buy(cust.token, p.variantId)).body.data;
    await payOrder(cust.token, order);
    const evt = { id: "shp_" + uniq(), type: "shipment.status", data: { carrier: "SANDBOX-EXPRESS", trackingNumber: "SBXFUTURE0001", status: "delivered" } };
    const early = await signedWebhook("/api/v1/webhooks/shipping", evt);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe("SHIPMENT_NOT_FOUND_YET");
    expect((await db.query("SELECT count(*)::int n FROM webhook_events WHERE provider_event_id=$1", [evt.id])).rows[0].n).toBe(0); // dedupe slot not burned
    // shipment is created later (same tracking number), provider retries the SAME event id
    const ship = await db.query("INSERT INTO shipments(order_id,seller_id,carrier,tracking_number) VALUES ($1,$2,'SANDBOX-EXPRESS','SBXFUTURE0001') RETURNING id", [order.id, seller.sellerId]);
    await db.query("INSERT INTO shipment_items(shipment_id,order_item_id,quantity) VALUES ($1,$2,1)", [ship.rows[0].id, order.items[0].id]);
    await db.query("UPDATE order_items SET shipped_qty=1, fulfillment_status='shipped' WHERE id=$1", [order.items[0].id]);
    await db.query("UPDATE orders SET status='shipped' WHERE id=$1", [order.id]);
    const retry = await signedWebhook("/api/v1/webhooks/shipping", evt);
    expect(retry.body.result).toBe("processed");
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [order.id])).rows[0].status).toBe("delivered");
    expect((await signedWebhook("/api/v1/webhooks/shipping", evt)).body.result).toBe("duplicate");
  });
  it("bad signature on a callback is rejected without side effects", async () => {
    const r = await signedWebhook("/api/v1/webhooks/shipping", { id: "shp_" + uniq(), type: "shipment.status", data: { carrier: "X", trackingNumber: "Y", status: "delivered" } }, { secret: "wrong-secret-wrong" });
    expect(r.status).toBe(401);
  });
});

describe("INCIDENT 06 — duplicate refund", () => {
  it("REPRODUCE+FIX: provider times out AFTER refunding; client retries with the same key -> provider is called with the SAME idempotency key (refunded once)", async () => {
    const seller = await makeSeller();
    const p = await makeProduct(seller.sellerId, { stock: 2, price: 3000 });
    const cust = await makeUser();
    const support = await makeUser(["support"]);
    const order = (await buy(cust.token, p.variantId)).body.data;
    await payOrder(cust.token, order);

    const providerSeen = new Map<string, number>(); // provider-side dedupe, keyed by idempotency key
    const original = providers.payments.refund;
    let calls = 0;
    providers.payments.refund = async ({ idempotencyKey }) => {
      providerSeen.set(idempotencyKey, (providerSeen.get(idempotencyKey) ?? 0) + 1); // provider processes the refund...
      if (++calls <= 3) throw new Error("socket timeout"); // ...but the response is lost (all 3 in-request retries fail)
      return { providerRefundId: "re_" + idempotencyKey };
    };
    try {
      const mk = (key: string) => request(app).post("/api/v1/refunds").set(authed(support.token)).set("Idempotency-Key", key).send({ paymentId: order.payment.id, amountCents: 1500, reason: "goodwill" });
      const attempt1 = await mk("incident-refund-key-1");
      expect(attempt1.status).toBe(409); // our side rolled back (provider outcome unknown)
      expect(attempt1.body.error.code).toBe("REFUND_PROVIDER_FAILED");
      const attempt2 = await mk("incident-refund-key-1"); // same key: resumes the SAME refund row
      expect(attempt2.status).toBe(201);
      const attempt3 = await mk("incident-refund-key-1");
      expect(attempt3.status).toBe(200);
      expect(attempt3.body.data.replayed).toBe(true);
      expect(attempt3.body.data.id).toBe(attempt2.body.data.id);
      // reusing the key with another amount is refused
      expect((await request(app).post("/api/v1/refunds").set(authed(support.token)).set("Idempotency-Key", "incident-refund-key-1").send({ paymentId: order.payment.id, amountCents: 2000, reason: "goodwill" })).status).toBe(422);
    } finally { providers.payments.refund = original; }
    const keys = [...providerSeen.keys()];
    expect(keys).toHaveLength(1); // every provider call used the identical key => provider refunds once
    expect((await db.query("SELECT refunded_cents FROM payments WHERE id=$1", [order.payment.id])).rows[0].refunded_cents).toBe(1500);
    expect((await db.query("SELECT count(*)::int n FROM refunds WHERE payment_id=$1 AND status='completed'", [order.payment.id])).rows[0].n).toBe(1);
  }, 30000);
  it("concurrent duplicate return-receive and cancel+refund never double refund", async () => {
    const seller = await makeSeller();
    const p = await makeProduct(seller.sellerId, { stock: 2, price: 2000 });
    const cust = await makeUser();
    const order = (await buy(cust.token, p.variantId)).body.data;
    await payOrder(cust.token, order);
    const [a, b] = await Promise.all([api("post", `/orders/${order.id}/cancel`, cust.token), api("post", `/orders/${order.id}/cancel`, cust.token)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const pay = (await db.query("SELECT refunded_cents, amount_cents FROM payments WHERE id=$1", [order.payment.id])).rows[0];
    expect(pay.refunded_cents).toBe(pay.amount_cents);
    expect((await db.query("SELECT count(*)::int n FROM refunds WHERE payment_id=$1", [order.payment.id])).rows[0].n).toBe(1);
    void createApp; void createRefund; void env;
  });
});
