import { Router } from "express";
import { z } from "zod";
import {
  paginationSchema,
  securityNotificationQuerySchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { SecurityNotificationService } from "../services/notificationService";

/**
 * Security notification outbox API (B7) — read-only.
 *
 * Notifications are produced by server-side event hooks and sweeps only;
 * there is no create route. Entries show their honest delivery state:
 * PENDING (recorded, not delivered), SENT (provider accepted the email),
 * FAILED (terminal, with the last error). Nothing here ever contains
 * secret contents.
 */
export function createSecurityNotificationsRouter(deps: {
  notifications: SecurityNotificationService;
  audit: AuditService;
}): Router {
  const router = Router();

  router.get(
    "/security/notifications",
    requirePermission(deps.audit, "security:read"),
    validate(securityNotificationQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<
        typeof securityNotificationQuerySchema
      > &
        z.infer<typeof paginationSchema>;
      const result = await deps.notifications.list(
        req.auth!.tenantId,
        toPagination(query),
        {
          status: query.status,
          eventType: query.eventType,
        },
      );
      res.json(result);
    }),
  );

  router.get(
    "/security/notifications/:notificationId",
    requirePermission(deps.audit, "security:read"),
    asyncHandler(async (req, res) => {
      const dto = await deps.notifications.get(
        req.auth!.tenantId,
        req.params.notificationId,
      );
      res.json(dto);
    }),
  );

  return router;
}
