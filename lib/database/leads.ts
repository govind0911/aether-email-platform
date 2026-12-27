import type { LeadStatus, Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api";
import { prisma } from "@/lib/database/prisma";
import { isValidEmail, normalizeCategory } from "@/lib/sheets/parse";
import type { LeadQuery } from "@/lib/validation/contacts";

/** Prisma does not escape LIKE wildcards in `contains`, so a search for "_" or "%" would match everything. */
const escapeLike = (v: string) => v.replace(/[\\%_]/g, "\\$&");
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Statuses owned by the system (sending, replies, suppression). Users cannot move a contact out of these. */
export const SYSTEM_STATUSES: LeadStatus[] = ["CONTACTED", "REPLIED", "UNSUBSCRIBED", "SUPPRESSED"];

const leadSelect = {
  id: true, email: true, name: true, company: true, website: true, contentType: true, industry: true, socialUrl: true, notes: true,
  category: true, status: true, excluded: true, removedFromSourceAt: true, lastSyncedAt: true, createdAt: true, sourceId: true,
  source: { select: { spreadsheetName: true, worksheetTitle: true } },
} satisfies Prisma.LeadSelect;

export async function listLeads(userId: string, q: LeadQuery) {
  const and: Prisma.LeadWhereInput[] = [];
  if (q.q) {
    const term = escapeLike(q.q);
    and.push({ OR: [{ name: { contains: term, mode: "insensitive" } }, { email: { contains: term, mode: "insensitive" } }, { company: { contains: term, mode: "insensitive" } }] });
  }
  if (q.category === "__none") and.push({ category: null });
  else if (q.category) and.push({ category: { equals: q.category, mode: "insensitive" } });
  if (q.status) and.push({ status: q.status });
  if (q.sourceId === "manual") and.push({ sourceId: null });
  else if (q.sourceId) and.push({ sourceId: q.sourceId });
  if (q.campaignId) and.push({ recipients: { some: { campaignId: q.campaignId, userId } } });
  if (q.removed === "hide") and.push({ removedFromSourceAt: null });
  if (q.removed === "only") and.push({ removedFromSourceAt: { not: null } });
  if (q.excluded !== "any") and.push({ excluded: q.excluded === "yes" });
  const where: Prisma.LeadWhereInput = { userId, AND: and };

  const [total, items] = await Promise.all([
    prisma.lead.count({ where }),
    prisma.lead.findMany({
      where, select: leadSelect,
      orderBy: [{ [q.sort]: q.dir }, { id: "asc" }],
      skip: (q.page - 1) * q.pageSize, take: q.pageSize,
    }),
  ]);
  return { items, total, page: q.page, pageSize: q.pageSize, pages: Math.max(1, Math.ceil(total / q.pageSize)) };
}

export async function getOwnedLead(userId: string, id: string) {
  if (!uuidRe.test(id)) return null;
  return prisma.lead.findFirst({ where: { id, userId }, select: leadSelect });
}

export async function contactFilterOptions(userId: string) {
  const [cats, sources, manual] = await Promise.all([
    prisma.lead.findMany({ where: { userId, category: { not: null } }, distinct: ["category"], select: { category: true }, orderBy: { category: "asc" } }),
    prisma.sheetSource.findMany({ where: { userId }, select: { id: true, spreadsheetName: true, worksheetTitle: true }, orderBy: { createdAt: "asc" } }),
    prisma.lead.count({ where: { userId, sourceId: null } }),
  ]);
  return { categories: cats.map((c) => c.category!), sources, hasManual: manual > 0 };
}

/** Can this contact be moved to REVIEWED/APPROVED? Returns a reason when not. */
async function approvalBlocker(userId: string, lead: { email: string }): Promise<string | null> {
  if (!isValidEmail(lead.email)) return "The email address is not valid.";
  const s = await prisma.suppression.findUnique({ where: { userId_email: { userId, email: lead.email } }, select: { reason: true } });
  return s ? `This address is suppressed (${s.reason.toLowerCase()}).` : null;
}

/** Suppresses an address for the user permanently and marks every matching contact. Suppression is append-only. */
async function suppressEmail(tx: Prisma.TransactionClient, userId: string, email: string) {
  await tx.suppression.upsert({ where: { userId_email: { userId, email } }, create: { userId, email, reason: "MANUAL", source: "contacts" }, update: {} });
  await tx.lead.updateMany({ where: { userId, email, status: { notIn: ["UNSUBSCRIBED"] } }, data: { status: "SUPPRESSED" } });
}

export type LeadPatch = {
  name?: string | null; company?: string | null; website?: string | null; contentType?: string | null; industry?: string | null;
  socialUrl?: string | null; notes?: string | null; category?: string | null; status?: "PENDING" | "REVIEWED" | "APPROVED" | "INVALID" | "SUPPRESSED"; excluded?: boolean;
};

export async function updateLead(userId: string, id: string, patch: LeadPatch) {
  const lead = await getOwnedLead(userId, id);
  if (!lead) throw new ApiError(404, "Contact not found");

  const { status, excluded, category, ...fields } = patch;
  const data: Prisma.LeadUpdateInput = {};
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) (data as Record<string, unknown>)[k] = v === "" ? null : v;
  if (category !== undefined) data.category = normalizeCategory(category);
  if (excluded !== undefined) data.excluded = excluded;

  if (status && status !== lead.status) {
    if (SYSTEM_STATUSES.includes(lead.status)) throw new ApiError(409, `A ${lead.status.toLowerCase()} contact cannot be changed manually.`);
    if (status === "REVIEWED" || status === "APPROVED") {
      const blocker = await approvalBlocker(userId, lead);
      if (blocker) throw new ApiError(409, blocker);
    }
    if (status === "SUPPRESSED") {
      return prisma.$transaction(async (tx) => {
        await tx.lead.update({ where: { id }, data });
        await suppressEmail(tx, userId, lead.email);
        return tx.lead.findUniqueOrThrow({ where: { id }, select: leadSelect });
      });
    }
    data.status = status;
  }
  return prisma.lead.update({ where: { id }, data, select: leadSelect });
}

