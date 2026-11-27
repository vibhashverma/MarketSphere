import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import cors from "cors";
import { randomUUID } from "node:crypto";
import pinoHttp from "pino-http";
import { logger } from "./logger.js";

export interface AppDeps {
  webOrigin: string;
  /** Resolves when dependencies (DB) are reachable, rejects otherwise. */
  checkReady: () => Promise<void>;
}

export function createApp(deps: AppDeps) {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const id = (req.header("x-request-id") ?? "").slice(0, 64) || randomUUID();
    req.id = id;
    res.setHeader("X-Request-Id", id);
    next();
  });
  app.use(pinoHttp({ logger, genReqId: (req) => String(req.id) }));
  app.use(helmet());
  app.use(cors({ origin: deps.webOrigin, credentials: true }));
  app.use(express.json({ limit: "100kb" }));

  app.get("/healthz", (_req, res) => res.json({ status: "ok", service: "api" }));
  app.get("/readyz", async (_req, res) => {
    try {
      await deps.checkReady();
      res.json({ status: "ok", service: "api" });
    } catch {
      res.status(503).json({ status: "degraded", service: "api" });
    }
  });

  app.use((req, res) =>
    res.status(404).json({ error: { code: "NOT_FOUND", message: "Route not found", requestId: String(req.id) } }),
  );
  const onError: ErrorRequestHandler = (err, req, res, _next) => {
    req.log.error({ err }, "unhandled error");
    res.status(500).json({ error: { code: "INTERNAL", message: "Internal server error", requestId: String(req.id) } });
  };
  app.use(onError);
  return app;
}
