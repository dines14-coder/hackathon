import http from "node:http";
import { ExtendedError, Server, Socket } from "socket.io";
import { AppConfig } from "../config";
import { isMongoConnected } from "../db/mongo";
import { isRedisConnected } from "../db/redis";
import { getLogger } from "../logger";
import { Db } from "../repos";
import { TokenService } from "../security/tokens";

/**
 * Socket handshake authorization. The access token proves identity; the DB
 * remains the source of truth — membership, account status and session
 * revocation are re-checked exactly like the HTTP middleware, so suspended
 * users and revoked sessions cannot keep a live socket open.
 */
export function createSocketAuth(db: Db, tokens: TokenService) {
  return async (
    socket: Socket,
    next: (err?: ExtendedError) => void,
  ): Promise<void> => {
    try {
      const token = (socket.handshake.auth?.token as string) ?? "";
      if (!token) throw new Error("missing token");
      const claims = tokens.verifyAccessToken(token);
      const membership = await db.memberships.findByUserAndTenant(
        claims.sub,
        claims.tenantId,
      );
      if (!membership) throw new Error("membership invalid");
      const user = await db.users.findById(claims.sub);
      if (!user || user.status === "SUSPENDED") {
        throw new Error("account unavailable");
      }
      const session = await db.sessions.findById(claims.sid);
      if (
        !session ||
        session.revokedAt ||
        session.expiresAt.getTime() < Date.now()
      ) {
        throw new Error("session revoked");
      }
      socket.data.tenantId = claims.tenantId;
      socket.data.userId = claims.sub;
      next();
    } catch {
      next(new Error("authentication failed"));
    }
  };
}

/**
 * Real-time platform namespace. Clients authenticate with a valid access
 * token during the handshake; the server periodically broadcasts platform
 * health. Phase 1 provides the foundation — pipeline and deployment events
 * arrive with their phases.
 */
export function initPlatformSocket(
  server: http.Server,
  db: Db,
  tokens: TokenService,
  config: AppConfig,
): Server {
  const io = new Server(server, {
    path: "/socket.io",
    cors: { origin: config.corsOrigins },
  });
  const ns = io.of("/platform");

  ns.use(createSocketAuth(db, tokens));

  ns.on("connection", (socket) => {
    socket.join(`org:${socket.data.tenantId}`);
    getLogger().info({ userId: socket.data.userId }, "socket connected");
    socket.on("disconnect", () => {
      getLogger().info({ userId: socket.data.userId }, "socket disconnected");
    });
  });

  // Broadcast platform health every 30s (real probes only).
  setInterval(async () => {
    try {
      ns.emit("platform:health", {
        timestamp: new Date().toISOString(),
        mongo: isMongoConnected() ? "connected" : "disconnected",
        redis: (await isRedisConnected()) ? "connected" : "disconnected",
      });
    } catch {
      /* transient probe failures are ignored */
    }
  }, 30_000);

  return io;
}
