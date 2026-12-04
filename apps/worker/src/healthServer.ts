import http, { Server } from "node:http";
import { AddressInfo } from "node:net";
import Redis from "ioredis";
import { WorkerConfig } from "./config";
import { queueRegistry } from "./queues";

export interface WorkerHealthServer {
  server: Server;
  address(): string;
  close(): Promise<void>;
}

/**
 * Minimal health endpoint for the worker process (no Express dependency —
 * the worker has no REST surface of its own). Reports real Redis status and
 * the queue registry; the processor count is honest — wired processors are
 * SCM webhook ingestion, CI execution sync, security scan execution, scan
 * findings ingestion, notification delivery (outbox + alerts), alert rule
 * evaluation and dependency checks.
 */
export function createHealthServer(
  config: WorkerConfig,
  redis: Redis,
): WorkerHealthServer {
  const startedAt = Date.now();
  const registry = queueRegistry();

  const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && (req.url === "/health" || req.url === "/health/")) {
      let redisConnected = false;
      try {
        redisConnected = (await redis.ping()) === "PONG";
      } catch {
        redisConnected = false;
      }
      const body = {
        status: redisConnected ? "ok" : "degraded",
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        redis: redisConnected ? "connected" : "disconnected",
        queues: registry.length,
        processors: registry.filter((entry) => entry.processor).length,
        phase: 6,
      };
      res.writeHead(redisConnected ? 200 : 503, {
        "Content-Type": "application/json",
      });
      res.end(JSON.stringify(body));
      return;
    }
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: "Not found" } }));
  });

  return {
    server,
    address(): string {
      const info = server.address() as AddressInfo | null;
      return `http://localhost:${info?.port ?? config.WORKER_PORT}`;
    },
    close(): Promise<void> {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
