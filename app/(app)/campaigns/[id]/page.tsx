import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CampaignDetail, type RecipientRow } from "@/components/campaign-detail";
import { StatusBadge } from "@/components/status-badge";
import { requireUser } from "@/lib/auth/current-user";
import { campaignStats, getOwnedCampaign } from "@/lib/database/campaigns";
import { prisma } from "@/lib/database/prisma";

export const metadata: Metadata = { title: "Campaign" };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 100;

export default async function CampaignPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ page?: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const page = Math.max(1, Math.min(100000, Number.parseInt((await searchParams).page ?? "1", 10) || 1));
  const c = await getOwnedCampaign(user.id, id);
  if (!c) notFound();
  const pauseNote = c.status === "PAUSED" ? await prisma.auditLog.findFirst({ where: { userId: user.id, entityId: c.id, action: "campaigns.auto_paused" }, orderBy: { createdAt: "desc" } }) : null;
  const [stats, recipients, events] = await Promise.all([
    campaignStats(user.id, c.id),
    prisma.campaignRecipient.findMany({ where: { userId: user.id, campaignId: c.id }, include: { lead: { select: { email: true, name: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    prisma.emailEvent.findMany({ where: { userId: user.id, campaignId: c.id }, include: { lead: { select: { email: true } } }, orderBy: { occurredAt: "desc" }, take: 25 }),
  ]);
  const totalRecipients = Object.values(stats.recipients).reduce((a, b) => a + b, 0);
  const pages = Math.max(1, Math.ceil(totalRecipients / PAGE_SIZE));
  const rows: RecipientRow[] = recipients.map((r) => ({ id: r.id, email: r.lead.email, name: r.lead.name, status: r.status, subject: r.generatedSubject, body: r.generatedBody, summary: r.personalizationSummary, warnings: Array.isArray(r.warnings) ? (r.warnings as string[]) : [], edited: r.editedByUser }));
  const fmt = (d: Date) => d.toLocaleString("en-GB", { timeZone: user.timezone, dateStyle: "medium", timeStyle: "short" });
  const stat = (label: string, v: number) => <div key={label}><dt className="text-xs text-muted">{label}</dt><dd className="text-base font-semibold tabular-nums">{v}</dd></div>;

  return (
    <div className="max-w-5xl space-y-4">
      <div>
        <Link href="/campaigns" className="text-xs text-muted hover:text-ink">Campaigns</Link>
        <h1 className="page-title flex flex-wrap items-center gap-3">{c.name} <StatusBadge status={c.status} /></h1>
        <p className="mt-0.5 text-xs text-muted">{c.categories.join(", ")} · {c.timezone} · {c.windowStartMinute / 60 | 0}:{String(c.windowStartMinute % 60).padStart(2, "0")}–{c.windowEndMinute / 60 | 0}:{String(c.windowEndMinute % 60).padStart(2, "0")} · every {c.intervalSeconds}s · max {c.maxPerDay}/day{c.startAt && ` · starts ${fmt(c.startAt)}`}</p>
      </div>
      {pauseNote && <p role="status" className="card px-3 py-2 text-[13px] text-danger">Paused automatically: {String((pauseNote.metadata as { reason?: string }).reason ?? "a sending problem occurred")} Fix the cause, then resume.</p>}
      <dl className="card grid grid-cols-3 gap-3 p-3 sm:grid-cols-6">
        {[stat("Recipients", totalRecipients), stat("Approved", stats.recipients.APPROVED ?? 0), stat("Queued", stats.jobs.QUEUED ?? 0), stat("Sent", stats.jobs.SENT ?? 0), stat("Failed", stats.jobs.FAILED ?? 0), stat("Replies", stats.replies)]}
      </dl>
      <CampaignDetail id={c.id} status={c.status} rows={rows} />
      {pages > 1 && (
        <div className="flex items-center justify-between text-xs text-muted">
          <span className="tabular-nums">Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(totalRecipients, page * PAGE_SIZE)} of {totalRecipients}. &quot;Approve all generated&quot; applies to all {totalRecipients} recipients, not just this page.</span>
          <span className="flex gap-3">
            {page > 1 && <Link href={`/campaigns/${c.id}?page=${page - 1}`} className="text-ink hover:text-accent">Previous</Link>}
            {page < pages && <Link href={`/campaigns/${c.id}?page=${page + 1}`} className="text-ink hover:text-accent">Next</Link>}
          </span>
        </div>
      )}
      <section>
        <h2 className="section-title">Activity</h2>
        <ul className="card mt-2 divide-y divide-line text-xs overflow-hidden">
          {events.map((e) => <li key={e.id} className="flex flex-wrap justify-between gap-2 px-3 py-1.5"><span className="flex items-center gap-2"><StatusBadge status={e.type} /><span className="text-muted">{e.lead?.email ?? ""}</span></span><span className="text-muted">{fmt(e.occurredAt)}</span></li>)}
          {events.length === 0 && <li className="px-3 py-2 text-muted">No activity yet.</li>}
        </ul>
      </section>
    </div>
  );
}
