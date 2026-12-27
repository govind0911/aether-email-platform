import { describe, expect, it } from "vitest";
import { detectMappings, parseSpreadsheetId, validateMappings } from "@/lib/sheets/columns";
import { isValidEmail, normalizeCategory, parseRows } from "@/lib/sheets/parse";
import { planSync, type ExistingLead } from "@/lib/sheets/plan";
import { HEADERS } from "./helpers/fake-sheets";

describe("parseSpreadsheetId", () => {
  const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
  it("accepts URLs and bare IDs", () => {
    expect(parseSpreadsheetId(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`)).toBe(id);
    expect(parseSpreadsheetId(`  ${id} `)).toBe(id);
  });
  it("rejects other hosts and junk", () => {
    expect(parseSpreadsheetId(`https://evil.example/spreadsheets/d/${id}`)).toBeNull();
    expect(parseSpreadsheetId("short")).toBeNull();
    expect(parseSpreadsheetId("")).toBeNull();
  });
});

describe("column detection", () => {
  it("maps known headers and keeps the rest as custom fields", () => {
    const m = detectMappings(HEADERS);
    const by = Object.fromEntries(m.map((x) => [x.columnHeader, x.field]));
    expect(by).toEqual({ Name: "NAME", Email: "EMAIL", Company: "COMPANY", "Content Type": "CONTENT_TYPE", Instagram: "SOCIAL_URL", Budget: "CUSTOM" });
    expect(m.find((x) => x.columnHeader === "Budget")?.customKey).toBe("Budget");
    expect(validateMappings(m)).toEqual([]);
  });
  it("uses each standard field once and skips blank or repeated headers", () => {
    const m = detectMappings(["Email", "Contact Email", "", "Email", "Company Name"]);
    expect(m.map((x) => [x.columnHeader, x.field])).toEqual([["Email", "EMAIL"], ["Contact Email", "CUSTOM"], ["Company Name", "COMPANY"]]);
  });
  it("falls back to fuzzy email matching", () => {
    expect(detectMappings(["Primary Email (work)"])[0]?.field).toBe("EMAIL");
  });
  it("validates mappings", () => {
    expect(validateMappings([{ columnHeader: "A", columnIndex: 0, field: "NAME" }])).toContain("Map one column to Email. It identifies each contact.");
    const twice = validateMappings([{ columnHeader: "A", columnIndex: 0, field: "EMAIL" }, { columnHeader: "B", columnIndex: 1, field: "EMAIL" }]);
    expect(twice.join(" ")).toMatch(/More than one column/);
    expect(validateMappings([{ columnHeader: "A", columnIndex: 0, field: "EMAIL" }, { columnHeader: "B", columnIndex: 1, field: "CUSTOM", customKey: " " }]).join(" ")).toMatch(/needs a field name/);
  });
});

describe("category mapping", () => {
  it("normalizes case and whitespace", () => {
    expect(normalizeCategory("  fashion ")).toBe("Fashion");
    expect(normalizeCategory("TRAVEL   VLOG")).toBe("Travel Vlog");
    expect(normalizeCategory("iOS Apps")).toBe("iOS Apps");
    expect(normalizeCategory("   ")).toBeNull();
    expect(normalizeCategory(null)).toBeNull();
  });
  it("prefers content type, then industry", () => {
    const mappings = detectMappings(["Email", "Content Type", "Industry"]);
    const r = parseRows({ headers: ["Email", "Content Type", "Industry"], mappings, firstDataRow: 2, rows: [["a@x.com", "fitness", "Health"], ["b@x.com", "", "retail"]] });
    expect(r.rows.map((x) => x.category)).toEqual(["Fitness", "Retail"]);
  });
});

describe("row parsing", () => {
  const mappings = detectMappings(HEADERS);
  const parse = (rows: string[][], headers = HEADERS) => parseRows({ headers, rows, mappings, firstDataRow: 2 });

  it("parses fields, lowercases email and keeps custom columns", () => {
    const r = parse([[" Ana ", " ANA@Example.com ", "Acme", "fashion", "@ana", "5k"]]);
    expect(r.rows[0]).toMatchObject({ rowNumber: 2, email: "ana@example.com", emailValid: true, name: "Ana", company: "Acme", category: "Fashion", socialUrl: "@ana", customFields: { Budget: "5k" } });
  });
  it("skips blank rows silently, reports missing emails, flags invalid ones, ignores duplicates", () => {
    const r = parse([["", "", "", "", "", ""], ["No Email", "", "Co", "", "", ""], ["Bad", "not-an-email", "", "", "", ""], ["A", "a@x.com", "", "", "", ""], ["A2", "A@X.com", "", "", "", ""]]);
    expect(r.skipped).toEqual([{ rowNumber: 3, reason: "Missing email" }]);
    expect(r.rows.map((x) => [x.email, x.emailValid])).toEqual([["not-an-email", false], ["a@x.com", true]]);
    expect(r.duplicates).toEqual([{ rowNumber: 6, email: "a@x.com" }]);
  });
  it("tolerates short rows and reordered columns", () => {
    const reordered = ["Email", "Name"];
    const r = parseRows({ headers: reordered, rows: [["z@x.com"]], mappings: detectMappings(reordered), firstDataRow: 2 });
    expect(r.rows[0]).toMatchObject({ email: "z@x.com", name: null });
  });
  it("reports mapped columns that vanished and unmapped new columns", () => {
    expect(parse([["A", "a@x.com"]], ["Name", "Email"]).missingHeaders).toEqual(["Company", "Content Type", "Instagram", "Budget"]);
    expect(parse([], [...HEADERS, "Phone"]).unmappedHeaders).toEqual(["Phone"]);
  });
  it("hash ignores row position but reacts to content", () => {
    const a = parse([["A", "a@x.com", "Co", "", "", ""]]).rows[0]!;
    const moved = parseRows({ headers: HEADERS, rows: [["A", "a@x.com", "Co", "", "", ""]], mappings, firstDataRow: 40 }).rows[0]!;
    const edited = parse([["A", "a@x.com", "Other", "", "", ""]]).rows[0]!;
    expect(moved.rowHash).toBe(a.rowHash);
    expect(edited.rowHash).not.toBe(a.rowHash);
  });
  it("validates email format", () => {
    expect(isValidEmail("a@b.co")).toBe(true);
    for (const bad of ["a@b", "a b@c.com", "a@@b.com", "a..b@c.com", "@b.com"]) expect(isValidEmail(bad)).toBe(false);
  });
});

describe("sync planning", () => {
  const mappings = detectMappings(HEADERS);
  const row = (email: string, company = "Co", rowNumber = 2) =>
    parseRows({ headers: HEADERS, rows: [["N", email, company, "", "", ""]], mappings, firstDataRow: rowNumber }).rows[0]!;
  const lead = (r: ReturnType<typeof row>, over: Partial<ExistingLead> = {}): ExistingLead => ({ id: `id-${r.email}`, email: r.email, rowHash: r.rowHash, rowNumber: r.rowNumber, removedFromSourceAt: null, ...over });

  it("detects new, modified, removed, unchanged and moved contacts", () => {
    const same = row("same@x.com"), old = row("edit@x.com", "Old"), gone = row("gone@x.com"), moved = row("moved@x.com", "Co", 5);
    const plan = planSync(
      [lead(same), lead(old), lead(gone), lead(moved, { rowNumber: 9 })],
      [same, row("edit@x.com", "New"), row("new@x.com"), moved],
    );
    expect(plan.create.map((r) => r.email)).toEqual(["new@x.com"]);
    expect(plan.update.map((u) => [u.id, u.restored])).toEqual([["id-edit@x.com", false]]);
    expect(plan.remove).toEqual(["id-gone@x.com"]);
    expect(plan.unchanged).toBe(2);
    expect(plan.rowMoves).toEqual([{ id: "id-moved@x.com", rowNumber: 5 }]);
  });
  it("restores contacts that return and does not re-remove ones already removed", () => {
    const back = row("back@x.com"), gone = row("gone@x.com");
    const plan = planSync([lead(back, { removedFromSourceAt: new Date() }), lead(gone, { removedFromSourceAt: new Date() })], [back]);
    expect(plan.update).toEqual([{ id: "id-back@x.com", row: back, restored: true }]);
    expect(plan.remove).toEqual([]);
  });
  it("never removes anything after a partial read", () => {
    const a = row("a@x.com");
    expect(planSync([lead(a), lead(row("b@x.com"))], [a], { truncated: true }).remove).toEqual([]);
  });
});
