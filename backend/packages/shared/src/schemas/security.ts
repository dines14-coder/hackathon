import { z } from "zod";
import {
  CRITICALITIES,
  ENGAGEMENT_STATUSES,
  FINDING_STATUSES,
  NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_STATUSES,
  PRODUCT_STATUSES,
  SCAN_SEVERITIES,
  SCAN_STATUSES,
  SCAN_TRIGGERS,
  SCANNER_KINDS,
  BusinessCriticality,
  EngagementStatus,
  FindingStatus,
  GateVerdict,
  NotificationEventType,
  NotificationStatus,
  ProductStatus,
  ScanOutcome,
  ScanSeverity,
  ScannerKind,
  ScanStatus,
  ScanTrigger,
} from "../enums";

/**
 * Security Command Center (Phase 3) request/response shapes.
 *
 * The repository must be a plain GitHub owner/name pair — full URLs are
 * rejected so a user-supplied value can never point a checkout at an
 * arbitrary host (SSRF guard, spec B9).
 */
export const securityScanCreateSchema = z.object({
  scanner: z.enum(SCANNER_KINDS),
  repository: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "repository must be owner/name"),
  branch: z.string().min(1).max(100).regex(/^[A-Za-z0-9._/-]+$/).optional(),
  commitSha: z.string().min(7).max(64).regex(/^[0-9a-f]+$/).optional(),
  projectId: z.string().min(1).max(64).optional(),
  /** Security engagement (test group) this scan belongs to (Part B). */
  engagementId: z.string().min(1).max(64).optional(),
  trigger: z.enum(SCAN_TRIGGERS).optional(),
  triggerRef: z.string().min(1).max(200).optional(),
});
export type SecurityScanCreateInput = z.infer<typeof securityScanCreateSchema>;

export const securityScanQuerySchema = z.object({
  scanner: z.enum(SCANNER_KINDS).optional(),
  status: z.enum(SCAN_STATUSES).optional(),
  projectId: z.string().min(1).max(64).optional(),
  /** Narrow to one security engagement (Part B workspace drill-down). */
  engagementId: z.string().min(1).max(64).optional(),
});
export type SecurityScanQueryInput = z.infer<typeof securityScanQuerySchema>;

