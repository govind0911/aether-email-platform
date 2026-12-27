import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/database/prisma";
import { saveGoogleConnection } from "@/lib/database/connections";
import { EmailSendError } from "@/lib/email/errors";
import { createMockProvider } from "@/lib/email/mock";
import { recoverStaleSending, sendEmailJob } from "@/lib/email/send";
import { resetEnvCache } from "@/lib/env";
import { startOfNextDay } from "@/lib/time";
import { makeUser, wipe } from "./helpers/api";

beforeEach(wipe);
afterAll(async () => { await wipe(); await prisma.$disconnect(); });

const NOW = new Date("2026-12-09T10:00:00Z");
const provider = (fail?: (n: number) => EmailSendError | null) => createMockProvider({ senderEmail: "me@gmail.com", fail: fail ? (_i, n) => fail(n) : undefined });

async function setup(over: { campaign?: object; lead?: object; recipient?: object; job?: object; name?: string; withConnection?: boolean } = {}) {
  const a = await makeUser(over.name ?? "a");
  const conn = over.withConnection ? await saveGoogleConnection({ userId: a.user.id, googleAccountId: "g", email: "me@gmail.com", scopes: ["https://www.googleapis.com/auth/gmail.send"], refreshToken: "rt" }) : null;
  const lead = await prisma.lead.create({ data: { userId: a.user.id, email: "ana@acme.example", name: "Ana", status: "APPROVED", ...over.lead } });
  const campaign = await prisma.campaign.create({ data: { userId: a.user.id, name: "C", status: "RUNNING", gmailConnectionId: conn?.id, ...over.campaign } });
  const recipient = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, status: "QUEUED", approvedAt: new Date(), generatedSubject: "Hi Ana", generatedBody: "Hello Ana, a stored body.", ...over.recipient } });
  const job = await prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: recipient.id, idempotencyKey: `${recipient.id}:0`, toEmail: lead.email, subject: "Hi Ana", body: "Hello Ana, a stored body.", scheduledAt: new Date(NOW.getTime() - 1000), ...over.job } });
  return { a, conn, lead, campaign, recipient, job };
}
const job = (id: string) => prisma.emailJob.findUniqueOrThrow({ where: { id } });
const events = (recipientId: string) => prisma.emailEvent.findMany({ where: { recipientId }, orderBy: { occurredAt: "asc" } }).then((e) => e.map((x) => x.type));

describe("successful send", () => {
  it("sends the stored email once and records ids, statuses and events", async () => {
    const s = await setup();
    const p = provider();
    const r = await sendEmailJob(s.job.id, { provider: p, now: NOW });
    expect(r).toMatchObject({ outcome: "sent" });
    expect(p.sent).toHaveLength(1);
    expect(p.sent[0]).toMatchObject({ to: "ana@acme.example", subject: "Hi Ana" });
    expect(p.sent[0]!.bodyText.startsWith("Hello Ana, a stored body.\n\n--\n")).toBe(true);
    const j = await job(s.job.id);
    expect(j).toMatchObject({ status: "SENT", attempts: 1, nextAttemptAt: null, lastError: null });
    expect(j.gmailMessageId).toMatch(/^mock-/);
    expect(j.rfcMessageId).toBe(p.sent[0]!.messageId);
    expect(j.rfcMessageId).toMatch(/^<[0-9a-f-]+@gmail\.com>$/);
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: s.recipient.id } })).status).toBe("SENT");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: s.lead.id } })).status).toBe("CONTACTED");
    expect(await events(s.recipient.id)).toEqual(["SENDING", "SENT"]);
  });
  it("never sends the same job twice, even with concurrent workers", async () => {
    const s = await setup();
    const p = provider();
    const results = await Promise.all(Array.from({ length: 6 }, () => sendEmailJob(s.job.id, { provider: p, now: NOW })));
    expect(results.filter((r) => r.outcome === "sent")).toHaveLength(1);
    expect(p.sent).toHaveLength(1);
    expect(await sendEmailJob(s.job.id, { provider: p, now: NOW })).toMatchObject({ outcome: "skipped" });
    expect(p.sent).toHaveLength(1);
  });
  it("does not send jobs that are not due yet", async () => {
    const future = await setup({ job: { scheduledAt: new Date(NOW.getTime() + 60_000) } });
    const backoff = await setup({ name: "b", job: { nextAttemptAt: new Date(NOW.getTime() + 60_000) } });
    const p = provider();
    expect((await sendEmailJob(future.job.id, { provider: p, now: NOW })).outcome).toBe("skipped");
    expect((await sendEmailJob(backoff.job.id, { provider: p, now: NOW })).outcome).toBe("skipped");
    expect(p.calls()).toBe(0);
  });
  it("uses the mock provider by default and never needs Gmail", async () => {
    const s = await setup();
    expect((await sendEmailJob(s.job.id, { now: NOW })).outcome).toBe("sent");
    expect((await job(s.job.id)).gmailMessageId).toMatch(/^mock-/);
  });
});

