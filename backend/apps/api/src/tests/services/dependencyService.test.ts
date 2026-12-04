import { beforeEach, describe, expect, it, vi } from "vitest";
import { HttpClient } from "@premortem/connectors";
import { DependencyService } from "../../services/dependencyService";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";

/**
 * Phase 6 Module 4 — dependency health. SSRF guards run at registration and
 * check time; checks are real HTTP/integration evaluations; failure history
 * is append-only with a retention boundary; impact relationships must be
 * tenant-scoped and reject self-reference.
 */
const TENANT = "tenant-1";
const OTHER_TENANT = "tenant-2";

async function seedProject(db: Db, tenantId: string, code: string) {
  return db.projects.create({
    tenantId,
    code,
    name: `${code} project`,
    techStack: [],
    criticality: "MEDIUM",
    status: "ACTIVE",
  });
}

const ok = (status: number): { status: number; headers: Record<string, string>; body: unknown } => ({
  status,
  headers: {},
  body: "",
});

/** create() requires schema-defaulted fields at the service boundary. */
const createDep = (
  service: DependencyService,
  input: Omit<Parameters<DependencyService["create"]>[1], "dependsOn"> & { dependsOn?: string[] },
) => service.create(TENANT, { dependsOn: [], ...input });

describe("DependencyService", () => {
  let db: Db;
  let service: DependencyService;
  let projectId: string;

  const http: HttpClient = { request: vi.fn(async () => ok(200)) };
  const requestMock = vi.mocked(http.request);

  beforeEach(async () => {
    db = createFakeDb();
    requestMock.mockReset();
    requestMock.mockResolvedValue(ok(200));
    service = new DependencyService(db, {
      http,
      allowedHosts: ["api.example.com", "localhost"],
      allowLocalhost: true,
      checkRetentionDays: 90,
    });
    projectId = (await seedProject(db, TENANT, "PAY")).id;
  });

  it("rejects non-HTTPS and non-allowlisted URLs at registration (SSRF guard)", async () => {
    // Production-like strictness: plain HTTP is never allowed.
    const strict = new DependencyService(db, {
      http,
      allowedHosts: ["api.example.com"],
      allowLocalhost: false,
      checkRetentionDays: 90,
    });
    await expect(
      strict.create(TENANT, {
        name: "metrics",
        kind: "EXTERNAL_ENDPOINT",
        url: "http://api.example.com/metrics",
        dependsOn: [],
      }),
    ).rejects.toThrow(/non-HTTPS/);

    await expect(
      strict.create(TENANT, {
        name: "metadata",
        kind: "EXTERNAL_ENDPOINT",
        url: "https://169.254.169.254/latest/meta-data",
        dependsOn: [],
      }),
    ).rejects.toThrow(/allowlist/);

    const created = await createDep(service, {
      name: "billing api",
      kind: "INTERNAL_API",
      url: "https://api.example.com/health",
      projectId,
    });
    expect(created.status).toBe("UNKNOWN");
    expect(created.enabled).toBe(true);
  });

  it("rejects dependencies on unknown or cross-tenant targets and self-reference", async () => {
    const otherProject = await seedProject(db, OTHER_TENANT, "OTHER");
    const foreign = await service.create(OTHER_TENANT, {
      name: "their db",
      dependsOn: [],
      kind: "DATABASE",
      projectId: otherProject.id,
    });
    await expect(
      createDep(service, { name: "mine", kind: "DATABASE", dependsOn: [foreign.id] }),
    ).rejects.toThrow(/Unknown dependency/);

    const mine = await createDep(service, { name: "mine", kind: "DATABASE" });
    await expect(service.update(TENANT, mine.id, { dependsOn: [mine.id] })).rejects.toThrow(
      /cannot depend on itself/,
    );
  });

  it("marks HTTP checks UP with latency and keeps failure counters", async () => {
    const dep = await createDep(service, {
      name: "billing",
      kind: "INTERNAL_API",
      url: "https://api.example.com/health",
    });
    const { dependency, check } = await service.checkDependency(TENANT, dep.id);
    expect(dependency.status).toBe("UP");
    expect(check).toMatchObject({ status: "UP", httpStatus: 200 });
    expect(check.latencyMs).toBeGreaterThanOrEqual(0);
    expect(dependency.lastLatencyMs).toBe(check.latencyMs);
    expect(dependency.consecutiveFailures).toBe(0);
    expect(requestMock).toHaveBeenCalledWith("https://api.example.com/health", expect.any(Object));
  });

  it("records DEGRADED for 4xx and DOWN for 5xx with failure counting", async () => {
    const dep = await createDep(service, {
      name: "billing",
      kind: "INTERNAL_API",
      url: "https://api.example.com/health",
    });

    requestMock.mockResolvedValue(ok(404));
    const degraded = await service.checkDependency(TENANT, dep.id);
    expect(degraded.check.status).toBe("DEGRADED");
    expect(degraded.check.error).toContain("Unexpected HTTP status 404");
    // Degradation is not a hard failure.
    expect(degraded.dependency.consecutiveFailures).toBe(0);

    requestMock.mockResolvedValue(ok(500));
    const down1 = await service.checkDependency(TENANT, dep.id);
    expect(down1.check.status).toBe("DOWN");
    expect(down1.dependency.consecutiveFailures).toBe(1);

    const down2 = await service.checkDependency(TENANT, dep.id);
    expect(down2.dependency.consecutiveFailures).toBe(2);

    requestMock.mockResolvedValue(ok(200));
    const up = await service.checkDependency(TENANT, dep.id);
    expect(up.dependency.consecutiveFailures).toBe(0);
  });

  it("captures transport errors as DOWN", async () => {
    const dep = await createDep(service, {
      name: "billing",
      kind: "INTERNAL_API",
      url: "https://api.example.com/health",
    });
    requestMock.mockRejectedValue(new Error("connect ECONNREFUSED"));
    const { check } = await service.checkDependency(TENANT, dep.id);
    expect(check.status).toBe("DOWN");
    expect(check.error).toContain("ECONNREFUSED");
  });

  it("is honest about DATABASE/JOB dependencies without a collector", async () => {
    const dbDep = await createDep(service, { name: "postgres", kind: "DATABASE" });
    const dbCheck = await service.checkDependency(TENANT, dbDep.id);
    expect(dbCheck.check.status).toBe("UNKNOWN");
    expect(dbCheck.check.error).toContain("No authorized database collector");

    const job = await createDep(service, { name: "nightly etl", kind: "JOB" });
    const jobCheck = await service.checkDependency(TENANT, job.id);
    expect(jobCheck.check.status).toBe("UNKNOWN");
    expect(jobCheck.check.error).toContain("No job health data source");
  });

  it("derives INTEGRATION health from the referenced integration", async () => {
    const integration = await db.integrations.create({
      tenantId: TENANT,
      connectorId: "db-collector",
      name: "prod db",
      category: "MONITORING",
      config: {},
      credentialKeys: [],
      capabilities: [],
      status: "CONNECTED",
      enabled: true,
    });
    const dep = await createDep(service, {
      name: "postgres",
      kind: "DATABASE",
      integrationId: integration.id,
    });
    const up = await service.checkDependency(TENANT, dep.id);
    expect(up.check.status).toBe("UP");

    await db.integrations.update(integration.id, {
      status: "CONFIGURATION_ERROR",
      lastError: "bad key",
    });
    const down = await service.checkDependency(TENANT, dep.id);
    expect(down.check.status).toBe("DOWN");
    expect(down.check.error).toContain("bad key");

    await db.integrations.update(integration.id, { enabled: false });
    const disabled = await service.checkDependency(TENANT, dep.id);
    expect(disabled.check.status).toBe("DOWN");
  });

  it("sweeps only enabled dependencies and appends checks with a retention TTL", async () => {
    const a = await createDep(service, {
      name: "a",
      kind: "INTERNAL_API",
      url: "https://api.example.com/health",
    });
    const b = await createDep(service, {
      name: "b",
      kind: "INTERNAL_API",
      url: "https://api.example.com/health",
    });
    await createDep(service, { name: "c", kind: "DATABASE" });
    await service.update(TENANT, b.id, { enabled: false });

    const result = await service.checkAll(TENANT);
    expect(result.checked).toBe(2);
    expect(result.summary).toMatchObject({ UP: 1, UNKNOWN: 1 });

    const history = await service.failureHistory(TENANT, a.id, 10);
    expect(history).toHaveLength(1);
    const expectedTtl =
      new Date(history[0].checkedAt).getTime() + 90 * 86_400_000;
    const stored = await db.dependencyChecks.listByDependency(a.id, 10);
    expect(stored[0].expiresAt?.getTime()).toBe(expectedTtl);
  });

  it("keeps tenants isolated", async () => {
    const dep = await createDep(service, {
      name: "billing",
      kind: "INTERNAL_API",
      url: "https://api.example.com/health",
    });
    await expect(service.get(OTHER_TENANT, dep.id)).rejects.toThrow(/Dependency not found/);
    await expect(service.checkDependency(OTHER_TENANT, dep.id)).rejects.toThrow(
      /Dependency not found/,
    );
    await expect(service.failureHistory(OTHER_TENANT, dep.id, 10)).rejects.toThrow(
      /Dependency not found/,
    );
  });
});
