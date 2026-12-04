import {
  ConnectorCatalogEntryDTO,
  CreateIntegrationInput,
  IntegrationDTO,
  ListResponse,
  UpdateIntegrationInput,
} from "@premortem/shared";
import {
  ConnectorError,
  ConnectorInstance,
  ConnectorRegistry,
  ConnectorRuntime,
  HttpClient,
  createGuardedHttpClient,
} from "@premortem/connectors";
import { ApiError, requireFound } from "../errors";
import { Db, IntegrationRecord, ListOptions } from "../repos";
import { SecretStore } from "../security/secretStore";
import { AuditService } from "./auditService";

export interface IntegrationActor {
  id: string;
  email: string;
  role: string;
}

/** A live connector instance bound to one tenant integration record. */
export interface IntegrationInstance {
  record: IntegrationRecord;
  instance: ConnectorInstance;
}

const scopeFor = (integrationId: string) => `integration:${integrationId}`;

/**
 * Integration Hub service (Phase 2, spec Step 5). Owns integration CRUD,
 * credential handling (values live ONLY in the encrypted secret store — the
 * record keeps keys) and connection testing. Provider operations happen on
 * connector instances loaded through `loadInstance`.
 */
export class IntegrationService {
  constructor(
    private readonly db: Db,
    private readonly registry: ConnectorRegistry,
    private readonly secrets: SecretStore,
    private readonly audit: AuditService,
    private readonly httpFactory: () => HttpClient = () => createGuardedHttpClient(),
  ) {}

  /** Marketplace catalog — pure metadata, no tenant data. */
  catalog(): ConnectorCatalogEntryDTO[] {
    return this.registry.catalog();
  }

