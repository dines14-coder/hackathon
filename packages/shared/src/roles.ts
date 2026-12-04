import { PERMISSIONS, Permission } from "./permissions";
import { Role } from "./enums";

/**
 * Role → permission matrix. This is the single source of truth for what each
 * role is allowed to do. Permissions are enforced by the API on every request;
 * the web client uses this map only to decide which controls to render.
 */
export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  SUPER_ADMIN: [...PERMISSIONS],
  ORG_ADMIN: PERMISSIONS.filter((p) => p !== "tenant:manage"),
  PROJECT_ADMIN: [
    "project:read",
    "project:write",
    "project:delete",
    "environment:read",
    "environment:write",
    "integration:read",
    "integration:write",
    "pipeline:read",
    "pipeline:write",
    "pipeline:execute",
    "security:read",
    "risk:read",
    "ai:use",
    "deployment:read",
    "deployment:execute",
    "monitoring:read",
    "incident:read",
    "incident:write",
    "alert:read",
    "report:read",
    "user:read",
    "settings:read",
  ],
  DEVELOPER: [
    "project:read",
    "environment:read",
    "integration:read",
    "pipeline:read",
    "pipeline:execute",
    "security:read",
    "risk:read",
    "ai:use",
    "deployment:read",
    "monitoring:read",
    "incident:read",
    "alert:read",
    "report:read",
  ],
  QA_ENGINEER: [
    "project:read",
    "environment:read",
    "pipeline:read",
    "pipeline:execute",
    "security:read",
    "risk:read",
    "ai:use",
    "deployment:read",
    "monitoring:read",
    "incident:read",
    "incident:write",
    "alert:read",
    "report:read",
  ],
  SECURITY_ENGINEER: [
    "project:read",
    "environment:read",
    "security:read",
    "security:write",
    "risk:read",
    "risk:configure",
    "ai:use",
    "monitoring:read",
    "incident:read",
    "alert:read",
    "report:read",
    "audit:read",
  ],
  DEVOPS_ENGINEER: [
    "project:read",
    "environment:read",
    "environment:write",
    "integration:read",
    "pipeline:read",
    "pipeline:execute",
    "deployment:read",
    "deployment:execute",
    "monitoring:read",
    "incident:read",
    "incident:write",
    "alert:read",
    "report:read",
    "risk:read",
  ],
  PROJECT_MANAGER: [
    "project:read",
    "environment:read",
    "risk:read",
    "ai:use",
    "deployment:read",
    "deployment:approve",
    "monitoring:read",
    "incident:read",
    "alert:read",
    "report:read",
  ],
  VIEWER: [
    "project:read",
    "environment:read",
    "integration:read",
    "pipeline:read",
    "risk:read",
    "monitoring:read",
    "incident:read",
    "alert:read",
    "report:read",
  ],
};

/** Roles that have organization-wide administrative powers. */
export const ADMIN_ROLES: readonly Role[] = ["SUPER_ADMIN", "ORG_ADMIN"];

/** Roles that may be assigned to a user by an organization admin. */
export const ASSIGNABLE_ROLES: readonly Role[] = [
  "ORG_ADMIN",
  "PROJECT_ADMIN",
  "DEVELOPER",
  "QA_ENGINEER",
  "SECURITY_ENGINEER",
  "DEVOPS_ENGINEER",
  "PROJECT_MANAGER",
  "VIEWER",
];

export function hasPermission(role: Role, permission: Permission): boolean {
  return (ROLE_PERMISSIONS[role] as readonly string[]).includes(permission);
}

/** Union of permissions granted by a set of roles (org role + project roles). */
export function permissionsForRoles(roles: readonly Role[]): Set<Permission> {
  const out = new Set<Permission>();
  for (const role of roles) {
    for (const p of ROLE_PERMISSIONS[role]) out.add(p);
  }
  return out;
}

export function isAdminRole(role: Role): boolean {
  return (ADMIN_ROLES as readonly string[]).includes(role);
}
