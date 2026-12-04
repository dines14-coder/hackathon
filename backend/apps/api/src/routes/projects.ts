import { Router } from "express";
import { z } from "zod";
import {
  archiveProjectSchema,
  createProjectSchema,
  searchQuerySchema,
  toPagination,
  updateProjectSchema,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { ProjectService } from "../services/projectService";

export function createProjectsRouter(deps: {
  projects: ProjectService;
  audit: AuditService;
}): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission(deps.audit, "project:read"),
    validate(searchQuerySchema.extend({ status: z.enum(["ACTIVE", "ARCHIVED"]).optional() }), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof searchQuerySchema> & {
        status?: "ACTIVE" | "ARCHIVED";
      };
      const result = await deps.projects.list(
        req.auth!.tenantId,
        toPagination(query),
        { q: query.q, status: query.status },
      );
      res.json(result);
    }),
  );

  router.post(
    "/",
    requirePermission(deps.audit, "project:write"),
    validate(createProjectSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof createProjectSchema>;
      const project = await deps.projects.create(req.auth!.tenantId, body, {
        id: req.auth!.userId,
        email: req.auth!.email,
      });
      res.status(201).json(project);
    }),
  );

  router.get(
    "/:projectId",
    requirePermission(deps.audit, "project:read"),
    asyncHandler(async (req, res) => {
      const project = await deps.projects.get(
        req.auth!.tenantId,
        req.params.projectId,
      );
      res.json(project);
    }),
  );

  router.patch(
    "/:projectId",
    requirePermission(deps.audit, "project:write"),
    validate(updateProjectSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof updateProjectSchema>;
      const project = await deps.projects.update(
        req.auth!.tenantId,
        req.params.projectId,
        body,
        { id: req.auth!.userId, email: req.auth!.email },
      );
      res.json(project);
    }),
  );

  router.post(
    "/:projectId/archive",
    requirePermission(deps.audit, "project:write"),
    validate(archiveProjectSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof archiveProjectSchema>;
      const project = await deps.projects.setArchived(
        req.auth!.tenantId,
        req.params.projectId,
        body.archived,
        { id: req.auth!.userId, email: req.auth!.email },
      );
      res.json(project);
    }),
  );

  router.delete(
    "/:projectId",
    requirePermission(deps.audit, "project:delete"),
    asyncHandler(async (req, res) => {
      await deps.projects.remove(req.auth!.tenantId, req.params.projectId, {
        id: req.auth!.userId,
        email: req.auth!.email,
      });
      res.status(204).end();
    }),
  );

  return router;
}
