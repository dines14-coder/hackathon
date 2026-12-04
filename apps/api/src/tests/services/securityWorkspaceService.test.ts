import { describe, expect, it } from "vitest";
import { ScannerFinding } from "@premortem/connectors";
import { createLogger } from "../../logger";
import { AuditService } from "../../services/auditService";
import { SecurityFindingService } from "../../services/securityFindingService";
import { SecurityWorkspaceService } from "../../services/securityWorkspaceService";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";

createLogger("error");

/**
 * Part B — Security Workspace service tests: products (applications),
 * engagements and the snapshot report. Everything is tenant-scoped, audited
 * and computes roll-ups from persisted scans/findings only.
 */
function makeServices(db: Db) {
  const audit = new AuditService(db);
  return {
    workspace: new SecurityWorkspaceService(db, audit),
    findings: new SecurityFindingService(db, audit),
  };
}

async function seedProduct(
  db: Db,
  tenantId: string,
  overrides: Partial<Parameters<Db["securityProducts"]["create"]>[0]> = {},
) {
  return db.securityProducts.create({
    tenantId,
    name: "Payments API",
    businessCriticality: "HIGH",
    tags: [],
    status: "ACTIVE",
    ...overrides,
  });
}

async function seedUser(db: Db, tenantId: string, email: string) {
  const user = await db.users.create({
    email,
    passwordHash: "not-a-real-hash",
    name: email,
    status: "ACTIVE",
  });
  await db.memberships.create({ userId: user.id, tenantId, role: "DEVELOPER" });
  return user;
}

async function seedScanWithFindings(
  db: Db,
  workspace: ReturnType<typeof makeServices>["workspace"],
  findings: ReturnType<typeof makeServices>["findings"],
  tenantId: string,
  repository: string,
  engagementId?: string,
) {
  const scan = await db.securityScans.create({
    tenantId,
    scanner: "TRIVY",
    repository,
    branch: "main",
    commitSha: "abc123def456",
    trigger: "MANUAL",
    status: "COMPLETED",
    outcome: "COMPLETED",
    findingsCount: 0,
    severityCounts: {},
    engagementId,
  });
  const scannerFindings: ScannerFinding[] = [
    { ruleId: "CVE-2024-1234", severity: "HIGH", filePath: "package.json", line: 1, message: "vuln" },
    { ruleId: "CVE-2024-5678", severity: "CRITICAL", filePath: "yarn.lock", line: 2, message: "vuln" },
  ];
  await findings.ingest(tenantId, scan.id, scannerFindings);
  return scan;
}

