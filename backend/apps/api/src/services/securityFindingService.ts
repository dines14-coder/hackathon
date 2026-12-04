import {
  FINDING_STATUSES,
  FindingStatus,
  ScannerKind,
  ScanSeverity,
  SecurityFindingDTO,
  SecurityFindingQueryInput,
  SecurityOverviewDTO,
} from "@premortem/shared";
import { ScannerFinding } from "@premortem/connectors";
import { ApiError, requireFound } from "../errors";
import {
  Db,
  ListOptions,
  SecurityFindingHistoryEntry,
  SecurityFindingRecord,
  SecurityScanRecord,
} from "../repos";
import { AuditService } from "./auditService";
import { SecurityNotificationService } from "./notificationService";

/**
 * Security Command Center findings (B3): normalized ingestion with dedup,
 * lifecycle transitions and audit. Part B extends the lifecycle with
 * assignment, remediation tracking and the risk-acceptance approval
 * workflow; every transition appends a history entry (reopened/resolved
 * trail).
 *
 * - Ingestion only ever accepts findings from a COMPLETED scan owned by the
 *   tenant (the worker has already applied the scanner adapter's redaction —
 *   secret evidence never reaches this layer in plaintext).
 * - Dedup key is deterministic: (scanner, repository, ruleId, filePath,
 *   line, message) — the repository is part of the identity so the same
 *   location in two different repositories never collides (gap 5).
 * - Repeated findings from later scans bump lastSeenAt instead of cloning;
 *   a re-reported FIXED finding re-opens, and accepted risks re-open only
 *   once their acceptance expired (Part B lifecycle).
 * - WONT_FIX/FALSE_POSITIVE transitions go through the risk-acceptance
 *   approval workflow; direct transitions to those statuses are rejected.
 */

/** Hard cap on a single ingestion batch (B9) — mirrors SCAN_LIMITS. */
export const MAX_INGEST_FINDINGS = 10_000;

const OPEN_STATUSES: FindingStatus[] = ["OPEN", "CONFIRMED"];

/** Statuses that require the risk-acceptance approval workflow (Part B). */
const ACCEPTED_RISK_STATUSES: FindingStatus[] = ["WONT_FIX", "FALSE_POSITIVE"];

function dedupKeyOf(
  scanner: ScannerKind,
  repository: string,
  finding: ScannerFinding,
): string {
  const repo = repository.slice(0, 200);
  const filePath = (finding.filePath ?? "").slice(0, 500);
  const message = (finding.message ?? "").slice(0, 300);
  const ruleId = finding.ruleId.slice(0, 200);
  return `${scanner}:${repo}:${ruleId}:${filePath}:${finding.line ?? 0}:${message}`;
}

/** Builds a history entry for an audited, actor-driven transition. */
function historyEntry(
  action: string,
  actor: { id: string; email: string },
  fields: Partial<SecurityFindingHistoryEntry> = {},
): SecurityFindingHistoryEntry {
  return {
    action,
    actorId: actor.id,
    actorEmail: actor.email,
    at: new Date(),
    ...fields,
  };
}

