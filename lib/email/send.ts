import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/database/prisma";
import { getEnv } from "@/lib/env";
import { EmailSendError, backoffMs, classifyGmailError } from "@/lib/email/errors";
import { getEmailProvider, newMessageId, type EmailProvider } from "@/lib/email/provider";
import { emailFooter } from "@/lib/email/unsubscribe";
import { isInWindow, nextOpenSlot, type Schedule } from "@/lib/scheduling/slots";
import { startOfDay, startOfNextDay } from "@/lib/time";

export type SendOutcome =
  | { outcome: "sent"; messageId: string }
  | { outcome: "skipped"; reason: string }
  | { outcome: "cancelled"; reason: string }
  | { outcome: "deferred"; reason: string; until?: Date }
  | { outcome: "retry"; reason: string; at: Date }
  | { outcome: "failed"; reason: string }
  | { outcome: "quota"; reason: string; until: Date; source: "limit" | "gmail" }
  | { outcome: "auth_error"; reason: string };

const AUTH_RETRY_MS = 15 * 60_000;
type JobWithContext = Prisma.EmailJobGetPayload<{ include: { recipient: { include: { lead: true } }; campaign: true } }>;

function evt(tx: Prisma.TransactionClient, j: JobWithContext, type: Prisma.EmailEventUncheckedCreateInput["type"], metadata: Prisma.InputJsonValue = {}) {
  return tx.emailEvent.create({ data: { userId: j.userId, campaignId: j.campaignId, recipientId: j.recipientId, emailJobId: j.id, leadId: j.recipient.leadId, type, metadata } });
}

/** Puts the job back in the queue without counting this as an attempt. */
async function release(j: JobWithContext, data: { nextAttemptAt?: Date | null; reason: string; event?: boolean }) {
  await prisma.$transaction(async (tx) => {
    await tx.emailJob.update({ where: { id: j.id }, data: { status: "QUEUED", attempts: { decrement: 1 }, nextAttemptAt: data.nextAttemptAt ?? null, lastError: data.reason } });
    if (j.recipient.status === "SENDING") await tx.campaignRecipient.update({ where: { id: j.recipientId }, data: { status: "QUEUED" } });
    if (data.event) await evt(tx, j, "RETRY_SCHEDULED", { reason: data.reason, at: data.nextAttemptAt?.toISOString() ?? null });
  });
}

async function cancel(j: JobWithContext, reason: string, opts: { event: "CANCELLED" | "SKIPPED_SUPPRESSED"; recipient: "APPROVED" | "EXCLUDED" | "UNSUBSCRIBED"; lead?: "UNSUBSCRIBED" | "SUPPRESSED" }) {
  await prisma.$transaction(async (tx) => {
    await tx.emailJob.update({ where: { id: j.id }, data: { status: "CANCELLED", lastError: reason } });
    await tx.campaignRecipient.update({ where: { id: j.recipientId }, data: { status: opts.recipient } });
    if (opts.lead && !["UNSUBSCRIBED", "REPLIED"].includes(j.recipient.lead.status)) await tx.lead.update({ where: { id: j.recipient.leadId }, data: { status: opts.lead } });
    await evt(tx, j, opts.event, { reason });
  });
}

/**
 * Sends one queued job. Safe to call repeatedly: only a QUEUED job that is due is claimed, and the unique
 * (recipientId, step) + idempotencyKey constraints make a second job for the same email impossible.
 * Everything that could make sending wrong (suppression, exclusion, approval, campaign state, daily caps)
 * is re-checked here, immediately before the provider call.
 */
