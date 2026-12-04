import { Router } from "express";
import { updateClassificationPolicySchema } from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { ClassificationService } from "../services/classificationService";

export function createSettingsRouter(deps: {
  classifications: ClassificationService;
  audit: AuditService;
}): Router {
  const router = Router();

  router.get(
    "/classifications",
    requirePermission(deps.audit, "settings:read"),
    asyncHandler(async (req, res) => {
      const policy = await deps.classifications.getPolicy(req.auth!.tenantId);
      res.json({ rules: policy });
    }),
  );

  router.put(
    "/classifications",
    requirePermission(deps.audit, "settings:write"),
    validate(updateClassificationPolicySchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as Parameters<ClassificationService["updatePolicy"]>[1];
      const policy = await deps.classifications.updatePolicy(
        req.auth!.tenantId,
        body,
        { id: req.auth!.userId, email: req.auth!.email },
      );
      res.json({ rules: policy });
    }),
  );

  return router;
}
