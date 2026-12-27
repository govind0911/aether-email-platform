import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { addRecipients, launchCampaign } from "@/lib/database/campaigns";
import { prisma } from "@/lib/database/prisma";
import { validateDraft, type Draft, type PersonalizeContext } from "@/lib/ai/personalize";
import { EmailSendError, classifyGmailError } from "@/lib/email/errors";
import { createMockProvider } from "@/lib/email/mock";
import type { EmailProvider } from "@/lib/email/provider";
import { sendEmailJob } from "@/lib/email/send";
import { processEmailJob } from "@/lib/queue/email";
import { rateLimit, rateLimitMemorySize, resetRateLimitMemory } from "@/lib/security/rate-limit";
import { makeUser, wipe } from "./helpers/api";

beforeEach(wipe);
afterAll(async () => { await wipe(); await prisma.$disconnect(); });

const approvedLead = (userId: string, email: string, over: object = {}) => prisma.lead.create({ data: { userId, email, status: "APPROVED", category: "Fashion", name: "N", ...over } });
async function draftCampaign(userId: string, over: object = {}) {
  const template = await prisma.template.create({ data: { userId, name: "T", category: "Fashion", subject: "Hi", body: "Hello there, a template body." } });
  const campaign = await prisma.campaign.create({ data: { userId, name: "C", categories: ["Fashion"], categoryTemplates: { Fashion: [template.id] }, ...over } });
  return { template, campaign };
}
const approve = async (campaignId: string) => { await prisma.campaignRecipient.updateMany({ where: { campaignId }, data: { status: "APPROVED", approvedAt: new Date(), generatedSubject: "Hi", generatedBody: "Hello there, stored body." } }); };

describe("one email per address (duplicate-send prevention)", () => {
  it("the same address on two contact rows becomes ONE recipient", async () => {
    const a = await makeUser("a");
    const conn = await prisma.googleConnection.create({ data: { userId: a.user.id, googleAccountId: "g", email: "a@example.com", scopes: [], encryptedRefreshToken: "x" } });
    const src = await prisma.sheetSource.create({ data: { userId: a.user.id, connectionId: conn.id, spreadsheetId: "s", spreadsheetName: "S", worksheetTitle: "W" } });
    await approvedLead(a.user.id, "dup@x.com", { sourceId: src.id });
    await approvedLead(a.user.id, "dup@x.com", { sourceId: null }); // manual copy of the same address
    const { campaign } = await draftCampaign(a.user.id);
    const r = await addRecipients(a.user.id, campaign.id);
    expect(r.added).toBe(1);
    expect(r.skipped).toMatchObject({ duplicateEmail: 1 });
  });
  it("launch never queues an address twice, even if duplicates slipped into the campaign", async () => {
    const a = await makeUser("a");
    const l1 = await approvedLead(a.user.id, "dup@x.com");
    const l2 = await approvedLead(a.user.id, "dup@x.com");
    const { campaign, template } = await draftCampaign(a.user.id, { windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7] });
    await prisma.campaignRecipient.createMany({ data: [l1, l2].map((l) => ({ userId: a.user.id, campaignId: campaign.id, leadId: l.id, templateId: template.id })) });
    await approve(campaign.id);
    const out = await launchCampaign(a.user.id, campaign.id);
    expect(out).toMatchObject({ queued: 1, dropped: 1 });
    expect(await prisma.emailJob.count({ where: { toEmail: "dup@x.com" } })).toBe(1);
  });
  it("a second campaign cannot launch to an address another campaign already queued or sent to", async () => {
    const a = await makeUser("a");
    const lead = await approvedLead(a.user.id, "once@x.com");
    const other = await approvedLead(a.user.id, "other@x.com");
    const open = { windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7] };
    const c1 = await draftCampaign(a.user.id, open);
    const c2 = await draftCampaign(a.user.id, open);
    for (const [c, leads] of [[c1, [lead]], [c2, [lead, other]]] as const) {
      await prisma.campaignRecipient.createMany({ data: leads.map((l) => ({ userId: a.user.id, campaignId: c.campaign.id, leadId: l.id, templateId: c.template.id })) });
      await approve(c.campaign.id);
    }
    await launchCampaign(a.user.id, c1.campaign.id);
    const second = await launchCampaign(a.user.id, c2.campaign.id);
    expect(second).toMatchObject({ queued: 1, dropped: 1 });
    expect(await prisma.emailJob.count({ where: { toEmail: "once@x.com" } })).toBe(1);
  });
});

