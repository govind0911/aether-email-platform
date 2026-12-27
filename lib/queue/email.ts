import { Queue, Worker, type ConnectionOptions } from "bullmq";
import type IORedis from "ioredis";
import { completeIfDone } from "@/lib/database/campaigns";
import { writeAudit } from "@/lib/database/audit";
import { prisma } from "@/lib/database/prisma";
import type { EmailProvider } from "@/lib/email/provider";
import { recoverStaleSending, sendEmailJob, type SendOutcome } from "@/lib/email/send";

export const EMAIL_QUEUE = "email-send";
export const EMAIL_WORKER_HEARTBEAT = "aether:worker:email:heartbeat";
export const SCHEDULER_HEARTBEAT = "aether:worker:scheduler:heartbeat";
export const SCHEDULER_LOCK = "aether:lock:scheduler";
export type EmailQueueJob = { emailJobId: string };

export function createEmailQueue(connection: ConnectionOptions, prefix = "aether") {
  const queue = new Queue<EmailQueueJob>(EMAIL_QUEUE, { connection, prefix });
  queue.on("error", (err) => console.error("[email-queue]", err.message));
  return queue;
}

/**
 * Hands due jobs to BullMQ. The database stays the source of truth: `jobId` is the EmailJob id so BullMQ ignores duplicates,
 * and `removeOnComplete/Fail` frees the id so a retried (backing-off) job can be enqueued again once it is due.
 * If Redis is wiped, the next tick simply enqueues again; `sendEmailJob` claims by DB status so nothing is sent twice.
 */
export async function enqueueDueJobs(queue: Queue<EmailQueueJob>, now = new Date(), limit = 50): Promise<number> {
  // Jobs already in the queue would otherwise fill the window and starve later ones, so look past them.
  const counts = await queue.getJobCounts("waiting", "active", "delayed");
  const inQueue = (counts.waiting ?? 0) + (counts.active ?? 0) + (counts.delayed ?? 0);
  const due = await prisma.emailJob.findMany({
    where: { status: "QUEUED", scheduledAt: { lte: now }, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }], campaign: { status: "RUNNING" } },
    orderBy: { scheduledAt: "asc" }, take: limit + inQueue, select: { id: true },
  });
  // Read the current queue window once instead of issuing one Redis round-trip per candidate.
  // The DB remains the source of truth; deterministic BullMQ job IDs protect against races
  // between this snapshot and the bulk insert.
  const existing = inQueue > 0
    ? await queue.getJobs(["waiting", "active", "delayed"], 0, inQueue - 1)
    : [];
  const existingIds = new Set(existing.map((job) => job.id));
  const candidates = due.filter((job) => !existingIds.has(job.id)).slice(0, limit);

  if (candidates.length === 0) return 0;
  await queue.addBulk(candidates.map((job) => ({
    name: "send",
    data: { emailJobId: job.id },
    opts: { jobId: job.id, removeOnComplete: true, removeOnFail: true, attempts: 1 },
  })));
  return candidates.length;
}

/** SCHEDULED campaigns whose start time has arrived become RUNNING. */
export async function activateDueCampaigns(now = new Date()): Promise<number> {
  return (await prisma.campaign.updateMany({ where: { status: "SCHEDULED", startAt: { lte: now } }, data: { status: "RUNNING" } })).count;
}

/**
 * Sends one job and applies campaign-level consequences:
 * a Gmail quota or authentication problem pauses the whole campaign (so we stop hammering Google) and records why.
 */
export async function processEmailJob(emailJobId: string, deps: { provider?: EmailProvider; now?: Date } = {}): Promise<SendOutcome> {
  const job = await prisma.emailJob.findUnique({ where: { id: emailJobId }, select: { campaignId: true, userId: true } });
  if (!job) return { outcome: "skipped", reason: "Job no longer exists." };
  const outcome = await sendEmailJob(emailJobId, deps);

  // Our own daily caps just defer the job; only a Gmail-reported quota or an authentication problem pauses the campaign.
  if (outcome.outcome === "auth_error" || (outcome.outcome === "quota" && outcome.source === "gmail")) {
    const paused = await prisma.campaign.updateMany({ where: { id: job.campaignId, status: "RUNNING" }, data: { status: "PAUSED" } });
    if (paused.count) {
      await writeAudit({ userId: job.userId, action: "campaigns.auto_paused", entityType: "Campaign", entityId: job.campaignId, metadata: { reason: outcome.reason, kind: outcome.outcome } });
    }
  }
  if (["sent", "failed", "cancelled"].includes(outcome.outcome)) await completeIfDone(job.campaignId);
  return outcome;
}

export function createEmailWorker(opts: { connection: ConnectionOptions; prefix?: string; provider?: EmailProvider; concurrency?: number }) {
  return new Worker<EmailQueueJob>(
    EMAIL_QUEUE,
    async (job) => {
      const outcome = await processEmailJob(job.data.emailJobId, opts.provider ? { provider: opts.provider } : {});
      return { outcome: outcome.outcome };
    },
    { connection: opts.connection, prefix: opts.prefix ?? "aether", concurrency: opts.concurrency ?? 1, limiter: { max: 1, duration: 1000 } },
  );
}

/** One scheduler pass. Safe to run often and from several processes. */
export async function schedulerTick(queue: Queue<EmailQueueJob>, now = new Date()) {
  const activated = await activateDueCampaigns(now);
  const recovered = await recoverStaleSending(15 * 60_000, now);
  const enqueued = await enqueueDueJobs(queue, now);
  const running = await prisma.campaign.findMany({ where: { status: "RUNNING" }, select: { id: true } });
  let completed = 0;
  for (const c of running) if (await completeIfDone(c.id, now)) completed += 1;
  return { activated, recovered, enqueued, completed };
}

export async function queueStatus(queue: Queue<EmailQueueJob>, redis: IORedis | null) {
  const counts = await queue.getJobCounts("waiting", "active", "delayed", "failed");
  const alive = async (key: string) => (redis ? (await redis.get(key)) !== null : null);
  return { counts, emailWorkerAlive: await alive(EMAIL_WORKER_HEARTBEAT), schedulerAlive: await alive(SCHEDULER_HEARTBEAT) };
}
