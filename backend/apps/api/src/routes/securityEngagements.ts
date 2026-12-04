import { Router } from "express";
import { z } from "zod";
import {
  paginationSchema,
  securityEngagementCreateSchema,
  securityEngagementQuerySchema,
  securityEngagementUpdateSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { SecurityWorkspaceService } from "../services/securityWorkspaceService";

/**
 * Part B — Security Workspace engagements. A bounded security activity
 * against one product; scans attach via `engagementId`. Reads require
 * security:read, mutations security:write; everything is tenant-scoped.
 * Roll-up metrics (scan count, open findings) come from persisted records.
 */
export function createSecurityEngagementsRouter(deps: {
  workspace: SecurityWorkspaceService;
  audit: AuditService;
}): Router {
  const router = Router();
  const actor = (req: { auth?: { userId: string; email: string } }) => ({
    id: req.auth!.userId,
    email: req.auth!.email,
  });

  router.get(
    "/security/engagements",
    requirePermission(deps.audit, "security:read"),
    validate(securityEngagementQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof securityEngagementQuerySchema> &
        z.infer<typeof paginationSchema>;
      res.json(
        await deps.workspace.listEngagements(
          req.auth!.tenantId,
          toPagination(query),
          query,
        ),
      );
    }),
  );

  router.post(
    "/security/engagements",
    requirePermission(deps.audit, "security:write"),
    validate(securityEngagementCreateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof securityEngagementCreateSchema>;
      const dto = await deps.workspace.createEngagement(
        req.auth!.tenantId,
        body,
        actor(req),
      );
      res.status(201).json(dto);
    }),
  );

  router.get(
    "/security/engagements/:engagementId",
    requirePermission(deps.audit, "security:read"),
    asyncHandler(async (req, res) => {
      res.json(
        await deps.workspace.getEngagement(req.auth!.tenantId, req.params.engagementId),
      );
    }),
  );

  router.patch(
    "/security/engagements/:engagementId",
    requirePermission(deps.audit, "security:write"),
    validate(securityEngagementUpdateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof securityEngagementUpdateSchema>;
      res.json(
        await deps.workspace.updateEngagement(
          req.auth!.tenantId,
          req.params.engagementId,
          body,
          actor(req),
        ),
      );
    }),
  );

  router.delete(
    "/security/engagements/:engagementId",
    requirePermission(deps.audit, "security:write"),
    asyncHandler(async (req, res) => {
      await deps.workspace.deleteEngagement(
        req.auth!.tenantId,
        req.params.engagementId,
        actor(req),
      );
      res.status(204).end();
    }),
  );

  return router;
}
