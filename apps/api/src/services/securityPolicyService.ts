import {
  GATE_VERDICT_RANK,
  GateVerdict,
  SCAN_SEVERITIES,
  SCAN_SEVERITY_RANK,
  ScannerKind,
  SecurityGateCheckDTO,
  SecurityGateEvaluateInput,
  SecurityGateEvaluationDTO,
  SecurityPolicyCreateInput,
  SecurityPolicyDTO,
  SecurityPolicyRule,
  SecurityPolicyUpdateInput,
} from "@premortem/shared";
import { requireFound } from "../errors";
import { Db, ListOptions, SecurityPolicyRecord } from "../repos";
import { AuditService } from "./auditService";
import { SecurityScanActor } from "./securityScanService";

/**
 * Security policies + deterministic release gates (B6).
 *
 * Evaluation always runs server-side against persisted evidence (scan
 * records and open findings). A client can request an evaluation but can
 * never self-attest a verdict, and no downstream component — including any
 * AI analysis — may override a BLOCK or promote INSUFFICIENT_EVIDENCE to
 * PASS. The worst verdict across every applicable rule always wins.
 */
export class SecurityPolicyService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async create(
    tenantId: string,
    input: SecurityPolicyCreateInput,
    actor: SecurityScanActor,
  ): Promise<SecurityPolicyDTO> {
    if (input.projectId) {
      requireFound(
        await this.db.projects.findByTenantAndId(tenantId, input.projectId),
        "Project not found",
      );
    }
    const record = await this.db.securityPolicies.create({
      tenantId,
      name: input.name,
      description: input.description,
      projectId: input.projectId,
      rules: input.rules,
      enabled: input.enabled ?? true,
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.policy.created",
        resourceType: "security_policy",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: {
          name: record.name,
          projectId: record.projectId,
          ruleCount: record.rules.length,
        },
      },
    );
    return this.toDto(record);
  }

  async get(tenantId: string, id: string): Promise<SecurityPolicyDTO> {
    const record = requireFound(
      await this.db.securityPolicies.findByTenantAndId(tenantId, id),
      "Security policy not found",
    );
    return this.toDto(record);
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: { projectId?: string; enabled?: boolean },
  ): Promise<{ items: SecurityPolicyDTO[]; page: number; pageSize: number; total: number }> {
    const result = await this.db.securityPolicies.listByTenant(tenantId, opts, filters);
    return {
      items: result.items.map((r) => this.toDto(r)),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async update(
    tenantId: string,
    id: string,
    input: SecurityPolicyUpdateInput,
    actor: SecurityScanActor,
  ): Promise<SecurityPolicyDTO> {
    const record = requireFound(
      await this.db.securityPolicies.findByTenantAndId(tenantId, id),
      "Security policy not found",
    );
    if (input.projectId !== undefined && input.projectId !== record.projectId) {
      if (input.projectId) {
        requireFound(
          await this.db.projects.findByTenantAndId(tenantId, input.projectId),
          "Project not found",
        );
      }
    }
    await this.db.securityPolicies.update(id, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      description: input.description,
      projectId: input.projectId,
      rules: input.rules,
      enabled: input.enabled,
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.policy.updated",
        resourceType: "security_policy",
        resourceId: id,
        outcome: "SUCCESS",
        metadata: { name: input.name ?? record.name },
      },
    );
    return this.get(tenantId, id);
  }

  async delete(tenantId: string, id: string, actor: SecurityScanActor): Promise<void> {
    const record = requireFound(
      await this.db.securityPolicies.findByTenantAndId(tenantId, id),
      "Security policy not found",
    );
    await this.db.securityPolicies.delete(id);
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.policy.deleted",
        resourceType: "security_policy",
        resourceId: id,
        outcome: "SUCCESS",
        metadata: { name: record.name },
      },
    );
  }

  /**
   * Evaluates every applicable policy for a release and returns the worst
   * verdict. Applicable = enabled AND (tenant-level OR matching the
   * request's projectId). Rules run against persisted evidence only.
   */
  async evaluate(
    tenantId: string,
    input: SecurityGateEvaluateInput,
    actor: SecurityScanActor,
  ): Promise<SecurityGateEvaluationDTO> {
    const { items } = await this.db.securityPolicies.listByTenant(
      tenantId,
      { skip: 0, limit: 200 },
      { enabled: true },
    );
    const applicable = items.filter(
      (p) => !p.projectId || p.projectId === input.projectId,
    );
    const checks: SecurityGateCheckDTO[] = [];
    for (const policy of applicable) {
      for (const rule of policy.rules) {
        const result = await this.evaluateRule(tenantId, input, rule);
        checks.push({
          policyId: policy.id,
          policyName: policy.name,
          rule,
          verdict: result.verdict,
          detail: result.detail,
        });
      }
    }
    // Gap 4: a gate can NEVER default to PASS. When no enabled policy is
    // applicable there is no evidence the release satisfies any rule —
    // the verdict is INSUFFICIENT_EVIDENCE, not PASS.
    let verdict: GateVerdict;
    let summary: string;
    if (checks.length === 0) {
      verdict = "INSUFFICIENT_EVIDENCE";
      summary = `No enabled security policy applies to this release (repository ${input.repository}` +
        `${input.projectId ? `, project ${input.projectId}` : ""}). ` +
        `A release gate requires at least one applicable policy to pass.`;
    } else {
      verdict = checks.reduce<GateVerdict>(
        (worst, check) =>
          GATE_VERDICT_RANK[check.verdict] > GATE_VERDICT_RANK[worst]
            ? check.verdict
            : worst,
        "PASS",
      );
      summary =
        verdict === "PASS"
          ? `All ${checks.length} applicable security policy check(s) passed.`
          : `The release gate is ${verdict}: ${checks
              .filter((c) => c.verdict !== "PASS")
              .map((c) => c.detail)
              .join("; ")}`;
    }
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.gate.evaluated",
        resourceType: "security_gate",
        resourceId: input.repository,
        outcome: verdict === "PASS" ? "SUCCESS" : "FAILURE",
        metadata: {
          repository: input.repository,
          branch: input.branch,
          commitSha: input.commitSha,
          projectId: input.projectId,
          verdict,
          checkCount: checks.length,
        },
      },
    );
    return {
      repository: input.repository,
      branch: input.branch,
      commitSha: input.commitSha,
      projectId: input.projectId,
      verdict,
      checks,
      summary,
      evaluatedAt: new Date().toISOString(),
    };
  }

  private async evaluateRule(
    tenantId: string,
    input: SecurityGateEvaluateInput,
    rule: SecurityPolicyRule,
  ): Promise<{ verdict: GateVerdict; detail: string }> {
    switch (rule.type) {
      case "REQUIRE_SCAN":
        return this.evaluateRequireScan(tenantId, input, rule.scanner);
      case "MAX_FINDINGS":
        return this.evaluateMaxFindings(tenantId, input, rule);
      case "BLOCK_SECRET":
        return this.evaluateBlockSecret(tenantId, input);
    }
  }

  /**
   * REQUIRE_SCAN: the most recent scan matching repository (and branch /
   * commit when the gate supplies them) must have COMPLETED untruncated.
   * Anything else — missing, still running, failed, truncated — is
   * INSUFFICIENT_EVIDENCE, never PASS.
   */
  private async evaluateRequireScan(
    tenantId: string,
    input: SecurityGateEvaluateInput,
    scanner: ScannerKind,
  ): Promise<{ verdict: GateVerdict; detail: string }> {
    const scans = await this.db.securityScans.listByRepository(
      tenantId,
      {
        repository: input.repository,
        branch: input.branch,
        commitSha: input.commitSha,
        scanner,
      },
      1,
    );
    const latest = scans[0];
    if (!latest) {
      return {
        verdict: "INSUFFICIENT_EVIDENCE",
        detail: `no ${scanner} scan found for ${describeScope(input)}`,
      };
    }
    if (latest.status === "COMPLETED" && !latest.truncated) {
      // Gap 4: a completed scan whose findings were never ingested cannot
      // serve as gate evidence — counts would silently understate the
      // repository's open findings.
      if (
        (latest.findingsCount ?? 0) > 0 &&
        !latest.findingsIngestedAt
      ) {
        return {
          verdict: "INSUFFICIENT_EVIDENCE",
          detail:
            `${scanner} scan ${latest.id} completed with ${latest.findingsCount} ` +
            `finding(s) but the results were never ingested — the scan cannot be treated as evidence`,
        };
      }
      return {
        verdict: "PASS",
        detail: `${scanner} scan ${latest.id} completed cleanly`,
      };
    }
    if (latest.status === "COMPLETED") {
      return {
        verdict: "INSUFFICIENT_EVIDENCE",
        detail: `${scanner} scan ${latest.id} results are truncated — cannot be treated as complete`,
      };
    }
    if (latest.status === "PENDING" || latest.status === "RUNNING") {
      return {
        verdict: "INSUFFICIENT_EVIDENCE",
        detail: `${scanner} scan ${latest.id} has not completed (${latest.status})`,
      };
    }
    return {
      verdict: "INSUFFICIENT_EVIDENCE",
      detail: `${scanner} scan ${latest.id} ended ${latest.status} — no complete results`,
    };
  }

  /** MAX_FINDINGS: open findings at or above the threshold severity. */
  private async evaluateMaxFindings(
    tenantId: string,
    input: SecurityGateEvaluateInput,
    rule: SecurityPolicyRule & { type: "MAX_FINDINGS" },
  ): Promise<{ verdict: GateVerdict; detail: string }> {
    const severities = SCAN_SEVERITIES.filter(
      (s) => SCAN_SEVERITY_RANK[s] >= SCAN_SEVERITY_RANK[rule.severity],
    );
    const count = await this.db.securityFindings.countOpenByRepository(tenantId, {
      repository: input.repository,
      severities,
    });
    if (count > rule.limit) {
      return {
        verdict: "BLOCK",
        detail: `${count} open findings at or above ${rule.severity} exceed the limit of ${rule.limit}`,
      };
    }
    return {
      verdict: "PASS",
      detail: `${count} open findings at or above ${rule.severity} (limit ${rule.limit})`,
    };
  }

  /** BLOCK_SECRET: any open GITLEAKS finding blocks the release. */
  private async evaluateBlockSecret(
    tenantId: string,
    input: SecurityGateEvaluateInput,
  ): Promise<{ verdict: GateVerdict; detail: string }> {
    const count = await this.db.securityFindings.countOpenByRepository(tenantId, {
      repository: input.repository,
      scanner: "GITLEAKS",
    });
    if (count > 0) {
      return {
        verdict: "BLOCK",
        detail: `${count} open secret finding(s) detected by GITLEAKS`,
      };
    }
    return { verdict: "PASS", detail: "no open secret findings detected" };
  }

  private toDto(record: SecurityPolicyRecord): SecurityPolicyDTO {
    return {
      id: record.id,
      name: record.name,
      description: record.description,
      projectId: record.projectId,
      rules: record.rules,
      enabled: record.enabled,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}

function describeScope(input: SecurityGateEvaluateInput): string {
  const parts = [input.repository];
  if (input.branch) parts.push(`branch ${input.branch}`);
  if (input.commitSha) parts.push(`commit ${input.commitSha.slice(0, 12)}`);
  return parts.join(", ");
}
