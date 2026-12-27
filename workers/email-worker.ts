import "dotenv/config";
import { prisma } from "@/lib/database/prisma";
import { getEnv } from "@/lib/env";
import { EMAIL_WORKER_HEARTBEAT, createEmailWorker } from "@/lib/queue/email";
import { createQueueConnection } from "@/lib/queue/sheets";

/** Sends emails handed over by the scheduler. Runs independently of the web app and survives restarts: all state lives in PostgreSQL. */
async function main() {
  const env = getEnv();
  if (!env.REDIS_URL) throw new Error("REDIS_URL is required to run the email worker.");
  console.log(`[email-worker] starting (provider: ${env.EMAIL_PROVIDER})`);
  const connection = createQueueConnection(env.REDIS_URL);
  const heartbeat = createQueueConnection(env.REDIS_URL);
  const worker = createEmailWorker({ connection });

  worker.on("completed", (job, r) => console.log(`[email-worker] ${job.data.emailJobId} ${r.outcome}`));
  worker.on("failed", (job, err) => console.error(`[email-worker] ${job?.data.emailJobId} crashed: ${err.message}`));
  worker.on("error", (err) => console.error("[email-worker] error:", err.message));

  const beat = () => heartbeat.set(EMAIL_WORKER_HEARTBEAT, String(Date.now()), "EX", 90).catch((e) => console.error("[email-worker] heartbeat failed:", e.message));
  await beat();
  const timer = setInterval(beat, 30_000);

  const shutdown = async (signal: string) => {
    console.log(`[email-worker] ${signal}, finishing the current job and shutting down`);
    clearInterval(timer);
    await worker.close();
    await heartbeat.quit();
    await connection.quit();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => { console.error("[email-worker] fatal:", err.message); process.exit(1); });
