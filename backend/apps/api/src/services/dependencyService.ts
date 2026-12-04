import {
  DependencyCheckDTO,
  DependencyDTO,
  HealthStatus,
  ListResponse,
  dependencyCreateSchema,
  dependencyUpdateSchema,
} from "@premortem/shared";
import { ConnectorError, HttpClient, isAllowedHost } from "@premortem/connectors";
import { z } from "zod";
import { ApiError, requireFound } from "../errors";
import {
  Db,
  DependencyCheckRecord,
  DependencyRecord,
  ListOptions,
} from "../repos";

export type DependencyCreateInput = z.infer<typeof dependencyCreateSchema>;
export type DependencyUpdateInput = z.infer<typeof dependencyUpdateSchema>;

export interface DependencyServiceOptions {
  /** SSRF-guarded HTTP transport for URL checks. */
  http: HttpClient;
  /** Hostname allowlist — registration-time SSRF validation of URL targets. */
  allowedHosts: string[];
  /** Allow plain-HTTP loopback targets (dev/test mock servers only). */
  allowLocalhost: boolean;
  /** Check-history retention (TTL boundary). */
  checkRetentionDays: number;
}

export interface DependencyCheckOutcome {
  dependency: DependencyDTO;
  check: DependencyCheckDTO;
}

/**
 * Dependency health (Phase 6 Module 4). URL targets are SSRF-validated at
 * registration time AND at check time (the guarded client re-checks the
 * literal hostname before any connection). Checks are real only:
 * - INTERNAL_API / EXTERNAL_ENDPOINT → guarded HTTP request
 * - INTEGRATION → the integration's persisted status
 * - DATABASE / JOB → integration-backed when a collector is referenced;
 *   otherwise an honest UNKNOWN ("no authorized collector connected").
 * Every check is appended to the failure history with a TTL boundary.
 */
export class DependencyService {
  constructor(
    private readonly db: Db,
    private readonly opts: DependencyServiceOptions,
  ) {}

  async create(tenantId: string, input: DependencyCreateInput): Promise<DependencyDTO> {
    if (input.url !== undefined) this.assertAllowedUrl(input.url);
    if (input.projectId !== undefined) {
      const project = await this.db.projects.findByTenantAndId(tenantId, input.projectId);
      if (!project) throw ApiError.badRequest(`Unknown project: ${input.projectId}`);
    }
    if (input.environmentId !== undefined) {
      const environment = await this.db.environments.findByTenantAndId(
        tenantId,
        input.environmentId,
      );
      if (!environment) {
        throw ApiError.badRequest(`Unknown environment: ${input.environmentId}`);
      }
      if (input.projectId !== undefined && environment.projectId !== input.projectId) {
        throw ApiError.badRequest("Environment does not belong to the selected project");
      }
    }
    if (input.integrationId !== undefined) {
      const integration = await this.db.integrations.findByTenantAndId(
        tenantId,
        input.integrationId,
      );
      if (!integration) {
        throw ApiError.badRequest(`Unknown integration: ${input.integrationId}`);
      }
    }
    for (const id of input.dependsOn) {
      const dep = await this.db.dependencies.findByTenantAndId(tenantId, id);
      if (!dep) throw ApiError.badRequest(`Unknown dependency in dependsOn: ${id}`);
    }
    const record = await this.db.dependencies.create({
      tenantId,
      name: input.name,
      kind: input.kind,
      url: input.url,
      host: input.host,
      projectId: input.projectId,
      environmentId: input.environmentId,
      integrationId: input.integrationId,
      dependsOn: input.dependsOn,
      checkConfig: input.checkConfig,
      status: "UNKNOWN",
      consecutiveFailures: 0,
      enabled: true,
    });
    return toDependencyDto(record);
  }

  async list(
    tenantId: string,
    opts: ListOptions,
    filters: { projectId?: string; kind?: DependencyRecord["kind"]; status?: HealthStatus },
  ): Promise<ListResponse<DependencyDTO>> {
    const result = await this.db.dependencies.list(tenantId, opts, filters);
    return {
      items: result.items.map(toDependencyDto),
      page: Math.floor(opts.skip / opts.limit) + 1,
      pageSize: opts.limit,
      total: result.total,
    };
  }

  async get(tenantId: string, id: string): Promise<DependencyDTO> {
    return toDependencyDto(
      requireFound(
        await this.db.dependencies.findByTenantAndId(tenantId, id),
        "Dependency not found",
      ),
    );
  }

