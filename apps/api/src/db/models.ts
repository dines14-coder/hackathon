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
        enum: ["PENDING", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "UNKNOWN"],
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
      externalRef: { type: Schema.Types.Mixed },
      stageStatuses: { type: Schema.Types.Mixed, default: {} },
      stageDetails: { type: [Schema.Types.Mixed], default: [] },
      error: { type: String },
      startedAt: { type: Date },
      endedAt: { type: Date },
    },
    { timestamps: true },
  ),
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
    },
    { timestamps: { createdAt: true, updatedAt: false } },
  ),
);
WebhookEventModel.schema.index(
  { integrationId: 1, deliveryId: 1 },
  { unique: true, sparse: true },
);
