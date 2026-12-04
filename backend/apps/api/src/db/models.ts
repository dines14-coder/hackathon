import mongoose, { Schema } from "mongoose";

/**
 * Mongoose schema definitions. Every collection is tenant-scoped where
 * applicable; compound indexes support the scoped queries used by services.
 * High-volume telemetry intentionally does NOT live here (see ADR-007).
 */

export const TenantModel = mongoose.model(
  "Tenant",
  new Schema(
    {
      name: { type: String, required: true, trim: true },
      slug: { type: String, required: true, unique: true, lowercase: true },
      status: {
        type: String,
        enum: ["ACTIVE", "SUSPENDED"],
        default: "ACTIVE",
      },
    },
    { timestamps: true },
  ),
);

export const UserModel = mongoose.model(
  "User",
  new Schema(
    {
      email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
        index: true,
      },
      passwordHash: { type: String, required: true },
      name: { type: String, required: true, trim: true },
      status: {
        type: String,
        enum: ["ACTIVE", "INVITED", "LOCKED", "SUSPENDED"],
        default: "ACTIVE",
      },
      lastLoginAt: { type: Date },
      passwordChangedAt: { type: Date },
    },
    { timestamps: true },
  ),
);

export const MembershipModel = mongoose.model(
  "Membership",
  new Schema(
    {
      userId: { type: Schema.Types.ObjectId, required: true, index: true },
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      role: {
        type: String,
        enum: [
          "SUPER_ADMIN",
          "ORG_ADMIN",
          "PROJECT_ADMIN",
          "DEVELOPER",
          "QA_ENGINEER",
          "SECURITY_ENGINEER",
          "DEVOPS_ENGINEER",
          "PROJECT_MANAGER",
          "VIEWER",
        ],
        required: true,
      },
    },
    { timestamps: true },
  ),
);
MembershipModel.schema.index({ userId: 1, tenantId: 1 }, { unique: true });

export const ProjectMembershipModel = mongoose.model(
  "ProjectMembership",
  new Schema(
    {
      userId: { type: Schema.Types.ObjectId, required: true, index: true },
      projectId: { type: Schema.Types.ObjectId, required: true, index: true },
      role: {
        type: String,
        enum: [
          "PROJECT_ADMIN",
          "DEVELOPER",
          "QA_ENGINEER",
          "SECURITY_ENGINEER",
          "DEVOPS_ENGINEER",
          "PROJECT_MANAGER",
          "VIEWER",
        ],
        required: true,
      },
    },
    { timestamps: true },
  ),
);
ProjectMembershipModel.schema.index(
  { userId: 1, projectId: 1 },
  { unique: true },
);

export const SessionModel = mongoose.model(
  "Session",
  new Schema(
    {
      userId: { type: Schema.Types.ObjectId, required: true, index: true },
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      tokenHash: { type: String, required: true, unique: true },
      familyId: { type: String, required: true, index: true },
      csrfHash: { type: String, required: true },
      expiresAt: { type: Date, required: true, index: { expires: 0 } },
      replacedById: { type: Schema.Types.ObjectId },
      revokedAt: { type: Date },
      ip: { type: String },
      userAgent: { type: String },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
  ),
);

export const AuditModel = mongoose.model(
  "Audit",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      actorId: { type: Schema.Types.ObjectId },
      actorEmail: { type: String, required: true },
      action: { type: String, required: true, index: true },
      resourceType: { type: String, required: true, index: true },
      resourceId: { type: String },
      outcome: {
        type: String,
        enum: ["SUCCESS", "FAILURE", "DENIED", "INFO"],
        required: true,
      },
      metadata: { type: Schema.Types.Mixed },
      ip: { type: String },
      userAgent: { type: String },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
  ),
);
AuditModel.schema.index({ tenantId: 1, createdAt: -1 });

