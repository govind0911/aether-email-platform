import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/database/prisma";
import { getRefreshToken, listConnections, saveGoogleConnection } from "@/lib/database/connections";
import { getOverviewStats } from "@/lib/database/stats";
import { updateTimezone, upsertGoogleUser } from "@/lib/database/users";
import { writeAudit } from "@/lib/database/audit";

async function reset() {
  if (!process.env.DATABASE_URL?.endsWith("_test")) throw new Error("Refusing to wipe a non-test database");
  await prisma.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
}

const mkUser = (n: string) => upsertGoogleUser({ sub: `sub-${n}`, email: `${n}@example.com`, name: n });

beforeEach(reset);
afterAll(async () => {
  await reset();
  await prisma.$disconnect();
});

describe("users", () => {
  it("upserts by Google subject without duplicating", async () => {
    const a = await mkUser("a");
    const again = await upsertGoogleUser({ sub: "sub-a", email: "a@example.com", name: "Renamed" });
    expect(again.id).toBe(a.id);
    expect(again.name).toBe("Renamed");
    expect(await prisma.user.count()).toBe(1);
    expect(a.timezone).toBe("Asia/Kolkata");
  });

  it("validates timezones and only updates the given user", async () => {
    const a = await mkUser("a");
    const b = await mkUser("b");
    await expect(updateTimezone(a.id, "Mars/Olympus")).rejects.toThrow(/Unknown timezone/);
    await updateTimezone(a.id, "Europe/Berlin");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.id } })).timezone).toBe("Europe/Berlin");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: b.id } })).timezone).toBe("Asia/Kolkata");
  });
});

describe("google connections", () => {
  it("stores the refresh token encrypted and decrypts it for the owner only", async () => {
    const a = await mkUser("a");
    const b = await mkUser("b");
    const conn = await saveGoogleConnection({ userId: a.id, googleAccountId: "g1", email: "a@example.com", scopes: ["openid"], refreshToken: "1//plain-refresh" });

    const raw = await prisma.googleConnection.findUniqueOrThrow({ where: { id: conn.id } });
    expect(raw.encryptedRefreshToken).not.toContain("plain-refresh");
    expect(await getRefreshToken(a.id, conn.id)).toBe("1//plain-refresh");
    expect(await getRefreshToken(b.id, conn.id)).toBeNull();
    expect(Object.keys((await listConnections(a.id))[0]!)).not.toContain("encryptedRefreshToken");
    expect(await listConnections(b.id)).toHaveLength(0);
  });

  it("merges scopes across incremental grants and keeps one row per account", async () => {
    const a = await mkUser("a");
    await saveGoogleConnection({ userId: a.id, googleAccountId: "g1", email: "a@example.com", scopes: ["openid", "email"], refreshToken: "t1" });
    const second = await saveGoogleConnection({ userId: a.id, googleAccountId: "g1", email: "a@example.com", scopes: ["email", "sheets"], refreshToken: "t2" });
    expect(second.scopes.sort()).toEqual(["email", "openid", "sheets"]);
    expect(await prisma.googleConnection.count()).toBe(1);
    expect(await getRefreshToken(a.id, second.id)).toBe("t2");
  });

  it("refuses ciphertext copied onto another account row", async () => {
    const a = await mkUser("a");
    const c1 = await saveGoogleConnection({ userId: a.id, googleAccountId: "g1", email: "x@example.com", scopes: [], refreshToken: "t1" });
    const c2 = await saveGoogleConnection({ userId: a.id, googleAccountId: "g2", email: "y@example.com", scopes: [], refreshToken: "t2" });
    const stolen = await prisma.googleConnection.findUniqueOrThrow({ where: { id: c1.id } });
    await prisma.googleConnection.update({ where: { id: c2.id }, data: { encryptedRefreshToken: stolen.encryptedRefreshToken } });
    await expect(getRefreshToken(a.id, c2.id)).rejects.toThrow(/Could not decrypt/);
  });
});

