import { z } from "zod";
import { ApiError } from "@/lib/api";
import { prisma } from "@/lib/database/prisma";
import { normalizeCategory } from "@/lib/sheets/parse";
import { validateTemplate, type TemplateInput } from "@/lib/templates/render";
import type { templatePatchSchema, templateSchema } from "@/lib/validation/templates";

const uuid = z.uuid();

export async function listTemplates(userId: string) {
  return prisma.template.findMany({ where: { userId }, orderBy: [{ category: "asc" }, { name: "asc" }] });
}

export async function getOwnedTemplate(userId: string, id: string) {
  if (!uuid.safeParse(id).success) return null;
  return prisma.template.findFirst({ where: { id, userId } });
}

export async function requireTemplate(userId: string, id: string) {
  const t = await getOwnedTemplate(userId, id);
  if (!t) throw new ApiError(404, "Template not found");
  return t;
}

function assertValid(t: TemplateInput) {
  const { errors, warnings } = validateTemplate(t);
  if (errors.length) throw new ApiError(400, errors.join(" "));
  return warnings;
}

const blank = (v?: string | null) => (v && v.trim() ? v.trim() : null);

export async function createTemplate(userId: string, input: z.infer<typeof templateSchema>) {
  const category = normalizeCategory(input.category) ?? input.category;
  const warnings = assertValid({ ...input, category });
  const template = await prisma.template.create({
    data: { userId, name: input.name, category, subject: input.subject, body: input.body, tone: blank(input.tone) ?? "professional", aiInstructions: blank(input.aiInstructions), personalizationRules: blank(input.personalizationRules), isActive: input.isActive },
  });
  return { template, warnings };
}

export async function updateTemplate(userId: string, id: string, patch: z.infer<typeof templatePatchSchema>) {
  const current = await requireTemplate(userId, id);
  const merged = { ...current, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as typeof current;
  const category = normalizeCategory(merged.category) ?? merged.category;
  const warnings = assertValid({ ...merged, category });
  const template = await prisma.template.update({
    where: { id },
    data: { name: merged.name, category, subject: merged.subject, body: merged.body, tone: blank(merged.tone) ?? "professional", aiInstructions: blank(merged.aiInstructions), personalizationRules: blank(merged.personalizationRules), isActive: merged.isActive },
  });
  return { template, warnings };
}

export async function duplicateTemplate(userId: string, id: string) {
  const t = await requireTemplate(userId, id);
  return prisma.template.create({
    data: { userId, name: `${t.name} (copy)`.slice(0, 100), category: t.category, subject: t.subject, body: t.body, tone: t.tone, aiInstructions: t.aiInstructions, personalizationRules: t.personalizationRules, isActive: false },
  });
}

/** Generated emails keep their text when a template is deleted (CampaignRecipient.templateId becomes null). */
export async function deleteTemplate(userId: string, id: string) {
  const t = await requireTemplate(userId, id);
  await prisma.template.delete({ where: { id: t.id } });
  return t;
}

/** Active templates for a category (case-insensitive). Campaigns use this to assign templates per category. */
export async function templatesForCategory(userId: string, category: string) {
  return prisma.template.findMany({ where: { userId, isActive: true, category: { equals: category, mode: "insensitive" } }, orderBy: { createdAt: "asc" } });
}
