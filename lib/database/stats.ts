import { prisma } from "@/lib/database/prisma";

export type OverviewStats = {
  totalContacts: number;
  approvedContacts: number;
  emailsQueued: number;
  emailsSent: number;
  emailsFailed: number;
  bounces: number;
  replies: number;
  unsubscribes: number;
  campaigns: { total: number; running: number };
};

/** Every number comes from the database, scoped to one user. No placeholders. */
export async function getOverviewStats(userId: string): Promise<OverviewStats> {
  const [totalContacts, approvedContacts, jobs, replies, unsubscribes, campaignGroups] = await Promise.all([
    prisma.lead.count({ where: { userId, removedFromSourceAt: null } }),
    prisma.lead.count({ where: { userId, status: "APPROVED", removedFromSourceAt: null } }),
    prisma.emailJob.groupBy({ by: ["status"], where: { userId }, _count: { _all: true } }),
    prisma.emailEvent.count({ where: { userId, type: "REPLIED" } }),
    prisma.suppression.count({ where: { userId, reason: "UNSUBSCRIBED" } }),
    prisma.campaign.groupBy({ by: ["status"], where: { userId }, _count: { _all: true } }),
  ]);
  const jobCount = (s: string) => jobs.find((j) => j.status === s)?._count._all ?? 0;
  const campaignTotal = campaignGroups.reduce((n, g) => n + g._count._all, 0);
  return {
    totalContacts,
    approvedContacts,
    emailsQueued: jobCount("QUEUED") + jobCount("SENDING"),
    emailsSent: jobCount("SENT"),
    emailsFailed: jobCount("FAILED"),
    bounces: jobCount("BOUNCED"),
    replies,
    unsubscribes,
    campaigns: { total: campaignTotal, running: campaignGroups.find((g) => g.status === "RUNNING")?._count._all ?? 0 },
  };
}

export type SetupStep = { key: string; label: string; hint: string; href: string; done: boolean };

/** Getting-started checklist for the Overview page. Every flag comes from the user's real data. */
export async function getSetupProgress(userId: string): Promise<SetupStep[]> {
  const [sources, approved, templates, gmail, campaigns] = await Promise.all([
    prisma.sheetSource.count({ where: { userId } }),
    prisma.lead.count({ where: { userId, status: { in: ["APPROVED", "CONTACTED", "REPLIED"] } } }),
    prisma.template.count({ where: { userId } }),
    prisma.googleConnection.count({ where: { userId, scopes: { has: "https://www.googleapis.com/auth/gmail.send" } } }),
    prisma.campaign.count({ where: { userId } }),
  ]);
  return [
    { key: "sheet", label: "Connect a Google Sheet", hint: "Import your contacts and keep them in sync.", href: "/sheets", done: sources > 0 },
    { key: "approve", label: "Approve your contacts", hint: "Only approved contacts can join a campaign.", href: "/contacts", done: approved > 0 },
    { key: "template", label: "Write a template", hint: "One or more per category, with {{variables}}.", href: "/templates", done: templates > 0 },
    { key: "gmail", label: "Connect Gmail", hint: "Needed for real sending (mock mode works without it).", href: "/settings", done: gmail > 0 },
    { key: "campaign", label: "Create your first campaign", hint: "Generate, review, approve and launch.", href: "/campaigns", done: campaigns > 0 },
  ];
}
