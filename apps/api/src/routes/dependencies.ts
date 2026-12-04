import { Router } from "express";
import { z } from "zod";
import {
  checkQuerySchema,
  dependencyCreateSchema,
  dependencyQuerySchema,
  dependencyUpdateSchema,
  paginationSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { DependencyService } from "../services/dependencyService";

/**
 * Phase 6 Module 4 — dependency registry and health checks. URL targets are
 * SSRF-validated inside the service; checks run against real data sources
 * only (guarded HTTP, integration status) or report UNKNOWN when no
 * authorized collector is connected.
 */
export function createDependenciesRouter(deps: {
  dependencies: DependencyService;
  audit: AuditService;
}): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission(deps.audit, "monitoring:read"),
    validate(dependencyQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof dependencyQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.dependencies.list(
        req.auth!.tenantId,
        toPagination(query),
        {
          projectId: query.projectId,
          kind: query.kind,
          status: query.status,
        },
      );
      res.json(result);
    }),
  );

  router.post(
    "/",
    requirePermission(deps.audit, "monitoring:write"),
    validate(dependencyCreateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof dependencyCreateSchema>;
      const dependency = await deps.dependencies.create(req.auth!.tenantId, body);
      res.status(201).json(dependency);
    }),
  );

  router.get(
    "/:dependencyId",
    requirePermission(deps.audit, "monitoring:read"),
    asyncHandler(async (req, res) => {
      const dependency = await deps.dependencies.get(
        req.auth!.tenantId,
        req.params.dependencyId,
      );
      res.json(dependency);
    }),
  );

  router.patch(
    "/:dependencyId",
    requirePermission(deps.audit, "monitoring:write"),
    validate(dependencyUpdateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof dependencyUpdateSchema>;
      const dependency = await deps.dependencies.update(
        req.auth!.tenantId,
        req.params.dependencyId,
        body,
      );
      res.json(dependency);
    }),
  );

  router.delete(
    "/:dependencyId",
    requirePermission(deps.audit, "monitoring:write"),
    asyncHandler(async (req, res) => {
      await deps.dependencies.remove(req.auth!.tenantId, req.params.dependencyId);
      res.status(204).end();
    }),
  );

  /** On-demand health check (also runs on the worker sweep). */
  router.post(
    "/:dependencyId/check",
    requirePermission(deps.audit, "monitoring:write"),
    asyncHandler(async (req, res) => {
      const outcome = await deps.dependencies.checkDependency(
        req.auth!.tenantId,
        req.params.dependencyId,
      );
      res.json(outcome);
    }),
  );

  /** Failure history: most recent check results for one dependency. */
  router.get(
    "/:dependencyId/checks",
    requirePermission(deps.audit, "monitoring:read"),
    validate(checkQuerySchema, "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof checkQuerySchema>;
      const checks = await deps.dependencies.failureHistory(
        req.auth!.tenantId,
        req.params.dependencyId,
        query.limit,
      );
      res.json({ items: checks });
    }),
  );

  return router;
}
