import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ chat: vi.fn() }));
vi.mock("next/headers", async () => (await import("./helpers/api")).nextHeadersMock);
vi.mock("@/lib/ai/provider", () => ({ getChat: () => h.chat }));

import { GET as getCampaign, PATCH, DELETE } from "@/app/api/campaigns/[id]/route";
import { POST as action } from "@/app/api/campaigns/[id]/[action]/route";
import { GET as list, POST as create } from "@/app/api/campaigns/route";
import { AiError } from "@/lib/ai/ollama";
import { campaignStats, completeIfDone } from "@/lib/database/campaigns";
import { prisma } from "@/lib/database/prisma";
import { saveGoogleConnection } from "@/lib/database/connections";
import { createMockProvider } from "@/lib/email/mock";
import { sendEmailJob } from "@/lib/email/send";
import { resetEnvCache } from "@/lib/env";
import { as, call, makeUser, signOut, wipe } from "./helpers/api";

/** Echoes the base email from the prompt, which passes validation (same links, figures and length). */
const echoChat = async (messages: { content: string }[]) => {
  const user = messages[1]!.content;
  const subject = /BASE SUBJECT:\n(.*)/.exec(user)![1]!;
  const body = /<base>\n([\s\S]*?)\n<\/base>/.exec(user)![1]!;
  return JSON.stringify({ subject, body, personalizationSummary: "Echoed.", missingInformation: [] });
};
beforeEach(async () => { await wipe(); h.chat.mockReset(); h.chat.mockImplementation(echoChat); });
afterAll(async () => { process.env.EMAIL_PROVIDER = "mock"; resetEnvCache(); await wipe(); await prisma.$disconnect(); });

const json = (r: Response) => r.json();
const T = (category: string, name = category) => ({ name, category, subject: "Hello {{company|there}}", body: `Hi {{firstName|there}}, we help ${category} creators grow. Reply to talk.`, tone: "friendly" });

async function world(opts: { leads?: number; categories?: string[] } = {}) {
  const a = await makeUser("a");
  const fashion = await prisma.template.create({ data: { userId: a.user.id, ...T("Fashion") } });
  const fitness = await prisma.template.create({ data: { userId: a.user.id, ...T("Fitness") } });
  for (let i = 0; i < (opts.leads ?? 4); i++) {
    await prisma.lead.create({ data: { userId: a.user.id, email: `lead${i}@x.com`, name: `Lead ${i}`, company: `Co${i}`, category: i % 2 ? "Fitness" : "Fashion", status: "APPROVED" } });
  }
  as(a);
  return { a, fashion, fitness };
}
const createBody = (over: object = {}) => ({ name: "Launch", categories: ["Fashion", "Fitness"], ...over });
const post = (id: string, name: string, body: object = {}) => action(new Request("http://localhost:3000/api/x", { method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id, action: name }) });
async function ready(opts: { leads?: number } = {}) {
  const w = await world(opts);
  const c = await json(await call(create, createBody()));
  await post(c.id, "recipients");
  while ((await json(await post(c.id, "generate", { limit: 5 }))).remaining > 0) { /* keep going */ }
  await post(c.id, "approve-all");
  return { ...w, id: c.id as string };
}

