import type { Metadata } from "next";
import { TemplateManager } from "@/components/template-manager";
import { requireUser } from "@/lib/auth/current-user";
import { prisma } from "@/lib/database/prisma";
import { listTemplates } from "@/lib/database/templates";

export const metadata: Metadata = { title: "Templates" };
export const dynamic = "force-dynamic";

export default async function TemplatesPage() {
  const user = await requireUser();
  const [templates, leads, cats] = await Promise.all([
    listTemplates(user.id),
    prisma.lead.findMany({ where: { userId: user.id, removedFromSourceAt: null }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, name: true, email: true } }),
    prisma.lead.findMany({ where: { userId: user.id, category: { not: null } }, distinct: ["category"], select: { category: true } }),
  ]);
  return (
    <div className="max-w-5xl">
      <h1 className="page-title">Templates</h1>
      <p className="mb-4 mt-0.5 text-xs text-muted">One or more templates per category. Contacts are matched to templates by category.</p>
      <TemplateManager
        templates={templates.map((t) => ({ id: t.id, name: t.name, category: t.category, subject: t.subject, body: t.body, tone: t.tone, aiInstructions: t.aiInstructions, personalizationRules: t.personalizationRules, isActive: t.isActive }))}
        categories={cats.map((c) => c.category!).filter(Boolean)}
        leads={leads.map((l) => ({ id: l.id, label: l.name ? `${l.name} <${l.email}>` : l.email }))}
      />
    </div>
  );
}
