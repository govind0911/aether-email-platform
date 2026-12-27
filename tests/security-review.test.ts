import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createUnsubscribeToken, verifyUnsubscribeToken } from "@/lib/email/unsubscribe";
import { resetEnvCache } from "@/lib/env";

const root = path.resolve(__dirname, "..");
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));

/** Routes that are intentionally reachable without a session, each with its own protection. */
const PUBLIC_ROUTES: Record<string, string> = {
  "auth/google/login/route.ts": "starts OAuth; rate limited",
  "auth/google/callback/route.ts": "OAuth callback; signed state + PKCE; rate limited",
  "auth/logout/route.ts": "same-origin check",
  "google/connect/route.ts": "redirects to login without a session; rate limited",
  "unsubscribe/[token]/route.ts": "authorised by an HMAC-signed token; rate limited",
};

describe("API route protection", () => {
  const routes = walk(path.join(root, "app/api")).filter((f) => f.endsWith("route.ts")).map((f) => path.relative(path.join(root, "app/api"), f));

  it("every API route uses withUser (session, same-origin check, rate limit) unless it is a documented public route", () => {
    expect(routes.length).toBeGreaterThan(20);
    for (const r of routes) {
      const src = fs.readFileSync(path.join(root, "app/api", r), "utf8");
      const guarded = /withUser\(/.test(src);
      expect(guarded || r in PUBLIC_ROUTES, `${r} must use withUser or be listed as public`).toBe(true);
    }
  });
  it("public routes list contains no stale entries", () => {
    for (const r of Object.keys(PUBLIC_ROUTES)) expect(routes, `${r} no longer exists`).toContain(r);
  });
  it("mutating handlers of public routes still verify the origin or a signed token", () => {
    const logout = fs.readFileSync(path.join(root, "app/api/auth/logout/route.ts"), "utf8");
    expect(logout).toContain("checkSameOrigin");
    expect(fs.readFileSync(path.join(root, "app/api/unsubscribe/[token]/route.ts"), "utf8")).toContain("verifyUnsubscribeToken");
  });
});

describe("secrets hygiene", () => {
  it("never reads encrypted tokens into API responses", () => {
    for (const f of walk(path.join(root, "app")).filter((x) => /\.(ts|tsx)$/.test(x))) {
      expect(fs.readFileSync(f, "utf8"), f).not.toMatch(/encryptedRefreshToken/);
    }
  });
  it(".env.example has no real values for secrets", () => {
    const env = fs.readFileSync(path.join(root, ".env.example"), "utf8");
    for (const key of ["SESSION_SECRET", "ENCRYPTION_KEY", "UNSUBSCRIBE_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]) expect(env).toMatch(new RegExp(`^${key}=$`, "m"));
  });
  it(".gitignore excludes env files and build output", () => {
    const ig = fs.readFileSync(path.join(root, ".gitignore"), "utf8");
    for (const p of [".env", "node_modules/", ".next/", "generated/"]) expect(ig).toContain(p);
  });
});

describe("unsubscribe signing key", () => {
  it("uses UNSUBSCRIBE_SECRET when set, so rotating SESSION_SECRET does not break links", () => {
    const savedSession = process.env.SESSION_SECRET;
    process.env.UNSUBSCRIBE_SECRET = "u".repeat(40); resetEnvCache();
    const token = createUnsubscribeToken("user-1", "a@x.com");
    process.env.SESSION_SECRET = "a-completely-different-session-secret-0123456789"; resetEnvCache();
    expect(verifyUnsubscribeToken(token)).toEqual({ userId: "user-1", email: "a@x.com" });
    delete process.env.UNSUBSCRIBE_SECRET; resetEnvCache();
    expect(verifyUnsubscribeToken(token)).toBeNull(); // different key: proves the secret is actually used
    process.env.SESSION_SECRET = savedSession; resetEnvCache();
  });
});
