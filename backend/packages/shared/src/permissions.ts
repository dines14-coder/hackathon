/**
 * Fine-grained permission identifiers. The API enforces these server-side;
 * the web client uses the same identifiers purely to hide UI controls.
 */
export const PERMISSIONS = [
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
  "security:write",
  "risk:read",
  "risk:configure",
  "ai:use",
  "deployment:read",
  "deployment:execute",
  "deployment:approve",
  "monitoring:read",
  "monitoring:write",
  "incident:read",
  "incident:write",
  "alert:read",
  "alert:write",
  "report:read",
  "user:read",
  "user:manage",
  "audit:read",
  "settings:read",
  "settings:write",
  "tenant:manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];