  async create(
    tenantId: string,
    input: CreateIntegrationInput,
    actor: IntegrationActor,
  ): Promise<IntegrationDTO> {
    const def = this.registry.get(input.connectorId);
    if (!def) throw ApiError.badRequest(`Unknown connector: ${input.connectorId}`);
    if (input.category && input.category !== def.category) {
      throw ApiError.badRequest(
        `Connector ${def.id} belongs to category ${def.category}, not ${input.category}`,
      );
    }
    this.assertKnownConfigKeys(def, input.config);
    this.assertKnownCredentialKeys(def, input.credentials);
    this.assertRequiredConfig(def, input.config);
    this.assertRequiredCredentials(def, input.credentials);

    const record = await this.db.integrations.create({
      tenantId,
      connectorId: def.id,
      name: input.name,
      category: def.category,
      config: input.config,
      credentialKeys: Object.keys(input.credentials),
      capabilities: def.capabilities,
      status: "NOT_CONFIGURED",
      enabled: true,
      lastTest: null,
      lastError: null,
    });
    await this.storeCredentials(tenantId, record.id, input.credentials);
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "integration.created",
        resourceType: "integration",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: { connectorId: def.id, category: def.category, name: record.name },
      },
    );
    return this.toDto(record);
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: { category?: IntegrationRecord["category"]; status?: IntegrationRecord["status"]; q?: string },
    actor: IntegrationActor,
  ): Promise<ListResponse<IntegrationDTO>> {
    const result = await this.db.integrations.list(tenantId, opts, filters);
    return {
      items: result.items.map((r) => this.toDto(r)),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async get(tenantId: string, id: string, actor: IntegrationActor): Promise<IntegrationDTO> {
    const record = requireFound(
      await this.db.integrations.findByTenantAndId(tenantId, id),
      "Integration not found",
    );
    return this.toDto(record);
  }

  async update(
    tenantId: string,
    id: string,
    input: UpdateIntegrationInput,
    actor: IntegrationActor,
  ): Promise<IntegrationDTO> {
    const record = requireFound(
      await this.db.integrations.findByTenantAndId(tenantId, id),
      "Integration not found",
    );
    const def = this.registry.get(record.connectorId);
    if (!def) throw new Error(`Connector ${record.connectorId} is no longer registered`);
    if (input.config) this.assertKnownConfigKeys(def, input.config);

    const patch: Parameters<typeof this.db.integrations.update>[1] = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.config !== undefined) patch.config = input.config;
    if (input.credentials !== undefined) {
      this.assertKnownCredentialKeys(def, input.credentials);
      await this.storeCredentials(tenantId, record.id, input.credentials);
      // Changing credentials invalidates any previous successful test.
      patch.credentialKeys = [...new Set([...record.credentialKeys, ...Object.keys(input.credentials)])];
      patch.status = "NOT_CONFIGURED";
      patch.lastTest = null;
      patch.lastError = null;
    }
    await this.db.integrations.update(record.id, patch);
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "integration.updated",
        resourceType: "integration",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: {
          credentialsUpdated: input.credentials !== undefined,
          nameUpdated: input.name !== undefined,
          configUpdated: input.config !== undefined,
        },
      },
    );
    return this.get(tenantId, id, actor);
  }

  async remove(tenantId: string, id: string, actor: IntegrationActor): Promise<void> {
    const record = requireFound(
      await this.db.integrations.findByTenantAndId(tenantId, id),
      "Integration not found",
    );
    await this.db.integrations.remove(record.id);
    await this.deleteCredentialScope(tenantId, record.id);
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "integration.deleted",
        resourceType: "integration",
        resourceId: record.id,
        outcome: "SUCCESS",
        metadata: { connectorId: record.connectorId, name: record.name },
      },
    );
  }

  async setEnabled(
    tenantId: string,
    id: string,
    enabled: boolean,
    actor: IntegrationActor,
  ): Promise<IntegrationDTO> {
    const record = requireFound(
      await this.db.integrations.findByTenantAndId(tenantId, id),
      "Integration not found",
    );
    await this.db.integrations.update(record.id, {
      enabled,
      status: enabled
        ? record.lastTest?.ok
          ? "CONNECTED"
          : "NOT_CONFIGURED"
        : "DISABLED",
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: enabled ? "integration.enabled" : "integration.disabled",
        resourceType: "integration",
        resourceId: record.id,
        outcome: "SUCCESS",
      },
    );
    return this.get(tenantId, id, actor);
  }

  /** Runs the connector's connection test and persists the outcome. */
  async testConnection(
    tenantId: string,
    id: string,
    actor: IntegrationActor,
  ): Promise<{ ok: boolean; message: string; testedAt: string }> {
    const record = requireFound(
      await this.db.integrations.findByTenantAndId(tenantId, id),
      "Integration not found",
    );
    let ok: boolean;
    let message: string;
    if (record.credentialKeys.length === 0) {
      ok = false;
      message = "No credentials configured";
    } else {
      const { instance } = this.loadInstanceUnchecked(record);
      try {
        const result = await instance.testConnection();
        ok = result.ok;
        message = result.message;
      } catch (err) {
        ok = false;
        message = err instanceof ConnectorError ? err.message : "Connection test failed";
      }
    }
    const testedAt = new Date();
    await this.db.integrations.update(record.id, {
      status: ok ? "CONNECTED" : "CONFIGURATION_ERROR",
      lastTest: { ok, message, testedAt },
      lastError: ok ? null : message,
    });
    await this.audit.record(
      tenantId,
      { actorId: actor.id, actorEmail: actor.email },
      {
        action: "integration.connection_test",
        resourceType: "integration",
        resourceId: record.id,
        outcome: ok ? "SUCCESS" : "FAILURE",
        // Never persist credential values or upstream error bodies here.
        metadata: { ok },
      },
    );
    return { ok, message, testedAt: testedAt.toISOString() };
  }

  /**
   * Loads a live connector instance for a tenant integration. Throws 404 for
   * cross-tenant/unknown ids and 403 when the integration is disabled.
   */
  async loadInstance(tenantId: string, integrationId: string): Promise<IntegrationInstance> {
    const record = requireFound(
      await this.db.integrations.findByTenantAndId(tenantId, integrationId),
      "Integration not found",
    );
    if (!record.enabled) throw ApiError.forbidden("Integration is disabled");
    return this.loadInstanceUnchecked(record);
  }

  private loadInstanceUnchecked(record: IntegrationRecord): IntegrationInstance {
    const def = this.registry.get(record.connectorId);
    if (!def) {
      throw new Error(`Connector ${record.connectorId} is not registered`);
    }
    const runtime: ConnectorRuntime = {
      tenantId: record.tenantId,
      integrationId: record.id,
      config: record.config,
      secrets: {
        get: (key) => this.secrets.get(record.tenantId, scopeFor(record.id), key),
      },
      http: this.httpFactory(),
      audit: (event) =>
        this.audit.record(
          record.tenantId,
          { actorEmail: "system" },
          {
            action: event.action,
            resourceType: "integration",
            resourceId: record.id,
            outcome: event.outcome,
            metadata: event.metadata,
          },
        ),
    };
    return { record, instance: def.create(runtime) };
  }

  // -------------------------------------------------------------------------
  // Validation helpers — reject unknown keys and missing required fields.
  // -------------------------------------------------------------------------

  private assertKnownConfigKeys(
    def: { id: string; configFields: { key: string }[] },
    config: Record<string, string>,
  ): void {
    const known = new Set(def.configFields.map((f) => f.key));
    for (const key of Object.keys(config)) {
      if (!known.has(key)) {
        throw ApiError.badRequest(`Unknown config field "${key}" for connector ${def.id}`);
      }
    }
  }

  private assertKnownCredentialKeys(
    def: { id: string; credentialFields: { key: string }[] },
    credentials: Record<string, string>,
  ): void {
    const known = new Set(def.credentialFields.map((f) => f.key));
    for (const key of Object.keys(credentials)) {
      if (!known.has(key)) {
        throw ApiError.badRequest(`Unknown credential field "${key}" for connector ${def.id}`);
      }
    }
  }

  private assertRequiredConfig(
    def: { configFields: { key: string; required?: boolean }[] },
    config: Record<string, string>,
  ): void {
    for (const field of def.configFields) {
      if (field.required && !config[field.key]) {
        throw ApiError.badRequest(`Missing required config field "${field.key}"`);
      }
    }
  }

  private assertRequiredCredentials(
    def: { credentialFields: { key: string; required?: boolean }[] },
    credentials: Record<string, string>,
  ): void {
    for (const field of def.credentialFields) {
      if (field.required && !credentials[field.key]) {
        throw ApiError.badRequest(`Missing required credential "${field.key}"`);
      }
    }
  }

  private async storeCredentials(
    tenantId: string,
    integrationId: string,
    credentials: Record<string, string>,
  ): Promise<void> {
    const scope = scopeFor(integrationId);
    for (const [key, value] of Object.entries(credentials)) {
      await this.secrets.set(tenantId, scope, key, value);
    }
  }

  private async deleteCredentialScope(tenantId: string, integrationId: string): Promise<void> {
    const scope = scopeFor(integrationId);
    const keys = await this.secrets.list(tenantId, scope);
    for (const { key } of keys) {
      await this.secrets.delete(tenantId, scope, key);
    }
  }

  /** Public DTO — credential values are NEVER included (spec §6 rule 2). */
  private toDto(record: IntegrationRecord): IntegrationDTO {
    const def = this.registry.get(record.connectorId);
    return {
      id: record.id,
      connectorId: record.connectorId,
      connectorName: def?.name ?? record.connectorId,
      name: record.name,
      category: record.category,
      status: record.status,
      capabilities: record.capabilities,
      config: record.config,
      credentialsConfigured: record.credentialKeys.length > 0,
      enabled: record.enabled,
      lastTest: record.lastTest
        ? {
            ok: record.lastTest.ok,
            message: record.lastTest.message,
            testedAt: record.lastTest.testedAt.toISOString(),
          }
        : null,
      lastError: record.lastError ?? null,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }
}
