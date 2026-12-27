import { z } from "zod";
import type { Campaign, CampaignStatus, Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api";
import { AiError } from "@/lib/ai/ollama";
import { generateForRecipient, setApproval } from "@/lib/ai/recipient";
import { prisma } from "@/lib/database/prisma";
import { newMessageId } from "@/lib/email/provider";
import { appUrlProblemForRealSending, getEnv } from "@/lib/env";
import { SCOPES } from "@/lib/google/oauth";
import { computeSlots, type Schedule } from "@/lib/scheduling/slots";
import { isValidEmail } from "@/lib/sheets/parse";
import { startOfDay } from "@/lib/time";
import type { createCampaignSchema, scheduleSchema, updateCampaignSchema } from "@/lib/validation/campaigns";

const uuid = z.uuid();
const EDITABLE: CampaignStatus[] = ["DRAFT", "PREPARING", "AWAITING_APPROVAL"];
const ACTIVE: CampaignStatus[] = ["SCHEDULED", "RUNNING", "PAUSED"];
const norm = (c: string) => c.trim().toLowerCase();

export async function getOwnedCampaign(userId: string, id: string) {
  if (!uuid.safeParse(id).success) return null;
  return prisma.campaign.findFirst({ where: { id, userId } });
}
export async function requireCampaign(userId: string, id: string) {
  const c = await getOwnedCampaign(userId, id);
  if (!c) throw new ApiError(404, "Campaign not found");
  return c;
}

export const scheduleOf = (c: Pick<Campaign, "timezone" | "sendDays" | "windowStartMinute" | "windowEndMinute" | "intervalSeconds" | "maxPerDay">): Schedule => ({
  timezone: c.timezone, sendDays: c.sendDays, windowStartMinute: c.windowStartMinute, windowEndMinute: c.windowEndMinute, intervalSeconds: c.intervalSeconds, maxPerDay: c.maxPerDay,
});

function assertSchedule(s: { windowStartMinute: number; windowEndMinute: number }) {
  if (s.windowEndMinute <= s.windowStartMinute) throw new ApiError(400, "The sending window must end after it starts.");
}

async function validateRefs(userId: string, input: { sourceId?: string | null; gmailConnectionId?: string | null; categoryTemplates?: Record<string, string[]>; categories?: string[] }) {
  if (input.sourceId && !(await prisma.sheetSource.findFirst({ where: { id: input.sourceId, userId }, select: { id: true } }))) throw new ApiError(404, "Spreadsheet source not found");
  if (input.gmailConnectionId) {
    const c = await prisma.googleConnection.findFirst({ where: { id: input.gmailConnectionId, userId, status: "ACTIVE" }, select: { scopes: true } });
    if (!c || !SCOPES.gmailSend.every((s) => c.scopes.includes(s))) throw new ApiError(400, "Choose a connected Gmail account with sending permission.");
  }
  for (const [cat, ids] of Object.entries(input.categoryTemplates ?? {})) {
    if (input.categories && !input.categories.some((c) => norm(c) === norm(cat))) throw new ApiError(400, `Templates were assigned to "${cat}", which is not a selected category.`);
    const found = await prisma.template.findMany({ where: { userId, id: { in: ids }, isActive: true }, select: { id: true, category: true } });
    if (found.length !== new Set(ids).size) throw new ApiError(400, `Some templates for "${cat}" do not exist or are inactive.`);
    if (found.some((t) => norm(t.category) !== norm(cat))) throw new ApiError(400, `A template assigned to "${cat}" belongs to a different category.`);
  }
}

/** Categories without an explicit assignment get the user's active templates for that category. */
async function withDefaultTemplates(userId: string, categories: string[], assigned: Record<string, string[]>) {
  const out: Record<string, string[]> = { ...assigned };
  for (const cat of categories) {
    if (out[cat]?.length) continue;
    const found = await prisma.template.findMany({ where: { userId, isActive: true, category: { equals: cat, mode: "insensitive" } }, select: { id: true }, orderBy: { createdAt: "asc" } });
    if (found.length) out[cat] = found.map((t) => t.id);
  }
  return out;
}

type SchedulePatch = Partial<z.infer<typeof scheduleSchema>>;

export async function createCampaign(userId: string, input: z.infer<typeof createCampaignSchema>) {
  await validateRefs(userId, { ...input });
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { timezone: true } });
  const sched = input.schedule ?? {};
  assertSchedule({ windowStartMinute: sched.windowStartMinute ?? 540, windowEndMinute: sched.windowEndMinute ?? 1020 });
  const categoryTemplates = await withDefaultTemplates(userId, input.categories, input.categoryTemplates ?? {});
  return prisma.campaign.create({
    data: {
      userId, name: input.name, sourceId: input.sourceId ?? null, gmailConnectionId: input.gmailConnectionId ?? null, categories: input.categories, categoryTemplates,
      timezone: sched.timezone ?? user.timezone, ...(sched.sendDays ? { sendDays: sched.sendDays } : {}), ...(sched.windowStartMinute !== undefined ? { windowStartMinute: sched.windowStartMinute } : {}),
      ...(sched.windowEndMinute !== undefined ? { windowEndMinute: sched.windowEndMinute } : {}), ...(sched.intervalSeconds !== undefined ? { intervalSeconds: sched.intervalSeconds } : {}),
      ...(sched.maxPerDay !== undefined ? { maxPerDay: sched.maxPerDay } : {}), ...(sched.maxAttempts !== undefined ? { maxAttempts: sched.maxAttempts } : {}), startAt: sched.startAt ?? null,
    },
  });
}