export const ProjectModel = mongoose.model(
  "Project",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      code: { type: String, required: true, trim: true, uppercase: true },
      name: { type: String, required: true, trim: true },
      description: { type: String },
      appType: { type: String },
      department: { type: String },
      techStack: { type: [String], default: [] },
      repositoryUrl: { type: String },
      ownerId: { type: Schema.Types.ObjectId },
      technicalOwnerId: { type: Schema.Types.ObjectId },
      criticality: {
        type: String,
        enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
        default: "MEDIUM",
      },
      status: {
        type: String,
        enum: ["ACTIVE", "ARCHIVED"],
        default: "ACTIVE",
        index: true,
      },
    },
    { timestamps: true },
  ),
);
ProjectModel.schema.index({ tenantId: 1, code: 1 }, { unique: true });
ProjectModel.schema.index({ tenantId: 1, name: "text" });

export const EnvironmentModel = mongoose.model(
  "Environment",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      projectId: { type: Schema.Types.ObjectId, required: true, index: true },
      name: { type: String, required: true, trim: true },
      kind: {
        type: String,
        enum: ["DEVELOPMENT", "QA", "UAT", "STAGING", "PRODUCTION", "CUSTOM"],
        required: true,
      },
      isProduction: { type: Boolean, default: false },
      baseUrl: { type: String },
      description: { type: String },
      requireRole: { type: String },
    },
    { timestamps: true },
  ),
);

export const ClassificationPolicyModel = mongoose.model(
  "ClassificationPolicy",
  new Schema(
    {
      tenantId: {
        type: Schema.Types.ObjectId,
        required: true,
        unique: true,
        index: true,
      },
      rules: {
        type: [
          {
            level: {
              type: String,
              enum: ["PUBLIC", "INTERNAL", "CONFIDENTIAL", "RESTRICTED"],
              required: true,
            },
            label: { type: String, required: true },
            description: { type: String, required: true },
            defaultProviderMode: {
              type: String,
              enum: ["PRIVATE", "ENTERPRISE_CLOUD", "HYBRID", "NONE"],
              required: true,
            },
            allowedProviderModes: {
              type: [String],
              enum: ["PRIVATE", "ENTERPRISE_CLOUD", "HYBRID", "NONE"],
              required: true,
            },
            allowRawTransfer: { type: Boolean, required: true },
          },
        ],
        required: true,
      },
      updatedBy: { type: Schema.Types.ObjectId },
    },
    { timestamps: true },
  ),
);

export const SecretModel = mongoose.model(
  "Secret",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      scope: { type: String, required: true },
      key: { type: String, required: true },
      ciphertext: { type: String, required: true },
      iv: { type: String, required: true },
      authTag: { type: String, required: true },
      version: { type: Number, default: 1 },
    },
    { timestamps: true },
  ),
);
SecretModel.schema.index({ tenantId: 1, scope: 1, key: 1 }, { unique: true });

export const LoginAttemptModel = mongoose.model(
  "LoginAttempt",
  new Schema(
    {
      emailLower: { type: String, required: true, unique: true },
      failures: { type: Number, default: 0 },
      lockedUntil: { type: Date },
    },
    { timestamps: { createdAt: false, updatedAt: true } },
  ),
);

export const PasswordResetModel = mongoose.model(
  "PasswordReset",
  new Schema(
    {
      userId: { type: Schema.Types.ObjectId, required: true, index: true },
      tokenHash: { type: String, required: true, unique: true },
      expiresAt: { type: Date, required: true, index: { expires: 0 } },
      usedAt: { type: Date },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
  ),
);

export const InviteModel = mongoose.model(
  "Invite",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      email: { type: String, required: true, lowercase: true, trim: true },
      role: {
        type: String,
        enum: [
          "ORG_ADMIN",
          "PROJECT_ADMIN",
          "DEVELOPER",
          "QA_ENGINEER",
          "SECURITY_ENGINEER",
          "DEVOPS_ENGINEER",
          "PROJECT_MANAGER",
          "VIEWER",
        ],
        required: true,
      },
      tokenHash: { type: String, required: true, unique: true },
      expiresAt: { type: Date, required: true, index: { expires: 0 } },
      acceptedAt: { type: Date },
      invitedById: { type: Schema.Types.ObjectId, required: true },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
  ),
);

/** One-time installation state (unique key ⇒ atomic compare-and-set claim). */
export const SystemStateModel = mongoose.model(
  "SystemState",
  new Schema(
    {
      key: { type: String, required: true, unique: true },
      value: { type: String, required: true },
    },
    { timestamps: true },
  ),
);

