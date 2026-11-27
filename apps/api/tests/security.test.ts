import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { app, db, makeUser, authed, uniq } from "./helpers.js";
import { makeSeller, makeProduct, buy, payOrder, signedWebhook, addToCart, doCheckout } from "./fixtures.js";

afterAll(() => db.end());
const api = (m: "get" | "post" | "patch" | "delete", url: string, token?: string) => {
  const r = request(app)[m]("/api/v1" + url);
  return token ? r.set(authed(token)) : r;
};
// 1x1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

describe("seller ownership (IDOR)", () => {
  it("seller A cannot read/modify/delete seller B's products, variants, inventory or orders", async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const pb = await makeProduct(b.sellerId, { stock: 5 });
    for (const r of [
      await api("patch", `/seller/products/${pb.productId}`, a.token).send({ title: "hacked" }),
      await api("delete", `/seller/products/${pb.productId}`, a.token),
      await api("get", `/seller/products/${pb.productId}`, a.token),
      await api("post", `/seller/products/${pb.productId}/variants`, a.token).send({ sku: uniq("X"), name: "n", priceCents: 1 }),
      await api("patch", `/seller/variants/${pb.variantId}`, a.token).send({ priceCents: 1 }),
      await api("post", "/inventory/adjustments", a.token).set("Idempotency-Key", "idor-adjust-001").send({ variantId: pb.variantId, warehouseId: pb.warehouseId, delta: 100, reason: "steal" }),
    ]) expect([403, 404]).toContain(r.status);
    expect((await db.query("SELECT title FROM products WHERE id=$1", [pb.productId])).rows[0].title).not.toBe("hacked");
    expect((await db.query("SELECT price_cents FROM product_variants WHERE id=$1", [pb.variantId])).rows[0].price_cents).toBe(1000);

    // inventory listing is scoped to own variants
    const inv = await api("get", "/inventory", a.token);
    expect(inv.status).toBe(200);
    expect(inv.body.data.every((x: { variant_id: string }) => x.variant_id !== pb.variantId)).toBe(true);

    // seller A sees none of seller B's orders; B's order isn't readable via /orders/:id
    const cust = await makeUser();
    const order = (await buy(cust.token, pb.variantId)).body.data;
    await payOrder(cust.token, order);
    expect((await api("get", `/orders/${order.id}`, a.token)).status).toBe(404);
    expect((await api("get", "/seller/orders", a.token)).body.data).toHaveLength(0);
    expect((await api("post", `/orders/${order.id}/items/${order.items[0].id}/pack`, a.token)).status).toBe(404);
    expect((await api("post", `/orders/${order.id}/shipments`, a.token).send({ items: [{ orderItemId: order.items[0].id, quantity: 1 }] })).status).toBe(404);
    expect((await api("get", "/seller/orders", b.token)).body.data).toHaveLength(1);
    expect((await api("get", `/orders/${order.id}`, b.token)).status).toBe(200);
  });

  it("a seller only sees their own line items in a mixed-seller order", async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const pa = await makeProduct(a.sellerId);
    const pb = await makeProduct(b.sellerId);
    const cust = await makeUser();
    await addToCart(cust.token, pa.variantId);
    await addToCart(cust.token, pb.variantId);
    const order = (await doCheckout(cust.token)).body.data;
    await payOrder(cust.token, order);
    const view = await api("get", `/orders/${order.id}`, a.token);
    expect(view.status).toBe(200);
    expect(view.body.data.items).toHaveLength(1);
    expect(view.body.data.items[0].seller_id).toBe(a.sellerId);
    expect(view.body.data.payment).toBeNull(); // payment details not exposed to sellers
    // seller cannot ship another seller's line
    const bad = await api("post", `/orders/${order.id}/shipments`, a.token).send({ items: [{ orderItemId: order.items.find((i: { seller_id: string }) => i.seller_id === b.sellerId).id, quantity: 1 }] });
    expect(bad.status).toBe(404);
  });
});