export async function createManualLead(userId: string, input: { email: string } & Omit<LeadPatch, "status" | "excluded">) {
  const email = input.email.trim().toLowerCase();
  if (!isValidEmail(email)) throw new ApiError(400, "Enter a valid email address.");
  if (await prisma.lead.findFirst({ where: { userId, sourceId: null, email }, select: { id: true } })) throw new ApiError(409, "A manually added contact with this email already exists.");
  const suppression = await prisma.suppression.findUnique({ where: { userId_email: { userId, email } }, select: { reason: true } });
  const clean = (v?: string | null) => (v && v.trim() ? v.trim() : null);
  return prisma.lead.create({
    data: {
      userId, email, name: clean(input.name), company: clean(input.company), website: clean(input.website), contentType: clean(input.contentType),
      industry: clean(input.industry), socialUrl: clean(input.socialUrl), notes: clean(input.notes),
      category: normalizeCategory(input.category ?? input.contentType ?? input.industry),
      status: suppression ? (suppression.reason === "UNSUBSCRIBED" ? "UNSUBSCRIBED" : "SUPPRESSED") : "PENDING",
    },
    select: leadSelect,
  });
}

export type BulkAction = "review" | "approve" | "pending" | "exclude" | "include";

/** Applies one action to many contacts. Ids that are not the user's are ignored (and reported as not found). */
export async function bulkUpdateLeads(userId: string, ids: string[], action: BulkAction) {
  const unique = [...new Set(ids)];
  const leads = await prisma.lead.findMany({ where: { userId, id: { in: unique } }, select: { id: true, email: true, status: true } });
  const result = { updated: 0, skipped: [] as { id: string; reason: string }[], notFound: unique.length - leads.length };

  if (action === "exclude" || action === "include") {
    const r = await prisma.lead.updateMany({ where: { userId, id: { in: leads.map((l) => l.id) } }, data: { excluded: action === "exclude" } });
    result.updated = r.count;
    return result;
  }
  const target: LeadStatus = action === "review" ? "REVIEWED" : action === "approve" ? "APPROVED" : "PENDING";
  const ok: string[] = [];
  for (const l of leads) {
    if (SYSTEM_STATUSES.includes(l.status)) { result.skipped.push({ id: l.id, reason: `status is ${l.status.toLowerCase()}` }); continue; }
    if (target !== "PENDING") {
      const blocker = await approvalBlocker(userId, l);
      if (blocker) { result.skipped.push({ id: l.id, reason: blocker }); continue; }
    }
    ok.push(l.id);
  }
  if (ok.length) result.updated = (await prisma.lead.updateMany({ where: { userId, id: { in: ok } }, data: { status: target } })).count;
  return result;
}