// ---------------------------------------------------------------------------
// Phase 2 — Universal Integration Hub collections
// ---------------------------------------------------------------------------

export const IntegrationModel = mongoose.model(
  "Integration",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      connectorId: { type: String, required: true },
      name: { type: String, required: true, trim: true },
      category: {
        type: String,
        enum: [
          "SCM",
          "CI",
          "CD",
          "SECURITY_SCANNING",
          "TESTING",
          "MONITORING",
          "NOTIFICATIONS",
          "ARTIFACT_REGISTRY",
          "CUSTOM_WEBHOOK",
        ],
        required: true,
      },
      config: { type: Schema.Types.Mixed, default: {} },
      credentialKeys: { type: [String], default: [] },
      capabilities: { type: [String], default: [] },
      status: {
        type: String,
        enum: ["NOT_CONFIGURED", "CONNECTED", "CONFIGURATION_ERROR", "DISABLED"],
        default: "NOT_CONFIGURED",
      },
      enabled: { type: Boolean, default: true },
      lastTest: { type: Schema.Types.Mixed, default: null },
      lastError: { type: String, default: null },
    },
    { timestamps: true },
  ),
);
IntegrationModel.schema.index({ tenantId: 1, connectorId: 1 });

/** Embedded pipeline stage (definition graph node). */
const PipelineStageDefSchema = new Schema(
  {
    id: { type: String, required: true },
    name: { type: String, required: true },
    type: { type: String, required: true },
    provider: { type: String },
    config: { type: Schema.Types.Mixed, default: {} },
    timeoutSeconds: { type: Number },
    retryCount: { type: Number },
    onFailure: { type: String, enum: ["FAIL_PIPELINE", "CONTINUE", "RETRY"] },
    environmentId: { type: String },
    condition: { type: String },
    notification: { type: Schema.Types.Mixed },
  },
  { _id: false },
);

export const PipelineModel = mongoose.model(
  "Pipeline",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      name: { type: String, required: true, trim: true },
      description: { type: String },
      projectId: { type: Schema.Types.ObjectId, index: true },
      environmentId: { type: String },
      status: {
        type: String,
        enum: ["DRAFT", "PUBLISHED", "ARCHIVED"],
        default: "DRAFT",
        index: true,
      },
      version: { type: Number, default: 0 },
      definition: {
        stages: { type: [PipelineStageDefSchema], default: [] },
        connections: { type: [{ from: String, to: String }], default: [] },
      },
      triggers: {
        type: [{ type: { type: String, enum: ["MANUAL", "SCM_PUSH", "SCM_PR", "SCHEDULE"] }, config: { type: Schema.Types.Mixed } }],
        default: [],
      },
      createdBy: { type: Schema.Types.ObjectId, required: true },
    },
    { timestamps: true },
  ),
);

export const PipelineVersionModel = mongoose.model(
  "PipelineVersion",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      pipelineId: { type: Schema.Types.ObjectId, required: true, index: true },
      version: { type: Number, required: true },
      definition: {
        stages: { type: [PipelineStageDefSchema], default: [] },
        connections: { type: [{ from: String, to: String }], default: [] },
      },
      publishedBy: { type: Schema.Types.ObjectId, required: true },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
  ),
);
PipelineVersionModel.schema.index({ pipelineId: 1, version: 1 }, { unique: true });

export const PipelineExecutionModel = mongoose.model(
  "PipelineExecution",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      pipelineId: { type: Schema.Types.ObjectId, required: true, index: true },
      pipelineVersion: { type: Number, required: true },
      status: {
        type: String,
        enum: [
          "PENDING",
          "RUNNING",
          "CANCELLING",
          "SUCCEEDED",
          "FAILED",
          "CANCELLED",
          "UNKNOWN",
          "SKIPPED",
        ],
        default: "PENDING",
        index: true,
      },
      trigger: {
        type: String,
        enum: ["MANUAL", "PIPELINE_WEBHOOK", "SCM_WEBHOOK", "SCHEDULE", "API"],
        required: true,
      },
      commitSha: { type: String },
      branch: { type: String },
      environmentId: { type: String },
      projectId: { type: Schema.Types.ObjectId, index: true },
      externalRef: { type: Schema.Types.Mixed },
      stageStatuses: { type: Schema.Types.Mixed, default: {} },
      stageDetails: { type: [Schema.Types.Mixed], default: [] },
      definitionSnapshot: { type: Schema.Types.Mixed },
      sourceEventId: { type: String },
      cancelRequestedAt: { type: Date },
      recoveryAttempts: { type: Number, default: 0 },
      inputs: { type: Schema.Types.Mixed },
      error: { type: String },
      startedAt: { type: Date },
      endedAt: { type: Date },
    },
    { timestamps: true },
  ),
);
// One execution per pipeline per source webhook event (A2.5): even a crash
// between trigger and PROCESSED cannot launch duplicate executions.
PipelineExecutionModel.schema.index(
  { tenantId: 1, pipelineId: 1, sourceEventId: 1 },
  { unique: true, sparse: true },
);

