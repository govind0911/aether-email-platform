// SANDBOX-ONLY helper. Generates PostgreSQL DDL straight from prisma/schema.prisma.
// Use it only where Prisma's schema engine cannot be downloaded (offline CI, restricted sandboxes).
// On a normal machine use `npx prisma migrate dev`. This output is NOT a migration and is never committed to prisma/migrations.
// Usage: PRISMA_INTERNALS_DIR=/tmp/ddl node scripts/sandbox-ddl.mjs > /tmp/schema.sql
import { createRequire } from "node:module";
import fs from "node:fs";

const dir = process.env.PRISMA_INTERNALS_DIR;
if (!dir) {
  console.error("Set PRISMA_INTERNALS_DIR to a folder where `npm i @prisma/internals@<prisma version>` was run.");
  process.exit(1);
}
const require = createRequire(`${dir}/`);
const { getDMMF } = require("@prisma/internals");
const dmmf = await getDMMF({ datamodel: fs.readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8") });

const q = (s) => `"${s}"`;
const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;
const baseType = (f) => {
  if (f.kind === "enum") return q(f.type);
  switch (f.type) {
    case "String": return f.nativeType?.[0] === "Uuid" ? "UUID" : "TEXT";
    case "Int": return "INTEGER";
    case "Boolean": return "BOOLEAN";
    case "DateTime": return "TIMESTAMP(3)";
    case "Json": return "JSONB";
    default: throw new Error(`Unmapped type ${f.type}`);
  }
};
const defaultSql = (f) => {
  if (!f.hasDefaultValue) return "";
  const d = f.default;
  if (d && typeof d === "object" && !Array.isArray(d)) {
    if (d.name === "now") return " DEFAULT CURRENT_TIMESTAMP";
    return ""; // uuid() is generated client-side by Prisma
  }
  if (Array.isArray(d)) return ` DEFAULT ARRAY[${d.map(lit).join(",")}]::${baseType(f)}[]`;
  if (typeof d === "boolean" || typeof d === "number") return ` DEFAULT ${d}`;
  return ` DEFAULT ${lit(d)}`;
};

const out = ["DROP SCHEMA IF EXISTS public CASCADE;", "CREATE SCHEMA public;"];
for (const e of dmmf.datamodel.enums) out.push(`CREATE TYPE ${q(e.name)} AS ENUM (${e.values.map((v) => lit(v.name)).join(", ")});`);

const idx = dmmf.datamodel.indexes;
for (const m of dmmf.datamodel.models) {
  const cols = m.fields.filter((f) => f.kind === "scalar" || f.kind === "enum").map((f) => {
    const t = baseType(f) + (f.isList ? "[]" : "");
    return `  ${q(f.name)} ${t}${f.isRequired && !f.isList ? " NOT NULL" : ""}${defaultSql(f)}`;
  });
  const pk = idx.find((i) => i.model === m.name && i.type === "id");
  if (pk) cols.push(`  PRIMARY KEY (${pk.fields.map((f) => q(f.name)).join(", ")})`);
  out.push(`CREATE TABLE ${q(m.name)} (\n${cols.join(",\n")}\n);`);
}
for (const i of idx.filter((x) => x.type === "unique" || x.type === "normal")) {
  const name = `${i.model}_${i.fields.map((f) => f.name).join("_")}_${i.type === "unique" ? "key" : "idx"}`;
  out.push(`CREATE ${i.type === "unique" ? "UNIQUE " : ""}INDEX ${q(name)} ON ${q(i.model)} (${i.fields.map((f) => q(f.name)).join(", ")});`);
}
const onDelete = { Cascade: "CASCADE", SetNull: "SET NULL", Restrict: "RESTRICT", NoAction: "NO ACTION" };
for (const m of dmmf.datamodel.models) {
  for (const f of m.fields.filter((x) => x.kind === "object" && x.relationFromFields?.length)) {
    const rule = onDelete[f.relationOnDelete] ?? (f.isRequired ? "RESTRICT" : "SET NULL");
    out.push(`ALTER TABLE ${q(m.name)} ADD CONSTRAINT ${q(`${m.name}_${f.relationFromFields.join("_")}_fkey`)} FOREIGN KEY (${f.relationFromFields.map(q).join(", ")}) REFERENCES ${q(f.type)} (${f.relationToFields.map(q).join(", ")}) ON DELETE ${rule} ON UPDATE CASCADE;`);
  }
}
console.log(out.join("\n\n"));
