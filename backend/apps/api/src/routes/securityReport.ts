import { Router } from "express";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { AuditService } from "../services/auditService";
import { SecurityWorkspaceService } from "../services/securityWorkspaceService";

/**
 * Part B — Security Workspace report. A snapshot computed exclusively from
 * persisted products, engagements, scans and findings — the API never
 * executes scanners or fabricates numbers here. Requires security:read.
 */
export function createSecurityReportRouter(deps: {
  workspace: SecurityWorkspaceService;
  audit: AuditService;
}): Router {
  const router = Router();

  router.get(
    "/security/report",
    requirePermission(deps.audit, "security:read"),
    asyncHandler(async (req, res) => {
      res.json(await deps.workspace.report(req.auth!.tenantId));
    }),
  );

  return router;
}
