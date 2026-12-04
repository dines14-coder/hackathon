import "dotenv/config";
import http from "node:http";
import { createApp } from "./app";
import { loadConfig } from "./config";
import { connectToMongo } from "./db/mongo";
import { createMongoDb } from "./db/repos";
import { getRedis } from "./db/redis";
import { createLogger, getLogger } from "./logger";
import { enqueueJob } from "./queueProducer";
import { bootstrap } from "./services/bootstrap";
import { initPlatformSocket } from "./socket/platform";
import { TokenService } from "./security/tokens";

async function main(): Promise<void> {
  const config = loadConfig();
  createLogger(config.LOG_LEVEL);
  const log = getLogger();

  if (
    config.JWT_SECRET === "dev-only-insecure-jwt-secret-change-me" ||
    config.SECRET_ENCRYPTION_KEY ===
      "0000000000000000000000000000000000000000000000000000000000000000"
  ) {
    log.warn(
      "running with development default secrets — set JWT_SECRET and SECRET_ENCRYPTION_KEY before production use",
    );
  }

  // MongoDB is required. Retry briefly for slow container startups.
  let connected = false;
  for (let attempt = 1; attempt <= 5 && !connected; attempt++) {
    try {
      await connectToMongo(config.MONGODB_URI);
      connected = true;
    } catch (err) {
      log.warn(
        { attempt, err: (err as Error).message },
        "MongoDB not ready, retrying",
      );
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (!connected) {
    log.error("could not connect to MongoDB — exiting");
    process.exit(1);
  }

  const db = createMongoDb();
  await bootstrap(db, config);

  // Redis-backed job producer (webhooks, CI sync, security scans). The
  // broker is optional at boot; when it is down, enqueues reject loudly
  // rather than silently dropping work.
  const { app } = createApp({ db, config, enqueue: enqueueJob });
  const server = http.createServer(app);
  const tokens = new TokenService(config);

  initPlatformSocket(server, db, tokens, config);

  // Redis is optional at boot (health reports it as disconnected).
  getRedis();

  server.listen(config.API_PORT, () => {
    log.info(
      { port: config.API_PORT },
      "Pre-Mortem AI API listening (docs at /api-docs)",
    );
  });

  const shutdown = async (signal: string) => {
    log.info({ signal }, "shutting down");
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  getLogger().fatal({ err }, "fatal startup error");
  process.exit(1);
});
