import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "bullmq";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConnectorError } from "@premortem/connectors";
import type { ScanRequest, ScanResultSummary } from "@premortem/connectors";
import {
  EnqueueJob,
  SecurityScanService,
  WorkerSupport,
} from "@premortem/api/worker-support";
import type { SecretStore } from "@premortem/api/worker-support";
import { securityScanProcessor } from "./securityScanProcessor";
import type { CheckoutParams, CheckoutResult } from "./sourceCheckout";
import { resolveScmToken } from "./sourceCheckout";

/**
 * Security scan processor tests (B2): the processor is the ONLY place that
 * runs scanners, so its contract matters — tenant ownership, terminal
 * idempotency, honest failure recording, ingestion gating on COMPLETED and
 * checkout cleanup. Checkout and scan execution are injected doubles
 * (checkout creates a real temp dir so cleanup is verified for real).
 */

const jobOf = (data: Record<string, unknown>): Job =>
  ({ id: "job-1", data }) as unknown as Job;

const pendingScan = {
  id: "scan-1",
  tenantId: "tenant-1",
  scanner: "TRIVY",
  repository: "hemas/payments",
  branch: "main",
  commitSha: "abc123def456",
  trigger: "MANUAL",
  status: "PENDING",
  createdAt: new Date(),
  updatedAt: new Date(),
};

const completedSummary: ScanResultSummary = {
  scanner: "TRIVY",
  outcome: "COMPLETED",
  exitCode: 1,
  startedAt: new Date(),
  finishedAt: new Date(),
  durationMs: 100,
  findings: [
    { ruleId: "CVE-2024-1234", severity: "HIGH", filePath: "package.json", message: "vuln" },
    { ruleId: "CVE-2024-5678", severity: "CRITICAL", filePath: "yarn.lock", message: "vuln" },
  ],
  truncated: false,
};

function makeSupport() {
  const findByTenantAndId = vi.fn();
  const scanUpdate = vi.fn(async () => undefined);
  const artifactCreate = vi.fn(async () => undefined);
  const integrationsList = vi.fn();
  const secretsGet = vi.fn();
  const markStarted = vi.fn(async () => undefined);
  const complete = vi.fn(async () => undefined);
  const markFailed = vi.fn(async () => undefined);
  const enqueue = vi.fn();
  const support = {
    db: {
      securityScans: { findByTenantAndId, update: scanUpdate },
      securityScanArtifacts: { create: artifactCreate },
      integrations: { list: integrationsList },
    } as unknown as WorkerSupport["db"],
    securityScans: {
      markStarted,
      complete,
      markFailed,
    } as unknown as SecurityScanService,
    secrets: { get: secretsGet } as unknown as SecretStore,
    enqueue: enqueue as unknown as EnqueueJob,
  } satisfies Pick<WorkerSupport, "db" | "securityScans" | "secrets" | "enqueue">;
  return {
    support,
    findByTenantAndId,
    scanUpdate,
    artifactCreate,
    integrationsList,
    secretsGet,
    markStarted,
    complete,
    markFailed,
    enqueue,
  };
}

/** Creates a real temp dir per checkout so cleanup assertions are honest. */
const checkoutDirs: string[] = [];
const makeCheckout = (headSha = "def456789abc") =>
  vi.fn(async (_params: CheckoutParams, _token: string | null): Promise<CheckoutResult> => {
    const dir = await mkdtemp(join(tmpdir(), "premortem-test-scan-"));
    checkoutDirs.push(dir);
    return { dir, headSha };
  });

const runScanOk = () => vi.fn(async (_request: ScanRequest) => completedSummary);

const connectedScm = () => ({
  items: [{ id: "int-1", connectorId: "github-scm", enabled: true, status: "CONNECTED" }],
});

beforeEach(() => {
  checkoutDirs.length = 0;
});

