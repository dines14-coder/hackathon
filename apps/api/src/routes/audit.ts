import { Router } from "express";
import { z } from "zod";
import { AUDIT_OUTCOMES, paginationSchema, toPagination } from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";

const auditQuerySchema = paginationSchema.extend({
  action: z.string().trim().max(100).optional(),
  resourceType: z.string().trim().max(60).optional(),
  outcome: z.enum(AUDIT_OUTCOMES).optional(),
  actorEmail: z.string().trim().max(254).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export function createAuditRouter(deps: { audit: AuditService }): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission(deps.audit, "audit:read"),
    validate(auditQuerySchema, "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof auditQuerySchema>;
      const result = await deps.audit.list(
        req.auth!.tenantId,
        toPagination(query),
        {
          action: query.action,
          resourceType: query.resourceType,
          outcome: query.outcome,
          actorEmail: query.actorEmail,
          from: query.from,
          to: query.to,
        },
      );
      res.json(result);
    }),
  );

  return router;
}