describe("customer privacy", () => {
  it("customers cannot read, cancel, pay, return or dispute another customer's order", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId);
    const alice = await makeUser();
    const mallory = await makeUser();
    const order = (await buy(alice.token, variantId)).body.data;
    for (const r of [
      await api("get", `/orders/${order.id}`, mallory.token),
      await api("get", `/orders/${order.id}/tracking`, mallory.token),
      await api("post", `/orders/${order.id}/cancel`, mallory.token),
      await api("post", `/payments/${order.payment.id}/confirm`, mallory.token).send({}),
      await api("post", "/returns", mallory.token).send({ orderId: order.id, reason: "nope", items: [{ orderItemId: order.items[0].id, quantity: 1 }] }),
      await api("post", "/disputes", mallory.token).send({ orderId: order.id, subject: "stolen", message: "hello" }),
    ]) expect(r.status).toBe(404);
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [order.id])).rows[0].status).toBe("pending_payment");
    expect((await api("get", "/orders", mallory.token)).body.data).toHaveLength(0);
    // malformed ids are 400, not 500
    expect((await api("get", "/orders/not-a-uuid", alice.token)).status).toBe(400);
    // a customer cannot spoof price or ids in the checkout body
    const spoof = await api("post", "/checkout", alice.token).set("Idempotency-Key", "spoof-key-0001").send({ shippingAddress: { name: "x" }, totalCents: 1 });
    expect(spoof.status).toBe(400);
  });

  it("cart is per-user and server-priced", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { price: 5000 });
    const a = await makeUser();
    const b = await makeUser();
    const item = (await addToCart(a.token, variantId)).body.data.items[0];
    expect((await api("delete", `/cart/items/${item.id}`, b.token)).status).toBe(404);
    expect((await api("patch", `/cart/items/${item.id}`, b.token).send({ quantity: 9 })).status).toBe(404);
    expect((await api("post", "/cart/items", a.token).send({ variantId, quantity: 1, priceCents: 1 })).status).toBe(201);
    const view = await api("get", "/cart", a.token);
    expect(view.body.data.subtotalCents).toBe(10000); // unit price from DB, extra field ignored
    expect((await api("post", "/cart/items", a.token).send({ variantId, quantity: 0 })).status).toBe(400);
    expect((await api("post", "/cart/items", a.token).send({ variantId, quantity: -3 })).status).toBe(400);
  });

  it("checkout requires an Idempotency-Key and valid address", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId);
    const u = await makeUser();
    await addToCart(u.token, variantId);
    expect((await api("post", "/checkout", u.token).send({ shippingAddress: { name: "A B", line1: "123 St", city: "City", postalCode: "12345", country: "US" } })).status).toBe(400);
    expect((await api("post", "/checkout", u.token).set("Idempotency-Key", "short").send({})).status).toBe(400);
    expect((await api("post", "/checkout", undefined).send({})).status).toBe(401);
    const empty = await makeUser();
    expect((await doCheckout(empty.token)).body.error.code).toBe("CART_EMPTY");
  });
});

