import {
  ClassificationPolicyDTO,
  DEFAULT_CLASSIFICATION_POLICY,
  DataClassification,
  ProviderMode,
  UpdateClassificationPolicyInput,
} from "@premortem/shared";
import { ApiError } from "../errors";
import { Db } from "../repos";
import { AuditService } from "./auditService";

/**
 * Effective per-tenant data-classification policy. Tenants inherit the
 * platform defaults until an administrator records an override. The AI
 * Security Gateway (Phase 4) consumes this as its only policy source.
 */
export class ClassificationService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async getPolicy(tenantId: string): Promise<ClassificationPolicyDTO[]> {
    const record = await this.db.classificationPolicies.findByTenant(tenantId);
    const overrides = new Map(record?.rules.map((r) => [r.level, r]));
    const levels: DataClassification[] = [
      "PUBLIC",
      "INTERNAL",
      "CONFIDENTIAL",
      "RESTRICTED",
    ];
    return levels.map((level) => {
      const rule = overrides.get(level) ?? DEFAULT_CLASSIFICATION_POLICY[level];
      return {
        level,
        label: rule.label,
        description: rule.description,
        defaultProviderMode: rule.defaultProviderMode,
        allowedProviderModes: [...rule.allowedProviderModes],
        allowRawTransfer: rule.allowRawTransfer,
      };
    });
  }

  async updatePolicy(
    tenantId: string,
    input: UpdateClassificationPolicyInput,
    actor: { id: string; email: string },
  ): Promise<ClassificationPolicyDTO[]> {
    const seen = new Set<string>();
    for (const rule of input.rules) {
      if (seen.has(rule.level)) {
        throw ApiError.badRequest(`Duplicate level "${rule.level}" in policy`);
      }
      seen.add(rule.level);
      if (!rule.allowedProviderModes.includes(rule.defaultProviderMode)) {
        throw ApiError.badRequest(
          `defaultProviderMode for ${rule.level} must be in its allowedProviderModes`,
        );
      }
    }
    // Merge overrides with defaults so partial updates remain complete.
    const current = await this.getPolicy(tenantId);
    const merged = current.map((existing) => {
      const update = input.rules.find((r) => r.level === existing.level);
      if (!update) {
        return {
          level: existing.level,
          label: existing.label,
          description: existing.description,
          defaultProviderMode: existing.defaultProviderMode,
          allowedProviderModes: existing.allowedProviderModes,
          allowRawTransfer: existing.allowRawTransfer,
        };
      }
      return {
        level: update.level,
        label: existing.label,
        description: existing.description,
        defaultProviderMode: update.defaultProviderMode,
        allowedProviderModes: update.allowedProviderModes,
        allowRawTransfer: update.allowRawTransfer,
      };
    });
    await this.db.classificationPolicies.upsert(tenantId, merged, actor.id);
    await this.audit.record(tenantId, {
      actorId: actor.id,
      actorEmail: actor.email,
    }, {
      action: "policy.classification_updated",
      resourceType: "classification_policy",
      outcome: "SUCCESS",
      metadata: { levels: merged.map((m) => m.level).join(",") },
    });
    return this.getPolicy(tenantId);
  }

  /** Helper for the gateway (Phase 4): resolve one level to its rule. */
  async resolveRule(
    tenantId: string,
    level: DataClassification,
  ): Promise<{ level: DataClassification; rule: ClassificationPolicyDTO }> {
    const policy = await this.getPolicy(tenantId);
    const rule = policy.find((p) => p.level === level);
    if (!rule) {
      throw new Error(`No classification rule for level ${level}`);
    }
    return { level, rule };
  }

  /** Highest-severity classification present in a set of levels. */
  static mostRestrictive(
    levels: DataClassification[],
  ): DataClassification | undefined {
    const rank: Record<DataClassification, number> = {
      PUBLIC: 0,
      INTERNAL: 1,
      CONFIDENTIAL: 2,
      RESTRICTED: 3,
    };
    let best: DataClassification | undefined;
    for (const level of levels) {
      if (!best || rank[level] > rank[best]) best = level;
    }
    return best;
  }
}

export type { ProviderMode };
