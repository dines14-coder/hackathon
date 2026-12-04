import { NextFunction, Request, Response } from "express";
import { permissionsForRoles } from "@premortem/shared";
import { ApiError } from "../errors";
import { Db } from "../repos";
import { TokenService } from "../security/tokens";
import { AuthContext } from "./requestContext";

/**
 * Bearer-token authentication. The token proves identity; the DB remains the
 * source of truth for role, membership and account status. Tenant scope comes
 * from the verified session — never from client input.
 */
export function createAuthenticate(db: Db, tokens: TokenService) {
  return async (
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const header = req.headers.authorization;
      if (!header?.startsWith("Bearer ")) {
        throw ApiError.unauthorized();
      }
      const claims = tokens.verifyAccessToken(header.slice("Bearer ".length));
      const membership = await db.memberships.findByUserAndTenant(
        claims.sub,
        claims.tenantId,
      );
      if (!membership) {
        throw ApiError.unauthorized("Session is no longer valid");
      }
      const user = await db.users.findById(claims.sub);
      if (!user || user.status === "SUSPENDED") {
        throw ApiError.unauthorized("Account is unavailable");
      }
      // Revocation is enforced per request: logout, password change and
      // session-family revocation invalidate the access token immediately.
      const session = await db.sessions.findById(claims.sid);
      if (
        !session ||
        session.revokedAt ||
        session.expiresAt.getTime() < Date.now()
      ) {
        throw ApiError.unauthorized("Session is no longer valid");
      }
      const auth: AuthContext = {
        userId: user.id,
        email: user.email,
        tenantId: membership.tenantId,
        role: membership.role,
        sessionId: claims.sid,
        permissions: permissionsForRoles([membership.role]),
      };
      req.auth = auth;
      next();
    } catch (err) {
      if (err instanceof ApiError) {
        next(err);
        return;
      }
      next(ApiError.unauthorized());
    }
  };
}
