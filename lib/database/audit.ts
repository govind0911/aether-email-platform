import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/database/prisma";

export type AuditInput = {
  userId?: string | null;
  action: string;
  entityType?: string;
  entityId?: string;
  metadata?: Prisma.InputJsonValue;
  ip?: string;
};

/** Audit failures must never break the user action, but they are always logged. */
export async function writeAudit(input: AuditInput): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        userId: input.userId ?? null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        metadata: input.metadata ?? {},
        ip: input.ip,
      },
    });
  } catch (err) {
    console.error("[audit] failed to write audit log:", (err as Error).message, { action: input.action });
  }
}
