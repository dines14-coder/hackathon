import { describe, expect, it, vi } from "vitest";
import type {
  SecurityFindingService,
  SecurityNotificationService,
  WorkerSupport,
} from "@premortem/api/worker-support";
import { runRetentionSweeps } from "./retentionSweeps";

/**
 * Retention sweep tests (B9): the daily cleanup loop is tenant-scoped,
 * skips inactive tenants, isolates per-tenant failures and never purges
 * without delegating to the audited service methods.
 */
function stubSupport(overrides: {
  tenants?: Partial<WorkerSupport["db"]["tenants"]>;
  securityFindings?: Partial<SecurityFindingService>;
  notifications?: Partial<SecurityNotificationService>;
}) {
  return {
    db: {
      tenants: {
        list: vi.fn(),
        ...overrides.tenants,
      },
    } as unknown as WorkerSupport["db"],
    securityFindings: {
      purgeRetention: vi.fn().mockResolvedValue(0),
      ...overrides.securityFindings,
    } as unknown as SecurityFindingService,
    notifications: {
      purgeRetention: vi.fn().mockResolvedValue(0),
      ...overrides.notifications,
    } as unknown as SecurityNotificationService,
  };
}

const activeTenant = {
  id: "tenant-1",
  name: "OrgA",
  slug: "orga",
  status: "ACTIVE",
  createdAt: new Date(),
};

describe("runRetentionSweeps", () => {
  it("purges findings and notifications for every ACTIVE tenant", async () => {
    const securityFindings = {
      purgeRetention: vi.fn().mockResolvedValue(3),
    };
    const notifications = {
      purgeRetention: vi.fn().mockResolvedValue(2),
    };
    const support = stubSupport({
      tenants: {
        list: vi.fn().mockResolvedValue({
          items: [activeTenant, { ...activeTenant, id: "tenant-2", status: "SUSPENDED" }],
          total: 2,
        }),
      },
      securityFindings,
      notifications,
    });

    const result = await runRetentionSweeps(support, {
      findingsRetentionDays: 90,
      notificationRetentionDays: 30,
    });

    expect(result).toEqual({
      findingsPurged: 3,
      notificationsPurged: 2,
      tenantsSwept: 1, // the SUSPENDED tenant is skipped
    });
    // Cutoffs are computed from the configured retention windows.
    const findingsCutoff = securityFindings.purgeRetention.mock.calls[0][1] as Date;
    const notificationsCutoff = notifications.purgeRetention.mock.calls[0][1] as Date;
    expect(findingsCutoff.getTime()).toBeLessThan(
      Date.now() - 89 * 24 * 60 * 60 * 1000,
    );
    expect(notificationsCutoff.getTime()).toBeLessThan(
      Date.now() - 29 * 24 * 60 * 60 * 1000,
    );
    expect(securityFindings.purgeRetention).toHaveBeenCalledTimes(1);
  });

  it("isolates per-tenant purge failures so one tenant cannot stop the sweep", async () => {
    const securityFindings = {
      purgeRetention: vi
        .fn()
        .mockRejectedValueOnce(new Error("mongo hiccup"))
        .mockResolvedValueOnce(1),
    };
    const support = stubSupport({
      tenants: {
        list: vi.fn().mockResolvedValue({
          items: [
            activeTenant,
            { ...activeTenant, id: "tenant-2", name: "OrgB", slug: "orgb" },
          ],
          total: 2,
        }),
      },
      securityFindings,
    });

    const result = await runRetentionSweeps(support, {
      findingsRetentionDays: 90,
      notificationRetentionDays: 30,
    });

    expect(securityFindings.purgeRetention).toHaveBeenCalledTimes(2);
    expect(result.findingsPurged).toBe(1);
    expect(result.tenantsSwept).toBe(2);
  });

  it("handles a tenant-list failure by rethrowing for the caller", async () => {
    const support = stubSupport({
      tenants: {
        list: vi.fn().mockRejectedValue(new Error("db down")),
      },
    });

    await expect(
      runRetentionSweeps(support, {
        findingsRetentionDays: 90,
        notificationRetentionDays: 30,
      }),
    ).rejects.toThrow(/db down/);
  });
});
