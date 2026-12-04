import { describe, expect, it } from "vitest";
import {
  ASSIGNABLE_ROLES,
  DEFAULT_CLASSIFICATION_POLICY,
  GATE_VERDICT_RANK,
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  hasPermission,
  isAdminRole,
  permissionsForRoles,
  resolveIsProduction,
  securityGateEvaluateSchema,
  securityPolicyCreateSchema,
  securityPolicyRuleSchema,
  validatePipelineDefinition,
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

describe("security policy schemas (B6)", () => {
  it("accepts every rule kind with valid parameters", () => {
    expect(
      securityPolicyRuleSchema.parse({
        type: "MAX_FINDINGS",
        severity: "CRITICAL",
        limit: 0,
      }),
    ).toEqual({ type: "MAX_FINDINGS", severity: "CRITICAL", limit: 0 });
    expect(securityPolicyRuleSchema.parse({ type: "BLOCK_SECRET" })).toEqual({
      type: "BLOCK_SECRET",
    });
    expect(
      securityPolicyRuleSchema.parse({ type: "REQUIRE_SCAN", scanner: "TRIVY" }),
    ).toEqual({ type: "REQUIRE_SCAN", scanner: "TRIVY" });
  });

  it("rejects UNKNOWN threshold severities and malformed rule parameters", () => {
    expect(() =>
      securityPolicyRuleSchema.parse({
        type: "MAX_FINDINGS",
        severity: "UNKNOWN",
        limit: 1,
      }),
    ).toThrow();
    expect(() =>
      securityPolicyRuleSchema.parse({ type: "REQUIRE_SCAN", scanner: "NUCLEI" }),
    ).toThrow();
    expect(() =>
      securityPolicyRuleSchema.parse({ type: "MAX_FINDINGS", severity: "HIGH", limit: -1 }),
    ).toThrow();
    expect(() =>
      securityPolicyRuleSchema.parse({ type: "NOT_A_RULE" }),
    ).toThrow();
  });

  it("requires at least one rule and caps the count", () => {
    expect(() => securityPolicyCreateSchema.parse({ name: "P", rules: [] })).toThrow();
    expect(() =>
      securityPolicyCreateSchema.parse({
        name: "P",
        rules: Array.from({ length: 21 }, () => ({ type: "BLOCK_SECRET" })),
      }),
    ).toThrow();
    expect(
      securityPolicyCreateSchema.parse({
        name: "P",
        rules: [{ type: "BLOCK_SECRET" }],
      }).enabled,
    ).toBeUndefined();
  });

  it("accepts only owner/name repositories in gate evaluations", () => {
    expect(securityGateEvaluateSchema.parse({ repository: "hemas/payments" })).toEqual({
      repository: "hemas/payments",
    });
    expect(() =>
      securityGateEvaluateSchema.parse({ repository: "https://evil.example/x.git" }),
    ).toThrow();
    expect(() =>
      securityGateEvaluateSchema.parse({ repository: "hemas/payments", commitSha: "zz" }),
    ).toThrow();
  });
});

describe("gate verdict ranking (B6)", () => {
  it("orders BLOCK above INSUFFICIENT_EVIDENCE above PASS", () => {
    expect(GATE_VERDICT_RANK.BLOCK).toBeGreaterThan(GATE_VERDICT_RANK.INSUFFICIENT_EVIDENCE);
    expect(GATE_VERDICT_RANK.INSUFFICIENT_EVIDENCE).toBeGreaterThan(GATE_VERDICT_RANK.PASS);
  });
});

describe("DEPLOYMENT release-gate validation (B6)", () => {
  const gate = (config: Record<string, unknown>) => ({
    id: "deploy",
    name: "Release",
    type: "DEPLOYMENT" as const,
    config,
  });

  it("rejects a DEPLOYMENT stage without config.repo at publish/validate time", () => {
    const issues = validatePipelineDefinition({
      stages: [gate({})],
      connections: [],
    });
    expect(issues.map((i) => i.code)).toContain("deployment_repo_missing");
  });

  it("accepts a DEPLOYMENT stage with a repository and no provider", () => {
    const issues = validatePipelineDefinition(
      {
        stages: [gate({ repo: "hemas/payments" })],
        connections: [],
      },
      [{ connectorId: "github-cd", category: "CD", enabled: true }],
    );
    expect(issues.map((i) => i.code)).not.toContain("deployment_repo_missing");
    expect(issues).toHaveLength(0);
  });
});
