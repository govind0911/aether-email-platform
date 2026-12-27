import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ session: undefined as string | undefined, api: undefined as unknown, failWith: undefined as unknown }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "aether_session" && h.session ? { value: h.session } : undefined) }) }));
vi.mock("@/lib/google/sheets", async (orig) => ({
  ...(await orig<typeof import("@/lib/google/sheets")>()),
  createSheetsApi: vi.fn(async () => {
    if (h.failWith) throw h.failWith;
    return h.api;
  }),
}));

import { POST as create } from "@/app/api/sheets/sources/route";
import { DELETE, PATCH } from "@/app/api/sheets/sources/[id]/route";
import { POST as syncNow } from "@/app/api/sheets/sources/[id]/sync/route";
import { POST as inspect } from "@/app/api/sheets/inspect/route";
import { POST as preview } from "@/app/api/sheets/preview/route";
import { createSessionToken } from "@/lib/auth/session";
import { saveGoogleConnection } from "@/lib/database/connections";
import { prisma } from "@/lib/database/prisma";
import { upsertGoogleUser } from "@/lib/database/users";
import { SheetsError } from "@/lib/google/sheets";
import { detectMappings } from "@/lib/sheets/columns";
import { resetRateLimitMemory } from "@/lib/security/rate-limit";
import { HEADERS, SHEET_ID, fakeSheets } from "./helpers/fake-sheets";

const SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const ORIGIN = "http://localhost:3000";

beforeEach(async () => {
  if (!process.env.DATABASE_URL?.endsWith("_test")) throw new Error("Refusing to wipe a non-test database");
  await prisma.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
  resetRateLimitMemory();
  h.session = undefined;
  h.failWith = undefined;
  h.api = fakeSheets({ Main: [HEADERS, ["Ana", "ana@x.com", "Acme", "fashion", "", ""], ["Bo", "bo@x.com", "Beta", "", "", ""]] }).api;
});
afterAll(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
  await prisma.$disconnect();
});

