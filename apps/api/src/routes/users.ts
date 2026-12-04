import { Router } from "express";
import { z } from "zod";
import {
  inviteUserSchema,
  searchQuerySchema,
  toPagination,
  updateUserRoleSchema,
  updateUserStatusSchema,
} from "@premortem/shared";
import type { Role } from "@premortem/shared";
import { asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { AuditService } from "../services/auditService";
import { AuthService } from "../services/authService";
import { UserService } from "../services/userService";

export function createUsersRouter(deps: {
  users: UserService;
  auth: AuthService;
  audit: AuditService;
}): Router {
  const router = Router();

  router.get(
    "/",
    requirePermission(deps.audit, "user:read"),
    validate(searchQuerySchema, "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof searchQuerySchema>;
      const result = await deps.users.list(req.auth!.tenantId, toPagination(query), {
        q: query.q,
      });
      res.json(result);
    }),
  );

  router.post(
    "/invite",
    requirePermission(deps.audit, "user:manage"),
    validate(inviteUserSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof inviteUserSchema>;
      const { invite, token } = await deps.auth.invite(
        req.auth!.tenantId,
        { email: body.email, role: body.role as Role },
        { id: req.auth!.userId, email: req.auth!.email },
      );
      res.status(201).json({
        invite: {
          id: invite.id,
          email: invite.email,
          role: invite.role,
          status: "PENDING",
          invitedByName: req.auth!.email,
          createdAt: invite.createdAt.toISOString(),
          expiresAt: invite.expiresAt.toISOString(),
        },
        // The invitation link token — emailed by the notification connector
        // (Phase 2). Returned here so Phase 1 flows are fully testable.
        inviteToken: token,
      });
    }),
  );

  router.patch(
    "/:userId/role",
    requirePermission(deps.audit, "user:manage"),
    validate(updateUserRoleSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof updateUserRoleSchema>;
      await deps.users.updateRole(
        req.auth!.tenantId,
        { id: req.auth!.userId, email: req.auth!.email, role: req.auth!.role },
        req.params.userId,
        body.role,
      );
      res.json({ message: "Role updated" });
    }),
  );

  router.patch(
    "/:userId/status",
    requirePermission(deps.audit, "user:manage"),
    validate(updateUserStatusSchema, "body"),
    asyncHandler(async (req, res) => {
      const body = req.body as z.infer<typeof updateUserStatusSchema>;
      await deps.users.updateStatus(
        req.auth!.tenantId,
        { id: req.auth!.userId, email: req.auth!.email, role: req.auth!.role },
        req.params.userId,
        body.status,
      );
      res.json({ message: "User status updated" });
    }),
  );

  return router;
}
