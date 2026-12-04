import mongoose from "mongoose";
import {
  AuditRecord,
  ClassificationPolicyRecord,
  Db,
  EnvironmentRecord,
  IntegrationRecord,
  InviteRecord,
  ListResult,
  LoginAttemptRecord,
  MembershipRecord,
  PasswordResetRecord,
  PipelineExecutionRecord,
  PipelineRecord,
  PipelineVersionRecord,
  ProjectMembershipRecord,
  ProjectRecord,
  SecretRecord,
  SessionRecord,
  TenantRecord,
  UserRecord,
  WebhookEventRecord,
} from "../repos";
import {
  AuditModel,
  ClassificationPolicyModel,
  EnvironmentModel,
  IntegrationModel,
  InviteModel,
  LoginAttemptModel,
  MembershipModel,
  PasswordResetModel,
  PipelineExecutionModel,
  PipelineModel,
  PipelineVersionModel,
  ProjectMembershipModel,
  ProjectModel,
  SecretModel,
  SessionModel,
  SystemStateModel,
  TenantModel,
  UserModel,
  WebhookEventModel,
} from "./models";

type Doc = { _id: unknown; toObject: () => Record<string, unknown> };

function rid(doc: Doc): string {
  return String(doc._id);
}

function strip<T extends Doc>(doc: T): Omit<ReturnType<T["toObject"]>, never> {
  return doc.toObject() as never;
}

const validId = (id: string) => mongoose.isValidObjectId(id);

function toTenant(doc: Doc): TenantRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    name: o.name as string,
    slug: o.slug as string,
    status: o.status as TenantRecord["status"],
    createdAt: o.createdAt as Date,
  };
}

function toUser(doc: Doc): UserRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    email: o.email as string,
    passwordHash: o.passwordHash as string,
    name: o.name as string,
    status: o.status as UserRecord["status"],
    lastLoginAt: o.lastLoginAt as Date | undefined,
    passwordChangedAt: o.passwordChangedAt as Date | undefined,
    createdAt: o.createdAt as Date,
    updatedAt: o.updatedAt as Date,
  };
}

function toMembership(doc: Doc): MembershipRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    userId: String(o.userId),
    tenantId: String(o.tenantId),
    role: o.role as MembershipRecord["role"],
  };
}

function toProjectMembership(doc: Doc): ProjectMembershipRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    userId: String(o.userId),
    projectId: String(o.projectId),
    role: o.role as ProjectMembershipRecord["role"],
  };
}

function toSession(doc: Doc): SessionRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    userId: String(o.userId),
    tenantId: String(o.tenantId),
    tokenHash: o.tokenHash as string,
    familyId: o.familyId as string,
    csrfHash: o.csrfHash as string,
    expiresAt: o.expiresAt as Date,
    replacedById: o.replacedById ? String(o.replacedById) : undefined,
    revokedAt: o.revokedAt as Date | undefined,
    ip: o.ip as string | undefined,
    userAgent: o.userAgent as string | undefined,
    createdAt: o.createdAt as Date,
  };
}

function toAudit(doc: Doc): AuditRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    actorId: o.actorId ? String(o.actorId) : undefined,
    actorEmail: o.actorEmail as string,
    action: o.action as string,
    resourceType: o.resourceType as string,
    resourceId: o.resourceId as string | undefined,
    outcome: o.outcome as AuditRecord["outcome"],
    metadata: o.metadata as AuditRecord["metadata"],
    ip: o.ip as string | undefined,
    userAgent: o.userAgent as string | undefined,
    createdAt: o.createdAt as Date,
  };
}

function toProject(doc: Doc): ProjectRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    code: o.code as string,
    name: o.name as string,
    description: o.description as string | undefined,
    appType: o.appType as string | undefined,
    department: o.department as string | undefined,
    techStack: (o.techStack as string[]) ?? [],
    repositoryUrl: o.repositoryUrl as string | undefined,
    ownerId: o.ownerId ? String(o.ownerId) : undefined,
    technicalOwnerId: o.technicalOwnerId ? String(o.technicalOwnerId) : undefined,
    criticality: o.criticality as ProjectRecord["criticality"],
    status: o.status as ProjectRecord["status"],
    createdAt: o.createdAt as Date,
    updatedAt: o.updatedAt as Date,
  };
}

