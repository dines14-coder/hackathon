import { Request, Router } from "express";
import { z } from "zod";
import {
  incidentCommentSchema,
  incidentCreateSchema,
  incidentEvidenceSchema,
  incidentQuerySchema,
  incidentUpdateSchema,
  paginationSchema,
  rootCauseSchema,
  rootCauseUpdateSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { IncidentActor, IncidentService } from "../services/incidentService";

/**
 * Phase 6 Module 3 — incident management. Reads require monitoring:read;
 * mutations require alert:write (incidents are the operational response
 * layer of the alerting system). All operations are tenant-scoped and
 * timeline-recorded inside the service.
 */
export function createIncidentsRouter(deps: {
  incidents: IncidentService;
  audit: AuditService;
}): Router {
  const router = Router();

  const actor = (req: Request): IncidentActor => ({
    id: req.auth!.userId,
    email: req.auth!.email,
    role: req.auth!.role,
  });

  router.get(
    "/",
    requirePermission(deps.audit, "monitoring:read"),
    validate(incidentQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof incidentQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.incidents.list(
        req.auth!.tenantId,
        toPagination(query),
        {
          projectId: query.projectId,
          status: query.status,
          severity: query.severity,
          source: query.source,
          q: query.q,
        },
      );
      res.json(result);
    }),
  );

  router.post(
    "/",
    requirePermission(deps.audit, "alert:write"),
    validate(incidentCreateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof incidentCreateSchema>;
      const incident = await deps.incidents.create(
        req.auth!.tenantId,
        body,
        actor(req),
      );
      res.status(201).json(incident);
    }),
  );

  router.get(
    "/:incidentId",
    requirePermission(deps.audit, "monitoring:read"),
    asyncHandler(async (req, res) => {
      const incident = await deps.incidents.get(
        req.auth!.tenantId,
        req.params.incidentId,
      );
      res.json(incident);
    }),
  );

  router.patch(
    "/:incidentId",
    requirePermission(deps.audit, "alert:write"),
    validate(incidentUpdateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof incidentUpdateSchema>;
      const incident = await deps.incidents.update(
        req.auth!.tenantId,
        req.params.incidentId,
        body,
        actor(req),
      );
      res.json(incident);
    }),
  );

  router.post(
    "/:incidentId/comments",
    requirePermission(deps.audit, "alert:write"),
    validate(incidentCommentSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof incidentCommentSchema>;
      const incident = await deps.incidents.addComment(
        req.auth!.tenantId,
        req.params.incidentId,
        body.body,
        actor(req),
      );
      res.json(incident);
    }),
  );

  router.post(
    "/:incidentId/evidence",
    requirePermission(deps.audit, "alert:write"),
    validate(incidentEvidenceSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof incidentEvidenceSchema>;
      const incident = await deps.incidents.addEvidence(
        req.auth!.tenantId,
        req.params.incidentId,
        body,
        actor(req),
      );
      res.json(incident);
    }),
  );

  router.post(
    "/:incidentId/root-causes",
    requirePermission(deps.audit, "alert:write"),
    validate(rootCauseSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof rootCauseSchema>;
      const incident = await deps.incidents.addRootCause(
        req.auth!.tenantId,
        req.params.incidentId,
        body,
        actor(req),
      );
      res.json(incident);
    }),
  );

  router.patch(
    "/:incidentId/root-causes/:rootCauseId",
    requirePermission(deps.audit, "alert:write"),
    validate(rootCauseUpdateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof rootCauseUpdateSchema>;
      const incident = await deps.incidents.updateRootCause(
        req.auth!.tenantId,
        req.params.incidentId,
        req.params.rootCauseId,
        body,
        actor(req),
      );
      res.json(incident);
    }),
  );

  return router;
}