export async function updateCampaign(userId: string, id: string, patch: z.infer<typeof updateCampaignSchema>) {
  const c = await requireCampaign(userId, id);
  if (!EDITABLE.includes(c.status)) throw new ApiError(409, `A ${c.status.toLowerCase()} campaign cannot be edited.`);
  const categories = patch.categories ?? c.categories;
  await validateRefs(userId, { sourceId: patch.sourceId, gmailConnectionId: patch.gmailConnectionId, categoryTemplates: patch.categoryTemplates, categories });
  const s: SchedulePatch = patch.schedule ?? {};
  assertSchedule({ windowStartMinute: s.windowStartMinute ?? c.windowStartMinute, windowEndMinute: s.windowEndMinute ?? c.windowEndMinute });
  const categoryTemplates = await withDefaultTemplates(userId, categories, patch.categoryTemplates ?? (c.categoryTemplates as Record<string, string[]>));
  return prisma.campaign.update({
    where: { id },
    data: {
      ...(patch.name !== undefined ? { name: patch.name } : {}), ...(patch.sourceId !== undefined ? { sourceId: patch.sourceId } : {}), ...(patch.gmailConnectionId !== undefined ? { gmailConnectionId: patch.gmailConnectionId } : {}),
      categories, categoryTemplates, ...(s.timezone ? { timezone: s.timezone } : {}), ...(s.sendDays ? { sendDays: s.sendDays } : {}), ...(s.windowStartMinute !== undefined ? { windowStartMinute: s.windowStartMinute } : {}),
      ...(s.windowEndMinute !== undefined ? { windowEndMinute: s.windowEndMinute } : {}), ...(s.intervalSeconds !== undefined ? { intervalSeconds: s.intervalSeconds } : {}), ...(s.maxPerDay !== undefined ? { maxPerDay: s.maxPerDay } : {}),
      ...(s.maxAttempts !== undefined ? { maxAttempts: s.maxAttempts } : {}), ...(s.startAt !== undefined ? { startAt: s.startAt } : {}),
    },
  });
}

export async function deleteCampaign(userId: string, id: string) {
  const c = await requireCampaign(userId, id);
  if (c.status !== "DRAFT") throw new ApiError(409, "Only draft campaigns can be deleted. Cancel a launched campaign instead.");
  await prisma.campaign.delete({ where: { id } });
}

export async function listCampaigns(userId: string) {
  const campaigns = await prisma.campaign.findMany({ where: { userId }, orderBy: { createdAt: "desc" } });
  const groups = await prisma.campaignRecipient.groupBy({ by: ["campaignId", "status"], where: { userId, campaignId: { in: campaigns.map((c) => c.id) } }, _count: { _all: true } });
  return campaigns.map((c) => {
    const counts = Object.fromEntries(groups.filter((g) => g.campaignId === c.id).map((g) => [g.status, g._count._all]));
    return { ...c, recipientCounts: counts as Record<string, number>, recipientTotal: Object.values(counts).reduce((a, b) => a + b, 0) };
  });
}

