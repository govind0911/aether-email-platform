import type { SheetsApi } from "@/lib/google/sheets";

/** In-memory Sheets. `grid[title]` holds all rows including the header row. Mutate it between syncs. */
export function fakeSheets(grid: Record<string, string[][]>, title = "Clients") {
  const calls: string[] = [];
  const api: SheetsApi = {
    async getSpreadsheet() {
      return { title, worksheets: Object.keys(grid).map((t, i) => ({ title: t, sheetId: i })) };
    },
    async getValues(_id, ws, start, end) {
      calls.push(`${ws}!${start}:${end}`);
      const rows = (grid[ws] ?? []).slice(start - 1, end);
      while (rows.length && rows[rows.length - 1]!.every((c) => c === "")) rows.pop();
      return rows.map((r) => [...r]);
    },
  };
  return { api, grid, calls };
}

export const HEADERS = ["Name", "Email", "Company", "Content Type", "Instagram", "Budget"];
export const SHEET_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
