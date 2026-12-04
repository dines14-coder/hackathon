import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextFunction, Request, Response } from "express";
import { Permission, Role, permissionsForRoles } from "@premortem/shared";
import { projectAccess, requirePermission } from "../../middleware/authorize";
import { AuthContext } from "../../middleware/requestContext";
import { Db } from "../../repos";
import { AuditService } from "../../services/auditService";
import { createFakeDb } from "../helpers/fakeDb";

/** Authorization denials are audited fire-and-forget; wait one tick. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

function ctx(role: Role, tenantId: string): AuthContext {
  return {
    userId: "user-1",
    email: "user@test.org",
    tenantId,
    role,
    sessionId: "session-1",
    permissions: permissionsForRoles([role]),
  };
}

function reqWith(
  auth: AuthContext | undefined,
  params: Record<string, string> = {},
): Request {
  return { auth, params, path: "/api/v1/test" } as unknown as Request;
}

const nextOf = () => vi.fn() as unknown as NextFunction;

describe("requirePermission", () => {
  let db: Db;
  let audit: AuditService;

  beforeEach(() => {
    db = createFakeDb();
    audit = new AuditService(db);
  });

  it("allows callers holding the permission", () => {
    const next = nextOf();
    requirePermission(audit, "project:write")(
      reqWith(ctx("ORG_ADMIN", "tenant-1")),
      {} as Response,
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it("rejects callers without it (403) and audits the denial", async () => {
    const next = nextOf();
    requirePermission(audit, "user:manage")(
      reqWith(ctx("VIEWER", "tenant-1")),
      {} as Response,
      next,
    );
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ status: 403, code: "FORBIDDEN" }),
    );
    await flush();
    const logs = await db.auditLogs.list(
      "tenant-1",
      { skip: 0, limit: 10 },
      { action: "authorization.denied" },
    );
    expect(logs.total).toBe(1);
    expect(logs.items[0].outcome).toBe("DENIED");
  });

  it("rejects unauthenticated requests (401)", () => {
    const next = nextOf();
    requirePermission(audit, "project:read")(
      reqWith(undefined),
      {} as Response,
      next,
    );
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ status: 401, code: "UNAUTHORIZED" }),
    );
  });
});

describe("projectAccess", () => {
  let db: Db;
  let audit: AuditService;
  let tenant1: string;
  let tenant2: string;

  beforeEach(async () => {
    db = createFakeDb();
    audit = new AuditService(db);
    tenant1 = (await db.tenants.create({ name: "Tenant One", slug: "tenant-one" })).id;
    tenant2 = (await db.tenants.create({ name: "Tenant Two", slug: "tenant-two" })).id;
  });

  const seedProject = (tenantId: string) =>
    db.projects.create({
      tenantId,
      code: "PAY",
      name: "Payments",
      techStack: [],
      criticality: "MEDIUM",
      status: "ACTIVE",
    });

  it("allows organization-level permission", async () => {
    const project = await seedProject(tenant1);
    const next = nextOf();
    await projectAccess(db, audit, "project:write")(
      reqWith(ctx("ORG_ADMIN", tenant1), { projectId: project.id }),
      {} as Response,
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it("resolves cross-tenant projects to 404 (no existence leak)", async () => {
    const project = await seedProject(tenant1);
    const next = nextOf();
    await projectAccess(db, audit, "project:write")(
      reqWith(ctx("ORG_ADMIN", tenant2), { projectId: project.id }),
      {} as Response,
      next,
    );
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ status: 404, code: "NOT_FOUND" }),
    );
  });

  it("grants access through a project-membership role", async () => {
    const project = await seedProject(tenant1);
    await db.projectMemberships.create({
      userId: "user-1",
      projectId: project.id,
      role: "PROJECT_ADMIN",
    });
    const next = nextOf();
    await projectAccess(db, audit, "project:write")(
      reqWith(ctx("VIEWER", tenant1), { projectId: project.id }),
      {} as Response,
      next,
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledWith();
  });

  it("denies when neither org nor project membership grants the permission", async () => {
    const project = await seedProject(tenant1);
    const next = nextOf();
    await projectAccess(db, audit, "project:write")(
      reqWith(ctx("VIEWER", tenant1), { projectId: project.id }),
      {} as Response,
      next,
    );
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ status: 403, code: "FORBIDDEN" }),
    );
    await flush();
    const logs = await db.auditLogs.list(
      tenant1,
      { skip: 0, limit: 10 },
      { action: "authorization.denied" },
    );
    expect(logs.total).toBe(1);
    expect(logs.items[0].resourceId).toBe(project.id);
  });

  it("rejects a missing projectId (400)", async () => {
    const next = nextOf();
    await projectAccess(db, audit, "project:write")(
      reqWith(ctx("ORG_ADMIN", tenant1)),
      {} as Response,
      next,
    );
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ status: 400, code: "BAD_REQUEST" }),
    );
  });
});

// Guard: every permission used by the middleware is part of the shared matrix.
describe("permission matrix sanity", () => {
  it("covers the permissions exercised by middleware", () => {
    const required: Permission[] = ["project:write", "project:read", "user:manage"];
    for (const perm of required) {
      expect(permissionsForRoles(["SUPER_ADMIN"]).has(perm)).toBe(true);
    }
  });
});
