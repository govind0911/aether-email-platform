import type { MappedField } from "@/generated/prisma/client";

export type ColumnMapping = {
  columnHeader: string;
  columnIndex: number;
  field: MappedField;
  customKey?: string | null;
};

type StandardField = Exclude<MappedField, "CUSTOM" | "IGNORE">;

/** Options shown in the mapping editor, in display order. */
export const FIELD_OPTIONS: { value: MappedField; label: string }[] = [
  { value: "IGNORE", label: "Ignore" },
  { value: "EMAIL", label: "Email" },
  { value: "NAME", label: "Name" },
  { value: "COMPANY", label: "Company" },
  { value: "WEBSITE", label: "Website" },
  { value: "CONTENT_TYPE", label: "Content type" },
  { value: "INDUSTRY", label: "Industry" },
  { value: "SOCIAL_URL", label: "Social media URL" },
  { value: "NOTES", label: "Notes" },
  { value: "CUSTOM", label: "Custom field" },
];

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const SYNONYMS: Record<StandardField, string[]> = {
  EMAIL: ["email", "emailaddress", "mail", "contactemail", "workemail", "businessemail", "eemail"],
  NAME: ["name", "fullname", "contactname", "clientname", "contactperson", "creatorname"],
  COMPANY: ["company", "companyname", "organization", "organisation", "business", "businessname", "brand", "brandname", "agency"],
  WEBSITE: ["website", "websiteurl", "site", "url", "web", "companywebsite", "domain", "link"],
  CONTENT_TYPE: ["contenttype", "contentcategory", "contentniche", "niche", "content", "category", "contentstyle"],
  INDUSTRY: ["industry", "sector", "vertical", "field"],
  SOCIAL_URL: ["social", "socialmedia", "socialurl", "socialmediaurl", "socialmedialink", "instagram", "youtube", "linkedin", "twitter", "tiktok", "handle", "profile", "channel"],
  NOTES: ["notes", "note", "comments", "comment", "remarks", "customnotes", "description"],
};

/**
 * Suggests a mapping for every non-empty header. Each standard field is used at most once
 * (first matching column wins); everything else becomes a custom field. Repeated header text is skipped
 * because mappings are looked up by header name.
 */
export function detectMappings(headers: string[]): ColumnMapping[] {
  const taken = new Set<StandardField>();
  const seenHeaders = new Set<string>();
  const out: ColumnMapping[] = [];
  const candidates: { header: string; index: number; field: StandardField | null }[] = [];

  headers.forEach((raw, index) => {
    const header = (raw ?? "").trim();
    if (!header || seenHeaders.has(header)) return;
    seenHeaders.add(header);
    const n = normalize(header);
    let field: StandardField | null = null;
    for (const key of Object.keys(SYNONYMS) as StandardField[]) {
      if (SYNONYMS[key].includes(n)) { field = key; break; }
    }
    candidates.push({ header, index, field });
  });

  // Fallback for headers like "Primary Email (work)" when no exact email header exists.
  if (!candidates.some((c) => c.field === "EMAIL")) {
    const fuzzy = candidates.find((c) => c.field === null && normalize(c.header).includes("email"));
    if (fuzzy) fuzzy.field = "EMAIL";
  }

  for (const c of candidates) {
    if (c.field && !taken.has(c.field)) {
      taken.add(c.field);
      out.push({ columnHeader: c.header, columnIndex: c.index, field: c.field });
    } else {
      out.push({ columnHeader: c.header, columnIndex: c.index, field: "CUSTOM", customKey: c.header });
    }
  }
  return out;
}

/** Returns human-readable problems. An empty array means the mapping can be saved. */
export function validateMappings(mappings: ColumnMapping[]): string[] {
  const errors: string[] = [];
  const headers = new Set<string>();
  const used = new Map<string, number>();
  const customKeys = new Set<string>();
  for (const m of mappings) {
    if (headers.has(m.columnHeader)) errors.push(`Column "${m.columnHeader}" is mapped more than once.`);
    headers.add(m.columnHeader);
    if (m.field === "IGNORE") continue;
    if (m.field === "CUSTOM") {
      const key = (m.customKey ?? "").trim();
      if (!key) errors.push(`Custom column "${m.columnHeader}" needs a field name.`);
      else if (key.length > 80) errors.push(`Custom field name for "${m.columnHeader}" is longer than 80 characters.`);
      else if (customKeys.has(key)) errors.push(`Custom field name "${key}" is used twice.`);
      customKeys.add(key);
      continue;
    }
    used.set(m.field, (used.get(m.field) ?? 0) + 1);
  }
  for (const [field, count] of used) {
    if (count > 1) errors.push(`More than one column is mapped to ${field.toLowerCase().replace("_", " ")}.`);
  }
  if (!used.has("EMAIL")) errors.push("Map one column to Email. It identifies each contact.");
  return errors;
}

/** Accepts a full Google Sheets URL or a bare spreadsheet ID. Returns null for anything else. */
export function parseSpreadsheetId(input: string): string | null {
  const text = input.trim();
  const fromUrl = text.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})(?:[/?#].*)?$/);
  if (fromUrl) return fromUrl[1] ?? null;
  return /^[a-zA-Z0-9_-]{20,}$/.test(text) ? text : null;
}
