import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ chat: vi.fn() }));
vi.mock("next/headers", async () => (await import("./helpers/api")).nextHeadersMock);
vi.mock("@/lib/ai/provider", () => ({ getChat: () => h.chat }));

import { POST as approval } from "@/app/api/ai/recipients/[id]/approval/route";
import { POST as generate } from "@/app/api/ai/recipients/[id]/generate/route";
import { PATCH as edit } from "@/app/api/ai/recipients/[id]/route";
import { POST as aiPreview } from "@/app/api/ai/preview/route";
import { AiError } from "@/lib/ai/ollama";
import { prisma } from "@/lib/database/prisma";
import { as, call, makeUser, signOut, wipe } from "./helpers/api";

beforeEach(async () => { await wipe(); h.chat.mockReset(); });
afterAll(async () => { await wipe(); await prisma.$disconnect(); });

const TEMPLATE = {
  name: "Intro", category: "Fashion", subject: "Partnership with {{company|your brand}}",
  body: "Hi {{firstName|there}}, we help {{category}} creators grow their audience with a simple 30-day plan. Book a call at https://cal.example/book or reply here.\nThanks,\nSam",
};
const GOOD = { subject: "Partnership with Acme", body: "Hi Ana, we help Fashion creators like the team at Acme grow their audience with a simple 30-day plan. Book a call at https://cal.example/book or reply here.\nThanks,\nSam", personalizationSummary: "Used Acme.", missingInformation: [] };
const reply = (d: object = {}) => JSON.stringify({ ...GOOD, ...d });

async function world(over: { lead?: object; template?: object; recipient?: object; name?: string } = {}) {
  const a = await makeUser(over.name ?? "a");
  const template = await prisma.template.create({ data: { userId: a.user.id, ...TEMPLATE, ...over.template } });
  const lead = await prisma.lead.create({ data: { userId: a.user.id, email: "ana@acme.example", name: "Ana Lopez", company: "Acme", category: "Fashion", website: "https://acme.example", ...over.lead } });
  const campaign = await prisma.campaign.create({ data: { userId: a.user.id, name: "C" } });
  const recipient = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, templateId: template.id, ...over.recipient } });
  as(a);
  return { a, template, lead, campaign, recipient };
}
const row = (id: string) => prisma.campaignRecipient.findUniqueOrThrow({ where: { id } });
const gen = (id: string, body: object = {}) => call(generate, body, { id });
const events = (id: string) => prisma.emailEvent.findMany({ where: { recipientId: id }, orderBy: { occurredAt: "asc" } }).then((e) => e.map((x) => x.type));

