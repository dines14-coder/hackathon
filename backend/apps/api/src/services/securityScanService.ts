import {
  SCAN_SEVERITIES,
  SCANNER_KINDS,
  ScanOutcome,
  ScanSeverity,
  ScanStatus,
  SecurityScanCreateInput,
  SecurityScanDTO,
  SecurityScanQueryInput,
  TERMINAL_SCAN_STATUSES,
} from "@premortem/shared";
import {
  ScanResultSummary,
  scannerRegistry,
} from "@premortem/connectors";
import { ApiError, requireFound } from "../errors";
import { EnqueueJob } from "../queue";
import { Db, ListOptions, SecurityScanRecord } from "../repos";
import { AuditService } from "./auditService";
import { SecurityNotificationService } from "./notificationService";

/**
 * Security Command Center scan orchestration (B2).
 *
 * The API NEVER executes scanner binaries: `request` persists a PENDING
 * record and hands the scan to the `security-scans` queue. Isolated scan
 * workers run the actual checkout + scanner processes and report back via
 * `markStarted` / `complete` / `markFailed`. Results are real worker output
 * only — nothing is ever fabricated here.
 */
export interface SecurityScanActor {
  id: string;
  email: string;
  role: string;
}

export const SYSTEM_SCAN_ACTOR: SecurityScanActor = {
  id: "system",
  email: "system@premortem.local",
  role: "SYSTEM",
};

const OUTCOME_TO_STATUS: Record<ScanOutcome, ScanStatus> = {
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
  TIMED_OUT: "TIMED_OUT",
  INCOMPLETE: "INCOMPLETE",
};

function countBySeverity(
  summary: ScanResultSummary,
): Partial<Record<ScanSeverity, number>> {
  const counts: Partial<Record<ScanSeverity, number>> = {};
  for (const severity of SCAN_SEVERITIES) {
    const n = summary.findings.filter((f) => f.severity === severity).length;
    if (n > 0) counts[severity] = n;
  }
  return counts;
}

