import type { Metadata } from "next";
import { AiStudio } from "@/components/ai-studio";
import { requireUser } from "@/lib/auth/current-user";
import { prisma } from "@/lib/database/prisma";
import { listTemplates } from "@/lib/database/templates";

export const metadata: Metadata = { title: "AI Studio" };
export const dynamic = "force-dynamic";

export default async function AiStudioPage() {
  const user = await requireUser();
  const [templates, leads] = await Promise.all([
    listTemplates(user.id),
    prisma.lead.findMany({ where: { userId: user.id, removedFromSourceAt: null }, orderBy: { createdAt: "desc" }, take: 30, select: { id: true, name: true, email: true } }),
  ]);
  return (
    <div>
      <h1 className="page-title">AI Studio</h1>
      <p className="mb-4 mt-0.5 text-xs text-muted">Personalize a template for one contact with a local Llama model. Output is validated against fabricated facts, links and figures.</p>
      <AiStudio
        templates={templates.filter((t) => t.isActive).map((t) => ({ id: t.id, label: `${t.category}: ${t.name}` }))}
        leads={leads.map((l) => ({ id: l.id, label: l.name ? `${l.name} <${l.email}>` : l.email }))}
      />
    </div>
  );
}