/** Everything shown on the campaign page comes from these real rows. */
export async function campaignStats(userId: string, id: string) {
  const [recipients, jobs, replies, unsubs] = await Promise.all([
    prisma.campaignRecipient.groupBy({ by: ["status"], where: { userId, campaignId: id }, _count: { _all: true } }),
    prisma.emailJob.groupBy({ by: ["status"], where: { userId, campaignId: id }, _count: { _all: true } }),
    prisma.emailEvent.count({ where: { userId, campaignId: id, type: "REPLIED" } }),
    prisma.emailEvent.count({ where: { userId, campaignId: id, type: "UNSUBSCRIBED" } }),
  ]);
  const toMap = (g: { status: string; _count: { _all: number } }[]) => Object.fromEntries(g.map((x) => [x.status, x._count._all])) as Record<string, number>;
  return { recipients: toMap(recipients), jobs: toMap(jobs), replies, unsubscribes: unsubs };
}

// ───────────── Recipients ─────────────

/**
 * Adds eligible contacts: approved, not excluded, still in the sheet, valid email, not suppressed, in a selected category
 * (and source, if the campaign has one), with an active template for that category, and not already in an active campaign.
 */
export async function addRecipients(userId: string, campaignId: string, leadIds?: string[]) {
  const c = await requireCampaign(userId, campaignId);
  if (!EDITABLE.includes(c.status)) throw new ApiError(409, "Recipients can only be changed before launch.");
  const templates = c.categoryTemplates as Record<string, string[]>;
  const catKeys = new Map(Object.keys(templates).map((k) => [norm(k), k]));

  const candidates = await prisma.lead.findMany({
    where: {
      userId, status: "APPROVED", excluded: false, removedFromSourceAt: null, ...(c.sourceId ? { sourceId: c.sourceId } : {}), ...(leadIds ? { id: { in: leadIds } } : {}),
      OR: c.categories.map((cat) => ({ category: { equals: cat, mode: "insensitive" as const } })),
      recipients: { none: { campaignId } },
    },
    orderBy: { createdAt: "asc" },
  });
  const emails = candidates.map((l) => l.email);
  const [suppressed, busy, inThisCampaign, contactedElsewhere] = await Promise.all([
    prisma.suppression.findMany({ where: { userId, email: { in: emails } }, select: { email: true } }),
    prisma.campaignRecipient.findMany({ where: { userId, leadId: { in: candidates.map((l) => l.id) }, campaign: { status: { in: ACTIVE } }, status: { in: ["QUEUED", "SENDING"] } }, select: { leadId: true } }),
    prisma.campaignRecipient.findMany({ where: { userId, campaignId, lead: { email: { in: emails } } }, select: { lead: { select: { email: true } } } }),
    // One outreach per address: anything queued, in flight or already sent by another campaign blocks it.
    prisma.emailJob.findMany({ where: { userId, toEmail: { in: emails }, campaignId: { not: campaignId }, status: { in: ["QUEUED", "SENDING", "SENT"] } }, select: { toEmail: true } }),
  ]);
  const suppressedSet = new Set(suppressed.map((s) => s.email));
  const busySet = new Set(busy.map((b) => b.leadId));
  const seenEmails = new Set([...inThisCampaign.map((r) => r.lead.email)]);
  const elsewhereSet = new Set(contactedElsewhere.map((j) => j.toEmail));

  const skipped = { suppressed: 0, invalidEmail: 0, noTemplate: 0, inOtherCampaign: 0, duplicateEmail: 0 };
  const rr = new Map<string, number>();
  const rows: Prisma.CampaignRecipientCreateManyInput[] = [];
  for (const l of candidates) {
    if (suppressedSet.has(l.email)) { skipped.suppressed++; continue; }
    if (!isValidEmail(l.email)) { skipped.invalidEmail++; continue; }
    if (busySet.has(l.id) || elsewhereSet.has(l.email)) { skipped.inOtherCampaign++; continue; }
    if (seenEmails.has(l.email)) { skipped.duplicateEmail++; continue; }
    const key = catKeys.get(norm(l.category ?? ""));
    const ids = key ? templates[key] : undefined;
    if (!ids?.length) { skipped.noTemplate++; continue; }
    seenEmails.add(l.email);
    const n = rr.get(key!) ?? 0;
    rr.set(key!, n + 1);
    rows.push({ userId, campaignId, leadId: l.id, templateId: ids[n % ids.length]!, category: l.category });
  }
  const res = rows.length ? await prisma.campaignRecipient.createMany({ data: rows, skipDuplicates: true }) : { count: 0 };
  if (res.count > 0 && c.status !== "DRAFT") await prisma.campaign.update({ where: { id: campaignId }, data: { status: "PREPARING" } });
  return { added: res.count, skipped };
}

