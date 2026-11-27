import { loadEnv } from "@marketsphere/shared-config";
import { createPool } from "../../api/src/db.js";
import { defaultProviders } from "../../api/src/context.js";
import { logger } from "../../api/src/logger.js";
import { maintenanceTick, runOneJob } from "../../api/src/jobs/runner.js";

const env = loadEnv();
const db = createPool(env.DATABASE_URL, 4);
const ctx = { db, env, providers: defaultProviders(env) };
let running = true;
let lastMaintenance = 0;

async function loop() {
  logger.info("worker started");
  while (running) {
    try {
      if (Date.now() - lastMaintenance > 15_000) {
        lastMaintenance = Date.now();
        const m = await maintenanceTick(ctx);
        if (m.expired || m.recovered || m.completed) logger.info(m, "maintenance");
      }
      const did = await runOneJob(ctx);
      if (!did) await new Promise((r) => setTimeout(r, 1000));
    } catch (err) {
      logger.error({ err }, "worker loop error");
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  await db.end();
  logger.info("worker stopped");
  process.exit(0);
}
// graceful shutdown: finish the in-flight job, then exit
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => { running = false; });
void loop();