export const WebhookEventModel = mongoose.model(
  "WebhookEvent",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      integrationId: { type: Schema.Types.ObjectId, required: true, index: true },
      eventType: { type: String, required: true },
      deliveryId: { type: String },
      status: {
        type: String,
        enum: ["RECEIVED", "VERIFIED", "DUPLICATE", "FAILED", "PROCESSED"],
        default: "RECEIVED",
      },
      summary: { type: String },
      metadata: { type: Schema.Types.Mixed },
      processedAt: { type: Date },
      enqueuedAt: { type: Date },
      enqueueAttempts: { type: Number, default: 0 },
      error: { type: String },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
  ),
);
WebhookEventModel.schema.index(
  { integrationId: 1, deliveryId: 1 },
  { unique: true, sparse: true },
);

// ---------------------------------------------------------------------------
// Phase 6 — Observability, incidents, dependencies and alerts
// ---------------------------------------------------------------------------
// Raw telemetry is bounded: append-only with TTL expiry (retention from
// config) and scoped compound indexes so reads stay indexed (ADR-007).

/** Timeline events embedded in incidents (bounded — see pushTimeline). */
const IncidentTimelineEventSchema = new Schema(
  {
    id: { type: String, required: true },
    type: { type: String, required: true },
    actorEmail: { type: String, required: true },
    message: { type: String, required: true },
    metadata: { type: Schema.Types.Mixed },
    createdAt: { type: Date, required: true },
  },
  { _id: false },
);

/** Evidence references and root-cause records embedded in incidents. */
const IncidentEvidenceSchema = new Schema(
  {
    kind: {
      type: String,
      enum: ["LOG", "MONITORING_EVENT", "DEPENDENCY_CHECK", "PIPELINE_EXECUTION"],
      required: true,
    },
    refId: { type: String, required: true },
    summary: { type: String },
  },
  { _id: false },
);

const IncidentRootCauseSchema = new Schema(
  {
    id: { type: String, required: true },
    title: { type: String, required: true },
    description: { type: String, required: true },
    type: { type: String, enum: ["CONFIRMED", "HYPOTHESIS"], required: true },
    evidence: { type: [IncidentEvidenceSchema], default: [] },
    createdBy: { type: String, required: true },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
  },
  { _id: false },
);

export const MonitoringEventModel = mongoose.model(
  "MonitoringEvent",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      projectId: { type: Schema.Types.ObjectId, required: true, index: true },
      environmentId: { type: String },
      service: { type: String, required: true, index: true },
      metric: { type: String, required: true, index: true },
      value: { type: Number, required: true },
      unit: { type: String },
      tags: { type: Schema.Types.Mixed },
      source: { type: String, required: true },
      occurredAt: { type: Date, required: true },
      /** Retention boundary: computed from occurredAt + config at ingestion. */
      expiresAt: { type: Date, index: { expireAfterSeconds: 0 } },
    },
    { timestamps: true },
  ),
);
MonitoringEventModel.schema.index({ tenantId: 1, projectId: 1, occurredAt: -1 });
MonitoringEventModel.schema.index({ tenantId: 1, metric: 1, occurredAt: -1 });

