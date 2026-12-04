import { Router } from "express";
import { z } from "zod";
import {
  paginationSchema,
  pipelineCreateSchema,
  pipelineDefinitionSchema,
  pipelineQuerySchema,
  pipelineUpdateSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { PipelineActor, PipelineService } from "../services/pipelineService";

export function createPipelinesRouter(deps: {
  pipelines: PipelineService;
  audit: AuditService;
}): Router {
  const router = Router();

  const actor = (req: { auth?: { userId: string; email: string; role: string } }): PipelineActor => ({
    id: req.auth!.userId,
    email: req.auth!.email,
    role: req.auth!.role,
  });

  router.get(
    "/",
    requirePermission(deps.audit, "pipeline:read"),
    validate(pipelineQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof pipelineQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.pipelines.list(
        req.auth!.tenantId,
        toPagination(query),
        { q: query.q, status: query.status, projectId: query.projectId },
        actor(req),
      );
      res.json(result);
    }),
  );

  router.post(
    "/",
    requirePermission(deps.audit, "pipeline:write"),
    validate(pipelineCreateSchema, "body"),
    asyncHandler(async (req, res) => {
      const created = await deps.pipelines.create(
        req.auth!.tenantId,
        req.body as z.infer<typeof pipelineCreateSchema>,
        actor(req),
      );
      res.status(201).json(created);
    }),
  );

  /** Builder preview: structural validation (no provider checks). */
  router.post(
    "/validate",
    requirePermission(deps.audit, "pipeline:read"),
    validate(z.object({ definition: pipelineDefinitionSchema }), "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as { definition: z.infer<typeof pipelineDefinitionSchema> };
      const issues = deps.pipelines.validate(body.definition);
      res.json({ valid: issues.length === 0, issues });
    }),
  );

  router.get(
    "/:pipelineId",
    requirePermission(deps.audit, "pipeline:read"),
    asyncHandler(async (req, res) => {
      const dto = await deps.pipelines.get(req.auth!.tenantId, req.params.pipelineId, actor(req));
      res.json(dto);
    }),
  );

  router.patch(
    "/:pipelineId",
    requirePermission(deps.audit, "pipeline:write"),
    validate(pipelineUpdateSchema, "body"),
    asyncHandler(async (req, res) => {
      const dto = await deps.pipelines.update(
        req.auth!.tenantId,
        req.params.pipelineId,
        req.body as z.infer<typeof pipelineUpdateSchema>,
        actor(req),
      );
      res.json(dto);
    }),
  );

  router.post(
    "/:pipelineId/publish",
    requirePermission(deps.audit, "pipeline:write"),
    asyncHandler(async (req, res) => {
      const dto = await deps.pipelines.publish(
        req.auth!.tenantId,
        req.params.pipelineId,
        actor(req),
      );
      res.json(dto);
    }),
  );

  router.post(
    "/:pipelineId/duplicate",
    requirePermission(deps.audit, "pipeline:write"),
    asyncHandler(async (req, res) => {
      const dto = await deps.pipelines.duplicate(
        req.auth!.tenantId,
        req.params.pipelineId,
        actor(req),
      );
      res.status(201).json(dto);
    }),
  );

  router.post(
    "/:pipelineId/archive",
    requirePermission(deps.audit, "pipeline:write"),
    asyncHandler(async (req, res) => {
      const dto = await deps.pipelines.archive(
        req.auth!.tenantId,
        req.params.pipelineId,
        actor(req),
      );
      res.json(dto);
    }),
  );

  router.delete(
    "/:pipelineId",
    requirePermission(deps.audit, "pipeline:write"),
    asyncHandler(async (req, res) => {
      await deps.pipelines.remove(req.auth!.tenantId, req.params.pipelineId, actor(req));
      res.status(204).end();
    }),
  );

  router.get(
    "/:pipelineId/versions",
    requirePermission(deps.audit, "pipeline:read"),
    validate(paginationSchema, "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof paginationSchema>;
      const result = await deps.pipelines.history(
        req.auth!.tenantId,
        req.params.pipelineId,
        toPagination(query),
        actor(req),
      );
      res.json(result);
    }),
  );

  return router;
}
