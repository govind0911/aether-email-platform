import { getRedis } from "@/lib/redis";

type Result = { allowed: boolean; remaining: number; retryAfterSeconds: number };

const memory = new Map<string, { count: number; resetAt: number }>();
const MAX_ENTRIES = 50_000;
let lastSweep = 0;

/** Drops expired entries (at most once a second) and caps the map, so spoofed client addresses cannot grow memory without bound. */
function sweep(now: number) {
  if (memory.size < 5_000 || now - lastSweep < 1_000) return;
  lastSweep = now;
  for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);
  if (memory.size > MAX_ENTRIES) for (const k of memory.keys()) { memory.delete(k); if (memory.size <= MAX_ENTRIES * 0.8) break; }
}
export const rateLimitMemorySize = () => memory.size;

/** Fixed-window limiter. Uses Redis when configured (shared across instances), memory otherwise. */
export async function rateLimit(key: string, limit: number, windowSeconds: number): Promise<Result> {
  const redis = getRedis();
  if (redis) {
    try {
      // One atomic transaction: the counter and its expiry can never be separated (a crash between INCR and EXPIRE used to leave a key that never expired).
      const k = `rl:${key}`;
      const out = await redis.multi().incr(k).expire(k, windowSeconds, "NX").ttl(k).exec();
      const count = Number(out?.[0]?.[1]);
      const ttl = Number(out?.[2]?.[1]);
      if (!Number.isFinite(count)) throw new Error("unexpected Redis reply");
      return { allowed: count <= limit, remaining: Math.max(0, limit - count), retryAfterSeconds: ttl > 0 ? ttl : windowSeconds };
    } catch (err) {
      console.error("[rate-limit] redis failed, using memory fallback:", (err as Error).message);
    }
  }
  const now = Date.now();
  sweep(now);
  const entry = memory.get(key);
  if (!entry || entry.resetAt <= now) {
    memory.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    return { allowed: true, remaining: limit - 1, retryAfterSeconds: windowSeconds };
  }
  entry.count += 1;
  return {
    allowed: entry.count <= limit,
    remaining: Math.max(0, limit - entry.count),
    retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
  };
}

export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  return forwarded?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
}

export function resetRateLimitMemory() {
  memory.clear();
}