export const ServiceSnapshotModel = mongoose.model(
  "ServiceSnapshot",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      projectId: { type: Schema.Types.ObjectId, required: true, index: true },
      environmentId: { type: String },
      service: { type: String, required: true },
      status: {
        type: String,
        enum: ["UP", "DEGRADED", "DOWN", "UNKNOWN"],
        default: "UNKNOWN",
      },
      availabilityPercent: { type: Number },
      errorRate: { type: Number },
      responseTimeP50Ms: { type: Number },
      lastEventAt: { type: Date, required: true },
    },
    { timestamps: { createdAt: false, updatedAt: true } },
  ),
);
ServiceSnapshotModel.schema.index(
  { tenantId: 1, projectId: 1, environmentId: 1, service: 1 },
  { unique: true },
);

export const LogEntryModel = mongoose.model(
  "LogEntry",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      projectId: { type: Schema.Types.ObjectId, required: true, index: true },
      environmentId: { type: String, index: true },
      service: { type: String, required: true, index: true },
      severity: { type: String, required: true, index: true },
      message: { type: String, required: true },
      fields: { type: Schema.Types.Mixed },
      requestId: { type: String, index: true },
      correlationId: { type: String, index: true },
      source: { type: String, required: true },
      redacted: { type: Boolean, default: false },
      timestamp: { type: Date, required: true },
      /** Retention boundary: computed from timestamp + config at ingestion. */
      expiresAt: { type: Date, index: { expireAfterSeconds: 0 } },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
  ),
);
LogEntryModel.schema.index({ tenantId: 1, timestamp: -1 });
LogEntryModel.schema.index({ tenantId: 1, environmentId: 1, timestamp: -1 });
LogEntryModel.schema.index({ tenantId: 1, severity: 1, timestamp: -1 });

export const AlertRuleModel = mongoose.model(
  "AlertRule",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      name: { type: String, required: true, trim: true },
      description: { type: String },
      projectId: { type: Schema.Types.ObjectId, index: true },
      environmentId: { type: String },
      metric: { type: String, required: true },
      operator: {
        type: String,
        enum: ["GT", "GTE", "LT", "LTE"],
        required: true,
      },
      threshold: { type: Number, required: true },
      windowSeconds: { type: Number, required: true, default: 300 },
      severity: {
        type: String,
        enum: ["INFO", "WARNING", "CRITICAL"],
        required: true,
      },
      enabled: { type: Boolean, default: true, index: true },
      autoCreateIncident: { type: Boolean, default: false },
      notificationChannels: { type: [String], default: [] },
      createdBy: { type: String, required: true },
    },
    { timestamps: true },
  ),
);

export const AlertModel = mongoose.model(
  "Alert",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      ruleId: { type: Schema.Types.ObjectId, required: true, index: true },
      projectId: { type: Schema.Types.ObjectId, index: true },
      environmentId: { type: String },
      severity: { type: String, required: true },
      status: {
        type: String,
        enum: ["FIRING", "ACKNOWLEDGED", "RESOLVED", "SUPPRESSED"],
        default: "FIRING",
        index: true,
      },
      dedupKey: { type: String, required: true, unique: true },
      summary: { type: String, required: true },
      evaluationCount: { type: Number, default: 1 },
      firstFiredAt: { type: Date, required: true },
      lastFiredAt: { type: Date, required: true },
      resolvedAt: { type: Date },
      acknowledgedBy: { type: String },
      acknowledgedAt: { type: Date },
      suppressUntil: { type: Date },
      relatedIncidentId: { type: Schema.Types.ObjectId },
    },
    { timestamps: true },
  ),
);

export const NotificationDeliveryModel = mongoose.model(
  "NotificationDelivery",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      alertId: { type: Schema.Types.ObjectId, required: true, index: true },
      channel: { type: String, required: true },
      status: {
        type: String,
        enum: ["PENDING", "SENT", "FAILED", "RETRYING"],
        default: "PENDING",
        index: true,
      },
      attempts: { type: Number, default: 0 },
      lastError: { type: String },
      nextAttemptAt: { type: Date },
      deliveredAt: { type: Date },
    },
    { timestamps: true },
  ),
);

