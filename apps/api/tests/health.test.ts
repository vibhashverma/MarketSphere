import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { app, db } from "./helpers.js";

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
});
