import { z } from "zod";

export const FIELDS = ["NAME", "EMAIL", "COMPANY", "WEBSITE", "CONTENT_TYPE", "INDUSTRY", "SOCIAL_URL", "NOTES", "CUSTOM", "IGNORE"] as const;

export const mappingSchema = z.object({
  columnHeader: z.string().trim().min(1).max(200),
  columnIndex: z.number().int().min(0).max(800),
  field: z.enum(FIELDS),
  customKey: z.string().trim().max(80).nullish(),
});

const spreadsheetId = z.string().regex(/^[a-zA-Z0-9_-]{20,}$/, "Invalid spreadsheet ID");
const worksheetTitle = z.string().min(1).max(200);
const headerRow = z.number().int().min(1).max(50).default(1);

export const inspectSchema = z.object({ connectionId: z.uuid(), spreadsheet: z.string().min(1).max(500) });
export const previewSchema = z.object({ connectionId: z.uuid(), spreadsheetId, worksheetTitle, headerRow });
export const createSourceSchema = z.object({
  connectionId: z.uuid(),
  spreadsheetId,
  worksheetTitle,
  headerRow,
  syncIntervalMinutes: z.number().int().min(1).max(1440).default(5),
  mappings: z.array(mappingSchema).min(1).max(800),
});
export const updateSourceSchema = z.object({
  isActive: z.boolean().optional(),
  syncIntervalMinutes: z.number().int().min(1).max(1440).optional(),
  mappings: z.array(mappingSchema).min(1).max(800).optional(),
});
