// Dev/smoke-test helper: creates a local user and prints a valid session cookie value.
// Refuses to run in production. Usage: npx tsx scripts/mint-session.ts [email]
import "dotenv/config";
import { createSessionToken } from "@/lib/auth/session";
import { prisma } from "@/lib/database/prisma";

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("mint-session is disabled in production");
  const email = (process.argv[2] ?? "dev@example.com").toLowerCase();
  const user = await prisma.user.upsert({
    where: { googleSub: `dev-${email}` },
    create: { googleSub: `dev-${email}`, email, name: "Dev User" },
    update: {},
  });
  console.log(await createSessionToken(user.id));
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e.message); process.exit(1); });