describe("generation is saved and never repeated by retries", () => {
  it("stores the email, summary and warnings, and records an event", async () => {
    const { recipient } = await world();
    h.chat.mockResolvedValue(reply({ missingInformation: ["audience size"] }));
    const res = await gen(recipient.id);
    expect(await res.json()).toMatchObject({ reused: false, status: "GENERATED", generatedSubject: "Partnership with Acme", personalizationSummary: "Used Acme.", warnings: ["Missing information: audience size"] });
    expect(await row(recipient.id)).toMatchObject({ status: "GENERATED", editedByUser: false, category: "Fashion" });
    expect(await events(recipient.id)).toEqual(["GENERATED"]);
  });
  it("returns the stored email on repeat calls without asking the model again, even after approval", async () => {
    const { recipient } = await world();
    h.chat.mockResolvedValue(reply());
    await gen(recipient.id);
    await call(approval, { decision: "approve" }, { id: recipient.id });
    for (let i = 0; i < 3; i++) expect(await (await gen(recipient.id)).json()).toMatchObject({ reused: true, status: "APPROVED" });
    expect(h.chat).toHaveBeenCalledTimes(1);
    expect((await row(recipient.id)).approvedAt).not.toBeNull();
  });
  it("regenerates only on request, and that resets approval", async () => {
    const { recipient } = await world();
    h.chat.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply({ subject: "A fresh subject for Acme" }));
    await gen(recipient.id);
    await call(approval, { decision: "approve" }, { id: recipient.id });
    const res = await gen(recipient.id, { force: true });
    expect(await res.json()).toMatchObject({ reused: false, status: "GENERATED", generatedSubject: "A fresh subject for Acme" });
    expect((await row(recipient.id)).approvedAt).toBeNull();
    expect(h.chat).toHaveBeenCalledTimes(2);
  });
  it("marks the recipient GENERATION_FAILED when the output keeps getting rejected, and allows a later retry", async () => {
    const { recipient } = await world();
    h.chat.mockResolvedValue(reply({ body: GOOD.body + " Visit https://evil.example/pay" }));
    const res = await gen(recipient.id);
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/evil.example/);
    expect(await row(recipient.id)).toMatchObject({ status: "GENERATION_FAILED", generatedSubject: null });
    expect(await events(recipient.id)).toEqual(["GENERATION_FAILED"]);
    expect((await call(approval, { decision: "approve" }, { id: recipient.id })).status).toBe(409);

    h.chat.mockReset().mockResolvedValue(reply());
    expect(await (await gen(recipient.id)).json()).toMatchObject({ reused: false, status: "GENERATED" });
  });
  it("does not change anything when Ollama is unavailable", async () => {
    const { recipient } = await world();
    h.chat.mockRejectedValue(new AiError("UNREACHABLE", "Cannot reach Ollama at http://localhost:11434. Start it with \"ollama serve\"."));
    const res = await gen(recipient.id);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/ollama serve/);
    expect(await row(recipient.id)).toMatchObject({ status: "SELECTED", generatedSubject: null });
    expect(await events(recipient.id)).toEqual([]);
  });
});

describe("eligibility", () => {
  it("never generates for excluded, unsubscribed, invalid or suppressed contacts", async () => {
    for (const lead of [{ excluded: true }, { status: "UNSUBSCRIBED" }, { status: "INVALID" }]) {
      await wipe();
      const { recipient } = await world({ lead });
      expect((await gen(recipient.id)).status).toBe(409);
    }
    await wipe();
    const { recipient, a } = await world();
    await prisma.suppression.create({ data: { userId: a.user.id, email: "ana@acme.example", reason: "BOUNCED" } });
    const res = await gen(recipient.id);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/suppressed/);
    expect(h.chat).not.toHaveBeenCalled();
  });
  it("blocks approval if the contact became suppressed after generation", async () => {
    const { recipient, a } = await world();
    h.chat.mockResolvedValue(reply());
    await gen(recipient.id);
    await prisma.suppression.create({ data: { userId: a.user.id, email: "ana@acme.example", reason: "UNSUBSCRIBED" } });
    expect((await call(approval, { decision: "approve" }, { id: recipient.id })).status).toBe(409);
    expect((await row(recipient.id)).status).toBe("GENERATED");
  });
  it("requires an active template", async () => {
    const { recipient, template } = await world();
    await prisma.template.update({ where: { id: template.id }, data: { isActive: false } });
    expect((await gen(recipient.id)).status).toBe(409);
    await prisma.campaignRecipient.update({ where: { id: recipient.id }, data: { templateId: null } });
    expect((await gen(recipient.id)).status).toBe(400);
  });
  it("freezes emails that are queued or sent", async () => {
    const { recipient } = await world({ recipient: { status: "SENT", generatedSubject: "s", generatedBody: "a body that is long enough" } });
    expect((await gen(recipient.id, { force: true })).status).toBe(409);
    expect((await call(edit, { subject: "x", body: "a new body that is long enough" }, { id: recipient.id, method: "PATCH" })).status).toBe(409);
    expect((await call(approval, { decision: "reject" }, { id: recipient.id })).status).toBe(409);
    expect(h.chat).not.toHaveBeenCalled();
  });
});

