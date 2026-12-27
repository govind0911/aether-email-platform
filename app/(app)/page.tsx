import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, ArrowRight, BadgeCheck, Check, Clock, MailX, Reply, Send, UserMinus, Users, TrendingUp } from "lucide-react";
import { requireUser } from "@/lib/auth/current-user";
import { getOverviewStats, getSetupProgress } from "@/lib/database/stats";
import { prisma } from "@/lib/database/prisma";

export const metadata: Metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

const DAY = 24 * 60 * 60 * 1000;
const dateKey = (date: Date, timezone: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);

export default async function OverviewPage() {
  const user = await requireUser();
  const since = new Date(Date.now() - 13 * DAY);
  const [s, steps, events, campaigns] = await Promise.all([
    getOverviewStats(user.id),
    getSetupProgress(user.id),
    prisma.emailEvent.findMany({
      where: { userId: user.id, occurredAt: { gte: since }, type: { in: ["SENT", "FAILED", "BOUNCED", "REPLIED"] } },
      select: { type: true, occurredAt: true },
      orderBy: { occurredAt: "asc" },
      take: 5000,
    }),
    prisma.campaign.findMany({
      where: { userId: user.id },
      select: { id: true, name: true, status: true, _count: { select: { recipients: true } } },
      orderBy: { updatedAt: "desc" },
      take: 5,
    }),
  ]);

  const days = Array.from({ length: 14 }, (_, i) => {
    const d = new Date(Date.now() - (13 - i) * DAY);
    return { key: dateKey(d, user.timezone), label: new Intl.DateTimeFormat("en", { timeZone: user.timezone, day: "numeric", month: "short" }).format(d), sent: 0, failed: 0, replied: 0 };
  });
  const dayMap = new Map(days.map((d) => [d.key, d]));
  for (const event of events) {
    const day = dayMap.get(dateKey(event.occurredAt, user.timezone));
    if (!day) continue;
    if (event.type === "SENT") day.sent++;
    if (event.type === "FAILED" || event.type === "BOUNCED") day.failed++;
    if (event.type === "REPLIED") day.replied++;
  }
  const maxActivity = Math.max(1, ...days.map((d) => d.sent + d.failed + d.replied));
  const totalSent14 = days.reduce((n, d) => n + d.sent, 0);
  const totalFailed14 = days.reduce((n, d) => n + d.failed, 0);
  const totalReplies14 = days.reduce((n, d) => n + d.replied, 0);
  const doneCount = steps.filter((x) => x.done).length;
  const next = steps.find((x) => !x.done);

  const tiles = [
    { label: "Total contacts", value: s.totalContacts, icon: Users },
    { label: "Approved contacts", value: s.approvedContacts, icon: BadgeCheck },
    { label: "Emails queued", value: s.emailsQueued, icon: Clock },
    { label: "Emails sent", value: s.emailsSent, icon: Send },
    { label: "Failed emails", value: s.emailsFailed, icon: AlertTriangle, tone: s.emailsFailed > 0 ? "danger" : undefined },
    { label: "Bounces", value: s.bounces, icon: MailX, tone: s.bounces > 0 ? "danger" : undefined },
    { label: "Replies", value: s.replies, icon: Reply },
    { label: "Unsubscribes", value: s.unsubscribes, icon: UserMinus },
  ];

  return (
    <div className="max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="page-title">Overview</h1>
          <p className="mt-0.5 text-[13px] text-muted">Live account metrics from your database. Activity chart covers the last 14 days.</p>
        </div>
        <p className="text-[13px] text-muted tabular-nums">
          <span className="font-semibold text-ink">{s.campaigns.total}</span> campaigns · <span className="font-semibold text-ink">{s.campaigns.running}</span> running
        </p>
      </div>

      {next && (
        <section className="card mt-5 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-gradient-to-r from-accent-soft to-white px-5 py-3.5">
            <div><h2 className="section-title">Get started</h2><p className="text-xs text-muted">{doneCount} of {steps.length} steps done</p></div>
            <div className="h-2 w-40 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={doneCount}>
              <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${(doneCount / steps.length) * 100}%` }} />
            </div>
          </div>
          <ol className="divide-y divide-line">
            {steps.map((step) => <li key={step.key}>
              <Link href={step.href} className="group flex items-center gap-3 px-5 py-3 transition-colors hover:bg-slate-50">
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${step.done ? "border-success bg-success text-white" : "border-slate-300 text-transparent"}`} aria-hidden><Check size={14} strokeWidth={3} /></span>
                <span className="min-w-0 flex-1"><span className={`block text-[13px] font-semibold ${step.done ? "text-muted line-through decoration-slate-300" : "text-ink"}`}>{step.label}</span><span className="block truncate text-xs text-muted">{step.hint}</span></span>
                <span className="sr-only">{step.done ? "done" : "to do"}</span>
                {!step.done && <ArrowRight size={16} className="shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden />}
              </Link>
            </li>)}
          </ol>
        </section>
      )}

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map(({ label, value, icon: Icon, tone }) => <div key={label} className="card min-w-0 px-3 py-3.5 sm:px-4">
          <div className="flex items-center justify-between gap-1"><dt className="text-xs font-medium text-muted">{label}</dt><span className={`stat-icon ${tone === "danger" ? "!bg-[#fee2e2] !text-danger" : ""}`}><Icon size={16} strokeWidth={1.9} aria-hidden /></span></div>
          <dd className={`mt-2 font-display text-2xl font-extrabold leading-none tabular-nums ${tone === "danger" ? "text-danger" : "text-navy"}`} style={{ fontFamily: "var(--font-display)" }}>{value.toLocaleString()}</dd>
        </div>)}
      </dl>

      <section className="card min-w-0 p-3 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h2 className="section-title">Email activity</h2><p className="mt-1 text-xs text-muted">Daily events over the last 14 days</p></div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
            <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-sm bg-accent" />Sent</span>
            <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-sm bg-danger" />Failed / bounced</span>
            <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-sm bg-success" />Replies</span>
          </div>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2 sm:gap-4">
          <div><p className="text-[11px] text-muted">Sent</p><p className="mt-0.5 text-xl font-bold tabular-nums">{totalSent14}</p></div>
          <div><p className="text-[11px] text-muted">Failed / bounced</p><p className="mt-0.5 text-xl font-bold tabular-nums">{totalFailed14}</p></div>
          <div><p className="text-[11px] text-muted">Replies</p><p className="mt-0.5 text-xl font-bold tabular-nums">{totalReplies14}</p></div>
        </div>
        <div className="mt-4 grid h-40 grid-cols-[repeat(14,minmax(0,1fr))] items-end gap-1 sm:h-52 sm:gap-2" role="img" aria-label="Bar chart showing sent, failed or bounced, and replied email events for each of the last 14 days">
          {days.map((d) => <div key={d.key} className="flex h-full min-w-0 flex-col justify-end gap-1" title={`${d.label}: ${d.sent} sent, ${d.failed} failed or bounced, ${d.replied} replies`}>
            <div className="flex h-full items-end justify-center gap-px">
              <div className="w-full max-w-3 rounded-t-sm bg-accent" style={{ height: `${Math.max(0, d.sent / maxActivity * 100)}%` }} />
              <div className="w-full max-w-3 rounded-t-sm bg-danger" style={{ height: `${Math.max(0, d.failed / maxActivity * 100)}%` }} />
              <div className="w-full max-w-3 rounded-t-sm bg-success" style={{ height: `${Math.max(0, d.replied / maxActivity * 100)}%` }} />
            </div>
            <span className="truncate text-center text-[9px] text-muted sm:text-[10px]">{d.label}</span>
          </div>)}
        </div>
        {events.length === 0 && <p className="mt-2 text-center text-xs text-muted">No email events recorded in this period yet. The chart will populate as campaigns run.</p>}
        {events.length >= 5000 && <p className="mt-2 text-xs text-muted">Chart is based on the latest 5,000 matching events in this period.</p>}
      </section>

      <section className="card min-w-0 p-3 sm:p-5">
        <div className="flex items-center justify-between gap-3"><div><h2 className="section-title">Recent campaigns</h2><p className="mt-1 text-xs text-muted">Your five most recently updated campaigns</p></div><Link href="/campaigns" className="text-xs font-semibold text-accent hover:underline">All campaigns</Link></div>
        {campaigns.length ? <div className="mt-3 divide-y divide-line">
          {campaigns.map((campaign) => <Link key={campaign.id} href={`/campaigns/${campaign.id}`} className="flex min-w-0 items-center gap-3 py-3 first:pt-1 hover:bg-slate-50">
            <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-semibold text-ink">{campaign.name}</span><span className="text-xs text-muted">{campaign._count.recipients.toLocaleString()} recipients</span></span>
            <span className="shrink-0 rounded-md bg-slate-100 px-2 py-1 text-[10px] font-medium text-muted">{campaign.status.replaceAll("_", " ").toLowerCase()}</span>
            <ArrowRight size={15} className="shrink-0 text-muted" />
          </Link>)}
        </div> : <p className="mt-4 text-xs text-muted">No campaigns created yet. <Link href="/campaigns" className="font-semibold text-accent hover:underline">Create your first campaign</Link>.</p>}
      </section>
      <p className="flex items-center gap-2 text-[11px] text-muted"><TrendingUp size={13} /> Sent means Gmail accepted the message; it does not confirm inbox delivery or an open.</p>
    </div>
  );
}