describe("RBAC: privileged endpoints", () => {
  it("customers and sellers cannot use admin/support/warehouse endpoints", async () => {
    const cust = await makeUser();
    const seller = await makeSeller();
    const targets: [string, string][] = [
      ["get", "/admin/users"], ["get", "/admin/audit-logs"], ["get", "/admin/reports/overview"], ["get", "/admin/jobs"],
      ["get", "/admin/seller-applications"], ["get", "/admin/settlements"], ["get", "/admin/system/health"], ["get", "/support/customers?q=abc"],
    ];
    for (const tok of [cust.token, seller.token]) {
      for (const [m, url] of targets) expect([401, 403], `${m} ${url}`).toContain((await api(m as "get", url, tok)).status);
    }
    expect((await api("post", "/refunds", cust.token).set("Idempotency-Key", "rbac-refund-001").send({ paymentId: "00000000-0000-4000-8000-000000000000", amountCents: 1, reason: "abc" })).status).toBe(403);
    expect((await api("post", "/inventory/transfers", seller.token).set("Idempotency-Key", "rbac-xfer-0001").send({})).status).toBe(403);
    expect((await api("get", "/seller/products", cust.token)).status).toBe(403);
    // unauthenticated
    expect((await api("get", "/admin/users")).status).toBe(401);
    expect((await api("get", "/cart")).status).toBe(401);
  });

  it("customers cannot self-assign roles; admin changes are audited and cannot lock out self", async () => {
    const admin = await makeUser(["admin"]);
    const u = await makeUser();
    expect((await api("patch", `/admin/users/${u.id}`, u.token).send({ roles: ["admin"] })).status).toBe(403);
    expect((await api("patch", `/admin/users/${u.id}`, admin.token).send({ roles: ["customer", "support"] })).status).toBe(200);
    expect((await api("patch", `/admin/users/${admin.id}`, admin.token).send({ isActive: false })).status).toBe(409);
    expect((await api("patch", `/admin/users/${u.id}`, admin.token).send({ roles: ["root"] })).status).toBe(400);
    const log = await db.query("SELECT count(*)::int n FROM audit_logs WHERE action='user.updated' AND entity_id=$1 AND actor_user_id=$2", [u.id, admin.id]);
    expect(log.rows[0].n).toBe(1);
    // deactivating a user revokes their refresh tokens
    await api("patch", `/admin/users/${u.id}`, admin.token).send({ isActive: false }).expect(200);
    expect((await request(app).post("/api/v1/auth/refresh").send({ refreshToken: u.refresh })).status).toBe(401);
    expect((await request(app).post("/api/v1/auth/login").send({ email: u.email, password: "Passw0rd!test" })).status).toBe(401);
  });

  it("support lookups are audited; support cannot manage catalog or settlements", async () => {
    const support = await makeUser(["support"]);
    await api("get", "/support/customers?q=Test", support.token).expect(200);
    expect((await db.query("SELECT count(*)::int n FROM audit_logs WHERE action='support.customer_lookup' AND actor_user_id=$1", [support.id])).rows[0].n).toBe(1);
    expect((await api("post", "/admin/settlements/run", support.token).send({ periodStart: "2026-01-01", periodEnd: "2026-01-31" })).status).toBe(403);
    expect((await api("post", "/seller/products", support.token).send({ title: "Nope" })).status).toBe(403);
  });

  it("seller onboarding: approval gates selling; only admin can approve; decisions are final", async () => {
    const applicant = await makeUser();
    const admin = await makeUser(["admin"]);
    const slug = uniq("shop").replace(/[^a-z0-9]/g, "");
    const ap = await api("post", "/sellers/applications", applicant.token).send({ businessName: "Biz Inc", storeName: "My Shop", slug, description: "x" });
    expect(ap.status).toBe(201);
    expect((await api("post", "/sellers/applications", applicant.token).send({ businessName: "Biz Inc", storeName: "My Shop", slug: slug + "2" })).status).toBe(409);
    expect((await api("post", "/seller/products", applicant.token).send({ title: "Too early" })).status).toBe(403);
    expect((await api("post", `/admin/seller-applications/${ap.body.data.applicationId}/approve`, applicant.token)).status).toBe(403);
    expect((await api("post", `/admin/seller-applications/${ap.body.data.applicationId}/approve`, admin.token)).status).toBe(200);
    expect((await api("post", `/admin/seller-applications/${ap.body.data.applicationId}/reject`, admin.token)).status).toBe(409);
    // role is picked up on next login
    const login = await request(app).post("/api/v1/auth/login").send({ email: applicant.email, password: "Passw0rd!test" });
    expect(login.body.data.user.roles).toContain("seller");
    expect((await api("post", "/seller/products", login.body.data.accessToken).send({ title: "First product" })).status).toBe(201);
    // suspended sellers lose access immediately and storefront visibility
    const sid = (await api("get", "/sellers/me", login.body.data.accessToken)).body.data.id;
    await api("post", `/admin/sellers/${sid}/suspend`, admin.token).expect(200);
    expect((await api("post", "/seller/products", login.body.data.accessToken).send({ title: "Blocked" })).status).toBe(403);
  });
});

