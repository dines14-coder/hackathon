import { Router } from "express";
import { asyncHandler } from "../errors";
import { AuditService } from "../services/auditService";
import { Db } from "../repos";
import { TokenService } from "../security/tokens";

export function createMeRouter(deps: {
  db: Db;
  tokens: TokenService;
  audit: AuditService;
}): Router {
  const router = Router();

  router.get(
    "/me",
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const user = await deps.db.users.findById(auth.userId);
      if (!user) throw new Error("authenticated user missing from database");
      const membership = await deps.db.memberships.findByUserAndTenant(
        auth.userId,
        auth.tenantId,
      );
      const tenant = await deps.db.tenants.findById(auth.tenantId);
      res.json({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          status: user.status,
          role: membership?.role,
          permissions: [...auth.permissions],
          tenantId: auth.tenantId,
          tenantName: tenant?.name ?? "Unknown",
        },
      });
    }),
  );

  return router;
}
