import {
  AuditOutcome,
  AlertSeverity,
  AlertStatus,
  BusinessCriticality,
  DataClassification,
  DependencyKind,
  EnvironmentKind,
  EvidenceKind,
  HealthStatus,
  IncidentEventType,
  IncidentPriority,
  IncidentSeverity,
  IncidentSource,
  IncidentStatus,
  LogSeverity,
  MonitoringMetric,
  MonitoringSource,
  NotificationChannel,
  NotificationDeliveryStatus,
  ProjectStatus,
  ProviderMode,
  Role,
  RootCauseType,
  UserStatus,
} from "./enums";
import { Permission } from "./permissions";

/** Authenticated user as returned by /api/v1/me. */
export interface AuthUser {
  id: string;
  email: string;
  name: string;
  status: UserStatus;
  /** Organization-level role. */
  role: Role;
  /** Effective permissions = org role + project membership roles. */
  permissions: Permission[];
  tenantId: string;
  tenantName: string;
  csrfToken?: string;
}

export interface ProjectDTO {
  id: string;
  code: string;
  name: string;
  description?: string;
  appType?: string;
  department?: string;
  techStack: string[];
  repositoryUrl?: string;
  ownerId?: string;
  ownerName?: string;
  technicalOwnerId?: string;
  technicalOwnerName?: string;
  criticality: BusinessCriticality;
  status: ProjectStatus;
  environmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface EnvironmentDTO {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  kind: EnvironmentKind;
  isProduction: boolean;
  baseUrl?: string;
  description?: string;
  /** Minimum role required to view this environment's restricted details. */
  requireRole?: Role;
  createdAt: string;
  updatedAt: string;
}

export interface UserDTO {
  id: string;
  email: string;
  name: string;
  status: UserStatus;
  role: Role;
  lastLoginAt?: string;
  createdAt: string;
}

export interface InviteDTO {
  id: string;
  email: string;
  role: Role;
  status: "PENDING" | "ACCEPTED" | "EXPIRED";
  invitedByName: string;
  createdAt: string;
  expiresAt: string;
}

export interface AuditEventDTO {
  id: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  outcome: AuditOutcome;
  metadata?: Record<string, string | number | boolean | undefined>;
  ip?: string;
  createdAt: string;
}

export interface ClassificationPolicyDTO {
  level: DataClassification;
  label: string;
  description: string;
  defaultProviderMode: ProviderMode;
  allowedProviderModes: ProviderMode[];
  allowRawTransfer: boolean;
}

export interface DashboardStatsDTO {
  projects: number;
  activeProjects: number;
  environments: number;
  environmentsByKind: Partial<Record<EnvironmentKind, number>>;
  users: number;
  pendingInvites: number;
  recentActivity: AuditEventDTO[];
}

export interface HealthDTO {
  status: "ok" | "degraded";
  uptimeSeconds: number;
  mongo: "connected" | "disconnected";
  redis: "connected" | "disconnected";
  version: string;
}

export interface ListResponse<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

// ---------------------------------------------------------------------------
// Phase 6 — Observability, incidents, dependencies and alerts (DTOs)
// ---------------------------------------------------------------------------

export interface MonitoringEventDTO {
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
  occurredAt: string;
}

/** Current per-service health (project/environment scoped). */
export interface ServiceHealthDTO {
  id: string;
  projectId: string;
  environmentId?: string;
  service: string;
  status: HealthStatus;
  availabilityPercent?: number;
  errorRate?: number;
  responseTimeP50Ms?: number;
  lastEventAt: string;
}

export interface LogEntryDTO {
  id: string;
  projectId: string;
  environmentId?: string;
  service: string;
  severity: LogSeverity;
  message: string;
  fields?: Record<string, unknown>;
  requestId?: string;
  correlationId?: string;
  source: string;
  /** True when the server redacted sensitive content from this entry. */
  redacted: boolean;
  timestamp: string;
}

export interface AlertRuleDTO {
  id: string;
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
  createdAt: string;
  updatedAt: string;
}

export interface AlertDTO {
  id: string;
  ruleId: string;
  ruleName: string;
  projectId?: string;
  environmentId?: string;
  severity: AlertSeverity;
  status: AlertStatus;
  /** Stable fingerprint for deduplication (rule + scope + evaluation bucket). */
  dedupKey: string;
  summary: string;
  evaluationCount: number;
  firstFiredAt: string;
  lastFiredAt: string;
  resolvedAt?: string;
  acknowledgedBy?: string;
  acknowledgedAt?: string;
  suppressUntil?: string;
  relatedIncidentId?: string;
}

export interface NotificationDeliveryDTO {
  id: string;
  alertId: string;
  channel: NotificationChannel;
  status: NotificationDeliveryStatus;
  attempts: number;
  lastError?: string;
  nextAttemptAt?: string;
  deliveredAt?: string;
  createdAt: string;
}

export interface IncidentTimelineEventDTO {
  id: string;
  type: IncidentEventType;
  actorEmail: string;
  message: string;
  metadata?: Record<string, string | number | boolean | undefined>;
  createdAt: string;
}

export interface IncidentEvidenceDTO {
  kind: EvidenceKind;
  refId: string;
  summary?: string;
}

export interface IncidentRootCauseDTO {
  id: string;
  title: string;
  description: string;
  /** CONFIRMED vs HYPOTHESIS — consumers must render the difference. */
  type: RootCauseType;
  evidence: IncidentEvidenceDTO[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface IncidentDTO {
  id: string;
  title: string;
  description?: string;
  severity: IncidentSeverity;
  priority: IncidentPriority;
  status: IncidentStatus;
  source: IncidentSource;
  projectId?: string;
  environmentId?: string;
  assigneeId?: string;
  assigneeEmail?: string;
  createdBy: string;
  alertIds: string[];
  timeline: IncidentTimelineEventDTO[];
  rootCauses: IncidentRootCauseDTO[];
  resolvedAt?: string;
  closedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DependencyDTO {
  id: string;
  name: string;
  kind: DependencyKind;
  /** Present only for HTTP-checkable kinds; never stored credentials. */
  url?: string;
  host?: string;
  projectId?: string;
  environmentId?: string;
  integrationId?: string;
  dependsOn: string[];
  status: HealthStatus;
  consecutiveFailures: number;
  lastCheckedAt?: string;
  lastLatencyMs?: number;
  lastError?: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DependencyCheckDTO {
  id: string;
  dependencyId: string;
  status: HealthStatus;
  httpStatus?: number;
  latencyMs?: number;
  error?: string;
  checkedAt: string;
}

export interface WorkflowStageSummaryDTO {
  stageId: string;
  name: string;
  type: string;
  status: string;
  attempts: number;
  error?: string;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
}

/** Read-only workflow (pipeline execution) observability view. */
export interface WorkflowExecutionDTO {
  id: string;
  pipelineId: string;
  pipelineName: string;
  pipelineVersion: number;
  status: string;
  trigger: string;
  commitSha?: string;
  branch?: string;
  environmentId?: string;
  stages: WorkflowStageSummaryDTO[];
  error?: string;
  startedAt?: string;
  endedAt?: string;
  durationMs?: number;
  /** Number of ingested log entries correlated with this execution. */
  logCount: number;
  createdAt: string;
}

/** Honest placeholder until Phase 5 deployment events exist. */
export interface DeploymentStatusDTO {
  available: false;
  reason: string;
}
