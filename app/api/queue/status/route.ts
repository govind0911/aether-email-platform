import { json, withUser } from "@/lib/api";
import { prisma } from "@/lib/database/prisma";
import { EMAIL_WORKER_HEARTBEAT, SCHEDULER_HEARTBEAT } from "@/lib/queue/email";
import { WORKER_HEARTBEAT_KEY } from "@/lib/queue/sheets";
import { getRedis } from "@/lib/redis";

/** Worker health plus the signed-in user's OWN email job counts (never other users' data). */
export const GET = withUser(async ({ user }) => {
  const redis = getRedis();
  const alive = async (key: string) => { try { return redis ? (await redis.get(key)) !== null : null; } catch { return null; } };
  const groups = await prisma.emailJob.groupBy({ by: ["status"], where: { userId: user.id }, _count: { _all: true } });
  return json({
    redis: Boolean(redis),
    workers: { email: await alive(EMAIL_WORKER_HEARTBEAT), scheduler: await alive(SCHEDULER_HEARTBEAT), sheets: await alive(WORKER_HEARTBEAT_KEY) },
    myJobs: Object.fromEntries(groups.map((g) => [g.status, g._count._all])),
  });
}, { limit: 20 });
