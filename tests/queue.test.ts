import IORedis from "ioredis";
import { Queue } from "bullmq";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/database/prisma";
import { saveGoogleConnection } from "@/lib/database/connections";
import { upsertGoogleUser } from "@/lib/database/users";
import { detectMappings } from "@/lib/sheets/columns";
import { SHEETS_QUEUE, createSheetsWorker, reconcileSheetSchedulers, schedulerId, type SheetSyncJob } from "@/lib/queue/sheets";
import { HEADERS, SHEET_ID, fakeSheets } from "./helpers/fake-sheets";

const PREFIX = `aether-test-${process.pid}`;
let connection: IORedis;
let queue: Queue<SheetSyncJob>;

beforeAll(() => {
  connection = new IORedis(process.env.TEST_REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: null });
  queue = new Queue<SheetSyncJob>(SHEETS_QUEUE, { connection, prefix: PREFIX });
});
beforeEach(async () => {
  if (!process.env.DATABASE_URL?.endsWith("_test")) throw new Error("Refusing to wipe a non-test database");
  await prisma.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
  await queue.obliterate({ force: true });
});
afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  await connection.quit();
  await prisma.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
  await prisma.$disconnect();
});

async function source(name: string, over: { isActive?: boolean; syncIntervalMinutes?: number; connStatus?: "ACTIVE" | "ERROR" } = {}) {
  const user = await upsertGoogleUser({ sub: `s-${name}`, email: `${name}@example.com` });
  const conn = await saveGoogleConnection({ userId: user.id, googleAccountId: `g-${name}`, email: `${name}@example.com`, scopes: ["x"], refreshToken: "rt" });
  if (over.connStatus) await prisma.googleConnection.update({ where: { id: conn.id }, data: { status: over.connStatus } });
  return prisma.sheetSource.create({
    data: {
      userId: user.id, connectionId: conn.id, spreadsheetId: SHEET_ID, spreadsheetName: "Clients", worksheetTitle: "Main",
      isActive: over.isActive ?? true, syncIntervalMinutes: over.syncIntervalMinutes ?? 5,
      mappings: { create: detectMappings(HEADERS).map((m) => ({ columnHeader: m.columnHeader, columnIndex: m.columnIndex, field: m.field, customKey: m.customKey ?? null })) },
    },
  });
}

describe("scheduler reconciliation", () => {
  it("creates a 5-minute scheduler for active sources and nothing for paused or broken ones", async () => {
    const active = await source("a");
    await source("b", { isActive: false });
    await source("c", { connStatus: "ERROR" });
    expect(await reconcileSheetSchedulers(queue)).toEqual({ upserted: 1, removed: 0 });
    const schedulers = await queue.getJobSchedulers(0, -1);
    expect(schedulers).toHaveLength(1);
    expect(schedulers[0]).toMatchObject({ key: schedulerId(active.id), every: 300_000 });
  });
  it("is stable on repeat runs, follows interval changes, and removes schedulers when a source is paused or deleted", async () => {
    const s = await source("a");
    await reconcileSheetSchedulers(queue);
    expect(await reconcileSheetSchedulers(queue)).toEqual({ upserted: 0, removed: 0 });

    await prisma.sheetSource.update({ where: { id: s.id }, data: { syncIntervalMinutes: 15 } });
    expect(await reconcileSheetSchedulers(queue)).toEqual({ upserted: 1, removed: 0 });
    expect((await queue.getJobSchedulers(0, -1))[0]?.every).toBe(900_000);

    await prisma.sheetSource.update({ where: { id: s.id }, data: { isActive: false } });
    expect(await reconcileSheetSchedulers(queue)).toEqual({ upserted: 0, removed: 1 });
    expect(await queue.getJobSchedulers(0, -1)).toHaveLength(0);
  });
});

describe("worker", () => {
  it("processes a sync job end to end: contacts imported, no email jobs created", async () => {
    const s = await source("a");
    const { api } = fakeSheets({ Main: [HEADERS, ["Ana", "ana@x.com", "Acme", "fashion", "", ""], ["Bo", "bo@x.com", "", "", "", ""]] });
    const worker = createSheetsWorker({ connection, prefix: PREFIX, api });
    try {
      const job = await queue.add("sync", { sourceId: s.id });
      const result = await job.waitUntilFinished(new (await import("bullmq")).QueueEvents(SHEETS_QUEUE, { connection: connection.duplicate(), prefix: PREFIX }), 15_000);
      expect(result).toMatchObject({ created: 2 });
    } finally {
      await worker.close();
    }
    expect(await prisma.lead.count({ where: { status: "PENDING" } })).toBe(2);
    expect(await prisma.emailJob.count()).toBe(0);
  });
  it("fails the job (and records the error on the source) when the sync fails", async () => {
    const s = await source("a");
    const { api } = fakeSheets({ Main: [] });
    const worker = createSheetsWorker({ connection, prefix: PREFIX, api });
    try {
      const events = new (await import("bullmq")).QueueEvents(SHEETS_QUEUE, { connection: connection.duplicate(), prefix: PREFIX });
      const job = await queue.add("sync", { sourceId: s.id });
      await expect(job.waitUntilFinished(events, 15_000)).rejects.toThrow(/no column headers/);
    } finally {
      await worker.close();
    }
    expect((await prisma.sheetSource.findUniqueOrThrow({ where: { id: s.id } })).syncStatus).toBe("ERROR");
  });
});
