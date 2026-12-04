import { beforeEach, describe, expect, it } from "vitest";
import { MonitoringService } from "../../services/monitoringService";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";

/**
 * Phase 6 Module 1 — monitoring ingestion and derived service health.
 * Ingestion must be tenant-scoped (cross-tenant projects are rejected) and
 * the health snapshot must reflect only real ingested samples.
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

describe("MonitoringService", () => {
  let db: Db;
  let service: MonitoringService;
  let projectId: string;

  beforeEach(async () => {
    db = createFakeDb();
    service = new MonitoringService(db, 90);
    const project = await seedProject(db, TENANT, "PAY");
    projectId = project.id;
  });

  it("ingests samples and derives an UP health snapshot", async () => {
    const result = await service.ingest(TENANT, {
      source: "PUSH",
      events: [
        {
          projectId,
          service: "payments-api",
          metric: "healthcheck",
          value: 1,
          occurredAt: new Date(),
        },
        {
          projectId,
          service: "payments-api",
          metric: "responseTimeMs",
          value: 120,
          occurredAt: new Date(),
        },
        {
          projectId,
          service: "payments-api",
          metric: "errorRate",
          value: 0.4,
          occurredAt: new Date(),
        },
      ],
    });
    expect(result.ingested).toBe(3);

    const health = await service.currentHealth(TENANT, { service: "payments-api" });
    expect(health).toHaveLength(1);
    expect(health[0]).toMatchObject({
      status: "UP",
      projectId,
      service: "payments-api",
      responseTimeP50Ms: 120,
      errorRate: 0.4,
    });

    const history = await service.history(TENANT, { skip: 0, limit: 10 }, {});
    expect(history.total).toBe(3);
  });

  it("rejects ingestion referencing a project outside the tenant", async () => {
    const foreign = await seedProject(db, OTHER_TENANT, "FOREIGN");
    await expect(
      service.ingest(TENANT, {
        source: "PUSH",
        events: [
          {
            projectId: foreign.id,
            service: "payments-api",
            metric: "healthcheck",
            value: 1,
          },
        ],
      }),
    ).rejects.toThrow(/Unknown project/);
    // Nothing was persisted for the caller's tenant.
    const history = await service.history(TENANT, { skip: 0, limit: 10 }, {});
    expect(history.total).toBe(0);
  });

  it("derives DOWN after three failing healthchecks", async () => {
    await service.ingest(TENANT, {
      source: "PUSH",
      events: [
        { projectId, service: "auth-api", metric: "healthcheck", value: 0 },
        { projectId, service: "auth-api", metric: "healthcheck", value: 0 },
        { projectId, service: "auth-api", metric: "healthcheck", value: 0 },
      ],
    });
    const health = await service.currentHealth(TENANT, { service: "auth-api" });
    expect(health[0].status).toBe("DOWN");
  });

  it("tracks availability-based status when no healthchecks exist", async () => {
    await service.ingest(TENANT, {
      source: "PUSH",
      events: [
        { projectId, service: "gateway", metric: "availability", value: 99.95 },
        { projectId, service: "gateway", metric: "availability", value: 99.98 },
      ],
    });
    const health = await service.currentHealth(TENANT, { service: "gateway" });
    expect(health[0].status).toBe("UP");
    expect(health[0].availabilityPercent).toBeCloseTo(99.965, 2);
  });

  it("keeps tenants isolated in the health view", async () => {
    const otherProject = await seedProject(db, OTHER_TENANT, "OTHER");
    await service.ingest(OTHER_TENANT, {
      source: "PUSH",
      events: [{ projectId: otherProject.id, service: "other-api", metric: "healthcheck", value: 1 }],
    });
    await service.ingest(TENANT, {
      source: "PUSH",
      events: [{ projectId, service: "mine", metric: "healthcheck", value: 1 }],
    });

    const mine = await service.currentHealth(TENANT, {});
    expect(mine.map((h) => h.service)).toEqual(["mine"]);
    const theirs = await service.currentHealth(OTHER_TENANT, {});
    expect(theirs.map((h) => h.service)).toEqual(["other-api"]);
  });

  it("reports deployment observability as unavailable (Phase 5 not implemented)", () => {
    const status = service.deploymentStatus();
    expect(status.available).toBe(false);
    expect(status.reason).toMatch(/Phase 5/);
  });
});