async function actor(name: string, scopes = [SCOPE]) {
  const user = await upsertGoogleUser({ sub: `s-${name}`, email: `${name}@example.com` });
  const conn = await saveGoogleConnection({ userId: user.id, googleAccountId: `g-${name}`, email: `${name}@example.com`, scopes, refreshToken: "rt" });
  return { user, conn, token: await createSessionToken(user.id) };
}
const as = (a: { token: string }) => { h.session = a.token; };
const call = (handler: (r: Request, c?: any) => Promise<Response>, body: unknown, opts: { id?: string; method?: string; origin?: string | null } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  return handler(new Request("http://localhost:3000/api/x", { method: opts.method ?? "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) }), { params: Promise.resolve({ id: opts.id ?? "" }) });
};
const mappings = () => detectMappings(HEADERS);
const createBody = (connectionId: string, over: Record<string, unknown> = {}) => ({ connectionId, spreadsheetId: SHEET_ID, worksheetTitle: "Main", headerRow: 1, syncIntervalMinutes: 5, mappings: mappings(), ...over });
async function makeSource(a: Awaited<ReturnType<typeof actor>>) {
  as(a);
  const res = await call(create, createBody(a.conn.id));
  return (await res.json()).sourceId as string;
}

describe("authentication and CSRF", () => {
  it("rejects every route without a session", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    const results = await Promise.all([
      call(inspect, {}), call(preview, {}), call(create, {}),
      call(PATCH, {}, { id, method: "PATCH" }), call(DELETE, undefined, { id, method: "DELETE" }), call(syncNow, undefined, { id }),
    ]);
    expect(results.map((r) => r.status)).toEqual([401, 401, 401, 401, 401, 401]);
  });
  it("rejects cross-origin and origin-less mutations", async () => {
    const a = await actor("a");
    as(a);
    expect((await call(create, createBody(a.conn.id), { origin: "https://evil.example" })).status).toBe(403);
    expect((await call(create, createBody(a.conn.id), { origin: null })).status).toBe(403);
    expect(await prisma.sheetSource.count()).toBe(0);
  });
});

describe("inspect and preview", () => {
  it("returns worksheets for a URL or ID and suggested mappings for a worksheet", async () => {
    const a = await actor("a");
    as(a);
    const res = await call(inspect, { connectionId: a.conn.id, spreadsheet: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit` });
    expect(await res.json()).toMatchObject({ spreadsheetId: SHEET_ID, title: "Clients", worksheets: [{ title: "Main" }] });
    const p = await (await call(preview, { connectionId: a.conn.id, spreadsheetId: SHEET_ID, worksheetTitle: "Main" })).json();
    expect(p.headers).toEqual(HEADERS);
    expect(p.sampleRows).toHaveLength(2);
    expect(p.suggestedMappings.find((m: { field: string }) => m.field === "EMAIL").columnHeader).toBe("Email");
  });
  it("validates input and hides other users' connections", async () => {
    const a = await actor("a");
    const b = await actor("b");
    const noScope = await actor("c", ["openid"]);
    as(a);
    expect((await call(inspect, { connectionId: "nope", spreadsheet: "x" })).status).toBe(400);
    expect((await call(inspect, { connectionId: a.conn.id, spreadsheet: "https://evil.example/x" })).status).toBe(400);
    expect((await call(inspect, { connectionId: b.conn.id, spreadsheet: SHEET_ID })).status).toBe(404);
    expect((await call(preview, { connectionId: b.conn.id, spreadsheetId: SHEET_ID, worksheetTitle: "Main" })).status).toBe(404);
    as(noScope);
    expect((await call(inspect, { connectionId: noScope.conn.id, spreadsheet: SHEET_ID })).status).toBe(404);
  });
  it("maps Google errors to readable responses", async () => {
    const a = await actor("a");
    as(a);
    h.failWith = new SheetsError("NOT_FOUND", "Spreadsheet or worksheet not found");
    const res = await call(inspect, { connectionId: a.conn.id, spreadsheet: SHEET_ID });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/not found/);
    h.failWith = new SheetsError("AUTH", "revoked");
    expect((await call(inspect, { connectionId: a.conn.id, spreadsheet: SHEET_ID })).status).toBe(409);
  });
});

describe("creating a source", () => {
  it("saves the source and mappings, then imports contacts without sending anything", async () => {
    const a = await actor("a");
    as(a);
    const res = await call(create, createBody(a.conn.id));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.sync).toMatchObject({ status: "ok", stats: { created: 2 } });
    expect(await prisma.sheetColumnMapping.count({ where: { sourceId: body.sourceId } })).toBe(HEADERS.length);
    expect(await prisma.lead.count({ where: { userId: a.user.id, status: "PENDING" } })).toBe(2);
    expect(await prisma.emailJob.count()).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "sheets.source_created" } })).toBe(1);
  });
  it("blocks duplicates, unknown worksheets, bad mappings and foreign connections", async () => {
    const a = await actor("a");
    const b = await actor("b");
    as(a);
    expect((await call(create, createBody(a.conn.id))).status).toBe(201);
    expect((await call(create, createBody(a.conn.id))).status).toBe(409);
    expect((await call(create, createBody(a.conn.id, { worksheetTitle: "Nope" }))).status).toBe(400);
    const noEmail = mappings().map((m) => (m.field === "EMAIL" ? { ...m, field: "IGNORE" } : m));
    const bad = await call(create, createBody(a.conn.id, { worksheetTitle: "Main", mappings: noEmail }));
    expect(bad.status).toBe(400);
    expect((await call(create, createBody(b.conn.id))).status).toBe(404);
    expect(await prisma.sheetSource.count()).toBe(1);
  });
  it("rejects a mapping set without an email column before touching Google", async () => {
    const a = await actor("a");
    as(a);
    const res = await call(create, createBody(a.conn.id, { worksheetTitle: "Main", mappings: mappings().filter((m) => m.field !== "EMAIL") }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Email/);
  });
  it("keeps the source in ERROR when the first import fails", async () => {
    const a = await actor("a");
    as(a);
    const failing = { getSpreadsheet: (h.api as { getSpreadsheet: () => unknown }).getSpreadsheet, getValues: async () => { throw new SheetsError("RATE_LIMIT", "rate limited"); } };
    h.api = failing;
    const res = await call(create, createBody(a.conn.id));
    expect(res.status).toBe(201);
    expect((await res.json()).sync).toMatchObject({ status: "error" });
    expect(await prisma.sheetSource.findFirstOrThrow()).toMatchObject({ syncStatus: "ERROR" });
  });
});

describe("managing sources (user isolation)", () => {
  it("lets only the owner update, sync and delete; contacts survive deletion", async () => {
    const a = await actor("a");
    const b = await actor("b");
    const id = await makeSource(a);

    as(b);
    expect((await call(PATCH, { isActive: false }, { id, method: "PATCH" })).status).toBe(404);
    expect((await call(syncNow, undefined, { id })).status).toBe(404);
    expect((await call(DELETE, undefined, { id, method: "DELETE" })).status).toBe(404);
    expect(await prisma.sheetSource.count()).toBe(1);

    as(a);
    expect((await (await call(PATCH, { isActive: false, syncIntervalMinutes: 15 }, { id, method: "PATCH" })).json())).toMatchObject({ isActive: false, syncIntervalMinutes: 15 });
    expect((await (await call(syncNow, undefined, { id })).json()).status).toBe("ok");
    expect((await call(DELETE, undefined, { id, method: "DELETE" })).status).toBe(200);
    expect(await prisma.sheetSource.count()).toBe(0);
    expect(await prisma.lead.count({ where: { userId: a.user.id, sourceId: null } })).toBe(2);
  });
  it("validates ids, intervals and replacement mappings", async () => {
    const a = await actor("a");
    const id = await makeSource(a);
    expect((await call(PATCH, { isActive: false }, { id: "not-a-uuid", method: "PATCH" })).status).toBe(404);
    expect((await call(PATCH, { syncIntervalMinutes: 0 }, { id, method: "PATCH" })).status).toBe(400);
    expect((await call(PATCH, { mappings: mappings().filter((m) => m.field !== "EMAIL") }, { id, method: "PATCH" })).status).toBe(400);
    expect(await prisma.sheetColumnMapping.count({ where: { sourceId: id } })).toBe(HEADERS.length);
    const remap = mappings().map((m) => (m.columnHeader === "Budget" ? { ...m, field: "IGNORE" } : m));
    expect((await call(PATCH, { mappings: remap }, { id, method: "PATCH" })).status).toBe(200);
    expect((await prisma.sheetColumnMapping.findFirstOrThrow({ where: { sourceId: id, columnHeader: "Budget" } })).field).toBe("IGNORE");
  });
});