describe("SecurityWorkspaceService products", () => {
  it("creates a product with safe defaults and audits the event", async () => {
    const db = createFakeDb();
    const { workspace } = makeServices(db);

    const dto = await workspace.createProduct(
      "tenant-1",
      { name: "Web Portal" },
      { id: "user-1", email: "sec@test.org" },
    );
    expect(dto.name).toBe("Web Portal");
    expect(dto.businessCriticality).toBe("MEDIUM");
    expect(dto.status).toBe("ACTIVE");
    expect(dto.tags).toEqual([]);
    expect(dto.openFindings).toBe(0);
    expect(dto.engagementCount).toBe(0);

    const { items } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.product.created" },
    );
    expect(items).toHaveLength(1);
    expect(items[0].resourceId).toBe(dto.id);
  });

  it("rejects a projectId outside the tenant", async () => {
    const db = createFakeDb();
    const { workspace } = makeServices(db);
    const other = await db.projects.create({
      tenantId: "tenant-2",
      code: "OTH",
      name: "Other",
      techStack: [],
      criticality: "LOW",
      status: "ACTIVE",
    });

    await expect(
      workspace.createProduct(
        "tenant-1",
        { name: "X", projectId: other.id },
        { id: "u", email: "u@t.org" },
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("lists products with filters and computed roll-ups", async () => {
    const db = createFakeDb();
    const { workspace, findings } = makeServices(db);
    const product = await seedProduct(db, "tenant-1", { repository: "hemas/payments" });
    await seedScanWithFindings(db, workspace, findings, "tenant-1", "hemas/payments");
    await db.securityProducts.create({
      tenantId: "tenant-1",
      name: "Archived Tool",
      businessCriticality: "LOW",
      tags: [],
      status: "INACTIVE",
    });
    await db.securityProducts.create({
      tenantId: "tenant-2",
      name: "Other tenant product",
      businessCriticality: "LOW",
      tags: [],
      status: "ACTIVE",
    });

    const all = await workspace.listProducts("tenant-1", { skip: 0, limit: 10 }, {});
    expect(all.total).toBe(2); // tenant-2's product never leaks

    const filtered = await workspace.listProducts(
      "tenant-1",
      { skip: 0, limit: 10 },
      { q: "payments" },
    );
    expect(filtered.total).toBe(1);
    expect(filtered.items[0].id).toBe(product.id);
    expect(filtered.items[0].openFindings).toBe(2);

    const active = await workspace.listProducts(
      "tenant-1",
      { skip: 0, limit: 10 },
      { status: "ACTIVE" },
    );
    expect(active.total).toBe(1);
  });

  it("updates product fields and status with an audit trail", async () => {
    const db = createFakeDb();
    const { workspace } = makeServices(db);
    const product = await seedProduct(db, "tenant-1");

    const dto = await workspace.updateProduct(
      "tenant-1",
      product.id,
      { description: "Updated", tags: ["payments"], status: "INACTIVE" },
      { id: "user-1", email: "sec@test.org" },
    );
    expect(dto.description).toBe("Updated");
    expect(dto.tags).toEqual(["payments"]);
    expect(dto.status).toBe("INACTIVE");

    const { items } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.product.updated" },
    );
    expect(items).toHaveLength(1);
  });

  it("blocks deletion of products that still have engagements", async () => {
    const db = createFakeDb();
    const { workspace } = makeServices(db);
    const product = await seedProduct(db, "tenant-1");
    await workspace.createEngagement(
      "tenant-1",
      { productId: product.id, name: "Q4 assessment" },
      { id: "user-1", email: "sec@test.org" },
    );

    await expect(
      workspace.deleteProduct("tenant-1", product.id, { id: "user-1", email: "sec@test.org" }),
    ).rejects.toMatchObject({ status: 400 });

    // After the engagement is gone the product deletes cleanly.
    const { items: engagements } = await workspace.listEngagements(
      "tenant-1",
      { skip: 0, limit: 10 },
      { productId: product.id },
    );
    await workspace.deleteEngagement("tenant-1", engagements[0].id, {
      id: "user-1",
      email: "sec@test.org",
    });
    await workspace.deleteProduct("tenant-1", product.id, {
      id: "user-1",
      email: "sec@test.org",
    });
    await expect(workspace.getProduct("tenant-1", product.id)).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("SecurityWorkspaceService engagements", () => {
  it("creates an engagement inheriting the product repository, defaults to PLANNED", async () => {
    const db = createFakeDb();
    const { workspace } = makeServices(db);
    const product = await seedProduct(db, "tenant-1", { repository: "hemas/payments" });

    const dto = await workspace.createEngagement(
      "tenant-1",
      { productId: product.id, name: "Q4 assessment" },
      { id: "user-1", email: "sec@test.org" },
    );
    expect(dto.status).toBe("PLANNED");
    expect(dto.repository).toBe("hemas/payments");
    expect(dto.scanCount).toBe(0);
    expect(dto.openFindings).toBe(0);

    const { items } = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "security.engagement.created" },
    );
    expect(items).toHaveLength(1);
  });

  it("rejects unknown products, cross-tenant products and inactive products", async () => {
    const db = createFakeDb();
    const { workspace } = makeServices(db);
    const inactive = await seedProduct(db, "tenant-1", { status: "INACTIVE" });
    const otherTenant = await seedProduct(db, "tenant-2");

    await expect(
      workspace.createEngagement(
        "tenant-1",
        { productId: "missing", name: "X" },
        { id: "u", email: "u@t.org" },
      ),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      workspace.createEngagement(
        "tenant-1",
        { productId: otherTenant.id, name: "X" },
        { id: "u", email: "u@t.org" },
      ),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      workspace.createEngagement(
        "tenant-1",
        { productId: inactive.id, name: "X" },
        { id: "u", email: "u@t.org" },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("validates the engagement lead is an active tenant member and dates are ordered", async () => {
    const db = createFakeDb();
    const { workspace } = makeServices(db);
    const product = await seedProduct(db, "tenant-1");
    const outsider = await db.users.create({
      email: "outsider@test.org",
      passwordHash: "not-a-real-hash",
      name: "Outsider",
      status: "ACTIVE",
    });
    const member = await seedUser(db, "tenant-1", "member@test.org");

    await expect(
      workspace.createEngagement(
        "tenant-1",
        { productId: product.id, name: "X", leadUserId: outsider.id },
        { id: "u", email: "u@t.org" },
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      workspace.createEngagement(
        "tenant-1",
        {
          productId: product.id,
          name: "X",
          startDate: "2026-12-10",
          endDate: "2026-12-01",
        },
        { id: "u", email: "u@t.org" },
      ),
    ).rejects.toMatchObject({ status: 400 });

    const ok = await workspace.createEngagement(
      "tenant-1",
      { productId: product.id, name: "X", leadUserId: member.id },
      { id: "u", email: "u@t.org" },
    );
    expect(ok.leadUserId).toBe(member.id);
  });

  it("lists engagements by product with scan and open-finding roll-ups", async () => {
    const db = createFakeDb();
    const { workspace, findings } = makeServices(db);
    const product = await seedProduct(db, "tenant-1", { repository: "hemas/payments" });
    const engagement = await workspace.createEngagement(
      "tenant-1",
      { productId: product.id, name: "Q4 assessment" },
      { id: "user-1", email: "sec@test.org" },
    );
    await seedScanWithFindings(
      db,
      workspace,
      findings,
      "tenant-1",
      "hemas/payments",
      engagement.id,
    );

    const listed = await workspace.listEngagements(
      "tenant-1",
      { skip: 0, limit: 10 },
      { productId: product.id },
    );
    expect(listed.total).toBe(1);
    expect(listed.items[0].scanCount).toBe(1);
    expect(listed.items[0].openFindings).toBe(2);

    const detail = await workspace.getEngagement("tenant-1", engagement.id);
    expect(detail.openFindings).toBe(2);
    expect(detail.status).toBe("PLANNED");
  });

  it("blocks deletion of engagements that hold scans", async () => {
    const db = createFakeDb();
    const { workspace, findings } = makeServices(db);
    const product = await seedProduct(db, "tenant-1", { repository: "hemas/payments" });
    const engagement = await workspace.createEngagement(
      "tenant-1",
      { productId: product.id, name: "Q4 assessment" },
      { id: "user-1", email: "sec@test.org" },
    );
    await seedScanWithFindings(
      db,
      workspace,
      findings,
      "tenant-1",
      "hemas/payments",
      engagement.id,
    );

    await expect(
      workspace.deleteEngagement("tenant-1", engagement.id, {
        id: "user-1",
        email: "sec@test.org",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });
});

describe("SecurityWorkspaceService report", () => {
  it("snapshots products, engagements, findings and scans from persisted data", async () => {
    const db = createFakeDb();
    const tenant = await db.tenants.create({ name: "Acme Corp", slug: "acme" });
    const { workspace, findings } = makeServices(db);
    const product = await seedProduct(db, tenant.id, { repository: "hemas/payments" });
    const engagement = await workspace.createEngagement(
      tenant.id,
      { productId: product.id, name: "Q4 assessment" },
      { id: "user-1", email: "sec@test.org" },
    );
    await workspace.updateEngagement(
      tenant.id,
      engagement.id,
      { status: "ACTIVE" },
      { id: "user-1", email: "sec@test.org" },
    );
    await seedScanWithFindings(db, workspace, findings, tenant.id, "hemas/payments", engagement.id);
    await db.securityScans.create({
      tenantId: tenant.id,
      scanner: "SEMGREP_SAST",
      repository: "hemas/payments",
      trigger: "MANUAL",
      status: "FAILED",
      outcome: "FAILED",
    });

    const report = await workspace.report(tenant.id);
    expect(report.tenantName).toBe("Acme Corp");
    expect(report.products).toEqual({ total: 1, active: 1 });
    expect(report.engagements).toEqual({ total: 1, active: 1 });
    expect(report.findings.total).toBe(2);
    expect(report.findings.open).toBe(2);
    expect(report.findings.bySeverity).toEqual({ HIGH: 1, CRITICAL: 1 });
    expect(report.findings.byScanner).toEqual({ TRIVY: 2 });
    expect(report.findings.topRepositories).toEqual([
      { repository: "hemas/payments", openFindings: 2 },
    ]);
    expect(report.scans).toEqual({ total: 2, failed30d: 1, running: 0 });

    // Other tenants see an empty snapshot.
    const empty = await workspace.report("tenant-2");
    expect(empty.products.total).toBe(0);
    expect(empty.findings.total).toBe(0);
    expect(empty.scans.total).toBe(0);
  });
});
