import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ getToken: vi.fn(), verifyIdToken: vi.fn(), send: vi.fn() }));
vi.mock("next/headers", async () => (await import("./helpers/api")).nextHeadersMock);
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
    gmail: () => ({ users: { messages: { send: h.send } } }),
  },
}));

import { GET as callback } from "@/app/api/auth/google/callback/route";
import { GET as connect } from "@/app/api/google/connect/route";
import { POST as testEmail } from "@/app/api/email/test/route";
import { SESSION_COOKIE, createSessionToken } from "@/lib/auth/session";
import { saveGoogleConnection } from "@/lib/database/connections";
import { prisma } from "@/lib/database/prisma";
import { createGmailProvider } from "@/lib/email/gmail";
import { sendEmailJob } from "@/lib/email/send";
import { resetEnvCache } from "@/lib/env";
import { OAUTH_STATE_COOKIE, sealFlowState } from "@/lib/google/oauth";
import { as, call, makeUser, signOut, wipe } from "./helpers/api";

const SEND = "https://www.googleapis.com/auth/gmail.send";
const SHEETS = "https://www.googleapis.com/auth/spreadsheets.readonly";
const idToken = (over: object = {}) => ({ getPayload: () => ({ sub: "g-1", email: "Me@Gmail.com", email_verified: true, ...over }) });
const setProvider = (p: "mock" | "gmail") => { process.env.EMAIL_PROVIDER = p; resetEnvCache(); };

beforeEach(async () => { await wipe(); Object.values(h).forEach((m) => m.mockReset()); setProvider("mock"); });
afterAll(async () => { setProvider("mock"); await wipe(); await prisma.$disconnect(); });

const location = (r: Response) => r.headers.get("location")!;
const connectRequest = async (query: string, flow?: Parameters<typeof sealFlowState>[0], sessionUserId?: string) => {
  const cookies: string[] = [];
  if (flow) cookies.push(`${OAUTH_STATE_COOKIE}=${await sealFlowState(flow)}`);
  if (sessionUserId) cookies.push(`${SESSION_COOKIE}=${await createSessionToken(sessionUserId)}`);
  return new Request(`http://localhost:3000/api/auth/google/callback?${query}`, { headers: cookies.length ? { cookie: cookies.join("; ") } : {} });
};

describe("Gmail connect flow (incremental authorization)", () => {
  it("asks for the send scope only, offline, with consent", async () => {
    const u = (await makeUser("a")).user;
    const res = await connect(new Request("http://localhost:3000/api/google/connect?purpose=gmail", { headers: { cookie: `${SESSION_COOKIE}=${await createSessionToken(u.id)}` } }));
    const url = new URL(location(res));
    expect(url.searchParams.get("scope")).toBe(`openid email ${SEND}`);
    expect(url.searchParams.get("scope")).not.toMatch(/readonly|sheets|drive/);
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
  });
  it("saves an encrypted connection and returns to Settings", async () => {
    const u = (await makeUser("a")).user;
    h.getToken.mockResolvedValue({ tokens: { refresh_token: "1//gmail-rt", scope: `openid email ${SEND}`, id_token: "x" } });
    h.verifyIdToken.mockResolvedValue(idToken());
    const res = await callback(await connectRequest("code=c&state=s", { state: "s", verifier: "v", purpose: "gmail", userId: u.id }, u.id));
    expect(location(res)).toBe("http://localhost:3000/settings?gmail=connected");
    const c = await prisma.googleConnection.findFirstOrThrow();
    expect(c).toMatchObject({ userId: u.id, email: "me@gmail.com" });
    expect(c.scopes).toContain(SEND);
    expect(c.encryptedRefreshToken).not.toContain("gmail-rt");
  });
  it("merges with an existing Sheets grant for the same Google account", async () => {
    const u = (await makeUser("a")).user;
    await saveGoogleConnection({ userId: u.id, googleAccountId: "g-1", email: "me@gmail.com", scopes: [SHEETS], refreshToken: "old" });
    h.getToken.mockResolvedValue({ tokens: { refresh_token: "new", scope: `openid email ${SEND}`, id_token: "x" } });
    h.verifyIdToken.mockResolvedValue(idToken());
    await callback(await connectRequest("code=c&state=s", { state: "s", verifier: "v", purpose: "gmail", userId: u.id }, u.id));
    const rows = await prisma.googleConnection.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.scopes).toEqual(expect.arrayContaining([SHEETS, SEND]));
  });
  it("reports problems on the Settings page", async () => {
    const u = (await makeUser("a")).user;
    const run = async (tokens: object, flowUser = u.id, session = u.id) => {
      h.getToken.mockResolvedValue({ tokens }); h.verifyIdToken.mockResolvedValue(idToken());
      return location(await callback(await connectRequest("code=c&state=s", { state: "s", verifier: "v", purpose: "gmail", userId: flowUser }, session)));
    };
    expect(await run({ scope: `openid email ${SEND}`, id_token: "x" })).toContain("/settings?gmailError=no_refresh_token");
    expect(await run({ refresh_token: "r", scope: "openid email", id_token: "x" })).toContain("gmailError=missing_scope");
    expect(await run({}, "00000000-0000-4000-8000-000000000000")).toContain("gmailError=session_mismatch");
    expect(location(await callback(await connectRequest("error=access_denied", { state: "s", verifier: "v", purpose: "gmail", userId: u.id }, u.id)))).toBe("http://localhost:3000/settings?gmailError=access_denied");
    expect(await prisma.googleConnection.count()).toBe(0);
  });
});

