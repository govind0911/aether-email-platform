import { google } from "googleapis";
import { writeAudit } from "@/lib/database/audit";
import { getRefreshToken } from "@/lib/database/connections";
import { prisma } from "@/lib/database/prisma";
import { classifyGmailError } from "@/lib/email/errors";
import { getEnv } from "@/lib/env";
import { SCOPES } from "@/lib/google/oauth";

export type ThreadMessage = { id: string; from: string };
/** The only Gmail read surface the app uses (thread metadata, From header only). Tests replace it. */
export interface GmailReader {
  getThread(threadId: string): Promise<{ messages: ThreadMessage[] } | null>;
}

export const extractAddress = (from: string) => (/<([^>]+)>/.exec(from)?.[1] ?? from).trim().toLowerCase();
const isBounceSender = (addr: string) => /^(mailer-daemon|postmaster)@/.test(addr) || /^mailer-daemon@/.test(addr);

export async function createGmailReader(args: { userId: string; connectionId: string }): Promise<GmailReader> {
  const refresh = await getRefreshToken(args.userId, args.connectionId);
  if (!refresh) throw classifyGmailError({ message: "invalid_grant" });
  const env = getEnv();
  const auth = new google.auth.OAuth2(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
  auth.setCredentials({ refresh_token: refresh });
  const gmail = google.gmail({ version: "v1", auth });
  return {
    async getThread(threadId) {
      try {
        const res = await gmail.users.threads.get({ userId: "me", id: threadId, format: "metadata", metadataHeaders: ["From"] }, { timeout: 60_000 });
        return { messages: (res.data.messages ?? []).map((m) => ({ id: m.id ?? "", from: m.payload?.headers?.find((h) => h.name?.toLowerCase() === "from")?.value ?? "" })) };
      } catch (err) {
        if ((err as { code?: number }).code === 404) return null; // thread deleted: nothing to learn
        throw classifyGmailError(err);
      }
    },
  };
}

export type ReplyCheckResult = { checked: number; replies: number; bounces: number; error?: string };
const WINDOW_DAYS = 30;
const MAX_THREADS = 200;

/**
 * Looks at the Gmail thread of each recently sent email. A message from someone other than the sender is a reply
 * (stops anything still queued for that person); a message from mailer-daemon/postmaster is a bounce notice
 * (the address is suppressed). Idempotent: handled recipients are skipped on the next pass.
 */
export async function checkRepliesForConnection(userId: string, connectionId: string, deps: { reader?: GmailReader; now?: Date } = {}): Promise<ReplyCheckResult> {
  const now = deps.now ?? new Date();
  const conn = await prisma.googleConnection.findFirst({ where: { id: connectionId, userId, status: "ACTIVE" }, select: { email: true, scopes: true } });
  if (!conn) return { checked: 0, replies: 0, bounces: 0, error: "Connection not found or needs reconnecting." };
  if (!SCOPES.gmailRead.every((s) => conn.scopes.includes(s))) return { checked: 0, replies: 0, bounces: 0, error: "Reply detection needs Gmail read access. Connect it in Settings." };

  const jobs = await prisma.emailJob.findMany({
    where: { userId, status: "SENT", gmailThreadId: { not: null }, sentAt: { gte: new Date(now.getTime() - WINDOW_DAYS * 86400_000) }, campaign: { gmailConnectionId: connectionId }, recipient: { status: "SENT" } },
    include: { recipient: { include: { lead: true } } }, orderBy: { sentAt: "desc" }, take: MAX_THREADS,
  });
  const result: ReplyCheckResult = { checked: 0, replies: 0, bounces: 0 };
  if (jobs.length === 0) return result;

  let reader = deps.reader;
  try {
    reader ??= await createGmailReader({ userId, connectionId });
    const sender = conn.email.toLowerCase();
    for (const job of jobs) {
      const thread = await reader.getThread(job.gmailThreadId!);
      result.checked += 1;
      if (!thread) continue;
      const others = thread.messages.filter((m) => m.id !== job.gmailMessageId && extractAddress(m.from) !== sender);
      const bounce = others.find((m) => isBounceSender(extractAddress(m.from)));
      const reply = others.find((m) => !isBounceSender(extractAddress(m.from)));
      if (!bounce && !reply) continue;
      if (bounce) { await markBounced(job, bounce.id); result.bounces += 1; }
      else if (reply) { await markReplied(job, reply.id); result.replies += 1; }
    }
  } catch (err) {
    const e = classifyGmailError(err);
    result.error = e.message;
    if (e.kind === "AUTH") await prisma.googleConnection.update({ where: { id: connectionId }, data: { status: "ERROR", lastError: e.message } });
    await writeAudit({ userId, action: "replies.check_failed", metadata: { kind: e.kind, error: e.message } });
  }
  return result;
}

type JobCtx = Awaited<ReturnType<typeof loadJobs>>[number];
const loadJobs = (ids: string[]) => prisma.emailJob.findMany({ where: { id: { in: ids } }, include: { recipient: { include: { lead: true } } } });

async function stopPending(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], job: JobCtx, reason: string) {
  const pending = await tx.emailJob.findMany({ where: { recipientId: job.recipientId, status: "QUEUED" }, select: { id: true } });
  if (pending.length) await tx.emailJob.updateMany({ where: { id: { in: pending.map((p) => p.id) } }, data: { status: "CANCELLED", lastError: reason } });
  return pending.length;
}

