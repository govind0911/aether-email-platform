import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ getToken: vi.fn(), verifyIdToken: vi.fn(), values: vi.fn(), spreadsheet: vi.fn() }));
vi.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: class {
        setCredentials = vi.fn();
        getToken = h.getToken;
        verifyIdToken = h.verifyIdToken;
        generateCodeVerifierAsync = async () => ({ codeVerifier: "verifier-1", codeChallenge: "challenge-1" });
        generateAuthUrl = (o: { scope: string[]; state: string; access_type?: string; prompt?: string }) =>
          `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ scope: o.scope.join(" "), state: o.state, access_type: o.access_type ?? "", prompt: o.prompt ?? "" })}`;
      },
    },
    sheets: () => ({ spreadsheets: { get: h.spreadsheet, values: { get: h.values } } }),
  },
}));

import { GET as callback } from "@/app/api/auth/google/callback/route";
import { GET as connect } from "@/app/api/google/connect/route";
import { SESSION_COOKIE, createSessionToken } from "@/lib/auth/session";
import { getRefreshToken, saveGoogleConnection } from "@/lib/database/connections";
import { prisma } from "@/lib/database/prisma";
import { upsertGoogleUser } from "@/lib/database/users";
import { completeSheetsConnect } from "@/lib/google/connect";
import { OAUTH_STATE_COOKIE, completeLogin, sealFlowState } from "@/lib/google/oauth";
import { SheetsError, createSheetsApi, mapGoogleError, quoteSheetName } from "@/lib/google/sheets";
import { resetRateLimitMemory } from "@/lib/security/rate-limit";

const SHEETS_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const payload = (over: Record<string, unknown> = {}) => ({ getPayload: () => ({ sub: "g-1", email: "Ana@Example.com", email_verified: true, name: "Ana", picture: "p.png", ...over }) });

beforeEach(async () => {
  if (!process.env.DATABASE_URL?.endsWith("_test")) throw new Error("Refusing to wipe a non-test database");
  await prisma.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
  Object.values(h).forEach((m) => m.mockReset());
  resetRateLimitMemory();
});
afterAll(async () => {
  await prisma.$executeRawUnsafe('TRUNCATE "User", "AuditLog" CASCADE');
  await prisma.$disconnect();
});

describe("completeLogin (mocked Google)", () => {
  it("verifies the ID token against our client ID and returns a normalized profile", async () => {
    h.getToken.mockResolvedValue({ tokens: { id_token: "idt" } });
    h.verifyIdToken.mockResolvedValue(payload());
    expect(await completeLogin("code-1", "ver-1")).toEqual({ sub: "g-1", email: "ana@example.com", name: "Ana", picture: "p.png" });
    expect(h.getToken).toHaveBeenCalledWith({ code: "code-1", codeVerifier: "ver-1" });
    expect(h.verifyIdToken).toHaveBeenCalledWith({ idToken: "idt", audience: "test-client-id" });
  });
  it("rejects missing ID token, unverified email and missing fields", async () => {
    h.getToken.mockResolvedValue({ tokens: {} });
    await expect(completeLogin("c", "v")).rejects.toThrow(/ID token/);
    h.getToken.mockResolvedValue({ tokens: { id_token: "x" } });
    h.verifyIdToken.mockResolvedValue(payload({ email_verified: false }));
    await expect(completeLogin("c", "v")).rejects.toThrow(/not verified/);
    h.verifyIdToken.mockResolvedValue(payload({ sub: undefined }));
    await expect(completeLogin("c", "v")).rejects.toThrow(/missing required/);
  });
  it("propagates Google rejecting the code", async () => {
    h.getToken.mockRejectedValue(new Error("invalid_grant"));
    await expect(completeLogin("bad", "v")).rejects.toThrow(/invalid_grant/);
  });
});