describe("webhook verification", () => {
  it("rejects missing, wrong, tampered and stale signatures; accepts valid", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId);
    const u = await makeUser();
    const order = (await buy(u.token, variantId)).body.data;
    const evt = { id: "evt_" + uniq(), type: "payment.succeeded", data: { paymentId: order.payment.provider_payment_id, amountCents: order.total_cents } };
    expect((await request(app).post("/api/v1/webhooks/payment").send(evt)).status).toBe(401);
    expect((await signedWebhook("/api/v1/webhooks/payment", evt, { secret: "wrong-secret-wrong" })).status).toBe(401);
    expect((await signedWebhook("/api/v1/webhooks/payment", evt, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401); // replayed old capture
    // body tampered after signing
    const { signPayload } = await import("../src/integrations/index.js");
    const { env } = await import("./helpers.js");
    const sig = signPayload(env.WEBHOOK_SECRET, JSON.stringify(evt));
    const tampered = await request(app).post("/api/v1/webhooks/payment").set("Content-Type", "application/json").set("X-Signature", sig).send(JSON.stringify({ ...evt, data: { ...evt.data, amountCents: 1 } }));
    expect(tampered.status).toBe(401);
    expect((await db.query("SELECT status FROM orders WHERE id=$1", [order.id])).rows[0].status).toBe("pending_payment");
    expect((await signedWebhook("/api/v1/webhooks/payment", { ...evt, type: "nonsense" })).status).toBe(400);
    expect((await signedWebhook("/api/v1/webhooks/payment", evt)).body.result).toBe("processed");
    // unknown provider payment id is stored as ignored, never errors
    const unk = await signedWebhook("/api/v1/webhooks/payment", { id: "evt_" + uniq(), type: "payment.succeeded", data: { paymentId: "pay_unknown_123", amountCents: 100 } });
    expect(unk.body.result).toBe("ignored");
  });
});

describe("uploads and input handling", () => {
  it("accepts real images only (magic-byte sniffing), enforces size, serves with nosniff", async () => {
    const seller = await makeSeller();
    const { productId } = await makeProduct(seller.sellerId);
    const up = (buf: Buffer, name: string, type: string) => request(app).post(`/api/v1/seller/products/${productId}/images`).set(authed(seller.token)).attach("file", buf, { filename: name, contentType: type });
    const ok = await up(PNG, "a.png", "image/png");
    expect(ok.status).toBe(201);
    const served = await request(app).get(ok.body.data.url);
    expect(served.status).toBe(200);
    expect(served.headers["content-type"]).toBe("image/png");
    expect(served.headers["x-content-type-options"]).toBe("nosniff");
    // script disguised as png
    expect((await up(Buffer.from("<script>alert(1)</script>"), "evil.png", "image/png")).status).toBe(422);
    // html/exe content with image mime
    expect((await up(Buffer.from("MZ\x90\x00\x03\x00\x00\x00"), "x.jpg", "image/jpeg")).status).toBe(422);
    // too large
    const big = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024)]);
    expect((await up(big, "big.png", "image/png")).status).toBeGreaterThanOrEqual(400);
    // other seller cannot upload to this product
    const other = await makeSeller();
    expect((await request(app).post(`/api/v1/seller/products/${productId}/images`).set(authed(other.token)).attach("file", PNG, { filename: "a.png", contentType: "image/png" })).status).toBe(404);
    // path traversal in media route
    expect((await request(app).get("/api/v1/media/..%2F..%2F.env")).status).toBe(404);
    expect((await request(app).get("/api/v1/media/products/x/%2e%2e/%2e%2e/secret")).status).toBe(404);
  });

  it("malformed JSON and oversize bodies return safe errors without stack traces", async () => {
    const r = await request(app).post("/api/v1/auth/login").set("Content-Type", "application/json").send("{bad json");
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).not.toMatch(/at .*\.(ts|js)|node_modules/);
    const big = await request(app).post("/api/v1/auth/login").send({ email: "a@b.co", password: "x".repeat(200_000) });
    expect(big.status).toBe(413);
  });

  it("SQL-injection style input is treated as data", async () => {
    const r = await request(app).get("/api/v1/products").query({ q: "'; DROP TABLE users; --", category: "' OR 1=1 --" });
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual([]);
    expect((await db.query("SELECT count(*)::int n FROM users")).rows[0].n).toBeGreaterThan(0);
  });
});
