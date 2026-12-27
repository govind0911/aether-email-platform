import type { Metadata } from "next";
import Link from "next/link";
import { StatusBadge } from "@/components/status-badge";
import { requireUser } from "@/lib/auth/current-user";
import { prisma } from "@/lib/database/prisma";

export const metadata: Metadata = { title: "Activity" };
export const dynamic = "force-dynamic";

export default async function ActivityPage() {
  const user = await requireUser();
  const events = await prisma.emailEvent.findMany({ where: { userId: user.id }, include: { lead: { select: { email: true } }, campaign: { select: { id: true, name: true } } }, orderBy: { occurredAt: "desc" }, take: 100 });
  const fmt = (d: Date) => d.toLocaleString("en-GB", { timeZone: user.timezone, dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="max-w-4xl">
      <h1 className="page-title">Activity</h1>
      <p className="mb-3 mt-0.5 text-xs text-muted">The 100 most recent email events. A successful send means Gmail accepted the message, not that it was delivered.</p>
      <div className="table-wrap">
        <table className="w-full min-w-[520px] text-left text-[13px]">
          <thead><tr><th className="px-3 py-2.5 font-medium">When</th><th className="px-3 py-2.5 font-medium">Event</th><th className="px-3 py-2.5 font-medium">Contact</th><th className="px-3 py-2.5 font-medium">Campaign</th></tr></thead>
          <tbody className="divide-y divide-line">
            {events.map((e) => (
              <tr key={e.id}>
                <td className="whitespace-nowrap px-3 py-2.5 text-muted">{fmt(e.occurredAt)}</td>
                <td className="px-3 py-2.5"><StatusBadge status={e.type} /></td>
                <td className="max-w-[14rem] truncate px-3 py-2.5">{e.lead?.email ?? ""}</td>
                <td className="px-3 py-2.5">{e.campaign ? <Link href={`/campaigns/${e.campaign.id}`} className="hover:text-accent">{e.campaign.name}</Link> : ""}</td>
              </tr>
            ))}
            {events.length === 0 && <tr><td colSpan={4} className="px-3 py-4 text-center text-xs text-muted">No activity yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
