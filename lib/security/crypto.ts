import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getEnv } from "@/lib/env";

const ALGO = "aes-256-gcm";
const FORMAT = "v1";

function loadKey(): Buffer {
  const key = Buffer.from(getEnv().ENCRYPTION_KEY, "base64");
  if (key.length !== 32) throw new Error("ENCRYPTION_KEY must decode to 32 bytes");
  return key;
}

/**
 * AES-256-GCM. `context` is bound as additional authenticated data, so a ciphertext copied
 * into another row (different user or account) fails to decrypt.
 * Output: v1.<iv>.<tag>.<ciphertext>, all base64url.
 */
export function encryptSecret(plaintext: string, context: string, key: Buffer = loadKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [FORMAT, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(payload: string, context: string, key: Buffer = loadKey()): string {
  const parts = payload.split(".");
  if (parts.length !== 4 || parts[0] !== FORMAT) throw new Error("Unrecognized encrypted payload format");
  const [, iv, tag, ct] = parts as [string, string, string, string];
  const decipher = createDecipheriv(ALGO, key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  try {
    return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Could not decrypt secret (wrong key, wrong context, or tampered data)");
  }
}
