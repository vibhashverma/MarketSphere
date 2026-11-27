/** One-shot bootstrap used by Docker/CI/deploy: apply migrations, seed reference data (roles/permissions), optional demo data. */
import { createPool } from "../db.js";
import { migrate } from "./migrate.js";
import { seedDemo, seedReference } from "./seed.js";

const pool = createPool(process.env.DATABASE_URL!, 2);
try {
  console.log("migrations applied:", await migrate(pool));
  await seedReference(pool);
  if (process.env.SEED_DEMO === "true") {
    if (process.env.NODE_ENV === "production") throw new Error("Refusing to seed demo users in production");
    await seedDemo(pool);
    console.log("demo data seeded (synthetic)");
  }
} finally {
  await pool.end();
}
