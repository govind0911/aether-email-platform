import { createHmac, timingSafeEqual } from "node:crypto";
import { writeAudit } from "@/lib/database/audit";
import { prisma } from "@/lib/database/prisma";
import { getEnv } from "@/lib/env";

/**
 * Unsubscribe links are signed (HMAC) so they cannot be forged or edited to unsubscribe someone else,
 * and they never expire: a recipient must always be able to opt out.
 * Set UNSUBSCRIBE_SECRET and never change it: rotating the key would invalidate every link already sent.
 */
const key = () => createHmac("sha256", getEnv().UNSUBSCRIBE_SECRET ?? getEnv().SESSION_SECRET).update("aether:unsubscribe:v1").digest();
const sign = (payload: string) => createHmac("sha256", key()).update(payload).digest("base64url");

export function createUnsubscribeToken(userId: string, email: string): string {
  const payload = Buffer.from(JSON.stringify({ u: userId, e: email.trim().toLowerCase() })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

export function verifyUnsubscribeToken(token: string): { userId: string; email: string } | null {
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const good = Buffer.from(sign(payload));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !timingSafeEqual(good, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: unknown; e?: unknown };
    return typeof data.u === "string" && typeof data.e === "string" ? { userId: data.u, email: data.e } : null;
  } catch {
    return null;
  }
}

export const unsubscribeUrl = (userId: string, email: string) => `${getEnv().APP_URL.replace(/\/$/, "")}/unsubscribe/${createUnsubscribeToken(userId, email)}`;

/** Text appended to every outgoing email, and the headers that enable one-click unsubscribe in mail clients. */
export function emailFooter(userId: string, recipientEmail: string) {
  const url = unsubscribeUrl(userId, recipientEmail);
  const extra = getEnv().EMAIL_FOOTER_TEXT?.trim();
  return {
    text: `\n\n--\n${extra ? `${extra}\n` : ""}If you do not want to receive emails from me, unsubscribe here: ${url}`,
    headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } as Record<string, string>,
  };
}

/**
 * Permanently suppresses an address for one user and stops everything pending for it. Idempotent.
 * Suppression rows are never removed by the application.
 */
export async function unsubscribeEmail(userId: string, email: string, source = "unsubscribe-link") {
  const address = email.trim().toLowerCase();
  return prisma.$transaction(async (tx) => {
    const existing = await tx.suppression.findUnique({ where: { userId_email: { userId, email: address } } });
    if (!existing) await tx.suppression.create({ data: { userId, email: address, reason: "UNSUBSCRIBED", source } });

    const leads = await tx.lead.findMany({ where: { userId, email: address }, select: { id: true } });
    await tx.lead.updateMany({ where: { userId, email: address }, data: { status: "UNSUBSCRIBED" } });
    const recipients = await tx.campaignRecipient.findMany({ where: { userId, leadId: { in: leads.map((l) => l.id) }, status: { notIn: ["SENT", "REPLIED", "BOUNCED", "UNSUBSCRIBED", "FAILED"] } }, select: { id: true, campaignId: true, leadId: true } });
    const queued = await tx.emailJob.findMany({ where: { userId, recipientId: { in: recipients.map((r) => r.id) }, status: "QUEUED" }, select: { id: true, recipientId: true } });
    await tx.emailJob.updateMany({ where: { id: { in: queued.map((j) => j.id) } }, data: { status: "CANCELLED", lastError: "Recipient unsubscribed." } });
    await tx.campaignRecipient.updateMany({ where: { id: { in: recipients.map((r) => r.id) } }, data: { status: "UNSUBSCRIBED", approvedAt: null } });
    // sent recipients keep their history but are marked so reports and follow-ups stop
    const sent = await tx.campaignRecipient.findMany({ where: { userId, leadId: { in: leads.map((l) => l.id) }, status: "SENT" }, select: { id: true, campaignId: true, leadId: true } });
    await tx.campaignRecipient.updateMany({ where: { id: { in: sent.map((r) => r.id) } }, data: { status: "UNSUBSCRIBED" } });
    for (const r of [...recipients, ...sent]) await tx.emailEvent.create({ data: { userId, campaignId: r.campaignId, recipientId: r.id, leadId: r.leadId, type: "UNSUBSCRIBED", metadata: { source } } });
    return { alreadySuppressed: Boolean(existing), cancelledJobs: queued.length, contacts: leads.length };
  }).then(async (r) => {
    if (!r.alreadySuppressed) await writeAudit({ userId, action: "contacts.unsubscribed", metadata: { source, contacts: r.contacts, cancelledJobs: r.cancelledJobs } });
    return r;
  });
}
