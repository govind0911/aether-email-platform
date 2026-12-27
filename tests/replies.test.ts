import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ getToken: vi.fn(), verifyIdToken: vi.fn(), threadsGet: vi.fn() }));
vi.mock("next/headers", async () => (await import("./helpers/api")).nextHeadersMock);
vi.mock("googleapis", () => ({
  google: {
    auth: {
      OAuth2: class {
        setCredentials = vi.fn(); getToken = h.getToken; verifyIdToken = h.verifyIdToken;
        generateCodeVerifierAsync = async () => ({ codeVerifier: "v", codeChallenge: "c" });
        generateAuthUrl = (o: { scope: string[]; state: string; access_type?: string; prompt?: string }) => `https://accounts.google.com/auth?${new URLSearchParams({ scope: o.scope.join(" "), state: o.state, access_type: o.access_type ?? "", prompt: o.prompt ?? "" })}`;
      },
    },
    gmail: () => ({ users: { threads: { get: h.threadsGet } } }),
  },
}));

import { GET as callback } from "@/app/api/auth/google/callback/route";
import { GET as connect } from "@/app/api/google/connect/route";
import { POST as checkNow } from "@/app/api/email/replies/route";
import { SESSION_COOKIE, createSessionToken } from "@/lib/auth/session";
import { saveGoogleConnection } from "@/lib/database/connections";
import { getOverviewStats } from "@/lib/database/stats";
import { prisma } from "@/lib/database/prisma";
import { checkAllReplies, checkRepliesForConnection, createGmailReader, extractAddress, type GmailReader } from "@/lib/email/replies";
import { resetEnvCache } from "@/lib/env";
import { OAUTH_STATE_COOKIE, sealFlowState } from "@/lib/google/oauth";
import { as, call, makeUser, wipe } from "./helpers/api";

const SEND = "https://www.googleapis.com/auth/gmail.send";
const READ = "https://www.googleapis.com/auth/gmail.readonly";
const setProvider = (p: "mock" | "gmail") => { process.env.EMAIL_PROVIDER = p; resetEnvCache(); };
beforeEach(async () => { await wipe(); Object.values(h).forEach((m) => m.mockReset()); setProvider("mock"); });
afterAll(async () => { setProvider("mock"); await wipe(); await prisma.$disconnect(); });

async function sent(over: { scopes?: string[]; name?: string; sentAt?: Date } = {}) {
  const a = await makeUser(over.name ?? "a");
  const conn = await saveGoogleConnection({ userId: a.user.id, googleAccountId: `g-${over.name ?? "a"}`, email: "me@gmail.com", scopes: over.scopes ?? [SEND, READ], refreshToken: "rt" });
  const lead = await prisma.lead.create({ data: { userId: a.user.id, email: "ana@acme.example", status: "CONTACTED" } });
  const campaign = await prisma.campaign.create({ data: { userId: a.user.id, name: "C", status: "RUNNING", gmailConnectionId: conn.id } });
  const recipient = await prisma.campaignRecipient.create({ data: { userId: a.user.id, campaignId: campaign.id, leadId: lead.id, status: "SENT", approvedAt: new Date() } });
  const job = await prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: recipient.id, idempotencyKey: `${recipient.id}:0`, toEmail: lead.email, subject: "s", body: "b", scheduledAt: new Date(), status: "SENT", sentAt: over.sentAt ?? new Date(), gmailMessageId: "m-sent", gmailThreadId: "t-1" } });
  const followUp = await prisma.emailJob.create({ data: { userId: a.user.id, campaignId: campaign.id, recipientId: recipient.id, step: 1, idempotencyKey: `${recipient.id}:1`, toEmail: lead.email, subject: "follow up", body: "b", scheduledAt: new Date(Date.now() + 86400_000) } });
  return { a, conn, lead, campaign, recipient, job, followUp };
}
const reader = (thread: { id: string; from: string }[] | null): GmailReader & { calls: string[] } => { const calls: string[] = []; return { calls, getThread: async (id) => { calls.push(id); return thread ? { messages: thread } : null; } }; };
const ours = { id: "m-sent", from: "Me <me@gmail.com>" };

