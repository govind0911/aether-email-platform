import IORedis from "ioredis";
import { getEnv } from "@/lib/env";

let client: IORedis | null = null;

/** Shared Redis connection, or null when REDIS_URL is not configured. */
export function getRedis(): IORedis | null {
  const url = getEnv().REDIS_URL;
  if (!url) return null;
  if (!client) {
    client = new IORedis(url, { maxRetriesPerRequest: 2, enableOfflineQueue: true, commandTimeout: 2000, lazyConnect: false });
    client.on("error", (err) => console.error("[redis]", err.message));
  }
  return client;
}
