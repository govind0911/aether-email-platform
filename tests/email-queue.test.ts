import IORedis from "ioredis";
import { Queue, QueueEvents } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/database/prisma";
import { EmailSendError } from "@/lib/email/errors";
import { createMockProvider } from "@/lib/email/mock";
import { EMAIL_QUEUE, activateDueCampaigns, createEmailWorker, enqueueDueJobs, processEmailJob, queueStatus, schedulerTick, type EmailQueueJob } from "@/lib/queue/email";
import { makeUser, wipe } from "./helpers/api";

const PREFIX = `aether-test-email-${process.pid}`;
let connection: IORedis;
let queue: Queue<EmailQueueJob>;
const past = () => new Date(Date.now() - 60_000);

beforeAll(() => {
  connection = new IORedis(process.env.TEST_REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: null });
  queue = new Queue<EmailQueueJob>(EMAIL_QUEUE, { connection, prefix: PREFIX });
});
beforeEach(async () => { await wipe(); await queue.obliterate({ force: true }); });
afterAll(async () => {
  await queue.obliterate({ force: true }); await queue.close(); await connection.quit();
  await wipe(); await prisma.$disconnect();
});

async function campaignWith(n: number, over: { campaign?: object; job?: (i: number) => object; name?: string } = {}) {
  const a = await makeUser(over.name ?? "a");
  const campaign = await prisma.campaign.create({ data: { userId: a.user.id, name: "C", status: "RUNNING", maxPerDay: 500, windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7], intervalSeconds: 1, timezone: "UTC", ...over.campaign } });
  const jobs = [];
  for (let i = 0; i < n; i++) {
    const lead = await prisma.lead.create({ data: { userId: a.user.id, email: `l${i}-${over.name ?? "a"}@x.com`, status: "APPROVED" } });
    const recipient = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, status: "QUEUED", approvedAt: new Date(), generatedSubject: "s", generatedBody: "a stored body" } });
    jobs.push(await prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: recipient.id, idempotencyKey: `${recipient.id}:0`, toEmail: lead.email, subject: "Hi", body: "Hello there, stored.", scheduledAt: past(), ...over.job?.(i) } }));
  }
  return { a, campaign, jobs };
}
const mock = () => createMockProvider({ senderEmail: "me@x.com" });
/** Like waitFor, but also runs the scheduler (as the real scheduler process does every 15 s) so deferred jobs get re-enqueued. */
const tickWait = async (queue: Queue<EmailQueueJob>, fn: () => Promise<boolean>, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { await schedulerTick(queue).catch(() => undefined); if (await fn()) return; await new Promise((r) => setTimeout(r, 400)); } throw new Error("timed out waiting"); };
const waitFor = async (fn: () => Promise<boolean>, ms = 15_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out waiting"); };

describe("selecting due jobs", () => {
  it("enqueues only due jobs of RUNNING campaigns and never twice", async () => {
    const run = await campaignWith(2);
    await campaignWith(1, { name: "paused", campaign: { status: "PAUSED" } });
    await campaignWith(1, { name: "future", job: () => ({ scheduledAt: new Date(Date.now() + 3600_000) }) });
    await campaignWith(1, { name: "backoff", job: () => ({ nextAttemptAt: new Date(Date.now() + 3600_000) }) });
    expect(await enqueueDueJobs(queue)).toBe(2);
    expect(await enqueueDueJobs(queue)).toBe(0);
    expect((await queue.getJobs(["waiting", "delayed", "active"])).map((j) => j.id).sort()).toEqual(run.jobs.map((j) => j.id).sort());
  });
  it("respects the per-tick limit", async () => {
    await campaignWith(5);
    expect(await enqueueDueJobs(queue, new Date(), 3)).toBe(3);
    expect(await enqueueDueJobs(queue, new Date(), 3)).toBe(2);
  });
  it("activates scheduled campaigns only when their start time has arrived", async () => {
    const due = await campaignWith(1, { name: "due", campaign: { status: "SCHEDULED", startAt: past() } });
    const later = await campaignWith(1, { name: "later", campaign: { status: "SCHEDULED", startAt: new Date(Date.now() + 3600_000) } });
    expect(await activateDueCampaigns()).toBe(1);
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: due.campaign.id } })).status).toBe("RUNNING");
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: later.campaign.id } })).status).toBe("SCHEDULED");
  });
});

describe("campaign-level consequences", () => {
  it("pauses the campaign on a Gmail quota problem and records why", async () => {
    const { a, campaign, jobs } = await campaignWith(2);
    const p = createMockProvider({ senderEmail: "me@x.com", fail: () => new EmailSendError("QUOTA", "Gmail sending limit reached.") });
    expect((await processEmailJob(jobs[0]!.id, { provider: p })).outcome).toBe("quota");
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status).toBe("PAUSED");
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { userId: a.user.id, action: "campaigns.auto_paused" } });
    expect(audit.metadata).toMatchObject({ kind: "quota" });
    expect(await enqueueDueJobs(queue)).toBe(0); // paused: nothing more is handed out
  });
  it("pauses on authentication problems and keeps jobs queued", async () => {
    const { campaign, jobs } = await campaignWith(1);
    const p = createMockProvider({ senderEmail: "me@x.com", fail: () => new EmailSendError("AUTH", "revoked") });
    expect((await processEmailJob(jobs[0]!.id, { provider: p })).outcome).toBe("auth_error");
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status).toBe("PAUSED");
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: jobs[0]!.id } })).status).toBe("QUEUED");
  });
  it("does not pause for temporary failures, and completes the campaign when the last job finishes", async () => {
    const { campaign, jobs } = await campaignWith(2);
    const flaky = createMockProvider({ senderEmail: "me@x.com", fail: (_i, n) => (n === 1 ? new EmailSendError("TEMPORARY", "503") : null) });
    expect((await processEmailJob(jobs[0]!.id, { provider: flaky })).outcome).toBe("retry");
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status).toBe("RUNNING");
    const ok = mock();
    await processEmailJob(jobs[1]!.id, { provider: ok });
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status).toBe("RUNNING"); // job 0 still waiting
    await processEmailJob(jobs[0]!.id, { provider: ok, now: new Date(Date.now() + 120_000) });
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status).toBe("COMPLETED");
  });
  it("ignores jobs that no longer exist", async () => {
    expect(await processEmailJob("00000000-0000-4000-8000-000000000000")).toMatchObject({ outcome: "skipped" });
  });
});

