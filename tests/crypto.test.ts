import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";

describe("secret encryption", () => {
  it("round-trips a secret", () => {
    const enc = encryptSecret("1//refresh-token", "ctx");
    expect(enc.startsWith("v1.")).toBe(true);
    expect(enc).not.toContain("refresh-token");
    expect(decryptSecret(enc, "ctx")).toBe("1//refresh-token");
  });

  it("uses a fresh IV every time", () => {
    expect(encryptSecret("same", "ctx")).not.toBe(encryptSecret("same", "ctx"));
  });

  it("rejects a different context (ciphertext moved to another row)", () => {
    const enc = encryptSecret("secret", "user-a");
    expect(() => decryptSecret(enc, "user-b")).toThrow(/Could not decrypt/);
  });

  it("rejects tampered ciphertext", () => {
    const parts = encryptSecret("secret", "ctx").split(".");
    const ct = Buffer.from(parts[3]!, "base64url");
    ct[0] = ct[0]! ^ 0xff;
    parts[3] = ct.toString("base64url");
    expect(() => decryptSecret(parts.join("."), "ctx")).toThrow(/Could not decrypt/);
  });

  it("rejects the wrong key", () => {
    const enc = encryptSecret("secret", "ctx");
    expect(() => decryptSecret(enc, "ctx", Buffer.alloc(32, 9))).toThrow(/Could not decrypt/);
  });

  it("rejects unknown formats", () => {
    expect(() => decryptSecret("plaintext", "ctx")).toThrow(/format/);
  });
});
