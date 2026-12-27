import type { Metadata } from "next";
import Link from "next/link";
import { CampaignCreate } from "@/components/campaign-create";
import { StatusBadge } from "@/components/status-badge";
import { requireUser } from "@/lib/auth/current-user";
import { listCampaigns } from "@/lib/database/campaigns";
import { prisma } from "@/lib/database/prisma";
import { getEnv } from "@/lib/env";
import { SCOPES } from "@/lib/google/oauth";
import { EMAIL_WORKER_HEARTBEAT, SCHEDULER_HEARTBEAT } from "@/lib/queue/email";
import { getRedis } from "@/lib/redis";

export const metadata: Metadata = { title: "Campaigns" };
export const dynamic = "force-dynamic";

export default async function CampaignsPage() {
  const user = await requireUser();
  const [campaigns, templates, cats, sources, conns] = await Promise.all([
    listCampaigns(user.id),
    prisma.template.findMany({ where: { userId: user.id, isActive: true }, select: { id: true, name: true, category: true }, orderBy: { name: "asc" } }),
    prisma.lead.findMany({ where: { userId: user.id, category: { not: null }, status: "APPROVED", removedFromSourceAt: null }, distinct: ["category"], select: { category: true }, orderBy: { category: "asc" } }),
    prisma.sheetSource.findMany({ where: { userId: user.id }, select: { id: true, spreadsheetName: true, worksheetTitle: true } }),
    prisma.googleConnection.findMany({ where: { userId: user.id, status: "ACTIVE" }, select: { id: true, email: true, scopes: true } }),
  ]);
  const redis = getRedis();
  const alive = async (k: string) => { try { return redis ? (await redis.get(k)) !== null : null; } catch { return null; } };
  const [emailWorker, scheduler] = await Promise.all([alive(EMAIL_WORKER_HEARTBEAT), alive(SCHEDULER_HEARTBEAT)]);
  const workerText = emailWorker === null ? "Redis not configured" : emailWorker && scheduler ? "running" : "not detected (run npm run workers)";
  const gmail = conns.filter((c) => SCOPES.gmailSend.every((s) => c.scopes.includes(s))).map((c) => ({ id: c.id, email: c.email }));
  return (
    <div className="max-w-4xl space-y-4">
      <div><h1 className="page-title">Campaigns</h1><p className="mt-0.5 text-xs text-muted">Only approved contacts are included. Every email is reviewed and approved before anything is queued. Sending workers: {workerText}.</p></div>
      <CampaignCreate categories={cats.map((c) => c.category!)} templates={templates} sources={sources.map((s) => ({ id: s.id, label: `${s.spreadsheetName} / ${s.worksheetTitle}` }))} gmail={gmail} timezone={user.timezone} mode={getEnv().EMAIL_PROVIDER} />
      <div className="table-wrap">
        <table className="w-full min-w-[520px] text-left text-[13px]">
          <thead><tr><th className="px-3 py-2.5 font-medium">Name</th><th className="px-3 py-2.5 font-medium">Status</th><th className="px-3 py-2.5 font-medium">Recipients</th><th className="px-3 py-2.5 font-medium">Sent</th></tr></thead>
          <tbody className="divide-y divide-line">
            {campaigns.map((c) => (
              <tr key={c.id}>
                <td className="px-3 py-2.5"><Link href={`/campaigns/${c.id}`} className="hover:text-accent">{c.name}</Link></td>
                <td className="px-3 py-2.5"><StatusBadge status={c.status} /></td>
                <td className="px-3 py-2.5 tabular-nums">{c.recipientTotal}</td>
                <td className="px-3 py-2.5 tabular-nums">{c.recipientCounts.SENT ?? 0}</td>
              </tr>
            ))}
            {campaigns.length === 0 && <tr><td colSpan={4} className="px-3 py-4 text-center text-xs text-muted">No campaigns yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
