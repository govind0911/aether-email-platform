import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("next/headers", async () => ({ ...(await import("./helpers/api")).nextHeadersMock, headers: async () => new Headers() }));

import { POST as oneClick } from "@/app/api/unsubscribe/[token]/route";
import UnsubscribePage from "@/app/unsubscribe/[token]/page";
import { prisma } from "@/lib/database/prisma";
import { createMockProvider } from "@/lib/email/mock";
import { sendEmailJob } from "@/lib/email/send";
import { createUnsubscribeToken, emailFooter, unsubscribeEmail, verifyUnsubscribeToken } from "@/lib/email/unsubscribe";
import { resetEnvCache } from "@/lib/env";
import { makeUser, wipe } from "./helpers/api";

beforeEach(wipe);
afterAll(async () => { delete process.env.EMAIL_FOOTER_TEXT; resetEnvCache(); await wipe(); await prisma.$disconnect(); });

async function queued(name = "a", email = "ana@acme.example") {
  const a = await makeUser(name);
  const lead = await prisma.lead.create({ data: { userId: a.user.id, email, status: "APPROVED" } });
  const campaign = await prisma.campaign.create({ data: { userId: a.user.id, name: "C", status: "RUNNING", windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7], intervalSeconds: 1, timezone: "UTC" } });
  const recipient = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, status: "QUEUED", approvedAt: new Date(), generatedSubject: "s", generatedBody: "b" } });
  const job = await prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: recipient.id, idempotencyKey: `${recipient.id}:0`, toEmail: email, subject: "Hi", body: "Hello there, stored.", scheduledAt: new Date(Date.now() - 1000) } });
  return { a, lead, campaign, recipient, job };
}
const post = (token: string) => oneClick(new Request("http://localhost:3000/api/unsubscribe/x", { method: "POST" }), { params: Promise.resolve({ token }) });

describe("unsubscribe tokens", () => {
  it("round-trips and normalizes the address", () => {
    const t = createUnsubscribeToken("user-1", " Ana@Acme.Example ");
    expect(verifyUnsubscribeToken(t)).toEqual({ userId: "user-1", email: "ana@acme.example" });
  });
  it("rejects tampered, truncated and foreign tokens", () => {
    const t = createUnsubscribeToken("user-1", "a@x.com");
    const [payload, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ u: "user-1", e: "victim@x.com" })).toString("base64url");
    expect(verifyUnsubscribeToken(`${forged}.${sig}`)).toBeNull();
    expect(verifyUnsubscribeToken(`${payload}.${sig!.slice(0, -2)}AA`)).toBeNull();
    expect(verifyUnsubscribeToken(`${payload}.${sig}.extra`)).toBeNull();
    expect(verifyUnsubscribeToken(payload!)).toBeNull();
    expect(verifyUnsubscribeToken("")).toBeNull();
    expect(verifyUnsubscribeToken("a.b")).toBeNull();
  });
});