/** Serialized scan record — counts only, never finding contents. */
export interface SecurityScanDTO {
  id: string;
  scanner: ScannerKind;
  scannerName: string;
  repository: string;
  branch?: string;
  commitSha?: string;
  projectId?: string;
  /** Security engagement (test group) this scan belongs to (Part B). */
  engagementId?: string;
  trigger: ScanTrigger;
  triggerRef?: string;
  status: ScanStatus;
  outcome?: ScanOutcome;
  findingsCount: number;
  severityCounts: Partial<Record<ScanSeverity, number>>;
  truncated: boolean;
  errorMessage?: string;
  requestedBy?: string;
  startedAt?: string;
  finishedAt?: string;
  /** Set once findings were durably ingested (B3 idempotency marker). */
  findingsIngestedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Finding query filters (B3). Findings are always tenant-scoped by the
 * authenticated context; these filters narrow within the tenant.
 */
export const securityFindingQuerySchema = z.object({
  status: z.enum(FINDING_STATUSES).optional(),
  severity: z.enum(SCAN_SEVERITIES).optional(),
  scanner: z.enum(SCANNER_KINDS).optional(),
  scanId: z.string().min(1).max(64).optional(),
  projectId: z.string().min(1).max(64).optional(),
  /** Narrow to one security engagement (Part B workspace drill-down). */
  engagementId: z.string().min(1).max(64).optional(),
  /** Narrow to findings assigned to one user (Part B). */
  assignedTo: z.string().min(1).max(64).optional(),
  q: z.string().min(1).max(200).optional(),
});
export type SecurityFindingQueryInput = z.infer<typeof securityFindingQuerySchema>;

/**
 * Lifecycle transition (B3): status, assignment and remediation tracking.
 * Severities are scanner-owned and never editable.
 * acceptedRiskExpiresAt marks an accepted-risk deadline (B3/B7); it is only
 * meaningful for WONT_FIX/FALSE_POSITIVE and is cleared when the status
 * leaves those states.
 */
export const securityFindingUpdateSchema = z
  .object({
    status: z.enum(FINDING_STATUSES).optional(),
    acceptedRiskExpiresAt: z
      .string()
      .datetime({ offset: true })
      .optional()
      .nullable(),
    /** Finding assignment (Part B) — empty string clears the assignment. */
    assignedTo: z.string().min(1).max(64).optional().nullable(),
    /** Remediation tracking (Part B) — recorded verbatim, capped server-side. */
    remediationNote: z.string().min(1).max(2_000).optional(),
  })
  .refine(
    (v) =>
      v.acceptedRiskExpiresAt === undefined ||
      v.acceptedRiskExpiresAt === null ||
      v.status === "WONT_FIX" ||
      v.status === "FALSE_POSITIVE",
    {
      message: "acceptedRiskExpiresAt is only valid for WONT_FIX or FALSE_POSITIVE",
    },
  );
export type SecurityFindingUpdateInput = z.infer<typeof securityFindingUpdateSchema>;

/**
 * Risk acceptance request (Part B): moving a finding to WONT_FIX or
 * FALSE_POSITIVE through the approval workflow. A reason is mandatory and
 * the acceptance must expire; approvers then confirm or deny the request.
 */
export const riskAcceptanceRequestSchema = z.object({
  status: z.enum(["WONT_FIX", "FALSE_POSITIVE"]),
  reason: z.string().min(1).max(2_000),
  expiresAt: z.string().datetime({ offset: true }),
});
export type RiskAcceptanceRequestInput = z.infer<typeof riskAcceptanceRequestSchema>;

/** Approver decision on a pending risk acceptance (Part B). */
export const riskAcceptanceDecisionSchema = z.object({
  decision: z.enum(["APPROVE", "DENY"]),
  note: z.string().max(2_000).optional(),
});
export type RiskAcceptanceDecisionInput = z.infer<
  typeof riskAcceptanceDecisionSchema
>;

/**
 * Serialized risk acceptance (Part B). Only APPROVED acceptances carry an
 * active accepted-risk deadline on the finding.
 */
export interface RiskAcceptanceDTO {
  status: "PENDING_APPROVAL" | "APPROVED" | "DENIED";
  requestedStatus: "WONT_FIX" | "FALSE_POSITIVE";
  reason: string;
  requestedById?: string;
  requestedAt?: string;
  approvedById?: string;
  approvedAt?: string;
  decisionNote?: string;
  expiresAt?: string;
}

/** One entry of a finding's history (reopened/resolved transitions). */
export interface FindingHistoryEntryDTO {
  action: string;
  from?: string;
  to?: string;
  actorId?: string;
  actorEmail?: string;
  note?: string;
  at: string;
}

/**
 * Serialized finding. Evidence of secret findings is already redacted by the
 * scanner adapter; nothing here ever contains raw credentials.
 */
export interface SecurityFindingDTO {
  id: string;
  scanId: string;
  scanner: ScannerKind;
  ruleId: string;
  severity: ScanSeverity;
  filePath?: string;
  line?: number;
  message?: string;
  evidence?: string;
  reference?: string;
  repository: string;
  branch?: string;
  commitSha?: string;
  projectId?: string;
  /** Engagement (test group) the scan belongs to, when configured. */
  engagementId?: string;
  status: FindingStatus;
  /** Accepted-risk deadline (B3/B7) — set only for WONT_FIX/FALSE_POSITIVE. */
  acceptedRiskExpiresAt?: string | null;
  /** Finding assignment (Part B) — user id or null when unassigned. */
  assignedTo?: string | null;
  /** Remediation tracking (Part B) — most recent remediation note. */
  remediationNote?: string;
  /** Risk acceptance workflow state (Part B). */
  riskAcceptance?: RiskAcceptanceDTO;
  /** Status transition history — reopened/resolved trail (Part B). */
  history: FindingHistoryEntryDTO[];
  firstSeenAt: string;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
}

/** Security Command Center overview metrics (B4 dashboard contract). */
export interface SecurityOverviewDTO {
  totalFindings: number;
  openFindings: number;
  bySeverity: Partial<Record<ScanSeverity, number>>;
  byStatus: Partial<Record<FindingStatus, number>>;
  /** Open findings grouped by scanner (Part B dashboard). */
  byScanner: Partial<Record<ScannerKind, number>>;
  /** Open findings grouped by repository (Part B dashboard). */
  byRepository: Record<string, number>;
  /** Findings resolved (FIXED) in the last 30 days (Part B dashboard). */
  recentResolved: number;
  recentScans: number;
  activeScans: number;
  /** Security workspace counts (Part B). */
  products: number;
  engagements: number;
}

/* ------------------------------------------------------------------ */
/* B6: security policies and release gates                              */
/* ------------------------------------------------------------------ */

/**
 * A single policy rule. The discriminated union keeps each rule's
 * parameters statically validated; evaluation is deterministic and always
 * runs server-side (a caller can never self-attest a PASS).
 */
export const securityPolicyRuleSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("MAX_FINDINGS"),
    // Count open findings at this severity or worse; UNKNOWN can never
    // satisfy a threshold.
    severity: z.enum(SCAN_SEVERITIES).refine((s) => s !== "UNKNOWN", {
      message: "UNKNOWN findings can never satisfy a threshold",
    }),
    limit: z.number().int().min(0).max(100_000),
  }),
  z.object({
    type: z.literal("BLOCK_SECRET"),
  }),
  z.object({
    type: z.literal("REQUIRE_SCAN"),
    scanner: z.enum(SCANNER_KINDS),
  }),
]);
export type SecurityPolicyRule = z.infer<typeof securityPolicyRuleSchema>;

