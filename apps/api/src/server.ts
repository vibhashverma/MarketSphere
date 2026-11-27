import pg from "pg";
import { loadEnv } from "@marketsphere/shared-config";
import { createApp } from "./app.js";
import { logger } from "./logger.js";

const env = loadEnv();
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10, connectionTimeoutMillis: 2000 });
pool.on("error", (err) => logger.error({ err }, "pg pool error"));

const app = createApp({
  webOrigin: env.WEB_ORIGIN,
  checkReady: async () => void (await pool.query("SELECT 1")),
});

const server = app.listen(env.API_PORT, () => logger.info(`api listening on :${env.API_PORT}`));

function shutdown(signal: string) {
  logger.info({ signal }, "shutting down");
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
