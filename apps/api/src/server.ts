import { loadEnv } from "@marketsphere/shared-config";
import { createApp } from "./app.js";
import { defaultProviders } from "./context.js";
import { createPool } from "./db.js";
import { logger } from "./logger.js";

const env = loadEnv();
const db = createPool(env.DATABASE_URL);
const app = createApp({ db, env, providers: defaultProviders(env) });

const server = app.listen(env.API_PORT, () => logger.info(`api listening on :${env.API_PORT}`));

function shutdown(signal: string) {
  logger.info({ signal }, "shutting down");
  server.close(async () => {
    await db.end();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
