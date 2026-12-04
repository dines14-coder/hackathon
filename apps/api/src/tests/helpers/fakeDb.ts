import { ClassificationRule } from "@premortem/shared";
import {
  AlertRecord,
  AlertRuleRecord,
  AuditRecord,
  Db,
  DependencyCheckRecord,
  DependencyRecord,
  EnvironmentRecord,
  IncidentRecord,
  IntegrationRecord,
  InviteRecord,
  ListResult,
  LogEntryRecord,
  LoginAttemptRecord,
  MembershipRecord,
  MonitoringEventRecord,
  NotificationDeliveryRecord,
  PasswordResetRecord,
  PipelineExecutionRecord,
  PipelineRecord,
  PipelineVersionRecord,
  ProjectMembershipRecord,
  ProjectRecord,
  SecretRecord,
  ServiceSnapshotRecord,
  SessionRecord,
  TenantRecord,
  UserRecord,
  WebhookEventRecord,
} from "../../repos";

let seq = 0;
const nextId = (prefix: string) => `${prefix}_${++seq}`;

/**
 * In-memory implementation of the Db interface used by unit and route tests.
 * Mirrors the semantics of the Mongoose adapter (scoped queries, sorted
 * lists, upserts) without requiring a running MongoDB.
 */
export function createFakeDb(): Db {
  const tenants = new Map<string, TenantRecord>();
  const users = new Map<string, UserRecord>();
  const memberships = new Map<string, MembershipRecord>();
  const projectMemberships = new Map<string, ProjectMembershipRecord>();
  const sessions = new Map<string, SessionRecord>();
  const auditLogs: AuditRecord[] = [];
  const projects = new Map<string, ProjectRecord>();
  const environments = new Map<string, EnvironmentRecord>();
  const classificationPolicies = new Map<string, { id: string; tenantId: string; rules: ClassificationRule[]; updatedBy?: string; updatedAt: Date }>();
  const secrets = new Map<string, SecretRecord>();
  const loginAttempts = new Map<string, LoginAttemptRecord>();
  const passwordResets = new Map<string, PasswordResetRecord>();
  const invites = new Map<string, InviteRecord>();
  const systemState = new Map<
    string,
    { id: string; key: string; value: string; createdAt: Date; updatedAt: Date }
  >();
  const integrations = new Map<string, IntegrationRecord>();
  const pipelines = new Map<string, PipelineRecord>();
  const pipelineVersions = new Map<string, PipelineVersionRecord>();
  const pipelineExecutions = new Map<string, PipelineExecutionRecord>();
  const webhookEvents = new Map<string, WebhookEventRecord>();
  const webhookDeliveryKeys = new Set<string>();
  const monitoringEvents = new Map<string, MonitoringEventRecord>();
  const serviceSnapshots = new Map<string, ServiceSnapshotRecord>();
  const logs = new Map<string, LogEntryRecord>();
  const alertRules = new Map<string, AlertRuleRecord>();
  const alerts = new Map<string, AlertRecord>();
  const notificationDeliveries = new Map<string, NotificationDeliveryRecord>();
  const incidents = new Map<string, IncidentRecord>();
  const dependencies = new Map<string, DependencyRecord>();
  const dependencyChecks = new Map<string, DependencyCheckRecord>();

  const list = <T>(
    items: T[],
    opts: { skip: number; limit: number },
    cmp: (a: T, b: T) => number,
  ): ListResult<T> => {
    const sorted = [...items].sort(cmp);
    return {
      items: sorted.slice(opts.skip, opts.skip + opts.limit),
      total: sorted.length,
    };
  };

  return {
    tenants: {
      findByName: async (name) =>
        [...tenants.values()].find((t) => t.name === name) ?? null,
      findById: async (id) => tenants.get(id) ?? null,
      create: async (data) => {
        const rec: TenantRecord = {
          id: nextId("tenant"),
          name: data.name,
          slug: data.slug,
          status: "ACTIVE",
          createdAt: new Date(),
        };
        tenants.set(rec.id, rec);
        return rec;
      },
      countDocuments: async () => tenants.size,
    },

    users: {
      findByEmail: async (email) =>
        [...users.values()].find((u) => u.email === email.toLowerCase()) ?? null,
      findById: async (id) => users.get(id) ?? null,
      create: async (data) => {
        const rec: UserRecord = {
          id: nextId("user"),
          email: data.email.toLowerCase(),
          passwordHash: data.passwordHash,
          name: data.name,
          status: data.status,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        users.set(rec.id, rec);
        return rec;
      },
      updatePassword: async (id, passwordHash) => {
        const u = users.get(id);
        if (u) {
          u.passwordHash = passwordHash;
          u.passwordChangedAt = new Date();
          u.updatedAt = new Date();
        }
      },
      updateStatus: async (id, status) => {
        const u = users.get(id);
        if (u) {
          u.status = status;
          u.updatedAt = new Date();
        }
      },
      markLogin: async (id) => {
        const u = users.get(id);
        if (u) {
          u.lastLoginAt = new Date();
          u.status = "ACTIVE";
        }
      },
      countDocuments: async () => users.size,
      listByIds: async (ids) =>
        ids.map((id) => users.get(id)).filter((u): u is UserRecord => u !== undefined),
    },

    memberships: {
      findByUserAndTenant: async (userId, tenantId) =>
        [...memberships.values()].find(
          (m) => m.userId === userId && m.tenantId === tenantId,
        ) ?? null,
      create: async (data) => {
        const rec: MembershipRecord = {
          id: nextId("membership"),
          userId: data.userId,
          tenantId: data.tenantId,
          role: data.role,
        };
        memberships.set(rec.id, rec);
        return rec;
      },
      updateRole: async (id, role) => {
        const m = memberships.get(id);
        if (m) m.role = role;
      },
      listByTenant: async (tenantId, opts) => {
        const items = [...memberships.values()].filter(
          (m) => m.tenantId === tenantId,
        );
        return list(items, opts, (a, b) => a.id.localeCompare(b.id));
      },
      listByUser: async (userId) =>
        [...memberships.values()].filter((m) => m.userId === userId),
      countByTenant: async (tenantId) =>
        [...memberships.values()].filter((m) => m.tenantId === tenantId).length,
    },

    projectMemberships: {
      findByUserAndProject: async (userId, projectId) =>
        [...projectMemberships.values()].find(
          (m) => m.userId === userId && m.projectId === projectId,
        ) ?? null,
      create: async (data) => {
        const rec: ProjectMembershipRecord = {
          id: nextId("pmember"),
          userId: data.userId,
          projectId: data.projectId,
          role: data.role,
        };
        projectMemberships.set(rec.id, rec);
        return rec;
      },
      deleteByUserAndProject: async (userId, projectId) => {
        for (const [id, m] of projectMemberships) {
          if (m.userId === userId && m.projectId === projectId) {
            projectMemberships.delete(id);
          }
        }
      },
    },

    sessions: {
      findById: async (id) => sessions.get(id) ?? null,
      findByTokenHash: async (tokenHash) =>
        [...sessions.values()].find((s) => s.tokenHash === tokenHash) ?? null,
      create: async (data) => {
        const rec: SessionRecord = {
          id: nextId("session"),
          userId: data.userId,
          tenantId: data.tenantId,
          tokenHash: data.tokenHash,
          familyId: data.familyId,
          csrfHash: data.csrfHash,
          expiresAt: data.expiresAt,
          ip: data.ip,
          userAgent: data.userAgent,
          createdAt: new Date(),
        };
        sessions.set(rec.id, rec);
        return rec;
      },
      markReplaced: async (id, replacedById) => {
        const s = sessions.get(id);
        if (s) s.replacedById = replacedById;
      },
      revoke: async (id) => {
        const s = sessions.get(id);
        if (s) s.revokedAt = new Date();
      },
      revokeFamily: async (familyId, exceptId) => {
        for (const s of sessions.values()) {
          if (s.familyId === familyId && s.id !== exceptId) s.revokedAt = new Date();
        }
      },
      revokeAllForUser: async (userId, exceptId) => {
        for (const s of sessions.values()) {
          if (s.userId === userId && s.id !== exceptId) s.revokedAt = new Date();
        }
      },
      deleteExpired: async () => {
        const now = Date.now();
        let n = 0;
        for (const [id, s] of sessions) {
          if (s.expiresAt.getTime() < now) {
            sessions.delete(id);
            n++;
          }
        }
        return n;
      },
    },

    auditLogs: {
      create: async (data) => {
        const rec: AuditRecord = {
          id: nextId("audit"),
          tenantId: data.tenantId,
          actorId: data.actorId,
          actorEmail: data.actorEmail,
          action: data.action,
          resourceType: data.resourceType,
          resourceId: data.resourceId,
          outcome: data.outcome,
          metadata: data.metadata,
          ip: data.ip,
          userAgent: data.userAgent,
          createdAt: new Date(),
        };
        auditLogs.push(rec);
        return rec;
      },
      list: async (tenantId, opts, filters) => {
        let items = auditLogs.filter((a) => a.tenantId === tenantId);
        if (filters.action) items = items.filter((a) => a.action === filters.action);
        if (filters.resourceType)
          items = items.filter((a) => a.resourceType === filters.resourceType);
        if (filters.outcome) items = items.filter((a) => a.outcome === filters.outcome);
        if (filters.actorEmail)
          items = items.filter((a) => a.actorEmail === filters.actorEmail);
        if (filters.from)
          items = items.filter((a) => a.createdAt.getTime() >= filters.from!.getTime());
        if (filters.to)
          items = items.filter((a) => a.createdAt.getTime() <= filters.to!.getTime());
        return list(items, opts, (a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      },
    },

    projects: {
      findById: async (id) => projects.get(id) ?? null,
      findByTenantAndId: async (tenantId, id) => {
        const p = projects.get(id);
        return p && p.tenantId === tenantId ? p : null;
      },
      findByTenantAndCode: async (tenantId, code) =>
        [...projects.values()].find(
          (p) => p.tenantId === tenantId && p.code === code.toUpperCase(),
        ) ?? null,
      create: async (data) => {
        const rec: ProjectRecord = {
          id: nextId("project"),
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        projects.set(rec.id, rec);
        return rec;
      },
      update: async (id, data) => {
        const p = projects.get(id);
        if (p) {
          Object.assign(p, data, { updatedAt: new Date() });
        }
      },
      removeById: async (id) => {
        projects.delete(id);
      },
      list: async (tenantId, opts, filters) => {
        let items = [...projects.values()].filter((p) => p.tenantId === tenantId);
        if (filters.status) items = items.filter((p) => p.status === filters.status);
        if (filters.q) {
          const q = filters.q.toLowerCase();
          items = items.filter(
            (p) =>
              p.name.toLowerCase().includes(q) || p.code.toLowerCase().includes(q),
          );
        }
        return list(items, opts, (a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      },
      countByTenant: async (tenantId, status) => {
        let items = [...projects.values()].filter((p) => p.tenantId === tenantId);
        if (status) items = items.filter((p) => p.status === status);
        return items.length;
      },
    },

    environments: {
      findByTenantAndId: async (tenantId, id) => {
        const e = environments.get(id);
        return e && e.tenantId === tenantId ? e : null;
      },
      create: async (data) => {
        const rec: EnvironmentRecord = {
          id: nextId("env"),
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        environments.set(rec.id, rec);
        return rec;
      },
      update: async (id, data) => {
        const e = environments.get(id);
        if (e) Object.assign(e, data, { updatedAt: new Date() });
      },
      remove: async (id) => {
        environments.delete(id);
      },
      list: async (tenantId, opts, filters) => {
        let items = [...environments.values()].filter((e) => e.tenantId === tenantId);
        if (filters.projectId) items = items.filter((e) => e.projectId === filters.projectId);
        if (filters.kind) items = items.filter((e) => e.kind === filters.kind);
        return list(items, opts, (a, b) => a.name.localeCompare(b.name));
      },
      countByProject: async (projectId) =>
        [...environments.values()].filter((e) => e.projectId === projectId).length,
      countByTenant: async (tenantId) =>
        [...environments.values()].filter((e) => e.tenantId === tenantId).length,
      countByKind: async (tenantId) => {
        const out: Record<string, number> = {};
        for (const e of environments.values()) {
          if (e.tenantId !== tenantId) continue;
          out[e.kind] = (out[e.kind] ?? 0) + 1;
        }
        return out;
      },
    },

    classificationPolicies: {
      findByTenant: async (tenantId) => {
        const rec = classificationPolicies.get(tenantId);
        return rec ?? null;
      },
      upsert: async (tenantId, rules, updatedBy) => {
        const existing = classificationPolicies.get(tenantId);
        const rec = {
          id: existing?.id ?? nextId("classpolicy"),
          tenantId,
          rules,
          updatedBy,
          updatedAt: new Date(),
        };
        classificationPolicies.set(tenantId, rec);
        return rec;
      },
    },

    secrets: {
      findOne: async (tenantId, scope, key) =>
        [...secrets.values()].find(
          (s) => s.tenantId === tenantId && s.scope === scope && s.key === key,
        ) ?? null,
      upsert: async (tenantId, scope, key, data) => {
        const existing = [...secrets.values()].find(
          (s) => s.tenantId === tenantId && s.scope === scope && s.key === key,
        );
        const rec: SecretRecord = {
          id: existing?.id ?? nextId("secret"),
          tenantId,
          scope,
          key,
          ciphertext: data.ciphertext,
          iv: data.iv,
          authTag: data.authTag,
          version: data.version,
          createdAt: existing?.createdAt ?? new Date(),
          updatedAt: new Date(),
        };
        secrets.set(rec.id, rec);
        return rec;
      },
      remove: async (tenantId, scope, key) => {
        for (const [id, s] of secrets) {
          if (s.tenantId === tenantId && s.scope === scope && s.key === key) {
            secrets.delete(id);
          }
        }
      },
      list: async (tenantId, scope) =>
        [...secrets.values()].filter(
          (s) => s.tenantId === tenantId && s.scope === scope,
        ),
    },

    loginAttempts: {
      findByEmail: async (emailLower) => loginAttempts.get(emailLower) ?? null,
      recordFailure: async (emailLower, failures, lockedUntil) => {
        const rec: LoginAttemptRecord = {
          id: loginAttempts.get(emailLower)?.id ?? nextId("attempt"),
          emailLower,
          failures,
          lockedUntil,
          updatedAt: new Date(),
        };
        loginAttempts.set(emailLower, rec);
        return rec;
      },
      reset: async (emailLower) => {
        loginAttempts.delete(emailLower);
      },
    },

    passwordResets: {
      findByTokenHash: async (tokenHash) =>
        [...passwordResets.values()].find((r) => r.tokenHash === tokenHash) ?? null,
      create: async (data) => {
        const rec: PasswordResetRecord = {
          id: nextId("pwreset"),
          userId: data.userId,
          tokenHash: data.tokenHash,
          expiresAt: data.expiresAt,
          createdAt: new Date(),
        };
        passwordResets.set(rec.id, rec);
        return rec;
      },
      markUsed: async (id) => {
        const r = passwordResets.get(id);
        if (r) r.usedAt = new Date();
      },
      invalidateForUser: async (userId) => {
        for (const r of passwordResets.values()) {
          if (r.userId === userId && !r.usedAt) r.usedAt = new Date();
        }
      },
    },

    invites: {
      findByTokenHash: async (tokenHash) =>
        [...invites.values()].find((i) => i.tokenHash === tokenHash) ?? null,
      create: async (data) => {
        const rec: InviteRecord = {
          id: nextId("invite"),
          tenantId: data.tenantId,
          email: data.email,
          role: data.role,
          tokenHash: data.tokenHash,
          expiresAt: data.expiresAt,
          invitedById: data.invitedById,
          createdAt: new Date(),
        };
        invites.set(rec.id, rec);
        return rec;
      },
      markAccepted: async (id) => {
        const i = invites.get(id);
        if (i) i.acceptedAt = new Date();
      },
      listByTenant: async (tenantId, opts) =>
        list(
          [...invites.values()].filter((i) => i.tenantId === tenantId),
          opts,
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
        ),
      countPendingByTenant: async (tenantId) =>
        [...invites.values()].filter(
          (i) => i.tenantId === tenantId && !i.acceptedAt,
        ).length,
    },

    systemState: {
      claim: async (key, value) => {
        if (systemState.has(key)) return false;
        systemState.set(key, {
          id: nextId("state"),
          key,
          value,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        return true;
      },
      get: async (key) => systemState.get(key)?.value ?? null,
      release: async (key) => {
        systemState.delete(key);
      },
    },

    integrations: {
      findById: async (id) => integrations.get(id) ?? null,
      findByTenantAndId: async (tenantId, id) => {
        const rec = integrations.get(id);
        return rec && rec.tenantId === tenantId ? rec : null;
      },
      findByTenantAndConnector: async (tenantId, connectorId) =>
        [...integrations.values()].filter(
          (i) => i.tenantId === tenantId && i.connectorId === connectorId,
        ),
      create: async (data) => {
        const rec: IntegrationRecord = {
          id: nextId("integration"),
          tenantId: data.tenantId,
          connectorId: data.connectorId,
          name: data.name,
          category: data.category,
          config: data.config,
          credentialKeys: data.credentialKeys,
          capabilities: data.capabilities,
          status: data.status,
          enabled: data.enabled,
          lastTest: data.lastTest,
          lastError: data.lastError,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        integrations.set(rec.id, rec);
        return rec;
      },
      update: async (id, data) => {
        const rec = integrations.get(id);
        if (rec) {
          Object.assign(rec, data, { updatedAt: new Date() });
        }
      },
      remove: async (id) => {
        integrations.delete(id);
      },
      list: async (tenantId, opts, filters) => {
        const filtered = [...integrations.values()].filter(
          (i) =>
            i.tenantId === tenantId &&
            (!filters.category || i.category === filters.category) &&
            (!filters.status || i.status === filters.status) &&
            (!filters.q ||
              i.name.toLowerCase().includes(filters.q.toLowerCase()) ||
              i.connectorId.toLowerCase().includes(filters.q.toLowerCase())),
        );
        return list(filtered, opts, (a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      },
      listByCategory: async (tenantId, category) =>
        [...integrations.values()].filter(
          (i) => i.tenantId === tenantId && i.category === category,
        ),
      countByTenant: async (tenantId) =>
        [...integrations.values()].filter((i) => i.tenantId === tenantId).length,
    },

    pipelines: {
      findById: async (id) => pipelines.get(id) ?? null,
      findByTenantAndId: async (tenantId, id) => {
        const rec = pipelines.get(id);
        return rec && rec.tenantId === tenantId ? rec : null;
      },
      create: async (data) => {
        const rec: PipelineRecord = {
          id: nextId("pipeline"),
          tenantId: data.tenantId,
          name: data.name,
          description: data.description,
          projectId: data.projectId,
          environmentId: data.environmentId,
          status: data.status,
          version: data.version,
          definition: data.definition,
          triggers: data.triggers,
          createdBy: data.createdBy,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        pipelines.set(rec.id, rec);
        return rec;
      },
      update: async (id, data) => {
        const rec = pipelines.get(id);
        if (rec) {
          Object.assign(rec, data, { updatedAt: new Date() });
        }
      },
      remove: async (id) => {
        pipelines.delete(id);
      },
      list: async (tenantId, opts, filters) => {
        const filtered = [...pipelines.values()].filter(
          (p) =>
            p.tenantId === tenantId &&
            (!filters.status || p.status === filters.status) &&
            (!filters.projectId || p.projectId === filters.projectId) &&
            (!filters.q || p.name.toLowerCase().includes(filters.q.toLowerCase())),
        );
        return list(filtered, opts, (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
      },
      countByTenant: async (tenantId) =>
        [...pipelines.values()].filter((p) => p.tenantId === tenantId).length,
    },

    pipelineVersions: {
      create: async (data) => {
        const rec: PipelineVersionRecord = {
          id: nextId("pipelineversion"),
          tenantId: data.tenantId,
          pipelineId: data.pipelineId,
          version: data.version,
          definition: data.definition,
          publishedBy: data.publishedBy,
          createdAt: new Date(),
        };
        pipelineVersions.set(rec.id, rec);
        return rec;
      },
      findByPipelineAndVersion: async (pipelineId, version) =>
        [...pipelineVersions.values()].find(
          (v) => v.pipelineId === pipelineId && v.version === version,
        ) ?? null,
      listByPipeline: async (pipelineId, opts) =>
        list(
          [...pipelineVersions.values()].filter((v) => v.pipelineId === pipelineId),
          opts,
          (a, b) => b.version - a.version,
        ),
    },

    pipelineExecutions: {
      findById: async (id) => pipelineExecutions.get(id) ?? null,
      findByTenantAndId: async (tenantId, id) => {
        const rec = pipelineExecutions.get(id);
        return rec && rec.tenantId === tenantId ? rec : null;
      },
      create: async (data) => {
        const rec: PipelineExecutionRecord = {
          id: nextId("execution"),
          tenantId: data.tenantId,
          pipelineId: data.pipelineId,
          pipelineVersion: data.pipelineVersion,
          status: data.status,
          trigger: data.trigger,
          commitSha: data.commitSha,
          branch: data.branch,
          environmentId: data.environmentId,
          externalRef: data.externalRef,
          stageStatuses: data.stageStatuses,
          stageDetails: data.stageDetails,
          error: data.error,
          startedAt: data.startedAt,
          endedAt: data.endedAt,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        pipelineExecutions.set(rec.id, rec);
        return rec;
      },
      update: async (id, data) => {
        const rec = pipelineExecutions.get(id);
        if (rec) {
          Object.assign(rec, data, { updatedAt: new Date() });
        }
      },
      listByPipeline: async (pipelineId, opts) =>
        list(
          [...pipelineExecutions.values()].filter((e) => e.pipelineId === pipelineId),
          opts,
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
        ),
      listByTenant: async (tenantId, opts, filters) => {
        const filtered = [...pipelineExecutions.values()].filter(
          (e) =>
            e.tenantId === tenantId &&
            (!filters.pipelineId || e.pipelineId === filters.pipelineId) &&
            (!filters.status || e.status === filters.status),
        );
        return list(filtered, opts, (a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      },
      countByTenant: async (tenantId) =>
        [...pipelineExecutions.values()].filter((e) => e.tenantId === tenantId).length,
    },

    webhookEvents: {
      create: async (data) => {
        const dedupeKey = `${data.integrationId}:${data.deliveryId ?? "none"}`;
        if (data.deliveryId && webhookDeliveryKeys.has(dedupeKey)) {
          const existing = [...webhookEvents.values()].find(
            (e) => e.integrationId === data.integrationId && e.deliveryId === data.deliveryId,
          )!;
          return { record: existing, created: false };
        }
        const rec: WebhookEventRecord = {
          id: nextId("webhook"),
          tenantId: data.tenantId,
          integrationId: data.integrationId,
          eventType: data.eventType,
          deliveryId: data.deliveryId,
          status: data.status,
          summary: data.summary,
          metadata: data.metadata,
          createdAt: new Date(),
          processedAt: data.processedAt,
        };
        webhookEvents.set(rec.id, rec);
        if (data.deliveryId) webhookDeliveryKeys.add(dedupeKey);
        return { record: rec, created: true };
      },
      findById: async (id) => webhookEvents.get(id) ?? null,
      markStatus: async (id, status) => {
        const rec = webhookEvents.get(id);
        if (rec) {
          rec.status = status;
        }
      },
      markProcessed: async (id) => {
        const rec = webhookEvents.get(id);
        if (rec) {
          rec.status = "PROCESSED";
          rec.processedAt = new Date();
        }
      },
      listByIntegration: async (integrationId, opts) =>
        list(
          [...webhookEvents.values()].filter((e) => e.integrationId === integrationId),
          opts,
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
        ),
      countByIntegration: async (integrationId) =>
        [...webhookEvents.values()].filter((e) => e.integrationId === integrationId).length,
    },

    monitoringEvents: {
      insertMany: async (data) => {
        const recs = data.map((d) => {
          const rec: MonitoringEventRecord = {
            ...d,
            id: nextId("metric"),
            createdAt: new Date(),
          };
          monitoringEvents.set(rec.id, rec);
          return rec;
        });
        return recs;
      },
      list: async (tenantId, opts, filters) => {
        const filtered = [...monitoringEvents.values()].filter(
          (e) =>
            e.tenantId === tenantId &&
            (!filters.projectId || e.projectId === filters.projectId) &&
            (!filters.environmentId || e.environmentId === filters.environmentId) &&
            (!filters.service || e.service === filters.service) &&
            (!filters.metric || e.metric === filters.metric) &&
            (!filters.from || e.occurredAt.getTime() >= filters.from.getTime()) &&
            (!filters.to || e.occurredAt.getTime() <= filters.to.getTime()),
        );
        return list(filtered, opts, (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
      },
      aggregateWindow: async (tenantId, filters) => {
        const values = [...monitoringEvents.values()]
          .filter(
            (e) =>
              e.tenantId === tenantId &&
              (!filters.projectId || e.projectId === filters.projectId) &&
              (!filters.environmentId || e.environmentId === filters.environmentId) &&
              (!filters.service || e.service === filters.service) &&
              (!filters.metric || e.metric === filters.metric) &&
              e.occurredAt.getTime() >= filters.from.getTime() &&
              e.occurredAt.getTime() <= filters.to.getTime(),
          )
          .map((e) => e.value);
        return {
          count: values.length,
          sum: values.reduce((a, b) => a + b, 0),
          min: values.length ? Math.min(...values) : 0,
          max: values.length ? Math.max(...values) : 0,
        };
      },
      deleteOlderThan: async (before) => {
        let n = 0;
        for (const [id, e] of monitoringEvents) {
          if ((e.expiresAt ?? e.occurredAt).getTime() < before.getTime()) {
            monitoringEvents.delete(id);
            n++;
          }
        }
        return n;
      },
    },

    serviceSnapshots: {
      findByScope: async (tenantId, scope) =>
        serviceSnapshots.get(
          `${tenantId}|${scope.projectId}|${scope.environmentId ?? ""}|${scope.service}`,
        ) ?? null,
      upsert: async (data) => {
        const key = `${data.tenantId}|${data.projectId}|${data.environmentId ?? ""}|${data.service}`;
        const existing = serviceSnapshots.get(key);
        const rec: ServiceSnapshotRecord = {
          id: existing?.id ?? nextId("snapshot"),
          ...data,
          updatedAt: data.updatedAt ?? new Date(),
        };
        serviceSnapshots.set(key, rec);
        return rec;
      },
      list: async (tenantId, filters) =>
        [...serviceSnapshots.values()].filter(
          (s) =>
            s.tenantId === tenantId &&
            (!filters.projectId || s.projectId === filters.projectId) &&
            (!filters.environmentId || s.environmentId === filters.environmentId) &&
            (!filters.service || s.service === filters.service) &&
            (!filters.status || s.status === filters.status),
        ),
      countByTenant: async (tenantId) =>
        [...serviceSnapshots.values()].filter((s) => s.tenantId === tenantId).length,
    },

    logs: {
      insertMany: async (data) => {
        const recs = data.map((d) => {
          const rec: LogEntryRecord = {
            ...d,
            id: nextId("log"),
            createdAt: new Date(),
          };
          logs.set(rec.id, rec);
          return rec;
        });
        return recs;
      },
      search: async (tenantId, opts, filters) => {
        const filtered = [...logs.values()].filter(
          (e) =>
            e.tenantId === tenantId &&
            (!filters.projectId || e.projectId === filters.projectId) &&
            (!filters.environmentId || e.environmentId === filters.environmentId) &&
            (!filters.service || e.service === filters.service) &&
            (!filters.severity || e.severity === filters.severity) &&
            (!filters.from || e.timestamp.getTime() >= filters.from.getTime()) &&
            (!filters.to || e.timestamp.getTime() <= filters.to.getTime()) &&
            (!filters.requestId || e.requestId === filters.requestId) &&
            (!filters.correlationId || e.correlationId === filters.correlationId) &&
            (!filters.q || e.message.toLowerCase().includes(filters.q.toLowerCase())),
        );
        return list(filtered, opts, (a, b) => b.timestamp.getTime() - a.timestamp.getTime());
      },
      findById: async (id) => logs.get(id) ?? null,
      findByTenantAndId: async (tenantId, id) => {
        const rec = logs.get(id);
        return rec && rec.tenantId === tenantId ? rec : null;
      },
      listByRequestId: async (tenantId, requestId) =>
        [...logs.values()]
          .filter((e) => e.tenantId === tenantId && e.requestId === requestId)
          .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime()),
      countByTenant: async (tenantId) =>
        [...logs.values()].filter((e) => e.tenantId === tenantId).length,
      deleteOlderThan: async (before) => {
        let n = 0;
        for (const [id, e] of logs) {
          if ((e.expiresAt ?? e.timestamp).getTime() < before.getTime()) {
            logs.delete(id);
            n++;
          }
        }
        return n;
      },
    },

    alertRules: {
      findByTenantAndId: async (tenantId, id) => {
        const rec = alertRules.get(id);
        return rec && rec.tenantId === tenantId ? rec : null;
      },
      create: async (data) => {
        const rec: AlertRuleRecord = {
          ...data,
          id: nextId("alertrule"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        alertRules.set(rec.id, rec);
        return rec;
      },
      update: async (id, data) => {
        const rec = alertRules.get(id);
        if (rec) Object.assign(rec, data, { updatedAt: new Date() });
      },
      remove: async (id) => {
        alertRules.delete(id);
      },
      list: async (tenantId, opts, filters) => {
        const filtered = [...alertRules.values()].filter(
          (r) =>
            r.tenantId === tenantId &&
            (!filters.projectId || r.projectId === filters.projectId) &&
            (filters.enabled === undefined || r.enabled === filters.enabled),
        );
        return list(filtered, opts, (a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      },
      listEnabledByTenant: async (tenantId) =>
        [...alertRules.values()].filter((r) => r.tenantId === tenantId && r.enabled),
      listEnabledTenants: async () =>
        [...new Set(
          [...alertRules.values()].filter((r) => r.enabled).map((r) => r.tenantId),
        )],
      countByTenant: async (tenantId) =>
        [...alertRules.values()].filter((r) => r.tenantId === tenantId).length,
    },

    alerts: {
      findByTenantAndId: async (tenantId, id) => {
        const rec = alerts.get(id);
        return rec && rec.tenantId === tenantId ? rec : null;
      },
      upsertByDedupKey: async (data) => {
        const existing = [...alerts.values()].find((a) => a.dedupKey === data.dedupKey);
        if (existing) {
          existing.severity = data.severity;
          existing.summary = data.summary;
          existing.lastFiredAt = data.lastFiredAt;
          if (data.suppressUntil !== undefined) existing.suppressUntil = data.suppressUntil;
          existing.evaluationCount += 1;
          existing.updatedAt = new Date();
          return { record: existing, created: false };
        }
        const rec: AlertRecord = {
          ...data,
          id: nextId("alert"),
          evaluationCount: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        alerts.set(rec.id, rec);
        return { record: rec, created: true };
      },
      update: async (id, data) => {
        const rec = alerts.get(id);
        if (rec) Object.assign(rec, data, { updatedAt: new Date() });
      },
      list: async (tenantId, opts, filters) => {
        const filtered = [...alerts.values()].filter(
          (a) =>
            a.tenantId === tenantId &&
            (!filters.projectId || a.projectId === filters.projectId) &&
            (!filters.ruleId || a.ruleId === filters.ruleId) &&
            (!filters.statuses || filters.statuses.length === 0 || filters.statuses.includes(a.status)) &&
            (!filters.severity || a.severity === filters.severity),
        );
        return list(filtered, opts, (a, b) => b.lastFiredAt.getTime() - a.lastFiredAt.getTime());
      },
      countActiveByTenant: async (tenantId) =>
        [...alerts.values()].filter(
          (a) => a.tenantId === tenantId && a.status === "FIRING",
        ).length,
    },

    notificationDeliveries: {
      create: async (data) => {
        const rec: NotificationDeliveryRecord = {
          ...data,
          id: nextId("delivery"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        notificationDeliveries.set(rec.id, rec);
        return rec;
      },
      findByTenantAndId: async (tenantId, id) => {
        const rec = notificationDeliveries.get(id);
        return rec && rec.tenantId === tenantId ? rec : null;
      },
      update: async (id, data) => {
        const rec = notificationDeliveries.get(id);
        if (rec) Object.assign(rec, data, { updatedAt: new Date() });
      },
      listByAlert: async (alertId) =>
        [...notificationDeliveries.values()]
          .filter((d) => d.alertId === alertId)
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
      listPendingBefore: async (now) =>
        [...notificationDeliveries.values()].filter(
          (d) =>
            (d.status === "PENDING" || d.status === "RETRYING") &&
            (d.nextAttemptAt === undefined || d.nextAttemptAt.getTime() <= now.getTime()),
        ),
    },

    incidents: {
      findByTenantAndId: async (tenantId, id) => {
        const rec = incidents.get(id);
        return rec && rec.tenantId === tenantId ? rec : null;
      },
      create: async (data) => {
        const rec: IncidentRecord = {
          ...data,
          id: nextId("incident"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        incidents.set(rec.id, rec);
        return rec;
      },
      update: async (id, data) => {
        const rec = incidents.get(id);
        if (rec) Object.assign(rec, data, { updatedAt: new Date() });
      },
      pushTimeline: async (id, event) => {
        const rec = incidents.get(id);
        if (rec) rec.timeline = [...rec.timeline, event].slice(-500);
      },
      list: async (tenantId, opts, filters) => {
        const filtered = [...incidents.values()].filter(
          (i) =>
            i.tenantId === tenantId &&
            (!filters.projectId || i.projectId === filters.projectId) &&
            (!filters.status || i.status === filters.status) &&
            (!filters.severity || i.severity === filters.severity) &&
            (!filters.source || i.source === filters.source) &&
            (!filters.q || i.title.toLowerCase().includes(filters.q.toLowerCase())),
        );
        return list(filtered, opts, (a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      },
      countActiveByTenant: async (tenantId) =>
        [...incidents.values()].filter(
          (i) => i.tenantId === tenantId && i.status !== "RESOLVED" && i.status !== "CLOSED",
        ).length,
    },

    dependencies: {
      findByTenantAndId: async (tenantId, id) => {
        const rec = dependencies.get(id);
        return rec && rec.tenantId === tenantId ? rec : null;
      },
      create: async (data) => {
        const rec: DependencyRecord = {
          ...data,
          id: nextId("dependency"),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        dependencies.set(rec.id, rec);
        return rec;
      },
      update: async (id, data) => {
        const rec = dependencies.get(id);
        if (rec) Object.assign(rec, data, { updatedAt: new Date() });
      },
      remove: async (id) => {
        dependencies.delete(id);
      },
      list: async (tenantId, opts, filters) => {
        const filtered = [...dependencies.values()].filter(
          (d) =>
            d.tenantId === tenantId &&
            (!filters.projectId || d.projectId === filters.projectId) &&
            (!filters.kind || d.kind === filters.kind) &&
            (!filters.status || d.status === filters.status),
        );
        return list(filtered, opts, (a, b) => a.name.localeCompare(b.name));
      },
      listEnabledByTenant: async (tenantId) =>
        [...dependencies.values()].filter((d) => d.tenantId === tenantId && d.enabled),
      listEnabledTenants: async () =>
        [...new Set(
          [...dependencies.values()].filter((d) => d.enabled).map((d) => d.tenantId),
        )],
      countByTenant: async (tenantId) =>
        [...dependencies.values()].filter((d) => d.tenantId === tenantId).length,
    },

    dependencyChecks: {
      create: async (data) => {
        const rec: DependencyCheckRecord = { ...data, id: nextId("depcheck") };
        dependencyChecks.set(rec.id, rec);
        return rec;
      },
      listByDependency: async (dependencyId, limit) =>
        [...dependencyChecks.values()]
          .filter((c) => c.dependencyId === dependencyId)
          .sort((a, b) => b.checkedAt.getTime() - a.checkedAt.getTime())
          .slice(0, limit),
      deleteOlderThan: async (before) => {
        let n = 0;
        for (const [id, c] of dependencyChecks) {
          if ((c.expiresAt ?? c.checkedAt).getTime() < before.getTime()) {
            dependencyChecks.delete(id);
            n++;
          }
        }
        return n;
      },
    },
  };
}
