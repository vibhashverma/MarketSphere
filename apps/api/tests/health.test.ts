import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { app, db, env, providers } from "./helpers.js";
import { createApp } from "../src/app.js";

afterAll(() => db.end());

describe("health", () => {
  it("healthz ok + request id", async () => {
    const r = await request(app).get("/healthz");
    expect(r.status).toBe(200);
    expect(r.headers["x-request-id"]).toBeTruthy();
  });
  it("readyz ok with DB", async () => {
    expect((await request(app).get("/readyz")).status).toBe(200);
  });
  it("unknown route -> enveloped 404 echoing request id", async () => {
    const r = await request(app).get("/nope").set("x-request-id", "abc");
    expect(r.status).toBe(404);
    expect(r.body.error).toMatchObject({ code: "NOT_FOUND", requestId: "abc" });
  });
  it("keeps serving (fails open) when the configured Redis is unreachable", async () => {
    const degraded = createApp({ db, env: { ...env, REDIS_URL: "redis://127.0.0.1:1" }, providers });
    const r = await request(degraded).post("/api/v1/auth/login").send({ email: "nobody@marketsphere.test", password: "WrongPass123" });
    expect(r.status).toBe(401);
  });
});
