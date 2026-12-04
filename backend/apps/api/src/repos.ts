import {
  AlertSeverity,
  AlertStatus,
  AuditOutcome,
  BusinessCriticality,
  ClassificationRule,
  ConnectorCapability,
  ConnectorCategory,
  DependencyKind,
  EnvironmentKind,
  EvidenceKind,
  ExecutionStatus,
  ExecutionTrigger,
  HealthStatus,
  IncidentEventType,
  IncidentPriority,
  IncidentSeverity,
  IncidentSource,
  IncidentStatus,
  FindingStatus,
  IntegrationStatus,
  LogSeverity,
  MonitoringMetric,
  MonitoringSource,
  NotificationChannel,
  NotificationDeliveryStatus,
  NotificationEventType,
  NotificationStatus,
  PipelineDefinitionDTO,
  PipelineStageType,
  PipelineStatus,
  ProjectStatus,
  ProviderMode,
  Role,
  RootCauseType,
  ScanOutcome,
  ScannerKind,
  ScanSeverity,
  ScanStatus,
  ScanTrigger,
  SecurityPolicyRule,
  UserStatus,
  WebhookEventStatus,
} from "@premortem/shared";

/**
 * Plain record shapes exchanged between services and the persistence layer.
 * Services never touch Mongoose documents directly — this keeps business
 * logic testable with in-memory fakes and portable across storage backends.
 */

export interface TenantRecord {
  id: string;
  name: string;
  slug: string;
  status: "ACTIVE" | "SUSPENDED";
  createdAt: Date;
}

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  name: string;
  status: UserStatus;
  lastLoginAt?: Date;
  passwordChangedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** Organization-level membership: user ↔ tenant with a role. */
export interface MembershipRecord {
  id: string;
  userId: string;
  tenantId: string;
  role: Role;
}

/** Project-level membership: additive project-scoped permissions. */
export interface ProjectMembershipRecord {
  id: string;
  userId: string;
  projectId: string;
  role: Role;
}

export interface SessionRecord {
  id: string;
  userId: string;
  tenantId: string;
  tokenHash: string;
  familyId: string;
  csrfHash: string;
  expiresAt: Date;
  /** Set when this session was rotated; reuse detection revokes the family. */
  replacedById?: string;
  revokedAt?: Date;
  ip?: string;
  userAgent?: string;
  createdAt: Date;
}

export interface AuditRecord {
  id: string;
  tenantId: string;
  actorId?: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  outcome: AuditOutcome;
  metadata?: Record<string, string | number | boolean | undefined>;
  ip?: string;
  userAgent?: string;
  createdAt: Date;
}

