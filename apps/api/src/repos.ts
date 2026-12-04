import {
  AuditOutcome,
  BusinessCriticality,
  ClassificationRule,
  ConnectorCapability,
  ConnectorCategory,
  EnvironmentKind,
  ExecutionStatus,
  ExecutionTrigger,
  IntegrationStatus,
  PipelineDefinitionDTO,
  PipelineStageType,
  PipelineStatus,
  ProjectStatus,
  ProviderMode,
  Role,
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
}
