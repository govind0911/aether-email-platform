import { ApiError, json, withUser } from "@/lib/api";
import { getSheetsConnection, toApiError } from "@/lib/database/sources";
import { createSheetsApi } from "@/lib/google/sheets";
import { parseSpreadsheetId } from "@/lib/sheets/columns";
import { inspectSchema } from "@/lib/validation/sheets";

export const POST = withUser(async ({ user, req }) => {
  const body = inspectSchema.parse(await req.json().catch(() => ({})));
  const spreadsheetId = parseSpreadsheetId(body.spreadsheet);
  if (!spreadsheetId) throw new ApiError(400, "Enter a Google Sheets URL or spreadsheet ID.");
  if (!(await getSheetsConnection(user.id, body.connectionId))) throw new ApiError(404, "Google Sheets connection not found");
  try {
    const api = await createSheetsApi({ userId: user.id, connectionId: body.connectionId });
    return json({ spreadsheetId, ...(await api.getSpreadsheet(spreadsheetId)) });
  } catch (err) {
    throw toApiError(err);
  }
}, { limit: 30 });