describe("reply detection", () => {
  it("marks a reply, stops pending follow-ups and records the event", async () => {
    const s = await sent();
    const r = await checkRepliesForConnection(s.a.user.id, s.conn.id, { reader: reader([ours, { id: "m-2", from: "Ana Lopez <Ana@Acme.example>" }]) });
    expect(r).toEqual({ checked: 1, replies: 1, bounces: 0 });
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: s.recipient.id } })).status).toBe("REPLIED");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: s.lead.id } })).status).toBe("REPLIED");
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: s.followUp.id } })).status).toBe("CANCELLED");
    expect(await prisma.emailEvent.findFirstOrThrow({ where: { type: "REPLIED" } })).toMatchObject({ recipientId: s.recipient.id, metadata: { messageId: "m-2", cancelledFollowUps: 1 } });
    expect((await getOverviewStats(s.a.user.id)).replies).toBe(1);
  });
  it("is idempotent and ignores threads with only our own messages", async () => {
    const s = await sent();
    const none = reader([ours, { id: "m-3", from: "me@gmail.com" }]);
    expect(await checkRepliesForConnection(s.a.user.id, s.conn.id, { reader: none })).toEqual({ checked: 1, replies: 0, bounces: 0 });
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: s.recipient.id } })).status).toBe("SENT");
    const reply = reader([ours, { id: "m-2", from: "ana@acme.example" }]);
    await checkRepliesForConnection(s.a.user.id, s.conn.id, { reader: reply });
    const again = reader([ours, { id: "m-2", from: "ana@acme.example" }]);
    expect(await checkRepliesForConnection(s.a.user.id, s.conn.id, { reader: again })).toEqual({ checked: 0, replies: 0, bounces: 0 });
    expect(again.calls).toEqual([]);
    expect(await prisma.emailEvent.count({ where: { type: "REPLIED" } })).toBe(1);
  });
  it("treats a mailer-daemon notice as a bounce: suppresses the address, never as a reply", async () => {
    const s = await sent();
    const r = await checkRepliesForConnection(s.a.user.id, s.conn.id, { reader: reader([ours, { id: "m-b", from: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>" }]) });
    expect(r).toEqual({ checked: 1, replies: 0, bounces: 1 });
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: s.job.id } })).status).toBe("BOUNCED");
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: s.recipient.id } })).status).toBe("BOUNCED");
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: s.lead.id } })).status).toBe("SUPPRESSED");
    expect(await prisma.suppression.findFirstOrThrow()).toMatchObject({ email: "ana@acme.example", reason: "BOUNCED", source: "bounce-notice" });
    expect((await prisma.emailJob.findUniqueOrThrow({ where: { id: s.followUp.id } })).status).toBe("CANCELLED");
    expect((await getOverviewStats(s.a.user.id)).bounces).toBe(1);
  });
  it("does not downgrade an unsubscribed contact to replied", async () => {
    const s = await sent();
    await prisma.lead.update({ where: { id: s.lead.id }, data: { status: "UNSUBSCRIBED" } });
    await checkRepliesForConnection(s.a.user.id, s.conn.id, { reader: reader([ours, { id: "m-2", from: "ana@acme.example" }]) });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: s.lead.id } })).status).toBe("UNSUBSCRIBED");
  });
  it("needs read access, and reports it without calling Gmail", async () => {
    const s = await sent({ scopes: [SEND] });
    const rd = reader([]);
    expect(await checkRepliesForConnection(s.a.user.id, s.conn.id, { reader: rd })).toMatchObject({ checked: 0, error: expect.stringContaining("read access") });
    expect(rd.calls).toEqual([]);
  });
  it("marks the connection errored when Google access was revoked", async () => {
    const s = await sent();
    const broken: GmailReader = { getThread: async () => { throw { message: "invalid_grant" }; } };
    expect(await checkRepliesForConnection(s.a.user.id, s.conn.id, { reader: broken })).toMatchObject({ error: expect.stringContaining("Reconnect") });
    expect((await prisma.googleConnection.findUniqueOrThrow({ where: { id: s.conn.id } })).status).toBe("ERROR");
  });
  it("skips deleted threads, old emails and other accounts or users", async () => {
    const old = await sent({ sentAt: new Date(Date.now() - 40 * 86400_000) });
    const rd = reader([ours, { id: "m", from: "ana@acme.example" }]);
    expect((await checkRepliesForConnection(old.a.user.id, old.conn.id, { reader: rd })).checked).toBe(0);
    await wipe();
    const s = await sent();
    expect(await checkRepliesForConnection(s.a.user.id, s.conn.id, { reader: reader(null) })).toEqual({ checked: 1, replies: 0, bounces: 0 });
    const other = await makeUser("b");
    expect(await checkRepliesForConnection(other.user.id, s.conn.id, { reader: rd })).toMatchObject({ checked: 0, error: expect.any(String) });
    expect((await prisma.campaignRecipient.findUniqueOrThrow({ where: { id: s.recipient.id } })).status).toBe("SENT");
  });
  it("checkAllReplies only visits accounts with read access", async () => {
    const withRead = await sent({ name: "a" });
    await sent({ name: "b", scopes: [SEND] });
    const rd = reader([ours, { id: "m", from: "ana@acme.example" }]);
    expect(await checkAllReplies({ reader: rd })).toEqual({ connections: 1, checked: 1, replies: 1, bounces: 0 });
    expect(withRead.a.user.id).toBeTruthy();
  });
  it("extracts addresses from From headers", () => {
    expect(extractAddress('"Ana L." <Ana@Acme.example>')).toBe("ana@acme.example");
    expect(extractAddress("plain@x.com")).toBe("plain@x.com");
  });
});

