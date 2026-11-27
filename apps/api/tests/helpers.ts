import request from "supertest";
import { loadEnv } from "@marketsphere/shared-config";
import { defaultProviders, type Providers } from "../src/context.js";
import { createApp } from "../src/app.js";
import { createPool } from "../src/db.js";
import { createUser } from "../src/db/seed.js";

export const env = loadEnv();
export const db = createPool(env.DATABASE_URL, 10);
export const providers: Providers = defaultProviders(env);
export const app = createApp({ db, env, providers }, { authRateLimit: 10_000, globalRateLimit: 100_000 });
export const PW = "Passw0rd!test";

let n = 0;
export const uniq = (p = "u") => `${p}${Date.now().toString(36)}${n++}`;

export async function makeUser(roles: string[] = ["customer"], name = "Test User") {
  const email = `${uniq("user")}@test.local`;
  const id = await createUser(db, email, PW, name, roles);
  const res = await request(app).post("/api/v1/auth/login").send({ email, password: PW });
  return { id, email, token: res.body.data.accessToken as string, refresh: res.body.data.refreshToken as string };
}
export const authed = (token: string) => ({ Authorization: `Bearer ${token}` });
