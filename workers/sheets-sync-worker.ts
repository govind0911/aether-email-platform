import "dotenv/config";
import { prisma } from "@/lib/database/prisma";
import { getEnv } from "@/lib/env";
import { WORKER_HEARTBEAT_KEY, createQueueConnection, createSheetsQueue, createSheetsWorker, reconcileSheetSchedulers } from "@/lib/queue/sheets";

async function main() {
  const url = getEnv().REDIS_URL;
  if (!url) throw new Error("REDIS_URL is required to run the Sheets sync worker.");

  const connection = createQueueConnection(url);
  const queue = createSheetsQueue(connection);
  const worker = createSheetsWorker({ connection });
  const heartbeat = createQueueConnection(url);

  worker.on("completed", (job, result) => console.log(`[sheets-sync] ${job.data.sourceId} ok`, JSON.stringify(result)));
  worker.on("failed", (job, err) => console.error(`[sheets-sync] ${job?.data.sourceId} failed: ${err.message}`));
  worker.on("error", (err) => console.error("[sheets-sync] worker error:", err.message));

  const tick = async () => {
    try {
      const r = await reconcileSheetSchedulers(queue);
      if (r.upserted || r.removed) console.log(`[sheets-sync] schedulers: +${r.upserted} -${r.removed}`);
      await heartbeat.set(WORKER_HEARTBEAT_KEY, String(Date.now()), "EX", 120);
    } catch (err) {
      console.error("[sheets-sync] reconcile failed:", (err as Error).message);
    }
  };
  await tick();
  const reconcileTimer = setInterval(tick, 30_000);
  console.log("[sheets-sync] worker started");

  const shutdown = async (signal: string) => {
    console.log(`[sheets-sync] ${signal}, shutting down`);
    clearInterval(reconcileTimer);
    await worker.close();
    await queue.close();
    await heartbeat.quit();
    await connection.quit();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error("[sheets-sync] fatal:", err.message);
  process.exit(1);
});
