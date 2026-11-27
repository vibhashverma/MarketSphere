import type { Db } from "./db.js";
import type { Env } from "@marketsphere/shared-config";
import { sandboxPayments, sandboxShipping, sandboxEmail, localStorage, type PaymentProvider, type ShippingProvider, type ObjectStorage } from "./integrations/index.js";
import { httpRecoClient, type RecoClient } from "./integrations/reco.js";

export interface Providers {
  payments: PaymentProvider;
  shipping: ShippingProvider;
  email: typeof sandboxEmail;
  storage: ObjectStorage;
  reco: RecoClient;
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
  reco: httpRecoClient(env.RECOMMENDATION_URL, env.RECOMMENDATION_KEY),
});
