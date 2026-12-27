// Creates the schema in the TEST database from prisma/migrations so `npm test` can run.
// Safe by design: refuses to touch any database whose name does not end in "_test" (it DROPS the public schema).
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

async function main() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is not set. Copy it from .env.example into .env.");
  const dbName = new URL(url).pathname.replace(/^\//, "");
  if (!dbName.endsWith("_test")) throw new Error(`Refusing to reset "${dbName}": the test database name must end with _test.`);

  const dir = path.resolve(__dirname, "../prisma/migrations");
  const migrations = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  if (migrations.length === 0) throw new Error("No migrations found in prisma/migrations.");

  const client = new Client({ connectionString: url });
  await client.connect().catch((e) => { throw new Error(`Cannot connect to ${dbName}: ${e.message}. Is PostgreSQL running and does the database exist?`); });
  try {
    await client.query("DROP SCHEMA IF EXISTS public CASCADE");
    await client.query("CREATE SCHEMA public");
    for (const m of migrations) await client.query(fs.readFileSync(path.join(dir, m, "migration.sql"), "utf8"));
    const { rows } = await client.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'");
    console.log(`Test database "${dbName}" is ready: ${migrations.length} migration(s) applied, ${rows[0].n} tables.`);
  } finally {
    await client.end();
  }
}
main().catch((e) => { console.error(`test:setup failed: ${e.message}`); process.exit(1); });