describe("ambiguous network failures are never retried", () => {
  it("classifies connection resets and timeouts as AMBIGUOUS, but DNS/refused as safe to retry", () => {
    for (const e of [{ code: "ECONNRESET", message: "read ECONNRESET" }, { code: "ETIMEDOUT" }, new Error("socket hang up"), new Error("fetch failed"), new Error("Request timed out")]) expect(classifyGmailError(e).kind).toBe("AMBIGUOUS");
    for (const e of [{ code: "ENOTFOUND" }, { code: "ECONNREFUSED" }, { code: 503 }]) expect(classifyGmailError(e).kind).toBe("TEMPORARY");
  });
  it("a timeout after the request may have reached Gmail marks the job FAILED for reconciliation and does not resend", async () => {
    const a = await makeUser("a");
    const lead = await approvedLead(a.user.id, "ana@x.com");
    const { campaign } = await draftCampaign(a.user.id, { status: "RUNNING", windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7], intervalSeconds: 1 });
    const r = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, status: "QUEUED", approvedAt: new Date() } });
    const job = await prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: r.id, idempotencyKey: `${r.id}:0`, toEmail: lead.email, subject: "s", body: "b body here", scheduledAt: new Date(Date.now() - 1000) } });
    let calls = 0;
    const provider: EmailProvider = { name: "mock", senderEmail: "me@x.com", send: async () => { calls++; throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }); } };
    expect((await sendEmailJob(job.id, { provider })).outcome).toBe("failed");
    const failed = await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(failed.status).toBe("FAILED");
    expect(failed.lastError).toMatch(/may or may not have been delivered/);
    expect((await sendEmailJob(job.id, { provider, now: new Date(Date.now() + 86400_000) })).outcome).toBe("skipped");
    expect(calls).toBe(1);
  });
});

describe("the schedule is enforced at send time, not only at launch", () => {
  async function due(over: object = {}, jobOver: object = {}) {
    const a = await makeUser("a");
    const lead = await approvedLead(a.user.id, "ana@x.com");
    const { campaign } = await draftCampaign(a.user.id, { status: "RUNNING", ...over }); // default: Mon-Fri 09:00-17:00 Asia/Kolkata, 120 s interval
    const r = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, status: "QUEUED", approvedAt: new Date() } });
    const job = await prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: r.id, idempotencyKey: `${r.id}:0`, toEmail: lead.email, subject: "s", body: "b body here", scheduledAt: new Date("2026-12-01T00:00:00Z"), ...jobOver } });
    return { a, campaign, job };
  }
  const mock = () => createMockProvider({ senderEmail: "me@x.com" });
  it("a retried or deferred job outside the daily window waits for the next window", async () => {
    const { job } = await due();
    const p = mock();
    const saturdayNightIst = new Date("2026-12-12T20:00:00Z"); // Sunday 01:30 in Asia/Kolkata
    const r = await sendEmailJob(job.id, { provider: p, now: saturdayNightIst });
    expect(r).toMatchObject({ outcome: "deferred" });
    expect(p.calls()).toBe(0);
    const j = await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(j.status).toBe("QUEUED");
    expect(j.attempts).toBe(0);
    expect(j.nextAttemptAt?.toISOString()).toBe("2026-12-14T03:30:00.000Z"); // Monday 09:00 IST
  });
  it("sends normally inside the window", async () => {
    const { job } = await due();
    expect((await sendEmailJob(job.id, { provider: mock(), now: new Date("2026-12-09T10:00:00Z") })).outcome).toBe("sent");
  });
  it("keeps the configured interval between emails even after a backlog builds up", async () => {
    const { a, campaign, job } = await due();
    const lead2 = await approvedLead(a.user.id, "prev@x.com");
    const r2 = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead2.id, status: "SENT" } });
    await prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: r2.id, idempotencyKey: `${r2.id}:0`, toEmail: lead2.email, subject: "s", body: "b", scheduledAt: new Date(), status: "SENT", sentAt: new Date("2026-12-09T09:59:30Z") } });
    const p = mock();
    const r = await sendEmailJob(job.id, { provider: p, now: new Date("2026-12-09T10:00:00Z") }); // only 30 s after the last send, interval is 120 s
    expect(r).toMatchObject({ outcome: "deferred" });
    expect(p.calls()).toBe(0);
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } })).nextAttemptAt?.toISOString()).toBe("2026-12-09T10:01:30.000Z");
    expect((await sendEmailJob(job.id, { provider: p, now: new Date("2026-12-09T10:01:31Z") })).outcome).toBe("sent");
  });
});