async function connection(name = "a", scopes = [SEND], status?: "ERROR") {
  const a = await makeUser(name);
  const c = await saveGoogleConnection({ userId: a.user.id, googleAccountId: `g-${name}`, email: "me@gmail.com", scopes, refreshToken: "rt" });
  if (status) await prisma.googleConnection.update({ where: { id: c.id }, data: { status } });
  return { a, c };
}
const input = { to: "ana@acme.example", subject: "Café ✨ hello", bodyText: "Héllo Ana", messageId: "<m1@gmail.com>" };

describe("Gmail provider (mocked googleapis)", () => {
  it("sends a correctly encoded raw message from the connected account", async () => {
    const { a, c } = await connection();
    h.send.mockResolvedValue({ data: { id: "gm-1", threadId: "th-1" } });
    const p = await createGmailProvider({ userId: a.user.id, connectionId: c.id });
    expect(p).toMatchObject({ name: "gmail", senderEmail: "me@gmail.com" });
    expect(await p.send(input)).toEqual({ messageId: "gm-1", threadId: "th-1", provider: "gmail" });
    const arg = h.send.mock.calls[0]![0];
    expect(arg.userId).toBe("me");
    const raw = Buffer.from(arg.requestBody.raw, "base64url").toString("utf8");
    expect(raw).toMatch(/^From: me@gmail\.com\r\nTo: ana@acme\.example\r\nSubject: =\?UTF-8\?B\?/);
    expect(raw).toContain("Message-ID: <m1@gmail.com>");
    expect(Buffer.from(raw.split("\r\n\r\n")[1]!.replace(/\r\n/g, ""), "base64").toString("utf8")).toBe("Héllo Ana");
  });
  it("refuses connections without send permission, errored ones and other users' connections", async () => {
    const noScope = await connection("a", [SHEETS]);
    await expect(createGmailProvider({ userId: noScope.a.user.id, connectionId: noScope.c.id })).rejects.toMatchObject({ kind: "AUTH" });
    await wipe();
    const errored = await connection("a", [SEND], "ERROR");
    await expect(createGmailProvider({ userId: errored.a.user.id, connectionId: errored.c.id })).rejects.toMatchObject({ kind: "AUTH" });
    await wipe();
    const mine = await connection("a");
    const other = await makeUser("b");
    await expect(createGmailProvider({ userId: other.user.id, connectionId: mine.c.id })).rejects.toMatchObject({ kind: "PERMANENT" });
  });
  it("classifies Gmail API failures", async () => {
    const { a, c } = await connection();
    const p = await createGmailProvider({ userId: a.user.id, connectionId: c.id });
    const cases: [object, string][] = [
      [{ response: { status: 429, data: { error: { errors: [{ reason: "rateLimitExceeded" }] } } } }, "QUOTA"],
      [{ code: 503, message: "backend error" }, "TEMPORARY"], [{ code: 400, message: "Invalid To header" }, "PERMANENT"], [{ code: 401, message: "Invalid Credentials" }, "AUTH"],
    ];
    for (const [err, kind] of cases) { h.send.mockRejectedValueOnce(err); await expect(p.send(input)).rejects.toMatchObject({ kind }); }
  });
  it("rejects header injection before calling Gmail and treats a missing id as temporary", async () => {
    const { a, c } = await connection();
    const p = await createGmailProvider({ userId: a.user.id, connectionId: c.id });
    await expect(p.send({ ...input, subject: "Hi\r\nBcc: x@y.co" })).rejects.toMatchObject({ kind: "PERMANENT" });
    expect(h.send).not.toHaveBeenCalled();
    h.send.mockResolvedValue({ data: {} });
    await expect(p.send(input)).rejects.toMatchObject({ kind: "TEMPORARY" });
  });
});

