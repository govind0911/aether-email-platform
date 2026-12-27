// Creates .env from .env.example and fills in freshly generated secrets. Never overwrites an existing .env.
// Usage: npm run setup:env
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.join(root, ".env");
const source = path.join(root, ".env.example");

if (fs.existsSync(target)) {
  console.error(".env already exists, so nothing was changed. Delete it first if you really want a fresh one (your secrets would be lost).");
  process.exit(1);
}
const secrets = {
  SESSION_SECRET: randomBytes(48).toString("base64"),
  UNSUBSCRIBE_SECRET: randomBytes(48).toString("base64"),
  ENCRYPTION_KEY: randomBytes(32).toString("base64"),
};
let text = fs.readFileSync(source, "utf8");
for (const [key, value] of Object.entries(secrets)) text = text.replace(new RegExp(`^${key}=$`, "m"), `${key}=${value}`);
fs.writeFileSync(target, text, { mode: 0o600 });
console.log("Created .env with generated SESSION_SECRET, UNSUBSCRIBE_SECRET and ENCRYPTION_KEY (file permissions: owner only).");
console.log("Back up ENCRYPTION_KEY and UNSUBSCRIBE_SECRET somewhere safe. Never share or commit .env.");
console.log("Still empty on purpose: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (see README section 'Google Cloud setup').");
