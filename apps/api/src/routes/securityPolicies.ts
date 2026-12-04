import { Router } from "express";
import { z } from "zod";
import {
  paginationSchema,
  securityGateEvaluateSchema,
  securityPolicyCreateSchema,
  securityPolicyUpdateSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { SecurityPolicyService } from "../services/securityPolicyService";
import { SecurityScanActor } from "../services/securityScanService";

/**
 * Security policy CRUD + release-gate evaluation API (B6).
 *
 * Evaluation is a pure server-side computation over persisted evidence; the
 * route exists so operators can preview a gate before a pipeline reaches
 * the DEPLOYMENT stage, but the returned verdict is informational — the
 * pipeline gate itself re-evaluates inside the ExecutionService and is the
 * only path that can block a release.
 */
const securityPolicyQuerySchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  enabled: z.enum(["true", "false"]).optional(),
});

export function createSecurityPoliciesRouter(deps: {
  securityPolicies: SecurityPolicyService;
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
    "/security/policies",
    requirePermission(deps.audit, "security:write"),
    validate(securityPolicyCreateSchema, "body"),
    asyncHandler(async (req, res) => {
      const dto = await deps.securityPolicies.create(
        req.auth!.tenantId,
        req.body as z.infer<typeof securityPolicyCreateSchema>,
        actor(req),
      );
      res.status(201).json(dto);
    }),
  );

  router.get(
    "/security/policies",
    requirePermission(deps.audit, "security:read"),
    validate(securityPolicyQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof securityPolicyQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.securityPolicies.list(
        req.auth!.tenantId,
        toPagination(query),
        {
          projectId: query.projectId,
          enabled: query.enabled === undefined ? undefined : query.enabled === "true",
        },
      );
      res.json(result);
    }),
  );

  router.post(
    "/security/gates/evaluate",
    requirePermission(deps.audit, "security:read"),
    validate(securityGateEvaluateSchema, "body"),
    asyncHandler(async (req, res) => {
      const dto = await deps.securityPolicies.evaluate(
        req.auth!.tenantId,
        req.body as z.infer<typeof securityGateEvaluateSchema>,
        actor(req),
      );
      res.json(dto);
    }),
  );

  router.get(
    "/security/policies/:policyId",
    requirePermission(deps.audit, "security:read"),
    asyncHandler(async (req, res) => {
      const dto = await deps.securityPolicies.get(req.auth!.tenantId, req.params.policyId);
      res.json(dto);
    }),
  );

  router.patch(
    "/security/policies/:policyId",
    requirePermission(deps.audit, "security:write"),
    validate(securityPolicyUpdateSchema, "body"),
    asyncHandler(async (req, res) => {
      const dto = await deps.securityPolicies.update(
        req.auth!.tenantId,
        req.params.policyId,
        req.body as z.infer<typeof securityPolicyUpdateSchema>,
        actor(req),
      );
      res.json(dto);
    }),
  );

  router.delete(
    "/security/policies/:policyId",
    requirePermission(deps.audit, "security:write"),
    asyncHandler(async (req, res) => {
      await deps.securityPolicies.delete(
        req.auth!.tenantId,
        req.params.policyId,
        actor(req),
      );
      res.status(204).end();
    }),
  );

  return router;
}