export const securityPolicyCreateSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  projectId: z.string().min(1).max(64).optional(),
  rules: z.array(securityPolicyRuleSchema).min(1).max(20),
  enabled: z.boolean().optional(),
});
export type SecurityPolicyCreateInput = z.infer<typeof securityPolicyCreateSchema>;

export const securityPolicyUpdateSchema = securityPolicyCreateSchema.partial();
export type SecurityPolicyUpdateInput = z.infer<typeof securityPolicyUpdateSchema>;

/**
 * Gate evaluation request. projectId is optional: when omitted the gate
 * evaluates tenant-level policies only.
 */
export const securityGateEvaluateSchema = z.object({
  repository: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "repository must be owner/name"),
  branch: z.string().min(1).max(100).regex(/^[A-Za-z0-9._/-]+$/).optional(),
  commitSha: z.string().min(7).max(64).regex(/^[0-9a-f]+$/).optional(),
  projectId: z.string().min(1).max(64).optional(),
});
export type SecurityGateEvaluateInput = z.infer<typeof securityGateEvaluateSchema>;

/** Serialized policy (B6). Rules are stored exactly as submitted. */
export interface SecurityPolicyDTO {
  id: string;
  name: string;
  description?: string;
  projectId?: string;
  rules: SecurityPolicyRule[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** One policy's contribution to a gate evaluation. */
export interface SecurityGateCheckDTO {
  policyId: string;
  policyName: string;
  rule: SecurityPolicyRule;
  verdict: GateVerdict;
  detail: string;
}

/** Result of evaluating every applicable policy for a release (B6). */
export interface SecurityGateEvaluationDTO {
  repository: string;
  branch?: string;
  commitSha?: string;
  projectId?: string;
  verdict: GateVerdict;
  checks: SecurityGateCheckDTO[];
  /**
   * Human-readable explanation of the verdict. When no enabled policy
   * applied, the verdict is INSUFFICIENT_EVIDENCE (mandatory rules absent)
   * and this field explains why — a gate can never default to PASS.
   */
  summary: string;
  evaluatedAt: string;
}

/* ------------------------------------------------------------------ */
/* B7: security notifications                                          */
/* ------------------------------------------------------------------ */

/**
 * Serialized outbox notification. status SENT means the configured real
 * provider accepted the email — a PENDING/FAILED entry is never presented
 * as delivered. Bodies are composed from rule ids, severities and locations
 * only; secret contents never appear here.
 */
export interface SecurityNotificationDTO {
  id: string;
  eventType: NotificationEventType;
  subject: string;
  body: string;
  recipientEmail: string;
  status: NotificationStatus;
  attempts: number;
  sentAt?: string | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** List filters for the notification outbox API (B7). */
export const securityNotificationQuerySchema = z.object({
  status: z.enum(NOTIFICATION_STATUSES).optional(),
  eventType: z.enum(NOTIFICATION_EVENT_TYPES).optional(),
});
export type SecurityNotificationQueryInput = z.infer<
  typeof securityNotificationQuerySchema
>;

/**
 * Worker delivery-job payload (B7): ids only — subject/body/recipient are
 * read from the persisted outbox record, never trusted from the job.
 */
export const notificationDeliveryJobSchema = z.object({
  notificationId: z.string().min(1).max(64),
  tenantId: z.string().min(1).max(64),
});
export type NotificationDeliveryJob = z.infer<typeof notificationDeliveryJobSchema>;

/* ------------------------------------------------------------------ */
/* Part B — Security Workspace: products, engagements, reports         */
/* ------------------------------------------------------------------ */

/**
 * Security product (application) — the DefectDojo-style grouping unit for
 * engagements, scans and findings. `projectId` optionally links the product
 * to an existing platform Project; findings stay tenant-scoped regardless.
 */
export const securityProductCreateSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(1_000).optional(),
  businessCriticality: z.enum(CRITICALITIES).optional(),
  keyContact: z.string().max(120).optional(),
  productType: z.string().max(80).optional(),
  repository: z
    .string()
    .max(200)
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "repository must be owner/name")
    .optional(),
  projectId: z.string().min(1).max(64).optional(),
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
});
export type SecurityProductCreateInput = z.infer<typeof securityProductCreateSchema>;