export async function sendEmailJob(jobId: string, deps: { provider?: EmailProvider; now?: Date; /** test seam: runs right before the final safety re-check */ beforeSend?: () => Promise<void> } = {}): Promise<SendOutcome> {
  const now = deps.now ?? new Date();
  const claimed = await prisma.emailJob.updateMany({
    where: { id: jobId, status: "QUEUED", scheduledAt: { lte: now }, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
    data: { status: "SENDING", attempts: { increment: 1 } },
  });
  if (claimed.count === 0) return { outcome: "skipped", reason: "Job is not ready (already handled, scheduled for later, or backing off)." };

  const job = await prisma.emailJob.findUniqueOrThrow({ where: { id: jobId }, include: { recipient: { include: { lead: true } }, campaign: true } });
  const { recipient, campaign } = job;
  const lead = recipient.lead;

  // 1. Campaign state
  if (campaign.status === "CANCELLED") { const reason = "Campaign was cancelled."; await cancel(job, reason, { event: "CANCELLED", recipient: "APPROVED" }); return { outcome: "cancelled", reason }; }
  if (campaign.status !== "RUNNING") { const reason = `Campaign is ${campaign.status.toLowerCase()}.`; await release(job, { reason }); return { outcome: "deferred", reason }; }

  // 2. Suppression, checked immediately before sending
  const suppression = await prisma.suppression.findUnique({ where: { userId_email: { userId: job.userId, email: job.toEmail.toLowerCase() } }, select: { reason: true } });
  if (suppression) {
    const reason = `Address is suppressed (${suppression.reason.toLowerCase()}).`;
    const unsub = suppression.reason === "UNSUBSCRIBED";
    await cancel(job, reason, { event: "SKIPPED_SUPPRESSED", recipient: unsub ? "UNSUBSCRIBED" : "EXCLUDED", lead: unsub ? "UNSUBSCRIBED" : "SUPPRESSED" });
    return { outcome: "cancelled", reason };
  }
  // 3. Contact and recipient state
  if (lead.excluded || ["INVALID", "UNSUBSCRIBED", "SUPPRESSED", "REPLIED"].includes(lead.status)) {
    const reason = lead.excluded ? "Contact is excluded." : `Contact is ${lead.status.toLowerCase()}.`;
    await cancel(job, reason, { event: "CANCELLED", recipient: "EXCLUDED" });
    return { outcome: "cancelled", reason };
  }
  if (!["QUEUED", "SENDING"].includes(recipient.status) || !recipient.approvedAt) {
    const reason = "Recipient is not approved and queued.";
    await cancel(job, reason, { event: "CANCELLED", recipient: "APPROVED" });
    return { outcome: "cancelled", reason };
  }
  if (!job.subject.trim() || !job.body.trim() || job.toEmail.toLowerCase() !== lead.email.toLowerCase()) {
    const reason = "The stored email is empty or no longer matches the contact.";
    await prisma.$transaction(async (tx) => {
      await tx.emailJob.update({ where: { id: job.id }, data: { status: "FAILED", lastError: reason } });
      await tx.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "FAILED" } });
      await evt(tx, job, "FAILED", { reason });
    });
    return { outcome: "failed", reason };
  }

  // 4. The schedule is enforced here too, not only when the campaign was launched: retries, backoff, pauses and quota deferrals
  //    can all leave a job due at a moment outside the daily window, and a backlog must never be sent in a burst.
  const schedule: Schedule = { timezone: campaign.timezone, sendDays: campaign.sendDays, windowStartMinute: campaign.windowStartMinute, windowEndMinute: campaign.windowEndMinute, intervalSeconds: campaign.intervalSeconds, maxPerDay: campaign.maxPerDay };
  if (!isInWindow(now, schedule)) {
    const until = nextOpenSlot(now, schedule, new Date(now.getTime() + 3600_000));
    const reason = "Outside the campaign's sending window.";
    await release(job, { nextAttemptAt: until, reason });
    return { outcome: "deferred", reason, until };
  }
  const lastSent = await prisma.emailJob.findFirst({ where: { campaignId: campaign.id, status: "SENT", sentAt: { not: null } }, orderBy: { sentAt: "desc" }, select: { sentAt: true } });
  if (lastSent?.sentAt && now.getTime() < lastSent.sentAt.getTime() + campaign.intervalSeconds * 1000) {
    const until = new Date(lastSent.sentAt.getTime() + campaign.intervalSeconds * 1000);
    const reason = "Waiting for the configured interval between emails.";
    await release(job, { nextAttemptAt: until, reason });
    return { outcome: "deferred", reason, until };
  }

  // 5. Daily caps (campaign limit and per-account safety limit). Hitting a cap is not a failure: the job waits for the next open slot.
  const dayStart = startOfDay(now, campaign.timezone);
  const [campaignToday, accountToday] = await Promise.all([
    prisma.emailJob.count({ where: { campaignId: campaign.id, status: "SENT", sentAt: { gte: dayStart } } }),
    prisma.emailJob.count({ where: { userId: job.userId, status: "SENT", sentAt: { gte: dayStart }, campaign: campaign.gmailConnectionId ? { gmailConnectionId: campaign.gmailConnectionId } : { gmailConnectionId: null } } }),
  ]);
  if (campaignToday >= campaign.maxPerDay || accountToday >= getEnv().EMAIL_DAILY_LIMIT) {
    const tomorrow = startOfNextDay(now, campaign.timezone);
    const until = nextOpenSlot(tomorrow, schedule, tomorrow);
    const reason = campaignToday >= campaign.maxPerDay ? "Campaign daily limit reached." : "Account daily sending limit reached.";
    await release(job, { nextAttemptAt: until, reason, event: true });
    return { outcome: "quota", reason, until, source: "limit" };
  }

  // 6. Mark sending, then call the provider
  await prisma.$transaction(async (tx) => {
    await tx.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "SENDING" } });
    await evt(tx, job, "SENDING", { attempt: job.attempts });
  });

  const fail = async (err: EmailSendError): Promise<SendOutcome> => {
    const reason = err.message.slice(0, 500);
    if (err.kind === "QUOTA") {
      const until = new Date(Math.max(startOfNextDay(now, campaign.timezone).getTime(), now.getTime() + (err.retryAfterMs ?? 0)));
      await release({ ...job, recipient: { ...recipient, status: "SENDING" } }, { nextAttemptAt: until, reason, event: true });
      return { outcome: "quota", reason, until, source: "gmail" };
    }
    if (err.kind === "AMBIGUOUS") {
      // The request may have reached Gmail. Resending could email the person twice, so it is never retried automatically.
      const note = `${reason} It may or may not have been delivered: check the Sent folder for ${job.rfcMessageId ?? "this message"}. It was not resent automatically.`.slice(0, 500);
      await prisma.$transaction(async (tx) => {
        await tx.emailJob.update({ where: { id: job.id }, data: { status: "FAILED", lastError: note } });
        await tx.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "FAILED" } });
        await evt(tx, job, "FAILED", { reason: note, kind: "AMBIGUOUS", reconcile: true });
      });
      return { outcome: "failed", reason: note };
    }
    if (err.kind === "AUTH") {
      if (campaign.gmailConnectionId) await prisma.googleConnection.update({ where: { id: campaign.gmailConnectionId }, data: { status: "ERROR", lastError: reason } });
      await release({ ...job, recipient: { ...recipient, status: "SENDING" } }, { nextAttemptAt: new Date(now.getTime() + AUTH_RETRY_MS), reason, event: true });
      return { outcome: "auth_error", reason };
    }
    const retryable = err.kind === "TEMPORARY" && job.attempts < campaign.maxAttempts;
    if (retryable) {
      const at = new Date(now.getTime() + Math.max(backoffMs(job.attempts), err.retryAfterMs ?? 0));
      await prisma.$transaction(async (tx) => {
        await tx.emailJob.update({ where: { id: job.id }, data: { status: "QUEUED", nextAttemptAt: at, lastError: reason } });
        await tx.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "QUEUED" } });
        await evt(tx, job, "RETRY_SCHEDULED", { reason, attempt: job.attempts, at: at.toISOString() });
      });
      return { outcome: "retry", reason, at };
    }
    await prisma.$transaction(async (tx) => {
      await tx.emailJob.update({ where: { id: job.id }, data: { status: "FAILED", lastError: reason } });
      await tx.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "FAILED" } });
      await evt(tx, job, "FAILED", { reason, kind: err.kind, attempts: job.attempts });
    });
    return { outcome: "failed", reason };
  };

  let provider: EmailProvider;
  try {
    provider = deps.provider ?? (await getEmailProvider({ userId: job.userId, connectionId: campaign.gmailConnectionId, fallbackSender: (await prisma.user.findUniqueOrThrow({ where: { id: job.userId }, select: { email: true } })).email }));
  } catch (err) {
    // Building the provider happens before any request to Gmail, so these errors are always safe to classify as "never sent".
    return fail(err instanceof EmailSendError ? err : new EmailSendError("TEMPORARY", `Could not prepare sending: ${(err as Error).message.slice(0, 150)}`));
  }

  // The Message-ID is fixed before the first attempt so a retry or manual reconciliation refers to the same message.
  const messageId = job.rfcMessageId ?? newMessageId(provider.senderEmail);
  if (!job.rfcMessageId) await prisma.emailJob.update({ where: { id: job.id }, data: { rfcMessageId: messageId } });

  // Last moment: preparing the provider can take a while (token refresh), so suppression and contact status are checked once more
  // immediately before the message leaves.
  await deps.beforeSend?.();
  const [lateSuppression, lateLead] = await Promise.all([
    prisma.suppression.findUnique({ where: { userId_email: { userId: job.userId, email: job.toEmail.toLowerCase() } }, select: { reason: true } }),
    prisma.lead.findUnique({ where: { id: lead.id }, select: { status: true, excluded: true } }),
  ]);
  if (lateSuppression || !lateLead || lateLead.excluded || ["INVALID", "UNSUBSCRIBED", "SUPPRESSED", "REPLIED"].includes(lateLead.status)) {
    const unsub = lateSuppression?.reason === "UNSUBSCRIBED" || lateLead?.status === "UNSUBSCRIBED";
    const reason = lateSuppression ? `Address is suppressed (${lateSuppression.reason.toLowerCase()}).` : "Contact can no longer be emailed.";
    await cancel(job, reason, { event: lateSuppression ? "SKIPPED_SUPPRESSED" : "CANCELLED", recipient: unsub ? "UNSUBSCRIBED" : "EXCLUDED", ...(lateSuppression ? { lead: unsub ? ("UNSUBSCRIBED" as const) : ("SUPPRESSED" as const) } : {}) });
    return { outcome: "cancelled", reason };
  }

  let result;
  try {
    // The approved text is stored unchanged; the unsubscribe footer and one-click headers are added at send time.
    const footer = emailFooter(job.userId, job.toEmail);
    result = await provider.send({ to: job.toEmail, subject: job.subject, bodyText: job.body + footer.text, messageId, extraHeaders: footer.headers });
  } catch (err) {
    return fail(classifyGmailError(err));
  }

  // The message is out. Record it atomically; if this commit fails the job stays SENDING and is never auto-resent.
  await prisma.$transaction(async (tx) => {
    await tx.emailJob.update({ where: { id: job.id }, data: { status: "SENT", sentAt: new Date(), gmailMessageId: result.messageId, gmailThreadId: result.threadId, lastError: null, nextAttemptAt: null } });
    await tx.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "SENT" } });
    if (["PENDING", "REVIEWED", "APPROVED"].includes(lead.status)) await tx.lead.update({ where: { id: lead.id }, data: { status: "CONTACTED" } });
    await evt(tx, job, "SENT", { provider: result.provider, messageId: result.messageId });
  });
  return { outcome: "sent", messageId: result.messageId };
}

/**
 * A job stuck in SENDING means the worker died mid-send, so we cannot know whether Gmail delivered it.
 * It is marked FAILED for manual reconciliation (check the Sent folder for the stored Message-ID) and is NEVER resent automatically.
 */
export async function recoverStaleSending(olderThanMs = 15 * 60_000, now = new Date()): Promise<number> {
  const stale = await prisma.emailJob.findMany({ where: { status: "SENDING", updatedAt: { lt: new Date(now.getTime() - olderThanMs) } }, include: { recipient: { include: { lead: true } }, campaign: true } });
  for (const j of stale) {
    const reason = `Interrupted while sending. It may or may not have been delivered; check the Sent folder for ${j.rfcMessageId ?? "this message"}. It was not resent.`;
    await prisma.$transaction(async (tx) => {
      await tx.emailJob.update({ where: { id: j.id }, data: { status: "FAILED", lastError: reason } });
      await tx.campaignRecipient.update({ where: { id: j.recipientId }, data: { status: "FAILED" } });
      await evt(tx, j, "FAILED", { reason, reconcile: true });
    });
  }
  return stale.length;
}