function toEnvironment(doc: Doc): EnvironmentRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    projectId: String(o.projectId),
    name: o.name as string,
    kind: o.kind as EnvironmentRecord["kind"],
    isProduction: Boolean(o.isProduction),
    baseUrl: o.baseUrl as string | undefined,
    description: o.description as string | undefined,
    requireRole: o.requireRole as EnvironmentRecord["requireRole"],
    createdAt: o.createdAt as Date,
    updatedAt: o.updatedAt as Date,
  };
}

function toClassification(doc: Doc): ClassificationPolicyRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    rules: (o.rules as ClassificationPolicyRecord["rules"]) ?? [],
    updatedBy: o.updatedBy ? String(o.updatedBy) : undefined,
    updatedAt: o.updatedAt as Date,
  };
}

function toSecret(doc: Doc): SecretRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    scope: o.scope as string,
    key: o.key as string,
    ciphertext: o.ciphertext as string,
    iv: o.iv as string,
    authTag: o.authTag as string,
    version: o.version as number,
    createdAt: o.createdAt as Date,
    updatedAt: o.updatedAt as Date,
  };
}

function toLoginAttempt(doc: Doc): LoginAttemptRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    emailLower: o.emailLower as string,
    failures: o.failures as number,
    lockedUntil: o.lockedUntil as Date | undefined,
    updatedAt: o.updatedAt as Date,
  };
}

function toPasswordReset(doc: Doc): PasswordResetRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    userId: String(o.userId),
    tokenHash: o.tokenHash as string,
    expiresAt: o.expiresAt as Date,
    usedAt: o.usedAt as Date | undefined,
    createdAt: o.createdAt as Date,
  };
}

function toInvite(doc: Doc): InviteRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    email: o.email as string,
    role: o.role as InviteRecord["role"],
    tokenHash: o.tokenHash as string,
    expiresAt: o.expiresAt as Date,
    acceptedAt: o.acceptedAt as Date | undefined,
    invitedById: String(o.invitedById),
    createdAt: o.createdAt as Date,
  };
}

/** Builds the production Db backed by Mongoose. */
// ---------------------------------------------------------------------------
// Phase 2 record mappers
// ---------------------------------------------------------------------------

function toIntegration(doc: Doc): IntegrationRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    connectorId: o.connectorId as string,
    name: o.name as string,
    category: o.category as IntegrationRecord["category"],
    config: (o.config ?? {}) as Record<string, string>,
    credentialKeys: (o.credentialKeys ?? []) as string[],
    capabilities: (o.capabilities ?? []) as IntegrationRecord["capabilities"],
    status: o.status as IntegrationRecord["status"],
    enabled: o.enabled as boolean,
    lastTest: (o.lastTest ?? null) as IntegrationRecord["lastTest"],
    lastError: (o.lastError ?? null) as string | null,
    createdAt: o.createdAt as Date,
    updatedAt: o.updatedAt as Date,
  };
}

function toPipeline(doc: Doc): PipelineRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    name: o.name as string,
    description: o.description as string | undefined,
    projectId: o.projectId ? String(o.projectId) : undefined,
    environmentId: o.environmentId as string | undefined,
    status: o.status as PipelineRecord["status"],
    version: (o.version ?? 0) as number,
    definition: (o.definition ?? { stages: [], connections: [] }) as PipelineRecord["definition"],
    triggers: (o.triggers ?? []) as PipelineRecord["triggers"],
    createdBy: String(o.createdBy),
    createdAt: o.createdAt as Date,
    updatedAt: o.updatedAt as Date,
  };
}

function toPipelineVersion(doc: Doc): PipelineVersionRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    pipelineId: String(o.pipelineId),
    version: o.version as number,
    definition: (o.definition ?? { stages: [], connections: [] }) as PipelineVersionRecord["definition"],
    publishedBy: String(o.publishedBy),
    createdAt: o.createdAt as Date,
  };
}

function toPipelineExecution(doc: Doc): PipelineExecutionRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    pipelineId: String(o.pipelineId),
    pipelineVersion: (o.pipelineVersion ?? 0) as number,
    status: o.status as PipelineExecutionRecord["status"],
    trigger: o.trigger as PipelineExecutionRecord["trigger"],
    commitSha: o.commitSha as string | undefined,
    branch: o.branch as string | undefined,
    environmentId: o.environmentId as string | undefined,
    externalRef: (o.externalRef ?? undefined) as PipelineExecutionRecord["externalRef"],
    stageStatuses: (o.stageStatuses ?? {}) as PipelineExecutionRecord["stageStatuses"],
    stageDetails: (o.stageDetails ?? []) as PipelineExecutionRecord["stageDetails"],
    error: o.error as string | undefined,
    startedAt: o.startedAt as Date | undefined,
    endedAt: o.endedAt as Date | undefined,
    createdAt: o.createdAt as Date,
    updatedAt: o.updatedAt as Date,
  };
}

