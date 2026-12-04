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
  "security.scans.run",
  "security.findings.read",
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

/**
 * Execution statuses. CANCELLING = cancellation requested from the provider
 * but not yet confirmed; SKIPPED = stage was never executed (prerequisite
 * blocked it or its condition evaluated false) — neither is a failure.
 */
export const EXECUTION_STATUSES = [
  "PENDING",
  "RUNNING",
  "CANCELLING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
  "UNKNOWN",
  "SKIPPED",
] as const;
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

/** Execution-level terminal states (a whole execution is never SKIPPED). */
export const TERMINAL_EXECUTION_STATUSES: ExecutionStatus[] = [
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
  "UNKNOWN",
];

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
 * Security pipeline stages executed by the platform's own isolated scan
 * workers (Security Command Center B5). These are platform-internal like
 * NOTIFICATION: no external connector is required, and a provider, when
 * specified, must be a SECURITY_SCANNING connector.
 */
export const SCAN_STAGE_TYPES: PipelineStageType[] = [
  "SAST_SCAN",
  "SCA_SCAN",
  "SECRET_SCAN",
];

/**
 * Executability of each stage type. Stages that have no real backend
 * execution path yet are marked UNAVAILABLE: the UI must not present them as
 * executable and pipeline validation must reject them (spec §4).
 */