describe("checks immediately before sending", () => {
  it("cancels when the address was suppressed after queueing", async () => {
    const s = await setup();
    await prisma.suppression.create({ data: { userId: s.a.user.id, email: "ana@acme.example", reason: "UNSUBSCRIBED" } });
    const p = provider();
    expect(await sendEmailJob(s.job.id, { provider: p, now: NOW })).toMatchObject({ outcome: "cancelled" });
    expect(p.calls()).toBe(0);
    expect((await job(s.job.id)).status).toBe("CANCELLED");
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: s.recipient.id } })).status).toBe("UNSUBSCRIBED");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: s.lead.id } })).status).toBe("UNSUBSCRIBED");
    expect(await events(s.recipient.id)).toEqual(["SKIPPED_SUPPRESSED"]);
  });
  it("treats a bounce suppression as SUPPRESSED", async () => {
    const s = await setup();
    await prisma.suppression.create({ data: { userId: s.a.user.id, email: "ana@acme.example", reason: "BOUNCED" } });
    await sendEmailJob(s.job.id, { provider: provider(), now: NOW });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: s.lead.id } })).status).toBe("SUPPRESSED");
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: s.recipient.id } })).status).toBe("EXCLUDED");
  });
  it("cancels for excluded, replied and invalid contacts, and for unapproved recipients", async () => {
    for (const over of [{ lead: { excluded: true } }, { lead: { status: "REPLIED" } }, { lead: { status: "INVALID" } }, { recipient: { approvedAt: null } }, { recipient: { status: "REJECTED" } }]) {
      await wipe();
      const s = await setup(over);
      const p = provider();
      expect((await sendEmailJob(s.job.id, { provider: p, now: NOW })).outcome).toBe("cancelled");
      expect(p.calls()).toBe(0);
    }
  });
  it("keeps the job queued while the campaign is paused or not running, and cancels it when the campaign is cancelled", async () => {
    for (const status of ["PAUSED", "DRAFT", "SCHEDULED"]) {
      await wipe();
      const s = await setup({ campaign: { status } });
      const p = provider();
      expect((await sendEmailJob(s.job.id, { provider: p, now: NOW })).outcome).toBe("deferred");
      expect(await job(s.job.id)).toMatchObject({ status: "QUEUED", attempts: 0 });
      expect(p.calls()).toBe(0);
    }
    await wipe();
    const s = await setup({ campaign: { status: "CANCELLED" } });
    expect((await sendEmailJob(s.job.id, { provider: provider(), now: NOW })).outcome).toBe("cancelled");
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: s.recipient.id } })).status).toBe("APPROVED");
  });
  it("fails jobs whose stored email is empty or no longer matches the contact", async () => {
    const s = await setup({ job: { toEmail: "someone-else@x.com" } });
    expect((await sendEmailJob(s.job.id, { provider: provider(), now: NOW })).outcome).toBe("failed");
    expect((await job(s.job.id)).status).toBe("FAILED");
  });
});

