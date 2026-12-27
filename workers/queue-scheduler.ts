import "dotenv/config";
import { prisma } from "@/lib/database/prisma";
import { getEnv } from "@/lib/env";
import { SCHEDULER_HEARTBEAT, SCHEDULER_LOCK, createEmailQueue, schedulerTick } from "@/lib/queue/email";
import { createQueueConnection } from "@/lib/queue/sheets";
import { checkAllReplies } from "@/lib/email/replies";

const INTERVAL_MS = 15_000;
const REPLY_CHECK_EVERY_MS = 5 * 60_000;
let lastReplyCheck = 0;

/** Every 15 seconds: start due campaigns, recover crashed sends, hand due emails to the queue, complete finished campaigns. */
async function main() {
  const env = getEnv();
  if (!env.REDIS_URL) throw new Error("REDIS_URL is required to run the scheduler.");
  const connection = createQueueConnection(env.REDIS_URL);
  const queue = createEmailQueue(connection);

  let running = false;
  const tick = async () => {
    if (running) return; // a slow pass (for example many reply checks) must not overlap with the next one
    running = true;
    try {
      // A lock avoids two scheduler instances enqueueing at once. Duplicate sends are prevented elsewhere (jobId + DB claim).
      const got = await connection.set(SCHEDULER_LOCK, String(process.pid), "PX", INTERVAL_MS - 1000, "NX");
      await connection.set(SCHEDULER_HEARTBEAT, String(Date.now()), "EX", 90);
      if (!got) return;
      const r = await schedulerTick(queue);
      if (r.activated || r.recovered || r.enqueued || r.completed) console.log("[scheduler]", JSON.stringify(r));
      if (env.EMAIL_PROVIDER === "gmail" && Date.now() - lastReplyCheck >= REPLY_CHECK_EVERY_MS) {
        lastReplyCheck = Date.now();
        const rr = await checkAllReplies();
        if (rr.replies || rr.bounces) console.log("[scheduler] replies", JSON.stringify(rr));
      }
    } catch (err) {
      console.error("[scheduler] tick failed:", (err as Error).message);
    } finally {
      running = false;
    }
  };
  await tick();
  const timer = setInterval(tick, INTERVAL_MS);
  console.log("[scheduler] started");

  const shutdown = async (signal: string) => {
    console.log(`[scheduler] ${signal}, shutting down`);
    clearInterval(timer);
    await queue.close();
    await connection.quit();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => { console.error("[scheduler] fatal:", err.message); process.exit(1); });
