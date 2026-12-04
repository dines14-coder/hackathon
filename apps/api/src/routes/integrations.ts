import { Router } from "express";
import { z } from "zod";
import {
  integrationCreateSchema,
  integrationQuerySchema,
  integrationUpdateSchema,
  paginationSchema,
  toPagination,
  WEBHOOK_EVENT_STATUSES,
} from "@premortem/shared";
import { ConnectorError } from "@premortem/connectors";
import { ApiError, asyncHandler } from "../errors";
import { requirePermission } from "../middleware/authorize";
import { validate } from "../middleware/validation";
import { Db } from "../repos";
import { AuditService } from "../services/auditService";
import {
  IntegrationActor,
  IntegrationInstance,
  IntegrationService,
} from "../services/integrationService";

/** Translates connector failures into clean API errors (never 500s). */
export function mapConnectorError(err: unknown): ApiError {
  if (err instanceof ConnectorError) {
    switch (err.code) {
      case "AUTH_FAILED":
        return ApiError.unauthorized("The upstream provider rejected the configured credentials");
      case "CONFIG_INVALID":
        return ApiError.badRequest(err.message);
      case "NOT_FOUND":
        return ApiError.notFound("The upstream provider reports the resource as not found");
      case "RATE_LIMITED":
        return ApiError.tooManyRequests("The upstream provider rate-limited this request");
      case "TIMEOUT":
        return new ApiError(504, "UPSTREAM_TIMEOUT", err.message);
      case "WEBHOOK_INVALID":
        return ApiError.unauthorized("Webhook signature verification failed");
      case "CAPABILITY_UNSUPPORTED":
        return new ApiError(501, "CAPABILITY_UNSUPPORTED", err.message);
      case "UPSTREAM_ERROR":
        return new ApiError(502, "UPSTREAM_ERROR", err.message);
    }
  }
  return ApiError.badRequest(err instanceof Error ? err.message : "Connector operation failed");
}

const actorFrom = (req: { auth?: { userId: string; email: string; role: string } }): IntegrationActor => ({
  id: req.auth!.userId,
  email: req.auth!.email,
  role: req.auth!.role,
});

const repoQuery = z.object({
  repo: z.string().min(1).max(300),
  branch: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  query: z.string().max(200).optional(),
});

const dispatchBody = z.object({
  repo: z.string().min(1).max(300),
  workflowId: z.union([z.string(), z.number()]),
  ref: z.string().min(1).max(200),
  inputs: z.record(z.string().max(500)).optional(),
});

const cancelBody = z.object({ repo: z.string().min(1).max(300) });