describe("integrity constraints", () => {
  async function seedCampaign(userId: string) {
    const lead = await prisma.lead.create({ data: { userId, email: "lead@example.com" } });
    const campaign = await prisma.campaign.create({ data: { userId, name: "C" } });
    const recipient = await prisma.campaignRecipient.create({ data: { userId, campaignId: campaign.id, leadId: lead.id } });
    return { lead, campaign, recipient };
  }
  const job = (userId: string, campaignId: string, recipientId: string, over: Record<string, unknown> = {}) =>
    prisma.emailJob.create({ data: { userId, campaignId, recipientId, idempotencyKey: `${recipientId}:0`, toEmail: "lead@example.com", subject: "s", body: "b", scheduledAt: new Date(), ...over } });

  it("blocks duplicate leads within one source", async () => {
    const a = await mkUser("a");
    const conn = await saveGoogleConnection({ userId: a.id, googleAccountId: "g", email: "a@example.com", scopes: [], refreshToken: "t" });
    const src = await prisma.sheetSource.create({ data: { userId: a.id, connectionId: conn.id, spreadsheetId: "s", spreadsheetName: "S", worksheetTitle: "W" } });
    await prisma.lead.create({ data: { userId: a.id, sourceId: src.id, email: "x@example.com" } });
    await expect(prisma.lead.create({ data: { userId: a.id, sourceId: src.id, email: "x@example.com" } })).rejects.toThrow();
  });

  it("blocks a second send record for the same recipient and step", async () => {
    const a = await mkUser("a");
    const { campaign, recipient } = await seedCampaign(a.id);
    await job(a.id, campaign.id, recipient.id);
    await expect(job(a.id, campaign.id, recipient.id, { idempotencyKey: "different-key" })).rejects.toThrow();
    await expect(job(a.id, campaign.id, recipient.id, { step: 1 })).rejects.toThrow(); // same idempotency key reused
    await expect(job(a.id, campaign.id, recipient.id, { step: 1, idempotencyKey: `${recipient.id}:1` })).resolves.toBeTruthy();
  });

  it("keeps one suppression row per user and email", async () => {
    const a = await mkUser("a");
    await prisma.suppression.create({ data: { userId: a.id, email: "x@example.com", reason: "UNSUBSCRIBED" } });
    await expect(prisma.suppression.create({ data: { userId: a.id, email: "x@example.com", reason: "MANUAL" } })).rejects.toThrow();
  });

  it("cascades deletes from the user and preserves leads when a source goes away", async () => {
    const a = await mkUser("a");
    const conn = await saveGoogleConnection({ userId: a.id, googleAccountId: "g", email: "a@example.com", scopes: [], refreshToken: "t" });
    const src = await prisma.sheetSource.create({ data: { userId: a.id, connectionId: conn.id, spreadsheetId: "s", spreadsheetName: "S", worksheetTitle: "W" } });
    await prisma.lead.create({ data: { userId: a.id, sourceId: src.id, email: "x@example.com" } });
    await prisma.sheetSource.delete({ where: { id: src.id } });
    expect((await prisma.lead.findFirstOrThrow()).sourceId).toBeNull();

    await prisma.user.delete({ where: { id: a.id } });
    expect(await prisma.lead.count()).toBe(0);
    expect(await prisma.googleConnection.count()).toBe(0);
  });
});

describe("overview stats", () => {
  it("counts only the requesting user's data", async () => {
    const a = await mkUser("a");
    const b = await mkUser("b");
    await prisma.lead.createMany({ data: [
      { userId: a.id, email: "1@x.com", status: "APPROVED" },
      { userId: a.id, email: "2@x.com" },
      { userId: a.id, email: "3@x.com", removedFromSourceAt: new Date() },
      { userId: b.id, email: "4@x.com", status: "APPROVED" },
    ] });
    const campaign = await prisma.campaign.create({ data: { userId: a.id, name: "C", status: "RUNNING" } });
    const lead = await prisma.lead.findFirstOrThrow({ where: { userId: a.id, email: "1@x.com" } });
    const rec = await prisma.campaignRecipient.create({ data: { userId: a.id, campaignId: campaign.id, leadId: lead.id } });
    await prisma.emailJob.create({ data: { userId: a.id, campaignId: campaign.id, recipientId: rec.id, idempotencyKey: "k", toEmail: "1@x.com", subject: "s", body: "b", scheduledAt: new Date(), status: "SENT" } });
    await prisma.suppression.create({ data: { userId: a.id, email: "u@x.com", reason: "UNSUBSCRIBED" } });

    const sa = await getOverviewStats(a.id);
    expect(sa).toMatchObject({ totalContacts: 2, approvedContacts: 1, emailsSent: 1, emailsQueued: 0, unsubscribes: 1, campaigns: { total: 1, running: 1 } });
    const sb = await getOverviewStats(b.id);
    expect(sb).toMatchObject({ totalContacts: 1, approvedContacts: 1, emailsSent: 0, unsubscribes: 0, campaigns: { total: 0, running: 0 } });
  });
});

describe("audit log", () => {
  it("records actions and never throws on bad input", async () => {
    const a = await mkUser("a");
    await writeAudit({ userId: a.id, action: "test.action", metadata: { ok: true } });
    expect(await prisma.auditLog.count({ where: { action: "test.action" } })).toBe(1);
    await expect(writeAudit({ userId: "not-a-uuid", action: "bad" })).resolves.toBeUndefined();
  });
});
