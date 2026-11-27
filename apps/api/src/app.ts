import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { randomUUID } from "node:crypto";
import pinoHttp from "pino-http";
import { logger } from "./logger.js";
import type { Ctx } from "./context.js";
import { AppError } from "./errors.js";
import { registerRoutes } from "./routes/index.js";
import { metricsMiddleware, registry } from "./metrics.js";
import { mountDocs } from "./docs/serve.js";

export interface AppOptions {
  authRateLimit?: number;
  globalRateLimit?: number;
}

const envelope = (req: express.Request, code: string, message: string, details?: unknown) => ({
  error: { code, message, ...(details ? { details } : {}), requestId: String(req.id) },
});

export function createApp(ctx: Ctx, opts: AppOptions = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((req, res, next) => {
    const raw = req.header("x-request-id") ?? "";
    const id = /^[\w-]{1,64}$/.test(raw) ? raw : randomUUID();
    req.id = id;
    res.setHeader("X-Request-Id", id);
    next();
  });
  app.use(metricsMiddleware);
  app.use(pinoHttp({ logger, genReqId: (req) => String(req.id) }));
  mountDocs(app); // Swagger UI has its own relaxed CSP, so it is mounted before global helmet
  app.use(helmet());
  app.use(cors({ origin: ctx.env.WEB_ORIGIN, credentials: true }));
  app.use(express.json({ limit: "100kb", verify: (req, _res, buf) => { (req as express.Request).rawBody = buf; } }));

  const limiterBase = { standardHeaders: true, legacyHeaders: false } as const;
  const onLimit = (req: express.Request, res: express.Response) =>
    res.status(429).json(envelope(req, "RATE_LIMITED", "Too many requests, slow down"));
  app.use("/api", rateLimit({ ...limiterBase, windowMs: 60_000, limit: opts.globalRateLimit ?? 600, handler: onLimit }));
  app.use(
    ["/api/v1/auth/login", "/api/v1/auth/register", "/api/v1/auth/refresh"],
    rateLimit({ ...limiterBase, windowMs: 15 * 60_000, limit: opts.authRateLimit ?? 30, handler: onLimit }),
  );

  app.get("/healthz", (_req, res) => res.json({ status: "ok", service: "api" }));
  app.get("/readyz", async (_req, res) => {
    try {
      await ctx.db.query("SELECT 1");
      res.json({ status: "ok", service: "api" });
    } catch {
      res.status(503).json({ status: "degraded", service: "api" });
    }
  });

  /** Prometheus metrics. In production keep this behind the reverse proxy (internal only) and/or set METRICS_TOKEN. */
  app.get("/metrics", async (req, res) => {
    const token = process.env.METRICS_TOKEN;
    if (token && req.header("authorization") !== `Bearer ${token}`) return res.status(401).end();
    res.set("Content-Type", registry.contentType).send(await registry.metrics());
  });

  registerRoutes(app, ctx);

  app.use((req, res) => res.status(404).json(envelope(req, "NOT_FOUND", "Route not found")));
  const onError: ErrorRequestHandler = (err, req, res, _next) => {
    if (err instanceof AppError) return res.status(err.status).json(envelope(req, err.code, err.message, err.details));
    const e = err as { type?: string; status?: number; code?: string; constraint?: string };
    if (e.type === "entity.parse.failed") return res.status(400).json(envelope(req, "BAD_JSON", "Malformed JSON body"));
    if (e.type === "entity.too.large") return res.status(413).json(envelope(req, "PAYLOAD_TOO_LARGE", "Request body too large"));
    // DB constraint violations are business-rule failures, not server errors
    if (e.code === "23505") return res.status(409).json(envelope(req, "DUPLICATE", "Resource already exists"));
    if (e.code === "23514" || e.code === "23503") return res.status(409).json(envelope(req, "CONSTRAINT_VIOLATION", "Operation violates a data integrity rule"));
    req.log.error({ err }, "unhandled error");
    res.status(500).json(envelope(req, "INTERNAL", "Internal server error"));
  };
  app.use(onError);
  return app;
}
