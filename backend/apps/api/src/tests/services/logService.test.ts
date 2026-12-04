import { beforeEach, describe, expect, it } from "vitest";
import { LogService } from "../../services/logService";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";

/**
 * Phase 6 Module 2 — centralized logs. Ingestion must be tenant-scoped,
 * redact sensitive content BEFORE persistence (the stored record is the
 * redacted one) and support request/correlation based investigation.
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

describe("LogService", () => {
  let db: Db;
  let service: LogService;
  let projectId: string;

  beforeEach(async () => {
    db = createFakeDb();
    service = new LogService(db, 30);
    const project = await seedProject(db, TENANT, "PAY");
    projectId = project.id;
  });

  it("ingests structured logs bound to project, service and request ids", async () => {
    const result = await service.ingest(TENANT, {
      source: "PUSH",
      logs: [
        {
          projectId,
          service: "payments-api",
          severity: "ERROR",
          message: "card declined for tx-123",
          requestId: "req-1",
          correlationId: "exec-9",
          fields: { attempt: 2 },
          timestamp: new Date("2026-12-04T10:00:00Z"),
        },
      ],
    });
    expect(result).toEqual({ ingested: 1, redacted: 0 });

    const search = await service.search(TENANT, { skip: 0, limit: 10 }, {});
    expect(search.total).toBe(1);
    expect(search.items[0]).toMatchObject({
      projectId,
      service: "payments-api",
      severity: "ERROR",
      requestId: "req-1",
      correlationId: "exec-9",
      redacted: false,
    });
  });

  it("redacts sensitive content before persistence and flags the entry", async () => {
    const result = await service.ingest(TENANT, {
      source: "PUSH",
      logs: [
        {
          projectId,
          service: "auth",
          severity: "INFO",
          message: "login ok for user@example.com with password=hunter2secret",
          fields: { apiKey: "sk_live_abc123", email: "alice@example.com", ok: true },
        },
      ],
    });
    // The count is redaction hits: the message plus the sensitive
    // structured field each contribute one.
    expect(result.redacted).toBe(2);

    const search = await service.search(TENANT, { skip: 0, limit: 10 }, {});
    const stored = search.items[0];
    expect(stored.redacted).toBe(true);
    expect(stored.message).not.toContain("hunter2secret");
    expect(JSON.stringify(stored.fields)).not.toContain("sk_live_abc123");
    // Non-sensitive content survives.
    expect(stored.fields?.ok).toBe(true);
  });

  it("rejects ingestion referencing a project outside the tenant", async () => {
    const foreign = await seedProject(db, OTHER_TENANT, "FOREIGN");
    await expect(
      service.ingest(TENANT, {
        source: "PUSH",
        logs: [{ projectId: foreign.id, service: "s", severity: "INFO", message: "m" }],
      }),
    ).rejects.toThrow(/Unknown project/);
  });

  it("searches by severity, service and free text", async () => {
    await service.ingest(TENANT, {
      source: "PUSH",
      logs: [
        { projectId, service: "api-a", severity: "INFO", message: "startup complete" },
        { projectId, service: "api-b", severity: "ERROR", message: "timeout talking to db" },
      ],
    });
    const bySeverity = await service.search(TENANT, { skip: 0, limit: 10 }, { severity: "ERROR" });
    expect(bySeverity.total).toBe(1);
    expect(bySeverity.items[0].service).toBe("api-b");

    const byService = await service.search(TENANT, { skip: 0, limit: 10 }, { service: "api-a" });
    expect(byService.total).toBe(1);

    const byText = await service.search(TENANT, { skip: 0, limit: 10 }, { q: "timeout" });
    expect(byText.total).toBe(1);
  });

  it("correlates entries by request id, oldest first", async () => {
    await service.ingest(TENANT, {
      source: "PUSH",
      logs: [
        {
          projectId,
          service: "gateway",
          severity: "INFO",
          message: "request start",
          requestId: "req-7",
          timestamp: new Date("2026-12-04T10:00:00Z"),
        },
        {
          projectId,
          service: "payments-api",
          severity: "ERROR",
          message: "step failed",
          requestId: "req-7",
          timestamp: new Date("2026-12-04T10:00:01Z"),
        },
      ],
    });
    const entries = await service.byRequestId(TENANT, "req-7");
    expect(entries).toHaveLength(2);
    expect(entries[0].service).toBe("gateway");
    expect(entries[1].service).toBe("payments-api");
  });

  it("computes a retention TTL boundary at ingestion", async () => {
    await service.ingest(TENANT, {
      source: "PUSH",
      logs: [{ projectId, service: "s", severity: "INFO", message: "m" }],
    });
    const stored = await db.logs.search(TENANT, { skip: 0, limit: 1 }, {});
    const entry = stored.items[0];
    const expected = new Date(entry.timestamp.getTime() + 30 * 86_400_000);
    expect(entry.expiresAt?.getTime()).toBe(expected.getTime());
  });

  it("keeps tenants isolated in search results", async () => {
    const otherProject = await seedProject(db, OTHER_TENANT, "OTHER");
    await service.ingest(TENANT, {
      source: "PUSH",
      logs: [{ projectId, service: "mine", severity: "INFO", message: "mine" }],
    });
    await service.ingest(OTHER_TENANT, {
      source: "PUSH",
      logs: [{ projectId: otherProject.id, service: "theirs", severity: "INFO", message: "theirs" }],
    });
    const mine = await service.search(TENANT, { skip: 0, limit: 10 }, {});
    expect(mine.items.map((e) => e.service)).toEqual(["mine"]);
    const theirs = await service.search(OTHER_TENANT, { skip: 0, limit: 10 }, {});
    expect(theirs.items.map((e) => e.service)).toEqual(["theirs"]);
  });
});
