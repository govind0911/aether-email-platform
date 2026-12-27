import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/database/prisma";
import { saveGoogleConnection } from "@/lib/database/connections";
import { upsertGoogleUser } from "@/lib/database/users";
import { SheetsError, type SheetsApi } from "@/lib/google/sheets";
import { detectMappings } from "@/lib/sheets/columns";
import { STALE_LOCK_MS, readWorksheet, runSync } from "@/lib/sheets/run-sync";
import { HEADERS, SHEET_ID, fakeSheets } from "./helpers/fake-sheets";

beforeEach(async () => {
  if (!process.env.DATABASE_URL?.endsWith("_test")) throw new Error("Refusing to wipe a non-test database");
  await prisma.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
});
afterAll(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
  await prisma.$disconnect();
});

async function setup(name = "a", rows: string[][] = []) {
  const user = await upsertGoogleUser({ sub: `sub-${name}`, email: `${name}@example.com` });
  const conn = await saveGoogleConnection({ userId: user.id, googleAccountId: `g-${name}`, email: `${name}@example.com`, scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"], refreshToken: "rt" });
  const source = await prisma.sheetSource.create({
    data: {
      userId: user.id, connectionId: conn.id, spreadsheetId: SHEET_ID, spreadsheetName: "Clients", worksheetTitle: "Main",
      mappings: { create: detectMappings(HEADERS).map((m) => ({ columnHeader: m.columnHeader, columnIndex: m.columnIndex, field: m.field, customKey: m.customKey ?? null })) },
    },
  });
  const sheet = fakeSheets({ Main: [HEADERS, ...rows] });
  return { user, conn, source, sheet };
}
const leads = (sourceId: string) => prisma.lead.findMany({ where: { sourceId }, orderBy: { email: "asc" } });

describe("initial import", () => {
  it("imports contacts as PENDING with categories and custom fields, and sends nothing", async () => {
    const { source, sheet } = await setup("a", [
      ["Ana", "ana@x.com", "Acme", "fashion", "@ana", "5k"],
      ["Bo", "bo@x.com", "Beta", "Fitness", "", ""],
      ["Bad", "nope", "", "", "", ""],
      ["", "", "", "", "", ""],
      ["NoMail", "", "Co", "", "", ""],
      ["Dup", "ANA@x.com", "", "", "", ""],
    ]);
    const res = await runSync(source.id, { api: sheet.api });
    expect(res.status).toBe("ok");
    if (res.status !== "ok") return;
    expect(res.stats).toMatchObject({ created: 3, invalidEmails: 1, unchanged: 0, removed: 0, skippedRows: [{ rowNumber: 6, reason: "Missing email" }], duplicateRows: [{ rowNumber: 7, email: "ana@x.com" }] });

    const rows = await leads(source.id);
    expect(rows.map((l) => [l.email, l.status, l.category])).toEqual([["ana@x.com", "PENDING", "Fashion"], ["bo@x.com", "PENDING", "Fitness"], ["nope", "INVALID", null]]);
    expect(rows[0]).toMatchObject({ name: "Ana", company: "Acme", customFields: { Budget: "5k" }, rowNumber: 2 });

    expect(await prisma.emailJob.count()).toBe(0);
    expect(await prisma.emailEvent.count()).toBe(0);
    expect(await prisma.campaignRecipient.count()).toBe(0);

    const fresh = await prisma.sheetSource.findUniqueOrThrow({ where: { id: source.id } });
    expect(fresh).toMatchObject({ syncStatus: "OK", lastSyncError: null });
    expect(fresh.lastSyncedAt).not.toBeNull();
  });
});

describe("incremental sync", () => {
  it("is idempotent: repeated syncs never create duplicates", async () => {
    const { source, sheet } = await setup("a", [["Ana", "ana@x.com", "Acme", "", "", ""]]);
    await runSync(source.id, { api: sheet.api });
    for (let i = 0; i < 3; i++) {
      const r = await runSync(source.id, { api: sheet.api });
      expect(r.status === "ok" && r.stats).toMatchObject({ created: 0, updated: 0, removed: 0, unchanged: 1 });
    }
    expect(await prisma.lead.count()).toBe(1);
  });

  it("detects new, modified and removed rows, and preserves history", async () => {
    const { source, sheet, user } = await setup("a", [["Ana", "ana@x.com", "Acme", "", "", ""], ["Bo", "bo@x.com", "Beta", "", "", ""]]);
    await runSync(source.id, { api: sheet.api });

    // link Bo to a campaign so we can prove history survives removal
    const bo = await prisma.lead.findFirstOrThrow({ where: { email: "bo@x.com" } });
    const campaign = await prisma.campaign.create({ data: { userId: user.id, name: "C" } });
    await prisma.campaignRecipient.create({ data: { userId: user.id, campaignId: campaign.id, leadId: bo.id } });

    sheet.grid.Main = [HEADERS, ["Ana", "ana@x.com", "Acme Inc", "", "", ""], ["Cy", "cy@x.com", "Gamma", "Travel", "", ""]];
    const res = await runSync(source.id, { api: sheet.api });
    expect(res.status === "ok" && res.stats).toMatchObject({ created: 1, updated: 1, removed: 1, unchanged: 0 });

    const all = await leads(source.id);
    expect(all.map((l) => [l.email, l.company, l.removedFromSourceAt !== null])).toEqual([["ana@x.com", "Acme Inc", false], ["bo@x.com", "Beta", true], ["cy@x.com", "Gamma", false]]);
    expect(await prisma.campaignRecipient.count()).toBe(1);

    // Bo returns: restored, not duplicated
    sheet.grid.Main!.push(["Bo", "bo@x.com", "Beta", "", "", ""]);
    const back = await runSync(source.id, { api: sheet.api });
    expect(back.status === "ok" && back.stats).toMatchObject({ created: 0, restored: 1 });
    expect((await prisma.lead.findFirstOrThrow({ where: { email: "bo@x.com" } })).removedFromSourceAt).toBeNull();
    expect(await prisma.lead.count()).toBe(3);
  });

  it("updates row numbers in bulk when rows move, without counting them as modified", async () => {
    const { source, sheet } = await setup("a", [["Ana", "ana@x.com", "", "", "", ""], ["Bo", "bo@x.com", "", "", "", ""]]);
    await runSync(source.id, { api: sheet.api });
    sheet.grid.Main!.splice(1, 0, ["New", "new@x.com", "", "", "", ""]);
    const res = await runSync(source.id, { api: sheet.api });
    expect(res.status === "ok" && res.stats).toMatchObject({ created: 1, updated: 0, unchanged: 2 });
    expect((await prisma.lead.findFirstOrThrow({ where: { email: "bo@x.com" } })).rowNumber).toBe(4);
  });

  it("never overwrites the user's decisions (status, excluded)", async () => {
    const { source, sheet } = await setup("a", [["Ana", "ana@x.com", "Acme", "", "", ""]]);
    await runSync(source.id, { api: sheet.api });
    await prisma.lead.updateMany({ where: { sourceId: source.id }, data: { status: "APPROVED", excluded: true } });
    sheet.grid.Main![1]![2] = "Changed";
    await runSync(source.id, { api: sheet.api });
    expect(await prisma.lead.findFirstOrThrow()).toMatchObject({ company: "Changed", status: "APPROVED", excluded: true });
  });

  it("enrolls previously suppressed addresses as UNSUBSCRIBED or SUPPRESSED, never PENDING", async () => {
    const { source, sheet, user } = await setup("a", [["U", "unsub@x.com", "", "", "", ""], ["B", "bounce@x.com", "", "", "", ""], ["OK", "ok@x.com", "", "", "", ""]]);
    await prisma.suppression.createMany({ data: [{ userId: user.id, email: "unsub@x.com", reason: "UNSUBSCRIBED" }, { userId: user.id, email: "bounce@x.com", reason: "BOUNCED" }] });
    await runSync(source.id, { api: sheet.api });
    expect((await leads(source.id)).map((l) => [l.email, l.status])).toEqual([["bounce@x.com", "SUPPRESSED"], ["ok@x.com", "PENDING"], ["unsub@x.com", "UNSUBSCRIBED"]]);
  });
});

describe("safety", () => {
  it("fails without changing anything when a mapped column disappears", async () => {
    const { source, sheet } = await setup("a", [["Ana", "ana@x.com", "Acme", "", "", ""]]);
    await runSync(source.id, { api: sheet.api });
    sheet.grid.Main = [["Name", "Email"], ["Ana", "ana@x.com"]];
    const res = await runSync(source.id, { api: sheet.api });
    expect(res.status).toBe("error");
    expect(res.status === "error" && res.error).toMatch(/Mapped column\(s\) not found.*Company/);
    expect((await prisma.lead.findFirstOrThrow()).removedFromSourceAt).toBeNull();
    expect(await prisma.sheetSource.findUniqueOrThrow({ where: { id: source.id } })).toMatchObject({ syncStatus: "ERROR" });
  });

  it("marks the connection as errored when Google access was revoked", async () => {
    const { source, conn } = await setup("a");
    const revoked: SheetsApi = { getSpreadsheet: async () => { throw new SheetsError("AUTH", "revoked"); }, getValues: async () => { throw new SheetsError("AUTH", "Google access was revoked or expired. Reconnect Google Sheets."); } };
    const res = await runSync(source.id, { api: revoked });
    expect(res.status).toBe("error");
    expect(await prisma.googleConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: "ERROR" });
    expect(await prisma.auditLog.count({ where: { action: "sheets.sync_failed" } })).toBe(1);
  });

  it("records other API failures on the source and keeps existing contacts", async () => {
    const { source, sheet } = await setup("a", [["Ana", "ana@x.com", "", "", "", ""]]);
    await runSync(source.id, { api: sheet.api });
    const broken: SheetsApi = { getSpreadsheet: sheet.api.getSpreadsheet, getValues: async () => { throw new SheetsError("RATE_LIMIT", "rate limited"); } };
    expect((await runSync(source.id, { api: broken })).status).toBe("error");
    expect(await prisma.lead.count({ where: { removedFromSourceAt: null } })).toBe(1);
  });

  it("fails clearly on a sheet without headers", async () => {
    const { source } = await setup("a");
    const empty = fakeSheets({ Main: [] });
    const res = await runSync(source.id, { api: empty.api });
    expect(res.status === "error" && res.error).toMatch(/no column headers/);
  });

  it("skips when a sync is already running, and reclaims stale locks", async () => {
    const { source, sheet } = await setup("a", [["Ana", "ana@x.com", "", "", "", ""]]);
    await prisma.sheetSource.update({ where: { id: source.id }, data: { syncStatus: "SYNCING" } });
    expect(await runSync(source.id, { api: sheet.api })).toMatchObject({ status: "skipped" });
    expect(await prisma.lead.count()).toBe(0);

    await prisma.$executeRaw`UPDATE "SheetSource" SET "updatedAt" = ${new Date(Date.now() - STALE_LOCK_MS - 1000)} WHERE id = ${source.id}::uuid`;
    expect((await runSync(source.id, { api: sheet.api })).status).toBe("ok");
  });

  it("concurrent syncs never duplicate contacts", async () => {
    const { source, sheet } = await setup("a", [["Ana", "ana@x.com", "", "", "", ""], ["Bo", "bo@x.com", "", "", "", ""]]);
    const results = await Promise.all([1, 2, 3, 4].map(() => runSync(source.id, { api: sheet.api })));
    expect(results.filter((r) => r.status === "ok").length).toBeGreaterThanOrEqual(1);
    expect(await prisma.lead.count()).toBe(2);
  });

  it("reports an unknown source", async () => {
    expect(await runSync("00000000-0000-4000-8000-000000000000")).toEqual({ status: "error", error: "Source not found." });
  });

  it("flags a read that hits the safety cap as truncated", async () => {
    const { MAX_ROWS } = await import("@/lib/sheets/run-sync");
    const rows = Array.from({ length: MAX_ROWS + 1 }, (_, i) => [`N${i}`, `n${i}@x.com`, "", "", "", ""]);
    const r = await readWorksheet(fakeSheets({ Main: [HEADERS, ...rows] }).api, SHEET_ID, "Main", 1);
    expect(r.truncated).toBe(true);
    expect(r.rows.length).toBeGreaterThanOrEqual(MAX_ROWS);
  });
});

describe("chunked reading and isolation", () => {
  it("reads sheets larger than one chunk completely", async () => {
    const rows = Array.from({ length: 5001 }, (_, i) => [`N${i}`, `n${i}@x.com`, "", "", "", ""]);
    const { api, calls } = fakeSheets({ Main: [HEADERS, ...rows] });
    const r = await readWorksheet(api, SHEET_ID, "Main", 1);
    expect(r.rows).toHaveLength(5001);
    expect(r.truncated).toBe(false);
    expect(calls).toEqual(["Main!1:1", "Main!2:5001", "Main!5002:10001"]);
  });

  it("keeps two users' contacts separate even for the same email", async () => {
    const a = await setup("a", [["Ana", "shared@x.com", "A Co", "", "", ""]]);
    const b = await setup("b", [["Ana", "shared@x.com", "B Co", "", "", ""]]);
    await runSync(a.source.id, { api: a.sheet.api });
    await runSync(b.source.id, { api: b.sheet.api });
    expect((await prisma.lead.findMany({ where: { userId: a.user.id } })).map((l) => l.company)).toEqual(["A Co"]);
    expect((await prisma.lead.findMany({ where: { userId: b.user.id } })).map((l) => l.company)).toEqual(["B Co"]);
  });
});