export async function excludeRecipients(userId: string, campaignId: string, recipientIds: string[]) {
  const c = await requireCampaign(userId, campaignId);
  if (!EDITABLE.includes(c.status)) throw new ApiError(409, "Recipients can only be changed before launch.");
  const r = await prisma.campaignRecipient.updateMany({ where: { userId, campaignId, id: { in: recipientIds }, status: { notIn: ["QUEUED", "SENDING", "SENT", "FAILED", "BOUNCED", "REPLIED", "UNSUBSCRIBED"] } }, data: { status: "EXCLUDED", approvedAt: null } });
  return { excluded: r.count };
}

// ───────────── Preparing: generation and approval ─────────────

/**
 * Generates a small batch per call so the browser can show progress and no request runs for minutes (local models are slow).
 * Already generated emails are never regenerated here.
 */
export async function generateBatch(userId: string, campaignId: string, limit: number) {
  const c = await requireCampaign(userId, campaignId);
  if (!EDITABLE.includes(c.status)) throw new ApiError(409, "Emails can only be generated before launch.");
  if (c.status === "DRAFT") await prisma.campaign.update({ where: { id: campaignId }, data: { status: "PREPARING" } });
  const pending = await prisma.campaignRecipient.findMany({ where: { userId, campaignId, status: "SELECTED" }, orderBy: { createdAt: "asc" }, take: limit, select: { id: true } });
  let generated = 0;
  const failures: { id: string; error: string }[] = [];
  for (const r of pending) {
    try {
      await generateForRecipient(userId, r.id);
      generated++;
    } catch (err) {
      if (err instanceof ApiError && err.status === 503) throw err; // Ollama unavailable: stop the batch, nothing was marked failed
      failures.push({ id: r.id, error: (err as Error).message });
      if (err instanceof ApiError && err.status === 409) await prisma.campaignRecipient.update({ where: { id: r.id }, data: { status: "EXCLUDED" } });
    }
  }
  const remaining = await prisma.campaignRecipient.count({ where: { userId, campaignId, status: "SELECTED" } });
  if (remaining === 0) await prisma.campaign.update({ where: { id: campaignId }, data: { status: "AWAITING_APPROVAL" } });
  return { generated, failed: failures.length, failures, remaining };
}
export { AiError };

/** Approves every GENERATED email in the campaign. Each is re-checked for suppression; failures are reported, not hidden. */
export async function approveAll(userId: string, campaignId: string) {
  const c = await requireCampaign(userId, campaignId);
  if (!EDITABLE.includes(c.status)) throw new ApiError(409, "Emails can only be approved before launch.");
  const rows = await prisma.campaignRecipient.findMany({ where: { userId, campaignId, status: "GENERATED" }, select: { id: true } });
  let approved = 0;
  const skipped: { id: string; reason: string }[] = [];
  for (const r of rows) {
    try { await setApproval(userId, r.id, "approve"); approved++; } catch (e) { skipped.push({ id: r.id, reason: (e as Error).message }); }
  }
  return { approved, skipped };
}

// ───────────── Launch and control ─────────────

