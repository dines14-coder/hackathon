import { Router } from "express";
import { z } from "zod";
import {
  logIngestSchema,
  logQuerySchema,
  paginationSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { LogService } from "../services/logService";

/**
 * Phase 6 Module 2 — centralized log ingestion and search. Ingestion
 * redacts sensitive content server-side before persistence; search is
 * always scoped to the caller's tenant.
 */
export function createLogsRouter(deps: {
  logs: LogService;
  audit: AuditService;
}): Router {
  const router = Router();

  router.post(
    "/ingest",
    requirePermission(deps.audit, "monitoring:write"),
    validate(logIngestSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof logIngestSchema>;
      const result = await deps.logs.ingest(req.auth!.tenantId, body);
      res.status(201).json(result);
    }),
  );

  router.get(
    "/",
    requirePermission(deps.audit, "monitoring:read"),
    validate(logQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof logQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.logs.search(
        req.auth!.tenantId,
        toPagination(query),
        {
          projectId: query.projectId,
          environmentId: query.environmentId,
          service: query.service,
          severity: query.severity,
          from: query.from,
          to: query.to,
          requestId: query.requestId,
          correlationId: query.correlationId,
          q: query.q,
        },
      );
      res.json(result);
    }),
  );

  // Request-centric view (specific route registered before /:logId).
  router.get(
    "/by-request/:requestId",
    requirePermission(deps.audit, "monitoring:read"),
    asyncHandler(async (req, res) => {
      const entries = await deps.logs.byRequestId(
        req.auth!.tenantId,
        req.params.requestId,
      );
      res.json({ items: entries });
    }),
  );

  router.get(
    "/:logId",
    requirePermission(deps.audit, "monitoring:read"),
    asyncHandler(async (req, res) => {
      const entry = await deps.logs.get(req.auth!.tenantId, req.params.logId);
      res.json(entry);
    }),
  );

  return router;
}
