import { Request, Router } from "express";
import { z } from "zod";
import {
  AlertStatus,
  alertAcknowledgeSchema,
  alertQuerySchema,
  alertRuleCreateSchema,
  alertRuleUpdateSchema,
  alertSuppressSchema,
  paginationSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { AlertService } from "../services/alertService";
import { IncidentActor } from "../services/incidentService";

/**
 * Phase 6 Module 6 — alert rules, firing alerts, acknowledgment,
 * suppression and notification delivery history. Rule mutations require
 * alert:write; reads require alert:read.
 */
export function createAlertsRouter(deps: {
  alerts: AlertService;
  audit: AuditService;
}): Router {
  const router = Router();

  const actor = (req: Request): IncidentActor => ({
    id: req.auth!.userId,
    email: req.auth!.email,
    role: req.auth!.role,
  });

  // -- Rules ----------------------------------------------------------------

  router.get(
    "/rules",
    requirePermission(deps.audit, "alert:read"),
    validate(paginationSchema, "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof paginationSchema> & {
        projectId?: string;
        enabled?: string;
      };
      const result = await deps.alerts.listRules(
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
    "/rules",
    requirePermission(deps.audit, "alert:write"),
    validate(alertRuleCreateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof alertRuleCreateSchema>;
      const rule = await deps.alerts.createRule(req.auth!.tenantId, body, actor(req));
      res.status(201).json(rule);
    }),
  );

  router.get(
    "/rules/:ruleId",
    requirePermission(deps.audit, "alert:read"),
    asyncHandler(async (req, res) => {
      const rule = await deps.alerts.getRule(req.auth!.tenantId, req.params.ruleId);
      res.json(rule);
    }),
  );

  router.patch(
    "/rules/:ruleId",
    requirePermission(deps.audit, "alert:write"),
    validate(alertRuleUpdateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof alertRuleUpdateSchema>;
      const rule = await deps.alerts.updateRule(
        req.auth!.tenantId,
        req.params.ruleId,
        body,
        actor(req),
      );
      res.json(rule);
    }),
  );

  router.delete(
    "/rules/:ruleId",
    requirePermission(deps.audit, "alert:write"),
    asyncHandler(async (req, res) => {
      await deps.alerts.removeRule(req.auth!.tenantId, req.params.ruleId, actor(req));
      res.status(204).end();
    }),
  );

  // -- Alerts ---------------------------------------------------------------

  router.get(
    "/",
    requirePermission(deps.audit, "alert:read"),
    validate(alertQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof alertQuerySchema> &
        z.infer<typeof paginationSchema>;
      // Default view: active alerts (FIRING/ACKNOWLEDGED/SUPPRESSED).
      const statuses: AlertStatus[] | undefined = query.status
        ? [query.status]
        : query.includeResolved
          ? undefined
          : ["FIRING", "ACKNOWLEDGED", "SUPPRESSED"];
      const result = await deps.alerts.listAlerts(
        req.auth!.tenantId,
        toPagination(query),
        {
          projectId: query.projectId,
          ruleId: query.ruleId,
          statuses,
          severity: query.severity,
        },
      );
      res.json(result);
    }),
  );

  router.get(
    "/:alertId",
    requirePermission(deps.audit, "alert:read"),
    asyncHandler(async (req, res) => {
      const alert = await deps.alerts.getAlert(req.auth!.tenantId, req.params.alertId);
      res.json(alert);
    }),
  );

  router.post(
    "/:alertId/acknowledge",
    requirePermission(deps.audit, "alert:write"),
    validate(alertAcknowledgeSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof alertAcknowledgeSchema>;
      const alert = await deps.alerts.acknowledge(
        req.auth!.tenantId,
        req.params.alertId,
        body.note,
        actor(req),
      );
      res.json(alert);
    }),
  );

  router.post(
    "/:alertId/suppress",
    requirePermission(deps.audit, "alert:write"),
    validate(alertSuppressSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof alertSuppressSchema>;
      const alert = await deps.alerts.suppress(
        req.auth!.tenantId,
        req.params.alertId,
        body.durationSeconds,
        actor(req),
      );
      res.json(alert);
    }),
  );

  router.get(
    "/:alertId/deliveries",
    requirePermission(deps.audit, "alert:read"),
    asyncHandler(async (req, res) => {
      const deliveries = await deps.alerts.listDeliveries(
        req.auth!.tenantId,
        req.params.alertId,
      );
      res.json({ items: deliveries });
    }),
  );

  return router;
}
