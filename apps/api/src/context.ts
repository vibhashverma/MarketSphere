import type { Db } from "./db.js";
import type { Env } from "@marketsphere/shared-config";
import { sandboxPayments, sandboxShipping, sandboxEmail, localStorage, type PaymentProvider, type ShippingProvider, type ObjectStorage } from "./integrations/index.js";

export interface Providers {
  payments: PaymentProvider;
  shipping: ShippingProvider;
  email: typeof sandboxEmail;
  storage: ObjectStorage;
}
export interface Ctx {
  db: Db;
  env: Env;
  providers: Providers;
}
export const defaultProviders = (env: Env): Providers => ({
  payments: sandboxPayments,
  shipping: sandboxShipping,
  email: sandboxEmail,
  storage: localStorage(env.UPLOAD_DIR),
});
