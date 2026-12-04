import { beforeEach, describe, expect, it } from "vitest";
import { ClassificationService } from "../../services/classificationService";
import { AuditService } from "../../services/auditService";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";

const TENANT = "tenant-1";
const ACTOR = { id: "user-1", email: "admin@test.org" };

describe("ClassificationService", () => {
  let db: Db;
  let service: ClassificationService;

  beforeEach(() => {
    db = createFakeDb();
    service = new ClassificationService(db, new AuditService(db));
  });

  it("returns platform defaults for a tenant without overrides", async () => {
    const policy = await service.getPolicy(TENANT);
    expect(policy.map((p) => p.level)).toEqual([
      "PUBLIC",
      "INTERNAL",
      "CONFIDENTIAL",
      "RESTRICTED",
    ]);
    expect(policy.find((p) => p.level === "PUBLIC")?.defaultProviderMode).toBe(
      "ENTERPRISE_CLOUD",
    );
    expect(policy.find((p) => p.level === "CONFIDENTIAL")?.defaultProviderMode).toBe(
      "PRIVATE",
    );
    expect(policy.find((p) => p.level === "CONFIDENTIAL")?.allowRawTransfer).toBe(
      false,
    );
    expect(policy.find((p) => p.level === "RESTRICTED")?.defaultProviderMode).toBe(
      "NONE",
    );
    expect(policy.find((p) => p.level === "RESTRICTED")?.allowRawTransfer).toBe(
      false,
    );
  });

  it("merges partial updates over defaults and persists them", async () => {
    const updated = await service.updatePolicy(
      TENANT,
      {
        rules: [
          {
            level: "PUBLIC",
            defaultProviderMode: "HYBRID",
            allowedProviderModes: ["PRIVATE", "ENTERPRISE_CLOUD", "HYBRID"],
            allowRawTransfer: true,
          },
        ],
      },
      ACTOR,
    );
    expect(updated.find((p) => p.level === "PUBLIC")?.defaultProviderMode).toBe(
      "HYBRID",
    );
    // Untouched levels keep their (inherited) defaults.
    expect(updated.find((p) => p.level === "RESTRICTED")?.defaultProviderMode).toBe(
      "NONE",
    );

    const stored = await db.classificationPolicies.findByTenant(TENANT);
    expect(stored).not.toBeNull();
    expect(stored!.rules).toHaveLength(4);
    expect(stored!.updatedBy).toBe(ACTOR.id);
  });

  it("rejects a default provider outside the allowed modes", async () => {
    await expect(
      service.updatePolicy(
        TENANT,
        {
          rules: [
            {
              level: "INTERNAL",
              defaultProviderMode: "NONE",
              allowedProviderModes: ["PRIVATE"],
              allowRawTransfer: false,
            },
          ],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("rejects duplicate levels in one update", async () => {
    await expect(
      service.updatePolicy(
        TENANT,
        {
          rules: [
            {
              level: "PUBLIC",
              defaultProviderMode: "ENTERPRISE_CLOUD",
              allowedProviderModes: ["ENTERPRISE_CLOUD"],
              allowRawTransfer: true,
            },
            {
              level: "PUBLIC",
              defaultProviderMode: "PRIVATE",
              allowedProviderModes: ["PRIVATE"],
              allowRawTransfer: false,
            },
          ],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("isolates policies between tenants", async () => {
    await service.updatePolicy(
      TENANT,
      {
        rules: [
          {
            level: "PUBLIC",
            defaultProviderMode: "HYBRID",
            allowedProviderModes: ["PRIVATE", "ENTERPRISE_CLOUD", "HYBRID"],
            allowRawTransfer: true,
          },
        ],
      },
      ACTOR,
    );
    const other = await service.getPolicy("tenant-2");
    expect(other.find((p) => p.level === "PUBLIC")?.defaultProviderMode).toBe(
      "ENTERPRISE_CLOUD",
    );
    expect(await db.classificationPolicies.findByTenant("tenant-2")).toBeNull();
  });

  it("audits policy updates", async () => {
    await service.updatePolicy(
      TENANT,
      {
        rules: [
          {
            level: "PUBLIC",
            defaultProviderMode: "HYBRID",
            allowedProviderModes: ["PRIVATE", "ENTERPRISE_CLOUD", "HYBRID"],
            allowRawTransfer: true,
          },
        ],
      },
      ACTOR,
    );
    const logs = await db.auditLogs.list(
      TENANT,
      { skip: 0, limit: 10 },
      { action: "policy.classification_updated" },
    );
    expect(logs.total).toBe(1);
  });

  it("resolves the most restrictive classification", () => {
    expect(
      ClassificationService.mostRestrictive(["PUBLIC", "CONFIDENTIAL"]),
    ).toBe("CONFIDENTIAL");
    expect(
      ClassificationService.mostRestrictive(["RESTRICTED", "PUBLIC"]),
    ).toBe("RESTRICTED");
    expect(ClassificationService.mostRestrictive([])).toBeUndefined();
  });
});