  async update(
    tenantId: string,
    id: string,
    input: DependencyUpdateInput,
  ): Promise<DependencyDTO> {
    const record = requireFound(
      await this.db.dependencies.findByTenantAndId(tenantId, id),
      "Dependency not found",
    );
    if (input.url !== undefined && input.url !== record.url) {
      this.assertAllowedUrl(input.url);
    }
    if (input.dependsOn !== undefined) {
      for (const depId of input.dependsOn) {
        if (depId === record.id) {
          throw ApiError.badRequest("A dependency cannot depend on itself");
        }
        const dep = await this.db.dependencies.findByTenantAndId(tenantId, depId);
        if (!dep) throw ApiError.badRequest(`Unknown dependency in dependsOn: ${depId}`);
      }
    }
    await this.db.dependencies.update(record.id, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      ...(input.url !== undefined ? { url: input.url } : {}),
      ...(input.host !== undefined ? { host: input.host } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.environmentId !== undefined ? { environmentId: input.environmentId } : {}),
      ...(input.integrationId !== undefined ? { integrationId: input.integrationId } : {}),
      ...(input.dependsOn !== undefined ? { dependsOn: input.dependsOn } : {}),
      ...(input.checkConfig !== undefined ? { checkConfig: input.checkConfig } : {}),
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    });
    const fresh = requireFound(await this.db.dependencies.findByTenantAndId(tenantId, id));
    return toDependencyDto(fresh);
  }

  async remove(tenantId: string, id: string): Promise<void> {
    const record = requireFound(
      await this.db.dependencies.findByTenantAndId(tenantId, id),
      "Dependency not found",
    );
    await this.db.dependencies.remove(record.id);
  }

  // -------------------------------------------------------------------------
  // Checks
  // -------------------------------------------------------------------------

  /** Checks one dependency and appends the result to its failure history. */
  async checkDependency(
    tenantId: string,
    dependencyId: string,
  ): Promise<DependencyCheckOutcome> {
    const dep = requireFound(
      await this.db.dependencies.findByTenantAndId(tenantId, dependencyId),
      "Dependency not found",
    );
    const checkedAt = new Date();
    const outcome = await this.evaluate(dep);

    const consecutiveFailures =
      outcome.status === "DOWN"
        ? dep.consecutiveFailures + 1
        : outcome.status === "UP"
          ? 0
          : dep.consecutiveFailures;
    await this.db.dependencies.update(dep.id, {
      status: outcome.status,
      consecutiveFailures,
      lastCheckedAt: checkedAt,
      lastLatencyMs: outcome.latencyMs,
      lastError: outcome.error,
    });

    const check = await this.db.dependencyChecks.create({
      tenantId,
      dependencyId: dep.id,
      status: outcome.status,
      httpStatus: outcome.httpStatus,
      latencyMs: outcome.latencyMs,
      error: outcome.error,
      checkedAt,
      expiresAt: new Date(
        checkedAt.getTime() + this.opts.checkRetentionDays * 86_400_000,
      ),
    });
    const fresh = requireFound(
      await this.db.dependencies.findByTenantAndId(tenantId, dep.id),
    );
    return { dependency: toDependencyDto(fresh), check: toDependencyCheckDto(check) };
  }

  /**
   * Sweep helper: checks every enabled dependency. Individual failures are
   * recorded as UNKNOWN check results — the sweep itself never throws.
   */
  async checkAll(
    tenantId: string,
  ): Promise<{
    checked: number;
    outcomes: DependencyCheckOutcome[];
    summary: Record<HealthStatus, number>;
  }> {
    const dependencies = await this.db.dependencies.listEnabledByTenant(tenantId);
    const outcomes: DependencyCheckOutcome[] = [];
    const summary: Record<HealthStatus, number> = {
      UP: 0,
      DEGRADED: 0,
      DOWN: 0,
      UNKNOWN: 0,
    };
    for (const dep of dependencies) {
      try {
        const outcome = await this.checkDependency(tenantId, dep.id);
        outcomes.push(outcome);
        summary[outcome.check.status] += 1;
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        await this.recordFailureCheck(tenantId, dep.id, error);
        const check = await this.db.dependencyChecks.listByDependency(dep.id, 1);
        outcomes.push({
          dependency: toDependencyDto(
            requireFound(
              await this.db.dependencies.findByTenantAndId(tenantId, dep.id),
            ),
          ),
          check: toDependencyCheckDto(requireFound(check[0])),
        });
        summary.UNKNOWN += 1;
      }
    }
    return { checked: outcomes.length, outcomes, summary };
  }

  /**
   * Records a terminal check failure as an UNKNOWN result without throwing.
   * Used by the worker sweep and the processor so a single broken dependency
   * can never crash the rest of the checks.
   */
  async recordFailureCheck(
    tenantId: string,
    dependencyId: string,
    error: string,
  ): Promise<void> {
    const dep = await this.db.dependencies.findByTenantAndId(tenantId, dependencyId);
    if (!dep) return;
    const checkedAt = new Date();
    await this.db.dependencyChecks.create({
      tenantId,
      dependencyId: dep.id,
      status: "UNKNOWN",
      error,
      checkedAt,
      expiresAt: new Date(
        checkedAt.getTime() + this.opts.checkRetentionDays * 86_400_000,
      ),
    });
    await this.db.dependencies.update(dep.id, {
      lastCheckedAt: checkedAt,
      lastError: error,
    });
  }

  /** Failure history: the most recent checks for one dependency. */
  async failureHistory(
    tenantId: string,
    dependencyId: string,
    limit: number,
  ): Promise<DependencyCheckDTO[]> {
    const dep = requireFound(
      await this.db.dependencies.findByTenantAndId(tenantId, dependencyId),
      "Dependency not found",
    );
    const checks = await this.db.dependencyChecks.listByDependency(dep.id, limit);
    return checks.map(toDependencyCheckDto);
  }

  // -------------------------------------------------------------------------
  // Evaluation
  // -------------------------------------------------------------------------

  private async evaluate(
    dep: DependencyRecord,
  ): Promise<{
    status: HealthStatus;
    httpStatus?: number;
    latencyMs?: number;
    error?: string;
  }> {
    switch (dep.kind) {
      case "INTERNAL_API":
      case "EXTERNAL_ENDPOINT":
        return this.checkHttp(dep);
      case "INTEGRATION":
        return this.checkIntegration(dep, "integration");
      case "DATABASE":
        return dep.integrationId
          ? this.checkIntegration(dep, "database collector")
          : {
              status: "UNKNOWN",
              error: "No authorized database collector is configured for this dependency",
            };
      case "JOB":
        return dep.integrationId
          ? this.checkIntegration(dep, "job integration")
          : {
              status: "UNKNOWN",
              error: "No job health data source is connected for this dependency",
            };
    }
  }

  private async checkHttp(
    dep: DependencyRecord,
  ): Promise<{
    status: HealthStatus;
    httpStatus?: number;
    latencyMs?: number;
    error?: string;
  }> {
    const startedAt = Date.now();
    try {
      const res = await this.opts.http.request(dep.url!, {
        method: dep.checkConfig?.method ?? "GET",
        timeoutMs: dep.checkConfig?.timeoutMs,
      });
      const latencyMs = Date.now() - startedAt;
      const expected = dep.checkConfig?.expectedStatus ?? 200;
      if (res.status === expected) {
        return { status: "UP", httpStatus: res.status, latencyMs };
      }
      const error = `Unexpected HTTP status ${res.status} (expected ${expected})`;
      return res.status >= 500
        ? { status: "DOWN", httpStatus: res.status, latencyMs, error }
        : { status: "DEGRADED", httpStatus: res.status, latencyMs, error };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const message =
        err instanceof ConnectorError
          ? `${err.code}: ${err.message}`
          : err instanceof Error
            ? err.message
            : String(err);
      return { status: "DOWN", latencyMs, error: message };
    }
  }

  private async checkIntegration(
    dep: DependencyRecord,
    label: string,
  ): Promise<{
    status: HealthStatus;
    httpStatus?: number;
    latencyMs?: number;
    error?: string;
  }> {
    if (!dep.integrationId) {
      return { status: "UNKNOWN", error: `No ${label} reference configured` };
    }
    const integration = await this.db.integrations.findByTenantAndId(
      dep.tenantId,
      dep.integrationId,
    );
    if (!integration) {
      return { status: "UNKNOWN", error: `Referenced ${label} no longer exists` };
    }
    if (!integration.enabled) {
      return { status: "DOWN", error: "Integration is disabled" };
    }
    switch (integration.status) {
      case "CONNECTED":
        return { status: "UP" };
      case "CONFIGURATION_ERROR":
        return {
          status: "DOWN",
          error: integration.lastError ?? "Integration configuration error",
        };
      default:
        return { status: "DEGRADED", error: `Integration status: ${integration.status}` };
    }
  }

  /**
   * SSRF guard at registration time: HTTPS only (plain HTTP only toward
   * explicitly-enabled loopback), hostname must be on the allowlist, and the
   * literal hostname is compared — not the resolved address.
   */
  private assertAllowedUrl(url: string): void {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw ApiError.badRequest("Invalid dependency URL");
    }
    if (
      parsed.protocol !== "https:" &&
      !(this.opts.allowLocalhost && parsed.protocol === "http:")
    ) {
      throw ApiError.badRequest(
        `Blocked non-HTTPS dependency URL (SSRF guard): ${parsed.protocol}//${parsed.hostname}`,
      );
    }
    if (!isAllowedHost(parsed.hostname, this.opts.allowedHosts, this.opts.allowLocalhost)) {
      throw ApiError.badRequest(
        `Dependency host is not allowlisted (SSRF guard): ${parsed.hostname}`,
      );
    }
  }
}

export function toDependencyDto(record: DependencyRecord): DependencyDTO {
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    url: record.url,
    host: record.host,
    projectId: record.projectId,
    environmentId: record.environmentId,
    integrationId: record.integrationId,
    dependsOn: record.dependsOn,
    status: record.status,
    consecutiveFailures: record.consecutiveFailures,
    lastCheckedAt: record.lastCheckedAt?.toISOString(),
    lastLatencyMs: record.lastLatencyMs,
    lastError: record.lastError,
    enabled: record.enabled,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function toDependencyCheckDto(record: DependencyCheckRecord): DependencyCheckDTO {
  return {
    id: record.id,
    dependencyId: record.dependencyId,
    status: record.status,
    httpStatus: record.httpStatus,
    latencyMs: record.latencyMs,
    error: record.error,
    checkedAt: record.checkedAt.toISOString(),
  };
}