describe("worker end to end (real Redis, mock provider)", () => {
  it("sends every due job exactly once even if the scheduler ticks repeatedly, then completes the campaign", async () => {
    const { campaign } = await campaignWith(4);
    const provider = mock();
    const worker = createEmailWorker({ connection, prefix: PREFIX, provider });
    try {
      for (let i = 0; i < 4; i++) { await schedulerTick(queue); await new Promise((r) => setTimeout(r, 50)); }
      await tickWait(queue, async () => (await prisma.emailJob.count({ where: { campaignId: campaign.id, status: "SENT" } })) === 4);
      await tickWait(queue, async () => (await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status === "COMPLETED");
    } finally { await worker.close(); }
    expect(provider.sent).toHaveLength(4);
    expect(new Set(provider.sent.map((s) => s.to)).size).toBe(4);
    expect(await prisma.emailEvent.count({ where: { campaignId: campaign.id, type: "SENT" } })).toBe(4);
  }, 45_000);

  it("two workers together still send each email once", async () => {
    const { campaign } = await campaignWith(6);
    const provider = mock();
    const w1 = createEmailWorker({ connection: connection.duplicate(), prefix: PREFIX, provider });
    const w2 = createEmailWorker({ connection: connection.duplicate(), prefix: PREFIX, provider });
    try {
      await enqueueDueJobs(queue);
      await tickWait(queue, async () => (await prisma.emailJob.count({ where: { campaignId: campaign.id, status: "SENT" } })) === 6, 45_000);
    } finally { await w1.close(); await w2.close(); }
    expect(provider.sent).toHaveLength(6);
  }, 60_000);

  it("survives losing Redis: re-enqueueing the same jobs never double-sends", async () => {
    const { campaign, jobs } = await campaignWith(3);
    await enqueueDueJobs(queue);
    await queue.obliterate({ force: true }); // simulate Redis data loss or restart without persistence
    const provider = mock();
    const worker = createEmailWorker({ connection, prefix: PREFIX, provider });
    try {
      expect(await enqueueDueJobs(queue)).toBe(3);
      await tickWait(queue, async () => (await prisma.emailJob.count({ where: { campaignId: campaign.id, status: "SENT" } })) === 3);
      // a late duplicate delivery of an already-sent job is a no-op
      await queue.add("send", { emailJobId: jobs[0]!.id }, { removeOnComplete: true });
      await new Promise((r) => setTimeout(r, 1500));
    } finally { await worker.close(); }
    expect(provider.sent).toHaveLength(3);
  }, 45_000);

  it("a paused campaign is never sent even if its jobs were already in the queue", async () => {
    const { campaign } = await campaignWith(2);
    await enqueueDueJobs(queue);
    await prisma.campaign.update({ where: { id: campaign.id }, data: { status: "PAUSED" } });
    const provider = mock();
    const worker = createEmailWorker({ connection, prefix: PREFIX, provider });
    try {
      await waitFor(async () => (await queue.getJobCounts("waiting", "active", "delayed")).waiting === 0 && (await queue.getJobCounts("active")).active === 0);
      await new Promise((r) => setTimeout(r, 500));
    } finally { await worker.close(); }
    expect(provider.calls()).toBe(0);
    expect(await prisma.emailJob.count({ where: { campaignId: campaign.id, status: "QUEUED" } })).toBe(2);
  }, 30_000);
});

describe("scheduler tick and monitoring", () => {
  it("recovers crashed sends without resending, and reports a summary", async () => {
    const { jobs } = await campaignWith(2, { job: (i) => (i === 0 ? { status: "SENDING", attempts: 1 } : {}) });
    await prisma.$executeRaw`UPDATE "EmailJob" SET "updatedAt" = ${new Date(Date.now() - 3600_000)} WHERE id = ${jobs[0]!.id}::uuid`;
    const r = await schedulerTick(queue);
    expect(r).toMatchObject({ recovered: 1, enqueued: 1 });
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: jobs[0]!.id } })).status).toBe("FAILED");
  });
  it("reports queue counts and worker heartbeats", async () => {
    await campaignWith(2);
    await enqueueDueJobs(queue);
    await connection.set("aether:worker:email:heartbeat", "1", "EX", 30);
    const s = await queueStatus(queue, connection);
    expect((s.counts.waiting ?? 0) + (s.counts.delayed ?? 0)).toBe(2);
    expect(s.emailWorkerAlive).toBe(true);
    await connection.del("aether:worker:email:heartbeat");
    expect((await queueStatus(queue, connection)).emailWorkerAlive).toBe(false);
    expect((await queueStatus(queue, null)).schedulerAlive).toBeNull();
  });
});
