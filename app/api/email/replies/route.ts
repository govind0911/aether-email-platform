import { ApiError, json, withUser } from "@/lib/api";
import { prisma } from "@/lib/database/prisma";
import { checkRepliesForConnection } from "@/lib/email/replies";
import { getEnv } from "@/lib/env";
import { SCOPES } from "@/lib/google/oauth";

/** Runs a reply check now for the signed-in user's Gmail accounts that have read access. */
export const POST = withUser(async ({ user }) => {
  if (getEnv().EMAIL_PROVIDER !== "gmail") throw new ApiError(409, "Reply detection needs EMAIL_PROVIDER=gmail.");
  const conns = await prisma.googleConnection.findMany({ where: { userId: user.id, status: "ACTIVE", scopes: { hasEvery: [...SCOPES.gmailRead] } }, select: { id: true } });
  if (conns.length === 0) throw new ApiError(409, "Connect Gmail read access first.");
  const total = { checked: 0, replies: 0, bounces: 0, errors: [] as string[] };
  for (const c of conns) {
    const r = await checkRepliesForConnection(user.id, c.id);
    total.checked += r.checked; total.replies += r.replies; total.bounces += r.bounces;
    if (r.error) total.errors.push(r.error);
  }
  return json(total);
}, { limit: 6 });
