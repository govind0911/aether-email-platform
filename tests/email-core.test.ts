import { describe, expect, it } from "vitest";
import { backoffMs, classifyGmailError, EmailSendError } from "@/lib/email/errors";
import { buildMessage, buildRaw, encodeHeaderValue, MimeError } from "@/lib/email/mime";
import { createMockProvider } from "@/lib/email/mock";
import { startOfDay, startOfNextDay, tzOffsetMs } from "@/lib/time";

const base = { from: "me@gmail.com", to: "ana@acme.example", subject: "Hello", bodyText: "Line one\nLine two", messageId: "<abc@gmail.com>", date: new Date("2026-12-09T10:00:00Z") };
const decodeBody = (msg: string) => Buffer.from(msg.split("\r\n\r\n")[1]!.replace(/\r\n/g, ""), "base64").toString("utf8");

describe("MIME builder", () => {
  it("builds a plain-text UTF-8 message with required headers and a base64 body using CRLF", () => {
    const m = buildMessage(base);
    expect(m).toMatch(/^From: me@gmail.com\r\nTo: ana@acme.example\r\nSubject: Hello\r\nDate: Wed, 09 Dec 2026 10:00:00 \+0000\r\nMessage-ID: <abc@gmail.com>\r\nMIME-Version: 1.0\r\n/);
    expect(m).toContain('Content-Type: text/plain; charset="UTF-8"');
    expect(m).toContain("Content-Transfer-Encoding: base64");
    expect(decodeBody(m)).toBe("Line one\r\nLine two");
  });
  it("encodes non-ASCII subjects as RFC 2047 words and keeps UTF-8 bodies intact", () => {
    const subject = "Café partnership ✨ " + "très ".repeat(20);
    const encoded = encodeHeaderValue(subject);
    expect(encoded).toMatch(/^=\?UTF-8\?B\?/);
    const decoded = encoded.split(" ").map((w) => Buffer.from(w.replace(/^=\?UTF-8\?B\?|\?=$/g, ""), "base64").toString("utf8")).join("");
    expect(decoded).toBe(subject);
    expect(encoded.split(" ").every((w) => w.length <= 75)).toBe(true);
    expect(decodeBody(buildMessage({ ...base, bodyText: "Héllo wörld 🌍" }))).toBe("Héllo wörld 🌍");
  });
  it("wraps long bodies at 76 characters", () => {
    const body = buildMessage({ ...base, bodyText: "x".repeat(2000) }).split("\r\n\r\n")[1]!.split("\r\n");
    expect(body.every((l) => l.length <= 76)).toBe(true);
  });
  it("rejects header injection and invalid addresses or message ids", () => {
    expect(() => buildMessage({ ...base, subject: "Hi\r\nBcc: evil@x.com" })).toThrow(MimeError);
    expect(() => buildMessage({ ...base, to: "a@b.co\r\nBcc: evil@x.com" })).toThrow(MimeError);
    expect(() => buildMessage({ ...base, to: "a@b.co, c@d.co" })).toThrow(/valid email/);
    expect(() => buildMessage({ ...base, to: "Name <a@b.co>" })).toThrow(/valid email/);
    expect(() => buildMessage({ ...base, messageId: "abc" })).toThrow(/Message-ID/);
    expect(() => buildMessage({ ...base, extraHeaders: { "X-A": "b\nc" } })).toThrow(MimeError);
    expect(() => buildMessage({ ...base, extraHeaders: { "List-Unsubscribe": "<https://x.example/u>" } })).not.toThrow();
  });
  it("produces base64url without padding characters that Gmail rejects", () => {
    expect(buildRaw(base)).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});

describe("Gmail error classification", () => {
  const k = (e: unknown) => classifyGmailError(e).kind;
  it("maps authentication and permission problems to AUTH", () => {
    expect(k({ code: 401 })).toBe("AUTH");
    expect(k({ message: "invalid_grant" })).toBe("AUTH");
    expect(k({ response: { status: 403, data: { error: { errors: [{ reason: "insufficientPermissions" }] } } } })).toBe("AUTH");
    expect(k({ message: "Request had insufficient authentication scopes." })).toBe("AUTH");
  });
  it("maps limits to QUOTA and short throttling to TEMPORARY with Retry-After", () => {
    expect(k({ response: { status: 403, data: { error: { errors: [{ reason: "dailyLimitExceeded" }] } } } })).toBe("QUOTA");
    expect(k({ message: "Daily user sending quota exceeded." })).toBe("QUOTA");
    expect(k({ response: { status: 429, data: { error: { errors: [{ reason: "rateLimitExceeded" }] } } } })).toBe("QUOTA");
    const t = classifyGmailError({ response: { status: 429, headers: { "retry-after": "30" } } });
    expect(t).toMatchObject({ kind: "TEMPORARY", retryAfterMs: 30000 });
  });
  it("maps server and network errors to TEMPORARY and bad requests to PERMANENT", () => {
    expect(k({ code: 503 })).toBe("TEMPORARY");
    expect(k({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND gmail.googleapis.com" })).toBe("TEMPORARY"); // never reached Gmail
    expect(k({ code: "ECONNRESET", message: "read ECONNRESET" })).toBe("AMBIGUOUS"); // may have been delivered
    expect(k(new Error("fetch failed"))).toBe("AMBIGUOUS");
    expect(k({ code: 400, message: "Invalid To header" })).toBe("PERMANENT");
    expect(k({ response: { status: 404 } })).toBe("PERMANENT");
    expect(k({ message: "something odd" })).toBe("AMBIGUOUS"); // unknown failure with no HTTP answer: never auto-retry
  });
  it("passes through already-classified errors and truncates long messages", () => {
    const e = new EmailSendError("PERMANENT", "x");
    expect(classifyGmailError(e)).toBe(e);
    expect(classifyGmailError({ code: 400, message: "y".repeat(1000) }).message.length).toBeLessThan(260);
  });
  it("backs off exponentially up to one hour", () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([60000, 120000, 240000, 480000]);
    expect(backoffMs(10)).toBe(3_600_000);
    expect(backoffMs(0)).toBe(60000);
  });
});

describe("timezone helpers", () => {
  it("finds local midnight in fixed-offset zones", () => {
    const now = new Date("2026-12-09T20:00:00Z"); // 01:30 on Dec 10 in Kolkata
    expect(startOfDay(now, "Asia/Kolkata").toISOString()).toBe("2026-12-09T18:30:00.000Z");
    expect(startOfNextDay(now, "Asia/Kolkata").toISOString()).toBe("2026-12-10T18:30:00.000Z");
    expect(startOfDay(now, "UTC").toISOString()).toBe("2026-12-09T00:00:00.000Z");
    expect(tzOffsetMs(now, "Asia/Kolkata")).toBe(5.5 * 3600_000);
  });
  it("is correct across daylight-saving changes", () => {
    // US spring-forward: 2026-03-08. Midnight local is still EST (-5), the next midnight is EDT (-4).
    expect(startOfDay(new Date("2026-03-08T12:00:00Z"), "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(startOfNextDay(new Date("2026-03-08T12:00:00Z"), "America/New_York").toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });
});

describe("mock provider", () => {
  it("records sends without any network and can script failures", async () => {
    const p = createMockProvider({ senderEmail: "me@x.com", fail: (_i, n) => (n === 2 ? new EmailSendError("TEMPORARY", "boom") : null) });
    const input = { to: "a@b.co", subject: "s", bodyText: "b", messageId: "<m@x.com>" };
    expect((await p.send(input)).provider).toBe("mock");
    await expect(p.send(input)).rejects.toMatchObject({ kind: "TEMPORARY" });
    expect(p.sent).toHaveLength(1);
    expect(p.calls()).toBe(2);
  });
});
