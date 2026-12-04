import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import type { Express } from "express";
import { createApp, AppServices } from "../../app";
import { createLogger } from "../../logger";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";
import { PipelineDefinitionDTO } from "@premortem/shared";

const PASSWORD = "Passw0rd!Secure1";
createLogger("error");

const agent = (app: Express) => request.agent(app);

/** A simple two-stage definition that can pass publish-time validation. */
const validDefinition = (providers: { scm?: string; ci: string }): PipelineDefinitionDTO => ({
  stages: [
    {
      id: "checkout",
      name: "Checkout source",
      type: "SCM_CHECKOUT",
      provider: providers.scm,
      config: {},
    },
    { id: "build", name: "Build & test", type: "BUILD", provider: providers.ci, config: {} },
  ],
  connections: [{ from: "checkout", to: "build" }],
});

describe("Pipeline Studio API (Phase 2, Task 4)", () => {
  let db: Db;
  let app: Express;
  let services: AppServices;
  let api: ReturnType<typeof agent>;
  let tenantId = "";
  const state = {
    accessToken: "",
    csrfToken: "",
    pipelineId: "",
    publishedPipelineId: "",
  };

  const auth = () => ({ Authorization: `Bearer ${state.accessToken}` });

  beforeAll(() => {
    db = createFakeDb();
    const created = createApp({ db, config: testConfig() });
    app = created.app;
    services = created.services;
    api = agent(app);
  });

  it("registers the first user as Super Admin", async () => {
    const res = await api
      .post("/api/v1/auth/register")
      .send({ name: "Admin User", email: "admin@test.org", password: PASSWORD })
      .expect(201);
    state.accessToken = res.body.accessToken as string;
    state.csrfToken = res.body.csrfToken as string;
    tenantId = (res.body.tenants as { id: string }[])[0].id;
  });

  /** Real persisted integrations so publish-time provider checks can run. */
  const seedProviders = async () => {
    await db.integrations.create({
      tenantId,
      connectorId: "gh-scm",
      name: "GitHub SCM",
      category: "SCM",
      config: {},
      credentialKeys: ["token"],
      capabilities: ["scm.repositories.read", "scm.webhooks.push"],
      status: "CONNECTED",
      enabled: true,
    });
    await db.integrations.create({
      tenantId,
      connectorId: "gh-ci",
      name: "GitHub CI",
      category: "CI",
      config: {},
      credentialKeys: ["token"],
      capabilities: ["ci.runs.read", "ci.workflows.trigger"],
      status: "CONNECTED",
      enabled: true,
    });
    await db.integrations.create({
      tenantId,
      connectorId: "gh-ci-disabled",
      name: "Disabled CI",
      category: "CI",
      config: {},
      credentialKeys: ["token"],
      capabilities: ["ci.runs.read"],
      status: "DISABLED",
      enabled: false,
    });
  };

  describe("pipeline lifecycle", () => {
    it("creates a pipeline as a DRAFT at version 0 with audit", async () => {
      await seedProviders();
      const res = await api
        .post("/api/v1/pipelines")
        .set(auth())
        .send({
          name: "Release pipeline",
          description: "Build + deploy",
          definition: validDefinition({ scm: "gh-scm", ci: "gh-ci" }),
          triggers: [{ type: "MANUAL" }],
        })
        .expect(201);
      const body = res.body as Record<string, unknown>;
      expect(body.status).toBe("DRAFT");
      expect(body.version).toBe(0);
      expect((body.definition as PipelineDefinitionDTO).stages).toHaveLength(2);
      state.pipelineId = body.id as string;

      const audit = await api
        .get("/api/v1/audit?action=pipeline.created")
        .set(auth())
        .expect(200);
      expect(audit.body.total).toBeGreaterThanOrEqual(1);
    });

    it("lists pipelines and filters by status", async () => {
      const list = await api.get("/api/v1/pipelines").set(auth()).expect(200);
      expect(list.body.total).toBe(1);
      expect(list.body.items[0].id).toBe(state.pipelineId);

      const drafts = await api
        .get("/api/v1/pipelines?status=DRAFT")
        .set(auth())
        .expect(200);
      expect(drafts.body.total).toBe(1);
      const published = await api
        .get("/api/v1/pipelines?status=PUBLISHED")
        .set(auth())
        .expect(200);
      expect(published.body.total).toBe(0);
    });

    it("updates metadata without bumping the version", async () => {
      const res = await api
        .patch(`/api/v1/pipelines/${state.pipelineId}`)
        .set(auth())
        .send({ name: "Release pipeline v2" })
        .expect(200);
      expect(res.body.name).toBe("Release pipeline v2");
      expect(res.body.version).toBe(0);
      expect(res.body.status).toBe("DRAFT");
    });

    it("rejects unknown pipeline ids with 404 and unknown routes", async () => {
      await api.get("/api/v1/pipelines/does-not-exist").set(auth()).expect(404);
      await api.patch("/api/v1/pipelines/does-not-exist").set(auth()).send({ name: "X" }).expect(404);
    });
  });

  describe("builder validation preview", () => {
    it("reports structural problems: cycles, unreachable stages, duplicate ids", async () => {
      const cycle = await api
        .post("/api/v1/pipelines/validate")
        .set(auth())
        .send({
          definition: {
            stages: [
              { id: "a", name: "A", type: "BUILD" },
              { id: "b", name: "B", type: "BUILD" },
            ],
            connections: [
              { from: "a", to: "b" },
              { from: "b", to: "a" },
            ],
          },
        })
        .expect(200);
      expect(cycle.body.valid).toBe(false);
      expect(
        (cycle.body.issues as { code: string }[]).map((i) => i.code),
      ).toContain("circular_dependency");

      const detached = await api
        .post("/api/v1/pipelines/validate")
        .set(auth())
        .send({
          definition: {
            // Entry a → b, plus a disconnected c ⇆ d cycle: c and d have
            // incoming edges, so exactly one entry stage remains and the
            // reachability check must flag the orphaned cycle.
            stages: [
              { id: "a", name: "A", type: "BUILD" },
              { id: "b", name: "B", type: "BUILD" },
              { id: "c", name: "C", type: "BUILD" },
              { id: "d", name: "D", type: "BUILD" },
            ],
            connections: [
              { from: "a", to: "b" },
              { from: "c", to: "d" },
              { from: "d", to: "c" },
            ],
          },
        })
        .expect(200);
      const detachedCodes = (detached.body.issues as { code: string }[]).map((i) => i.code);
      expect(detachedCodes).toContain("unreachable_stage");
      expect(detachedCodes).toContain("circular_dependency");

      const dupes = await api
        .post("/api/v1/pipelines/validate")
        .set(auth())
        .send({
          definition: {
            stages: [
              { id: "x", name: "X", type: "BUILD" },
              { id: "x", name: "X2", type: "BUILD" },
            ],
            connections: [],
          },
        })
        .expect(200);
      expect(
        (dupes.body.issues as { code: string }[]).map((i) => i.code),
      ).toContain("duplicate_stage_id");
    });

    it("flags unavailable stage types even in the preview", async () => {
      const res = await api
        .post("/api/v1/pipelines/validate")
        .set(auth())
        .send({
          definition: {
            stages: [{ id: "assess", name: "Pre-mortem assessment", type: "PRE_MORTEM_ASSESSMENT" }],
            connections: [],
          },
        })
        .expect(200);
      expect(
        (res.body.issues as { code: string }[]).map((i) => i.code),
      ).toContain("stage_unavailable");
    });
  });

  describe("publish-time validation against real integrations", () => {
    const createAndTryPublish = async (definition: PipelineDefinitionDTO) => {
      const created = await api
        .post("/api/v1/pipelines")
        .set(auth())
        .send({ name: "Candidate", definition })
        .expect(201);
      const res = await api
        .post(`/api/v1/pipelines/${created.body.id}/publish`)
        .set(auth());
      return { created, res };
    };

    it("publishes a valid definition, bumps the version and snapshots it", async () => {
      const { res } = await createAndTryPublish(validDefinition({ scm: "gh-scm", ci: "gh-ci" }));
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("PUBLISHED");
      expect(res.body.version).toBe(1);
      state.publishedPipelineId = res.body.id as string;

      // Immutable snapshot persisted with the exact published definition.
      const history = await api
        .get(`/api/v1/pipelines/${state.publishedPipelineId}/versions`)
        .set(auth())
        .expect(200);
      expect(history.body.total).toBe(1);
      expect(history.body.items[0].version).toBe(1);
      expect(history.body.items[0].definition.stages).toHaveLength(2);

      const audit = await api
        .get("/api/v1/audit?action=pipeline.published")
        .set(auth())
        .expect(200);
      expect(audit.body.total).toBeGreaterThanOrEqual(1);
    });

    it("returns the definition to DRAFT when a published pipeline is edited", async () => {
      const res = await api
        .patch(`/api/v1/pipelines/${state.publishedPipelineId}`)
        .set(auth())
        .send({ definition: validDefinition({ scm: "gh-scm", ci: "gh-ci" }) })
        .expect(200);
      expect(res.body.status).toBe("DRAFT");
      expect(res.body.version).toBe(1); // edits never bump; only publishes do
    });

    it("rejects unavailable stage types at publish (no silent skipping)", async () => {
      const { res } = await createAndTryPublish({
        stages: [
          { id: "checkout", name: "Checkout", type: "SCM_CHECKOUT", provider: "gh-scm", config: {} },
          { id: "assess", name: "Assessment", type: "PRE_MORTEM_ASSESSMENT", config: {} },
        ],
        connections: [{ from: "checkout", to: "assess" }],
      });
      expect(res.status).toBe(400);
      expect((res.body.error.details.issues as { code: string }[]).map((i) => i.code)).toContain(
        "stage_unavailable",
      );
    });

    it("publishes security scan stages without a provider (platform-internal scan workers)", async () => {
      const { res } = await createAndTryPublish({
        stages: [
          { id: "checkout", name: "Checkout", type: "SCM_CHECKOUT", provider: "gh-scm", config: {} },
          { id: "sast", name: "SAST", type: "SAST_SCAN", config: { repo: "hemas/payments" } },
          { id: "sca", name: "SCA", type: "SCA_SCAN", config: { repo: "hemas/payments" } },
          { id: "secrets", name: "Secrets", type: "SECRET_SCAN", config: { repo: "hemas/payments" } },
        ],
        connections: [{ from: "checkout", to: "sast" }, { from: "sast", to: "sca" }, { from: "sca", to: "secrets" }],
      });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("PUBLISHED");
    });

    it("rejects a security scan stage pointing at a non-scanning provider", async () => {
      const { res } = await createAndTryPublish({
        stages: [
          { id: "checkout", name: "Checkout", type: "SCM_CHECKOUT", provider: "gh-scm", config: {} },
          { id: "sast", name: "SAST", type: "SAST_SCAN", provider: "gh-ci", config: {} },
        ],
        connections: [{ from: "checkout", to: "sast" }],
      });
      expect(res.status).toBe(400);
      expect((res.body.error.details.issues as { code: string }[]).map((i) => i.code)).toContain(
        "provider_wrong_category",
      );
    });

    it("rejects missing, wrong-category and disabled providers at publish", async () => {
      const missing = await createAndTryPublish({
        stages: [{ id: "build", name: "Build", type: "BUILD", provider: "nope", config: {} }],
        connections: [],
      });
      expect(missing.res.status).toBe(400);
      expect(
        (missing.res.body.error.details.issues as { code: string }[]).map((i) => i.code),
      ).toContain("provider_missing");

      // A BUILD stage pointing at an SCM connector is the wrong category.
      const wrongCategory = await createAndTryPublish({
        stages: [{ id: "build", name: "Build", type: "BUILD", provider: "gh-scm", config: {} }],
        connections: [],
      });
      expect(wrongCategory.res.status).toBe(400);
      expect(
        (wrongCategory.res.body.error.details.issues as { code: string }[]).map((i) => i.code),
      ).toContain("provider_wrong_category");

      const disabled = await createAndTryPublish({
        stages: [{ id: "build", name: "Build", type: "BUILD", provider: "gh-ci-disabled", config: {} }],
        connections: [],
      });
      expect(disabled.res.status).toBe(400);
      expect(
        (disabled.res.body.error.details.issues as { code: string }[]).map((i) => i.code),
      ).toContain("provider_not_enabled");
    });

    it("rejects pipelines whose stages have no provider (external-CI-only execution)", async () => {
      const { res } = await createAndTryPublish({
        stages: [{ id: "build", name: "Build", type: "BUILD", config: {} }],
        connections: [],
      });
      expect(res.status).toBe(400);
      expect(
        (res.body.error.details.issues as { code: string }[]).map((i) => i.code),
      ).toContain("provider_missing");
    });
  });

  describe("duplication, archiving and removal", () => {
    it("duplicates as an independent DRAFT at version 0", async () => {
      const res = await api
        .post(`/api/v1/pipelines/${state.pipelineId}/duplicate`)
        .set(auth())
        .expect(201);
      expect(res.body.status).toBe("DRAFT");
      expect(res.body.version).toBe(0);
      expect(res.body.name).toBe("Release pipeline v2 (copy)");
      expect(res.body.id).not.toBe(state.pipelineId);

      // Mutating the copy must not affect the source definition.
      await api
        .patch(`/api/v1/pipelines/${res.body.id}`)
        .set(auth())
        .send({
          definition: {
            stages: [
              { id: "build", name: "Build", type: "BUILD", provider: "gh-ci" },
              { id: "extra", name: "Extra", type: "BUILD", provider: "gh-ci" },
            ],
            connections: [{ from: "build", to: "extra" }],
          },
        })
        .expect(200);
      const original = await api
        .get(`/api/v1/pipelines/${state.pipelineId}`)
        .set(auth())
        .expect(200);
      expect(original.body.definition.stages).toHaveLength(2);
    });

    it("archives a pipeline and blocks further edits and publishes", async () => {
      const archived = await api
        .post(`/api/v1/pipelines/${state.pipelineId}/archive`)
        .set(auth())
        .expect(200);
      expect(archived.body.status).toBe("ARCHIVED");

      await api
        .patch(`/api/v1/pipelines/${state.pipelineId}`)
        .set(auth())
        .send({ name: "Sneaky edit" })
        .expect(409);
      await api.post(`/api/v1/pipelines/${state.pipelineId}/publish`).set(auth()).expect(409);

      // Archived pipelines stay visible in the default list.
      const list = await api.get("/api/v1/pipelines").set(auth()).expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).toContain(state.pipelineId);
    });

    it("deletes a pipeline and hides it afterwards", async () => {
      await api.delete(`/api/v1/pipelines/${state.pipelineId}`).set(auth()).expect(204);
      await api.get(`/api/v1/pipelines/${state.pipelineId}`).set(auth()).expect(404);
      await expect(
        services.pipelines.get(tenantId, state.pipelineId, {
          id: "x",
          email: "admin@test.org",
          role: "SUPER_ADMIN",
        }),
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  describe("authorization and tenant isolation", () => {
    it("returns 404 for cross-tenant pipeline access (no existence leak)", async () => {
      const other = await db.tenants.create({ name: "Other", slug: "other" });
      const viaOtherTenant = await db.pipelines.findByTenantAndId(
        other.id,
        state.publishedPipelineId,
      );
      expect(viaOtherTenant).toBeNull();
      await expect(
        services.pipelines.get(other.id, state.publishedPipelineId, {
          id: "x",
          email: "admin@test.org",
          role: "SUPER_ADMIN",
        }),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        services.pipelines.publish(other.id, state.publishedPipelineId, {
          id: "x",
          email: "admin@test.org",
          role: "SUPER_ADMIN",
        }),
      ).rejects.toMatchObject({ status: 404 });
    });

    it("denies pipeline writes for a VIEWER but allows reads", async () => {
      const invite = await api
        .post("/api/v1/users/invite")
        .set(auth())
        .send({ email: "pipelineviewer@test.org", role: "VIEWER" })
        .expect(201);
      await request(app)
        .post("/api/v1/auth/accept-invite")
        .send({ token: invite.body.inviteToken, name: "Viewer User", password: PASSWORD })
        .expect(201);
      const viewerApi = agent(app);
      const login = await viewerApi
        .post("/api/v1/auth/login")
        .send({ email: "pipelineviewer@test.org", password: PASSWORD })
        .expect(200);
      const viewerToken = login.body.accessToken as string;

      await viewerApi
        .post("/api/v1/pipelines")
        .set("Authorization", `Bearer ${viewerToken}`)
        .send({ name: "Sneaky", definition: validDefinition({ scm: "gh-scm", ci: "gh-ci" }) })
        .expect(403);
      await viewerApi
        .patch(`/api/v1/pipelines/${state.publishedPipelineId}`)
        .set("Authorization", `Bearer ${viewerToken}`)
        .send({ name: "Sneaky" })
        .expect(403);
      await viewerApi
        .get("/api/v1/pipelines")
        .set("Authorization", `Bearer ${viewerToken}`)
        .expect(200);
      await viewerApi
        .get(`/api/v1/pipelines/${state.publishedPipelineId}`)
        .set("Authorization", `Bearer ${viewerToken}`)
        .expect(200);
    });

    it("rejects unauthenticated pipeline access", async () => {
      await request(app).get("/api/v1/pipelines").expect(401);
      await request(app)
        .post("/api/v1/pipelines")
        .send({ name: "X", definition: { stages: [{ id: "a", name: "A", type: "BUILD" }], connections: [] } })
        .expect(401);
    });
  });
});