afterAll(async () => {
  for (const dir of checkoutDirs) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("securityScanProcessor", () => {
  it("checks out the source, runs the scanner, persists the summary and enqueues ingestion", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(pendingScan);
    mocks.integrationsList.mockResolvedValue(connectedScm());
    mocks.secretsGet.mockResolvedValue("token-abc");
    const checkout = makeCheckout();

    await securityScanProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1" }),
      { checkout, runScan: runScanOk() },
    );

    expect(mocks.markStarted).toHaveBeenCalledWith("scan-1");
    expect(checkout).toHaveBeenCalledWith(
      { repository: "hemas/payments", branch: "main", commitSha: "abc123def456" },
      "token-abc",
    );
    const dir = checkoutDirs[0];
    // Durable ingestion (gap 3): findings are persisted BEFORE completion so
    // a lost ingestion job can always be recovered from the artifact.
    expect(mocks.artifactCreate).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      scanId: "scan-1",
      findings: completedSummary.findings,
      truncated: false,
    });
    expect(mocks.complete).toHaveBeenCalledWith("scan-1", completedSummary);
    expect(mocks.artifactCreate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.complete.mock.invocationCallOrder[0],
    );
    // The queue payload carries ids only — findings live in the artifact.
    expect(mocks.enqueue).toHaveBeenCalledWith({
      queue: "scan-ingestion",
      data: { scanId: "scan-1", tenantId: "tenant-1" },
    });
    // A pinned commit is trusted as-is: no sha overwrite.
    expect(mocks.scanUpdate).not.toHaveBeenCalled();
    // The checkout directory is removed once the scan finishes.
    expect(dir).toBeTruthy();
    expect(existsSync(dir)).toBe(false);
  });

  it("persists the resolved HEAD sha when the scan did not pin a commit", async () => {
    const mocks = makeSupport();
    const unpinned = { ...pendingScan, commitSha: undefined };
    mocks.findByTenantAndId.mockResolvedValue(unpinned);
    mocks.integrationsList.mockResolvedValue(connectedScm());
    mocks.secretsGet.mockResolvedValue("token-abc");
    const checkout = makeCheckout("cafe12345678");

    await securityScanProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1" }),
      { checkout, runScan: runScanOk() },
    );

    expect(mocks.scanUpdate).toHaveBeenCalledWith("scan-1", {
      commitSha: "cafe12345678",
    });
    expect(mocks.scanUpdate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.complete.mock.invocationCallOrder[0],
    );
  });

  it("does not enqueue ingestion when a COMPLETED scan has no findings", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(pendingScan);
    mocks.integrationsList.mockResolvedValue(connectedScm());
    mocks.secretsGet.mockResolvedValue("token-abc");
    const clean: ScanResultSummary = { ...completedSummary, findings: [] };

    await securityScanProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1" }),
      { checkout: makeCheckout(), runScan: vi.fn(async () => clean) },
    );

    expect(mocks.complete).toHaveBeenCalledWith("scan-1", clean);
    expect(mocks.artifactCreate).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("never enqueues ingestion for a non-COMPLETED outcome", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(pendingScan);
    mocks.integrationsList.mockResolvedValue(connectedScm());
    mocks.secretsGet.mockResolvedValue("token-abc");
    const failed: ScanResultSummary = {
      ...completedSummary,
      outcome: "FAILED",
      exitCode: 2,
      findings: [],
      errorMessage: "scanner crashed",
    };

    await securityScanProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1" }),
      { checkout: makeCheckout(), runScan: vi.fn(async () => failed) },
    );

    expect(mocks.complete).toHaveBeenCalledWith("scan-1", failed);
    expect(mocks.artifactCreate).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("rethrows retryable checkout failures so BullMQ retries them", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(pendingScan);
    mocks.integrationsList.mockResolvedValue(connectedScm());
    mocks.secretsGet.mockResolvedValue("token-abc");
    const checkout = vi.fn().mockRejectedValue(
      new ConnectorError("UPSTREAM_ERROR", "clone failed", undefined, true),
    );

    await expect(
      securityScanProcessor(
        mocks.support,
        jobOf({ scanId: "scan-1", tenantId: "tenant-1" }),
        { checkout, runScan: runScanOk() },
      ),
    ).rejects.toBeInstanceOf(ConnectorError);

    expect(mocks.markFailed).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("marks the scan FAILED on non-retryable errors and still cleans the checkout", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(pendingScan);
    mocks.integrationsList.mockResolvedValue(connectedScm());
    mocks.secretsGet.mockResolvedValue("token-abc");
    const checkout = makeCheckout();
    const runScan = vi.fn().mockRejectedValue(new Error("scanner crashed"));

    await securityScanProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1" }),
      { checkout, runScan },
    );

    expect(mocks.markFailed).toHaveBeenCalledWith("scan-1", "scanner crashed");
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(existsSync(checkoutDirs[0])).toBe(false);
  });

  it("ignores scans not owned by the job's tenant", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(null);
    const checkout = makeCheckout();

    await securityScanProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1" }),
      { checkout, runScan: runScanOk() },
    );

    expect(mocks.markStarted).not.toHaveBeenCalled();
    expect(checkout).not.toHaveBeenCalled();
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("never re-runs a terminal scan on re-delivery", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue({ ...pendingScan, status: "COMPLETED" });
    const checkout = makeCheckout();

    await securityScanProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1" }),
      { checkout, runScan: runScanOk() },
    );

    expect(mocks.markStarted).not.toHaveBeenCalled();
    expect(checkout).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("fails fast when no CONNECTED github-scm integration has credentials", async () => {
    const mocks = makeSupport();
    mocks.findByTenantAndId.mockResolvedValue(pendingScan);
    mocks.integrationsList.mockResolvedValue({ items: [] });
    const checkout = makeCheckout();

    await securityScanProcessor(
      mocks.support,
      jobOf({ scanId: "scan-1", tenantId: "tenant-1" }),
      { checkout, runScan: runScanOk() },
    );

    expect(mocks.markFailed).toHaveBeenCalledWith(
      "scan-1",
      "no CONNECTED github-scm integration with credentials — scan aborted",
    );
    expect(checkout).not.toHaveBeenCalled();
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("rejects jobs missing the tenant-scoped payload", async () => {
    const mocks = makeSupport();
    await expect(securityScanProcessor(mocks.support, jobOf({}))).rejects.toThrow(
      /missing scanId/,
    );
  });
});

describe("resolveScmToken", () => {
  it("returns the encrypted credential of the CONNECTED github-scm integration", async () => {
    const db = {
      integrations: {
        list: vi.fn().mockResolvedValue(connectedScm()),
      },
    } as unknown as WorkerSupport["db"];
    const secrets = {
      get: vi.fn().mockResolvedValue("token-abc"),
    } as unknown as SecretStore;

    await expect(resolveScmToken(db, secrets, "tenant-1")).resolves.toBe("token-abc");
    expect(secrets.get).toHaveBeenCalledWith("tenant-1", "integration:int-1", "token");
  });

  it("returns null when no CONNECTED github-scm integration exists", async () => {
    const db = {
      integrations: {
        list: vi.fn().mockResolvedValue({
          items: [
            { id: "int-2", connectorId: "github-ci", enabled: true, status: "CONNECTED" },
            { id: "int-3", connectorId: "github-scm", enabled: true, status: "NOT_CONFIGURED" },
          ],
        }),
      },
    } as unknown as WorkerSupport["db"];
    const secrets = { get: vi.fn() } as unknown as SecretStore;

    await expect(resolveScmToken(db, secrets, "tenant-1")).resolves.toBeNull();
    expect(secrets.get).not.toHaveBeenCalled();
  });
});
