import { prisma } from "@/lib/database/prisma";
import { decryptSecret, encryptSecret } from "@/lib/security/crypto";

const context = (userId: string, googleAccountId: string) => `google-connection:${userId}:${googleAccountId}`;

export type SaveConnectionInput = {
  userId: string;
  googleAccountId: string;
  email: string;
  scopes: string[];
  refreshToken: string;
};

/**
 * Stores or refreshes a Google connection. Scopes are merged with any previously granted ones,
 * because Google grants are incremental. The refresh token is encrypted before it reaches the database.
 */
export async function saveGoogleConnection(input: SaveConnectionInput) {
  const encryptedRefreshToken = encryptSecret(input.refreshToken, context(input.userId, input.googleAccountId));
  return prisma.$transaction(async (tx) => {
    const existing = await tx.googleConnection.findUnique({
      where: { userId_googleAccountId: { userId: input.userId, googleAccountId: input.googleAccountId } },
      select: { scopes: true },
    });
    const scopes = Array.from(new Set([...(existing?.scopes ?? []), ...input.scopes]));
    return tx.googleConnection.upsert({
      where: { userId_googleAccountId: { userId: input.userId, googleAccountId: input.googleAccountId } },
      create: { userId: input.userId, googleAccountId: input.googleAccountId, email: input.email, scopes, encryptedRefreshToken },
      update: { email: input.email, scopes, encryptedRefreshToken, status: "ACTIVE", lastError: null },
      select: connectionPublicSelect,
    });
  });
}

/** Fields that are safe to send to the browser. The encrypted token is deliberately absent. */
export const connectionPublicSelect = {
  id: true,
  email: true,
  scopes: true,
  status: true,
  lastError: true,
  createdAt: true,
  updatedAt: true,
} as const;

export async function listConnections(userId: string) {
  return prisma.googleConnection.findMany({ where: { userId }, select: connectionPublicSelect, orderBy: { createdAt: "asc" } });
}

/** Server-side only. Returns null if the connection does not belong to the user. */
export async function getRefreshToken(userId: string, connectionId: string): Promise<string | null> {
  const row = await prisma.googleConnection.findFirst({
    where: { id: connectionId, userId },
    select: { encryptedRefreshToken: true, googleAccountId: true },
  });
  if (!row) return null;
  return decryptSecret(row.encryptedRefreshToken, context(userId, row.googleAccountId));
}
