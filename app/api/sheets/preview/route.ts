import { ApiError, json, withUser } from "@/lib/api";
import { getSheetsConnection, toApiError } from "@/lib/database/sources";
import { createSheetsApi } from "@/lib/google/sheets";
import { detectMappings } from "@/lib/sheets/columns";
import { previewSchema } from "@/lib/validation/sheets";

export const POST = withUser(async ({ user, req }) => {
  const body = previewSchema.parse(await req.json().catch(() => ({})));
  if (!(await getSheetsConnection(user.id, body.connectionId))) throw new ApiError(404, "Google Sheets connection not found");
  try {
    const api = await createSheetsApi({ userId: user.id, connectionId: body.connectionId });
    const values = await api.getValues(body.spreadsheetId, body.worksheetTitle, body.headerRow, body.headerRow + 5);
    const headers = values[0] ?? [];
    if (headers.every((h) => !String(h ?? "").trim())) throw new ApiError(400, `Row ${body.headerRow} has no column headers.`);
    const clip = (c: string) => (c.length > 80 ? `${c.slice(0, 80)}…` : c);
    return json({ headers, sampleRows: values.slice(1).map((r) => r.map(clip)), suggestedMappings: detectMappings(headers) });
  } catch (err) {
    throw toApiError(err);
  }
}, { limit: 30 });
