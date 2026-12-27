import { createHash } from "node:crypto";
import type { ColumnMapping } from "@/lib/sheets/columns";

export type ParsedRow = {
  rowNumber: number;
  email: string;
  emailValid: boolean;
  name: string | null;
  company: string | null;
  website: string | null;
  contentType: string | null;
  industry: string | null;
  socialUrl: string | null;
  notes: string | null;
  category: string | null;
  customFields: Record<string, string>;
  rowHash: string;
};

export type ParseResult = {
  rows: ParsedRow[];
  skipped: { rowNumber: number; reason: string }[];
  duplicates: { rowNumber: number; email: string }[];
  /** Mapped columns that no longer exist in the sheet. The sync must stop and ask for re-mapping. */
  missingHeaders: string[];
  /** Sheet columns that have no mapping yet (reported, never imported). */
  unmappedHeaders: string[];
};

const MAX_CELL = 2000;
const EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]{2,}$/;

export function isValidEmail(email: string): boolean {
  return email.length <= 254 && EMAIL_RE.test(email) && !email.includes("..");
}

/**
 * Turns the free-text content type (or industry) into the category used to pick a template.
 * All-lowercase or all-uppercase values are title-cased; mixed-case values are kept as typed.
 */
export function normalizeCategory(value: string | null | undefined): string | null {
  const v = (value ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!v) return null;
  const isUniform = v === v.toLowerCase() || v === v.toUpperCase();
  return isUniform ? v.toLowerCase().replace(/(^|[\s/&-])([a-z])/g, (_, sep: string, ch: string) => sep + ch.toUpperCase()) : v;
}

const clip = (s: string) => (s.length > MAX_CELL ? s.slice(0, MAX_CELL).trim() : s);

function hashRow(fields: Omit<ParsedRow, "rowNumber" | "email" | "emailValid" | "rowHash">): string {
  const custom = Object.fromEntries(Object.entries(fields.customFields).sort(([a], [b]) => a.localeCompare(b)));
  const payload = JSON.stringify([fields.name, fields.company, fields.website, fields.contentType, fields.industry, fields.socialUrl, fields.notes, custom]);
  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Parses sheet rows according to the saved mappings.
 * `firstDataRow` is the 1-based sheet row number of rows[0], used for reporting.
 * Row position is deliberately excluded from the hash so inserting a row above does not mark everything modified.
 */
export function parseRows(args: { headers: string[]; rows: string[][]; mappings: ColumnMapping[]; firstDataRow: number }): ParseResult {
  const { headers, rows, mappings, firstDataRow } = args;
  const indexByHeader = new Map<string, number>();
  headers.forEach((h, i) => {
    const key = (h ?? "").trim();
    if (key && !indexByHeader.has(key)) indexByHeader.set(key, i);
  });

  const active = mappings.filter((m) => m.field !== "IGNORE");
  const missingHeaders = active.filter((m) => !indexByHeader.has(m.columnHeader)).map((m) => m.columnHeader);
  const mapped = new Set(mappings.map((m) => m.columnHeader));
  const unmappedHeaders = [...indexByHeader.keys()].filter((h) => !mapped.has(h));
  const result: ParseResult = { rows: [], skipped: [], duplicates: [], missingHeaders, unmappedHeaders };
  if (missingHeaders.length > 0) return result;

  const cell = (row: string[], header: string) => clip(String(row[indexByHeader.get(header)!] ?? "").trim());
  const seen = new Set<string>();

  rows.forEach((row, i) => {
    const rowNumber = firstDataRow + i;
    if (!row || row.every((c) => String(c ?? "").trim() === "")) return;

    const values: Record<string, string | null> = {};
    const customFields: Record<string, string> = {};
    let rawEmail = "";
    for (const m of active) {
      const v = cell(row, m.columnHeader);
      if (m.field === "EMAIL") rawEmail = v.toLowerCase();
      else if (m.field === "CUSTOM") { if (v) customFields[(m.customKey ?? m.columnHeader).trim()] = v; }
      else values[m.field] = v || null;
    }

    if (!rawEmail) {
      result.skipped.push({ rowNumber, reason: "Missing email" });
      return;
    }
    if (seen.has(rawEmail)) {
      result.duplicates.push({ rowNumber, email: rawEmail });
      return;
    }
    seen.add(rawEmail);

    const fields = {
      name: values.NAME ?? null,
      company: values.COMPANY ?? null,
      website: values.WEBSITE ?? null,
      contentType: values.CONTENT_TYPE ?? null,
      industry: values.INDUSTRY ?? null,
      socialUrl: values.SOCIAL_URL ?? null,
      notes: values.NOTES ?? null,
      category: normalizeCategory(values.CONTENT_TYPE ?? values.INDUSTRY ?? null),
      customFields,
    };
    result.rows.push({ rowNumber, email: rawEmail, emailValid: isValidEmail(rawEmail), ...fields, rowHash: hashRow(fields) });
  });
  return result;
}