export const STAGE_AVAILABILITY: Record<PipelineStageType, boolean> = {
  SCM_CHECKOUT: true,
  BUILD: true,
  UNIT_TEST: true,
  INTEGRATION_TEST: true,
  SAST_SCAN: true, // Security Command Center scan workers (B5)
  SCA_SCAN: true, // Security Command Center scan workers (B5)
  SECRET_SCAN: true, // Security Command Center scan workers (B5)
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

// ---------------------------------------------------------------------------
// Phase 6 — Observability, incidents, dependencies and alerts
// ---------------------------------------------------------------------------

export const LOG_SEVERITIES = ["DEBUG", "INFO", "WARN", "ERROR", "FATAL"] as const;
export type LogSeverity = (typeof LOG_SEVERITIES)[number];

export const MONITORING_METRICS = [
  "availability",
  "healthcheck",
  "responseTimeMs",
  "errorCount",
  "errorRate",
  "cpuPercent",
  "memoryPercent",
  "requestsPerMinute",
] as const;
export type MonitoringMetric = (typeof MONITORING_METRICS)[number];

/** Health-check metric value is interpreted as: 1 = UP, 0 = DOWN. */
export const MONITORING_SOURCES = [
  "PUSH",
  "INTEGRATION",
  "COLLECTOR",
  "PLATFORM",
] as const;
export type MonitoringSource = (typeof MONITORING_SOURCES)[number];

export const HEALTH_STATUSES = ["UP", "DEGRADED", "DOWN", "UNKNOWN"] as const;
export type HealthStatus = (typeof HEALTH_STATUSES)[number];

export const DEPENDENCY_KINDS = [
  "INTERNAL_API",
  "EXTERNAL_ENDPOINT",
  "DATABASE",
  "JOB",
  "INTEGRATION",
] as const;
export type DependencyKind = (typeof DEPENDENCY_KINDS)[number];

export const INCIDENT_STATUSES = [
  "OPEN",
  "ACKNOWLEDGED",
  "INVESTIGATING",
  "RESOLVED",
  "CLOSED",
] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

export const INCIDENT_SEVERITIES = ["LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];

export const INCIDENT_PRIORITIES = ["P1", "P2", "P3", "P4"] as const;
export type IncidentPriority = (typeof INCIDENT_PRIORITIES)[number];

/** How an incident was created. */
export const INCIDENT_SOURCES = ["MANUAL", "ALERT"] as const;
export type IncidentSource = (typeof INCIDENT_SOURCES)[number];

/** Incident timeline event types (embedded in the incident document). */
export const INCIDENT_EVENT_TYPES = [
  "CREATED",
  "STATUS_CHANGED",
  "ASSIGNED",
  "COMMENT",
  "EVIDENCE_ADDED",
  "ROOT_CAUSE_ADDED",
  "ROOT_CAUSE_UPDATED",
  "LINKED_ALERT",
  "RESOLVED",
  "CLOSED",
] as const;
export type IncidentEventType = (typeof INCIDENT_EVENT_TYPES)[number];

/** Root causes are either confirmed or still-unverified hypotheses. */
export const ROOT_CAUSE_TYPES = ["CONFIRMED", "HYPOTHESIS"] as const;
export type RootCauseType = (typeof ROOT_CAUSE_TYPES)[number];

/** Evidence kinds an RCA entry or incident can reference. */
export const EVIDENCE_KINDS = [
  "LOG",
  "MONITORING_EVENT",
  "DEPENDENCY_CHECK",
  "PIPELINE_EXECUTION",
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export const ALERT_SEVERITIES = ["INFO", "WARNING", "CRITICAL"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export const ALERT_STATUSES = [
  "FIRING",
  "ACKNOWLEDGED",
  "RESOLVED",
  "SUPPRESSED",
] as const;
export type AlertStatus = (typeof ALERT_STATUSES)[number];

/** Threshold comparison operators for alert rules. */
export const ALERT_OPERATORS = ["GT", "GTE", "LT", "LTE"] as const;
export type AlertOperator = (typeof ALERT_OPERATORS)[number];

/** Notification channels a tenant can route alert notifications to. */
export const NOTIFICATION_CHANNELS = ["PLATFORM", "EMAIL", "WEBHOOK"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_DELIVERY_STATUSES = [
  "PENDING",
  "SENT",
  "FAILED",
  "RETRYING",
] as const;
export type NotificationDeliveryStatus = (typeof NOTIFICATION_DELIVERY_STATUSES)[number];

export const INCIDENT_TRANSITIONS: Record<IncidentStatus, IncidentStatus[]> = {
  OPEN: ["ACKNOWLEDGED", "RESOLVED"],
  ACKNOWLEDGED: ["INVESTIGATING", "RESOLVED"],
  INVESTIGATING: ["RESOLVED", "ACKNOWLEDGED"],
  RESOLVED: ["CLOSED"],
  CLOSED: [],
};

// ---------------------------------------------------------------------------
// Phase 3 — Security Command Center
// ---------------------------------------------------------------------------

/** Scanner kinds backing the three security pipeline stages. */
export const SCANNER_KINDS = ["SEMGREP_SAST", "TRIVY", "GITLEAKS"] as const;
export type ScannerKind = (typeof SCANNER_KINDS)[number];

export const SCAN_SEVERITIES = [
  "CRITICAL",
  "HIGH",
  "MEDIUM",
  "LOW",
  "INFO",
  "UNKNOWN",
] as const;
export type ScanSeverity = (typeof SCAN_SEVERITIES)[number];

/**
 * Severity ordering used for policy threshold comparisons (server-side).
 * Higher rank = more severe. UNKNOWN findings never satisfy a threshold.
 */
export const SCAN_SEVERITY_RANK: Record<ScanSeverity, number> = {
  CRITICAL: 5,
  HIGH: 4,
  MEDIUM: 3,
  LOW: 2,
  INFO: 1,
  UNKNOWN: 0,
};

/**
 * How a scanner run ended. INCOMPLETE = the scanner ran but its output was
 * truncated or partially lost, so results cannot be trusted as complete —
 * policy evaluation must treat INCOMPLETE as insufficient evidence, never PASS.
 */
export const SCAN_OUTCOMES = [
  "COMPLETED",
  "FAILED",
  "TIMED_OUT",
  "INCOMPLETE",
] as const;
export type ScanOutcome = (typeof SCAN_OUTCOMES)[number];

export const SCAN_STATUSES = [
  "PENDING",
  "RUNNING",
  "COMPLETED",
  "FAILED",
  "TIMED_OUT",
  "INCOMPLETE",
  "CANCELLED",
] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number];

/** Scan statuses after which no processor may act on the record again. */
export const TERMINAL_SCAN_STATUSES: ScanStatus[] = [
  "COMPLETED",
  "FAILED",
  "TIMED_OUT",
  "INCOMPLETE",
  "CANCELLED",
];

export const SCAN_TRIGGERS = [
  "MANUAL",
  "SCHEDULE",
  "PIPELINE_STAGE",
  "COMMIT",
  "PULL_REQUEST",
] as const;
export type ScanTrigger = (typeof SCAN_TRIGGERS)[number];

/**
 * Finding lifecycle statuses (B3). A finding is re-opened by going back to
 * OPEN; FALSE_POSITIVE and WONT_FIX are accepted risks, never deletions.
 */
export const FINDING_STATUSES = [
  "OPEN",
  "CONFIRMED",
  "FIXED",
  "WONT_FIX",
  "FALSE_POSITIVE",
] as const;
export type FindingStatus = (typeof FINDING_STATUSES)[number];

/** Finding statuses that still count as open for policy gates (B6). */
export const OPEN_FINDING_STATUSES: FindingStatus[] = ["OPEN", "CONFIRMED"];

/**
 * Verdict of a security release gate (B6). INSUFFICIENT_EVIDENCE means a
 * mandatory scan is unavailable or incomplete — it is never treated as PASS.
 */
export const GATE_VERDICTS = ["PASS", "BLOCK", "INSUFFICIENT_EVIDENCE"] as const;
export type GateVerdict = (typeof GATE_VERDICTS)[number];

/**
 * Gate verdict severity ordering: the worst verdict always wins when rules
 * disagree (server-side, deterministic).
 */
export const GATE_VERDICT_RANK: Record<GateVerdict, number> = {
  PASS: 0,
  INSUFFICIENT_EVIDENCE: 1,
  BLOCK: 2,
};

/** Policy rule kinds supported by the release gate (B6). */
export const POLICY_RULE_TYPES = [
  "MAX_FINDINGS",
  "BLOCK_SECRET",
  "REQUIRE_SCAN",
] as const;
export type PolicyRuleType = (typeof POLICY_RULE_TYPES)[number];

/**
 * Security notification event kinds (B7). Every event is recorded in the
 * notification outbox BEFORE any delivery attempt — an outbox entry is
 * never presented as an email successfully delivered.
 */
export const NOTIFICATION_EVENT_TYPES = [
  "CRITICAL_FINDING",
  "SECRET_DETECTED",
  "SCAN_FAILED",
  "GATE_BLOCKED",
  "REMEDIATION_OVERDUE",
  "ACCEPTED_RISK_EXPIRY",
  "RISK_ACCEPTANCE_PENDING",
] as const;
export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

/**
 * Outbox delivery status (B7). PENDING = recorded but NOT delivered;
 * SENT = the real provider accepted the email; FAILED = terminal.
 */
export const NOTIFICATION_STATUSES = ["PENDING", "SENT", "FAILED"] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

// ---------------------------------------------------------------------------
// Phase 3 stabilization — Security Workspace (products & engagements)
// ---------------------------------------------------------------------------

/**
 * Security product (application) lifecycle. A product is the DefectDojo-style
 * "application under test" grouping engagements, scans and findings; an
 * INACTIVE product no longer accepts new engagements.
 */
export const PRODUCT_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];

/**
 * Security engagement lifecycle (DefectDojo-style): PLANNED = scheduled,
 * ACTIVE = work in progress, CLOSED = completed/archived. Engagements group
 * scan records ("tests") against one product.
 */
export const ENGAGEMENT_STATUSES = ["PLANNED", "ACTIVE", "CLOSED"] as const;
export type EngagementStatus = (typeof ENGAGEMENT_STATUSES)[number];

/**
 * Risk acceptance workflow (B3/Part B). A WONT_FIX/FALSE_POSITIVE decision
 * requested for a finding must be approved by another authorized user before
 * the finding carries an accepted-risk deadline. DENIED acceptances never
 * change the finding status.
 */
export const RISK_ACCEPTANCE_STATUSES = [
  "PENDING_APPROVAL",
  "APPROVED",
  "DENIED",
] as const;
export type RiskAcceptanceStatus = (typeof RISK_ACCEPTANCE_STATUSES)[number];