export interface ProjectRecord {
  id: string;
  tenantId: string;
  code: string;
  name: string;
  description?: string;
  appType?: string;
  department?: string;
  techStack: string[];
  repositoryUrl?: string;
  ownerId?: string;
  technicalOwnerId?: string;
  criticality: BusinessCriticality;
  status: ProjectStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface EnvironmentRecord {
  id: string;
  tenantId: string;
  projectId: string;
  name: string;
  kind: EnvironmentKind;
  isProduction: boolean;
  baseUrl?: string;
  description?: string;
  requireRole?: Role;
  createdAt: Date;
  updatedAt: Date;
}

export interface ClassificationPolicyRecord {
  id: string;
  tenantId: string;
  rules: ClassificationRule[];
  updatedBy?: string;
  updatedAt: Date;
}

export interface SecretRecord {
  id: string;
  tenantId: string;
  scope: string;
  key: string;
  ciphertext: string;
  iv: string;
  authTag: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface LoginAttemptRecord {
  id: string;
  emailLower: string;
  failures: number;
  lockedUntil?: Date;
  updatedAt: Date;
}

export interface PasswordResetRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt?: Date;
  createdAt: Date;
}

export interface InviteRecord {
  id: string;
  tenantId: string;
  email: string;
  role: Role;
  tokenHash: string;
  expiresAt: Date;
  acceptedAt?: Date;
  invitedById: string;
  createdAt: Date;
}

/** Installation-state record (e.g. one-time Super Admin bootstrap claim). */
export interface SystemStateRecord {
  id: string;
  key: string;
  value: string;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Phase 2 — Universal Integration Hub records
// ---------------------------------------------------------------------------

/** Tenant integration instance (connector + configuration + credentials ref). */
export interface IntegrationRecord {
  id: string;
  tenantId: string;
  connectorId: string;
  name: string;
  category: ConnectorCategory;
  /** Non-secret configuration. Credential VALUES live in the secret store. */
  config: Record<string, string>;
  /** Credential keys present in the secret store — never the values. */
  credentialKeys: string[];
  capabilities: ConnectorCapability[];
  status: IntegrationStatus;
  enabled: boolean;
  lastTest?: { ok: boolean; message: string; testedAt: Date } | null;
  lastError?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PipelineRecord {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  projectId?: string;
  environmentId?: string;
  status: PipelineStatus;
  /** Increments on every publish; DRAFT edits never bump the version. */
  version: number;
  definition: PipelineDefinitionDTO;
  triggers: { type: "MANUAL" | "SCM_PUSH" | "SCM_PR" | "SCHEDULE"; config?: Record<string, string> }[];
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Immutable snapshot published with a version bump. */
export interface PipelineVersionRecord {
  id: string;
  tenantId: string;
  pipelineId: string;
  version: number;
  definition: PipelineDefinitionDTO;
  publishedBy: string;
  createdAt: Date;
}

/** Per-stage execution state — real external data only, never fabricated. */
export interface StageExecutionDetail {
  stageId: string;
  name: string;
  type: PipelineStageType;
  provider?: string;
  status: ExecutionStatus;
  /** Reference to the external run executing this stage (CI run or own scan). */
  externalRef?: { provider?: string; repo?: string; runId?: number; url?: string; scanId?: string };
  /** Dispatch config snapshot (repo/workflowId/ref) recorded at trigger time. */
  config?: Record<string, unknown>;
  attempts: number;
  error?: string;
  startedAt?: Date;
  endedAt?: Date;
  /**
   * Set atomically by claimStageDispatch BEFORE the external dispatch call.
   * A PENDING stage that already carries dispatchedAt was claimed by a
   * process that crashed mid-flight — it must NEVER be re-dispatched.
   */
  dispatchedAt?: Date;
  /** Set when a cancellation was requested from the provider (not confirmed). */
  cancelRequestedAt?: Date;
}

export interface PipelineExecutionRecord {
  id: string;
  tenantId: string;
  pipelineId: string;
  pipelineVersion: number;
  status: ExecutionStatus;
  trigger: ExecutionTrigger;
  commitSha?: string;
  branch?: string;
  environmentId?: string;
  /** Project the execution was triggered for — release gates are project-scoped (B6). */
  projectId?: string;
  /** Reference to the PRIMARY external CI execution — never fabricated. */
  externalRef?: { provider: string; repo: string; runId?: number; url?: string };
  /** Per-stage status snapshot (stage id → status). */
  stageStatuses: Record<string, ExecutionStatus>;
  /** Per-stage details: external refs, attempts, errors, times. */
  stageDetails: StageExecutionDetail[];
  /**
   * Immutable published definition captured at trigger time — deferred stage
   * dispatch (A1) always runs against this snapshot, never the live pipeline
   * which may have been edited since.
   */
  definitionSnapshot?: PipelineDefinitionDTO;
  /**
   * Webhook event that triggered this execution (idempotency key — one
   * execution per pipeline per event, enforced by a unique index).
   */
  sourceEventId?: string;
  /** When a cancellation was requested from the provider (not yet confirmed). */
  cancelRequestedAt?: Date;
  /** Bounded counter for the stale-execution reconciliation sweep. */
  recoveryAttempts?: number;
  /** Trigger-time inputs, persisted for deferred stage dispatch + conditions. */
  inputs?: Record<string, string>;
  error?: string;
  startedAt?: Date;
  endedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebhookEventRecord {
  id: string;
  tenantId: string;
  integrationId: string;
  eventType: string;
  /** GitHub delivery id — the deduplication key. */
  deliveryId?: string;
  status: WebhookEventStatus;
  /** Non-sensitive one-line summary of the event. */
  summary?: string;
  /** Non-sensitive event facts for trigger matching (repo/branch/commit). */
  metadata?: { repo?: string; branch?: string; commitSha?: string };
  /** Set when the event was successfully handed to the queue. */
  enqueuedAt?: Date;
  /** Bounded re-enqueue counter for the recovery sweep. */
  enqueueAttempts?: number;
  /** Last enqueue/processing error (never payload content). */
  error?: string;
  createdAt: Date;
  processedAt?: Date;
}

// ---------------------------------------------------------------------------
// Phase 6 — Observability, incidents, dependencies and alerts
// ---------------------------------------------------------------------------

/** Ingested application monitoring sample (append-only, TTL-retained). */
export interface MonitoringEventRecord {
  id: string;
  tenantId: string;
  projectId: string;
  environmentId?: string;
  service: string;
  metric: MonitoringMetric;
  value: number;
  unit?: string;
  tags?: Record<string, string>;
  source: MonitoringSource;
  /** Event time as reported by the producer (defaults to ingestion time). */
  occurredAt: Date;
  createdAt: Date;
  /** TTL boundary (retention config) — internal, never exposed via DTOs. */
  expiresAt?: Date;
}

/** Aggregated current health of one service (project/environment scoped). */
export interface ServiceSnapshotRecord {
  id: string;
  tenantId: string;
  projectId: string;
  environmentId?: string;
  service: string;
  status: HealthStatus;
  availabilityPercent?: number;
  errorRate?: number;
  responseTimeP50Ms?: number;
  lastEventAt: Date;
  updatedAt: Date;
}

/** Structured, redacted log entry (TTL-retained per retention policy). */
export interface LogEntryRecord {
  id: string;
  tenantId: string;
  projectId: string;
  environmentId?: string;
  service: string;
  severity: LogSeverity;
  message: string;
  fields?: Record<string, unknown>;
  requestId?: string;
  correlationId?: string;
  source: string;
  /** True when sensitive content was redacted by the ingestion pipeline. */
  redacted: boolean;
  timestamp: Date;
  createdAt: Date;
  /** TTL boundary (retention config) — internal, never exposed via DTOs. */
  expiresAt?: Date;
}

export interface AlertRuleRecord {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  projectId?: string;
  environmentId?: string;
  metric: MonitoringMetric;
  operator: "GT" | "GTE" | "LT" | "LTE";
  threshold: number;
  windowSeconds: number;
  severity: AlertSeverity;
  enabled: boolean;
  autoCreateIncident: boolean;
  notificationChannels: NotificationChannel[];
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AlertRecord {
  id: string;
  tenantId: string;
  ruleId: string;
  projectId?: string;
  environmentId?: string;
  severity: AlertSeverity;
  status: AlertStatus;
  /** Stable fingerprint (rule + scope + evaluation bucket) — unique index. */
  dedupKey: string;
  summary: string;
  evaluationCount: number;
  firstFiredAt: Date;
  lastFiredAt: Date;
  resolvedAt?: Date;
  acknowledgedBy?: string;
  acknowledgedAt?: Date;
  suppressUntil?: Date;
  relatedIncidentId?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface NotificationDeliveryRecord {
  id: string;
  tenantId: string;
  alertId: string;
  channel: NotificationChannel;
  status: NotificationDeliveryStatus;
  attempts: number;
  lastError?: string;
  nextAttemptAt?: Date;
  deliveredAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface IncidentTimelineEvent {
  id: string;
  type: IncidentEventType;
  actorEmail: string;
  message: string;
  metadata?: Record<string, string | number | boolean | undefined>;
  createdAt: Date;
}

export interface IncidentEvidenceRef {
  kind: EvidenceKind;
  refId: string;
  summary?: string;
}

export interface IncidentRootCauseRecord {
  id: string;
  title: string;
  description: string;
  type: RootCauseType;
  evidence: IncidentEvidenceRef[];
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface IncidentRecord {
  id: string;
  tenantId: string;
  title: string;
  description?: string;
  severity: IncidentSeverity;
  priority: IncidentPriority;
  status: IncidentStatus;
  source: IncidentSource;
  projectId?: string;
  environmentId?: string;
  assigneeId?: string;
  createdBy: string;
  /** Alert ids linked to this incident (auto-created or manually linked). */
  alertIds: string[];
  timeline: IncidentTimelineEvent[];
  rootCauses: IncidentRootCauseRecord[];
  resolvedAt?: Date;
  closedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface DependencyRecord {
  id: string;
  tenantId: string;
  name: string;
  kind: DependencyKind;
  url?: string;
  host?: string;
  projectId?: string;
  environmentId?: string;
  integrationId?: string;
  /** Impact relationships: ids of dependencies that depend on this one. */
  dependsOn: string[];
  checkConfig?: { method: "GET" | "POST"; expectedStatus: number; timeoutMs: number };
  status: HealthStatus;
  consecutiveFailures: number;
  lastCheckedAt?: Date;
  lastLatencyMs?: number;
  lastError?: string;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface DependencyCheckRecord {
  id: string;
  tenantId: string;
  dependencyId: string;
  status: HealthStatus;
  httpStatus?: number;
  latencyMs?: number;
  error?: string;
  checkedAt: Date;
  /** TTL boundary (retention config) — internal, never exposed via DTOs. */
  expiresAt?: Date;
}

export interface ListOptions {
  skip: number;
  limit: number;
}

export interface ListResult<T> {
  items: T[];
  total: number;
}

/** Minimal repository surface used by the services. */
export interface TenantRepo {
  findByName(name: string): Promise<TenantRecord | null>;
  findById(id: string): Promise<TenantRecord | null>;
  create(data: Pick<TenantRecord, "name" | "slug">): Promise<TenantRecord>;
  countDocuments(): Promise<number>;
  /** B7 sweeps: bounded tenant iteration for cross-tenant notifications. */
  list(opts: ListOptions): Promise<ListResult<TenantRecord>>;
}

export interface UserRepo {
  findByEmail(email: string): Promise<UserRecord | null>;
  findById(id: string): Promise<UserRecord | null>;
  create(
    data: Pick<UserRecord, "email" | "passwordHash" | "name" | "status">,
  ): Promise<UserRecord>;
  updatePassword(id: string, passwordHash: string): Promise<void>;
  updateStatus(id: string, status: UserStatus): Promise<void>;
  markLogin(id: string): Promise<void>;
  countDocuments(): Promise<number>;
  listByIds(ids: string[]): Promise<UserRecord[]>;
}

export interface MembershipRepo {
  findByUserAndTenant(
    userId: string,
    tenantId: string,
  ): Promise<MembershipRecord | null>;
  create(data: {
    userId: string;
    tenantId: string;
    role: Role;
  }): Promise<MembershipRecord>;
  updateRole(id: string, role: Role): Promise<void>;
  listByTenant(
    tenantId: string,
    opts: ListOptions,
  ): Promise<ListResult<MembershipRecord>>;
  listByUser(userId: string): Promise<MembershipRecord[]>;
  countByTenant(tenantId: string): Promise<number>;
}

export interface ProjectMembershipRepo {
  findByUserAndProject(
    userId: string,
    projectId: string,
  ): Promise<ProjectMembershipRecord | null>;
  create(data: {
    userId: string;
    projectId: string;
    role: Role;
  }): Promise<ProjectMembershipRecord>;
  deleteByUserAndProject(userId: string, projectId: string): Promise<void>;
}

export interface SessionRepo {
  findById(id: string): Promise<SessionRecord | null>;
  findByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  create(data: {
    userId: string;
    tenantId: string;
    tokenHash: string;
    familyId: string;
    csrfHash: string;
    expiresAt: Date;
    ip?: string;
    userAgent?: string;
  }): Promise<SessionRecord>;
  /** Marks a session as replaced (rotation) — reuse detection revokes family. */
  markReplaced(id: string, replacedById: string): Promise<void>;
  revoke(id: string): Promise<void>;
  revokeFamily(familyId: string, exceptId?: string): Promise<void>;
  revokeAllForUser(userId: string, exceptId?: string): Promise<void>;
  deleteExpired(): Promise<number>;
}

export interface AuditRepo {
  create(data: Omit<AuditRecord, "id" | "createdAt">): Promise<AuditRecord>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: {
      action?: string;
      resourceType?: string;
      outcome?: AuditOutcome;
      actorEmail?: string;
      from?: Date;
      to?: Date;
    },
  ): Promise<ListResult<AuditRecord>>;
}

export interface ProjectRepo {
  findById(id: string): Promise<ProjectRecord | null>;
  findByTenantAndId(tenantId: string, id: string): Promise<ProjectRecord | null>;
  findByTenantAndCode(
    tenantId: string,
    code: string,
  ): Promise<ProjectRecord | null>;
  create(data: Omit<ProjectRecord, "id" | "createdAt" | "updatedAt">): Promise<ProjectRecord>;
  update(
    id: string,
    data: Partial<Omit<ProjectRecord, "id" | "tenantId" | "createdAt">>,
  ): Promise<void>;
  removeById(id: string): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: { q?: string; status?: ProjectStatus },
  ): Promise<ListResult<ProjectRecord>>;
  countByTenant(tenantId: string, status?: ProjectStatus): Promise<number>;
}

export interface EnvironmentRepo {
  findByTenantAndId(
    tenantId: string,
    id: string,
  ): Promise<EnvironmentRecord | null>;
  create(
    data: Omit<EnvironmentRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<EnvironmentRecord>;
  update(
    id: string,
    data: Partial<Omit<EnvironmentRecord, "id" | "tenantId" | "projectId" | "createdAt">>,
  ): Promise<void>;
  remove(id: string): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: { projectId?: string; kind?: EnvironmentKind },
  ): Promise<ListResult<EnvironmentRecord>>;
  countByProject(projectId: string): Promise<number>;
  countByTenant(tenantId: string): Promise<number>;
  countByKind(tenantId: string): Promise<Partial<Record<EnvironmentKind, number>>>;
}

export interface ClassificationRepo {
  findByTenant(tenantId: string): Promise<ClassificationPolicyRecord | null>;
  upsert(
    tenantId: string,
    rules: ClassificationRule[],
    updatedBy: string,
  ): Promise<ClassificationPolicyRecord>;
}

export interface SecretRepo {
  findOne(
    tenantId: string,
    scope: string,
    key: string,
  ): Promise<SecretRecord | null>;
  upsert(
    tenantId: string,
    scope: string,
    key: string,
    data: { ciphertext: string; iv: string; authTag: string; version: number },
  ): Promise<SecretRecord>;
  remove(tenantId: string, scope: string, key: string): Promise<void>;
  list(tenantId: string, scope: string): Promise<SecretRecord[]>;
}

export interface LoginAttemptRepo {
  findByEmail(emailLower: string): Promise<LoginAttemptRecord | null>;
  recordFailure(
    emailLower: string,
    failures: number,
    lockedUntil?: Date,
  ): Promise<LoginAttemptRecord>;
  reset(emailLower: string): Promise<void>;
}

export interface PasswordResetRepo {
  findByTokenHash(tokenHash: string): Promise<PasswordResetRecord | null>;
  create(data: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
  }): Promise<PasswordResetRecord>;
  markUsed(id: string): Promise<void>;
  invalidateForUser(userId: string): Promise<void>;
}

export interface InviteRepo {
  findByTokenHash(tokenHash: string): Promise<InviteRecord | null>;
  create(data: {
    tenantId: string;
    email: string;
    role: Role;
    tokenHash: string;
    expiresAt: Date;
    invitedById: string;
  }): Promise<InviteRecord>;
  markAccepted(id: string): Promise<void>;
  listByTenant(
    tenantId: string,
    opts: ListOptions,
  ): Promise<ListResult<InviteRecord>>;
  countPendingByTenant(tenantId: string): Promise<number>;
}

/**
 * Small key/value store for one-time installation state. `claim` must be
 * atomic (compare-and-set): the first caller wins, everyone else gets false.
 */
export interface SystemStateRepo {
  claim(key: string, value: string): Promise<boolean>;
  get(key: string): Promise<string | null>;
  /** Rollback hook — removes the claim so a failed setup can be retried. */
  release(key: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Phase 2 — integration-hub repositories
// ---------------------------------------------------------------------------

export interface IntegrationRepo {
  findById(id: string): Promise<IntegrationRecord | null>;
  findByTenantAndId(tenantId: string, id: string): Promise<IntegrationRecord | null>;
  findByTenantAndConnector(
    tenantId: string,
    connectorId: string,
  ): Promise<IntegrationRecord[]>;
  create(
    data: Omit<IntegrationRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<IntegrationRecord>;
  update(
    id: string,
    data: Partial<Omit<IntegrationRecord, "id" | "tenantId" | "connectorId" | "createdAt">>,
  ): Promise<void>;
  remove(id: string): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: { category?: ConnectorCategory; status?: IntegrationStatus; q?: string },
  ): Promise<ListResult<IntegrationRecord>>;
  listByCategory(tenantId: string, category: ConnectorCategory): Promise<IntegrationRecord[]>;
  countByTenant(tenantId: string): Promise<number>;
}

export interface PipelineRepo {
  findById(id: string): Promise<PipelineRecord | null>;
  findByTenantAndId(tenantId: string, id: string): Promise<PipelineRecord | null>;
  create(
    data: Omit<PipelineRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<PipelineRecord>;
  update(
    id: string,
    data: Partial<Omit<PipelineRecord, "id" | "tenantId" | "createdAt">>,
  ): Promise<void>;
  remove(id: string): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: { q?: string; status?: PipelineStatus; projectId?: string },
  ): Promise<ListResult<PipelineRecord>>;
  countByTenant(tenantId: string): Promise<number>;
}

export interface PipelineVersionRepo {
  create(data: {
    tenantId: string;
    pipelineId: string;
    version: number;
    definition: PipelineDefinitionDTO;
    publishedBy: string;
  }): Promise<PipelineVersionRecord>;
  findByPipelineAndVersion(
    pipelineId: string,
    version: number,
  ): Promise<PipelineVersionRecord | null>;
  listByPipeline(
    pipelineId: string,
    opts: ListOptions,
  ): Promise<ListResult<PipelineVersionRecord>>;
}

export interface PipelineExecutionRepo {
  findById(id: string): Promise<PipelineExecutionRecord | null>;
  findByTenantAndId(
    tenantId: string,
    id: string,
  ): Promise<PipelineExecutionRecord | null>;
  create(
    data: Omit<PipelineExecutionRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<PipelineExecutionRecord>;
  update(
    id: string,
    data: Partial<Omit<PipelineExecutionRecord, "id" | "tenantId" | "pipelineId" | "createdAt">>,
  ): Promise<void>;
  /**
   * Atomic dispatch claim (A1.7): sets dispatchedAt on the PENDING stage only
   * while it is still unclaimed. Returns false when another process claimed
   * it first — concurrent API/worker advances can never double-dispatch.
   */
  claimStageDispatch(id: string, stageId: string, at: Date): Promise<boolean>;
  existsBySourceEvent(
    tenantId: string,
    sourceEventId: string,
    pipelineId: string,
  ): Promise<boolean>;
  /** In-flight executions whose sync cadence was lost (worker restarts). */
  listStaleNonTerminal(olderThan: Date, limit: number): Promise<PipelineExecutionRecord[]>;
  /** Bounded recovery counter — returns the new value. */
  bumpRecovery(id: string): Promise<number>;
  listByPipeline(
    pipelineId: string,
    opts: ListOptions,
  ): Promise<ListResult<PipelineExecutionRecord>>;
  listByTenant(
    tenantId: string,
    opts: ListOptions,
    filters: { pipelineId?: string; status?: ExecutionStatus },
  ): Promise<ListResult<PipelineExecutionRecord>>;
  countByTenant(tenantId: string): Promise<number>;
}

export interface WebhookEventRepo {
  /**
   * Idempotent insert keyed on (tenantId, integrationId, deliveryId):
   * returns `created: false` for duplicates instead of inserting.
   */
  create(
    data: Omit<WebhookEventRecord, "id" | "createdAt">,
  ): Promise<{ record: WebhookEventRecord; created: boolean }>;
  findById(id: string): Promise<WebhookEventRecord | null>;
  markStatus(id: string, status: WebhookEventStatus): Promise<void>;
  markProcessed(id: string): Promise<void>;
  /** Records a successful queue hand-off (recovery sweep bookkeeping). */
  markEnqueued(id: string, at: Date, attempts: number): Promise<void>;
  /** Records a non-sensitive error on the event (never payload content). */
  recordError(id: string, error: string): Promise<void>;
  /**
   * Recovery sweep (A2.4): RECEIVED events that never reached the queue —
   * enqueuedAt unset and older than `olderThan`, or whose enqueue attempts
   * were exhausted below the cap.
   */
  listPendingEnqueue(olderThan: Date, limit: number): Promise<WebhookEventRecord[]>;
  listByIntegration(
    integrationId: string,
    opts: ListOptions,
  ): Promise<ListResult<WebhookEventRecord>>;
  countByIntegration(integrationId: string): Promise<number>;
  listByTenant(
    tenantId: string,
    opts: ListOptions,
    filters: { status?: WebhookEventStatus; integrationId?: string },
  ): Promise<ListResult<WebhookEventRecord>>;
  countsByTenant(tenantId: string): Promise<Partial<Record<WebhookEventStatus, number>>>;
}

// ---------------------------------------------------------------------------
// Phase 3 — Security Command Center repositories
// ---------------------------------------------------------------------------

/**
 * A scan run in the Security Command Center. Holds counts and outcome only —
 * finding contents live in the findings collection (B3), never here.
 */
export interface SecurityScanRecord {
  id: string;
  tenantId: string;
  scanner: ScannerKind;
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
  findingsCount?: number;
  severityCounts?: Partial<Record<ScanSeverity, number>>;
  truncated?: boolean;
  errorMessage?: string;
  requestedBy?: string;
  startedAt?: Date;
  finishedAt?: Date;
  /** Set once the findings of this scan were ingested (B3 idempotency). */
  findingsIngestedAt?: Date;
  /** Bounded counter for the scan recovery sweep (gap 6). */
  recoveryAttempts?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface SecurityScanRepo {
  findById(id: string): Promise<SecurityScanRecord | null>;
  findByTenantAndId(
    tenantId: string,
    id: string,
  ): Promise<SecurityScanRecord | null>;
  create(
    data: Omit<SecurityScanRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<SecurityScanRecord>;
  update(
    id: string,
    data: Partial<Omit<SecurityScanRecord, "id" | "tenantId" | "createdAt">>,
  ): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: {
      projectId?: string;
      scanner?: ScannerKind;
      status?: ScanStatus;
      engagementId?: string;
      /** Restricts to scans created at or after this instant (B4 metrics). */
      since?: Date;
    },
  ): Promise<ListResult<SecurityScanRecord>>;
  countByTenant(tenantId: string): Promise<number>;
  countByEngagement(tenantId: string, engagementId: string): Promise<number>;
  /**
   * Evidence query for release gates (B6): scans of one repository, newest
   * first, optionally narrowed to branch / commit / scanner. Callers bound
   * the result size; gate rules only need the most recent matching run.
   */
  listByRepository(
    tenantId: string,
    filters: {
      repository: string;
      branch?: string;
      commitSha?: string;
      scanner?: ScannerKind;
    },
    limit: number,
  ): Promise<SecurityScanRecord[]>;
  /**
   * Scan recovery (gap 6): non-terminal scans whose worker cadence was lost
   * (worker restart, broker outage). Bounded per call.
   */
  listStaleNonTerminal(olderThan: Date, limit: number): Promise<SecurityScanRecord[]>;
  /** Bounded recovery counter — returns the new value. */
  bumpRecovery(id: string): Promise<number>;
  /**
   * Ingestion recovery (gap 3/gap 6): COMPLETED scans with findings whose
   * ingestion job was lost before `findingsIngestedAt` was recorded. Bounded
   * per call; recovery sweeps re-enqueue them from the persisted artifact.
   */
  listCompletedUnIngested(limit: number): Promise<SecurityScanRecord[]>;
  /** Scans with a terminal failure outcome since the cutoff (Part B report). */
  countFailedSince(tenantId: string, since: Date): Promise<number>;
}

/**
 * Durable scan findings artifact (gap 3): persisted before the scan is
 * marked COMPLETED so ingestion can always be re-driven from the database.
 * Findings are normalized and evidence-redacted upstream.
 */
export interface SecurityScanArtifactRecord {
  id: string;
  tenantId: string;
  scanId: string;
  findings: unknown[];
  truncated: boolean;
  createdAt: Date;
}

export interface SecurityScanArtifactRepo {
  create(data: {
    tenantId: string;
    scanId: string;
    findings: unknown[];
    truncated: boolean;
  }): Promise<SecurityScanArtifactRecord>;
  findByTenantAndScan(
    tenantId: string,
    scanId: string,
  ): Promise<SecurityScanArtifactRecord | null>;
  /** Retention: removes artifacts whose scan no longer exists (cascade). */
  deleteByScanIds(scanIds: string[]): Promise<number>;
}

/**
 * A normalized scanner finding (B3). One record per deduplicated occurrence;
 * repeated findings from later scans bump `lastSeenAt` instead of cloning.
 * Secret evidence is already redacted by the scanner adapter.
 */
export interface SecurityFindingRecord {
  id: string;
  tenantId: string;
  scanId: string;
  /** Deterministic identity for dedup — never exposed in DTOs. */
  dedupKey: string;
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
  /** Engagement (test group) of the producing scan (Part B). */
  engagementId?: string;
  status: FindingStatus;
  /** Accepted-risk deadline (B3/B7) — set only for WONT_FIX/FALSE_POSITIVE. */
  acceptedRiskExpiresAt?: Date;
  /** Finding assignment (Part B) — user id. */
  assignedTo?: string;
  /** Most recent remediation note (Part B). */
  remediationNote?: string;
  /** Risk acceptance workflow state (Part B). */
  riskAcceptance?: {
    status: "PENDING_APPROVAL" | "APPROVED" | "DENIED";
    requestedStatus: "WONT_FIX" | "FALSE_POSITIVE";
    reason: string;
    requestedById?: string;
    requestedAt?: Date;
    approvedById?: string;
    approvedAt?: Date;
    decisionNote?: string;
    expiresAt?: Date;
  };
  /** Status-transition history — reopened/resolved trail (Part B). */
  history: SecurityFindingHistoryEntry[];
  firstSeenAt: Date;
  lastSeenAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

/** One entry of a finding's history (reopened/resolved transitions). */
export interface SecurityFindingHistoryEntry {
  action: string;
  from?: string;
  to?: string;
  actorId?: string;
  actorEmail?: string;
  note?: string;
  at: Date;
}

export interface SecurityFindingRepo {
  findById(id: string): Promise<SecurityFindingRecord | null>;
  findByTenantAndId(tenantId: string, id: string): Promise<SecurityFindingRecord | null>;
  /**
   * Bulk upsert keyed on (tenantId, dedupKey). Existing rows bump
   * lastSeenAt; new rows are inserted with status OPEN. Re-reported FIXED
   * findings are re-opened; accepted risks are re-opened only when their
   * acceptance expired (Part B lifecycle).
   */
  upsertMany(
    items: Omit<
      SecurityFindingRecord,
      "id" | "status" | "acceptedRiskExpiresAt" | "assignedTo" | "remediationNote" | "riskAcceptance" | "history" | "firstSeenAt" | "lastSeenAt" | "createdAt" | "updatedAt"
    >[],
  ): Promise<{
    created: number;
    updated: number;
    reopened: number;
    createdRecords: SecurityFindingRecord[];
  }>;
  /**
   * Status transition. `acceptedRiskExpiresAt` sets/clears the accepted-risk
   * deadline: null clears it (status moved out of WONT_FIX/FALSE_POSITIVE).
   * A history entry is appended for the transition (Part B).
   */
  updateStatus(
    id: string,
    status: FindingStatus,
    acceptedRiskExpiresAt?: Date | null,
    historyEntry?: SecurityFindingHistoryEntry,
  ): Promise<void>;
  /** Assignment (Part B) — null clears the assignment. */
  updateAssignment(
    id: string,
    assignedTo: string | null,
    historyEntry: SecurityFindingHistoryEntry,
  ): Promise<void>;
  /** Remediation tracking (Part B) — appends note + history entry. */
  updateRemediation(
    id: string,
    note: string,
    historyEntry: SecurityFindingHistoryEntry,
  ): Promise<void>;
  /** Risk acceptance workflow transitions (Part B). */
  updateRiskAcceptance(
    id: string,
    riskAcceptance: NonNullable<SecurityFindingRecord["riskAcceptance"]>,
    status: FindingStatus,
    acceptedRiskExpiresAt: Date | null,
    historyEntry: SecurityFindingHistoryEntry,
  ): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: {
      status?: FindingStatus;
      severity?: ScanSeverity;
      scanner?: ScannerKind;
      scanId?: string;
      projectId?: string;
      engagementId?: string;
      assignedTo?: string;
      q?: string;
    },
  ): Promise<ListResult<SecurityFindingRecord>>;
  countsByTenant(tenantId: string): Promise<{
    bySeverity: Partial<Record<ScanSeverity, number>>;
    byStatus: Partial<Record<FindingStatus, number>>;
  }>;
  /** Open (OPEN/CONFIRMED) findings grouped by scanner (Part B dashboard). */
  countOpenByScanner(tenantId: string): Promise<Partial<Record<ScannerKind, number>>>;
  /** Open (OPEN/CONFIRMED) findings grouped by severity (Part B report). */
  countOpenBySeverity(tenantId: string): Promise<Partial<Record<ScanSeverity, number>>>;
  /** Open (OPEN/CONFIRMED) findings grouped by repository (Part B dashboard). */
  countOpenByRepositoryAll(tenantId: string, limit: number): Promise<Record<string, number>>;
  /** Findings resolved (FIXED) since the cutoff (Part B dashboard). */
  countResolvedSince(tenantId: string, since: Date): Promise<number>;
  countByTenant(tenantId: string): Promise<number>;
  countOpenByEngagement(tenantId: string, engagementId: string): Promise<number>;
  countOpenByProduct(tenantId: string, repositories: string[]): Promise<number>;
  /** B9 retention: removes findings last seen before the cutoff. */
  deleteOlderThan(tenantId: string, olderThan: Date): Promise<number>;
  /**
   * Evidence query for release gates (B6): counts findings that are still
   * open (OPEN/CONFIRMED) in one repository. `severities` is the inclusive
   * threshold set computed by the caller from SCAN_SEVERITY_RANK.
   */
  countOpenByRepository(
    tenantId: string,
    filters: { repository: string; scanner?: ScannerKind; severities?: ScanSeverity[] },
  ): Promise<number>;
  /** B7 sweep query: open findings (OPEN/CONFIRMED) older than `openedBefore`. */
  listOverdueOpen(
    tenantId: string,
    openedBefore: Date,
    limit: number,
  ): Promise<SecurityFindingRecord[]>;
  /** B7 sweep query: accepted risks (WONT_FIX/FALSE_POSITIVE) whose expiry passed. */
  listExpiredAcceptedRisks(
    tenantId: string,
    now: Date,
    limit: number,
  ): Promise<SecurityFindingRecord[]>;
}

/**
 * A security product (application) — Part B workspace grouping unit.
 */
export interface SecurityProductRecord {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  businessCriticality: BusinessCriticality;
  keyContact?: string;
  productType?: string;
  repository?: string;
  projectId?: string;
  tags: string[];
  status: "ACTIVE" | "INACTIVE";
  createdAt: Date;
  updatedAt: Date;
}

export interface SecurityProductRepo {
  findById(id: string): Promise<SecurityProductRecord | null>;
  findByTenantAndId(tenantId: string, id: string): Promise<SecurityProductRecord | null>;
  create(
    data: Omit<SecurityProductRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<SecurityProductRecord>;
  update(
    id: string,
    data: Partial<Omit<SecurityProductRecord, "id" | "tenantId" | "createdAt">>,
  ): Promise<void>;
  remove(id: string): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: { q?: string; status?: "ACTIVE" | "INACTIVE" },
  ): Promise<ListResult<SecurityProductRecord>>;
  countByTenant(tenantId: string, status?: "ACTIVE" | "INACTIVE"): Promise<number>;
}

/**
 * A security engagement — a bounded security activity against one product.
 */
export interface SecurityEngagementRecord {
  id: string;
  tenantId: string;
  productId: string;
  name: string;
  description?: string;
  leadUserId?: string;
  startDate?: Date;
  endDate?: Date;
  repository?: string;
  branch?: string;
  status: "PLANNED" | "ACTIVE" | "CLOSED";
  createdAt: Date;
  updatedAt: Date;
}

export interface SecurityEngagementRepo {
  findById(id: string): Promise<SecurityEngagementRecord | null>;
  findByTenantAndId(
    tenantId: string,
    id: string,
  ): Promise<SecurityEngagementRecord | null>;
  create(
    data: Omit<SecurityEngagementRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<SecurityEngagementRecord>;
  update(
    id: string,
    data: Partial<Omit<SecurityEngagementRecord, "id" | "tenantId" | "createdAt">>,
  ): Promise<void>;
  remove(id: string): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: { productId?: string; status?: "PLANNED" | "ACTIVE" | "CLOSED" },
  ): Promise<ListResult<SecurityEngagementRecord>>;
  countByTenant(tenantId: string): Promise<number>;
  countByProduct(tenantId: string, productId: string): Promise<number>;
  countActiveByTenant(tenantId: string): Promise<number>;
}

/**
 * A configurable security policy (B6). Rules are evaluated server-side by
 * the release gate; nothing here is ever trusted from a client verdict.
 */
export interface SecurityPolicyRecord {
  id: string;
  tenantId: string;
  name: string;
  description?: string;
  /** When set, the policy only applies to releases of this project. */
  projectId?: string;
  rules: SecurityPolicyRule[];
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface SecurityPolicyRepo {
  findById(id: string): Promise<SecurityPolicyRecord | null>;
  findByTenantAndId(tenantId: string, id: string): Promise<SecurityPolicyRecord | null>;
  create(
    data: Omit<SecurityPolicyRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<SecurityPolicyRecord>;
  update(
    id: string,
    data: Partial<Omit<SecurityPolicyRecord, "id" | "tenantId" | "createdAt">>,
  ): Promise<void>;
  delete(id: string): Promise<void>;
  listByTenant(
    tenantId: string,
    opts: ListOptions,
    filters: { projectId?: string; enabled?: boolean },
  ): Promise<ListResult<SecurityPolicyRecord>>;
  countByTenant(tenantId: string): Promise<number>;
}

/**
 * A security notification outbox entry (B7). PENDING means the email has
 * NOT been delivered; only a successful provider call moves it to SENT.
 * Bodies are redacted by construction — they never contain secret contents.
 */
export interface SecurityNotificationRecord {
  id: string;
  tenantId: string;
  eventType: NotificationEventType;
  /** Deterministic dedup key — one outbox entry per (tenantId, dedupKey). */
  dedupKey: string;
  subject: string;
  body: string;
  recipientEmail: string;
  status: NotificationStatus;
  attempts: number;
  sentAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SecurityNotificationRepo {
  findById(id: string): Promise<SecurityNotificationRecord | null>;
  findByTenantAndId(
    tenantId: string,
    id: string,
  ): Promise<SecurityNotificationRecord | null>;
  /**
   * Idempotent insert keyed on (tenantId, dedupKey): returns
   * `created: false` for duplicates instead of inserting a second entry.
   */
  create(
    data: Omit<
      SecurityNotificationRecord,
      "id" | "status" | "attempts" | "createdAt" | "updatedAt"
    >,
  ): Promise<{ record: SecurityNotificationRecord; created: boolean }>;
  /**
   * Atomic attempt claim: increments attempts (and optionally records the
   * error) only while the entry is still PENDING. Returns null when another
   * process already moved it to a terminal status.
   */
  recordAttempt(id: string, error?: string): Promise<SecurityNotificationRecord | null>;
    /** Persists the error of the current attempt WITHOUT incrementing attempts. */
    recordError(id: string, error: string): Promise<SecurityNotificationRecord | null>;
  /** Marks SENT with a timestamp — returns false when already terminal. */
  markSent(id: string): Promise<boolean>;
  /** Marks FAILED with the last error — returns false when already terminal. */
  markFailed(id: string, error: string): Promise<boolean>;
  listByTenant(
    tenantId: string,
    opts: ListOptions,
    filters: { status?: NotificationStatus; eventType?: NotificationEventType },
  ): Promise<ListResult<SecurityNotificationRecord>>;
  countByTenant(tenantId: string): Promise<number>;
  /** Delivery-sweep recovery (B7): PENDING entries stuck before `olderThan`. */
  listPendingDelivery(olderThan: Date, limit: number): Promise<SecurityNotificationRecord[]>;
  /** B9 retention: removes terminal notifications older than the cutoff. */
  deleteOlderThan(tenantId: string, olderThan: Date): Promise<number>;
}

// ---------------------------------------------------------------------------
// Phase 6 — observability repositories
// ---------------------------------------------------------------------------

export interface MonitoringEventRepo {
  insertMany(
    data: Omit<MonitoringEventRecord, "id" | "createdAt">[],
  ): Promise<MonitoringEventRecord[]>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: {
      projectId?: string;
      environmentId?: string;
      service?: string;
      metric?: MonitoringMetric;
      from?: Date;
      to?: Date;
    },
  ): Promise<ListResult<MonitoringEventRecord>>;
  /** Aggregate helpers for alert evaluation (bounded by tenant + window). */
  aggregateWindow(
    tenantId: string,
    filters: {
      projectId?: string;
      environmentId?: string;
      service?: string;
      metric?: MonitoringMetric;
      from: Date;
      to: Date;
    },
  ): Promise<{ count: number; sum: number; min: number; max: number }>;
  deleteOlderThan(before: Date): Promise<number>;
}

export interface ServiceSnapshotRepo {
  findByScope(
    tenantId: string,
    scope: { projectId: string; environmentId?: string; service: string },
  ): Promise<ServiceSnapshotRecord | null>;
  upsert(
    data: Omit<ServiceSnapshotRecord, "id" | "updatedAt"> & { updatedAt?: Date },
  ): Promise<ServiceSnapshotRecord>;
  list(
    tenantId: string,
    filters: { projectId?: string; environmentId?: string; service?: string; status?: HealthStatus },
  ): Promise<ServiceSnapshotRecord[]>;
  countByTenant(tenantId: string): Promise<number>;
}

export interface LogRepo {
  insertMany(data: Omit<LogEntryRecord, "id" | "createdAt">[]): Promise<LogEntryRecord[]>;
  search(
    tenantId: string,
    opts: ListOptions,
    filters: {
      projectId?: string;
      environmentId?: string;
      service?: string;
      severity?: LogSeverity;
      from?: Date;
      to?: Date;
      requestId?: string;
      correlationId?: string;
      q?: string;
    },
  ): Promise<ListResult<LogEntryRecord>>;
  findById(id: string): Promise<LogEntryRecord | null>;
  findByTenantAndId(tenantId: string, id: string): Promise<LogEntryRecord | null>;
  listByRequestId(tenantId: string, requestId: string): Promise<LogEntryRecord[]>;
  countByTenant(tenantId: string): Promise<number>;
  deleteOlderThan(before: Date): Promise<number>;
}

export interface AlertRuleRepo {
  findByTenantAndId(tenantId: string, id: string): Promise<AlertRuleRecord | null>;
  create(data: Omit<AlertRuleRecord, "id" | "createdAt" | "updatedAt">): Promise<AlertRuleRecord>;
  update(
    id: string,
    data: Partial<Omit<AlertRuleRecord, "id" | "tenantId" | "createdAt">>,
  ): Promise<void>;
  remove(id: string): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: { projectId?: string; enabled?: boolean },
  ): Promise<ListResult<AlertRuleRecord>>;
  listEnabledByTenant(tenantId: string): Promise<AlertRuleRecord[]>;
  /** Distinct tenants with at least one enabled rule (worker sweep). */
  listEnabledTenants(): Promise<string[]>;
  countByTenant(tenantId: string): Promise<number>;
}

export interface AlertRepo {
  findByTenantAndId(tenantId: string, id: string): Promise<AlertRecord | null>;
  /** Atomic upsert on the unique dedupKey — one firing alert per rule+scope+bucket. */
  upsertByDedupKey(
    data: Omit<AlertRecord, "id" | "createdAt" | "updatedAt">,
  ): Promise<{ record: AlertRecord; created: boolean }>;
  update(
    id: string,
    data: Partial<Omit<AlertRecord, "id" | "tenantId" | "ruleId" | "createdAt">>,
  ): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: { projectId?: string; ruleId?: string; statuses?: AlertStatus[]; severity?: AlertSeverity },
  ): Promise<ListResult<AlertRecord>>;
  countActiveByTenant(tenantId: string): Promise<number>;
}

export interface NotificationDeliveryRepo {
  create(data: Omit<NotificationDeliveryRecord, "id" | "createdAt" | "updatedAt">): Promise<NotificationDeliveryRecord>;
  findByTenantAndId(tenantId: string, id: string): Promise<NotificationDeliveryRecord | null>;
  update(
    id: string,
    data: Partial<Omit<NotificationDeliveryRecord, "id" | "tenantId" | "alertId" | "createdAt">>,
  ): Promise<void>;
  listByAlert(alertId: string): Promise<NotificationDeliveryRecord[]>;
  listPendingBefore(now: Date): Promise<NotificationDeliveryRecord[]>;
}

export interface IncidentRepo {
  findByTenantAndId(tenantId: string, id: string): Promise<IncidentRecord | null>;
  create(data: Omit<IncidentRecord, "id" | "createdAt" | "updatedAt">): Promise<IncidentRecord>;
  update(
    id: string,
    data: Partial<Omit<IncidentRecord, "id" | "tenantId" | "createdAt">>,
  ): Promise<void>;
  /** Appends a timeline event, keeping at most the newest MAX_TIMELINE entries. */
  pushTimeline(id: string, event: IncidentTimelineEvent): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: {
      projectId?: string;
      status?: IncidentStatus;
      severity?: IncidentSeverity;
      source?: IncidentSource;
      q?: string;
    },
  ): Promise<ListResult<IncidentRecord>>;
  countActiveByTenant(tenantId: string): Promise<number>;
}

export interface DependencyRepo {
  findByTenantAndId(tenantId: string, id: string): Promise<DependencyRecord | null>;
  create(data: Omit<DependencyRecord, "id" | "createdAt" | "updatedAt">): Promise<DependencyRecord>;
  update(
    id: string,
    data: Partial<Omit<DependencyRecord, "id" | "tenantId" | "createdAt">>,
  ): Promise<void>;
  remove(id: string): Promise<void>;
  list(
    tenantId: string,
    opts: ListOptions,
    filters: { projectId?: string; kind?: DependencyKind; status?: HealthStatus },
  ): Promise<ListResult<DependencyRecord>>;
  listEnabledByTenant(tenantId: string): Promise<DependencyRecord[]>;
  /** Distinct tenants with at least one enabled dependency (worker sweep). */
  listEnabledTenants(): Promise<string[]>;
  countByTenant(tenantId: string): Promise<number>;
}

export interface DependencyCheckRepo {
  create(data: Omit<DependencyCheckRecord, "id">): Promise<DependencyCheckRecord>;
  listByDependency(dependencyId: string, limit: number): Promise<DependencyCheckRecord[]>;
  deleteOlderThan(before: Date): Promise<number>;
}

/** The complete persistence surface required by the API. */
export interface Db {
  tenants: TenantRepo;
  users: UserRepo;
  memberships: MembershipRepo;
  projectMemberships: ProjectMembershipRepo;
  sessions: SessionRepo;
  auditLogs: AuditRepo;
  projects: ProjectRepo;
  environments: EnvironmentRepo;
  classificationPolicies: ClassificationRepo;
  secrets: SecretRepo;
  loginAttempts: LoginAttemptRepo;
  passwordResets: PasswordResetRepo;
  invites: InviteRepo;
  systemState: SystemStateRepo;
  integrations: IntegrationRepo;
  pipelines: PipelineRepo;
  pipelineVersions: PipelineVersionRepo;
  pipelineExecutions: PipelineExecutionRepo;
  webhookEvents: WebhookEventRepo;
  monitoringEvents: MonitoringEventRepo;
  serviceSnapshots: ServiceSnapshotRepo;
  logs: LogRepo;
  alertRules: AlertRuleRepo;
  alerts: AlertRepo;
  notificationDeliveries: NotificationDeliveryRepo;
  incidents: IncidentRepo;
  dependencies: DependencyRepo;
  dependencyChecks: DependencyCheckRepo;
  securityScans: SecurityScanRepo;
  securityScanArtifacts: SecurityScanArtifactRepo;
  securityFindings: SecurityFindingRepo;
  securityPolicies: SecurityPolicyRepo;
  securityNotifications: SecurityNotificationRepo;
  securityProducts: SecurityProductRepo;
  securityEngagements: SecurityEngagementRepo;
}