export const IncidentModel = mongoose.model(
  "Incident",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      title: { type: String, required: true, trim: true },
      description: { type: String },
      severity: {
        type: String,
        enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
        required: true,
        index: true,
      },
      priority: {
        type: String,
        enum: ["P1", "P2", "P3", "P4"],
        default: "P3",
      },
      status: {
        type: String,
        enum: ["OPEN", "ACKNOWLEDGED", "INVESTIGATING", "RESOLVED", "CLOSED"],
        default: "OPEN",
        index: true,
      },
      source: { type: String, enum: ["MANUAL", "ALERT"], required: true },
      projectId: { type: Schema.Types.ObjectId, index: true },
      environmentId: { type: String },
      assigneeId: { type: Schema.Types.ObjectId },
      createdBy: { type: String, required: true },
      alertIds: { type: [Schema.Types.ObjectId], default: [] },
      timeline: { type: [IncidentTimelineEventSchema], default: [] },
      rootCauses: { type: [IncidentRootCauseSchema], default: [] },
      resolvedAt: { type: Date },
      closedAt: { type: Date },
    },
    { timestamps: true },
  ),
);

export const DependencyModel = mongoose.model(
  "Dependency",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      name: { type: String, required: true, trim: true },
      kind: {
        type: String,
        enum: ["INTERNAL_API", "EXTERNAL_ENDPOINT", "DATABASE", "JOB", "INTEGRATION"],
        required: true,
        index: true,
      },
      url: { type: String },
      host: { type: String },
      projectId: { type: Schema.Types.ObjectId, index: true },
      environmentId: { type: String },
      integrationId: { type: Schema.Types.ObjectId },
      dependsOn: { type: [Schema.Types.ObjectId], default: [] },
      checkConfig: {
        method: { type: String, enum: ["GET", "POST"], default: "GET" },
        expectedStatus: { type: Number, default: 200 },
        timeoutMs: { type: Number, default: 10_000 },
      },
      status: {
        type: String,
        enum: ["UP", "DEGRADED", "DOWN", "UNKNOWN"],
        default: "UNKNOWN",
        index: true,
      },
      consecutiveFailures: { type: Number, default: 0 },
      lastCheckedAt: { type: Date },
      lastLatencyMs: { type: Number },
      lastError: { type: String },
      enabled: { type: Boolean, default: true, index: true },
    },
    { timestamps: true },
  ),
);

export const DependencyCheckModel = mongoose.model(
  "DependencyCheck",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      dependencyId: { type: Schema.Types.ObjectId, required: true, index: true },
      status: { type: String, enum: ["UP", "DEGRADED", "DOWN", "UNKNOWN"], required: true },
      httpStatus: { type: Number },
      latencyMs: { type: Number },
      error: { type: String },
      checkedAt: { type: Date, required: true },
      /** Retention boundary: checkedAt + retention at creation. */
      expiresAt: { type: Date, index: { expireAfterSeconds: 0 } },
    },
    { timestamps: { createdAt: false, updatedAt: false } },
  ),
);
DependencyCheckModel.schema.index({ dependencyId: 1, checkedAt: -1 });

/** Security Command Center scan run (Phase 3) — counts and outcome only. */
export const SecurityScanModel = mongoose.model(
  "SecurityScan",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      scanner: {
        type: String,
        enum: ["SEMGREP_SAST", "TRIVY", "GITLEAKS"],
        required: true,
      },
      repository: { type: String, required: true, trim: true },
      branch: { type: String },
      commitSha: { type: String },
      projectId: { type: Schema.Types.ObjectId, index: true },
      /** Security engagement (test group) this scan belongs to (Part B). */
      engagementId: { type: Schema.Types.ObjectId, index: true },
      trigger: {
        type: String,
        enum: ["MANUAL", "SCHEDULE", "PIPELINE_STAGE", "COMMIT", "PULL_REQUEST"],
        required: true,
      },
      triggerRef: { type: String },
      status: {
        type: String,
        enum: [
          "PENDING",
          "RUNNING",
          "COMPLETED",
          "FAILED",
          "TIMED_OUT",
          "INCOMPLETE",
          "CANCELLED",
        ],
        default: "PENDING",
        index: true,
      },
      outcome: {
        type: String,
        enum: ["COMPLETED", "FAILED", "TIMED_OUT", "INCOMPLETE"],
      },
      findingsCount: { type: Number },
      severityCounts: { type: Schema.Types.Mixed },
      truncated: { type: Boolean },
      errorMessage: { type: String },
      requestedBy: { type: String },
      startedAt: { type: Date },
      finishedAt: { type: Date },
      findingsIngestedAt: { type: Date },
      /** Bounded counter for the scan recovery sweep (gap 6). */
      recoveryAttempts: { type: Number, default: 0 },
    },
    { timestamps: true },
  ),
);
SecurityScanModel.schema.index({ tenantId: 1, createdAt: -1 });
SecurityScanModel.schema.index({ tenantId: 1, engagementId: 1 });