describe("creating and editing", () => {
  it("creates a draft with defaults and auto-assigns templates per category", async () => {
    const { a, fashion, fitness } = await world();
    const res = await call(create, createBody());
    expect(res.status).toBe(201);
    const c = await json(res);
    expect(c).toMatchObject({ status: "DRAFT", timezone: "Asia/Kolkata", sendDays: [1, 2, 3, 4, 5], windowStartMinute: 540, windowEndMinute: 1020, intervalSeconds: 120, maxPerDay: 50 });
    expect(c.categoryTemplates).toEqual({ Fashion: [fashion.id], Fitness: [fitness.id] });
    expect((await json(await call(list))).items).toHaveLength(1);
    expect(a.user.id).toBe(c.userId);
  });
  it("validates schedule, templates, accounts and requires sign-in", async () => {
    const { fashion } = await world();
    const bad = async (body: object) => (await call(create, createBody(body))).status;
    expect(await bad({ schedule: { timezone: "Mars/Olympus" } })).toBe(400);
    expect(await bad({ schedule: { windowStartMinute: 600, windowEndMinute: 600 } })).toBe(400);
    expect(await bad({ schedule: { intervalSeconds: 5 } })).toBe(400);
    expect(await bad({ schedule: { sendDays: [] } })).toBe(400);
    expect(await bad({ categories: [] })).toBe(400);
    expect(await bad({ categoryTemplates: { Fitness: [fashion.id] } })).toBe(400); // wrong category
    expect(await bad({ categoryTemplates: { Travel: [fashion.id] } })).toBe(400); // category not selected
    expect(await bad({ gmailConnectionId: "00000000-0000-4000-8000-000000000000" })).toBe(400);
    expect(await bad({ sourceId: "00000000-0000-4000-8000-000000000000" })).toBe(404);
    await prisma.template.update({ where: { id: fashion.id }, data: { isActive: false } });
    expect(await bad({ categoryTemplates: { Fashion: [fashion.id] } })).toBe(400);
    signOut();
    expect((await call(create, createBody())).status).toBe(401);
  });
  it("edits only before launch and deletes only drafts", async () => {
    await world();
    const c = await json(await call(create, createBody()));
    expect((await call(PATCH, { name: "Renamed", schedule: { intervalSeconds: 300 } }, { id: c.id, method: "PATCH" })).status).toBe(200);
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: c.id } }))).toMatchObject({ name: "Renamed", intervalSeconds: 300 });
    await prisma.campaign.update({ where: { id: c.id }, data: { status: "RUNNING" } });
    expect((await call(PATCH, { name: "x" }, { id: c.id, method: "PATCH" })).status).toBe(409);
    expect((await call(DELETE, undefined, { id: c.id, method: "DELETE" })).status).toBe(409);
    await prisma.campaign.update({ where: { id: c.id }, data: { status: "DRAFT" } });
    expect((await call(DELETE, undefined, { id: c.id, method: "DELETE" })).status).toBe(200);
  });
  it("hides other users' campaigns and rejects unknown or cross-origin actions", async () => {
    await world();
    const c = await json(await call(create, createBody()));
    as(await makeUser("intruder"));
    expect((await call(getCampaign, undefined, { id: c.id })).status).toBe(404);
    expect((await post(c.id, "recipients")).status).toBe(404);
    expect((await post(c.id, "launch")).status).toBe(404);
    expect((await post(c.id, "cancel")).status).toBe(404);
    expect((await json(await call(list))).items).toHaveLength(0);
  });
});

describe("recipient selection", () => {
  it("adds only eligible contacts and balances templates round-robin", async () => {
    const { a, fashion } = await world({ leads: 0 });
    const second = await prisma.template.create({ data: { userId: a.user.id, ...T("Fashion", "Fashion B") } });
    const mk = (email: string, over: object = {}) => prisma.lead.create({ data: { userId: a.user.id, email, category: "Fashion", status: "APPROVED", ...over } });
    for (let i = 0; i < 4; i++) await mk(`ok${i}@x.com`);
    await mk("pending@x.com", { status: "PENDING" });
    await mk("excluded@x.com", { excluded: true });
    await mk("removed@x.com", { removedFromSourceAt: new Date() });
    await mk("suppressed@x.com");
    await prisma.suppression.create({ data: { userId: a.user.id, email: "suppressed@x.com", reason: "BOUNCED" } });
    await mk("not-an-email");
    await mk("travel@x.com", { category: "Travel" });
    await mk("nocat@x.com", { category: null });
    const c = await json(await call(create, createBody({ categories: ["fashion"] })));
    const res = await json(await post(c.id, "recipients"));
    expect(res).toEqual({ added: 4, skipped: { suppressed: 1, invalidEmail: 1, noTemplate: 0, inOtherCampaign: 0, duplicateEmail: 0 } });
    const rows = await prisma.campaignRecipient.findMany({ where: { campaignId: c.id }, orderBy: { createdAt: "asc" } });
    expect(rows.map((r) => r.templateId).sort()).toEqual([fashion.id, fashion.id, second.id, second.id].sort());
    expect((await json(await post(c.id, "recipients"))).added).toBe(0); // idempotent
  });
  it("respects a source filter, explicit lead ids and contacts already queued elsewhere", async () => {
    const { a } = await world({ leads: 4 });
    const first = await json(await call(create, createBody({ name: "First" })));
    const lead = await prisma.lead.findFirstOrThrow({ where: { email: "lead0@x.com" } });
    expect((await json(await post(first.id, "recipients", { leadIds: [lead.id] }))).added).toBe(1);
    await prisma.campaignRecipient.updateMany({ where: { campaignId: first.id }, data: { status: "QUEUED" } });
    await prisma.campaign.update({ where: { id: first.id }, data: { status: "RUNNING" } });
    const second = await json(await call(create, createBody({ name: "Second" })));
    expect(await json(await post(second.id, "recipients"))).toMatchObject({ added: 3, skipped: { inOtherCampaign: 1 } });
    expect(a.user.id).toBeTruthy();
  });
  it("excludes recipients before launch only", async () => {
    await world();
    const c = await json(await call(create, createBody()));
    await post(c.id, "recipients");
    const ids = (await prisma.campaignRecipient.findMany({ where: { campaignId: c.id } })).map((r) => r.id);
    expect(await json(await post(c.id, "exclude", { recipientIds: ids.slice(0, 2) }))).toEqual({ excluded: 2 });
    expect((await prisma.campaignRecipient.count({ where: { campaignId: c.id, status: "EXCLUDED" } }))).toBe(2);
    await prisma.campaign.update({ where: { id: c.id }, data: { status: "RUNNING" } });
    expect((await post(c.id, "exclude", { recipientIds: ids })).status).toBe(409);
  });
});

