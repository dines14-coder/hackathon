import { describe, expect, it } from "vitest";
import {
  ASSIGNABLE_ROLES,
  DEFAULT_CLASSIFICATION_POLICY,
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  hasPermission,
  isAdminRole,
  permissionsForRoles,
  resolveIsProduction,
} from "./index";

describe("role/permission matrix", () => {
  it("defines permissions for every role", () => {
    for (const role of ROLES) {
      expect(ROLE_PERMISSIONS[role].length).toBeGreaterThan(0);
    }
  });

  it("grants SUPER_ADMIN every permission", () => {
    for (const permission of PERMISSIONS) {
      expect(hasPermission("SUPER_ADMIN", permission)).toBe(true);
    }
  });

  it("denies write permissions to VIEWER", () => {
    expect(hasPermission("VIEWER", "project:read")).toBe(true);
    expect(hasPermission("VIEWER", "project:write")).toBe(false);
    expect(hasPermission("VIEWER", "user:manage")).toBe(false);
    expect(hasPermission("VIEWER", "deployment:execute")).toBe(false);
  });

  it("lets DEVOPS_ENGINEER execute deployments but not approve them", () => {
    expect(hasPermission("DEVOPS_ENGINEER", "deployment:execute")).toBe(true);
    expect(hasPermission("DEVOPS_ENGINEER", "deployment:approve")).toBe(false);
  });

  it("lets PROJECT_MANAGER approve but not execute deployments", () => {
    expect(hasPermission("PROJECT_MANAGER", "deployment:approve")).toBe(true);
    expect(hasPermission("PROJECT_MANAGER", "deployment:execute")).toBe(false);
  });

  it("reserves tenant:manage for SUPER_ADMIN", () => {
    expect(hasPermission("SUPER_ADMIN", "tenant:manage")).toBe(true);
    expect(hasPermission("ORG_ADMIN", "tenant:manage")).toBe(false);
  });

  it("marks only SUPER_ADMIN and ORG_ADMIN as admin roles", () => {
    expect(isAdminRole("SUPER_ADMIN")).toBe(true);
    expect(isAdminRole("ORG_ADMIN")).toBe(true);
    expect(isAdminRole("PROJECT_ADMIN")).toBe(false);
    expect(isAdminRole("VIEWER")).toBe(false);
  });

  it("keeps SUPER_ADMIN out of assignable roles", () => {
    expect(ASSIGNABLE_ROLES).not.toContain("SUPER_ADMIN");
  });

  it("merges permissions across multiple roles", () => {
    const merged = permissionsForRoles(["VIEWER", "PROJECT_MANAGER"]);
    expect(merged.has("deployment:approve")).toBe(true);
    expect(merged.has("project:read")).toBe(true);
    expect(merged.has("project:write")).toBe(false);
  });
});

describe("default classification policy", () => {
  it("forbids raw transfer of RESTRICTED data", () => {
    const restricted = DEFAULT_CLASSIFICATION_POLICY.RESTRICTED;
    expect(restricted.allowRawTransfer).toBe(false);
    expect(restricted.defaultProviderMode).toBe("NONE");
  });

  it("routes CONFIDENTIAL data to private providers by default", () => {
    const confidential = DEFAULT_CLASSIFICATION_POLICY.CONFIDENTIAL;
    expect(confidential.allowRawTransfer).toBe(false);
    expect(confidential.defaultProviderMode).toBe("PRIVATE");
    expect(confidential.allowedProviderModes).toEqual(["PRIVATE"]);
  });

  it("allows PUBLIC data on approved enterprise cloud providers", () => {
    const publicRule = DEFAULT_CLASSIFICATION_POLICY.PUBLIC;
    expect(publicRule.allowRawTransfer).toBe(true);
    expect(publicRule.allowedProviderModes).toContain("ENTERPRISE_CLOUD");
  });
});

describe("environment helpers", () => {
  it("treats PRODUCTION as production regardless of flags", () => {
    expect(resolveIsProduction("PRODUCTION", false)).toBe(true);
  });

  it("allows CUSTOM environments to opt in to production", () => {
    expect(resolveIsProduction("CUSTOM", true)).toBe(true);
    expect(resolveIsProduction("CUSTOM", false)).toBe(false);
  });

  it("never treats non-CUSTOM environments as production", () => {
    expect(resolveIsProduction("QA")).toBe(false);
    expect(resolveIsProduction("STAGING")).toBe(false);
    expect(resolveIsProduction("DEVELOPMENT", true)).toBe(false);
  });
});
