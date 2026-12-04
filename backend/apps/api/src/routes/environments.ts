import { Router } from "express";
import { z } from "zod";
import {
  createEnvironmentSchema,
  environmentQuerySchema,
  paginationSchema,
  toPagination,
  updateEnvironmentSchema,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { EnvironmentService } from "../services/environmentService";

const createEnvironmentBody = createEnvironmentSchema.extend({
  projectId: z.string().min(1).max(64),
});

export function createEnvironmentsRouter(deps: {
  environments: EnvironmentService;
  audit: AuditService;
}): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission(deps.audit, "environment:read"),
    validate(environmentQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof environmentQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.environments.list(
        req.auth!.tenantId,
        toPagination(query),
        { projectId: query.projectId, kind: query.kind },
        { id: req.auth!.userId, email: req.auth!.email, role: req.auth!.role },
      );
      res.json(result);
    }),
  );

  router.post(
    "/",
    requirePermission(deps.audit, "environment:write"),
    validate(createEnvironmentBody, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof createEnvironmentBody>;
      const { projectId, ...envInput } = body;
      const env = await deps.environments.create(
        req.auth!.tenantId,
        projectId,
        envInput,
        { id: req.auth!.userId, email: req.auth!.email, role: req.auth!.role },
      );
      res.status(201).json(env);
    }),
  );

  router.get(
    "/:environmentId",
    requirePermission(deps.audit, "environment:read"),
    asyncHandler(async (req, res) => {
      const env = await deps.environments.get(
        req.auth!.tenantId,
        req.params.environmentId,
        { id: req.auth!.userId, email: req.auth!.email, role: req.auth!.role },
      );
      res.json(env);
    }),
  );

  router.patch(
    "/:environmentId",
    requirePermission(deps.audit, "environment:write"),
    validate(updateEnvironmentSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof updateEnvironmentSchema>;
      const env = await deps.environments.update(
        req.auth!.tenantId,
        req.params.environmentId,
        body,
        { id: req.auth!.userId, email: req.auth!.email, role: req.auth!.role },
      );
      res.json(env);
    }),
  );

  router.delete(
    "/:environmentId",
    requirePermission(deps.audit, "environment:write"),
    asyncHandler(async (req, res) => {
      await deps.environments.remove(
        req.auth!.tenantId,
        req.params.environmentId,
        { id: req.auth!.userId, email: req.auth!.email, role: req.auth!.role },
      );
      res.status(204).end();
    }),
  );

  return router;
}