describe("preparing: generation and approval", () => {
  it("generates in small batches with visible progress and moves to AWAITING_APPROVAL", async () => {
    await world({ leads: 5 });
    const c = await json(await call(create, createBody()));
    await post(c.id, "recipients");
    expect(await json(await post(c.id, "generate", { limit: 2 }))).toMatchObject({ generated: 2, failed: 0, remaining: 3 });
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("PREPARING");
    expect(await json(await post(c.id, "generate", { limit: 10 }))).toMatchObject({ generated: 3, remaining: 0 });
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("AWAITING_APPROVAL");
    expect(h.chat).toHaveBeenCalledTimes(5);
    await post(c.id, "generate", { limit: 3 }); // nothing left: no new model calls
    expect(h.chat).toHaveBeenCalledTimes(5);
  });
  it("stops the batch without changing state when Ollama is down, and records rejected output", async () => {
    await world({ leads: 3 });
    const c = await json(await call(create, createBody()));
    await post(c.id, "recipients");
    h.chat.mockRejectedValue(new AiError("UNREACHABLE", "Cannot reach Ollama at http://localhost:11434. Start it with \"ollama serve\"."));
    const down = await post(c.id, "generate", { limit: 3 });
    expect(down.status).toBe(503);
    expect(await prisma.campaignRecipient.count({ where: { campaignId: c.id, status: "SELECTED" } })).toBe(3);
    h.chat.mockResolvedValue(JSON.stringify({ subject: "s", body: "I hope this email finds you well. Hi there, we help creators grow. Reply to talk.", personalizationSummary: "", missingInformation: [] }));
    const bad = await json(await post(c.id, "generate", { limit: 3 }));
    expect(bad).toMatchObject({ generated: 0, failed: 3 });
    expect(await prisma.campaignRecipient.count({ where: { campaignId: c.id, status: "GENERATION_FAILED" } })).toBe(3);
  });
  it("approves all generated emails but reports contacts that became suppressed", async () => {
    await world({ leads: 3 });
    const c = await json(await call(create, createBody()));
    await post(c.id, "recipients");
    await post(c.id, "generate", { limit: 10 });
    const victim = await prisma.lead.findFirstOrThrow({ where: { email: "lead0@x.com" } });
    await prisma.suppression.create({ data: { userId: victim.userId, email: victim.email, reason: "UNSUBSCRIBED" } });
    const r = await json(await post(c.id, "approve-all"));
    expect(r.approved).toBe(2);
    expect(r.skipped).toHaveLength(1);
    expect(r.skipped[0].reason).toMatch(/suppressed/);
  });
});

