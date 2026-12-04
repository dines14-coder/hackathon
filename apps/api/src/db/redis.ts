import Redis from "ioredis";
import { getLogger } from "../logger";

let client: Redis | null = null;

/**
 * Redis is optional at boot: the API degrades gracefully (health reports
 * "disconnected") while MongoDB remains the system of record. BullMQ workers
 * connect separately in apps/worker.
 */
export function getRedis(): Redis {
  if (!client) {
    client = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    client.on("error", (err) => {
      getLogger().warn({ err: err.message }, "redis error (degraded)");
    });
    client.connect().catch(() => {
      getLogger().warn("redis unavailable — continuing without it");
    });
  }
  return client;
}

export async function isRedisConnected(): Promise<boolean> {
  try {
    if (!client) return false;
    return (await client.ping()) === "PONG";
  } catch {
    return false;
  }
}
