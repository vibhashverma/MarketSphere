import pg from "pg";
import pino from "pino";
import { loadEnv } from "@marketsphere/shared-config";

const log = pino({ level: process.env.LOG_LEVEL ?? "info" });
const env = loadEnv();
const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 3 });
let running = true;

// Phase 1 skeleton: heartbeat loop. Phase 5 adds the jobs-table poller (FOR UPDATE SKIP LOCKED).
async function loop() {
  while (running) {
    log.debug("worker tick");
    await new Promise((r) => setTimeout(r, 5000));
  }
  await pool.end();
  log.info("worker stopped");
}
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => { running = false; });
log.info("worker started");
void loop();
