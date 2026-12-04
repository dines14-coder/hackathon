import { Router } from "express";
import { z } from "zod";
import {
  paginationSchema,
  securityScanCreateSchema,
  securityScanQuerySchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import {
  SecurityScanActor,
  SecurityScanService,
} from "../services/securityScanService";

/**
 * Security Command Center scan API (B2). Creating a scan enqueues work for
 * isolated scan workers — the API process never executes scanner binaries.
 * All reads are tenant-scoped; findings are exposed through the findings API
 * (B3), never from scan records.
 */
export function createSecurityScansRouter(deps: {
  securityScans: SecurityScanService;
  audit: AuditService;
}): Router {
  const router = Router();

  const actor = (req: {
    auth?: { userId: string; email: string; role: string };
  }): SecurityScanActor => ({
    id: req.auth!.userId,
    email: req.auth!.email,
    role: req.auth!.role,
  });

  router.post(
    "/security/scans",
    requirePermission(deps.audit, "security:write"),
    validate(securityScanCreateSchema, "body"),
    asyncHandler(async (req, res) => {
      const dto = await deps.securityScans.request(
        req.auth!.tenantId,
        req.body as z.infer<typeof securityScanCreateSchema>,
        actor(req),
      );
      res.status(201).json(dto);
    }),
  );

  router.get(
    "/security/scans",
    requirePermission(deps.audit, "security:read"),
    validate(securityScanQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof securityScanQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.securityScans.list(
        req.auth!.tenantId,
        toPagination(query),
        query,
      );
      res.json(result);
    }),
  );

  router.get(
    "/security/scans/:scanId",
    requirePermission(deps.audit, "security:read"),
    asyncHandler(async (req, res) => {
      const dto = await deps.securityScans.get(req.auth!.tenantId, req.params.scanId);
      res.json(dto);
    }),
  );

  return router;
}
