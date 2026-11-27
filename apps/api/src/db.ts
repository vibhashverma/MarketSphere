import pg from "pg";

// bigint (money cents, counters) -> JS number; safe far beyond any realistic marketplace amount
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
/** Anything that can run a query: the pool or a transaction client. */
export type Q = Pick<pg.Pool, "query">;

export function createPool(connectionString: string, max = 10): Db {
  const pool = new pg.Pool({ connectionString, options: "-c timezone=UTC", max, connectionTimeoutMillis: 3000, statement_timeout: 15000 });
  pool.on("error", () => {});
  return pool;
}

/** Run fn in a transaction. Retries on serialization/deadlock errors. */
export async function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>, attempts = 3): Promise<T> {
  for (let i = 1; ; i++) {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      const code = (err as { code?: string }).code;
      if ((code === "40001" || code === "40P01") && i < attempts) continue;
      throw err;
    } finally {
      client.release();
    }
  }
}
