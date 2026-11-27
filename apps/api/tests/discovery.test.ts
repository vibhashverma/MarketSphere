import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { db, env, providers, makeUser, authed } from "./helpers.js";
import { makeSeller, makeProduct, addToCart, buy, payOrder } from "./fixtures.js";
import { createApp } from "../src/app.js";
import { runOneJob } from "../src/jobs/runner.js";
import type { RecoClient } from "../src/integrations/reco.js";

afterAll(() => db.end());
const appWith = (reco: RecoClient) => createApp({ db, env, providers: { ...providers, reco } }, { authRateLimit: 10_000, globalRateLimit: 100_000 });
const down: RecoClient = { get: async () => { throw new Error("connection refused"); }, post: async () => { throw new Error("connection refused"); } };

describe("recommendation service integration (degraded + healthy)", () => {
  it("falls back to local popular items, labelled honestly, when the service is down", async () => {
    const seller = await makeSeller();
    await makeProduct(seller.sellerId);
    const r = await request(appWith(down)).get("/api/v1/recommendations?limit=3");
    expect(r.status).toBe(200);
    expect(r.body.meta).toMatchObject({ source: "local-fallback" });
    expect(r.body.data.length).toBeGreaterThan(0);
    expect(r.body.data[0].reason).toMatch(/unavailable/);
  });

  it("hydrates service recommendations with live catalog data and drops unknown/unpurchasable ids", async () => {
    const seller = await makeSeller();
    const p = await makeProduct(seller.sellerId, { price: 4242 });
    const calls: string[] = [];
    const reco: RecoClient = {
      get: async <T,>(path: string) => { calls.push(path); return { strategy: "co_occurrence", items: [
        { product_id: p.productId, reason: "Because you viewed X", strategy: "co_occurrence", score: 1 },
        { product_id: "p001", reason: "synthetic id not in DB", strategy: "x", score: 1 },
      ] } as T; },
      post: async () => ({}) as never,
    };
    const user = await makeUser();
    const r = await request(appWith(reco)).get("/api/v1/recommendations").set(authed(user.token));
    expect(r.body.meta).toMatchObject({ source: "recommendation-service", strategy: "co_occurrence" });
    expect(r.body.data).toHaveLength(1);
    expect(r.body.data[0]).toMatchObject({ id: p.productId, min_price: 4242, reason: "Because you viewed X" });
    expect(calls[0]).toContain(`/v1/recommendations/${user.id}`); // personalised by authenticated user id
    const anon = await request(appWith(reco)).get("/api/v1/recommendations");
    expect(anon.status).toBe(200);
    expect(calls[1]).toContain("/v1/recommendations/anonymous");
    expect((await request(appWith(reco)).get("/api/v1/recommendations?limit=500")).status).toBe(400);
  });

  it("cart quote uses the pricing service when available and the local calculator when not", async () => {
    const seller = await makeSeller();
    const { variantId } = await makeProduct(seller.sellerId, { price: 3000 });
    const u = await makeUser();
    await addToCart(u.token, variantId, 1);
    const seen: unknown[] = [];
    const ok: RecoClient = { get: async () => ({}) as never, post: async (_p, body) => { seen.push(body); return { total_cents: 3500, subtotal_cents: 3000 } as never; } };
    const a = await request(appWith(ok)).get("/api/v1/cart/quote").set(authed(u.token));
    expect(a.body.meta.source).toBe("pricing-service");
    expect((seen[0] as { lines: { unit_price_cents: number }[] }).lines[0]!.unit_price_cents).toBe(3000); // price comes from DB, not client
    const b = await request(appWith(down)).get("/api/v1/cart/quote").set(authed(u.token));
    expect(b.body.meta.source).toBe("local-fallback");
    expect(b.body.data).toMatchObject({ subtotal_cents: 3000, shipping_cents: 500, total_cents: 3500 });
    expect((await request(appWith(down)).get("/api/v1/cart/quote")).status).toBe(401);
  });

  it("paid orders enqueue purchase events; failures are retried then recorded, never blocking the order", async () => {
    const seller = await makeSeller();
    const { variantId, productId } = await makeProduct(seller.sellerId);
    const u = await makeUser();
    const order = (await buy(u.token, variantId)).body.data;
    await payOrder(u.token, order);
    const job = (await db.query("SELECT id, status FROM jobs WHERE type='reco_events' AND dedupe_key=$1", [`reco_events:${order.id}`])).rows[0];
    expect(job.status).toBe("queued");
    const sent: unknown[] = [];
    let fail = true;
    const flaky = { ...providers, reco: { get: async () => ({}) as never, post: async (_p: string, b: unknown) => { if (fail) throw new Error("down"); sent.push(b); return {} as never; } } };
    await db.query("UPDATE jobs SET run_at='1970-01-01' WHERE id=$1", [job.id]);
    await runOneJob({ db, env, providers: flaky } as never);
    expect((await db.query("SELECT status, attempts FROM jobs WHERE id=$1", [job.id])).rows[0]).toMatchObject({ status: "queued", attempts: 1 }); // backoff retry
    fail = false;
    await db.query("UPDATE jobs SET run_at='1970-01-01' WHERE id=$1", [job.id]);
    while (await runOneJob({ db, env, providers: flaky } as never)) { /* drain */ }
    expect((await db.query("SELECT status FROM jobs WHERE id=$1", [job.id])).rows[0].status).toBe("done");
    expect(JSON.stringify(sent)).toContain(productId);
  });
});