async function markReplied(job: JobCtx, messageId: string) {
  await prisma.$transaction(async (tx) => {
    const cancelled = await stopPending(tx, job, "Recipient replied.");
    await tx.campaignRecipient.update({ where: { id: job.recipientId }, data: { status: "REPLIED" } });
    if (!["UNSUBSCRIBED", "SUPPRESSED"].includes(job.recipient.lead.status)) await tx.lead.update({ where: { id: job.recipient.leadId }, data: { status: "REPLIED" } });
    await tx.emailEvent.create({ data: { userId: job.userId, campaignId: job.campaignId, recipientId: job.recipientId, emailJobId: job.id, leadId: job.recipient.leadId, type: "REPLIED", metadata: { messageId, cancelledFollowUps: cancelled } } });
  });
}

async function markBounced(job: JobCtx, messageId: string) {
  await prisma.$transaction(async (tx) => {
    await stopPending(tx, job, "Address bounced.");
    await tx.emailJob.update({ where: { id: job.id }, data: { status: "BOUNCED", lastError: "Gmail reported a delivery failure notice in the thread." } });
    await tx.campaignRecipient.update({ where: { id: job.recipientId }, data: { status: "BOUNCED" } });
    const email = job.recipient.lead.email;
    if (!(await tx.suppression.findUnique({ where: { userId_email: { userId: job.userId, email } } }))) await tx.suppression.create({ data: { userId: job.userId, email, reason: "BOUNCED", source: "bounce-notice" } });
    await tx.lead.updateMany({ where: { userId: job.userId, email, status: { notIn: ["UNSUBSCRIBED"] } }, data: { status: "SUPPRESSED" } });
    await tx.emailEvent.create({ data: { userId: job.userId, campaignId: job.campaignId, recipientId: job.recipientId, emailJobId: job.id, leadId: job.recipient.leadId, type: "BOUNCED", metadata: { messageId } } });
  });
}

/** Runs the check for every Gmail account that has read access. */
export async function checkAllReplies(deps: { reader?: GmailReader; now?: Date } = {}) {
  const conns = await prisma.googleConnection.findMany({ where: { status: "ACTIVE", scopes: { hasEvery: [...SCOPES.gmailRead] } }, select: { id: true, userId: true } });
  const totals = { connections: conns.length, checked: 0, replies: 0, bounces: 0 };
  for (const c of conns) {
    const r = await checkRepliesForConnection(c.userId, c.id, deps);
    totals.checked += r.checked; totals.replies += r.replies; totals.bounces += r.bounces;
  }
  return totals;
}