describe("our own daily caps defer sending; they do not pause the campaign", () => {
  it("hitting the campaign cap leaves the campaign RUNNING and re-spaces the job into the next window", async () => {
    const a = await makeUser("a");
    const { campaign } = await draftCampaign(a.user.id, { status: "RUNNING", maxPerDay: 1, windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7], intervalSeconds: 1, timezone: "UTC" });
    const mk = async (email: string, over: object) => {
      const lead = await approvedLead(a.user.id, email);
      const r = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, status: "QUEUED", approvedAt: new Date() } });
      return prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: r.id, idempotencyKey: `${r.id}:0`, toEmail: email, subject: "s", body: "b body here", scheduledAt: new Date(Date.now() - 5000), ...over } });
    };
    await mk("sent@x.com", { status: "SENT", sentAt: new Date(Date.now() - 3000) });
    const waiting = await mk("wait@x.com", {});
    const r = await processEmailJob(waiting.id, { provider: createMockProvider({ senderEmail: "me@x.com" }) });
    expect(r.outcome).toBe("quota");
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status).toBe("RUNNING");
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: waiting.id } })).status).toBe("QUEUED");
  });
});

describe("large campaigns", () => {
  it("launches thousands of recipients without hitting the database transaction timeout", async () => {
    const a = await makeUser("a");
    const { campaign, template } = await draftCampaign(a.user.id, { windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7], maxPerDay: 2000, intervalSeconds: 20 });
    const N = 3000;
    await prisma.lead.createMany({ data: Array.from({ length: N }, (_, i) => ({ userId: a.user.id, email: `bulk${i}@x.com`, status: "APPROVED" as const, category: "Fashion" })) });
    const leads = await prisma.lead.findMany({ where: { userId: a.user.id }, select: { id: true } });
    await prisma.campaignRecipient.createMany({ data: leads.map((l) => ({ userId: a.user.id, campaignId: campaign.id, leadId: l.id, templateId: template.id })) });
    await approve(campaign.id);
    const out = await launchCampaign(a.user.id, campaign.id);
    expect(out.queued).toBe(N);
    expect(await prisma.emailJob.count({ where: { campaignId: campaign.id } })).toBe(N);
    expect(await prisma.emailEvent.count({ where: { campaignId: campaign.id, type: "QUEUED" } })).toBe(N);
  }, 120_000);
});

describe("AI validator: links on any top-level domain", () => {
  const ctx: PersonalizeContext = { lead: { name: "Ana", company: "Acme", website: "https://acme.example" }, template: { subject: "Hello {{company}}", body: "Hi {{firstName}}, we help creators grow. Reply to talk." } };
  const good: Draft = { subject: "Hello Acme", body: "Hi Ana, we help creators at Acme grow. Reply to talk.", personalizationSummary: "", missingInformation: [] };
  const errs = (extra: string) => validateDraft({ ...good, body: `${good.body} ${extra}` }, ctx).errors.join(" | ");
  it("rejects invented links whatever their ending", () => {
    for (const link of ["bit.ly/3xYz", "cal.page/book", "forms.link/now", "shop.online", "tiny.cc/x", "my-site.tech", "https://evil.example.ru/pay", "WWW.EVIL.GG", "go.to/offer"]) expect(errs(`See ${link}`), link).toMatch(/link that was not provided/);
  });
  it("still allows the contact's own domain and ordinary prose", () => {
    expect(errs("Your site acme.example looks great.")).toBe("");
    expect(errs("e.g. a short video, i.e. one idea. Version 2.0 is out? No.")).not.toMatch(/link that was not provided/);
  });
});

describe("rate limiter memory", () => {
  it("expired entries are pruned so spoofed client IPs cannot grow memory without bound", async () => {
    resetRateLimitMemory();
    for (let i = 0; i < 12_000; i++) await rateLimit(`flood:${i}`, 5, 1);
    await new Promise((r) => setTimeout(r, 1200));
    await rateLimit("trigger-sweep", 5, 60);
    expect(rateLimitMemorySize()).toBeLessThan(100);
  }, 30_000);
});

