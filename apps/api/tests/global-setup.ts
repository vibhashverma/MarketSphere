import { createPool } from "../src/db.js";
import { migrate, resetSchema } from "../src/db/migrate.js";
import { seedReference } from "../src/db/seed.js";

export default async function setup() {
  const url = process.env.DATABASE_URL!;
  if (!/_test(\?|$)/.test(url)) throw new Error("Refusing to reset a non-test database: " + url.replace(/:[^:@]+@/, ":***@"));
  const db = createPool(url, 2);
  await resetSchema(db);
  await migrate(db);
  await seedReference(db);
  await db.end();
}
