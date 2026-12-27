import { describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import { createSessionToken, verifySessionToken } from "@/lib/auth/session";

describe("session tokens", () => {
  it("verifies a token it issued", async () => {
    const token = await createSessionToken("user-1");
    expect(await verifySessionToken(token)).toBe("user-1");
  });

  it("rejects missing, garbage and tampered tokens", async () => {
    expect(await verifySessionToken(undefined)).toBeNull();
    expect(await verifySessionToken("not-a-jwt")).toBeNull();
    const token = await createSessionToken("user-1");
    const [h, p, s] = token.split(".");
    const forged = `${h}.${Buffer.from(JSON.stringify({ sub: "user-2", exp: 9999999999 })).toString("base64url")}.${s}`;
    expect(p).toBeDefined();
    expect(await verifySessionToken(forged)).toBeNull();
  });

  it("rejects expired tokens", async () => {
    const token = await createSessionToken("user-1", -10);
    expect(await verifySessionToken(token)).toBeNull();
  });

  it("rejects tokens signed with another secret", async () => {
    const other = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject("user-1").setExpirationTime("1h").sign(new TextEncoder().encode("x".repeat(40)));
    expect(await verifySessionToken(other)).toBeNull();
  });
});