const webhookEventQuery = z.object({
  status: z.enum(WEBHOOK_EVENT_STATUSES).optional(),
  integrationId: z.string().max(64).optional(),
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

export function createIntegrationsRouter(deps: {
  integrations: IntegrationService;
  audit: AuditService;
  db: Db;
}): Router {
  const router = Router();

  /** Requires an SCM-capable live instance (integration:read implied by route). */
  const withScm = async (req: { auth?: { tenantId: string }; params: { integrationId?: string } }) => {
    const { record, instance } = await deps.integrations.loadInstance(
      req.auth!.tenantId,
      req.params.integrationId!,
    );
    if (!instance.scm) {
      throw new ApiError(
        501,
        "CAPABILITY_UNSUPPORTED",
        `Connector ${record.connectorId} does not support SCM operations`,
      );
    }
    return { record, instance } as IntegrationInstance & { instance: { scm: NonNullable<typeof instance.scm> } };
  };

  const withCi = async (req: { auth?: { tenantId: string }; params: { integrationId?: string } }) => {
    const { record, instance } = await deps.integrations.loadInstance(
      req.auth!.tenantId,
      req.params.integrationId!,
    );
    if (!instance.ci) {
      throw new ApiError(
        501,
        "CAPABILITY_UNSUPPORTED",
        `Connector ${record.connectorId} does not support CI operations`,
      );
    }
    return { record, instance } as IntegrationInstance & { instance: { ci: NonNullable<typeof instance.ci> } };
  };

  // -------------------------------------------------------------------------
  // Marketplace catalog + integration CRUD
  // -------------------------------------------------------------------------

  router.get(
    "/catalog",
    requirePermission(deps.audit, "integration:read"),
    asyncHandler(async (_req, res) => {
      res.json({ items: deps.integrations.catalog() });
    }),
  );

  router.get(
    "/",
    requirePermission(deps.audit, "integration:read"),
    validate(integrationQuerySchema.merge(paginationSchema), "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof integrationQuerySchema> &
        z.infer<typeof paginationSchema>;
      const result = await deps.integrations.list(
        req.auth!.tenantId,
        toPagination(query),
        { q: query.q, category: query.category, status: query.status },
        actorFrom(req),
      );
      res.json(result);
    }),
  );

  router.post(
    "/",
    requirePermission(deps.audit, "integration:write"),
    validate(integrationCreateSchema, "body"),
    asyncHandler(async (req, res) => {
      const created = await deps.integrations.create(
        req.auth!.tenantId,
        req.body as z.infer<typeof integrationCreateSchema>,
        actorFrom(req),
      );
      res.status(201).json(created);
    }),
  );

  // -------------------------------------------------------------------------
  // Webhook event monitoring (A2.7): tenant-scoped visibility into received,
  // failed, delayed and unprocessed events. Only non-sensitive fields — the
  // payload is never persisted, so it can never leak here.
  // -------------------------------------------------------------------------

  router.get(
    "/webhook-events/stats",
    requirePermission(deps.audit, "integration:read"),
    asyncHandler(async (req, res) => {
      const counts = await deps.db.webhookEvents.countsByTenant(req.auth!.tenantId);
      res.json({ counts });
    }),
  );

  router.get(
    "/webhook-events",
    requirePermission(deps.audit, "integration:read"),
    validate(webhookEventQuery, "query"),
    asyncHandler(async (req, res) => {
      const query = req.query as unknown as z.infer<typeof webhookEventQuery>;
      const opts = toPagination({
        page: query.page ?? 1,
        pageSize: query.pageSize ?? 20,
      });
      const result = await deps.db.webhookEvents.listByTenant(req.auth!.tenantId, opts, {
        status: query.status,
        integrationId: query.integrationId,
      });
      res.json({
        items: result.items.map((e) => ({
          id: e.id,
          integrationId: e.integrationId,
          eventType: e.eventType,
          deliveryId: e.deliveryId,
          status: e.status,
          summary: e.summary,
          metadata: e.metadata,
          enqueueAttempts: e.enqueueAttempts ?? 0,
          enqueuedAt: e.enqueuedAt?.toISOString(),
          error: e.error,
          createdAt: e.createdAt.toISOString(),
          processedAt: e.processedAt?.toISOString(),
        })),
        page: Math.floor(opts.skip / opts.limit) + 1,
        pageSize: opts.limit,
        total: result.total,
      });
    }),
  );

  router.get(
    "/:integrationId",
    requirePermission(deps.audit, "integration:read"),
    asyncHandler(async (req, res) => {
      const dto = await deps.integrations.get(
        req.auth!.tenantId,
        req.params.integrationId,
        actorFrom(req),
      );
      res.json(dto);
    }),
  );

  router.patch(
    "/:integrationId",
    requirePermission(deps.audit, "integration:write"),
    validate(integrationUpdateSchema, "body"),
    asyncHandler(async (req, res) => {
      const dto = await deps.integrations.update(
        req.auth!.tenantId,
        req.params.integrationId,
        req.body as z.infer<typeof integrationUpdateSchema>,
        actorFrom(req),
      );
      res.json(dto);
    }),
  );

  router.delete(
    "/:integrationId",
    requirePermission(deps.audit, "integration:write"),
    asyncHandler(async (req, res) => {
      await deps.integrations.remove(
        req.auth!.tenantId,
        req.params.integrationId,
        actorFrom(req),
      );
      res.status(204).end();
    }),
  );

  router.post(
    "/:integrationId/test",
    requirePermission(deps.audit, "integration:write"),
    asyncHandler(async (req, res) => {
      const result = await deps.integrations.testConnection(
        req.auth!.tenantId,
        req.params.integrationId,
        actorFrom(req),
      );
      res.json(result);
    }),
  );

  router.post(
    "/:integrationId/enabled",
    requirePermission(deps.audit, "integration:write"),
    validate(z.object({ enabled: z.boolean() }), "body"),
    asyncHandler(async (req, res) => {
      const dto = await deps.integrations.setEnabled(
        req.auth!.tenantId,
        req.params.integrationId,
        (req.body as { enabled: boolean }).enabled,
        actorFrom(req),
      );
      res.json(dto);
    }),
  );

  router.get(
    "/:integrationId/health",
    requirePermission(deps.audit, "integration:read"),
    asyncHandler(async (req, res) => {
      const { instance } = await deps.integrations.loadInstance(
        req.auth!.tenantId,
        req.params.integrationId,
      );
      const health = await instance.getHealth();
      res.json({
        status: health.status,
        message: health.message,
        checkedAt: health.checkedAt.toISOString(),
      });
    }),
  );

  // -------------------------------------------------------------------------
  // SCM capability endpoints (GitHub SCM connector, spec Step 6)
  // -------------------------------------------------------------------------

  router.get(
    "/:integrationId/scm/repositories",
    requirePermission(deps.audit, "integration:read"),
    validate(repoQuery.pick({ query: true, page: true, pageSize: true }), "query"),
    asyncHandler(async (req, res) => {
      const { instance } = await withScm(req);
      try {
        const q = (req.query as { query?: string; page?: string; pageSize?: string });
        const result = await instance.scm.listRepositories({
          query: q.query,
          page: q.page ? Number(q.page) : undefined,
          pageSize: q.pageSize ? Number(q.pageSize) : undefined,
        });
        res.json(result);
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  router.get(
    "/:integrationId/scm/branches",
    requirePermission(deps.audit, "integration:read"),
    validate(repoQuery.pick({ repo: true }), "query"),
    asyncHandler(async (req, res) => {
      const { instance } = await withScm(req);
      try {
        const branches = await instance.scm.listBranches((req.query as { repo: string }).repo);
        res.json({ items: branches });
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  router.get(
    "/:integrationId/scm/commits",
    requirePermission(deps.audit, "integration:read"),
    validate(repoQuery.pick({ repo: true, branch: true, limit: true }), "query"),
    asyncHandler(async (req, res) => {
      const { instance } = await withScm(req);
      const q = req.query as { repo: string; branch?: string; limit?: string };
      try {
        const commits = await instance.scm.listCommits(q.repo, {
          branch: q.branch,
          limit: q.limit ? Number(q.limit) : undefined,
        });
        res.json({ items: commits });
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  router.get(
    "/:integrationId/scm/pulls/:number",
    requirePermission(deps.audit, "integration:read"),
    validate(repoQuery.pick({ repo: true }), "query"),
    asyncHandler(async (req, res) => {
      const { instance } = await withScm(req);
      try {
        const pr = await instance.scm.getPullRequest(
          (req.query as { repo: string }).repo,
          Number(req.params.number),
        );
        res.json(pr);
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  router.get(
    "/:integrationId/scm/pulls/:number/files",
    requirePermission(deps.audit, "integration:read"),
    validate(repoQuery.pick({ repo: true }), "query"),
    asyncHandler(async (req, res) => {
      const { instance } = await withScm(req);
      try {
        const files = await instance.scm.listChangedFiles(
          (req.query as { repo: string }).repo,
          Number(req.params.number),
        );
        res.json({ items: files });
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  // -------------------------------------------------------------------------
  // CI capability endpoints (GitHub Actions connector, spec Step 7)
  // -------------------------------------------------------------------------

  router.get(
    "/:integrationId/ci/workflows",
    requirePermission(deps.audit, "integration:read"),
    validate(repoQuery.pick({ repo: true }), "query"),
    asyncHandler(async (req, res) => {
      const { instance } = await withCi(req);
      try {
        const workflows = await instance.ci.listWorkflows((req.query as { repo: string }).repo);
        res.json({ items: workflows });
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  router.post(
    "/:integrationId/ci/dispatch",
    requirePermission(deps.audit, "pipeline:execute"),
    validate(dispatchBody, "body"),
    asyncHandler(async (req, res) => {
      const { instance } = await withCi(req);
      const body = req.body as z.infer<typeof dispatchBody>;
      try {
        const result = await instance.ci.triggerWorkflow(
          body.repo,
          body.workflowId,
          body.ref,
          body.inputs,
        );
        res.status(202).json(result);
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  router.get(
    "/:integrationId/ci/runs",
    requirePermission(deps.audit, "integration:read"),
    validate(repoQuery.pick({ repo: true, branch: true, limit: true }), "query"),
    asyncHandler(async (req, res) => {
      const { instance } = await withCi(req);
      const q = req.query as { repo: string; branch?: string; limit?: string };
      try {
        const runs = await instance.ci.listRuns(q.repo, {
          branch: q.branch,
          limit: q.limit ? Number(q.limit) : undefined,
        });
        res.json({ items: runs });
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  router.get(
    "/:integrationId/ci/runs/:runId",
    requirePermission(deps.audit, "integration:read"),
    validate(repoQuery.pick({ repo: true }), "query"),
    asyncHandler(async (req, res) => {
      const { instance } = await withCi(req);
      try {
        const run = await instance.ci.getRun(
          (req.query as { repo: string }).repo,
          Number(req.params.runId),
        );
        res.json(run);
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  router.get(
    "/:integrationId/ci/runs/:runId/jobs",
    requirePermission(deps.audit, "integration:read"),
    validate(repoQuery.pick({ repo: true }), "query"),
    asyncHandler(async (req, res) => {
      const { instance } = await withCi(req);
      try {
        const jobs = await instance.ci.getJobs(
          (req.query as { repo: string }).repo,
          Number(req.params.runId),
        );
        res.json({ items: jobs });
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  router.post(
    "/:integrationId/ci/runs/:runId/cancel",
    requirePermission(deps.audit, "pipeline:execute"),
    validate(cancelBody, "body"),
    asyncHandler(async (req, res) => {
      const { instance } = await withCi(req);
      try {
        await instance.ci.cancelRun(
          (req.body as { repo: string }).repo,
          Number(req.params.runId),
        );
        res.status(204).end();
      } catch (err) {
        throw mapConnectorError(err);
      }
    }),
  );

  return router;
}