export async function launchCampaign(userId: string, campaignId: string, now = new Date()) {
  const c = await requireCampaign(userId, campaignId);
  if (!EDITABLE.includes(c.status)) throw new ApiError(409, `This campaign is already ${c.status.toLowerCase()}.`);
  if (getEnv().EMAIL_PROVIDER === "gmail" && !c.gmailConnectionId) throw new ApiError(400, "Choose the Gmail account to send from before launching.");
  assertSchedule(c);
  if (getEnv().EMAIL_PROVIDER === "gmail" && getEnv().ALLOW_INSECURE_APP_URL !== "true") {
    const problem = appUrlProblemForRealSending(getEnv().APP_URL);
    if (problem) throw new ApiError(409, problem);
  }

  const recipients = await prisma.campaignRecipient.findMany({ where: { userId, campaignId }, include: { lead: true }, orderBy: { createdAt: "asc" } });
  const unresolved = recipients.filter((r) => ["SELECTED", "GENERATED", "GENERATION_FAILED"].includes(r.status));
  if (unresolved.length) throw new ApiError(409, `${unresolved.length} email(s) still need generating or review. Approve, reject or exclude each one before launching.`);
  const approved = recipients.filter((r) => r.status === "APPROVED");
  if (approved.length === 0) throw new ApiError(409, "There are no approved emails to send.");

  const future = Boolean(c.startAt && c.startAt > now);
  const start = future ? c.startAt! : now;
  const sentToday = await sentTodayFor(userId, c, now, start);
  const senderEmail = c.gmailConnectionId ? (await prisma.googleConnection.findUniqueOrThrow({ where: { id: c.gmailConnectionId }, select: { email: true } })).email : (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } })).email;

  const chunk = <T,>(items: T[], n = 1000) => Array.from({ length: Math.ceil(items.length / n) }, (_, i) => items.slice(i * n, (i + 1) * n));

  const result = await prisma.$transaction(async (tx) => {
    // Launches of the same user are serialized, so two campaigns launched at once cannot both queue the same address.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
    const flipped = await tx.campaign.updateMany({ where: { id: campaignId, status: { in: EDITABLE } }, data: { status: future ? "SCHEDULED" : "RUNNING", launchedAt: now } });
    if (flipped.count === 0) throw new ApiError(409, "This campaign was launched by another request.");

    // Everything that could make a send wrong is re-checked now, inside the lock.
    const emails = approved.map((r) => r.lead.email);
    const [suppressedRows, elsewhereRows] = await Promise.all([
      tx.suppression.findMany({ where: { userId, email: { in: emails } }, select: { email: true } }),
      tx.emailJob.findMany({ where: { userId, toEmail: { in: emails }, campaignId: { not: campaignId }, status: { in: ["QUEUED", "SENDING", "SENT"] } }, select: { toEmail: true } }),
    ]);
    const suppressed = new Set(suppressedRows.map((s) => s.email));
    const elsewhere = new Set(elsewhereRows.map((j) => j.toEmail));
    const seen = new Set<string>();
    const ready: typeof approved = [];
    const dropped: typeof approved = [];
    for (const r of approved) {
      const email = r.lead.email;
      const ok = r.generatedSubject && r.generatedBody && !r.lead.excluded && !suppressed.has(email) && !elsewhere.has(email) && !seen.has(email) && !["INVALID", "UNSUBSCRIBED", "SUPPRESSED", "REPLIED"].includes(r.lead.status);
      if (ok) { seen.add(email); ready.push(r); } else dropped.push(r);
    }
    if (ready.length === 0) throw new ApiError(409, "None of the approved contacts can be emailed any more (suppressed, excluded, invalid, duplicated, or already contacted by another campaign).");

    const slots = slotsOrExplain(ready.length, scheduleOf(c), start, sentToday);
    for (const part of chunk(ready.map((r, i) => ({ r, at: slots[i]! })))) {
      await tx.emailJob.createMany({ data: part.map(({ r, at }) => ({ userId, campaignId, recipientId: r.id, step: 0, idempotencyKey: `${r.id}:0`, toEmail: r.lead.email, subject: r.generatedSubject!, body: r.generatedBody!, scheduledAt: at, rfcMessageId: newMessageId(senderEmail) })) });
      await tx.campaignRecipient.updateMany({ where: { id: { in: part.map(({ r }) => r.id) } }, data: { status: "QUEUED" } });
      await tx.emailEvent.createMany({ data: part.map(({ r, at }) => ({ userId, campaignId, recipientId: r.id, leadId: r.leadId, type: "QUEUED" as const, metadata: { scheduledAt: at.toISOString() } })) });
    }
    if (dropped.length) await tx.campaignRecipient.updateMany({ where: { id: { in: dropped.map((d) => d.id) } }, data: { status: "EXCLUDED" } });
    return { queued: ready.length, dropped: dropped.length, firstSendAt: slots[0]!, lastSendAt: slots[slots.length - 1]! };
  }, { timeout: 120_000, maxWait: 15_000 });
  return result;
}

/** computeSlots, but an impossible schedule becomes a clear message instead of an internal error. */
function slotsOrExplain(count: number, schedule: Schedule, from: Date, alreadySentToday: number) {
  try {
    return computeSlots(count, schedule, from, alreadySentToday);
  } catch {
    throw new ApiError(400, `${count} emails do not fit into this schedule (within two years). Raise the daily limit, shorten the interval, widen the sending window or allow more send days.`);
  }
}

