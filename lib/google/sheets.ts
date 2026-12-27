import { google } from "googleapis";
import { getEnv } from "@/lib/env";
import { getRefreshToken } from "@/lib/database/connections";

export type SheetsErrorCode = "AUTH" | "NOT_FOUND" | "FORBIDDEN" | "RATE_LIMIT" | "OTHER";

export class SheetsError extends Error {
  constructor(public code: SheetsErrorCode, message: string) {
    super(message);
  }
}

export type WorksheetInfo = { title: string; sheetId: number };

/** The only Sheets surface the app uses. Tests replace it with an in-memory fake. */
export interface SheetsApi {
  getSpreadsheet(spreadsheetId: string): Promise<{ title: string; worksheets: WorksheetInfo[] }>;
  /** Rows startRow..endRow (1-based, inclusive). Trailing empty rows may be omitted by Google. */
  getValues(spreadsheetId: string, worksheetTitle: string, startRow: number, endRow: number): Promise<string[][]>;
}

export const quoteSheetName = (title: string) => `'${title.replace(/'/g, "''")}'`;

export function mapGoogleError(err: unknown): SheetsError {
  const e = err as { code?: number | string; status?: number; message?: string; response?: { status?: number; data?: { error?: string | { message?: string } } } };
  const status = Number(e.response?.status ?? e.status ?? e.code);
  const text = `${e.message ?? ""} ${typeof e.response?.data?.error === "string" ? e.response.data.error : ""}`;
  if (/invalid_grant|invalid_client|unauthorized_client/i.test(text) || status === 401) {
    return new SheetsError("AUTH", "Google access was revoked or expired. Reconnect Google Sheets.");
  }
  if (status === 404) return new SheetsError("NOT_FOUND", "Spreadsheet or worksheet not found, or it is not shared with the connected Google account.");
  if (status === 403) return new SheetsError("FORBIDDEN", "The connected Google account does not have access to this spreadsheet.");
  if (status === 429) return new SheetsError("RATE_LIMIT", "Google Sheets rate limit reached. The next scheduled sync will retry.");
  return new SheetsError("OTHER", `Google Sheets request failed: ${(e.message ?? "unknown error").slice(0, 200)}`);
}

/** Builds a Sheets client from the user's stored (encrypted) refresh token. Tokens never leave the server. */
export async function createSheetsApi(args: { userId: string; connectionId: string }): Promise<SheetsApi> {
  const refreshToken = await getRefreshToken(args.userId, args.connectionId);
  if (!refreshToken) throw new SheetsError("NOT_FOUND", "Google connection not found.");
  const env = getEnv();
  const auth = new google.auth.OAuth2(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
  auth.setCredentials({ refresh_token: refreshToken });
  const sheets = google.sheets({ version: "v4", auth });

  return {
    async getSpreadsheet(spreadsheetId) {
      try {
        const res = await sheets.spreadsheets.get({ spreadsheetId, fields: "properties.title,sheets.properties(sheetId,title)" });
        return {
          title: res.data.properties?.title ?? "Untitled",
          worksheets: (res.data.sheets ?? []).flatMap((s) => (s.properties?.title ? [{ title: s.properties.title, sheetId: s.properties.sheetId ?? 0 }] : [])),
        };
      } catch (err) {
        throw mapGoogleError(err);
      }
    },
    async getValues(spreadsheetId, worksheetTitle, startRow, endRow) {
      try {
        const res = await sheets.spreadsheets.values.get({
          spreadsheetId,
          range: `${quoteSheetName(worksheetTitle)}!A${startRow}:ZZ${endRow}`,
          majorDimension: "ROWS",
          valueRenderOption: "FORMATTED_VALUE",
        });
        return (res.data.values ?? []).map((row) => row.map((c) => String(c ?? "")));
      } catch (err) {
        throw mapGoogleError(err);
      }
    },
  };
}
