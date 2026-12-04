import { Router } from "express";
import { PLATFORM } from "@premortem/shared";
import { asyncHandler } from "../errors";
import { isMongoConnected } from "../db/mongo";
import { isRedisConnected } from "../db/redis";

export function createHealthRouter(probes?: {
  mongo: () => boolean;
  redis: () => Promise<boolean>;
}): Router {
  const router = Router();
  const startedAt = Date.now();
  const mongoProbe = probes?.mongo ?? isMongoConnected;
  const redisProbe = probes?.redis ?? isRedisConnected;

  router.get(
    "/",
    asyncHandler(async (_req, res) => {
      const mongo = mongoProbe() ? "connected" : "disconnected";
      const redis = (await redisProbe()) ? "connected" : "disconnected";
      const healthy = mongo === "connected";
      res.status(healthy ? 200 : 503).json({
        status: healthy ? "ok" : "degraded",
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
        mongo,
        redis,
        version: PLATFORM.VERSION,
      });
    }),
  );

  return router;
}
