import { Queue, Worker, type ConnectionOptions } from "bullmq";
import IORedis from "ioredis";
import { prisma } from "@/lib/database/prisma";
import { runSync } from "@/lib/sheets/run-sync";
import type { SheetsApi } from "@/lib/google/sheets";

export const SHEETS_QUEUE = "sheets-sync";
export const WORKER_HEARTBEAT_KEY = "aether:worker:sheets:heartbeat";
export type SheetSyncJob = { sourceId: string };

const SCHEDULER_PREFIX = "sheet-source:";
export const schedulerId = (sourceId: string) => `${SCHEDULER_PREFIX}${sourceId}`;

/** BullMQ needs its own connection with maxRetriesPerRequest disabled. */
export function createQueueConnection(url: string): IORedis {
  const conn = new IORedis(url, { maxRetriesPerRequest: null });
  // Without a listener an unexpected Redis error could crash the whole worker process.
  conn.on("error", (err) => console.error("[redis:queue]", err.message));
  return conn;
}

export function createSheetsQueue(connection: ConnectionOptions, prefix = "aether") {
  const queue = new Queue<SheetSyncJob>(SHEETS_QUEUE, { connection, prefix });
  queue.on("error", (err) => console.error("[sheets-queue]", err.message));
  return queue;
}

/**
 * Makes the set of repeating jobs match the database: one scheduler per active source whose Google
 * connection is healthy. Schedulers are only touched when missing or when the interval changed, because
 * re-upserting an unchanged scheduler would keep resetting its next run time.
 */
export async function reconcileSheetSchedulers(queue: Queue<SheetSyncJob>) {
  const wanted = await prisma.sheetSource.findMany({
    where: { isActive: true, connection: { status: "ACTIVE" } },
    select: { id: true, syncIntervalMinutes: true },
  });
  const wantedIds = new Map(wanted.map((s) => [schedulerId(s.id), s]));
  const existing = await queue.getJobSchedulers(0, -1);
  const existingByKey = new Map(existing.map((s) => [s.key, s]));

  let upserted = 0;
  for (const [key, src] of wantedIds) {
    const every = src.syncIntervalMinutes * 60_000;
    if (existingByKey.get(key)?.every === every) continue;
    await queue.upsertJobScheduler(key, { every }, { name: "sync", data: { sourceId: src.id }, opts: { removeOnComplete: 50, removeOnFail: 200, attempts: 1 } });
    upserted += 1;
  }
  let removed = 0;
  for (const s of existing) {
    if (s.key.startsWith(SCHEDULER_PREFIX) && !wantedIds.has(s.key)) {
      await queue.removeJobScheduler(s.key);
      removed += 1;
    }
  }
  return { upserted, removed };
}

export function createSheetsWorker(opts: { connection: ConnectionOptions; prefix?: string; api?: SheetsApi; concurrency?: number }) {
  return new Worker<SheetSyncJob>(
    SHEETS_QUEUE,
    async (job) => {
      const result = await runSync(job.data.sourceId, opts.api ? { api: opts.api } : {});
      if (result.status === "error") throw new Error(result.error);
      return result.status === "ok" ? { created: result.stats.created, updated: result.stats.updated, removed: result.stats.removed } : { skipped: result.reason };
    },
    { connection: opts.connection, prefix: opts.prefix ?? "aether", concurrency: opts.concurrency ?? 2 },
  );
}

/** Used by the web app to show whether a worker process is alive. */
export async function isSheetsWorkerAlive(redis: IORedis | null): Promise<boolean | null> {
  if (!redis) return null;
  try {
    return (await redis.get(WORKER_HEARTBEAT_KEY)) !== null;
  } catch {
    return null;
  }
}
