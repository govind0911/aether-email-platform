import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/database/prisma";
import { writeAudit } from "@/lib/database/audit";
import { createSheetsApi, SheetsError, type SheetsApi } from "@/lib/google/sheets";
import type { ColumnMapping } from "@/lib/sheets/columns";
import { parseRows, type ParsedRow } from "@/lib/sheets/parse";
import { planSync } from "@/lib/sheets/plan";

export const CHUNK_ROWS = 5000;
export const MAX_ROWS = 50000;
/** A source stuck in SYNCING longer than this is assumed to belong to a crashed worker. */
export const STALE_LOCK_MS = 10 * 60 * 1000;

export type SyncStats = {
  created: number;
  updated: number;
  restored: number;
  removed: number;
  unchanged: number;
  invalidEmails: number;
  skippedRows: { rowNumber: number; reason: string }[];
  duplicateRows: { rowNumber: number; email: string }[];
  unmappedHeaders: string[];
  rowsRead: number;
  truncated: boolean;
  durationMs: number;
};

export type SyncResult = { status: "ok"; stats: SyncStats } | { status: "skipped"; reason: string } | { status: "error"; error: string };

const chunks = <T>(items: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

/** Reads the header row and all data rows in chunks. `truncated` means the safety cap was hit. */
export async function readWorksheet(api: SheetsApi, spreadsheetId: string, title: string, headerRow: number) {
  const first = await api.getValues(spreadsheetId, title, headerRow, headerRow);
  const headers = first[0] ?? [];
  const rows: string[][] = [];
  let truncated = false;
  let start = headerRow + 1;
  while (true) {
    if (rows.length >= MAX_ROWS) { truncated = true; break; }
    const end = start + CHUNK_ROWS - 1;
    const block = await api.getValues(spreadsheetId, title, start, end);
    rows.push(...block);
    if (block.length < CHUNK_ROWS) break;
    start = end + 1;
  }
  return { headers, rows, truncated };
}

/**
 * Synchronizes one spreadsheet source into Lead rows. Never touches email sending:
 * new contacts are created PENDING (or INVALID / UNSUBSCRIBED / SUPPRESSED when that is already known)
 * and user decisions (status, excluded) are never overwritten by a sync.
 */
export async function runSync(sourceId: string, deps: { api?: SheetsApi } = {}): Promise<SyncResult> {
  const started = Date.now();
  const now = new Date();

  const locked = await prisma.sheetSource.updateMany({
    where: { id: sourceId, OR: [{ syncStatus: { not: "SYNCING" } }, { updatedAt: { lt: new Date(started - STALE_LOCK_MS) } }] },
    data: { syncStatus: "SYNCING" },
  });
  if (locked.count === 0) {
    const exists = await prisma.sheetSource.count({ where: { id: sourceId } });
    return exists ? { status: "skipped", reason: "A sync is already running for this source." } : { status: "error", error: "Source not found." };
  }

  const source = await prisma.sheetSource.findUniqueOrThrow({ where: { id: sourceId }, include: { mappings: true } });
  try {
    const api = deps.api ?? (await createSheetsApi({ userId: source.userId, connectionId: source.connectionId }));
    const { headers, rows, truncated } = await readWorksheet(api, source.spreadsheetId, source.worksheetTitle, source.headerRow);
    if (headers.every((h) => !String(h ?? "").trim())) throw new Error(`Row ${source.headerRow} of "${source.worksheetTitle}" has no column headers.`);

    const mappings: ColumnMapping[] = source.mappings.map((m) => ({ columnHeader: m.columnHeader, columnIndex: m.columnIndex, field: m.field, customKey: m.customKey }));
    const parsed = parseRows({ headers, rows, mappings, firstDataRow: source.headerRow + 1 });
    if (parsed.missingHeaders.length > 0) {
      throw new Error(`Mapped column(s) not found in the sheet: ${parsed.missingHeaders.join(", ")}. Nothing was changed. Re-map the columns.`);
    }

    const existing = await prisma.lead.findMany({
      where: { sourceId: source.id, userId: source.userId },
      select: { id: true, email: true, rowHash: true, rowNumber: true, removedFromSourceAt: true },
    });
    const plan = planSync(existing, parsed.rows, { truncated });

    const suppressed = new Map<string, "UNSUBSCRIBED" | "SUPPRESSED">();
    for (const part of chunks(plan.create.map((r) => r.email), 5000)) {
      const found = await prisma.suppression.findMany({ where: { userId: source.userId, email: { in: part } }, select: { email: true, reason: true } });
      for (const s of found) suppressed.set(s.email, s.reason === "UNSUBSCRIBED" ? "UNSUBSCRIBED" : "SUPPRESSED");
    }

    const fieldData = (r: ParsedRow) => ({
      name: r.name, company: r.company, website: r.website, contentType: r.contentType, industry: r.industry,
      socialUrl: r.socialUrl, notes: r.notes, category: r.category,
      customFields: r.customFields as Prisma.InputJsonValue, rowHash: r.rowHash, rowNumber: r.rowNumber, lastSyncedAt: now,
    });

    let created = 0;
    await prisma.$transaction(async (tx) => {
      for (const part of chunks(plan.create, 1000)) {
        const res = await tx.lead.createMany({
          skipDuplicates: true,
          data: part.map((r) => ({
            userId: source.userId, sourceId: source.id, email: r.email, ...fieldData(r),
            status: !r.emailValid ? ("INVALID" as const) : (suppressed.get(r.email) ?? ("PENDING" as const)),
          })),
        });
        created += res.count;
      }
      for (const part of chunks(plan.update, 100)) {
        await Promise.all(part.map((u) => tx.lead.update({ where: { id: u.id }, data: { ...fieldData(u.row), removedFromSourceAt: null } })));
      }
      for (const part of chunks(plan.rowMoves, 5000)) {
        await tx.$executeRaw`UPDATE "Lead" AS l SET "rowNumber" = d.rn FROM unnest(${part.map((m) => m.id)}::uuid[], ${part.map((m) => m.rowNumber)}::int[]) AS d(id, rn) WHERE l.id = d.id`;
      }
      for (const part of chunks(plan.remove, 5000)) {
        await tx.lead.updateMany({ where: { id: { in: part }, sourceId: source.id, userId: source.userId }, data: { removedFromSourceAt: now } });
      }
    }, { timeout: 120_000, maxWait: 10_000 });

    const restored = plan.update.filter((u) => u.restored).length;
    const stats: SyncStats = {
      created, updated: plan.update.length - restored, restored, removed: plan.remove.length, unchanged: plan.unchanged,
      invalidEmails: parsed.rows.filter((r) => !r.emailValid).length,
      skippedRows: parsed.skipped.slice(0, 50), duplicateRows: parsed.duplicates.slice(0, 50), unmappedHeaders: parsed.unmappedHeaders,
      rowsRead: rows.length, truncated, durationMs: Date.now() - started,
    };
    await prisma.sheetSource.update({ where: { id: source.id }, data: { syncStatus: "OK", lastSyncedAt: new Date(), lastSyncError: null, lastSyncStats: stats as unknown as Prisma.InputJsonValue } });
    return { status: "ok", stats };
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    await prisma.sheetSource.update({ where: { id: source.id }, data: { syncStatus: "ERROR", lastSyncError: message } });
    if (err instanceof SheetsError && err.code === "AUTH") {
      await prisma.googleConnection.update({ where: { id: source.connectionId }, data: { status: "ERROR", lastError: message } });
    }
    await writeAudit({ userId: source.userId, action: "sheets.sync_failed", entityType: "SheetSource", entityId: source.id, metadata: { error: message } });
    return { status: "error", error: message };
  }
}
