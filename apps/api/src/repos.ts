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
  IntegrationStatus,
  LogSeverity,
  MonitoringMetric,
  MonitoringSource,
  NotificationChannel,
  NotificationDeliveryStatus,
  PipelineDefinitionDTO,
  PipelineStageType,
  PipelineStatus,
  ProjectStatus,
  ProviderMode,
  Role,
  RootCauseType,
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
  /** Reference to the external run executing this stage. */
  externalRef?: { provider: string; repo: string; runId?: number; url?: string };
  /** Dispatch config snapshot (repo/workflowId/ref) recorded at trigger time. */
  config?: Record<string, unknown>;
  attempts: number;
  error?: string;
  startedAt?: Date;
  endedAt?: Date;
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
  /** Reference to the PRIMARY external CI execution — never fabricated. */
  externalRef?: { provider: string; repo: string; runId?: number; url?: string };
  /** Per-stage status snapshot (stage id → status). */
  stageStatuses: Record<string, ExecutionStatus>;
  /** Per-stage details: external refs, attempts, errors, times. */
  stageDetails: StageExecutionDetail[];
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
  listByIntegration(
    integrationId: string,
    opts: ListOptions,
  ): Promise<ListResult<WebhookEventRecord>>;
  countByIntegration(integrationId: string): Promise<number>;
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
}