function toWebhookEvent(doc: Doc): WebhookEventRecord {
  const o = strip(doc) as Record<string, unknown>;
  return {
    id: rid(doc),
    tenantId: String(o.tenantId),
    integrationId: String(o.integrationId),
    eventType: o.eventType as string,
    deliveryId: o.deliveryId as string | undefined,
    status: o.status as WebhookEventRecord["status"],
    summary: o.summary as string | undefined,
    metadata: (o.metadata ?? undefined) as WebhookEventRecord["metadata"],
    createdAt: o.createdAt as Date,
    processedAt: o.processedAt as Date | undefined,
  };
}

export function createMongoDb(): Db {
  return {
    tenants: {
      findByName: async (name) => {
        const doc = await TenantModel.findOne({ name }).exec();
        return doc ? toTenant(doc) : null;
      },
      findById: async (id) => {
        if (!validId(id)) return null;
        const doc = await TenantModel.findById(id).exec();
        return doc ? toTenant(doc) : null;
      },
      create: async (data) => {
        const doc = await TenantModel.create({
          name: data.name,
          slug: data.slug,
          status: "ACTIVE",
        });
        return toTenant(doc);
      },
      countDocuments: () => TenantModel.countDocuments().exec(),
    },

    users: {
      findByEmail: async (email) => {
        const doc = await UserModel.findOne({ email }).exec();
        return doc ? toUser(doc) : null;
      },
      findById: async (id) => {
        if (!validId(id)) return null;
        const doc = await UserModel.findById(id).exec();
        return doc ? toUser(doc) : null;
      },
      create: async (data) => {
        const doc = await UserModel.create({
          email: data.email,
          passwordHash: data.passwordHash,
          name: data.name,
          status: data.status,
        });
        return toUser(doc);
      },
      updatePassword: async (id, passwordHash) => {
        await UserModel.updateOne(
          { _id: id },
          { $set: { passwordHash, passwordChangedAt: new Date() } },
        ).exec();
      },
      updateStatus: async (id, status) => {
        await UserModel.updateOne({ _id: id }, { $set: { status } }).exec();
      },
      markLogin: async (id) => {
        await UserModel.updateOne(
          { _id: id },
          { $set: { lastLoginAt: new Date(), status: "ACTIVE" } },
        ).exec();
      },
      countDocuments: () => UserModel.countDocuments().exec(),
      listByIds: async (ids) => {
        const docs = await UserModel.find({ _id: { $in: ids } }).exec();
        return docs.map(toUser);
      },
    },

    memberships: {
      findByUserAndTenant: async (userId, tenantId) => {
        if (!validId(userId) || !validId(tenantId)) return null;
        const doc = await MembershipModel.findOne({ userId, tenantId }).exec();
        return doc ? toMembership(doc) : null;
      },
      create: async (data) => {
        const doc = await MembershipModel.create(data);
        return toMembership(doc);
      },
      updateRole: async (id, role) => {
        await MembershipModel.updateOne({ _id: id }, { $set: { role } }).exec();
      },
      listByTenant: async (tenantId, opts) => {
        const filter = { tenantId };
        const [docs, total] = await Promise.all([
          MembershipModel.find(filter)
            .sort({ createdAt: 1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          MembershipModel.countDocuments(filter).exec(),
        ]);
        return { items: docs.map(toMembership), total };
      },
      listByUser: async (userId) => {
        const docs = await MembershipModel.find({ userId }).exec();
        return docs.map(toMembership);
      },
      countByTenant: (tenantId) =>
        MembershipModel.countDocuments({ tenantId }).exec(),
    },

    projectMemberships: {
      findByUserAndProject: async (userId, projectId) => {
        if (!validId(userId) || !validId(projectId)) return null;
        const doc = await ProjectMembershipModel.findOne({
          userId,
          projectId,
        }).exec();
        return doc ? toProjectMembership(doc) : null;
      },
      create: async (data) => {
        const doc = await ProjectMembershipModel.create(data);
        return toProjectMembership(doc);
      },
      deleteByUserAndProject: async (userId, projectId) => {
        await ProjectMembershipModel.deleteOne({ userId, projectId }).exec();
      },
    },

    sessions: {
      findById: async (id) => {
        if (!validId(id)) return null;
        const doc = await SessionModel.findById(id).exec();
        return doc ? toSession(doc) : null;
      },
      findByTokenHash: async (tokenHash) => {
        const doc = await SessionModel.findOne({ tokenHash }).exec();
        return doc ? toSession(doc) : null;
      },
      create: async (data) => {
        const doc = await SessionModel.create(data);
        return toSession(doc);
      },
      markReplaced: async (id, replacedById) => {
        await SessionModel.updateOne(
          { _id: id },
          { $set: { replacedById } },
        ).exec();
      },
      revoke: async (id) => {
        await SessionModel.updateOne(
          { _id: id },
          { $set: { revokedAt: new Date() } },
        ).exec();
      },
      revokeFamily: async (familyId, exceptId) => {
        const filter: Record<string, unknown> = { familyId };
        if (exceptId) filter._id = { $ne: exceptId };
        await SessionModel.updateMany(filter, {
          $set: { revokedAt: new Date() },
        }).exec();
      },
      revokeAllForUser: async (userId, exceptId) => {
        const filter: Record<string, unknown> = { userId };
        if (exceptId) filter._id = { $ne: exceptId };
        await SessionModel.updateMany(filter, {
          $set: { revokedAt: new Date() },
        }).exec();
      },
      deleteExpired: async () => {
        const res = await SessionModel.deleteMany({
          expiresAt: { $lt: new Date() },
        }).exec();
        return res.deletedCount;
      },
    },

    auditLogs: {
      create: async (data) => {
        const doc = await AuditModel.create(data);
        return toAudit(doc);
      },
      list: async (tenantId, opts, filters) => {
        const filter: Record<string, unknown> = { tenantId };
        if (filters.action) filter.action = filters.action;
        if (filters.resourceType) filter.resourceType = filters.resourceType;
        if (filters.outcome) filter.outcome = filters.outcome;
        if (filters.actorEmail) filter.actorEmail = filters.actorEmail;
        if (filters.from || filters.to) {
          const createdAt: { $gte?: Date; $lte?: Date } = {};
          if (filters.from) createdAt.$gte = filters.from;
          if (filters.to) createdAt.$lte = filters.to;
          filter.createdAt = createdAt;
        }
        const [docs, total] = await Promise.all([
          AuditModel.find(filter)
            .sort({ createdAt: -1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          AuditModel.countDocuments(filter).exec(),
        ]);
        return { items: docs.map(toAudit), total };
      },
    },

    projects: {
      findById: async (id) => {
        if (!validId(id)) return null;
        const doc = await ProjectModel.findById(id).exec();
        return doc ? toProject(doc) : null;
      },
      findByTenantAndId: async (tenantId, id) => {
        if (!validId(id) || !validId(tenantId)) return null;
        const doc = await ProjectModel.findOne({ _id: id, tenantId }).exec();
        return doc ? toProject(doc) : null;
      },
      findByTenantAndCode: async (tenantId, code) => {
        const doc = await ProjectModel.findOne({
          tenantId,
          code: code.toUpperCase(),
        }).exec();
        return doc ? toProject(doc) : null;
      },
      create: async (data) => {
        const doc = await ProjectModel.create(data);
        return toProject(doc);
      },
      update: async (id, data) => {
        await ProjectModel.updateOne({ _id: id }, { $set: data }).exec();
      },
      removeById: async (id) => {
        await ProjectModel.deleteOne({ _id: id }).exec();
      },
      list: async (tenantId, opts, filters) => {
        const filter: Record<string, unknown> = { tenantId };
        if (filters.status) filter.status = filters.status;
        if (filters.q) {
          filter.$or = [
            { name: { $regex: filters.q, $options: "i" } },
            { code: { $regex: filters.q, $options: "i" } },
          ];
        }
        const [docs, total] = await Promise.all([
          ProjectModel.find(filter)
            .sort({ createdAt: -1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          ProjectModel.countDocuments(filter).exec(),
        ]);
        return { items: docs.map(toProject), total };
      },
      countByTenant: (tenantId, status) =>
        ProjectModel.countDocuments(
          status ? { tenantId, status } : { tenantId },
        ).exec(),
    },

    environments: {
      findByTenantAndId: async (tenantId, id) => {
        if (!validId(id) || !validId(tenantId)) return null;
        const doc = await EnvironmentModel.findOne({ _id: id, tenantId }).exec();
        return doc ? toEnvironment(doc) : null;
      },
      create: async (data) => {
        const doc = await EnvironmentModel.create(data);
        return toEnvironment(doc);
      },
      update: async (id, data) => {
        await EnvironmentModel.updateOne({ _id: id }, { $set: data }).exec();
      },
      remove: async (id) => {
        await EnvironmentModel.deleteOne({ _id: id }).exec();
      },
      list: async (tenantId, opts, filters) => {
        const filter: Record<string, unknown> = { tenantId };
        if (filters.projectId) filter.projectId = filters.projectId;
        if (filters.kind) filter.kind = filters.kind;
        const [docs, total] = await Promise.all([
          EnvironmentModel.find(filter)
            .sort({ kind: 1, name: 1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          EnvironmentModel.countDocuments(filter).exec(),
        ]);
        return { items: docs.map(toEnvironment), total };
      },
      countByProject: (projectId) =>
        EnvironmentModel.countDocuments({ projectId }).exec(),
      countByTenant: (tenantId) =>
        EnvironmentModel.countDocuments({ tenantId }).exec(),
      countByKind: async (tenantId) => {
        const rows = await EnvironmentModel.aggregate<{
          _id: string;
          count: number;
        }>([{ $match: { tenantId: new mongoose.Types.ObjectId(tenantId) } }, { $group: { _id: "$kind", count: { $sum: 1 } } }]).exec();
        const out: Record<string, number> = {};
        for (const row of rows) out[row._id] = row.count;
        return out;
      },
    },

    classificationPolicies: {
      findByTenant: async (tenantId) => {
        const doc = await ClassificationPolicyModel.findOne({ tenantId }).exec();
        return doc ? toClassification(doc) : null;
      },
      upsert: async (tenantId, rules, updatedBy) => {
        const doc = await ClassificationPolicyModel.findOneAndUpdate(
          { tenantId },
          { $set: { rules, updatedBy } },
          { upsert: true, new: true },
        ).exec();
        return toClassification(doc);
      },
    },

    secrets: {
      findOne: async (tenantId, scope, key) => {
        const doc = await SecretModel.findOne({ tenantId, scope, key }).exec();
        return doc ? toSecret(doc) : null;
      },
      upsert: async (tenantId, scope, key, data) => {
        const doc = await SecretModel.findOneAndUpdate(
          { tenantId, scope, key },
          { $set: data },
          { upsert: true, new: true },
        ).exec();
        return toSecret(doc);
      },
      remove: async (tenantId, scope, key) => {
        await SecretModel.deleteOne({ tenantId, scope, key }).exec();
      },
      list: async (tenantId, scope) => {
        const docs = await SecretModel.find({ tenantId, scope })
          .select("tenantId scope key version createdAt updatedAt")
          .exec();
        return docs.map(toSecret);
      },
    },

    loginAttempts: {
      findByEmail: async (emailLower) => {
        const doc = await LoginAttemptModel.findOne({ emailLower }).exec();
        return doc ? toLoginAttempt(doc) : null;
      },
      recordFailure: async (emailLower, failures, lockedUntil) => {
        const doc = await LoginAttemptModel.findOneAndUpdate(
          { emailLower },
          { $set: { failures, lockedUntil } },
          { upsert: true, new: true },
        ).exec();
        return toLoginAttempt(doc);
      },
      reset: async (emailLower) => {
        await LoginAttemptModel.deleteOne({ emailLower }).exec();
      },
    },

    passwordResets: {
      findByTokenHash: async (tokenHash) => {
        const doc = await PasswordResetModel.findOne({ tokenHash }).exec();
        return doc ? toPasswordReset(doc) : null;
      },
      create: async (data) => {
        const doc = await PasswordResetModel.create(data);
        return toPasswordReset(doc);
      },
      markUsed: async (id) => {
        await PasswordResetModel.updateOne(
          { _id: id },
          { $set: { usedAt: new Date() } },
        ).exec();
      },
      invalidateForUser: async (userId) => {
        await PasswordResetModel.updateMany(
          { userId, usedAt: { $exists: false } },
          { $set: { usedAt: new Date() } },
        ).exec();
      },
    },

    invites: {
      findByTokenHash: async (tokenHash) => {
        const doc = await InviteModel.findOne({ tokenHash }).exec();
        return doc ? toInvite(doc) : null;
      },
      create: async (data) => {
        const doc = await InviteModel.create(data);
        return toInvite(doc);
      },
      markAccepted: async (id) => {
        await InviteModel.updateOne(
          { _id: id },
          { $set: { acceptedAt: new Date() } },
        ).exec();
      },
      listByTenant: async (tenantId, opts) => {
        const [docs, total] = await Promise.all([
          InviteModel.find({ tenantId })
            .sort({ createdAt: -1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          InviteModel.countDocuments({ tenantId }).exec(),
        ]);
        return { items: docs.map(toInvite), total };
      },
      countPendingByTenant: (tenantId) =>
        InviteModel.countDocuments({
          tenantId,
          acceptedAt: { $exists: false },
        }).exec(),
    },

    systemState: {
      // Atomic compare-and-set via the unique key index: the first insert
      // wins, a duplicate key (11000) means the state was already claimed.
      claim: async (key, value) => {
        try {
          await SystemStateModel.create({ key, value });
          return true;
        } catch (err) {
          if (
            typeof err === "object" &&
            err !== null &&
            (err as { code?: number }).code === 11000
          ) {
            return false;
          }
          throw err;
        }
      },
      get: async (key) => {
        const doc = await SystemStateModel.findOne({ key }).exec();
        return doc ? String(doc.value) : null;
      },
      release: async (key) => {
        await SystemStateModel.deleteOne({ key }).exec();
      },
    },

    integrations: {
      findById: async (id) => {
        if (!validId(id)) return null;
        const doc = await IntegrationModel.findById(id).exec();
        return doc ? toIntegration(doc) : null;
      },
      findByTenantAndId: async (tenantId, id) => {
        if (!validId(id)) return null;
        const doc = await IntegrationModel.findOne({ _id: id, tenantId }).exec();
        return doc ? toIntegration(doc) : null;
      },
      findByTenantAndConnector: async (tenantId, connectorId) => {
        const docs = await IntegrationModel.find({ tenantId, connectorId }).exec();
        return docs.map(toIntegration);
      },
      create: async (data) => {
        const doc = await IntegrationModel.create(data);
        return toIntegration(doc);
      },
      update: async (id, data) => {
        await IntegrationModel.updateOne({ _id: id }, { $set: data }).exec();
      },
      remove: async (id) => {
        await IntegrationModel.deleteOne({ _id: id }).exec();
      },
      list: async (tenantId, opts, filters) => {
        const query: Record<string, unknown> = { tenantId };
        if (filters.category) query.category = filters.category;
        if (filters.status) query.status = filters.status;
        if (filters.q) {
          query.$or = [
            { name: { $regex: escapeRegex(filters.q), $options: "i" } },
            { connectorId: { $regex: escapeRegex(filters.q), $options: "i" } },
          ];
        }
        const [docs, total] = await Promise.all([
          IntegrationModel.find(query)
            .sort({ createdAt: -1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          IntegrationModel.countDocuments(query).exec(),
        ]);
        return { items: docs.map(toIntegration), total };
      },
      listByCategory: async (tenantId, category) => {
        const docs = await IntegrationModel.find({ tenantId, category }).exec();
        return docs.map(toIntegration);
      },
      countByTenant: (tenantId) => IntegrationModel.countDocuments({ tenantId }).exec(),
    },

    pipelines: {
      findById: async (id) => {
        if (!validId(id)) return null;
        const doc = await PipelineModel.findById(id).exec();
        return doc ? toPipeline(doc) : null;
      },
      findByTenantAndId: async (tenantId, id) => {
        if (!validId(id)) return null;
        const doc = await PipelineModel.findOne({ _id: id, tenantId }).exec();
        return doc ? toPipeline(doc) : null;
      },
      create: async (data) => {
        const doc = await PipelineModel.create(data);
        return toPipeline(doc);
      },
      update: async (id, data) => {
        await PipelineModel.updateOne({ _id: id }, { $set: data }).exec();
      },
      remove: async (id) => {
        await PipelineModel.deleteOne({ _id: id }).exec();
      },
      list: async (tenantId, opts, filters) => {
        const query: Record<string, unknown> = { tenantId };
        if (filters.status) query.status = filters.status;
        if (filters.projectId) query.projectId = filters.projectId;
        if (filters.q) {
          query.name = { $regex: escapeRegex(filters.q), $options: "i" };
        }
        const [docs, total] = await Promise.all([
          PipelineModel.find(query)
            .sort({ updatedAt: -1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          PipelineModel.countDocuments(query).exec(),
        ]);
        return { items: docs.map(toPipeline), total };
      },
      countByTenant: (tenantId) => PipelineModel.countDocuments({ tenantId }).exec(),
    },

    pipelineVersions: {
      create: async (data) => {
        const doc = await PipelineVersionModel.create(data);
        return toPipelineVersion(doc);
      },
      findByPipelineAndVersion: async (pipelineId, version) => {
        const doc = await PipelineVersionModel.findOne({ pipelineId, version }).exec();
        return doc ? toPipelineVersion(doc) : null;
      },
      listByPipeline: async (pipelineId, opts) => {
        const [docs, total] = await Promise.all([
          PipelineVersionModel.find({ pipelineId })
            .sort({ version: -1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          PipelineVersionModel.countDocuments({ pipelineId }).exec(),
        ]);
        return { items: docs.map(toPipelineVersion), total };
      },
    },

    pipelineExecutions: {
      findById: async (id) => {
        if (!validId(id)) return null;
        const doc = await PipelineExecutionModel.findById(id).exec();
        return doc ? toPipelineExecution(doc) : null;
      },
      findByTenantAndId: async (tenantId, id) => {
        if (!validId(id)) return null;
        const doc = await PipelineExecutionModel.findOne({ _id: id, tenantId }).exec();
        return doc ? toPipelineExecution(doc) : null;
      },
      create: async (data) => {
        const doc = await PipelineExecutionModel.create(data);
        return toPipelineExecution(doc);
      },
      update: async (id, data) => {
        await PipelineExecutionModel.updateOne({ _id: id }, { $set: data }).exec();
      },
      listByPipeline: async (pipelineId, opts) => {
        const [docs, total] = await Promise.all([
          PipelineExecutionModel.find({ pipelineId })
            .sort({ createdAt: -1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          PipelineExecutionModel.countDocuments({ pipelineId }).exec(),
        ]);
        return { items: docs.map(toPipelineExecution), total };
      },
      listByTenant: async (tenantId, opts, filters) => {
        const query: Record<string, unknown> = { tenantId };
        if (filters.pipelineId) query.pipelineId = filters.pipelineId;
        if (filters.status) query.status = filters.status;
        const [docs, total] = await Promise.all([
          PipelineExecutionModel.find(query)
            .sort({ createdAt: -1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          PipelineExecutionModel.countDocuments(query).exec(),
        ]);
        return { items: docs.map(toPipelineExecution), total };
      },
      countByTenant: (tenantId) =>
        PipelineExecutionModel.countDocuments({ tenantId }).exec(),
    },

    webhookEvents: {
      create: async (data) => {
        try {
          const doc = await WebhookEventModel.create(data);
          return { record: toWebhookEvent(doc), created: true };
        } catch (err) {
          if (
            typeof err === "object" &&
            err !== null &&
            (err as { code?: number }).code === 11000
          ) {
            // Duplicate delivery — idempotent ingestion.
            return { record: data as WebhookEventRecord, created: false };
          }
          throw err;
        }
      },
      findById: async (id) => {
        if (!validId(id)) return null;
        const doc = await WebhookEventModel.findById(id).exec();
        return doc ? toWebhookEvent(doc) : null;
      },
      markStatus: async (id, status) => {
        await WebhookEventModel.updateOne({ _id: id }, { $set: { status } }).exec();
      },
      markProcessed: async (id) => {
        await WebhookEventModel.updateOne(
          { _id: id },
          { $set: { status: "PROCESSED", processedAt: new Date() } },
        ).exec();
      },
      listByIntegration: async (integrationId, opts) => {
        const [docs, total] = await Promise.all([
          WebhookEventModel.find({ integrationId })
            .sort({ createdAt: -1 })
            .skip(opts.skip)
            .limit(opts.limit)
            .exec(),
          WebhookEventModel.countDocuments({ integrationId }).exec(),
        ]);
        return { items: docs.map(toWebhookEvent), total };
      },
      countByIntegration: (integrationId) =>
        WebhookEventModel.countDocuments({ integrationId }).exec(),
    },
  };
}

/** Escapes user input for safe regex matching. */
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
