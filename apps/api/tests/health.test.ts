import { describe, it, expect } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";

const ok = createApp({ webOrigin: "http://localhost:3000", checkReady: async () => {} });
const down = createApp({ webOrigin: "http://localhost:3000", checkReady: async () => { throw new Error("db"); } });

describe("health", () => {
  it("healthz ok + request id", async () => {
    const r = await request(ok).get("/healthz");
    expect(r.status).toBe(200);
    expect(r.headers["x-request-id"]).toBeTruthy();
  });
  it("readyz 503 when dependency down, no leak", async () => {
    const r = await request(down).get("/readyz");
    expect(r.status).toBe(503);
    expect(JSON.stringify(r.body)).not.toContain("db");
  });
  it("unknown route -> enveloped 404", async () => {
    const r = await request(ok).get("/nope").set("x-request-id", "abc");
    expect(r.status).toBe(404);
    expect(r.body.error).toMatchObject({ code: "NOT_FOUND", requestId: "abc" });
  });
});