describe("unsubscribing", () => {
  it("suppresses permanently, cancels queued mail and marks every matching contact", async () => {
    const { a, lead, recipient, job } = await queued();
    const other = await prisma.lead.create({ data: { userId: a.user.id, email: "ana@acme.example", status: "CONTACTED" } });
    const r = await unsubscribeEmail(a.user.id, "ANA@acme.example");
    expect(r).toMatchObject({ alreadySuppressed: false, cancelledJobs: 1, contacts: 2 });
    expect(await prisma.suppression.findUniqueOrThrow({ where: { userId_email: { userId: a.user.id, email: "ana@acme.example" } } })).toMatchObject({ reason: "UNSUBSCRIBED", source: "unsubscribe-link" });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("UNSUBSCRIBED");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: other.id } })).status).toBe("UNSUBSCRIBED");
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("CANCELLED");
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: recipient.id } })).status).toBe("UNSUBSCRIBED");
    expect(await prisma.emailEvent.count({ where: { type: "UNSUBSCRIBED" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "contacts.unsubscribed" } })).toBe(1);
  });
  it("is idempotent", async () => {
    const { a } = await queued();
    await unsubscribeEmail(a.user.id, "ana@acme.example");
    expect(await unsubscribeEmail(a.user.id, "ana@acme.example")).toMatchObject({ alreadySuppressed: true, cancelledJobs: 0 });
    expect(await prisma.suppression.count()).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "contacts.unsubscribed" } })).toBe(1);
  });
  it("keeps an existing bounce suppression record and still marks the contact", async () => {
    const { a, lead } = await queued();
    await prisma.suppression.create({ data: { userId: a.user.id, email: "ana@acme.example", reason: "BOUNCED" } });
    await unsubscribeEmail(a.user.id, "ana@acme.example");
    expect((await prisma.suppression.findFirstOrThrow()).reason).toBe("BOUNCED");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("UNSUBSCRIBED");
  });
  it("only affects the sender the link belongs to", async () => {
    const mine = await queued("a");
    const theirs = await queued("b");
    await unsubscribeEmail(mine.a.user.id, "ana@acme.example");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: theirs.lead.id } })).status).toBe("APPROVED");
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: theirs.job.id } })).status).toBe("QUEUED");
    expect(await prisma.suppression.count({ where: { userId: theirs.a.user.id } })).toBe(0);
  });
  it("marks already-sent recipients so reports and follow-ups stop", async () => {
    const { a, recipient } = await queued();
    await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "SENT" } });
    await unsubscribeEmail(a.user.id, "ana@acme.example");
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: recipient.id } })).status).toBe("UNSUBSCRIBED");
  });
});

describe("public endpoints", () => {
  it("one-click POST unsubscribes with a valid token and rejects bad ones", async () => {
    const { a, lead } = await queued();
    expect((await post("garbage")).status).toBe(400);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("APPROVED");
    const res = await post(createUnsubscribeToken(a.user.id, "ana@acme.example"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ unsubscribed: true });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("UNSUBSCRIBED");
  });
  it("opening the page (GET) never unsubscribes anyone", async () => {
    const { a, lead } = await queued();
    const token = createUnsubscribeToken(a.user.id, "ana@acme.example");
    await UnsubscribePage({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) });
    await UnsubscribePage({ params: Promise.resolve({ token: "bad" }), searchParams: Promise.resolve({}) });
    expect(await prisma.suppression.count()).toBe(0);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("APPROVED");
  });
});

describe("footer and headers at send time", () => {
  it("appends a working unsubscribe link and one-click headers without changing the stored text", async () => {
    const { a, job } = await queued();
    const p = createMockProvider({ senderEmail: "me@x.com" });
    await sendEmailJob(job.id, { provider: p });
    const sent = p.sent[0]!;
    expect(sent.bodyText).toMatch(/^Hello there, stored\.\n\n--\nIf you do not want to receive emails from me, unsubscribe here: http:\/\/localhost:3000\/unsubscribe\/[\w.-]+$/);
    const url = /unsubscribe here: (\S+)/.exec(sent.bodyText)![1]!;
    expect(verifyUnsubscribeToken(url.split("/").pop()!)).toEqual({ userId: a.user.id, email: "ana@acme.example" });
    expect(sent.extraHeaders).toEqual({ "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } })).body).toBe("Hello there, stored.");
  });
  it("includes the configured business footer", () => {
    process.env.EMAIL_FOOTER_TEXT = "Acme Ltd, 1 Main Street, Pune"; resetEnvCache();
    try { expect(emailFooter("u", "a@x.com").text).toContain("Acme Ltd, 1 Main Street, Pune\nIf you do not want"); }
    finally { delete process.env.EMAIL_FOOTER_TEXT; resetEnvCache(); }
  });
  it("never sends to someone who unsubscribed after the email was queued", async () => {
    const { a, recipient, job } = await queued();
    await unsubscribeEmail(a.user.id, "ana@acme.example");
    await prisma.emailJob.update({ where: { id: job.id }, data: { status: "QUEUED" } }); // even if the cancellation were lost
    await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { status: "QUEUED", approvedAt: new Date() } });
    const p = createMockProvider({ senderEmail: "me@x.com" });
    expect((await sendEmailJob(job.id, { provider: p })).outcome).toBe("cancelled");
    expect(p.calls()).toBe(0);
  });
});