describe("errors, retries and limits", () => {
  it("retries temporary failures with exponential backoff, keeps the same message id and content, then fails at maxAttempts", async () => {
    const s = await setup({ campaign: { maxAttempts: 3 } });
    const p = provider(() => new EmailSendError("TEMPORARY", "Gmail 503"));
    const r1 = await sendEmailJob(s.job.id, { provider: p, now: NOW });
    expect(r1).toMatchObject({ outcome: "retry", at: new Date(NOW.getTime() + 60_000) });
    const afterFirst = await job(s.job.id);
    expect(afterFirst).toMatchObject({ status: "QUEUED", attempts: 1, subject: "Hi Ana", body: "Hello Ana, a stored body." });
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: s.recipient.id } })).status).toBe("QUEUED");

    expect((await sendEmailJob(s.job.id, { provider: p, now: NOW })).outcome).toBe("skipped"); // still backing off
    const t2 = new Date(NOW.getTime() + 61_000);
    expect(await sendEmailJob(s.job.id, { provider: p, now: t2 })).toMatchObject({ outcome: "retry", at: new Date(t2.getTime() + 120_000) });
    const t3 = new Date(t2.getTime() + 121_000);
    expect(await sendEmailJob(s.job.id, { provider: p, now: t3 })).toMatchObject({ outcome: "failed" });

    const final = await job(s.job.id);
    expect(final).toMatchObject({ status: "FAILED", attempts: 3, rfcMessageId: afterFirst.rfcMessageId, body: "Hello Ana, a stored body." });
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: s.recipient.id } })).status).toBe("FAILED");
    expect(p.calls()).toBe(3);
    expect(p.sent).toHaveLength(0);
  });
  it("recovers after a temporary failure with a single successful send", async () => {
    const s = await setup();
    const p = provider((n) => (n === 1 ? new EmailSendError("TEMPORARY", "blip") : null));
    await sendEmailJob(s.job.id, { provider: p, now: NOW });
    const later = new Date(NOW.getTime() + 61_000);
    expect((await sendEmailJob(s.job.id, { provider: p, now: later })).outcome).toBe("sent");
    expect(p.sent).toHaveLength(1);
    expect(await events(s.recipient.id)).toEqual(["SENDING", "RETRY_SCHEDULED", "SENDING", "SENT"]);
  });
  it("does not retry permanent failures", async () => {
    const s = await setup();
    const p = provider(() => new EmailSendError("PERMANENT", "Invalid To header"));
    expect((await sendEmailJob(s.job.id, { provider: p, now: NOW })).outcome).toBe("failed");
    expect(await job(s.job.id)).toMatchObject({ status: "FAILED", attempts: 1 });
    expect(await events(s.recipient.id)).toEqual(["SENDING", "FAILED"]);
  });
  it("defers to the next local day on a Gmail quota error without counting an attempt", async () => {
    const s = await setup({ campaign: { timezone: "Asia/Kolkata" } });
    const p = provider(() => new EmailSendError("QUOTA", "limit"));
    const r = await sendEmailJob(s.job.id, { provider: p, now: NOW });
    const until = startOfNextDay(NOW, "Asia/Kolkata");
    expect(r).toMatchObject({ outcome: "quota", until });
    expect(await job(s.job.id)).toMatchObject({ status: "QUEUED", attempts: 0, nextAttemptAt: until });
    expect((await sendEmailJob(s.job.id, { provider: provider(), now: new Date(until.getTime() - 1000) })).outcome).toBe("skipped");
  });
  it("marks the Gmail connection as errored and backs off on authentication failures", async () => {
    const s = await setup({ withConnection: true });
    const p = provider(() => new EmailSendError("AUTH", "revoked"));
    expect(await sendEmailJob(s.job.id, { provider: p, now: NOW })).toMatchObject({ outcome: "auth_error" });
    expect(await prisma.googleConnection.findUniqueOrThrow({ where: { id: s.conn!.id } })).toMatchObject({ status: "ERROR" });
    expect(await job(s.job.id)).toMatchObject({ status: "QUEUED", attempts: 0, nextAttemptAt: new Date(NOW.getTime() + 15 * 60_000) });
  });
  it("enforces the campaign daily limit and the account safety limit", async () => {
    const s = await setup({ campaign: { maxPerDay: 2 } });
    for (let i = 0; i < 2; i++) {
      const l = await prisma.lead.create({ data: { userId: s.a.user.id, email: `done${i}@x.com` } });
      const r = await prisma.campaignRecipient.create({ data: { userId: s.a.user.id, campaignId: s.campaign.id, leadId: l.id, status: "SENT" } });
      await prisma.emailJob.create({ data: { userId: s.a.user.id, campaignId: s.campaign.id, recipientId: r.id, idempotencyKey: `d${i}`, toEmail: l.email, subject: "s", body: "b", scheduledAt: NOW, status: "SENT", sentAt: new Date(NOW.getTime() - 3600_000) } });
    }
    const p = provider();
    expect(await sendEmailJob(s.job.id, { provider: p, now: NOW })).toMatchObject({ outcome: "quota", reason: "Campaign daily limit reached." });
    expect(p.calls()).toBe(0);

    await prisma.campaign.update({ where: { id: s.campaign.id }, data: { maxPerDay: 50 } });
    await prisma.emailJob.update({ where: { id: s.job.id }, data: { nextAttemptAt: null } });
    process.env.EMAIL_DAILY_LIMIT = "2"; resetEnvCache();
    try {
      expect(await sendEmailJob(s.job.id, { provider: p, now: NOW })).toMatchObject({ outcome: "quota", reason: "Account daily sending limit reached." });
    } finally { delete process.env.EMAIL_DAILY_LIMIT; resetEnvCache(); }
    expect(p.calls()).toBe(0);
  });
  it("counts only today's sends toward the daily limit", async () => {
    const s = await setup({ campaign: { maxPerDay: 1 } });
    const l = await prisma.lead.create({ data: { userId: s.a.user.id, email: "old@x.com" } });
    const r = await prisma.campaignRecipient.create({ data: { userId: s.a.user.id, campaignId: s.campaign.id, leadId: l.id, status: "SENT" } });
    await prisma.emailJob.create({ data: { userId: s.a.user.id, campaignId: s.campaign.id, recipientId: r.id, idempotencyKey: "old", toEmail: l.email, subject: "s", body: "b", scheduledAt: NOW, status: "SENT", sentAt: new Date(NOW.getTime() - 3 * 86400_000) } });
    expect((await sendEmailJob(s.job.id, { provider: provider(), now: NOW })).outcome).toBe("sent");
  });
});

describe("crash recovery", () => {
  it("marks jobs stuck in SENDING as FAILED for manual reconciliation and never resends them", async () => {
    const stuck = await setup({ job: { status: "SENDING", attempts: 1, rfcMessageId: "<abc@gmail.com>" }, recipient: { status: "SENDING" } });
    const fresh = await setup({ name: "b", job: { status: "SENDING", attempts: 1 }, recipient: { status: "SENDING" } });
    await prisma.$executeRaw`UPDATE "EmailJob" SET "updatedAt" = ${new Date(Date.now() - 3600_000)} WHERE id = ${stuck.job.id}::uuid`;
    expect(await recoverStaleSending(15 * 60_000)).toBe(1);
    const j = await job(stuck.job.id);
    expect(j.status).toBe("FAILED");
    expect(j.lastError).toMatch(/may or may not have been delivered.*<abc@gmail.com>.*not resent/);
    expect((await job(fresh.job.id)).status).toBe("SENDING");
    const p = provider();
    expect((await sendEmailJob(stuck.job.id, { provider: p, now: NOW })).outcome).toBe("skipped");
    expect(p.calls()).toBe(0);
  });
});
