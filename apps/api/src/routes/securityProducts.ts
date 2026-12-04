import { Router } from "express";
import { z } from "zod";
import {
  paginationSchema,
  securityProductCreateSchema,
  securityProductQuerySchema,
  securityProductUpdateSchema,
  toPagination,
} from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { SecurityWorkspaceService } from "../services/securityWorkspaceService";

/**
 * Part B — Security Workspace products (applications). DefectDojo-style
 * grouping unit for engagements, scans and findings. Reads require
 * security:read, mutations security:write; everything is tenant-scoped by
 * the authenticated context. Roll-up metrics (open findings, engagement
 * count) are computed from persisted records — never fabricated.
 */
export function createSecurityProductsRouter(deps: {
  workspace: SecurityWorkspaceService;
  audit: AuditService;
}): Router {
  const router = Router();
  const actor = (req: { auth?: { userId: string; email: string } }) => ({
    id: req.auth!.userId,
    email: req.auth!.email,
  });

  router.get(
    "/security/products",
    requirePermission(deps.audit, "security:read"),
    validate(securityProductQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof securityProductQuerySchema> &
        z.infer<typeof paginationSchema>;
      res.json(
        await deps.workspace.listProducts(
          req.auth!.tenantId,
          toPagination(query),
          query,
        ),
      );
    }),
  );

  router.post(
    "/security/products",
    requirePermission(deps.audit, "security:write"),
    validate(securityProductCreateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof securityProductCreateSchema>;
      const dto = await deps.workspace.createProduct(
        req.auth!.tenantId,
        body,
        actor(req),
      );
      res.status(201).json(dto);
    }),
  );

  router.get(
    "/security/products/:productId",
    requirePermission(deps.audit, "security:read"),
    asyncHandler(async (req, res) => {
      res.json(await deps.workspace.getProduct(req.auth!.tenantId, req.params.productId));
    }),
  );

  router.patch(
    "/security/products/:productId",
    requirePermission(deps.audit, "security:write"),
    validate(securityProductUpdateSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof securityProductUpdateSchema>;
      res.json(
        await deps.workspace.updateProduct(
          req.auth!.tenantId,
          req.params.productId,
          body,
          actor(req),
        ),
      );
    }),
  );

  router.delete(
    "/security/products/:productId",
    requirePermission(deps.audit, "security:write"),
    asyncHandler(async (req, res) => {
      await deps.workspace.deleteProduct(
        req.auth!.tenantId,
        req.params.productId,
        actor(req),
      );
      res.status(204).end();
    }),
  );

  return router;
}