async function sentTodayFor(userId: string, c: Campaign, now: Date, start: Date) {
  if (startOfDay(start, c.timezone).getTime() !== startOfDay(now, c.timezone).getTime()) return 0;
  return prisma.emailJob.count({ where: { userId, status: "SENT", sentAt: { gte: startOfDay(now, c.timezone) }, campaign: { gmailConnectionId: c.gmailConnectionId } } });
}

/** Spreads the remaining queued jobs over the schedule starting from `from` (used when resuming, so a pause never causes a burst). */
export async function rescheduleQueued(campaign: Campaign, from: Date) {
  const jobs = await prisma.emailJob.findMany({ where: { campaignId: campaign.id, status: "QUEUED" }, orderBy: { scheduledAt: "asc" }, select: { id: true } });
  if (!jobs.length) return 0;
  const slots = slotsOrExplain(jobs.length, scheduleOf(campaign), from, await sentTodayFor(campaign.userId, campaign, from, from));
  for (let i = 0; i < jobs.length; i += 5000) {
    const ids = jobs.slice(i, i + 5000).map((j) => j.id);
    const times = slots.slice(i, i + 5000).map((d) => d.toISOString());
    await prisma.$executeRaw`UPDATE "EmailJob" AS j SET "scheduledAt" = (d.t AT TIME ZONE 'UTC'), "nextAttemptAt" = NULL, "updatedAt" = NOW() FROM unnest(${ids}::uuid[], ${times}::timestamptz[]) AS d(id, t) WHERE j.id = d.id AND j.status = 'QUEUED'`;
  }
  return jobs.length;
}

export async function controlCampaign(userId: string, campaignId: string, action: "pause" | "resume" | "cancel", now = new Date()) {
  const c = await requireCampaign(userId, campaignId);
  if (action === "pause") {
    if (!["RUNNING", "SCHEDULED"].includes(c.status)) throw new ApiError(409, "Only a running or scheduled campaign can be paused.");
    return prisma.campaign.update({ where: { id: c.id }, data: { status: "PAUSED" } });
  }
  if (action === "resume") {
    if (c.status !== "PAUSED") throw new ApiError(409, "Only a paused campaign can be resumed.");
    await rescheduleQueued(c, c.startAt && c.startAt > now ? c.startAt : now);
    return prisma.campaign.update({ where: { id: c.id }, data: { status: c.startAt && c.startAt > now ? "SCHEDULED" : "RUNNING" } });
  }
  if (["COMPLETED", "CANCELLED"].includes(c.status)) throw new ApiError(409, `This campaign is already ${c.status.toLowerCase()}.`);
  return prisma.$transaction(async (tx) => {
    const queued = await tx.emailJob.findMany({ where: { campaignId: c.id, status: "QUEUED" }, select: { id: true, recipientId: true, recipient: { select: { leadId: true } } } });
    await tx.emailJob.updateMany({ where: { id: { in: queued.map((j) => j.id) } }, data: { status: "CANCELLED", lastError: "Campaign was cancelled." } });
    await tx.campaignRecipient.updateMany({ where: { id: { in: queued.map((j) => j.recipientId) }, status: "QUEUED" }, data: { status: "APPROVED" } });
    if (queued.length) await tx.emailEvent.createMany({ data: queued.map((j) => ({ userId, campaignId: c.id, recipientId: j.recipientId, emailJobId: j.id, leadId: j.recipient.leadId, type: "CANCELLED" as const, metadata: { reason: "campaign cancelled" } })) });
    return tx.campaign.update({ where: { id: c.id }, data: { status: "CANCELLED" } });
  }, { timeout: 120_000, maxWait: 15_000 });
}

/** Marks a running campaign COMPLETED once nothing is waiting or in flight. Called by the scheduler worker. */
export async function completeIfDone(campaignId: string, now = new Date()) {
  const open = await prisma.emailJob.count({ where: { campaignId, status: { in: ["QUEUED", "SENDING"] } } });
  if (open > 0) return false;
  const r = await prisma.campaign.updateMany({ where: { id: campaignId, status: "RUNNING" }, data: { status: "COMPLETED", completedAt: now } });
  return r.count === 1;
}
