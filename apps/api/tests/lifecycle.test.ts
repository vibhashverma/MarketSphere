import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { app, db, env, providers, makeUser, authed, uniq } from "./helpers.js";
import { makeSeller, makeProduct, buy, payOrder, signedWebhook, stockOf, addToCart, doCheckout } from "./fixtures.js";
import { runSettlements } from "../src/modules/settlements/routes.js";
import { runOneJob } from "../src/jobs/runner.js";

afterAll(() => db.end());
const api = (m: "get" | "post" | "patch" | "delete", url: string, token: string) => request(app)[m]("/api/v1" + url).set(authed(token));

describe("order lifecycle: pay -> pack -> partial ship -> deliver -> review -> return -> refund -> settle", () => {
  it("runs end-to-end with correct money, stock, commission and states", async () => {
    const seller = await makeSeller(1000); // 10%
    const wh = await makeUser(["warehouse"]);
    const support = await makeUser(["support"]);
    const admin = await makeUser(["admin"]);
    const cust = await makeUser();
    const { variantId, productId } = await makeProduct(seller.sellerId, { stock: 10, price: 3000 });

    const co = await buy(cust.token, variantId, 3); // subtotal 9000, free shipping
    expect(co.status).toBe(201);
    const order = co.body.data;
    expect(order.total_cents).toBe(9000);
    expect(order.status).toBe("pending_payment");

    // cannot ship/pack unpaid orders
    const item = order.items[0];
    expect((await api("post", `/orders/${order.id}/items/${item.id}/pack`, seller.token)).status).toBe(409);

    expect((await payOrder(cust.token, order)).body.data.orderStatus).toBe("paid");
    expect(await stockOf(variantId)).toEqual({ on_hand: 7, reserved: 0 });
    const c = (await db.query("SELECT commission_cents, gross_cents FROM commissions WHERE order_item_id=$1", [item.id])).rows[0];
    expect(c).toMatchObject({ gross_cents: 9000, commission_cents: 900 });

    expect((await api("post", `/orders/${order.id}/items/${item.id}/pack`, seller.token)).status).toBe(200);
    // partial shipment: 2 of 3
    const s1 = await api("post", `/orders/${order.id}/shipments`, seller.token).send({ items: [{ orderItemId: item.id, quantity: 2 }] });
    expect(s1.status).toBe(201);
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [order.id])).rows[0].status).toBe("partially_shipped");
    // over-shipment rejected
    const over = await api("post", `/orders/${order.id}/shipments`, seller.token).send({ items: [{ orderItemId: item.id, quantity: 2 }] });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe("OVER_SHIPMENT");
    const s2 = await api("post", `/orders/${order.id}/shipments`, wh.token).send({ items: [{ orderItemId: item.id, quantity: 1 }] });
    expect(s2.status).toBe(201);
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [order.id])).rows[0].status).toBe("shipped");

    // shipping webhooks: delivered for both shipments; duplicate + stale events are harmless
    const ships = (await db.query("SELECT carrier, tracking_number FROM shipments WHERE order_id=$1", [order.id])).rows;
    for (const s of ships) {
      const evt = { id: "shp_" + uniq(), type: "shipment.status", data: { carrier: s.carrier, trackingNumber: s.tracking_number, status: "delivered" } };
      expect((await signedWebhook("/api/v1/webhooks/shipping", evt)).body.result).toBe("processed");
      expect((await signedWebhook("/api/v1/webhooks/shipping", evt)).body.result).toBe("duplicate");
      const stale = { id: "shp_" + uniq(), type: "shipment.status", data: { carrier: s.carrier, trackingNumber: s.tracking_number, status: "in_transit" } };
      expect((await signedWebhook("/api/v1/webhooks/shipping", stale)).body.result).toBe("ignored");
    }
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [order.id])).rows[0].status).toBe("delivered");
    expect((await db.query("SELECT status FROM shipments WHERE order_id=$1 LIMIT 1", [order.id])).rows[0].status).toBe("delivered");

    // verified-buyer review, one per item
    const rv = await api("post", `/products/${productId}/reviews`, cust.token).send({ orderItemId: item.id, rating: 4, body: "Good" });
    expect(rv.status).toBe(201);
    expect((await api("post", `/products/${productId}/reviews`, cust.token).send({ orderItemId: item.id, rating: 1 })).status).toBe(409);
    const prod = await request(app).get(`/api/v1/products/${productId}`);
    expect(Number(prod.body.data.rating_avg)).toBe(4);
    const stranger = await makeUser();
    expect((await api("post", `/products/${productId}/reviews`, stranger.token).send({ orderItemId: item.id, rating: 5 })).status).toBe(404);

    // return 1 of 3, rejected over-quantity
    expect((await api("post", "/returns", cust.token).send({ orderId: order.id, reason: "defective", items: [{ orderItemId: item.id, quantity: 4 }] })).status).toBe(422);
    const ret = await api("post", "/returns", cust.token).send({ orderId: order.id, reason: "defective", items: [{ orderItemId: item.id, quantity: 1 }] });
    expect(ret.status).toBe(201);
    expect((await api("post", `/returns/${ret.body.data.id}/receive`, wh.token)).status).toBe(409); // not approved yet
    expect((await api("post", `/returns/${ret.body.data.id}/approve`, cust.token)).status).toBe(403 /* customers cannot decide */);
    expect((await api("post", `/returns/${ret.body.data.id}/approve`, seller.token)).status).toBe(200);
    const rec = await api("post", `/returns/${ret.body.data.id}/receive`, wh.token);
    expect(rec.status).toBe(200);
    expect(rec.body.data.refundCents).toBe(3000);
    // idempotent re-receive does not refund twice
    const again = await api("post", `/returns/${ret.body.data.id}/receive`, wh.token);
    expect(again.status).toBe(409);
    expect(await stockOf(variantId)).toEqual({ on_hand: 8, reserved: 0 });
    const pay = (await db.query("SELECT refunded_cents, status FROM payments WHERE id=$1", [order.payment.id])).rows[0];
    expect(pay).toEqual({ refunded_cents: 3000, status: "partially_refunded" });
    expect((await db.query("SELECT commission_cents, gross_cents FROM commissions WHERE order_item_id=$1", [item.id])).rows[0]).toMatchObject({ gross_cents: 6000, commission_cents: 600 });
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [order.id])).rows[0].status).toBe("delivered");

    // settlement: idempotent per period, seller sees own only
    const today = new Date().toISOString().slice(0, 10);
    const created = await runSettlements({ db, env, providers }, today, today, admin.id);
    expect(created.length).toBeGreaterThanOrEqual(1);
    expect(await runSettlements({ db, env, providers }, today, today, admin.id)).toEqual([]);
    const st = await api("get", "/seller/settlements", seller.token);
    expect(st.body.data[0]).toMatchObject({ gross_cents: 6000, commission_cents: 600, net_cents: 5400, status: "draft" });
    const sid = st.body.data[0].id;
    expect((await api("post", `/admin/settlements/${sid}/pay`, admin.token)).status).toBe(409); // must approve first
    expect((await api("post", `/admin/settlements/${sid}/approve`, admin.token)).status).toBe(200);
    expect((await api("post", `/admin/settlements/${sid}/pay`, admin.token)).status).toBe(200);
    expect((await api("post", `/admin/settlements/${sid}/approve`, seller.token)).status).toBe(403);
    void support;
  });

  it("cancelling a paid order restocks, reverses commission and refunds in full; shipped orders cannot be cancelled", async () => {
    const seller = await makeSeller();
    const cust = await makeUser();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 5, price: 2000 });
    const order = (await buy(cust.token, variantId, 2)).body.data;
    await payOrder(cust.token, order);
    expect(await stockOf(variantId)).toEqual({ on_hand: 3, reserved: 0 });
    const c = await api("post", `/orders/${order.id}/cancel`, cust.token);
    expect(c.status).toBe(200);
    expect(await stockOf(variantId)).toEqual({ on_hand: 5, reserved: 0 });
    const p = (await db.query("SELECT status, refunded_cents, amount_cents FROM payments WHERE id=$1", [order.payment.id])).rows[0];
    expect(p.status).toBe("refunded");
    expect(p.refunded_cents).toBe(p.amount_cents);
    expect((await db.query("SELECT status FROM commissions WHERE order_item_id=$1", [order.items[0].id])).rows[0].status).toBe("reversed");
    // cancel again -> invalid transition, no double refund
    expect((await api("post", `/orders/${order.id}/cancel`, cust.token)).status).toBe(409);

    const o2 = (await buy(cust.token, variantId, 1)).body.data;
    await payOrder(cust.token, o2);
    await api("post", `/orders/${o2.id}/shipments`, seller.token).send({ items: [{ orderItemId: o2.items[0].id, quantity: 1 }] }).expect(201);
    const bad = await api("post", `/orders/${o2.id}/cancel`, cust.token);
    expect(bad.status).toBe(409);
  });

  it("failed provider refund rolls back capacity and can be retried", async () => {
    const seller = await makeSeller();
    const cust = await makeUser();
    const support = await makeUser(["support"]);
    const { variantId } = await makeProduct(seller.sellerId, { stock: 2, price: 2000 });
    const order = (await buy(cust.token, variantId)).body.data;
    await payOrder(cust.token, order);
    const original = providers.payments.refund;
    providers.payments.refund = async () => { throw new Error("provider down"); };
    try {
      const r = await api("post", "/refunds", support.token).set("Idempotency-Key", "refund-fail-0001").send({ paymentId: order.payment.id, amountCents: 1000, reason: "goodwill" });
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe("REFUND_PROVIDER_FAILED");
    } finally { providers.payments.refund = original; }
    expect((await db.query("SELECT refunded_cents, status FROM payments WHERE id=$1", [order.payment.id])).rows[0]).toEqual({ refunded_cents: 0, status: "captured" });
    const ok = await api("post", "/refunds", support.token).set("Idempotency-Key", "refund-fail-0002").send({ paymentId: order.payment.id, amountCents: 1000, reason: "goodwill" });
    expect(ok.status).toBe(201);
  }, 30000);

  it("late payment on a cancelled/expired order is refunded automatically by the worker", async () => {
    const seller = await makeSeller();
    const cust = await makeUser();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 2, price: 2000 });
    const order = (await buy(cust.token, variantId)).body.data;
    await api("post", `/orders/${order.id}/cancel`, cust.token).expect(200); // pending -> cancelled; payment marked failed
    // simulate provider delivering success anyway for a payment we had not marked failed
    await db.query("UPDATE payments SET status='initiated' WHERE id=$1", [order.payment.id]);
    const r = await signedWebhook("/api/v1/webhooks/payment", { id: "evt_" + uniq(), type: "payment.succeeded", data: { paymentId: order.payment.provider_payment_id, amountCents: order.total_cents } });
    expect(r.body.result).toBe("processed");
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [order.id])).rows[0].status).toBe("cancelled");
    while (await runOneJob({ db, env, providers })) { /* drain worker */ }
    const p = (await db.query("SELECT status, refunded_cents, amount_cents FROM payments WHERE id=$1", [order.payment.id])).rows[0];
    expect(p).toMatchObject({ status: "refunded" });
    expect(p.refunded_cents).toBe(p.amount_cents);
    expect(await stockOf(variantId)).toEqual({ on_hand: 2, reserved: 0 });
  });
});