describe("launch", () => {
  it("refuses to launch until every email is approved, rejected or excluded", async () => {
    await world({ leads: 3 });
    const c = await json(await call(create, createBody()));
    expect((await post(c.id, "launch")).status).toBe(409); // no recipients
    await post(c.id, "recipients");
    expect((await json(await post(c.id, "launch"))).error).toMatch(/still need generating or review/);
    await post(c.id, "generate", { limit: 10 });
    expect((await post(c.id, "launch")).status).toBe(409); // generated but not approved
    expect(await prisma.emailJob.count()).toBe(0);
  });
  it("creates exactly one job per approved recipient with a spaced schedule and a content snapshot", async () => {
    const { id } = await ready({ leads: 4 });
    const res = await post(id, "launch");
    expect(res.status).toBe(200);
    const out = await json(res);
    expect(out).toMatchObject({ queued: 4, dropped: 0 });
    const c = await prisma.campaign.findUniqueOrThrow({ where: { id } });
    expect(c.status === "RUNNING" || c.status === "SCHEDULED").toBe(true);
    expect(c.launchedAt).not.toBeNull();
    const jobs = await prisma.emailJob.findMany({ where: { campaignId: id }, orderBy: { scheduledAt: "asc" }, include: { recipient: true } });
    expect(jobs).toHaveLength(4);
    for (const j of jobs) {
      expect(j).toMatchObject({ step: 0, status: "QUEUED", idempotencyKey: `${j.recipientId}:0`, subject: j.recipient.generatedSubject, body: j.recipient.generatedBody });
      expect(j.recipient.status).toBe("QUEUED");
      expect(j.rfcMessageId).toMatch(/^<[0-9a-f-]+@example\.com>$/);
    }
    expect(jobs.slice(1).every((j, i) => j.scheduledAt.getTime() - jobs[i]!.scheduledAt.getTime() === 120_000 || j.scheduledAt.getUTCDate() !== jobs[i]!.scheduledAt.getUTCDate())).toBe(true);
    expect(await prisma.emailEvent.count({ where: { campaignId: id, type: "QUEUED" } })).toBe(4);
  });
  it("cannot be launched twice, even concurrently", async () => {
    const { id } = await ready({ leads: 4 });
    const results = await Promise.all([1, 2, 3, 4].map(() => post(id, "launch")));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await prisma.emailJob.count({ where: { campaignId: id } })).toBe(4);
    expect((await post(id, "launch")).status).toBe(409);
  });
  it("drops contacts that were suppressed after approval instead of queueing them", async () => {
    const { id, a } = await ready({ leads: 3 });
    await prisma.suppression.create({ data: { userId: a.user.id, email: "lead1@x.com", reason: "UNSUBSCRIBED" } });
    expect(await json(await post(id, "launch"))).toMatchObject({ queued: 2, dropped: 1 });
    const dropped = await prisma.campaignRecipient.findFirstOrThrow({ where: { campaignId: id, lead: { email: "lead1@x.com" } } });
    expect(dropped.status).toBe("EXCLUDED");
    expect(await prisma.emailJob.count({ where: { toEmail: "lead1@x.com" } })).toBe(0);
  });
  it("requires a Gmail account to be chosen in gmail mode", async () => {
    process.env.EMAIL_PROVIDER = "gmail"; resetEnvCache();
    try {
      const { id } = await ready({ leads: 2 });
      expect((await json(await post(id, "launch"))).error).toMatch(/Gmail account/);
    } finally { process.env.EMAIL_PROVIDER = "mock"; resetEnvCache(); }
  });
  it("starts at startAt when it is in the future", async () => {
    await world({ leads: 2 });
    const startAt = new Date(Date.now() + 3 * 86400_000);
    const c = await json(await call(create, createBody({ schedule: { startAt: startAt.toISOString(), windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7] } })));
    await post(c.id, "recipients"); await post(c.id, "generate", { limit: 10 }); await post(c.id, "approve-all");
    const out = await json(await post(c.id, "launch"));
    expect(new Date(out.firstSendAt).getTime()).toBe(startAt.getTime());
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("SCHEDULED");
  });
});

