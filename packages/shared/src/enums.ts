/**
 * Platform-wide enums. These are the canonical value sets shared by the API,
 * the web client and the background workers.
 */

export const ROLES = [
  "SUPER_ADMIN",
  "ORG_ADMIN",
  "PROJECT_ADMIN",
  "DEVELOPER",
  "QA_ENGINEER",
  "SECURITY_ENGINEER",
  "DEVOPS_ENGINEER",
  "PROJECT_MANAGER",
  "VIEWER",
] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  SUPER_ADMIN: "Super Admin",
  ORG_ADMIN: "Organization Admin",
  PROJECT_ADMIN: "Project Admin",
  DEVELOPER: "Developer",
  QA_ENGINEER: "QA Engineer",
  SECURITY_ENGINEER: "Security Engineer",
  DEVOPS_ENGINEER: "DevOps/SRE Engineer",
  PROJECT_MANAGER: "Project Manager / Approver",
  VIEWER: "Viewer / Auditor",
};

export const ENVIRONMENT_KINDS = [
  "DEVELOPMENT",
  "QA",
  "UAT",
  "STAGING",
  "PRODUCTION",
  "CUSTOM",
] as const;
export type EnvironmentKind = (typeof ENVIRONMENT_KINDS)[number];

export const ENVIRONMENT_KIND_LABELS: Record<EnvironmentKind, string> = {
  DEVELOPMENT: "Development",
  QA: "QA",
  UAT: "UAT",
  STAGING: "Staging",
  PRODUCTION: "Production",
  CUSTOM: "Custom",
};

export const DATA_CLASSIFICATIONS = [
  "PUBLIC",
  "INTERNAL",
  "CONFIDENTIAL",
  "RESTRICTED",
] as const;
export type DataClassification = (typeof DATA_CLASSIFICATIONS)[number];

export const PROVIDER_MODES = [
  "PRIVATE",
  "ENTERPRISE_CLOUD",
  "HYBRID",
  "NONE",
] as const;
export type ProviderMode = (typeof PROVIDER_MODES)[number];

export const CRITICALITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export type BusinessCriticality = (typeof CRITICALITIES)[number];

