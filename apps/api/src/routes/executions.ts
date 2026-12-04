import { Router } from "express";
import { z } from "zod";
import {
  executionCreateSchema,
  executionQuerySchema,
  paginationSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { ExecutionActor, ExecutionService } from "../services/executionService";

/**
 * Pipeline execution API (spec Task 4): manual trigger, history with tenant
 * scoping, per-execution status sync and cancellation. Execution is always
 * external-CI-driven — this API only starts and observes real provider runs.
 */
export function createExecutionsRouter(deps: {
  executions: ExecutionService;
  audit: AuditService;
}): Router {
  const router = Router();

  const actor = (req: { auth?: { userId: string; email: string; role: string } }): ExecutionActor => ({
    id: req.auth!.userId,
    email: req.auth!.email,
    role: req.auth!.role,
  });

  router.post(
    "/pipelines/:pipelineId/executions",
    requirePermission(deps.audit, "pipeline:write"),
    validate(executionCreateSchema, "body"),
    asyncHandler(async (req, res) => {
      const dto = await deps.executions.trigger(
        req.auth!.tenantId,
        req.params.pipelineId,
        req.body as z.infer<typeof executionCreateSchema>,
        actor(req),
      );
      res.status(201).json(dto);
    }),
  );

  router.get(
    "/pipelines/:pipelineId/executions",
    requirePermission(deps.audit, "pipeline:read"),
    validate(executionQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof executionQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.executions.list(
        req.auth!.tenantId,
        req.params.pipelineId,
        toPagination(query),
        { status: query.status },
      );
      res.json(result);
    }),
  );

  /** Cross-pipeline run history (dashboard deep links). */
  router.get(
    "/executions",
    requirePermission(deps.audit, "pipeline:read"),
    validate(executionQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof executionQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.executions.listAll(
        req.auth!.tenantId,
        toPagination(query),
        { status: query.status },
      );
      res.json(result);
    }),
  );

  router.get(
    "/executions/:executionId",
    requirePermission(deps.audit, "pipeline:read"),
    asyncHandler(async (req, res) => {
      const dto = await deps.executions.get(req.auth!.tenantId, req.params.executionId);
      res.json(dto);
    }),
  );

  /** Manual status refresh — real provider reads only, never fabricated. */
  router.post(
    "/executions/:executionId/sync",
    requirePermission(deps.audit, "pipeline:write"),
    asyncHandler(async (req, res) => {
      const dto = await deps.executions.sync(req.auth!.tenantId, req.params.executionId);
      res.json(dto);
    }),
  );

  router.post(
    "/executions/:executionId/cancel",
    requirePermission(deps.audit, "pipeline:write"),
    asyncHandler(async (req, res) => {
      const dto = await deps.executions.cancel(
        req.auth!.tenantId,
        req.params.executionId,
        actor(req),
      );
      res.json(dto);
    }),
  );

  return router;
}