async function loginRequest(query: string, flow?: Parameters<typeof sealFlowState>[0] | null, sessionUserId?: string) {
  const cookies: string[] = [];
  if (flow) cookies.push(`${OAUTH_STATE_COOKIE}=${await sealFlowState(flow)}`);
  if (sessionUserId) cookies.push(`${SESSION_COOKIE}=${await createSessionToken(sessionUserId)}`);
  return new Request(`http://localhost:3000/api/auth/google/callback?${query}`, { headers: cookies.length ? { cookie: cookies.join("; ") } : {} });
}
const location = (r: Response) => r.headers.get("location");

describe("login callback (mocked Google)", () => {
  it("creates the user, sets the session cookie and redirects home", async () => {
    h.getToken.mockResolvedValue({ tokens: { id_token: "idt" } });
    h.verifyIdToken.mockResolvedValue(payload());
    const res = await callback(await loginRequest("code=c&state=s1", { state: "s1", verifier: "v", purpose: "login" }));
    expect(location(res)).toBe("http://localhost:3000/");
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE}=`);
    expect((await prisma.user.findUniqueOrThrow({ where: { googleSub: "g-1" } })).email).toBe("ana@example.com");
    expect(await prisma.auditLog.count({ where: { action: "auth.login" } })).toBe(1);
  });
  it("rejects state mismatch, missing cookie and denied consent without creating users", async () => {
    expect(location(await callback(await loginRequest("code=c&state=OTHER", { state: "s1", verifier: "v", purpose: "login" })))).toContain("error=invalid_state");
    expect(location(await callback(await loginRequest("code=c&state=s1", null)))).toContain("error=invalid_state");
    expect(location(await callback(await loginRequest("error=access_denied", { state: "s1", verifier: "v", purpose: "login" })))).toContain("/login?error=access_denied");
    expect(h.getToken).not.toHaveBeenCalled();
    expect(await prisma.user.count()).toBe(0);
  });
  it("reports login_failed and audits when Google verification throws", async () => {
    h.getToken.mockRejectedValue(new Error("boom"));
    const res = await callback(await loginRequest("code=c&state=s1", { state: "s1", verifier: "v", purpose: "login" }));
    expect(location(res)).toContain("error=login_failed");
    expect(res.headers.get("set-cookie") ?? "").not.toContain(`${SESSION_COOKIE}=ey`);
    expect(await prisma.auditLog.count({ where: { action: "auth.login_failed" } })).toBe(1);
  });
});

describe("Sheets connect flow (mocked Google)", () => {
  const user = () => upsertGoogleUser({ sub: "g-1", email: "ana@example.com" });
  const tokens = (over: Record<string, unknown> = {}) => ({ tokens: { refresh_token: "1//refresh", scope: `openid email ${SHEETS_SCOPE}`, id_token: "idt", ...over } });

  it("starts with read-only Sheets scope, offline access, consent and a user-bound state cookie", async () => {
    const u = await user();
    const res = await connect(new Request("http://localhost:3000/api/google/connect?purpose=sheets", { headers: { cookie: `${SESSION_COOKIE}=${await createSessionToken(u.id)}` } }));
    const url = new URL(location(res)!);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("scope")).toBe(`openid email ${SHEETS_SCOPE}`);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("scope")).not.toMatch(/gmail|drive/);
    expect(res.headers.get("set-cookie")).toMatch(/aether_oauth=.*HttpOnly/i);
  });
  it("requires a session and a known purpose", async () => {
    expect(location(await connect(new Request("http://localhost:3000/api/google/connect?purpose=sheets")))).toBe("http://localhost:3000/login");
    const u = await user();
    const cookie = `${SESSION_COOKIE}=${await createSessionToken(u.id)}`;
    expect(location(await connect(new Request("http://localhost:3000/api/google/connect?purpose=bogus", { headers: { cookie } })))).toContain("error=bad_purpose");
  });

  it("saves an encrypted connection and redirects with connected=1", async () => {
    const u = await user();
    h.getToken.mockResolvedValue(tokens());
    h.verifyIdToken.mockResolvedValue(payload());
    const res = await callback(await loginRequest("code=c&state=s1", { state: "s1", verifier: "v", purpose: "sheets", userId: u.id }, u.id));
    expect(location(res)).toBe("http://localhost:3000/sheets?connected=1");
    const conn = await prisma.googleConnection.findFirstOrThrow();
    expect(conn).toMatchObject({ userId: u.id, email: "ana@example.com", status: "ACTIVE" });
    expect(conn.scopes).toContain(SHEETS_SCOPE);
    expect(conn.encryptedRefreshToken).not.toContain("1//refresh");
    expect(await getRefreshToken(u.id, conn.id)).toBe("1//refresh");
  });
  it("rejects a flow started by a different user than the current session", async () => {
    const a = await user();
    const b = await upsertGoogleUser({ sub: "g-2", email: "bob@example.com" });
    const res = await callback(await loginRequest("code=c&state=s1", { state: "s1", verifier: "v", purpose: "sheets", userId: a.id }, b.id));
    expect(location(res)).toContain("/sheets?error=session_mismatch");
    expect(h.getToken).not.toHaveBeenCalled();
    expect(await prisma.googleConnection.count()).toBe(0);
  });
  it("fails clearly when Google returns no refresh token or no Sheets scope", async () => {
    const u = await user();
    const req = async () => callback(await loginRequest("code=c&state=s1", { state: "s1", verifier: "v", purpose: "sheets", userId: u.id }, u.id));
    h.verifyIdToken.mockResolvedValue(payload());
    h.getToken.mockResolvedValue(tokens({ refresh_token: undefined }));
    expect(location(await req())).toContain("/sheets?error=no_refresh_token");
    h.getToken.mockResolvedValue(tokens({ scope: "openid email" }));
    expect(location(await req())).toContain("/sheets?error=missing_scope");
    expect(await prisma.googleConnection.count()).toBe(0);
  });
  it("sends a denied consent back to /sheets", async () => {
    const u = await user();
    const res = await callback(await loginRequest("error=access_denied", { state: "s1", verifier: "v", purpose: "sheets", userId: u.id }, u.id));
    expect(location(res)).toBe("http://localhost:3000/sheets?error=access_denied");
  });
  it("merges Sheets scope into an existing sign-in connection for the same Google account", async () => {
    const u = await user();
    await saveGoogleConnection({ userId: u.id, googleAccountId: "g-1", email: "ana@example.com", scopes: ["openid"], refreshToken: "old" });
    h.getToken.mockResolvedValue(tokens());
    h.verifyIdToken.mockResolvedValue(payload());
    await callback(await loginRequest("code=c&state=s1", { state: "s1", verifier: "v", purpose: "sheets", userId: u.id }, u.id));
    expect(await prisma.googleConnection.count()).toBe(1);
    expect((await prisma.googleConnection.findFirstOrThrow()).scopes.sort()).toEqual(["email", "openid", SHEETS_SCOPE].sort());
  });
  it("completeSheetsConnect returns lowercase email and granted scopes", async () => {
    h.getToken.mockResolvedValue(tokens());
    h.verifyIdToken.mockResolvedValue(payload());
    expect(await completeSheetsConnect("c", "v")).toMatchObject({ googleAccountId: "g-1", email: "ana@example.com", refreshToken: "1//refresh", scopes: ["openid", "email", SHEETS_SCOPE] });
  });
});

describe("Sheets API gateway (mocked googleapis)", () => {
  async function api() {
    const u = await upsertGoogleUser({ sub: "g-1", email: "ana@example.com" });
    const c = await saveGoogleConnection({ userId: u.id, googleAccountId: "g-1", email: "ana@example.com", scopes: [SHEETS_SCOPE], refreshToken: "rt" });
    return { u, c, api: await createSheetsApi({ userId: u.id, connectionId: c.id }) };
  }
  it("quotes worksheet names and asks for formatted values", async () => {
    const { api: a } = await api();
    h.values.mockResolvedValue({ data: { values: [["A", 1, null]] } });
    expect(await a.getValues("sid", "Bob's Sheet", 2, 6)).toEqual([["A", "1", ""]]);
    expect(h.values).toHaveBeenCalledWith({ spreadsheetId: "sid", range: "'Bob''s Sheet'!A2:ZZ6", majorDimension: "ROWS", valueRenderOption: "FORMATTED_VALUE" });
    expect(quoteSheetName("X")).toBe("'X'");
  });
  it("lists worksheets and treats an empty range as no rows", async () => {
    const { api: a } = await api();
    h.spreadsheet.mockResolvedValue({ data: { properties: { title: "Clients" }, sheets: [{ properties: { title: "Main", sheetId: 7 } }, { properties: {} }] } });
    expect(await a.getSpreadsheet("sid")).toEqual({ title: "Clients", worksheets: [{ title: "Main", sheetId: 7 }] });
    h.values.mockResolvedValue({ data: {} });
    expect(await a.getValues("sid", "Main", 1, 1)).toEqual([]);
  });
  it("maps Google failures to typed errors", async () => {
    const { api: a } = await api();
    for (const [err, code] of [[{ code: 404 }, "NOT_FOUND"], [{ response: { status: 403 } }, "FORBIDDEN"], [{ code: 429 }, "RATE_LIMIT"], [{ message: "invalid_grant" }, "AUTH"], [{ response: { status: 401 } }, "AUTH"], [new Error("socket hang up"), "OTHER"]] as const) {
      h.values.mockRejectedValue(err);
      await expect(a.getValues("sid", "Main", 1, 1)).rejects.toMatchObject({ code });
    }
    expect(mapGoogleError({ code: 500, message: "x".repeat(500) }).message.length).toBeLessThan(260);
  });
  it("refuses another user's connection and never exposes the token", async () => {
    const { c } = await api();
    const other = await upsertGoogleUser({ sub: "g-9", email: "eve@example.com" });
    await expect(createSheetsApi({ userId: other.id, connectionId: c.id })).rejects.toBeInstanceOf(SheetsError);
  });
});

describe("optional sign-in allow-list (ALLOWED_EMAILS)", () => {
  it("lets listed addresses in and turns everyone else away without creating an account", async () => {
    const { resetEnvCache } = await import("@/lib/env");
    h.getToken.mockResolvedValue({ tokens: { id_token: "idt" } });
    try {
      process.env.ALLOWED_EMAILS = " Owner@Example.com , friend@example.com "; resetEnvCache();
      h.verifyIdToken.mockResolvedValue(payload({ email: "stranger@example.com", sub: "g-stranger" }));
      const denied = await callback(await loginRequest("code=c&state=s1", { state: "s1", verifier: "v", purpose: "login" }));
      expect(location(denied)).toContain("/login?error=not_allowed");
      expect(denied.headers.get("set-cookie") ?? "").not.toContain(`${SESSION_COOKIE}=ey`);
      expect(await prisma.user.count()).toBe(0);
      expect(await prisma.auditLog.count({ where: { action: "auth.login_denied" } })).toBe(1);

      h.verifyIdToken.mockResolvedValue(payload({ email: "OWNER@example.com", sub: "g-owner" }));
      const ok = await callback(await loginRequest("code=c&state=s1", { state: "s1", verifier: "v", purpose: "login" }));
      expect(location(ok)).toBe("http://localhost:3000/");
      expect(await prisma.user.count()).toBe(1);
    } finally { delete process.env.ALLOWED_EMAILS; resetEnvCache(); }
  });
  it("is open to any Google account when the list is empty", async () => {
    h.getToken.mockResolvedValue({ tokens: { id_token: "idt" } });
    h.verifyIdToken.mockResolvedValue(payload({ email: "anyone@example.com", sub: "g-any" }));
    expect(location(await callback(await loginRequest("code=c&state=s1", { state: "s1", verifier: "v", purpose: "login" })))).toBe("http://localhost:3000/");
  });
});
