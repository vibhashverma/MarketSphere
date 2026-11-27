import type { Express } from "express";
import swaggerUi from "swagger-ui-express";
import helmet from "helmet";
import { buildSpec } from "./spec.js";

/** Swagger UI at /api/docs, raw spec at /api/v1/openapi.json. */
export function mountDocs(app: Express) {
  const spec = buildSpec(process.env.PUBLIC_API_URL ?? "http://localhost:4410");
  app.get("/api/v1/openapi.json", (_req, res) => res.json(spec));
  app.use(
    "/api/docs",
    helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", "'unsafe-inline'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", "data:"] } } }),
    swaggerUi.serve,
    swaggerUi.setup(spec, { customSiteTitle: "MarketSphere API" }),
  );
}
