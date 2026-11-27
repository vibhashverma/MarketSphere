import type { Express } from "express";
import { Router } from "express";
import type { Ctx } from "../context.js";
import { authRoutes } from "../modules/auth/routes.js";
import { catalogRoutes } from "../modules/catalog/routes.js";
import { sellerRoutes } from "../modules/sellers/routes.js";
import { inventoryRoutes } from "../modules/inventory/routes.js";
import { cartRoutes } from "../modules/cart/routes.js";
import { orderRoutes } from "../modules/orders/routes.js";
import { paymentRoutes } from "../modules/payments/routes.js";
import { returnRoutes } from "../modules/returns/routes.js";
import { reviewRoutes } from "../modules/reviews/routes.js";
import { settlementRoutes } from "../modules/settlements/routes.js";
import { supportRoutes } from "../modules/support/routes.js";
import { adminRoutes } from "../modules/admin/routes.js";
import { discoveryRoutes } from "../modules/discovery/routes.js";

/** Mounts all versioned module routers under /api/v1. */
export function registerRoutes(app: Express, ctx: Ctx) {
  const v1 = Router();
  v1.use("/auth", authRoutes(ctx));
  v1.use("/cart", cartRoutes(ctx));
  v1.use(discoveryRoutes(ctx)); // before catalog so /products/:id/related is not shadowed
  v1.use(catalogRoutes(ctx));
  v1.use(sellerRoutes(ctx));
  v1.use(inventoryRoutes(ctx));
  v1.use(orderRoutes(ctx));
  v1.use(paymentRoutes(ctx));
  v1.use(returnRoutes(ctx));
  v1.use(reviewRoutes(ctx));
  v1.use(settlementRoutes(ctx));
  v1.use(supportRoutes(ctx));
  v1.use(adminRoutes(ctx));
  app.use("/api/v1", v1);
}