export const PROJECT_STATUSES = ["ACTIVE", "ARCHIVED"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const USER_STATUSES = ["ACTIVE", "INVITED", "LOCKED", "SUSPENDED"] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const AUDIT_OUTCOMES = ["SUCCESS", "FAILURE", "DENIED", "INFO"] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export const QUEUE_NAMES = [
  "scm-processing",
  "ci-events",
  "security-scans",
  "scan-ingestion",
  "risk-assessment",
  "ai-analysis",
  "deployment-sync",
  "dependency-checks",
  "monitoring-correlation",
  "incident-processing",
  "report-generation",
  "notification-delivery",
] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

// ---------------------------------------------------------------------------
// Phase 2 — Universal Integration Hub
// ---------------------------------------------------------------------------

/** Connector categories of the Universal Integration Hub (spec §3.1). */
export const CONNECTOR_CATEGORIES = [
  "SCM",
  "CI",
  "CD",
  "SECURITY_SCANNING",
  "TESTING",
  "MONITORING",
  "NOTIFICATIONS",
  "ARTIFACT_REGISTRY",
  "CUSTOM_WEBHOOK",
] as const;
export type ConnectorCategory = (typeof CONNECTOR_CATEGORIES)[number];

export const CONNECTOR_CATEGORY_LABELS: Record<ConnectorCategory, string> = {
  SCM: "Source Control",
  CI: "Continuous Integration",
  CD: "Continuous Deployment",
  SECURITY_SCANNING: "Security Scanning",
  TESTING: "Testing",
  MONITORING: "Monitoring",
  NOTIFICATIONS: "Notifications",
  ARTIFACT_REGISTRY: "Artifact Registries",
  CUSTOM_WEBHOOK: "Custom Webhooks",
};

/**
 * Fine-grained capability identifiers exposed by connectors. Provider-specific
 * operations are modeled through these; not all providers support all actions.
 */
export const CONNECTOR_CAPABILITIES = [
  "scm.repositories.read",
  "scm.branches.read",
  "scm.commits.read",
  "scm.pullrequests.read",
  "scm.changedfiles.read",
  "scm.webhooks.push",
  "scm.webhooks.pull_request",
  "ci.workflows.read",
  "ci.workflows.trigger",
  "ci.runs.read",
  "ci.runs.cancel",
] as const;
export type ConnectorCapability = (typeof CONNECTOR_CAPABILITIES)[number];

export const INTEGRATION_STATUSES = [
  "NOT_CONFIGURED",
  "CONNECTED",
  "CONFIGURATION_ERROR",
  "DISABLED",
] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

export const PIPELINE_STATUSES = ["DRAFT", "PUBLISHED", "ARCHIVED"] as const;
export type PipelineStatus = (typeof PIPELINE_STATUSES)[number];

export const EXECUTION_STATUSES = [
  "PENDING",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
  "UNKNOWN",
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

export const EXECUTION_TRIGGERS = [
  "MANUAL",
  "PIPELINE_WEBHOOK",
  "SCM_WEBHOOK",
  "SCHEDULE",
  "API",
] as const;
export type ExecutionTrigger = (typeof EXECUTION_TRIGGERS)[number];

/** The thirteen initial pipeline stage types (spec §4). */
export const PIPELINE_STAGE_TYPES = [
  "SCM_CHECKOUT",
  "BUILD",
  "UNIT_TEST",
  "INTEGRATION_TEST",
  "SAST_SCAN",
  "SCA_SCAN",
  "SECRET_SCAN",
  "CUSTOM_CHECK",
  "PRE_MORTEM_ASSESSMENT",
  "DEPLOYMENT_APPROVAL",
  "DEPLOYMENT",
  "POST_DEPLOYMENT_VERIFICATION",
  "NOTIFICATION",
] as const;
export type PipelineStageType = (typeof PIPELINE_STAGE_TYPES)[number];

export const PIPELINE_STAGE_LABELS: Record<PipelineStageType, string> = {
  SCM_CHECKOUT: "SCM Checkout",
  BUILD: "Build",
  UNIT_TEST: "Unit Testing",
  INTEGRATION_TEST: "Integration Testing",
  SAST_SCAN: "SAST Scanning",
  SCA_SCAN: "SCA Scanning",
  SECRET_SCAN: "Secret Scanning",
  CUSTOM_CHECK: "Custom Check",
  PRE_MORTEM_ASSESSMENT: "Pre-Mortem AI Assessment",
  DEPLOYMENT_APPROVAL: "Deployment Approval",
  DEPLOYMENT: "Deployment",
  POST_DEPLOYMENT_VERIFICATION: "Post-Deployment Verification",
  NOTIFICATION: "Notification",
};

/**
 * Phase 2 executability of each stage type. Stages that have no real backend
 * execution path yet are marked UNAVAILABLE: the UI must not present them as
 * executable and pipeline validation must reject them (spec §4).
 */
export const STAGE_AVAILABILITY: Record<PipelineStageType, boolean> = {
  SCM_CHECKOUT: true,
  BUILD: true,
  UNIT_TEST: true,
  INTEGRATION_TEST: true,
  SAST_SCAN: false, // scheduled with the Security Command Center phase
  SCA_SCAN: false, // scheduled with the Security Command Center phase
  SECRET_SCAN: false, // scheduled with the Security Command Center phase
  CUSTOM_CHECK: true,
  PRE_MORTEM_ASSESSMENT: false, // requires the future AI Security Gateway
  DEPLOYMENT_APPROVAL: false, // internal approval workflow scheduled later
  DEPLOYMENT: true,
  POST_DEPLOYMENT_VERIFICATION: true,
  NOTIFICATION: true,
};

export const WEBHOOK_EVENT_STATUSES = [
  "RECEIVED",
  "VERIFIED",
  "DUPLICATE",
  "FAILED",
  "PROCESSED",
] as const;
export type WebhookEventStatus = (typeof WEBHOOK_EVENT_STATUSES)[number];
