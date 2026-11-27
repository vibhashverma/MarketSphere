import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { app, db, env, providers, makeUser, authed, uniq } from "./helpers.js";
import { makeSeller, makeProduct, addToCart, doCheckout, buy, payOrder, signedWebhook, stockOf } from "./fixtures.js";
import { processPaymentEvent } from "../src/modules/payments/service.js";
import { maintenanceTick, runOneJob } from "../src/jobs/runner.js";

afterAll(() => db.end());
const ctx = { db, env, providers };

describe("CAPSTONE: last unit race", () => {
  it("two customers buy the last item simultaneously -> exactly one reserves it, stock never negative", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 1, price: 2500 });
    const [a, b] = await Promise.all([makeUser(), makeUser()]);
    await Promise.all([addToCart(a.token, variantId), addToCart(b.token, variantId)]);
    const results = await Promise.all([doCheckout(a.token), doCheckout(b.token)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe("OUT_OF_STOCK");
    expect(await stockOf(variantId)).toEqual({ on_hand: 1, reserved: 1 });
    const orders = await db.query("SELECT count(*)::int n FROM orders o JOIN order_items oi ON oi.order_id=o.id WHERE oi.variant_id=$1", [variantId]);
    expect(orders.rows[0].n).toBe(1);
  });

  it("20 concurrent buyers, 5 units -> exactly 5 succeed, never oversold", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 5 });
    const buyers: Awaited<ReturnType<typeof makeUser>>[] = [];
    for (let i = 0; i < 20; i++) buyers.push(await makeUser()); // sequential: login hashing is CPU-heavy
    await Promise.all(buyers.map((u) => addToCart(u.token, variantId)));
    const res = await Promise.all(buyers.map((u) => doCheckout(u.token)));
    expect(res.filter((r) => r.status === 201)).toHaveLength(5);
    expect(res.filter((r) => r.status === 409)).toHaveLength(15);
    expect(await stockOf(variantId)).toEqual({ on_hand: 5, reserved: 5 });
  });

  it("multi-item carts in opposite order do not deadlock or partially reserve", async () => {
    const seller = await makeSeller();
    const p1 = await makeProduct(seller.sellerId, { stock: 3 });
    const p2 = await makeProduct(seller.sellerId, { stock: 3 });
    const users = await Promise.all(Array.from({ length: 6 }, () => makeUser()));
    await Promise.all(users.map(async (u, i) => {
      const [x, y] = i % 2 ? [p1, p2] : [p2, p1];
      await addToCart(u.token, x.variantId, 1);
      await addToCart(u.token, y.variantId, 1);
    }));
    const res = await Promise.all(users.map((u) => doCheckout(u.token)));
    expect(res.every((r) => [201, 409].includes(r.status))).toBe(true);
    expect(res.filter((r) => r.status === 201)).toHaveLength(3);
    expect((await stockOf(p1.variantId)).reserved).toBe(3);
    expect((await stockOf(p2.variantId)).reserved).toBe(3);
  });

  it("same customer double-submits checkout with the same Idempotency-Key -> one order", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 10 });
    const u = await makeUser();
    await addToCart(u.token, variantId, 2);
    const key = uniq("dup") + "-key-0001";
    const res = await Promise.all([doCheckout(u.token, key), doCheckout(u.token, key), doCheckout(u.token, key)]);
    expect(res.every((r) => [200, 201].includes(r.status))).toBe(true);
    expect(new Set(res.map((r) => r.body.data.id)).size).toBe(1);
    expect((await stockOf(variantId)).reserved).toBe(2);
  });

  it("duplicate payment webhooks (x5 concurrent) -> one captured payment, one paid transition, stock consumed once", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 4, price: 1500 });
    const u = await makeUser();
    const order = (await buy(u.token, variantId, 2)).body.data;
    const body = { id: "evt_" + uniq(), type: "payment.succeeded", data: { paymentId: order.payment.provider_payment_id, amountCents: order.total_cents } };
    const res = await Promise.all(Array.from({ length: 5 }, () => signedWebhook("/api/v1/webhooks/payment", body)));
    expect(res.every((r) => r.status === 200)).toBe(true);
    expect(res.filter((r) => r.body.result === "processed")).toHaveLength(1);
    expect(res.filter((r) => r.body.result === "duplicate")).toHaveLength(4);
    expect(await stockOf(variantId)).toEqual({ on_hand: 2, reserved: 0 });
    expect((await db.query("SELECT count(*)::int n FROM order_status_history WHERE order_id=$1 AND to_status='paid'", [order.id])).rows[0].n).toBe(1);
    expect((await db.query("SELECT count(*)::int n FROM commissions c JOIN order_items oi ON oi.id=c.order_item_id WHERE oi.order_id=$1", [order.id])).rows[0].n).toBe(1);
  });

  it("different event ids for the same payment do not double-apply (state guard)", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 2 });
    const u = await makeUser();
    const order = (await buy(u.token, variantId)).body.data;
    const ev = (id: string) => ({ provider: "sandbox-pay", eventId: id, type: "payment.succeeded" as const, providerPaymentId: order.payment.provider_payment_id, amountCents: order.total_cents });
    const out = await Promise.all([processPaymentEvent(ctx, ev("e1" + uniq())), processPaymentEvent(ctx, ev("e2" + uniq()))]);
    expect(out.map((o) => o.status).sort()).toEqual(["ignored", "processed"]);
    expect(await stockOf(variantId)).toEqual({ on_hand: 1, reserved: 0 });
  });

  it("duplicate/concurrent refunds: same key -> one refund; distinct keys cannot exceed payment", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 2, price: 4000 });
    const u = await makeUser();
    const support = await makeUser(["support"]);
    const order = (await buy(u.token, variantId)).body.data;
    await payOrder(u.token, order);
    const refund = (key: string, amt: number) =>
      request(app).post("/api/v1/refunds").set(authed(support.token)).set("Idempotency-Key", key).send({ paymentId: order.payment.id, amountCents: amt, reason: "test refund" });
    const same = await Promise.all([refund("refund-key-AAAA", 1000), refund("refund-key-AAAA", 1000), refund("refund-key-AAAA", 1000)]);
    expect(same.every((r) => [200, 201].includes(r.status))).toBe(true);
    expect(new Set(same.map((r) => r.body.data.id)).size).toBe(1);
    // total 4500 (4000 + 500 shipping); 1000 refunded; two concurrent 2500s: only one fits
    const more = await Promise.all([refund("refund-key-BBBB", 2500), refund("refund-key-CCCC", 2500)]);
    expect(more.map((r) => r.status).sort()).toEqual([201, 422]);
    const p = (await db.query("SELECT refunded_cents, amount_cents FROM payments WHERE id=$1", [order.payment.id])).rows[0];
    expect(p.refunded_cents).toBe(3500);
    expect(p.refunded_cents).toBeLessThanOrEqual(p.amount_cents);
    expect((await db.query("SELECT count(*)::int n FROM refunds WHERE payment_id=$1 AND status='completed'", [order.payment.id])).rows[0].n).toBe(2);
  });

  it("expired reservations are released by the worker; stock is purchasable again; maintenance is idempotent", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 1 });
    const a = await makeUser();
    const b = await makeUser();
    const first = (await buy(a.token, variantId)).body.data;
    expect((await buy(b.token, variantId)).status).toBe(409);
    await db.query("UPDATE inventory_reservations SET expires_at = now() - interval '1 minute' WHERE order_id=$1", [first.id]);
    expect((await maintenanceTick(ctx)).expired).toBeGreaterThanOrEqual(1);
    expect(await stockOf(variantId)).toEqual({ on_hand: 1, reserved: 0 });
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [first.id])).rows[0].status).toBe("expired");
    await maintenanceTick(ctx);
    expect(await stockOf(variantId)).toEqual({ on_hand: 1, reserved: 0 });
    expect((await doCheckout(b.token)).status).toBe(201); // b's cart still holds the item
  });

  it("payment after expiry never resurrects the order or stock", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 1 });
    const u = await makeUser();
    const order = (await buy(u.token, variantId)).body.data;
    await db.query("UPDATE inventory_reservations SET expires_at = now() - interval '1 minute' WHERE order_id=$1", [order.id]);
    await maintenanceTick(ctx);
    expect((await payOrder(u.token, order)).status).toBe(200);
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [order.id])).rows[0].status).toBe("expired");
    expect(await stockOf(variantId)).toEqual({ on_hand: 1, reserved: 0 });
  });

  it("amount-mismatch payment event never marks the order paid", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { stock: 2 });
    const u = await makeUser();
    const order = (await buy(u.token, variantId)).body.data;
    const r = await signedWebhook("/api/v1/webhooks/payment", { id: "evt_" + uniq(), type: "payment.succeeded", data: { paymentId: order.payment.provider_payment_id, amountCents: 1 } });
    expect(r.status).toBe(200);
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [order.id])).rows[0].status).toBe("pending_payment");
    expect((await db.query("SELECT status FROM payments WHERE id=$1", [order.payment.id])).rows[0].status).toBe("failed");
  });

  it("failed jobs are recorded and can be retried by an admin (controlled recovery)", async () => {
    await db.query("INSERT INTO jobs(type,payload,max_attempts) VALUES ('does_not_exist','{}',1)");
    while (await runOneJob(ctx)) { /* drain */ }
    const failed = (await db.query("SELECT id, last_error FROM jobs WHERE status='failed' AND type='does_not_exist' LIMIT 1")).rows[0];
    expect(failed.last_error).toMatch(/no handler/);
    const admin = await makeUser(["admin"]);
    expect((await request(app).post(`/api/v1/admin/jobs/${failed.id}/retry`).set(authed(admin.token))).status).toBe(200);
    await db.query("DELETE FROM jobs WHERE type='does_not_exist'");
  });
});