/**
 * Durable scan findings artifact (gap 3): the normalized, redacted findings
 * of one scan, persisted BEFORE the scan is marked COMPLETED and BEFORE the
 * ingestion job is enqueued. Ingestion jobs carry only (scanId, tenantId)
 * and read this artifact — a lost ingestion job can always be re-enqueued
 * by the recovery sweep without losing scanner output.
 */
export const SecurityScanArtifactModel = mongoose.model(
  "SecurityScanArtifact",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      scanId: { type: Schema.Types.ObjectId, required: true, unique: true },
      /** Parser-capped, evidence-redacted findings (SCAN_LIMITS.MAX_FINDINGS). */
      findings: { type: [Schema.Types.Mixed], default: [] },
      truncated: { type: Boolean, default: false },
    },
    { timestamps: { createdAt: true, updatedAt: false } },
  ),
);

/**
 * Normalized scanner finding (B3). Deduplication is enforced by the
 * (tenantId, dedupKey) unique index — repeated findings from later scans
 * bump lastSeenAt instead of cloning. Evidence is redacted upstream.
 */
export const SecurityFindingModel = mongoose.model(
  "SecurityFinding",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      scanId: { type: Schema.Types.ObjectId, required: true, index: true },
      scanner: {
        type: String,
        enum: ["SEMGREP_SAST", "TRIVY", "GITLEAKS"],
        required: true,
      },
      ruleId: { type: String, required: true },
      severity: {
        type: String,
        enum: ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO", "UNKNOWN"],
        required: true,
      },
      filePath: { type: String },
      line: { type: Number },
      message: { type: String },
      evidence: { type: String },
      reference: { type: String },
      repository: { type: String, required: true, trim: true },
      branch: { type: String },
      commitSha: { type: String },
      projectId: { type: Schema.Types.ObjectId },
      /** Engagement (test group) of the producing scan (Part B). */
      engagementId: { type: Schema.Types.ObjectId, index: true },
      status: {
        type: String,
        enum: ["OPEN", "CONFIRMED", "FIXED", "WONT_FIX", "FALSE_POSITIVE"],
        default: "OPEN",
      },
      acceptedRiskExpiresAt: { type: Date },
      /** Finding assignment (Part B) — user id. */
      assignedTo: { type: Schema.Types.ObjectId, index: true },
      /** Most recent remediation note (Part B). */
      remediationNote: { type: String },
      /**
       * Risk acceptance workflow (Part B): only APPROVED acceptances carry
       * an active acceptedRiskExpiresAt on the finding.
       */
      riskAcceptance: {
        status: {
          type: String,
          enum: ["PENDING_APPROVAL", "APPROVED", "DENIED"],
        },
        requestedStatus: { type: String, enum: ["WONT_FIX", "FALSE_POSITIVE"] },
        reason: { type: String },
        requestedById: { type: Schema.Types.ObjectId },
        requestedAt: { type: Date },
        approvedById: { type: Schema.Types.ObjectId },
        approvedAt: { type: Date },
        decisionNote: { type: String },
        expiresAt: { type: Date },
      },
      /**
       * Status-transition history (Part B): reopened/resolved trail. Capped
       * server-side (MAX_FINDING_HISTORY) so records stay bounded.
       * `_id: false` keeps entries as plain nested paths (not subdocuments)
       * so bulkWrite $push operations accept plain objects.
       */
      history: {
        type: [
          new Schema(
            {
              action: { type: String, required: true },
              from: { type: String },
              to: { type: String },
              actorId: { type: Schema.Types.ObjectId },
              actorEmail: { type: String },
              note: { type: String },
              at: { type: Date, required: true },
            },
            { _id: false },
          ),
        ],
        default: [],
      },
      dedupKey: { type: String, required: true },
      firstSeenAt: { type: Date, default: () => new Date() },
      lastSeenAt: { type: Date, default: () => new Date() },
    },
    { timestamps: true },
  ),
);
SecurityFindingModel.schema.index({ tenantId: 1, dedupKey: 1 }, { unique: true });
SecurityFindingModel.schema.index({ tenantId: 1, severity: 1 });
SecurityFindingModel.schema.index({ tenantId: 1, status: 1 });

