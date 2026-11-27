import type { Db } from "./db.js";
import type { Env } from "@marketsphere/shared-config";

export interface Ctx {
  db: Db;
  env: Env;
}
