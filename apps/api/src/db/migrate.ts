import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "../db.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../database/migrations");

/** Forward-only SQL migrations, each in a transaction, tracked in schema_migrations. */
export async function migrate(db: Db): Promise<string[]> {
  await db.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  const applied = new Set((await db.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name as string));
  const ran: string[] = [];
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (applied.has(f)) continue;
    const client = await db.connect();
    try {
      await client.query("SELECT pg_advisory_lock(727001)");
      await client.query("BEGIN");
      await client.query(fs.readFileSync(path.join(dir, f), "utf8"));
      await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [f]);
      await client.query("COMMIT");
      ran.push(f);
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      await client.query("SELECT pg_advisory_unlock(727001)").catch(() => {});
      client.release();
    }
  }
  return ran;
}

/** Wipe all data + schema (tests / dev reset only). */
export async function resetSchema(db: Db) {
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { createPool } = await import("../db.js");
  const pool = createPool(process.env.DATABASE_URL!, 2);
  console.log("applied:", await migrate(pool));
  await pool.end();
}