export const securityProductUpdateSchema = securityProductCreateSchema
  .partial()
  .extend({ status: z.enum(PRODUCT_STATUSES).optional() });
export type SecurityProductUpdateInput = z.infer<typeof securityProductUpdateSchema>;

export const securityProductQuerySchema = z.object({
  q: z.string().min(1).max(200).optional(),
  status: z.enum(PRODUCT_STATUSES).optional(),
});
export type SecurityProductQueryInput = z.infer<typeof securityProductQuerySchema>;

/** Serialized security product (Part B). */
export interface SecurityProductDTO {
  id: string;
  name: string;
  description?: string;
  businessCriticality: BusinessCriticality;
  keyContact?: string;
  productType?: string;
  repository?: string;
  projectId?: string;
  tags: string[];
  status: ProductStatus;
  /** Roll-up metrics computed from persisted scans/findings. */
  openFindings: number;
  engagementCount: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Security engagement — a bounded security activity (test group) against one
 * product. Scans are linked to an engagement via `engagementId`.
 */
export const securityEngagementCreateSchema = z.object({
  productId: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  description: z.string().max(1_000).optional(),
  leadUserId: z.string().min(1).max(64).optional(),
  startDate: z.string().date().optional(),
  endDate: z.string().date().optional(),
  repository: z
    .string()
    .max(200)
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "repository must be owner/name")
    .optional(),
  branch: z.string().min(1).max(100).regex(/^[A-Za-z0-9._/-]+$/).optional(),
});
export type SecurityEngagementCreateInput = z.infer<
  typeof securityEngagementCreateSchema
>;

export const securityEngagementUpdateSchema = securityEngagementCreateSchema
  .partial()
  .extend({ status: z.enum(ENGAGEMENT_STATUSES).optional() });
export type SecurityEngagementUpdateInput = z.infer<
  typeof securityEngagementUpdateSchema
>;

export const securityEngagementQuerySchema = z.object({
  productId: z.string().min(1).max(64).optional(),
  status: z.enum(ENGAGEMENT_STATUSES).optional(),
});
export type SecurityEngagementQueryInput = z.infer<
  typeof securityEngagementQuerySchema
>;

/** Serialized security engagement (Part B). */
export interface SecurityEngagementDTO {
  id: string;
  productId: string;
  name: string;
  description?: string;
  leadUserId?: string;
  startDate?: string;
  endDate?: string;
  repository?: string;
  branch?: string;
  status: EngagementStatus;
  /** Roll-up metrics computed from persisted scans/findings. */
  scanCount: number;
  openFindings: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Security report (Part B): a snapshot computed from persisted data only.
 * The findings breakdown counts OPEN/CONFIRMED findings by severity.
 */
export interface SecurityReportDTO {
  generatedAt: string;
  tenantName: string;
  products: {
    total: number;
    active: number;
  };
  engagements: {
    total: number;
    active: number;
  };
  findings: {
    total: number;
    open: number;
    resolved30d: number;
    bySeverity: Partial<Record<ScanSeverity, number>>;
    byScanner: Partial<Record<ScannerKind, number>>;
    topRepositories: { repository: string; openFindings: number }[];
  };
  scans: {
    total: number;
    failed30d: number;
    running: number;
  };
}
