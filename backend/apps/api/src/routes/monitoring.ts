import { Router } from "express";
import { z } from "zod";
import {
  ExecutionStatus,
  healthQuerySchema,
  monitoringIngestSchema,
  monitoringQuerySchema,
  paginationSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { MonitoringService } from "../services/monitoringService";

/**
 * Phase 6 Module 1 & 5 — application monitoring and read-only workflow
 * observability. Ingestion accepts real samples only (project membership is
 * validated inside the tenant); all reads are tenant-scoped by the session.
 */
export function createMonitoringRouter(deps: {
  monitoring: MonitoringService;
  audit: AuditService;
}): Router {
  const router = Router();

  router.post(
    "/events",
    requirePermission(deps.audit, "monitoring:write"),
    validate(monitoringIngestSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof monitoringIngestSchema>;
      const result = await deps.monitoring.ingest(req.auth!.tenantId, body);
      res.status(201).json(result);
    }),
  );

  router.get(
    "/health",
    requirePermission(deps.audit, "monitoring:read"),
    validate(healthQuerySchema, "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof healthQuerySchema>;
      const items = await deps.monitoring.currentHealth(req.auth!.tenantId, {
        projectId: query.projectId,
        environmentId: query.environmentId,
        service: query.service,
        status: query.status,
      });
      res.json({ items });
    }),
  );

  router.get(
    "/history",
    requirePermission(deps.audit, "monitoring:read"),
    validate(monitoringQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof monitoringQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.monitoring.history(
        req.auth!.tenantId,
        toPagination(query),
        {
          projectId: query.projectId,
          environmentId: query.environmentId,
          service: query.service,
          metric: query.metric,
          from: query.from,
          to: query.to,
        },
      );
      res.json(result);
    }),
  );

  router.get(
    "/services/:service",
    requirePermission(deps.audit, "monitoring:read"),
    validate(paginationSchema, "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof paginationSchema>;
      const detail = await deps.monitoring.serviceDetail(
        req.auth!.tenantId,
        req.params.service,
        toPagination(query),
      );
      res.json(detail);
    }),
  );

  router.get(
    "/workflows",
    requirePermission(deps.audit, "monitoring:read"),
    validate(paginationSchema, "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof paginationSchema> & {
        projectId?: string;
        status?: ExecutionStatus;
      };
      const result = await deps.monitoring.workflows(
        req.auth!.tenantId,
        toPagination(query),
        { projectId: query.projectId, status: query.status },
      );
      res.json(result);
    }),
  );

  router.get(
    "/workflows/:executionId",
    requirePermission(deps.audit, "monitoring:read"),
    asyncHandler(async (req, res) => {
      const execution = await deps.monitoring.workflowDetail(
        req.auth!.tenantId,
        req.params.executionId,
      );
      res.json(execution);
    }),
  );

  router.get(
    "/deployments/status",
    requirePermission(deps.audit, "monitoring:read"),
    asyncHandler(async (_req, res) => {
      res.json(deps.monitoring.deploymentStatus());
    }),
  );

  return router;
}
