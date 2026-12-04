import { NextFunction, Request, Response } from "express";
import { Permission, Role, permissionsForRoles } from "@premortem/shared";
import { ApiError } from "../errors";
import { Db } from "../repos";
import { AuditService } from "../services/auditService";
import { AuthContext } from "./requestContext";

/**
 * Server-side authorization. Any-of semantics: the request proceeds when the
 * caller holds at least one of the required permissions. Denials are audited
 * (spec §8: authorization is never enforced by frontend visibility).
 */
export function requirePermission(audit: AuditService, ...perms: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const auth = req.auth as AuthContext | undefined;
    if (!auth) {
      next(ApiError.unauthorized());
      return;
    }
    const allowed = perms.some((p) => auth.permissions.has(p));
    if (!allowed) {
      void audit
        .record(auth.tenantId, {
          actorId: auth.userId,
          actorEmail: auth.email,
        }, {
          action: "authorization.denied",
          resourceType: req.path,
          outcome: "DENIED",
          metadata: { required: perms.join(",") },
        })
        .catch(() => undefined);
      next(ApiError.forbidden());
      return;
    }
    next();
  };
}

/**
 * Project-scoped authorization: resolves the project inside the caller's
 * tenant (cross-tenant ⇒ 404), then allows either an organization-level
 * permission or a project-membership role that grants it.
 */
export function projectAccess(db: Db, audit: AuditService, perm: Permission) {
  return async (
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    const auth = req.auth as AuthContext | undefined;
    if (!auth) {
      next(ApiError.unauthorized());
      return;
    }
    const projectId = req.params.projectId;
    if (!projectId) {
      next(ApiError.badRequest("Missing projectId"));
      return;
    }
    const project = await db.projects.findByTenantAndId(auth.tenantId, projectId);
    if (!project) {
      next(ApiError.notFound("Project not found"));
      return;
    }
    if (auth.permissions.has(perm)) {
      req.params.projectId = project.id;
      next();
      return;
    }
    const membership = await db.projectMemberships.findByUserAndProject(
      auth.userId,
      project.id,
    );
    const membershipGrants = membership
      ? permissionsForRoles([membership.role]).has(perm)
      : false;
    if (!membershipGrants) {
      void audit
        .record(auth.tenantId, {
          actorId: auth.userId,
          actorEmail: auth.email,
        }, {
          action: "authorization.denied",
          resourceType: "project",
          resourceId: project.id,
          outcome: "DENIED",
          metadata: { required: perm },
        })
        .catch(() => undefined);
      next(ApiError.forbidden());
      return;
    }
    req.params.projectId = project.id;
    next();
  };
}