export class SecurityFindingService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notifications?: SecurityNotificationService,
  ) {}

  /**
   * Ingests a scan's findings. Idempotent — a scan whose findings were
   * already ingested is a no-op on re-delivery. Returns dedup counters.
   */
  async ingest(
    tenantId: string,
    scanId: string,
    findings: ScannerFinding[],
  ): Promise<{ created: number; updated: number; reopened: number }> {
    const scan = requireFound(
      await this.db.securityScans.findByTenantAndId(tenantId, scanId),
      "Security scan not found",
    );
    if (scan.status !== "COMPLETED") {
      throw ApiError.badRequest("Only COMPLETED scans can be ingested");
    }
    if (scan.findingsIngestedAt) {
      return { created: 0, updated: 0, reopened: 0 }; // idempotent re-delivery
    }
    const capped = findings.slice(0, MAX_INGEST_FINDINGS);
    const items = capped.map((f) => this.toUpsertItem(scan, f));
    const result = await this.db.securityFindings.upsertMany(items);
    await this.db.securityScans.update(scanId, { findingsIngestedAt: new Date() });
    await this.audit.record(
      tenantId,
      { actorId: "system", actorEmail: "system@premortem.local" },
      {
        action: "security.finding.ingested",
        resourceType: "security_scan",
        resourceId: scanId,
        outcome: "SUCCESS",
        metadata: {
          scanner: scan.scanner,
          created: result.created,
          updated: result.updated,
          reopened: result.reopened,
        },
      },
    );
    // B7: notify on NEW critical findings and secret detections. Bodies are
    // composed from rule ids and locations only — never evidence.
    if (this.notifications) {
      for (const record of result.createdRecords) {
        if (record.scanner === "GITLEAKS") {
          await this.notifications.notify(scan.tenantId, {
            type: "SECRET_DETECTED",
            key: `secret-detected:${record.id}`,
            subject: `[Pre-Mortem AI] Secret detected in ${scan.repository}`,
            body:
              `Gitleaks detected a potential secret (${record.ruleId}) at ` +
              `${record.filePath ?? "unknown file"}` +
              `${record.line ? ` line ${record.line}` : ""}. ` +
              `The secret contents are never included in notifications.`,
            metadata: { findingId: record.id, repository: scan.repository },
          });
        } else if (record.severity === "CRITICAL") {
          await this.notifications.notify(scan.tenantId, {
            type: "CRITICAL_FINDING",
            key: `critical-finding:${record.id}`,
            subject: `[Pre-Mortem AI] New critical finding: ${record.ruleId}`,
            body:
              `A new CRITICAL finding (${record.ruleId}) was detected in ` +
              `repository ${scan.repository} (${record.filePath ?? "unknown file"}).`,
            metadata: { findingId: record.id, repository: scan.repository },
          });
        }
      }
    }
    return { created: result.created, updated: result.updated, reopened: result.reopened };
  }

  async get(tenantId: string, findingId: string): Promise<SecurityFindingDTO> {
    const record = requireFound(
      await this.db.securityFindings.findByTenantAndId(tenantId, findingId),
      "Security finding not found",
    );
    return this.toDto(record);
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: SecurityFindingQueryInput & {
      engagementId?: string;
      assignedTo?: string;
    },
  ): Promise<{ items: SecurityFindingDTO[]; page: number; pageSize: number; total: number }> {
    const result = await this.db.securityFindings.list(tenantId, opts, {
      status: filters.status,
      severity: filters.severity,
      scanner: filters.scanner,
      scanId: filters.scanId,
      projectId: filters.projectId,
      engagementId: filters.engagementId,
      assignedTo: filters.assignedTo,
      q: filters.q,
    });
    return {
      items: result.items.map((r) => this.toDto(r)),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  /**
   * Lifecycle transition (B3): status only, audited, tenant-scoped.
   * acceptedRiskExpiresAt (B7) records the accepted-risk deadline and is
   * only kept for WONT_FIX/FALSE_POSITIVE — moving out clears it.
   *
   * Part B: WONT_FIX/FALSE_POSITIVE transitions MUST go through the
   * risk-acceptance approval workflow (requestRiskAcceptance +
   * decideRiskAcceptance); direct transitions are rejected.
   */
  async updateStatus(
    tenantId: string,
    findingId: string,
    status: FindingStatus,
    actor: { id: string; email: string },
    acceptedRiskExpiresAt?: Date | null,
  ): Promise<SecurityFindingDTO> {
    const record = requireFound(
      await this.db.securityFindings.findByTenantAndId(tenantId, findingId),
      "Security finding not found",
    );
    if (!FINDING_STATUSES.includes(status)) {
      throw ApiError.badRequest(`Unknown finding status: ${status}`);
    }
    if (ACCEPTED_RISK_STATUSES.includes(status)) {
      throw ApiError.badRequest(
        `${status} requires an approved risk acceptance (POST /security/findings/:id/risk-acceptance)`,
      );
    }
    const nextExpiry = null; // non-accepted statuses never carry a deadline
    const expiryChanged =
      (record.acceptedRiskExpiresAt?.getTime() ?? 0) !== 0;
    if (record.status === status && !expiryChanged) {
      return this.toDto(record);
    }
    const entry = historyEntry("STATUS_CHANGED", actor, {
      from: record.status,
      to: status,
    });
    await this.db.securityFindings.updateStatus(
      findingId,
      status,
      nextExpiry,
      entry,
    );
    await this.audit.record(tenantId, { actorId: actor.id, actorEmail: actor.email }, {
      action: "security.finding.updated",
      resourceType: "security_finding",
      resourceId: findingId,
      outcome: "SUCCESS",
      metadata: { status },
    });
    return this.get(tenantId, findingId);
  }

  /**
   * Part B: assigns a finding to an ACTIVE tenant member (or clears the
   * assignment). The target user must exist, be active and belong to the
   * same tenant — assignments never leak across tenants.
   */
  async assign(
    tenantId: string,
    findingId: string,
    assignedTo: string | null,
    actor: { id: string; email: string },
  ): Promise<SecurityFindingDTO> {
    const record = requireFound(
      await this.db.securityFindings.findByTenantAndId(tenantId, findingId),
      "Security finding not found",
    );
    if (assignedTo === null) {
      if (!record.assignedTo) return this.toDto(record);
    } else {
      if (record.assignedTo === assignedTo) return this.toDto(record);
      const user = await this.db.users.findById(assignedTo);
      if (!user || user.status !== "ACTIVE") {
        throw ApiError.badRequest("Assignee must be an active user");
      }
      const membership = await this.db.memberships.findByUserAndTenant(
        assignedTo,
        tenantId,
      );
      if (!membership) {
        throw ApiError.badRequest("Assignee must be a member of this tenant");
      }
    }
    const entry = historyEntry("ASSIGNED", actor, {
      from: record.assignedTo,
      to: assignedTo ?? undefined,
    });
    await this.db.securityFindings.updateAssignment(findingId, assignedTo, entry);
    await this.audit.record(tenantId, { actorId: actor.id, actorEmail: actor.email }, {
      action: "security.finding.assigned",
      resourceType: "security_finding",
      resourceId: findingId,
      outcome: "SUCCESS",
      metadata: { assignedTo: assignedTo ?? undefined },
    });
    return this.get(tenantId, findingId);
  }

  /**
   * Part B: records a remediation note on the finding (remediation
   * tracking). The note is stored verbatim (capped server-side) and the
   * history entry preserves the previous note.
   */
  async setRemediation(
    tenantId: string,
    findingId: string,
    note: string,
    actor: { id: string; email: string },
  ): Promise<SecurityFindingDTO> {
    const record = requireFound(
      await this.db.securityFindings.findByTenantAndId(tenantId, findingId),
      "Security finding not found",
    );
    const entry = historyEntry("REMEDIATION_NOTE", actor, {
      note: note.slice(0, 500),
    });
    await this.db.securityFindings.updateRemediation(findingId, note, entry);
    await this.audit.record(tenantId, { actorId: actor.id, actorEmail: actor.email }, {
      action: "security.finding.remediation_noted",
      resourceType: "security_finding",
      resourceId: findingId,
      outcome: "SUCCESS",
      metadata: { hadNote: Boolean(record.remediationNote) },
    });
    return this.get(tenantId, findingId);
  }

  /**
   * Part B: requests a risk acceptance for an open finding. The finding
   * stays OPEN/CONFIRMED until an approver confirms the request; the
   * acceptance carries a mandatory expiry. Security recipients are
   * notified so the request cannot silently stall.
   */
  async requestRiskAcceptance(
    tenantId: string,
    findingId: string,
    input: { status: "WONT_FIX" | "FALSE_POSITIVE"; reason: string; expiresAt: Date },
    actor: { id: string; email: string },
  ): Promise<SecurityFindingDTO> {
    const record = requireFound(
      await this.db.securityFindings.findByTenantAndId(tenantId, findingId),
      "Security finding not found",
    );
    if (!OPEN_STATUSES.includes(record.status)) {
      throw ApiError.badRequest(
        `Risk acceptance can only be requested for OPEN or CONFIRMED findings (current: ${record.status})`,
      );
    }
    if (record.riskAcceptance?.status === "PENDING_APPROVAL") {
      throw ApiError.badRequest("A risk acceptance request is already pending approval");
    }
    if (input.expiresAt.getTime() <= Date.now()) {
      throw ApiError.badRequest("expiresAt must be in the future");
    }
    const riskAcceptance = {
      status: "PENDING_APPROVAL" as const,
      requestedStatus: input.status,
      reason: input.reason,
      requestedById: actor.id,
      requestedAt: new Date(),
      expiresAt: input.expiresAt,
    };
    const entry = historyEntry("RISK_ACCEPTANCE_REQUESTED", actor, {
      from: record.status,
      to: input.status,
      note: input.reason.slice(0, 500),
    });
    await this.db.securityFindings.updateRiskAcceptance(
      findingId,
      riskAcceptance,
      record.status,
      record.acceptedRiskExpiresAt ?? null,
      entry,
    );
    await this.audit.record(tenantId, { actorId: actor.id, actorEmail: actor.email }, {
      action: "security.finding.risk_acceptance_requested",
      resourceType: "security_finding",
      resourceId: findingId,
      outcome: "SUCCESS",
      metadata: {
        requestedStatus: input.status,
        expiresAt: input.expiresAt.toISOString(),
      },
    });
    if (this.notifications) {
      await this.notifications.notify(tenantId, {
        type: "RISK_ACCEPTANCE_PENDING",
        key: `risk-acceptance-pending:${findingId}`,
        subject: `[Pre-Mortem AI] Risk acceptance requested: ${record.ruleId}`,
        body:
          `${actor.email} requested a risk acceptance (${input.status}) for the ` +
          `${record.severity} finding ${record.ruleId} in repository ${record.repository}. ` +
          `Reason: ${input.reason.slice(0, 300)}. An approver must confirm or deny the request.`,
        metadata: { findingId, repository: record.repository },
      });
    }
    return this.get(tenantId, findingId);
  }

  /**
   * Part B: approver decision on a pending risk acceptance.
   * - APPROVE: the finding moves to the requested status (WONT_FIX or
   *   FALSE_POSITIVE) and carries the accepted-risk deadline.
   * - DENY: the finding keeps its current status; the decision is kept on
   *   the record for the audit trail.
   * Approvers can never approve their own request (no self-approval).
   */
  async decideRiskAcceptance(
    tenantId: string,
    findingId: string,
    input: { decision: "APPROVE" | "DENY"; note?: string },
    actor: { id: string; email: string },
  ): Promise<SecurityFindingDTO> {
    const record = requireFound(
      await this.db.securityFindings.findByTenantAndId(tenantId, findingId),
      "Security finding not found",
    );
    const pending = record.riskAcceptance;
    if (!pending || pending.status !== "PENDING_APPROVAL") {
      throw ApiError.badRequest("No risk acceptance request is pending approval");
    }
    if (pending.requestedById && pending.requestedById === actor.id) {
      throw ApiError.badRequest("Approvers cannot approve their own risk acceptance request");
    }
    if (input.decision === "DENY") {
      const denied = {
        ...pending,
        status: "DENIED" as const,
        approvedById: actor.id,
        approvedAt: new Date(),
        decisionNote: input.note,
      };
      const entry = historyEntry("RISK_ACCEPTANCE_DENIED", actor, {
        note: input.note?.slice(0, 500),
      });
      await this.db.securityFindings.updateRiskAcceptance(
        findingId,
        denied,
        record.status,
        record.acceptedRiskExpiresAt ?? null,
        entry,
      );
      await this.audit.record(tenantId, { actorId: actor.id, actorEmail: actor.email }, {
        action: "security.finding.risk_acceptance_denied",
        resourceType: "security_finding",
        resourceId: findingId,
        outcome: "SUCCESS",
      });
      return this.get(tenantId, findingId);
    }
    // APPROVE
    const expiresAt = pending.expiresAt ? new Date(pending.expiresAt) : undefined;
    if (!expiresAt || expiresAt.getTime() <= Date.now()) {
      throw ApiError.badRequest(
        "The requested acceptance expiry has passed — request a new risk acceptance",
      );
    }
    const approved = {
      ...pending,
      status: "APPROVED" as const,
      approvedById: actor.id,
      approvedAt: new Date(),
      decisionNote: input.note,
    };
    const entry = historyEntry("RISK_ACCEPTANCE_APPROVED", actor, {
      from: record.status,
      to: pending.requestedStatus,
      note: input.note?.slice(0, 500),
    });
    await this.db.securityFindings.updateRiskAcceptance(
      findingId,
      approved,
      pending.requestedStatus,
      expiresAt,
      entry,
    );
    await this.audit.record(tenantId, { actorId: actor.id, actorEmail: actor.email }, {
      action: "security.finding.risk_acceptance_approved",
      resourceType: "security_finding",
      resourceId: findingId,
      outcome: "SUCCESS",
      metadata: {
        requestedStatus: pending.requestedStatus,
        expiresAt: expiresAt.toISOString(),
      },
    });
    return this.get(tenantId, findingId);
  }

  /** Overview metrics for the Security Command Center dashboard (B4). */
  async metrics(tenantId: string): Promise<SecurityOverviewDTO> {
    const [
      counts,
      totalFindings,
      recent,
      activeRunning,
      activePending,
      byScanner,
      byRepository,
      recentResolved,
      products,
      engagements,
    ] = await Promise.all([
      this.db.securityFindings.countsByTenant(tenantId),
      this.db.securityFindings.countByTenant(tenantId),
      this.db.securityScans.list(
        tenantId,
        { skip: 0, limit: 1 },
        { since: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      ),
      this.db.securityScans.list(tenantId, { skip: 0, limit: 1 }, { status: "RUNNING" }),
      this.db.securityScans.list(tenantId, { skip: 0, limit: 1 }, { status: "PENDING" }),
      this.db.securityFindings.countOpenByScanner(tenantId),
      this.db.securityFindings.countOpenByRepositoryAll(tenantId, 10),
      this.db.securityFindings.countResolvedSince(
        tenantId,
        new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      ),
      this.db.securityProducts.countByTenant(tenantId, "ACTIVE"),
      this.db.securityEngagements.countActiveByTenant(tenantId),
    ]);
    const openFindings = OPEN_STATUSES.reduce(
      (sum, s) => sum + (counts.byStatus[s] ?? 0),
      0,
    );
    return {
      totalFindings,
      openFindings,
      bySeverity: counts.bySeverity,
      byStatus: counts.byStatus,
      byScanner,
      byRepository,
      recentResolved,
      recentScans: recent.total,
      activeScans: activeRunning.total + activePending.total,
      products,
      engagements,
    };
  }

  /** B9 retention: removes findings last seen before the cutoff (audited). */
  async purgeRetention(tenantId: string, olderThan: Date): Promise<number> {
    const removed = await this.db.securityFindings.deleteOlderThan(tenantId, olderThan);
    if (removed > 0) {
      await this.audit.record(
        tenantId,
        { actorId: "system", actorEmail: "system@premortem.local" },
        {
          action: "security.findings.purged",
          resourceType: "security_finding",
          resourceId: tenantId,
          outcome: "SUCCESS",
          metadata: { removed, olderThan: olderThan.toISOString() },
        },
      );
    }
    return removed;
  }

  private toUpsertItem(
    scan: SecurityScanRecord,
    finding: ScannerFinding,
  ): Omit<
    SecurityFindingRecord,
    "id" | "status" | "acceptedRiskExpiresAt" | "assignedTo" | "remediationNote" | "riskAcceptance" | "history" | "firstSeenAt" | "lastSeenAt" | "createdAt" | "updatedAt"
  > {
    return {
      tenantId: scan.tenantId,
      scanId: scan.id,
      dedupKey: dedupKeyOf(scan.scanner, scan.repository, finding),
      scanner: scan.scanner,
      ruleId: finding.ruleId,
      severity: finding.severity as ScanSeverity,
      filePath: finding.filePath,
      line: finding.line,
      message: finding.message,
      evidence: finding.evidence,
      reference: finding.reference,
      repository: scan.repository,
      branch: scan.branch,
      commitSha: finding.commitSha ?? scan.commitSha,
      projectId: scan.projectId,
      engagementId: scan.engagementId,
    };
  }

  /** Public DTO — dedupKey is internal bookkeeping, never exposed. */
  private toDto(record: SecurityFindingRecord): SecurityFindingDTO {
    return {
      id: record.id,
      scanId: record.scanId,
      scanner: record.scanner,
      ruleId: record.ruleId,
      severity: record.severity,
      filePath: record.filePath,
      line: record.line,
      message: record.message,
      evidence: record.evidence,
      reference: record.reference,
      repository: record.repository,
      branch: record.branch,
      commitSha: record.commitSha,
      projectId: record.projectId,
      engagementId: record.engagementId,
      status: record.status,
      acceptedRiskExpiresAt: record.acceptedRiskExpiresAt?.toISOString() ?? null,
      assignedTo: record.assignedTo ?? null,
      remediationNote: record.remediationNote,
      riskAcceptance: record.riskAcceptance
        ? {
            status: record.riskAcceptance.status,
            requestedStatus: record.riskAcceptance.requestedStatus,
            reason: record.riskAcceptance.reason ?? "",
            requestedById: record.riskAcceptance.requestedById,
            requestedAt: record.riskAcceptance.requestedAt?.toISOString(),
            approvedById: record.riskAcceptance.approvedById,
            approvedAt: record.riskAcceptance.approvedAt?.toISOString(),
            decisionNote: record.riskAcceptance.decisionNote,
            expiresAt: record.riskAcceptance.expiresAt?.toISOString(),
          }
        : undefined,
      history: record.history.map((entry) => ({
        action: entry.action,
        from: entry.from,
        to: entry.to,
        actorId: entry.actorId,
        actorEmail: entry.actorEmail,
        note: entry.note,
        at: entry.at.toISOString(),
      })),
      firstSeenAt: record.firstSeenAt.toISOString(),
      lastSeenAt: record.lastSeenAt.toISOString(),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