export class SecurityScanService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly enqueue?: EnqueueJob,
    private readonly notifications?: SecurityNotificationService,
  ) {}

  /**
   * Creates a PENDING scan and enqueues it for an isolated scan worker.
   * The repository must be an owner/name pair (validated in the route
   * schema) so the worker can only ever clone from github.com.
   */
  async request(
    tenantId: string,
    input: SecurityScanCreateInput,
    actor: SecurityScanActor,
  ): Promise<SecurityScanDTO> {
    if (!SCANNER_KINDS.includes(input.scanner)) {
      throw ApiError.badRequest(`Unknown scanner: ${input.scanner}`);
    }
    scannerRegistry.getByKind(input.scanner);
    if (input.projectId) {
      requireFound(
        await this.db.projects.findByTenantAndId(tenantId, input.projectId),
        "Project not found",
      );
    }
    // Part B: scans can be grouped under a security engagement ("test").
    if (input.engagementId) {
      const engagement = requireFound(
        await this.db.securityEngagements.findByTenantAndId(
          tenantId,
          input.engagementId,
        ),
        "Security engagement not found",
      );
      if (engagement.status === "CLOSED") {
        throw ApiError.badRequest("Closed engagements cannot receive new scans");
      }
      // The scan inherits the engagement's branch when the caller did not
      // scope it explicitly.
      if (!input.branch && engagement.branch) {
        input = { ...input, branch: engagement.branch };
      }
    }
    const record = await this.db.securityScans.create({
      tenantId,
      scanner: input.scanner,
      repository: input.repository,
      branch: input.branch,
      commitSha: input.commitSha,
      projectId: input.projectId,
      engagementId: input.engagementId,
      trigger: input.trigger ?? "MANUAL",
      triggerRef: input.triggerRef,
      status: "PENDING",
      truncated: false,
      requestedBy: actor.id,
    });
    if (this.enqueue) {
      try {
        await this.enqueue({
          queue: "security-scans",
          data: { scanId: record.id, tenantId },
        });
      } catch (err) {
        // A scan whose job never reached the broker must not linger PENDING
        // forever — record the failure honestly and surface the error.
        await this.db.securityScans.update(record.id, {
          status: "FAILED",
          outcome: "FAILED",
          errorMessage: "scan job could not be enqueued",
          finishedAt: new Date(),
        });
        throw err;
      }
    }
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "security.scan.requested",
        resourceType: "security_scan",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: {
          scanner: record.scanner,
          repository: record.repository,
          trigger: record.trigger,
        },
      },
    );
    return this.toDto(record);
  }

  /** Worker hook: PENDING → RUNNING (idempotent for crash re-delivery). */
  async markStarted(scanId: string): Promise<void> {
    const record = await this.db.securityScans.findById(scanId);
    if (!record) return;
    if (record.status !== "PENDING") return;
    await this.db.securityScans.update(scanId, {
      status: "RUNNING",
      startedAt: new Date(),
      errorMessage: undefined,
    });
  }

  /**
   * Worker hook: persists a real scan summary. Idempotent — a terminal scan
   * is never overwritten by a late re-delivery. Only counts and outcome are
   * stored; finding contents flow through the scan-ingestion pipeline (B3).
   */
  async complete(scanId: string, summary: ScanResultSummary): Promise<SecurityScanDTO> {
    const record = requireFound(
      await this.db.securityScans.findById(scanId),
      "Security scan not found",
    );
    if (TERMINAL_SCAN_STATUSES.includes(record.status)) {
      return this.toDto(record);
    }
    const status = OUTCOME_TO_STATUS[summary.outcome];
    const severityCounts = countBySeverity(summary);
    await this.db.securityScans.update(scanId, {
      status,
      outcome: summary.outcome,
      findingsCount: summary.findings.length,
      severityCounts,
      truncated: summary.truncated,
      errorMessage: summary.errorMessage,
      finishedAt: new Date(),
    });
    await this.audit.record(
      record.tenantId,
      { actorId: SYSTEM_SCAN_ACTOR.id, actorEmail: SYSTEM_SCAN_ACTOR.email },
      {
        action: "security.scan.completed",
        resourceType: "security_scan",
        resourceId: scanId,
        outcome: summary.outcome === "COMPLETED" ? "SUCCESS" : "FAILURE",
        metadata: {
          scanner: record.scanner,
          outcome: summary.outcome,
          findingsCount: summary.findings.length,
        },
      },
    );
    // B7: a failed mandatory scan (pipeline-stage trigger) notifies security
    // operators. Dedup is per scan, so late re-deliveries never duplicate.
    if (summary.outcome !== "COMPLETED" && record.trigger === "PIPELINE_STAGE") {
      await this.notifyScanFailed(record);
    }
    return this.get(record.tenantId, scanId);
  }

  /** Worker hook: terminal failure outside of a scanner summary (B2). */
  async markFailed(scanId: string, message: string): Promise<void> {
    const record = await this.db.securityScans.findById(scanId);
    if (!record) return;
    if (TERMINAL_SCAN_STATUSES.includes(record.status)) return;
    await this.db.securityScans.update(scanId, {
      status: "FAILED",
      outcome: "FAILED",
      errorMessage: message.slice(0, 2_000),
      finishedAt: new Date(),
    });
    await this.audit.record(
      record.tenantId,
      { actorId: SYSTEM_SCAN_ACTOR.id, actorEmail: SYSTEM_SCAN_ACTOR.email },
      {
        action: "security.scan.failed",
        resourceType: "security_scan",
        resourceId: scanId,
        outcome: "FAILURE",
        metadata: { scanner: record.scanner },
      },
    );
    if (record.trigger === "PIPELINE_STAGE") {
      await this.notifyScanFailed(record);
    }
  }

  /** B7: SCAN_FAILED outbox event for a failed mandatory (pipeline) scan. */
  private async notifyScanFailed(record: SecurityScanRecord): Promise<void> {
    if (!this.notifications) return;
    await this.notifications.notify(record.tenantId, {
      type: "SCAN_FAILED",
      key: `scan-failed:${record.id}`,
      subject: `[Pre-Mortem AI] Mandatory security scan failed: ${record.repository}`,
      body:
        `The mandatory ${record.scanner} scan for repository ${record.repository}` +
        `${record.branch ? ` (${record.branch})` : ""} failed with status ` +
        `${record.status}${record.errorMessage ? `: ${record.errorMessage.slice(0, 300)}` : ""}.`,
      metadata: {
        scanId: record.id,
        scanner: record.scanner,
        repository: record.repository,
        status: record.status,
      },
    });
  }

  async get(tenantId: string, scanId: string): Promise<SecurityScanDTO> {
    const record = requireFound(
      await this.db.securityScans.findByTenantAndId(tenantId, scanId),
      "Security scan not found",
    );
    return this.toDto(record);
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: SecurityScanQueryInput,
  ): Promise<{ items: SecurityScanDTO[]; page: number; pageSize: number; total: number }> {
    const result = await this.db.securityScans.list(tenantId, opts, {
      projectId: filters.projectId,
      scanner: filters.scanner,
      status: filters.status,
      engagementId: filters.engagementId,
    });
    return {
      items: result.items.map((r) => this.toDto(r)),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  /** Public DTO — counts only, never finding contents or scanner output. */
  private toDto(record: SecurityScanRecord): SecurityScanDTO {
    const def = scannerRegistry.getByKind(record.scanner);
    return {
      id: record.id,
      scanner: record.scanner,
      scannerName: def.name,
      repository: record.repository,
      branch: record.branch,
      commitSha: record.commitSha,
      projectId: record.projectId,
      engagementId: record.engagementId,
      trigger: record.trigger,
      triggerRef: record.triggerRef,
      status: record.status,
      outcome: record.outcome,
      findingsCount: record.findingsCount ?? 0,
      severityCounts: record.severityCounts ?? {},
      truncated: record.truncated ?? false,
      errorMessage: record.errorMessage,
      requestedBy: record.requestedBy,
      startedAt: record.startedAt?.toISOString(),
      finishedAt: record.finishedAt?.toISOString(),
      findingsIngestedAt: record.findingsIngestedAt?.toISOString(),
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
