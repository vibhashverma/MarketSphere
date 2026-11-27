import { describe, it, expect, afterAll } from "vitest";
import request from "supertest";
import { app, db } from "./helpers.js";
import { buildSpec, endpoints } from "../src/docs/spec.js";

afterAll(() => db.end());

/** Walk the Express router tree and list "METHOD /path/{param}" for every registered route under /api/v1. */
function liveRoutes(): string[] {
  const out: string[] = [];
  const prefixOf = (layer: { regexp: RegExp }) => {
    const src = layer.regexp.source;
    if (src === "^\\/?(?=\\/|$)") return "";
    return src.replace("^", "").replace("\\/?(?=\\/|$)", "").replace(/\\\//g, "/");
  };
  const walk = (stack: any[], prefix: string) => {
    for (const l of stack) {
      if (l.route) {
        const paths: string[] = Array.isArray(l.route.path) ? l.route.path : [l.route.path];
        for (const p of paths) for (const m of Object.keys(l.route.methods)) out.push(`${m.toUpperCase()} ${prefix}${p}`);
      } else if (l.name === "router" && l.handle?.stack) walk(l.handle.stack, prefix + prefixOf(l));
    }
  };
  walk((app as any)._router.stack, "");
  return [...new Set(out)]
    .filter((r) => r.split(" ")[1]!.startsWith("/api/v1/"))
    .map((r) => r.replace("/api/v1", "").replace(/:(\w+)/g, "{$1}").replace(/\/\*$/, "/{key}").replace(/(.)\/$/, "$1"));
}

describe("API documentation", () => {
  it("documents every implemented route and nothing that does not exist (no drift)", () => {
    const live = new Set(liveRoutes());
    const doc = new Set(endpoints.map((e) => `${e.method.toUpperCase()} ${e.path}`));
    expect([...live].filter((r) => !doc.has(r) && !r.includes("openapi.json")).sort()).toEqual([]);
    expect([...doc].filter((r) => !live.has(r)).sort()).toEqual([]);
    expect(live.size).toBeGreaterThan(80);
  });
  it("every endpoint has a summary, auth mode and examples for bodies/responses where applicable", () => {
    for (const e of endpoints) {
      expect(e.summary.length, e.path).toBeGreaterThan(5);
      if (["post", "patch"].includes(e.method) && !["/auth/logout-all", "/notifications/read-all"].includes(e.path) && e.auth !== "public" && !e.path.match(/approve|reject|pay|retry|suspend|reactivate|cancel|pack|receive|hide|read|logout|sync|resolve|confirm|run/)) expect(e.body ?? e.multipart, `${e.method} ${e.path}`).toBeDefined();
      if (e.status !== 204 && e.method === "get" && e.path !== "/media/{key}") expect(e.res, `${e.method} ${e.path}`).toBeDefined();
    }
  });
  it("serves a valid OpenAPI 3 document and Swagger UI", async () => {
    const spec = (await request(app).get("/api/v1/openapi.json")).body;
    expect(spec.openapi).toMatch(/^3\./);
    expect(Object.keys(spec.paths).length).toBeGreaterThan(70);
    expect(spec.paths["/checkout"].post.parameters.some((p: { name: string }) => p.name === "Idempotency-Key")).toBe(true);
    expect(spec.paths["/webhooks/payment"].post.description).toMatch(/HMAC/);
    expect(buildSpec().components.securitySchemes.bearerAuth.scheme).toBe("bearer");
    const ui = await request(app).get("/api/docs/");
    expect(ui.status).toBe(200);
    expect(ui.text).toContain("swagger-ui");
  });
  it("exposes Prometheus metrics with route-template labels", async () => {
    await request(app).get("/api/v1/categories");
    const m = await request(app).get("/metrics");
    expect(m.status).toBe(200);
    expect(m.text).toMatch(/http_requests_total\{method="GET",route="\/api\/v1\/categories",status="200"\}/);
    expect(m.text).toContain("http_request_duration_seconds_bucket");
  });
});
