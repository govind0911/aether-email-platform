import { beforeEach, describe, expect, it } from "vitest";
import { checkSameOrigin } from "@/lib/security/csrf";
import { rateLimit, resetRateLimitMemory } from "@/lib/security/rate-limit";
import { getEnv, getSetupStatus, resetEnvCache } from "@/lib/env";
import { openFlowState, sealFlowState } from "@/lib/google/oauth";

const req = (method: string, headers: Record<string, string> = {}) => new Request("http://localhost:3000/api/x", { method, headers });

describe("same-origin check", () => {
  it("allows safe methods without headers", () => expect(checkSameOrigin(req("GET"))).toBeNull());
  it("allows matching Origin", () => expect(checkSameOrigin(req("POST", { origin: "http://localhost:3000" }))).toBeNull());
  it("rejects foreign Origin", () => expect(checkSameOrigin(req("POST", { origin: "https://evil.example" }))).toMatch(/Cross-origin/));
  it("rejects a mutating request with no Origin and no fetch metadata", () => expect(checkSameOrigin(req("PATCH"))).toMatch(/Missing Origin/));
  it("accepts same-origin fetch metadata when Origin is absent", () => expect(checkSameOrigin(req("POST", { "sec-fetch-site": "same-origin" }))).toBeNull());
  it("rejects cross-site fetch metadata", () => expect(checkSameOrigin(req("POST", { "sec-fetch-site": "cross-site" }))).toMatch(/Missing Origin/));
});

describe("rate limiter (memory fallback)", () => {
  beforeEach(() => resetRateLimitMemory());
  it("blocks after the limit and reports retry time", async () => {
    for (let i = 0; i < 3; i++) expect((await rateLimit("k", 3, 60)).allowed).toBe(true);
    const blocked = await rateLimit("k", 3, 60);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
  });
  it("tracks keys independently", async () => {
    await rateLimit("a", 1, 60);
    expect((await rateLimit("a", 1, 60)).allowed).toBe(false);
    expect((await rateLimit("b", 1, 60)).allowed).toBe(true);
  });
});

describe("environment", () => {
  beforeEach(() => resetEnvCache());
  it("loads the test environment", () => expect(getEnv().EMAIL_PROVIDER).toBe("mock"));
  it("reports missing credentials without leaking values", () => {
    const status = getSetupStatus({ DATABASE_URL: "postgres://secret@host/db", SESSION_SECRET: "short" });
    const byKey = Object.fromEntries(status.map((i) => [i.key, i.configured]));
    expect(byKey.DATABASE_URL).toBe(true);
    expect(byKey.SESSION_SECRET).toBe(false);
    expect(byKey.ENCRYPTION_KEY).toBe(false);
    expect(byKey.GOOGLE_CLIENT_ID).toBe(false);
    expect(JSON.stringify(status)).not.toContain("secret@host");
  });
  it("rejects a malformed encryption key with a named error", () => {
    const original = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = "too-short";
    try {
      expect(() => getEnv()).toThrow(/ENCRYPTION_KEY/);
    } finally {
      process.env.ENCRYPTION_KEY = original;
      resetEnvCache();
    }
  });
});

describe("OAuth flow state", () => {
  it("round-trips state and verifier", async () => {
    const sealed = await sealFlowState({ state: "s1", verifier: "v1", purpose: "login" });
    expect(await openFlowState(sealed)).toEqual({ state: "s1", verifier: "v1", purpose: "login" });
  });
  it("rejects missing or tampered cookies", async () => {
    expect(await openFlowState(undefined)).toBeNull();
    const sealed = await sealFlowState({ state: "s1", verifier: "v1", purpose: "login" });
    expect(await openFlowState(sealed.slice(0, -3) + "abc")).toBeNull();
  });
});
