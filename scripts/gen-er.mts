/** Generates the ER diagram (Mermaid) from the LIVE schema so it cannot drift from the migrations. */
import fs from "node:fs";
import path from "node:path";
import { createPool } from "../apps/api/src/db.js";

const db = createPool(process.env.DATABASE_URL!, 2);
const cols = (await db.query(`
  SELECT c.table_name, c.column_name, c.data_type, c.is_nullable,
         EXISTS (SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage k USING (constraint_name, table_schema)
                  WHERE tc.constraint_type='PRIMARY KEY' AND k.table_name=c.table_name AND k.column_name=c.column_name AND tc.table_schema='public') AS pk
    FROM information_schema.columns c JOIN information_schema.tables t ON t.table_name=c.table_name AND t.table_schema=c.table_schema AND t.table_type='BASE TABLE'
   WHERE c.table_schema='public' AND c.table_name <> 'schema_migrations' ORDER BY c.table_name, c.ordinal_position`)).rows;
const fks = (await db.query(`
  SELECT cl.relname AS child, pl.relname AS parent, a.attname AS col, a.attnotnull AS required
    FROM pg_constraint con JOIN pg_class cl ON cl.oid=con.conrelid JOIN pg_class pl ON pl.oid=con.confrelid
    JOIN pg_attribute a ON a.attrelid=con.conrelid AND a.attnum = ANY (con.conkey)
   WHERE con.contype='f' AND cl.relnamespace='public'::regnamespace ORDER BY 1,2,3`)).rows;
const uniq = new Set((await db.query(`SELECT cl.relname || '.' || a.attname AS k FROM pg_index i JOIN pg_class cl ON cl.oid=i.indrelid JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indisunique AND i.indnatts=1 AND cl.relnamespace='public'::regnamespace`)).rows.map((r) => r.k));

const tables = new Map<string, typeof cols>();
for (const c of cols) (tables.get(c.table_name) ?? tables.set(c.table_name, []).get(c.table_name)!).push(c);
const type = (t: string) => t.replace("timestamp with time zone", "timestamptz").replace("character varying", "varchar").replace(/\s/g, "_");
let md = "erDiagram\n";
for (const [t, cs] of tables) {
  md += `  ${t} {\n`;
  const fk = new Set(fks.filter((f) => f.child === t).map((f) => f.col));
  for (const c of cs) md += `    ${type(c.data_type)} ${c.column_name}${c.pk ? " PK" : fk.has(c.column_name) ? " FK" : uniq.has(`${t}.${c.column_name}`) ? " UK" : ""}\n`;
  md += "  }\n";
}
for (const f of fks) md += `  ${f.parent} ${f.required ? "||" : "|o"}--o{ ${f.child} : "${f.col}"\n`;

const out = path.resolve(import.meta.dirname, "../database/diagrams");
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "er.mmd"), md);
fs.writeFileSync(path.join(out, "er.md"), `# ER diagram (generated from the live schema by \`npm run docs:er\`)\n\n\`\`\`mermaid\n${md}\`\`\`\n`);
console.log(`${tables.size} tables, ${fks.length} foreign keys`);
await db.end();