describe("Gmail reader and manual check (mocked googleapis)", () => {
  it("reads only thread metadata (From header) and maps results", async () => {
    const s = await sent();
    h.threadsGet.mockResolvedValue({ data: { messages: [{ id: "m1", payload: { headers: [{ name: "From", value: "Ana <ana@acme.example>" }] } }, { id: "m2" }] } });
    const rd = await createGmailReader({ userId: s.a.user.id, connectionId: s.conn.id });
    expect(await rd.getThread("t-1")).toEqual({ messages: [{ id: "m1", from: "Ana <ana@acme.example>" }, { id: "m2", from: "" }] });
    expect(h.threadsGet).toHaveBeenCalledWith({ userId: "me", id: "t-1", format: "metadata", metadataHeaders: ["From"] }, { timeout: 60_000 });
    h.threadsGet.mockRejectedValue({ code: 404 });
    expect(await rd.getThread("gone")).toBeNull();
    h.threadsGet.mockRejectedValue({ code: 503, message: "backend" });
    await expect(rd.getThread("t")).rejects.toMatchObject({ kind: "TEMPORARY" });
  });
  it("POST /api/email/replies needs gmail mode and read access, then runs the check", async () => {
    const s = await sent();
    as(s.a);
    expect((await call(checkNow, {})).status).toBe(409); // mock mode
    setProvider("gmail");
    h.threadsGet.mockResolvedValue({ data: { messages: [{ id: "m-sent", payload: { headers: [{ name: "From", value: "me@gmail.com" }] } }, { id: "m-2", payload: { headers: [{ name: "From", value: "ana@acme.example" }] } }] } });
    const res = await call(checkNow, {});
    expect(await res.json()).toMatchObject({ checked: 1, replies: 1, bounces: 0, errors: [] });
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: s.lead.id } })).status).toBe("REPLIED");
    await prisma.googleConnection.update({ where: { id: s.conn.id }, data: { scopes: [SEND] } });
    expect((await call(checkNow, {})).status).toBe(409);
  });
  it("rejects unauthenticated checks", async () => {
    expect((await call(checkNow, {})).status).toBe(401);
  });
});

describe("read-only Gmail connect flow", () => {
  const req = async (query: string, flow?: Parameters<typeof sealFlowState>[0], uid?: string) => {
    const cookies: string[] = [];
    if (flow) cookies.push(`${OAUTH_STATE_COOKIE}=${await sealFlowState(flow)}`);
    if (uid) cookies.push(`${SESSION_COOKIE}=${await createSessionToken(uid)}`);
    return new Request(`http://localhost:3000/api/auth/google/callback?${query}`, { headers: cookies.length ? { cookie: cookies.join("; ") } : {} });
  };
  it("asks for gmail.readonly only, separately from sending", async () => {
    const u = (await makeUser("a")).user;
    const res = await connect(new Request("http://localhost:3000/api/google/connect?purpose=gmail_read", { headers: { cookie: `${SESSION_COOKIE}=${await createSessionToken(u.id)}` } }));
    const scope = new URL(res.headers.get("location")!).searchParams.get("scope");
    expect(scope).toBe(`openid email ${READ}`);
    expect(scope).not.toContain("gmail.send");
  });
  it("saves read access (merging with send access) and reports problems on Settings", async () => {
    const u = (await makeUser("a")).user;
    await saveGoogleConnection({ userId: u.id, googleAccountId: "g-1", email: "me@gmail.com", scopes: [SEND], refreshToken: "old" });
    h.getToken.mockResolvedValue({ tokens: { refresh_token: "new", scope: `openid email ${READ}`, id_token: "x" } });
    h.verifyIdToken.mockResolvedValue({ getPayload: () => ({ sub: "g-1", email: "me@gmail.com", email_verified: true }) });
    const ok = await callback(await req("code=c&state=s", { state: "s", verifier: "v", purpose: "gmail_read", userId: u.id }, u.id));
    expect(ok.headers.get("location")).toBe("http://localhost:3000/settings?gmailRead=connected");
    expect((await prisma.googleConnection.findFirstOrThrow()).scopes).toEqual(expect.arrayContaining([SEND, READ]));
    h.getToken.mockResolvedValue({ tokens: { refresh_token: "new", scope: "openid email", id_token: "x" } });
    const bad = await callback(await req("code=c&state=s", { state: "s", verifier: "v", purpose: "gmail_read", userId: u.id }, u.id));
    expect(bad.headers.get("location")).toContain("/settings?gmailReadError=missing_scope");
  });
});