/**
 * Configurable security policy (B6). Rules are zod-validated upstream and
 * stored verbatim; release-gate evaluation always runs server-side.
 */
export const SecurityPolicyModel = mongoose.model(
  "SecurityPolicy",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      name: { type: String, required: true, trim: true },
      description: { type: String },
      projectId: { type: Schema.Types.ObjectId, index: true },
      rules: { type: [Schema.Types.Mixed], required: true },
      enabled: { type: Boolean, default: true },
    },
    { timestamps: true },
  ),
);
SecurityPolicyModel.schema.index({ tenantId: 1, projectId: 1 });

/**
 * Security notification outbox (B7). PENDING = recorded but not delivered;
 * SENT only after the real provider accepts the email. The (tenantId,
 * dedupKey) unique index enforces outbox idempotency.
 */
export const SecurityNotificationModel = mongoose.model(
  "SecurityNotification",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      eventType: {
        type: String,
        enum: [
          "CRITICAL_FINDING",
          "SECRET_DETECTED",
          "SCAN_FAILED",
          "GATE_BLOCKED",
          "REMEDIATION_OVERDUE",
          "ACCEPTED_RISK_EXPIRY",
          "RISK_ACCEPTANCE_PENDING",
        ],
        required: true,
      },
      dedupKey: { type: String, required: true },
      subject: { type: String, required: true },
      body: { type: String, required: true },
      recipientEmail: { type: String, required: true },
      status: {
        type: String,
        enum: ["PENDING", "SENT", "FAILED"],
        default: "PENDING",
        index: true,
      },
      attempts: { type: Number, default: 0 },
      sentAt: { type: Date },
      lastError: { type: String },
    },
    { timestamps: true },
  ),
);
SecurityNotificationModel.schema.index({ tenantId: 1, dedupKey: 1 }, { unique: true });

/**
 * Security product (application) — Part B workspace grouping unit
 * (DefectDojo-style). Engagements, scans and findings roll up under it.
 */
export const SecurityProductModel = mongoose.model(
  "SecurityProduct",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      name: { type: String, required: true, trim: true },
      description: { type: String },
      businessCriticality: {
        type: String,
        enum: ["LOW", "MEDIUM", "HIGH", "CRITICAL"],
        default: "MEDIUM",
      },
      keyContact: { type: String },
      productType: { type: String },
      repository: { type: String, trim: true },
      projectId: { type: Schema.Types.ObjectId, index: true },
      tags: { type: [String], default: [] },
      status: {
        type: String,
        enum: ["ACTIVE", "INACTIVE"],
        default: "ACTIVE",
        index: true,
      },
    },
    { timestamps: true },
  ),
);
SecurityProductModel.schema.index({ tenantId: 1, name: 1 }, { unique: true });

/**
 * Security engagement — a bounded security activity against one product.
 * Scans link to an engagement via SecurityScan.engagementId.
 */
export const SecurityEngagementModel = mongoose.model(
  "SecurityEngagement",
  new Schema(
    {
      tenantId: { type: Schema.Types.ObjectId, required: true, index: true },
      productId: { type: Schema.Types.ObjectId, required: true, index: true },
      name: { type: String, required: true, trim: true },
      description: { type: String },
      leadUserId: { type: Schema.Types.ObjectId },
      startDate: { type: Date },
      endDate: { type: Date },
      repository: { type: String, trim: true },
      branch: { type: String },
      status: {
        type: String,
        enum: ["PLANNED", "ACTIVE", "CLOSED"],
        default: "PLANNED",
        index: true,
      },
    },
    { timestamps: true },
  ),
);
SecurityEngagementModel.schema.index({ tenantId: 1, productId: 1 });