describe("discounts: abuse protection", () => {
  it("per-customer limit and global cap hold under concurrency; cancelled orders return the redemption", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 50, price: 5000 });
    const admin = await makeUser(["admin"]);
    const code = uniq("SAVE").toUpperCase();
    expect((await api("post", "/discounts", admin.token).send({ code, kind: "percent", value: 20, maxRedemptions: 2, perCustomerLimit: 1 })).status).toBe(201);

    const u = await makeUser();
    await addToCart(u.token, variantId, 1);
    expect((await api("post", "/cart/discount", u.token).send({ code })).body.data.discountCents).toBe(1000);
    // two parallel checkouts by same user with different keys: only one can redeem
    const [a, b] = await Promise.all([doCheckout(u.token, "k1-" + uniq()), doCheckout(u.token, "k2-" + uniq())]);
    const ok = [a, b].filter((r) => r.status === 201);
    expect(ok.length).toBe(1); // second finds cart converted -> CART_EMPTY (422) or limit
    expect(ok[0]!.body.data.discount_cents).toBe(1000);
    expect(ok[0]!.body.data.total_cents).toBe(4500); // 5000 - 1000 + 500 shipping (below free-shipping threshold)

    // cancel returns the redemption
    await api("post", `/orders/${ok[0]!.body.data.id}/cancel`, u.token).expect(200);
    expect((await db.query("SELECT redeemed_count FROM discounts WHERE code=$1", [code])).rows[0].redeemed_count).toBe(0);

    // global cap 2 across 5 users
    const users = await Promise.all(Array.from({ length: 5 }, () => makeUser()));
    for (const x of users) { await addToCart(x.token, variantId, 1); await api("post", "/cart/discount", x.token).send({ code }); }
    const res = await Promise.all(users.map((x) => doCheckout(x.token)));
    expect(res.filter((r) => r.status === 201).length).toBe(2);
    expect(res.filter((r) => r.status === 422).map((r) => r.body.error.code)).toEqual(["DISCOUNT_EXHAUSTED", "DISCOUNT_EXHAUSTED", "DISCOUNT_EXHAUSTED"]);
    expect((await db.query("SELECT redeemed_count FROM discounts WHERE code=$1", [code])).rows[0].redeemed_count).toBe(2);
  });
  it("rejects unknown/expired codes and sellers cannot create platform-wide discounts", async () => {
    const u = await makeUser();
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId);
    await addToCart(u.token, variantId);
    expect((await api("post", "/cart/discount", u.token).send({ code: "NOPE-CODE" })).status).toBe(422);
    const c = uniq("SELL").toUpperCase();
    const r = await api("post", "/discounts", seller.token).send({ code: c, kind: "fixed", value: 100 });
    expect(r.body.data.seller_id).toBe(seller.sellerId);
  });
});
