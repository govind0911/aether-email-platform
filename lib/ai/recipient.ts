import type { Prisma, RecipientStatus } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api";
import { AiError, ollamaConfig } from "@/lib/ai/ollama";
import { getChat } from "@/lib/ai/provider";
import { personalizeEmail } from "@/lib/ai/personalize";
import { prisma } from "@/lib/database/prisma";

const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Once an email is queued or beyond, its text is frozen. */
const FROZEN: RecipientStatus[] = ["QUEUED", "SENDING", "SENT", "FAILED", "BOUNCED", "REPLIED", "UNSUBSCRIBED"];

async function loadOwned(userId: string, id: string) {
  if (!uuidRe.test(id)) throw new ApiError(404, "Recipient not found");
  const r = await prisma.campaignRecipient.findFirst({ where: { id, userId }, include: { lead: true, template: true, campaign: { select: { id: true, status: true, aiConfig: true } } } });
  if (!r) throw new ApiError(404, "Recipient not found");
  return r;
}

/** Why this contact must not be emailed at all, or null. Checked before generating and before approving. */
async function ineligibleReason(userId: string, lead: { email: string; status: string; excluded: boolean }): Promise<string | null> {
  if (lead.excluded) return "This contact is excluded from campaigns.";
  if (["UNSUBSCRIBED", "SUPPRESSED", "INVALID"].includes(lead.status)) return `This contact is ${lead.status.toLowerCase()}.`;
  const s = await prisma.suppression.findUnique({ where: { userId_email: { userId, email: lead.email } }, select: { reason: true } });
  return s ? `This address is suppressed (${s.reason.toLowerCase()}).` : null;
}

function assertEditable(status: RecipientStatus) {
  if (FROZEN.includes(status)) throw new ApiError(409, `This email is already ${status.toLowerCase()} and can no longer be changed.`);
}

const event = (tx: Prisma.TransactionClient, r: { userId: string; campaignId: string; id: string; leadId: string }, type: Prisma.EmailEventUncheckedCreateInput["type"], metadata: Prisma.InputJsonValue = {}) =>
  tx.emailEvent.create({ data: { userId: r.userId, campaignId: r.campaignId, recipientId: r.id, leadId: r.leadId, type, metadata } });

/**
 * Generates and stores the personalized email for one recipient. If content already exists it is returned untouched
 * (so queue retries and page reloads never call the model again) unless `force` is set.
 */
export async function generateForRecipient(userId: string, recipientId: string, opts: { force?: boolean; extraInstructions?: string | null } = {}) {
  const r = await loadOwned(userId, recipientId);
  assertEditable(r.status);
  if (r.generatedSubject && r.generatedBody && !opts.force && r.status !== "GENERATION_FAILED") return { reused: true as const, recipient: r };

  const reason = await ineligibleReason(userId, r.lead);
  if (reason) throw new ApiError(409, reason);
  if (!r.template) throw new ApiError(400, "Assign a template to this recipient first.");
  if (!r.template.isActive) throw new ApiError(409, "The assigned template is inactive.");

  let result;
  try {
    result = await personalizeEmail({ lead: r.lead, template: r.template, extraInstructions: opts.extraInstructions }, getChat());
  } catch (err) {
    if (err instanceof AiError) throw new ApiError(503, err.message);
    throw err;
  }

  const model = ollamaConfig().model;
  if (!result.ok) {
    await prisma.$transaction(async (tx) => {
      await tx.campaignRecipient.update({ where: { id: r.id }, data: { status: "GENERATION_FAILED", warnings: result.errors } });
      await event(tx, r, "GENERATION_FAILED", { model, attempts: result.attempts, errors: result.errors });
    });
    throw new ApiError(422, `The AI output was rejected: ${result.errors.join(" ")}`);
  }
  const updated = await prisma.$transaction(async (tx) => {
    const u = await tx.campaignRecipient.update({
      where: { id: r.id },
      data: { generatedSubject: result.email.subject, generatedBody: result.email.body, personalizationSummary: result.email.personalizationSummary, warnings: result.warnings, editedByUser: false, status: "GENERATED", generatedAt: new Date(), approvedAt: null, category: r.category ?? r.lead.category },
    });
    await event(tx, r, "GENERATED", { model, attempts: result.attempts, regenerated: Boolean(opts.force) });
    return u;
  });
  return { reused: false as const, recipient: updated };
}

/** Manual edit. The email must be approved again afterwards. */
export async function editGenerated(userId: string, recipientId: string, input: { subject: string; body: string }) {
  const r = await loadOwned(userId, recipientId);
  assertEditable(r.status);
  const subject = input.subject.trim();
  const body = input.body.trim();
  if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) throw new ApiError(400, "The subject must be a single line of 1 to 200 characters.");
  if (body.length < 10 || body.length > 5000) throw new ApiError(400, "The body must be between 10 and 5000 characters.");
  if (/\{\{|\}\}/.test(subject + body)) throw new ApiError(400, "The email still contains {{placeholders}}.");
  return prisma.campaignRecipient.update({ where: { id: r.id }, data: { generatedSubject: subject, generatedBody: body, editedByUser: true, status: "GENERATED", approvedAt: null, generatedAt: r.generatedAt ?? new Date() } });
}

export async function setApproval(userId: string, recipientId: string, decision: "approve" | "reject") {
  const r = await loadOwned(userId, recipientId);
  assertEditable(r.status);
  if (!r.generatedSubject || !r.generatedBody) throw new ApiError(409, "Generate the email before reviewing it.");
  if (decision === "reject") {
    return prisma.$transaction(async (tx) => {
      const u = await tx.campaignRecipient.update({ where: { id: r.id }, data: { status: "REJECTED", approvedAt: null } });
      await event(tx, r, "REJECTED");
      return u;
    });
  }
  if (r.status === "GENERATION_FAILED") throw new ApiError(409, "This email failed validation and cannot be approved.");
  const reason = await ineligibleReason(userId, r.lead);
  if (reason) throw new ApiError(409, reason);
  return prisma.$transaction(async (tx) => {
    const u = await tx.campaignRecipient.update({ where: { id: r.id }, data: { status: "APPROVED", approvedAt: new Date() } });
    await event(tx, r, "APPROVED", { edited: r.editedByUser });
    return u;
  });
}
