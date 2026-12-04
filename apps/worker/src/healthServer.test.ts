import { afterEach, describe, expect, it } from "vitest";
import type Redis from "ioredis";
import { loadConfig } from "./config";
import { createHealthServer, WorkerHealthServer } from "./healthServer";

function fakeRedis(ping: () => Promise<string>): Redis {
  return { ping } as unknown as Redis;
}

let server: WorkerHealthServer | null = null;
afterEach(async () => {
  if (server) {
    await server.close().catch(() => undefined);
    server = null;
  }
});

async function startWith(ping: () => Promise<string>): Promise<number> {
  server = createHealthServer(loadConfig({}), fakeRedis(ping));
  await new Promise<void>((resolve) => server!.server.listen(0, resolve));
  return (server.server.address() as { port: number }).port;
}

describe("worker health server", () => {
  it("reports ok with the honest queue registry when redis responds", async () => {
    const port = await startWith(async () => "PONG");
    const res = await fetch(`http://localhost:${port}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      status: "ok",
      redis: "connected",
      processors: 5,
      phase: 3,
    });
    // 12 queues defined in @premortem/shared; five processors are wired.
    expect(body.queues).toBe(12);
  });

  it("reports degraded when redis is unreachable", async () => {
    const port = await startWith(async () => {
      throw new Error("ECONNREFUSED");
    });
    const res = await fetch(`http://localhost:${port}/health`);
    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({
      status: "degraded",
      redis: "disconnected",
    });
  });

  it("returns 404 for unknown routes", async () => {
    const port = await startWith(async () => "PONG");
    const res = await fetch(`http://localhost:${port}/nope`);
    expect(res.status).toBe(404);
  });
});
