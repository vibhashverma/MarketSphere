import type { Express } from "express";
import { Router } from "express";
import type { Ctx } from "../context.js";
import { authRoutes } from "../modules/auth/routes.js";

/** Mounts all versioned module routers under /api/v1. */
export function registerRoutes(app: Express, ctx: Ctx) {
  const v1 = Router();
  v1.use("/auth", authRoutes(ctx));
  app.use("/api/v1", v1);
}