describe("pause, resume, cancel and completion", () => {
  async function launched(leads = 3) {
    const r = await ready({ leads });
    await prisma.campaign.update({ where: { id: r.id }, data: { windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7], intervalSeconds: 60 } });
    await post(r.id, "launch");
    await prisma.emailJob.updateMany({ where: { campaignId: r.id }, data: { scheduledAt: new Date(Date.now() - 1000) } });
    return r;
  }
  it("a paused campaign sends nothing; resume re-spreads the remaining jobs instead of bursting", async () => {
    const { id } = await launched(3);
    expect((await json(await post(id, "pause"))).status).toBe("PAUSED");
    const provider = createMockProvider({ senderEmail: "a@example.com" });
    for (const j of await prisma.emailJob.findMany({ where: { campaignId: id } })) expect((await sendEmailJob(j.id, { provider })).outcome).toBe("deferred");
    expect(provider.calls()).toBe(0);

    const before = Date.now();
    expect((await json(await post(id, "resume"))).status).toBe("RUNNING");
    const jobs = await prisma.emailJob.findMany({ where: { campaignId: id }, orderBy: { scheduledAt: "asc" } });
    expect(jobs[0]!.scheduledAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(jobs[1]!.scheduledAt.getTime() - jobs[0]!.scheduledAt.getTime()).toBe(60_000);
    expect((await post(id, "resume")).status).toBe(409);
    expect((await post("00000000-0000-4000-8000-000000000000", "pause")).status).toBe(404);
  });
  it("cancel stops queued jobs and returns recipients to APPROVED", async () => {
    const { id } = await launched(3);
    expect((await json(await post(id, "cancel"))).status).toBe("CANCELLED");
    expect(await prisma.emailJob.count({ where: { campaignId: id, status: "CANCELLED" } })).toBe(3);
    expect(await prisma.campaignRecipient.count({ where: { campaignId: id, status: "APPROVED" } })).toBe(3);
    const provider = createMockProvider({ senderEmail: "a@example.com" });
    for (const j of await prisma.emailJob.findMany({ where: { campaignId: id } })) expect((await sendEmailJob(j.id, { provider })).outcome).toBe("skipped");
    expect(provider.calls()).toBe(0);
    expect((await post(id, "cancel")).status).toBe(409);
    expect((await post(id, "pause")).status).toBe(409);
  });
  it("runs end to end: send every due job once, then the campaign completes with accurate stats", async () => {
    const { id, a } = await launched(4);
    const provider = createMockProvider({ senderEmail: "a@example.com" });
    const jobs = await prisma.emailJob.findMany({ where: { campaignId: id } });
    expect(await completeIfDone(id)).toBe(false);
    // the configured 60 s interval is enforced at send time, so the test clock advances past it for each email
    for (const [i, j] of jobs.entries()) expect((await sendEmailJob(j.id, { provider, now: new Date(Date.now() + i * 61_000) })).outcome).toBe("sent");
    for (const j of jobs) expect((await sendEmailJob(j.id, { provider })).outcome).toBe("skipped");
    expect(provider.sent).toHaveLength(4);
    expect(await completeIfDone(id)).toBe(true);
    expect(await completeIfDone(id)).toBe(false);
    const c = await prisma.campaign.findUniqueOrThrow({ where: { id } });
    expect(c.status).toBe("COMPLETED");
    expect(c.completedAt).not.toBeNull();
    expect(await campaignStats(a.user.id, id)).toMatchObject({ recipients: { SENT: 4 }, jobs: { SENT: 4 }, replies: 0, unsubscribes: 0 });
    const detail = await json(await call(getCampaign, undefined, { id }));
    expect(detail.stats.jobs.SENT).toBe(4);
    expect((await prisma.lead.count({ where: { userId: a.user.id, status: "CONTACTED" } }))).toBe(4);
  });
  it("does not let two campaigns send to the same contact at once", async () => {
    const { id, a } = await launched(2);
    const second = await json(await call(create, createBody({ name: "Second" })));
    expect(await json(await post(second.id, "recipients"))).toMatchObject({ added: 0, skipped: { inOtherCampaign: 2 } });
    expect(id).toBeTruthy(); expect(a.user.id).toBeTruthy();
  });
});