describe("sendEmailJob with the Gmail provider (mocked)", () => {
  async function queued(withConn = true) {
    const { a, c } = await connection();
    const lead = await prisma.lead.create({ data: { userId: a.user.id, email: "ana@acme.example", status: "APPROVED" } });
    const campaign = await prisma.campaign.create({ data: { userId: a.user.id, name: "C", status: "RUNNING", windowStartMinute: 0, windowEndMinute: 1440, sendDays: [1, 2, 3, 4, 5, 6, 7], intervalSeconds: 1, timezone: "UTC", gmailConnectionId: withConn ? c.id : null } });
    const recipient = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, status: "QUEUED", approvedAt: new Date() } });
    const job = await prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: recipient.id, idempotencyKey: "k", toEmail: lead.email, subject: "Hi", body: "Hello there, stored body.", scheduledAt: new Date(Date.now() - 1000) } });
    return { a, c, job };
  }
  it("sends through Gmail and stores the Gmail ids", async () => {
    setProvider("gmail");
    const { job } = await queued();
    h.send.mockResolvedValue({ data: { id: "gm-9", threadId: "th-9" } });
    expect((await sendEmailJob(job.id)).outcome).toBe("sent");
    expect(await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: "SENT", gmailMessageId: "gm-9", gmailThreadId: "th-9" });
    expect(h.send).toHaveBeenCalledTimes(1);
  });
  it("reports a configuration problem when the campaign has no Gmail account", async () => {
    setProvider("gmail");
    const { job } = await queued(false);
    expect((await sendEmailJob(job.id)).outcome).toBe("failed");
    expect(h.send).not.toHaveBeenCalled();
  });
  it("turns a revoked token into an errored connection and a delayed retry", async () => {
    setProvider("gmail");
    const { job, c } = await queued();
    h.send.mockRejectedValue({ message: "invalid_grant" });
    expect((await sendEmailJob(job.id)).outcome).toBe("auth_error");
    expect((await prisma.googleConnection.findUniqueOrThrow({ where: { id: c.id } })).status).toBe("ERROR");
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("QUEUED");
  });
});

describe("send test email endpoint", () => {
  it("requires sign-in", async () => {
    expect((await call(testEmail, {})).status).toBe(401);
  });
  it("records only, in mock mode", async () => {
    as(await makeUser("a"));
    const res = await call(testEmail, {});
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ provider: "mock", delivered: false, to: "a@example.com" });
    expect(h.send).not.toHaveBeenCalled();
  });
  it("sends to the user's own address in gmail mode, and explains missing or broken connections", async () => {
    setProvider("gmail");
    const { a } = await connection();
    as(a);
    h.send.mockResolvedValue({ data: { id: "gm-1", threadId: "t" } });
    expect(await (await call(testEmail, {})).json()).toMatchObject({ provider: "gmail", delivered: true });
    const raw = Buffer.from(h.send.mock.calls[0]![0].requestBody.raw, "base64url").toString("utf8");
    expect(raw).toContain("To: a@example.com");

    h.send.mockRejectedValue({ message: "invalid_grant" });
    expect((await call(testEmail, {})).status).toBe(409);

    signOut();
    const lonely = await makeUser("c");
    as(lonely);
    const none = await call(testEmail, {});
    expect(none.status).toBe(409);
    expect((await none.json()).error).toMatch(/Connect Gmail/);
  });
});
