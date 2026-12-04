import { Router } from "express";
import { z } from "zod";
import {
  paginationSchema,
  riskAcceptanceDecisionSchema,
  riskAcceptanceRequestSchema,
  securityFindingQuerySchema,
  securityFindingUpdateSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { SecurityFindingService } from "../services/securityFindingService";

/**
 * Security Command Center findings API (B3) with Part B lifecycle:
 * assignment, remediation notes and the risk-acceptance approval workflow.
 * Findings are read-only except for lifecycle transitions, which are
 * audited and require security:write. Everything is tenant-scoped by the
 * authenticated context; the overview endpoint feeds the dashboard (B4).
 *
 * WONT_FIX/FALSE_POSITIVE transitions are only reachable through the
 * risk-acceptance workflow — a plain PATCH can never silently accept a
 * risk without an approver's decision.
 */
export function createSecurityFindingsRouter(deps: {
  securityFindings: SecurityFindingService;
  audit: AuditService;
}): Router {
  const router = Router();
  const actor = (req: { auth?: { userId: string; email: string } }) => ({
    id: req.auth!.userId,
    email: req.auth!.email,
  });

  router.get(
    "/security/overview",
    requirePermission(deps.audit, "security:read"),
    asyncHandler(async (req, res) => {
      res.json(await deps.securityFindings.metrics(req.auth!.tenantId));
    }),
  );

  router.get(
    "/security/findings",
    requirePermission(deps.audit, "security:read"),
    validate(securityFindingQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof securityFindingQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.securityFindings.list(
        req.auth!.tenantId,
        toPagination(query),
        query,
      );
      res.json(result);
    }),
  );

  router.get(
    "/security/findings/:findingId",
    requirePermission(deps.audit, "security:read"),
    asyncHandler(async (req, res) => {
      const dto = await deps.securityFindings.get(
        req.auth!.tenantId,
        req.params.findingId,
      );
      res.json(dto);
    }),
  );

  router.patch(
    "/security/findings/:findingId",
    requirePermission(deps.audit, "security:write"),
    validate(securityFindingUpdateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof securityFindingUpdateSchema>;
      const svc = deps.securityFindings;
      let dto;
      // Status transitions (OPEN/CONFIRMED/FIXED only — accepted risks go
      // through the approval workflow below).
      if (body.status !== undefined) {
        dto = await svc.updateStatus(
          req.auth!.tenantId,
          req.params.findingId,
          body.status,
          actor(req),
        );
      }
      // Assignment (Part B): null/"" clears the assignment.
      if (body.assignedTo !== undefined) {
        dto = await svc.assign(
          req.auth!.tenantId,
          req.params.findingId,
          body.assignedTo === "" ? null : body.assignedTo,
          actor(req),
        );
      }
      // Remediation tracking (Part B).
      if (body.remediationNote !== undefined) {
        dto = await svc.setRemediation(
          req.auth!.tenantId,
          req.params.findingId,
          body.remediationNote,
          actor(req),
        );
      }
      if (!dto) {
        // Nothing requested — the zod schema allows an empty PATCH; reflect
        // the current state instead of failing.
        dto = await svc.get(req.auth!.tenantId, req.params.findingId);
      }
      res.json(dto);
    }),
  );

  router.post(
    "/security/findings/:findingId/risk-acceptance",
    requirePermission(deps.audit, "security:write"),
    validate(riskAcceptanceRequestSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof riskAcceptanceRequestSchema>;
      const dto = await deps.securityFindings.requestRiskAcceptance(
        req.auth!.tenantId,
        req.params.findingId,
        {
          status: body.status,
          reason: body.reason,
          expiresAt: new Date(body.expiresAt),
        },
        actor(req),
      );
      res.status(201).json(dto);
    }),
  );

  router.post(
    "/security/findings/:findingId/risk-acceptance/decision",
    requirePermission(deps.audit, "security:write"),
    validate(riskAcceptanceDecisionSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof riskAcceptanceDecisionSchema>;
      const dto = await deps.securityFindings.decideRiskAcceptance(
        req.auth!.tenantId,
        req.params.findingId,
        { decision: body.decision, note: body.note },
        actor(req),
      );
      res.json(dto);
    }),
  );

  return router;
}
