import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, ArrowRight, BadgeCheck, Check, Clock, MailX, Reply, Send, UserMinus, Users } from "lucide-react";
import { requireUser } from "@/lib/auth/current-user";
import { getOverviewStats, getSetupProgress } from "@/lib/database/stats";

export const metadata: Metadata = { title: "Overview" };
export const dynamic = "force-dynamic";

export default async function OverviewPage() {
  const user = await requireUser();
  const [s, steps] = await Promise.all([getOverviewStats(user.id), getSetupProgress(user.id)]);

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
  const doneCount = steps.filter((x) => x.done).length;
  const next = steps.find((x) => !x.done);

  return (
    <div className="max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="page-title">Overview</h1>
          <p className="mt-0.5 text-[13px] text-muted">Everything here is counted directly from your database.</p>
        </div>
        <p className="text-[13px] text-muted tabular-nums">
          <span className="font-semibold text-ink">{s.campaigns.total}</span> campaigns · <span className="font-semibold text-ink">{s.campaigns.running}</span> running
        </p>
      </div>

      {next && (
        <section className="card mt-5 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-gradient-to-r from-accent-soft to-white px-5 py-3.5">
            <div>
              <h2 className="section-title">Get started</h2>
              <p className="text-xs text-muted">{doneCount} of {steps.length} steps done</p>
            </div>
            <div className="h-2 w-40 overflow-hidden rounded-full bg-slate-200" role="progressbar" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={doneCount}>
              <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${(doneCount / steps.length) * 100}%` }} />
            </div>
          </div>
          <ol className="divide-y divide-line">
            {steps.map((step) => (
              <li key={step.key}>
                <Link href={step.href} className="group flex items-center gap-3 px-5 py-3 transition-colors hover:bg-slate-50">
                  <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${step.done ? "border-success bg-success text-white" : "border-slate-300 text-transparent"}`} aria-hidden>
                    <Check size={14} strokeWidth={3} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-[13px] font-semibold ${step.done ? "text-muted line-through decoration-slate-300" : "text-ink"}`}>{step.label}</span>
                    <span className="block truncate text-xs text-muted">{step.hint}</span>
                  </span>
                  <span className="sr-only">{step.done ? "done" : "to do"}</span>
                  {!step.done && <ArrowRight size={16} className="shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden />}
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}

      <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map(({ label, value, icon: Icon, tone }) => (
          <div key={label} className="card px-4 py-3.5">
            <div className="flex items-center justify-between">
              <dt className="text-xs font-medium text-muted">{label}</dt>
              <span className={`stat-icon ${tone === "danger" ? "!bg-[#fee2e2] !text-danger" : ""}`}><Icon size={16} strokeWidth={1.9} aria-hidden /></span>
            </div>
            <dd className={`mt-2 font-display text-[1.65rem] font-extrabold leading-none tabular-nums ${tone === "danger" ? "text-danger" : "text-navy"}`} style={{ fontFamily: "var(--font-display)" }}>{value.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
