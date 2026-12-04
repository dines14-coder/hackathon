import {
  AuditOutcome,
  BusinessCriticality,
  DataClassification,
  EnvironmentKind,
  ProjectStatus,
  ProviderMode,
  Role,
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
