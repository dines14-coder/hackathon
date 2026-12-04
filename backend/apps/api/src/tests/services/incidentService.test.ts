import { beforeEach, describe, expect, it } from "vitest";
import { AuditService } from "../../services/auditService";
import {
  IncidentActor,
  IncidentService,
} from "../../services/incidentService";
import { LogService } from "../../services/logService";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";

/**
 * Phase 6 Module 3 — incident management. Covers the strict state machine,
 * timeline recording, evidence/RCA validation and the CONFIRMED vs
 * HYPOTHESIS distinction the UI must render differently.
 */
const TENANT = "tenant-1";
const OTHER_TENANT = "tenant-2";
const ACTOR: IncidentActor = { id: "user-1", email: "ops@test.org", role: "SUPER_ADMIN" };
const SYSTEM: IncidentActor = { id: "system", email: "system@premortem.local", role: "SYSTEM" };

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

describe("IncidentService", () => {
  let db: Db;
  let service: IncidentService;
  let projectId: string;

  beforeEach(async () => {
    db = createFakeDb();
    service = new IncidentService(db, new AuditService(db));
    projectId = (await seedProject(db, TENANT, "PAY")).id;
  });

  it("creates a manual incident with a CREATED timeline event and audit record", async () => {
    const incident = await service.create(
      TENANT,
      {
        title: "Payments API down",
        description: "Customers report declined cards",
        severity: "CRITICAL",
        priority: "P1",
        projectId,
      },
      ACTOR,
    );
    expect(incident.status).toBe("OPEN");
    expect(incident.source).toBe("MANUAL");
    expect(incident.createdBy).toBe(ACTOR.id);
    expect(incident.timeline.map((e) => e.type)).toEqual(["CREATED"]);

    const audits = await db.auditLogs.list(
      TENANT,
      { skip: 0, limit: 10 },
      { action: "incident.created" },
    );
    expect(audits.total).toBe(1);
    expect(audits.items[0].metadata?.source).toBe("MANUAL");
  });

  it("rejects a manual incident referencing another tenant's project", async () => {
    const foreign = await seedProject(db, OTHER_TENANT, "FOREIGN");
    await expect(
      service.create(
        TENANT,
        { title: "Cross tenant", severity: "LOW", priority: "P3", projectId: foreign.id },
        ACTOR,
      ),
    ).rejects.toThrow(/Unknown project/);
  });

  it("walks the lifecycle OPEN → ACKNOWLEDGED → INVESTIGATING → RESOLVED → CLOSED", async () => {
    let incident = await service.create(
      TENANT,
      { title: "API degraded", severity: "HIGH", priority: "P3" },
      ACTOR,
    );
    incident = await service.update(TENANT, incident.id, { status: "ACKNOWLEDGED" }, ACTOR);
    incident = await service.update(TENANT, incident.id, { status: "INVESTIGATING" }, ACTOR);
    expect(incident.resolvedAt).toBeUndefined();
    incident = await service.update(TENANT, incident.id, { status: "RESOLVED" }, ACTOR);
    expect(incident.status).toBe("RESOLVED");
    expect(incident.resolvedAt).toBeTruthy();
    incident = await service.update(TENANT, incident.id, { status: "CLOSED" }, ACTOR);
    expect(incident.status).toBe("CLOSED");
    expect(incident.closedAt).toBeTruthy();
    expect(incident.timeline.map((e) => e.type)).toEqual([
      "CREATED",
      "STATUS_CHANGED",
      "STATUS_CHANGED",
      "RESOLVED",
      "CLOSED",
    ]);
  });

  it("rejects transitions outside the state machine", async () => {
    const incident = await service.create(
      TENANT,
      { title: "API degraded", severity: "HIGH", priority: "P3" },
      ACTOR,
    );
    await expect(
      service.update(TENANT, incident.id, { status: "CLOSED" }, ACTOR),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.update(TENANT, incident.id, { status: "INVESTIGATING" }, ACTOR),
    ).rejects.toThrow(/Invalid transition OPEN → INVESTIGATING/);
  });

  it("assigns an owner and unassigns with timeline events", async () => {
    const user = await db.users.create({
      email: "ops@test.org",
      passwordHash: "x",
      name: "Ops",
      status: "ACTIVE",
    });
    let incident = await service.create(
      TENANT,
      { title: "API degraded", severity: "HIGH", priority: "P3" },
      ACTOR,
    );
    incident = await service.update(TENANT, incident.id, { assigneeId: user.id }, ACTOR);
    expect(incident.assigneeId).toBe(user.id);
    expect(incident.assigneeEmail).toBe("ops@test.org");
    incident = await service.update(TENANT, incident.id, { assigneeId: "" }, ACTOR);
    expect(incident.assigneeId).toBeUndefined();
    expect(incident.timeline.some((e) => e.type === "ASSIGNED")).toBe(true);
  });

  it("rejects an unknown assignee", async () => {
    const incident = await service.create(
      TENANT,
      { title: "API degraded", severity: "HIGH", priority: "P3" },
      ACTOR,
    );
    await expect(
      service.update(TENANT, incident.id, { assigneeId: "user_missing" }, ACTOR),
    ).rejects.toThrow(/Unknown assignee/);
  });

  it("records comments on the timeline and refuses comments after close", async () => {
    let incident = await service.create(
      TENANT,
      { title: "API degraded", severity: "HIGH", priority: "P3" },
      ACTOR,
    );
    incident = await service.addComment(
      TENANT,
      incident.id,
      "Investigating the cache layer",
      ACTOR,
    );
    expect(incident.timeline[incident.timeline.length - 1]).toMatchObject({
      type: "COMMENT",
      message: "Investigating the cache layer",
    });
    await service.update(TENANT, incident.id, { status: "RESOLVED" }, ACTOR);
    await service.update(TENANT, incident.id, { status: "CLOSED" }, ACTOR);
    await expect(
      service.addComment(TENANT, incident.id, "late comment", ACTOR),
    ).rejects.toThrow(/closed incident/);
  });

  it("attaches evidence that exists in the tenant and rejects foreign references", async () => {
    const logs = new LogService(db, 30);
    await logs.ingest(TENANT, {
      source: "PUSH",
      logs: [{ projectId, service: "svc", severity: "ERROR", message: "boom" }],
    });
    const local = (await db.logs.search(TENANT, { skip: 0, limit: 1 }, {})).items[0];

    const foreignProject = await seedProject(db, OTHER_TENANT, "OTHER");
    await logs.ingest(OTHER_TENANT, {
      source: "PUSH",
      logs: [{ projectId: foreignProject.id, service: "svc", severity: "ERROR", message: "theirs" }],
    });
    const foreign = (await db.logs.search(OTHER_TENANT, { skip: 0, limit: 1 }, {})).items[0];

    const incident = await service.create(
      TENANT,
      { title: "API degraded", severity: "HIGH", priority: "P3" },
      ACTOR,
    );
    const withEvidence = await service.addEvidence(
      TENANT,
      incident.id,
      { kind: "LOG", refId: local.id, summary: "stack trace" },
      ACTOR,
    );
    expect(withEvidence.timeline.some((e) => e.type === "EVIDENCE_ADDED")).toBe(true);

    await expect(
      service.addEvidence(TENANT, incident.id, { kind: "LOG", refId: foreign.id }, ACTOR),
    ).rejects.toThrow(/Evidence reference not found in this tenant/);
  });

  it("keeps root causes as HYPOTHESIS until confirmed", async () => {
    const incident = await service.create(
      TENANT,
      { title: "API degraded", severity: "HIGH", priority: "P3" },
      ACTOR,
    );
    let updated = await service.addRootCause(
      TENANT,
      incident.id,
      {
        title: "Cache eviction storm",
        description: "Possibly caused by a cache configuration change",
        type: "HYPOTHESIS",
        evidence: [],
      },
      ACTOR,
    );
    expect(updated.rootCauses).toHaveLength(1);
    expect(updated.rootCauses[0].type).toBe("HYPOTHESIS");

    const rcaId = updated.rootCauses[0].id;
    updated = await service.updateRootCause(
      TENANT,
      incident.id,
      rcaId,
      { type: "CONFIRMED" },
      ACTOR,
    );
    expect(updated.rootCauses[0].type).toBe("CONFIRMED");
    expect(updated.timeline.some((e) => e.type === "ROOT_CAUSE_UPDATED")).toBe(true);

    const audits = await db.auditLogs.list(
      TENANT,
      { skip: 0, limit: 10 },
      { action: "incident.rootcause.added" },
    );
    expect(audits.total).toBe(1);
    expect(audits.items[0].metadata?.type).toBe("HYPOTHESIS");
  });

  it("auto-creates from an alert once and maps severities", async () => {
    const alert = {
      id: "alert-1",
      ruleId: "rule-1",
      severity: "CRITICAL",
      summary: "Payments error rate",
      projectId,
    };
    const first = await service.createFromAlert(TENANT, alert, SYSTEM);
    expect(first).not.toBeNull();
    expect(first!).toMatchObject({ source: "ALERT", severity: "CRITICAL", priority: "P1" });
    expect(first!.alertIds).toEqual(["alert-1"]);

    const second = await service.createFromAlert(TENANT, alert, SYSTEM);
    expect(second).toBeNull();

    const warning = await service.createFromAlert(
      TENANT,
      { ...alert, id: "alert-2", severity: "WARNING" },
      SYSTEM,
    );
    expect(warning).toMatchObject({ severity: "HIGH", priority: "P2" });
  });

  it("keeps tenants isolated", async () => {
    const incident = await service.create(
      TENANT,
      { title: "API degraded", severity: "HIGH", priority: "P3" },
      ACTOR,
    );
    await expect(service.get(OTHER_TENANT, incident.id)).rejects.toThrow(/Incident not found/);
    const list = await service.list(OTHER_TENANT, { skip: 0, limit: 10 }, {});
    expect(list.total).toBe(0);
  });
});