describe("second-pass findings", () => {
  const open = { windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7] };

  it("suppression is re-checked immediately before the provider call (after the provider was prepared)", async () => {
    const a = await makeUser("a");
    const lead = await approvedLead(a.user.id, "late@x.com");
    const { campaign } = await draftCampaign(a.user.id, { status: "RUNNING", ...open, intervalSeconds: 1 });
    const r = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, status: "QUEUED", approvedAt: new Date() } });
    const job = await prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: r.id, idempotencyKey: `${r.id}:0`, toEmail: lead.email, subject: "s", body: "b body here", scheduledAt: new Date(Date.now() - 1000) } });
    const p = createMockProvider({ senderEmail: "me@x.com" });
    const { unsubscribeEmail } = await import("@/lib/email/unsubscribe");
    // the person unsubscribes in the moment between the first checks and the send
    const out = await sendEmailJob(job.id, { provider: p, beforeSend: async () => { await unsubscribeEmail(a.user.id, "late@x.com"); } });
    expect(out.outcome).toBe("cancelled");
    expect(p.calls()).toBe(0);
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("CANCELLED");
  });

  it("a schedule that cannot fit the emails is a clear 400-style error, not an opaque crash", async () => {
    const a = await makeUser("a");
    const { campaign, template } = await draftCampaign(a.user.id, { ...open, maxPerDay: 1, intervalSeconds: 20 });
    await prisma.lead.createMany({ data: Array.from({ length: 900 }, (_, i) => ({ userId: a.user.id, email: `fit${i}@x.com`, status: "APPROVED" as const, category: "Fashion" })) });
    const leads = await prisma.lead.findMany({ where: { userId: a.user.id }, select: { id: true } });
    await prisma.campaignRecipient.createMany({ data: leads.map((l) => ({ userId: a.user.id, campaignId: campaign.id, leadId: l.id, templateId: template.id })) });
    await approve(campaign.id);
    await expect(launchCampaign(a.user.id, campaign.id)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/do not fit|cannot fit/i) });
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: campaign.id } })).status).toBe("DRAFT");
    expect(await prisma.emailJob.count()).toBe(0);
  }, 60_000);

  it("real sending refuses to launch while APP_URL is not a public https address (unsubscribe links would be dead)", async () => {
    const { resetEnvCache } = await import("@/lib/env");
    const a = await makeUser("a");
    const conn = await prisma.googleConnection.create({ data: { userId: a.user.id, googleAccountId: "g", email: "me@gmail.com", scopes: ["https://www.googleapis.com/auth/gmail.send"], encryptedRefreshToken: "x" } });
    const lead = await approvedLead(a.user.id, "ok@x.com");
    const { campaign, template } = await draftCampaign(a.user.id, { ...open, gmailConnectionId: conn.id });
    await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, templateId: template.id } });
    await approve(campaign.id);
    const saved = { p: process.env.EMAIL_PROVIDER, u: process.env.APP_URL };
    try {
      process.env.EMAIL_PROVIDER = "gmail"; process.env.APP_URL = "http://localhost:3000"; resetEnvCache();
      await expect(launchCampaign(a.user.id, campaign.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/unsubscribe links/i) });
      process.env.ALLOW_INSECURE_APP_URL = "true"; resetEnvCache();
      await expect(launchCampaign(a.user.id, campaign.id)).resolves.toMatchObject({ queued: 1 });
    } finally {
      delete process.env.ALLOW_INSECURE_APP_URL;
      process.env.EMAIL_PROVIDER = saved.p; process.env.APP_URL = saved.u; resetEnvCache();
    }
  });

  it("recognizes public https addresses and rejects local, private and http ones", async () => {
    const { appUrlProblemForRealSending } = await import("@/lib/env");
    for (const bad of ["http://localhost:3000", "https://localhost", "http://aether.example.com", "https://127.0.0.1", "https://192.168.1.20", "https://10.0.0.5", "https://172.20.1.1", "https://mypc.local", "https://[::1]:3000"]) expect(appUrlProblemForRealSending(bad), bad).toMatch(/unsubscribe links/i);
    for (const good of ["https://aether.example.com", "https://mail.mycompany.io:8443"]) expect(appUrlProblemForRealSending(good), good).toBeNull();
  });

  it("queue objects have error listeners so a Redis restart cannot crash a worker process", async () => {
    const { createEmailQueue } = await import("@/lib/queue/email");
    const { createSheetsQueue, createQueueConnection } = await import("@/lib/queue/sheets");
    const conn = createQueueConnection("redis://localhost:6379");
    const q1 = createEmailQueue(conn, "aether-test-errl");
    const q2 = createSheetsQueue(conn, "aether-test-errl");
    expect(q1.listenerCount("error")).toBeGreaterThan(0);
    expect(q2.listenerCount("error")).toBeGreaterThan(0);
    expect(conn.listenerCount("error")).toBeGreaterThan(0);
    await q1.close(); await q2.close(); conn.disconnect();
  });
});
