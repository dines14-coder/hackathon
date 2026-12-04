import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import type { Express } from "express";
import { createApp } from "../../app";
import { createLogger } from "../../logger";
import { Db } from "../../repos";
import { createFakeDb } from "../helpers/fakeDb";
import { testConfig } from "../helpers/testConfig";

createLogger("error");

const WEBHOOK_SECRET = "test-webhook-secret-123";

function sign(body: string, secret = WEBHOOK_SECRET): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

describe("GitHub webhook receiver (Phase 2)", () => {
  let db: Db;
  let app: Express;
  let integrationId = "";
  let tenantId = "";
  const enqueued: { queue: string; data: Record<string, unknown> }[] = [];

  beforeAll(async () => {
    db = createFakeDb();
    const created = createApp({
      db,
      config: testConfig(),
      enqueue: async (job) => {
        enqueued.push(job);
      },
    });
    app = created.app;

    const tenant = await db.tenants.create({ name: "Hemas", slug: "hemas" });
    tenantId = tenant.id;
    const integration = await created.services.integrations.create(
      tenantId,
      {
        connectorId: "github-scm",
        name: "Hemas GitHub",
        config: { organization: "hemas" },
        credentials: { token: "ghp_test_token", webhookSecret: WEBHOOK_SECRET },
      },
      { id: "u1", email: "admin@test.org", role: "SUPER_ADMIN" },
    );
    integrationId = integration.id;
  });

  const pushEvent = {
    ref: "refs/heads/main",
    commits: [{ id: "abc" }, { id: "def" }],
    pusher: { name: "octocat" },
  };

  it("ingests a valid signed push event, dedupes and enqueues once", async () => {
    const body = JSON.stringify(pushEvent);
    const res = await request(app)
      .post(`/api/v1/webhooks/github/${integrationId}`)
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "push")
      .set("X-GitHub-Delivery", "delivery-001")
      .set("X-Hub-Signature-256", sign(body))
      .send(body)
      .expect(200);
    expect(res.body).toEqual({ received: true, duplicate: false, eventType: "push" });

    const events = await db.webhookEvents.listByIntegration(integrationId, {
      skip: 0,
      limit: 10,
    });
    expect(events.total).toBe(1);
    expect(events.items[0].eventType).toBe("push");
    expect(events.items[0].summary).toBe("push to refs/heads/main (2 commits)");
    expect(events.items[0].status).toBe("RECEIVED");
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0].queue).toBe("scm-processing");
    expect(enqueued[0].data.integrationId).toBe(integrationId);

    // Same delivery id → idempotent acknowledgment, no duplicate record or job.
    const dup = await request(app)
      .post(`/api/v1/webhooks/github/${integrationId}`)
      .set("Content-Type", "application/json")
      .set("X-GitHub-Event", "push")
      .set("X-GitHub-Delivery", "delivery-001")
      .set("X-Hub-Signature-256", sign(body))
      .send(body)
      .expect(200);
    expect(dup.body.duplicate).toBe(true);
    const eventsAfter = await db.webhookEvents.listByIntegration(integrationId, {
      skip: 0,
      limit: 10,
    });
    expect(eventsAfter.total).toBe(1);
    expect(enqueued).toHaveLength(1);
  });

  it("rejects an unsigned or badly signed payload without persisting", async () => {
    const body = JSON.stringify(pushEvent);
    await request(app)
      .post(`/api/v1/webhooks/github/${integrationId}`)
      .set("X-GitHub-Event", "push")
      .set("X-GitHub-Delivery", "delivery-002")
      .send(body)
      .expect(401);

    await request(app)
      .post(`/api/v1/webhooks/github/${integrationId}`)
      .set("X-GitHub-Event", "push")
      .set("X-GitHub-Delivery", "delivery-003")
      .set("X-Hub-Signature-256", sign("different-body"))
      .send(body)
      .expect(401);

    await request(app)
      .post(`/api/v1/webhooks/github/${integrationId}`)
      .set("X-GitHub-Event", "push")
      .set("X-GitHub-Delivery", "delivery-004")
      .set("X-Hub-Signature-256", `sha256=${"0".repeat(64)}`)
      .send(body)
      .expect(401);

    const events = await db.webhookEvents.listByIntegration(integrationId, {
      skip: 0,
      limit: 10,
    });
    expect(events.total).toBe(1);
    expect(enqueued).toHaveLength(1);
  });

  it("never reveals integration existence to unauthenticated callers", async () => {
    await request(app)
      .post("/api/v1/webhooks/github/does-not-exist")
      .set("X-GitHub-Event", "push")
      .send("{}")
      .expect(401);
  });

  it("rejects webhooks for disabled and non-SCM integrations", async () => {
    // Disable the SCM integration.
    await db.integrations.update(integrationId, { enabled: false });
    const body = JSON.stringify(pushEvent);
    await request(app)
      .post(`/api/v1/webhooks/github/${integrationId}`)
      .set("X-GitHub-Event", "push")
      .set("X-GitHub-Delivery", "delivery-005")
      .set("X-Hub-Signature-256", sign(body))
      .send(body)
      .expect(401);
    await db.integrations.update(integrationId, { enabled: true });

    // A CI integration is not an SCM webhook target.
    const ci = await db.integrations.create({
      tenantId,
      connectorId: "github-ci",
      name: "CI",
      category: "CI",
      config: {},
      credentialKeys: ["token"],
      capabilities: [],
      status: "NOT_CONFIGURED",
      enabled: true,
      lastTest: null,
      lastError: null,
    });
    await request(app)
      .post(`/api/v1/webhooks/github/${ci.id}`)
      .set("X-GitHub-Event", "push")
      .set("X-Hub-Signature-256", sign(body))
      .send(body)
      .expect(401);
  });

  it("records a merge (pull_request closed + merged) event", async () => {
    const payload = {
      action: "closed",
      number: 42,
      pull_request: { number: 42, merged: true },
    };
    const body = JSON.stringify(payload);
    await request(app)
      .post(`/api/v1/webhooks/github/${integrationId}`)
      .set("X-GitHub-Event", "pull_request")
      .set("X-GitHub-Delivery", "delivery-006")
      .set("X-Hub-Signature-256", sign(body))
      .send(body)
      .expect(200);

    const events = await db.webhookEvents.listByIntegration(integrationId, {
      skip: 0,
      limit: 10,
    });
    const merge = events.items.find((e) => e.deliveryId === "delivery-006");
    expect(merge).toBeTruthy();
    expect(merge!.summary).toBe("pull_request closed #42");
  });

  it("acknowledges signed but unparseable bodies without crashing", async () => {
    const body = "{not-json";
    await request(app)
      .post(`/api/v1/webhooks/github/${integrationId}`)
      .set("X-GitHub-Event", "push")
      .set("X-GitHub-Delivery", "delivery-007")
      .set("X-Hub-Signature-256", sign(body))
      .send(body)
      .expect(200);
  });
});
