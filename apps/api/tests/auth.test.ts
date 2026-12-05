import { MemoryStore } from "express-rate-limit";
import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import jwt from "jsonwebtoken";
import { app, db, env, providers, uniq, PW, authed } from "./helpers.js";
import { createApp } from "../src/app.js";

afterAll(() => db.end());

describe("auth", () => {
  const email = `${uniq("reg")}@test.local`;
  let tokens: { accessToken: string; refreshToken: string };

  it("registers a customer and returns tokens", async () => {
    const r = await request(app).post("/api/v1/auth/register").send({ email, password: PW, fullName: "Reg User" });
    expect(r.status).toBe(201);
    expect(r.body.data.user.roles).toEqual(["customer"]);
    expect(JSON.stringify(r.body)).not.toContain("password");
    tokens = r.body.data;
  });
  it("rejects duplicate email (case-insensitive)", async () => {
    const r = await request(app).post("/api/v1/auth/register").send({ email: email.toUpperCase(), password: PW, fullName: "Dup" });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe("EMAIL_TAKEN");
  });
  it("rejects invalid input with details", async () => {
    const r = await request(app).post("/api/v1/auth/register").send({ email: "nope", password: "short", fullName: "" });
    expect(r.status).toBe(400);
    expect(r.body.error.details.length).toBeGreaterThan(1);
  });
  it("rejects wrong password with generic message", async () => {
    const r = await request(app).post("/api/v1/auth/login").send({ email, password: "WrongPass123" });
    expect(r.status).toBe(401);
    expect(r.body.error.message).toBe("Invalid email or password");
  });
  it("GET /me requires a valid token", async () => {
    expect((await request(app).get("/api/v1/auth/me")).status).toBe(401);
    expect((await request(app).get("/api/v1/auth/me").set("Authorization", "Bearer garbage")).status).toBe(401);
    const ok = await request(app).get("/api/v1/auth/me").set(authed(tokens.accessToken));
    expect(ok.status).toBe(200);
    expect(ok.body.data.email).toBe(email);
  });
  it("rejects expired and wrongly-signed tokens", async () => {
    const expired = jwt.sign({ roles: ["admin"] }, env.JWT_ACCESS_SECRET, { subject: "x", expiresIn: -10 });
    const forged = jwt.sign({ roles: ["admin"] }, "another-secret-another-secret", { subject: "x" });
    expect((await request(app).get("/api/v1/auth/me").set(authed(expired))).status).toBe(401);
    expect((await request(app).get("/api/v1/auth/me").set(authed(forged))).status).toBe(401);
  });
  it("rotates refresh tokens and detects reuse (revokes family)", async () => {
    const first = tokens.refreshToken;
    const r1 = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: first });
    expect(r1.status).toBe(200);
    const second = r1.body.data.refreshToken;
    expect(second).not.toBe(first);
    // reuse of the old token => rejected and whole family revoked
    expect((await request(app).post("/api/v1/auth/refresh").send({ refreshToken: first })).status).toBe(401);
    expect((await request(app).post("/api/v1/auth/refresh").send({ refreshToken: second })).status).toBe(401);
  });
  it("logout revokes the refresh token", async () => {
    const l = await request(app).post("/api/v1/auth/login").send({ email, password: PW });
    await request(app).post("/api/v1/auth/logout").send({ refreshToken: l.body.data.refreshToken }).expect(204);
    expect((await request(app).post("/api/v1/auth/refresh").send({ refreshToken: l.body.data.refreshToken })).status).toBe(401);
  });
  it("rate limits login attempts", async () => {
    const limited = createApp({ db, env, providers }, { authRateLimit: 3, rateLimitStore: () => new MemoryStore() }) /* isolated counters even when Redis is configured */;
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await request(limited).post("/api/v1/auth/login").send({ email, password: "WrongPass123" })).status);
    expect(codes.slice(0, 3)).toEqual([401, 401, 401]);
    expect(codes[4]).toBe(429);
  });
  it("writes audit log entries", async () => {
    const { rows } = await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE action='user.register'");
    expect(rows[0].n).toBeGreaterThan(0);
  });
});
