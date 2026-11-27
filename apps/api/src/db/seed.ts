import path from "node:path";
import { fileURLToPath } from "node:url";
import { ROLES, ROLE_PERMISSIONS } from "@marketsphere/shared-types";
import type { Db } from "../db.js";
import { hashPassword } from "../lib/password.js";

/** Reference data required by the app (idempotent). */
export async function seedReference(db: Db) {
  for (const r of ROLES) await db.query("INSERT INTO roles(name) VALUES ($1) ON CONFLICT DO NOTHING", [r]);
  for (const r of ROLES) {
    for (const p of ROLE_PERMISSIONS[r]) {
      await db.query("INSERT INTO permissions(code) VALUES ($1) ON CONFLICT DO NOTHING", [p]);
      await db.query(
        "INSERT INTO role_permissions(role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.name=$1 AND p.code=$2 ON CONFLICT DO NOTHING",
        [r, p],
      );
    }
  }
}

export async function createUser(db: Db, email: string, password: string, fullName: string, roles: string[]): Promise<string> {
  const hash = await hashPassword(password);
  const { rows } = await db.query(
    "INSERT INTO users(email,password_hash,full_name) VALUES ($1,$2,$3) ON CONFLICT (lower(email)) WHERE deleted_at IS NULL DO UPDATE SET full_name=EXCLUDED.full_name RETURNING id",
    [email, hash, fullName],
  );
  for (const r of roles) await db.query("INSERT INTO user_roles(user_id, role_id) SELECT $1, id FROM roles WHERE name=$2 ON CONFLICT DO NOTHING", [rows[0].id, r]);
  return rows[0].id;
}

/** Synthetic demo data (dev only). Password for all demo users: Passw0rd!demo */
export async function seedDemo(db: Db) {
  const pw = "Passw0rd!demo";
  await createUser(db, "admin@marketsphere.test", pw, "Ada Admin", ["admin", "customer"]);
  await createUser(db, "support@marketsphere.test", pw, "Sam Support", ["support", "customer"]);
  await createUser(db, "warehouse@marketsphere.test", pw, "Wes Warehouse", ["warehouse", "customer"]);
  await createUser(db, "customer@marketsphere.test", pw, "Cora Customer", ["customer"]);
  const s1 = await createUser(db, "seller1@marketsphere.test", pw, "Sol Seller", ["seller", "customer"]);
  const s2 = await createUser(db, "seller2@marketsphere.test", pw, "Sia Seller", ["seller", "customer"]);

  const cats = [["Electronics", "electronics"], ["Home", "home"], ["Fashion", "fashion"], ["Books", "books"]];
  for (const [n, s] of cats) await db.query("INSERT INTO categories(name,slug) VALUES ($1,$2) ON CONFLICT DO NOTHING", [n, s]);
  await db.query("INSERT INTO warehouses(name,code) VALUES ('Main Warehouse','WH-MAIN'),('East Warehouse','WH-EAST') ON CONFLICT DO NOTHING");

  const sellers: [string, string, string][] = [[s1, "Volt Gadgets", "volt-gadgets"], [s2, "Cozy Living", "cozy-living"]];
  for (const [uid, name, slug] of sellers) {
    const ex = await db.query("SELECT id FROM sellers WHERE owner_user_id=$1", [uid]);
    if (ex.rows[0]) continue;
    const sid = (await db.query("INSERT INTO sellers(owner_user_id,status) VALUES ($1,'active') RETURNING id", [uid])).rows[0].id;
    await db.query("INSERT INTO seller_profiles(seller_id,store_name,slug,description) VALUES ($1,$2,$3,$4)", [sid, name, slug, `${name} - synthetic demo store`]);
    await db.query("INSERT INTO seller_applications(seller_id,status,business_name) VALUES ($1,'approved',$2)", [sid, name]);
    const cat = (await db.query("SELECT id FROM categories WHERE slug=$1", [slug === "volt-gadgets" ? "electronics" : "home"])).rows[0].id;
    const items = slug === "volt-gadgets"
      ? [["Wireless Earbuds", 5999], ["USB-C Charger 65W", 2999], ["Mechanical Keyboard", 8999]]
      : [["Ceramic Mug Set", 2499], ["Linen Throw Blanket", 4999], ["Desk Lamp", 3499]];
    let n = 0;
    for (const [title, price] of items) {
      n++;
      const pid = (await db.query("INSERT INTO products(seller_id,category_id,title,description,status) VALUES ($1,$2,$3,$4,'active') RETURNING id", [sid, cat, title, `${title} (synthetic)`])).rows[0].id;
      for (const v of ["Standard", "Deluxe"]) {
        const sku = `${slug.slice(0, 4).toUpperCase()}-${n}-${v.slice(0, 3).toUpperCase()}`;
        const vid = (await db.query("INSERT INTO product_variants(product_id,sku,name,price_cents) VALUES ($1,$2,$3,$4) RETURNING id", [pid, sku, v, Number(price) + (v === "Deluxe" ? 1500 : 0)])).rows[0].id;
        await db.query("INSERT INTO inventory(variant_id,warehouse_id,on_hand) SELECT $1, id, 50 FROM warehouses ON CONFLICT DO NOTHING", [vid]);
      }
    }
  }
  await db.query("INSERT INTO discounts(code,kind,value,min_subtotal_cents,per_customer_limit) VALUES ('WELCOME10','percent',10,2000,1) ON CONFLICT DO NOTHING");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { createPool } = await import("../db.js");
  const { migrate } = await import("./migrate.js");
  const pool = createPool(process.env.DATABASE_URL!, 2);
  await migrate(pool);
  await seedReference(pool);
  if (process.env.NODE_ENV !== "production") await seedDemo(pool);
  console.log("seeded");
  await pool.end();
}
