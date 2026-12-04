import express, { Router } from "express";
import { WebhookEventStatus } from "@premortem/shared";
import { ApiError, asyncHandler } from "../errors";
import { getLogger } from "../logger";
import { apiLimiter } from "../middleware/rateLimits";
import { EnqueueJob } from "../queue";
import { Db } from "../repos";
import { IntegrationService } from "../services/integrationService";

/**
 * GitHub webhook receiver (spec Step 6). Mounted BEFORE the authenticated
 * API chain: the HMAC-SHA256 signature over the raw body is the only trust
 * anchor — unverified payloads are rejected outright, duplicates are
 * acknowledged idempotently via the delivery-id unique index, and event
 * ingestion never blocks the acknowledgment.
 */
export function createWebhooksRouter(deps: {
  db: Db;
  integrations: IntegrationService;
  enqueue?: EnqueueJob;
}): Router {
  const router = Router();
  // Raw body is required for signature verification — parse JSON ourselves.
  router.use(express.raw({ type: "*/*", limit: "1mb" }));

  router.post(
    "/github/:integrationId",
    apiLimiter,
    asyncHandler(async (req, res) => {
      const integrationId = req.params.integrationId;
      const record = await deps.db.integrations.findById(integrationId);
      // Never reveal whether the id exists to unauthenticated callers.
      if (!record || !record.enabled) {
        throw ApiError.unauthorized("Webhook rejected: unknown or disabled integration");
      }
      if (record.category !== "SCM") {
        throw ApiError.unauthorized("Webhook rejected: integration is not an SCM connector");
      }

      const { instance } = await deps.integrations.loadInstance(record.tenantId, integrationId);
      const rawBody = req.body as Buffer;
      const signature = req.headers["x-hub-signature-256"];
      const signatureHeader = Array.isArray(signature) ? signature[0] : signature;

      let valid = false;
      try {
        if (instance.verifyWebhook) {
          valid = await instance.verifyWebhook(rawBody, signatureHeader);
        }
      } catch {
        valid = false;
      }
      if (!valid) {
        throw ApiError.unauthorized("Webhook signature verification failed");
      }

      const headers = Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : String(v ?? "")]),
      );
      const event = instance.parseWebhookEvent?.(headers, rawBody) ?? null;
      if (!event) {
        // Signed but unparseable — acknowledge and drop (never 500s the sender).
        res.json({ received: true, ignored: true });
        return;
      }

      const { record: webhookEvent, created } = await deps.db.webhookEvents.create({
        tenantId: record.tenantId,
        integrationId: record.id,
        eventType: event.eventType,
        deliveryId: event.deliveryId,
        status: "RECEIVED" as WebhookEventStatus,
        summary: summarize(event.eventType, event.payload),
        // Non-sensitive facts for trigger matching — never payload content.
        metadata: extractMetadata(event.eventType, event.payload),
      });

      if (created) {
        // Fire-and-forget: async processing must never block the acknowledgment.
        // The recovery sweep (worker) re-enqueues any event whose hand-off
        // failed or whose job was lost — bounded, recorded, never silent.
        if (deps.enqueue) {
          void deps
            .enqueue({
              queue: "scm-processing",
              data: {
                webhookEventId: webhookEvent.id,
                tenantId: record.tenantId,
                integrationId: record.id,
              },
            })
            .then(() =>
              deps.db.webhookEvents.markEnqueued(webhookEvent.id, new Date(), 1),
            )
            .catch((err: unknown) => {
              getLogger().warn(
                { err: (err as Error).message, webhookEventId: webhookEvent.id },
                "webhook enqueue failed (recovery sweep will retry it)",
              );
              void deps.db.webhookEvents.recordError(
                webhookEvent.id,
                `enqueue failed: ${err instanceof Error ? err.message : String(err)}`,
              );
            });
        }
      }

      res.json({
        received: true,
        duplicate: !created,
        eventType: event.eventType,
      });
    }),
  );

  return router;
}

/** Non-sensitive one-line summary — never code or credential content. */
function summarize(eventType: string, payload: unknown): string {
  const p = (payload ?? {}) as Record<string, unknown>;
  if (eventType === "push") {
    const ref = String(p.ref ?? "unknown ref");
    const commits = Array.isArray(p.commits) ? p.commits.length : 0;
    return `push to ${ref} (${commits} commits)`;
  }
  if (eventType === "pull_request") {
    const action = String(p.action ?? "updated");
    const pr = p.pull_request as Record<string, unknown> | undefined;
    return `pull_request ${action} #${String(pr?.number ?? "?")}`;
  }
  if (eventType === "pull_request_review") {
    const action = String(p.action ?? "updated");
    const pr = p.pull_request as Record<string, unknown> | undefined;
    return `pull_request_review ${action} #${String(pr?.number ?? "?")}`;
  }
  return eventType;
}

/**
 * Extracts repo/branch/commit facts from the GitHub payload for pipeline
 * trigger matching. Only tiny, non-sensitive fields — the full payload is
 * never persisted.
 */
function extractMetadata(
  eventType: string,
  payload: unknown,
): { repo?: string; branch?: string; commitSha?: string } {
  const p = (payload ?? {}) as Record<string, unknown>;
  const repository = p.repository as Record<string, unknown> | undefined;
  const meta: { repo?: string; branch?: string; commitSha?: string } = {};
  if (typeof repository?.full_name === "string") {
    meta.repo = repository.full_name;
  }
  if (eventType === "push") {
    const ref = String(p.ref ?? "");
    meta.branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref || undefined;
    if (typeof p.after === "string" && p.after.length >= 7) meta.commitSha = p.after;
    else if (typeof (p.head_commit as Record<string, unknown> | undefined)?.id === "string") {
      meta.commitSha = (p.head_commit as Record<string, unknown>).id as string;
    }
  } else if (eventType.startsWith("pull_request")) {
    const pr = p.pull_request as Record<string, unknown> | undefined;
    const head = pr?.head as Record<string, unknown> | undefined;
    if (typeof head?.ref === "string") meta.branch = head.ref;
    if (typeof head?.sha === "string") meta.commitSha = head.sha;
  }
  return meta;
}