describe("manual edit and approval", () => {
  it("edits, requires re-approval, and supports approve and reject", async () => {
    const { recipient } = await world();
    h.chat.mockResolvedValue(reply());
    await gen(recipient.id);
    expect((await call(approval, { decision: "approve" }, { id: recipient.id })).status).toBe(200);
    expect((await row(recipient.id)).status).toBe("APPROVED");

    const e = await call(edit, { subject: "My own subject", body: "Hi Ana, my own hand-written message here." }, { id: recipient.id, method: "PATCH" });
    expect(await e.json()).toMatchObject({ status: "GENERATED", editedByUser: true, generatedSubject: "My own subject" });
    expect((await row(recipient.id)).approvedAt).toBeNull();

    expect((await call(approval, { decision: "reject" }, { id: recipient.id })).status).toBe(200);
    expect((await row(recipient.id)).status).toBe("REJECTED");
    expect((await call(approval, { decision: "approve" }, { id: recipient.id })).status).toBe(200);
    expect(await events(recipient.id)).toEqual(["GENERATED", "APPROVED", "REJECTED", "APPROVED"]);
  });
  it("rejects unsafe manual edits and approval of nothing", async () => {
    const { recipient } = await world();
    expect((await call(approval, { decision: "approve" }, { id: recipient.id })).status).toBe(409);
    for (const bad of [{ subject: "", body: "Hello there, this is long enough." }, { subject: "a\nb", body: "Hello there, this is long enough." }, { subject: "s", body: "Hi {{name}}, this is long enough." }, { subject: "s", body: "short" }]) {
      expect((await call(edit, bad, { id: recipient.id, method: "PATCH" })).status).toBe(400);
    }
    expect((await row(recipient.id)).generatedSubject).toBeNull();
  });
});

describe("authentication and isolation", () => {
  it("requires a session and same-origin requests", async () => {
    const { recipient } = await world();
    expect((await call(generate, {}, { id: recipient.id, origin: "https://evil.example" })).status).toBe(403);
    signOut();
    for (const [h2, b] of [[generate, {}], [approval, { decision: "approve" }], [edit, { subject: "s", body: "a body long enough" }]] as const) {
      expect((await call(h2 as never, b, { id: recipient.id, method: h2 === edit ? "PATCH" : "POST" })).status).toBe(401);
    }
  });
  it("hides other users' recipients", async () => {
    const { recipient } = await world();
    as(await makeUser("intruder"));
    expect((await gen(recipient.id)).status).toBe(404);
    expect((await call(approval, { decision: "approve" }, { id: recipient.id })).status).toBe(404);
    expect((await call(edit, { subject: "s", body: "a body long enough" }, { id: recipient.id, method: "PATCH" })).status).toBe(404);
    expect((await gen("not-a-uuid")).status).toBe(404);
    expect(h.chat).not.toHaveBeenCalled();
  });
});

describe("preview endpoint (nothing is saved)", () => {
  it("returns the validated email and the base text for a contact or the sample", async () => {
    const { template, lead } = await world();
    h.chat.mockResolvedValue(reply());
    const res = await (await call(aiPreview, { templateId: template.id, leadId: lead.id })).json();
    expect(res).toMatchObject({ ok: true, usedSample: false, email: { subject: "Partnership with Acme" }, base: { subject: "Partnership with Acme" } });
    expect(await prisma.campaignRecipient.count({ where: { generatedSubject: { not: null } } })).toBe(0);
    h.chat.mockResolvedValue(reply({ subject: "Partnership with Northwind Studio", body: GOOD.body.replace("Ana", "Alex").replace("Acme", "Northwind Studio") }));
    expect(await (await call(aiPreview, { templateId: template.id })).json()).toMatchObject({ ok: true, usedSample: true });
  });
  it("reports rejected output, missing Ollama and foreign resources", async () => {
    const { template, lead } = await world();
    h.chat.mockResolvedValue(reply({ body: GOOD.body + " I hope this email finds you well." }));
    expect(await (await call(aiPreview, { templateId: template.id, leadId: lead.id })).json()).toMatchObject({ ok: false, attempts: 2 });
    h.chat.mockRejectedValue(new AiError("MODEL_MISSING", "Model is not installed. Run: ollama pull llama3.2:3b"));
    const down = await call(aiPreview, { templateId: template.id });
    expect(down.status).toBe(503);
    as(await makeUser("other"));
    expect((await call(aiPreview, { templateId: template.id })).status).toBe(404);
  });
});
