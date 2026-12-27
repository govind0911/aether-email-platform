import { z } from "zod";
import { ApiError } from "@/lib/api";
import { prisma } from "@/lib/database/prisma";
import { SheetsError, type SheetsApi } from "@/lib/google/sheets";
import { SCOPES } from "@/lib/google/oauth";
import { validateMappings, type ColumnMapping } from "@/lib/sheets/columns";
import type { createSourceSchema } from "@/lib/validation/sheets";

const uuid = z.uuid();

/** Translates Google errors into safe, specific API errors. */
export function toApiError(err: unknown): unknown {
  if (!(err instanceof SheetsError)) return err;
  const status = { AUTH: 409, NOT_FOUND: 404, FORBIDDEN: 403, RATE_LIMIT: 429, OTHER: 502 }[err.code];
  return new ApiError(status, err.message);
}

/** An active connection owned by the user that was granted Sheets access. Null otherwise. */
export async function getSheetsConnection(userId: string, connectionId: string) {
  const c = await prisma.googleConnection.findFirst({ where: { id: connectionId, userId, status: "ACTIVE" }, select: { id: true, email: true, scopes: true } });
  return c && SCOPES.sheets.every((s) => c.scopes.includes(s)) ? c : null;
}

export async function listSheetsConnections(userId: string) {
  const rows = await prisma.googleConnection.findMany({ where: { userId }, select: { id: true, email: true, scopes: true, status: true, lastError: true }, orderBy: { createdAt: "asc" } });
  return rows.filter((c) => SCOPES.sheets.every((s) => c.scopes.includes(s)));
}

export async function getOwnedSource(userId: string, id: string) {
  if (!uuid.safeParse(id).success) return null;
  return prisma.sheetSource.findFirst({ where: { id, userId } });
}

export async function requireOwnedSource(userId: string, id: string) {
  const s = await getOwnedSource(userId, id);
  if (!s) throw new ApiError(404, "Spreadsheet source not found");
  return s;
}

export async function listSources(userId: string) {
  const sources = await prisma.sheetSource.findMany({ where: { userId }, include: { connection: { select: { email: true, status: true } } }, orderBy: { createdAt: "asc" } });
  const counts = await prisma.lead.groupBy({ by: ["sourceId"], where: { userId, removedFromSourceAt: null, sourceId: { in: sources.map((s) => s.id) } }, _count: { _all: true } });
  return sources.map((s) => ({ ...s, contactCount: counts.find((c) => c.sourceId === s.id)?._count._all ?? 0 }));
}

function assertMappings(mappings: ColumnMapping[]) {
  const problems = validateMappings(mappings);
  if (problems.length) throw new ApiError(400, problems.join(" "));
}

const mappingRows = (mappings: ColumnMapping[]) =>
  mappings.map((m) => ({ columnHeader: m.columnHeader, columnIndex: m.columnIndex, field: m.field, customKey: m.field === "CUSTOM" ? (m.customKey ?? m.columnHeader).trim() : null }));

/** Verifies the worksheet really exists in Google before saving, so the stored title is trustworthy. */
export async function createSource(userId: string, input: z.infer<typeof createSourceSchema>, api: SheetsApi) {
  assertMappings(input.mappings);
  const conn = await getSheetsConnection(userId, input.connectionId);
  if (!conn) throw new ApiError(404, "Google Sheets connection not found");
  const sheet = await api.getSpreadsheet(input.spreadsheetId);
  const ws = sheet.worksheets.find((w) => w.title === input.worksheetTitle);
  if (!ws) throw new ApiError(400, `Worksheet "${input.worksheetTitle}" does not exist in this spreadsheet.`);
  const dup = await prisma.sheetSource.findFirst({ where: { userId, spreadsheetId: input.spreadsheetId, worksheetTitle: ws.title }, select: { id: true } });
  if (dup) throw new ApiError(409, "This worksheet is already connected.");

  return prisma.sheetSource.create({
    data: {
      userId, connectionId: conn.id, spreadsheetId: input.spreadsheetId, spreadsheetName: sheet.title, worksheetTitle: ws.title,
      worksheetId: ws.sheetId, headerRow: input.headerRow, syncIntervalMinutes: input.syncIntervalMinutes,
      mappings: { create: mappingRows(input.mappings) },
    },
  });
}

export async function updateSource(userId: string, id: string, patch: { isActive?: boolean; syncIntervalMinutes?: number; mappings?: ColumnMapping[] }) {
  const source = await requireOwnedSource(userId, id);
  if (patch.mappings) assertMappings(patch.mappings);
  return prisma.$transaction(async (tx) => {
    if (patch.mappings) {
      await tx.sheetColumnMapping.deleteMany({ where: { sourceId: source.id } });
      await tx.sheetColumnMapping.createMany({ data: mappingRows(patch.mappings).map((m) => ({ ...m, sourceId: source.id })) });
    }
    return tx.sheetSource.update({ where: { id: source.id }, data: { isActive: patch.isActive, syncIntervalMinutes: patch.syncIntervalMinutes } });
  });
}

/** Contacts are kept: Lead.sourceId becomes null and history stays intact. */
export async function deleteSource(userId: string, id: string) {
  const source = await requireOwnedSource(userId, id);
  await prisma.sheetSource.delete({ where: { id: source.id } });
  return source;
}
