import mongoose from "mongoose";
import { connectorRegistry, HttpClient } from "@premortem/connectors";
import { createMongoDb } from "./db/repos";
import { connectToMongo } from "./db/mongo";
import { EnqueueJob } from "./queue";
import { Db } from "./repos";
import { EncryptedSecretStore } from "./security/secretStore";
import { AuditService } from "./services/auditService";
import { ExecutionService } from "./services/executionService";
import { IntegrationService } from "./services/integrationService";

/**
 * Worker-side bootstrap of the shared domain services (spec Task 5). The
 * worker reuses the exact same repositories, secret store, integration and
 * execution services as the API — there is no second code path for business
 * rules. Exposed through the `@premortem/api/worker-support` package export
 * so the worker never imports the Express app.
 */
export interface WorkerSupport {
  db: Db;
  audit: AuditService;
  integrations: IntegrationService;
  executions: ExecutionService;
  enqueue: EnqueueJob;
  close(): Promise<void>;
}

export async function buildWorkerSupport(opts: {
  mongoUri: string;
  /** Must match the API's SECRET_ENCRYPTION_KEY (credentials are shared). */
  secretEncryptionKey: string;
  /** Overridable connector HTTP transport (tests inject fakes). */
  httpFactory?: () => HttpClient;
  /** Queue producer, wired by the worker process itself. */
  enqueue?: EnqueueJob;
}): Promise<WorkerSupport> {
  await connectToMongo(opts.mongoUri);
  const db = createMongoDb();
  const audit = new AuditService(db);
  const integrations = new IntegrationService(
    db,
    connectorRegistry,
    new EncryptedSecretStore(db, opts.secretEncryptionKey),
    audit,
    opts.httpFactory,
  );
  const enqueue: EnqueueJob =
    opts.enqueue ??
    (async () => {
      throw new Error("worker support has no queue producer wired");
    });
  const executions = new ExecutionService(db, integrations, audit, enqueue);
  return {
    db,
    audit,
    integrations,
    executions,
    enqueue,
    close: async () => {
      await mongoose.connection.close().catch(() => undefined);
    },
  };
}

export type { EnqueueJob } from "./queue";
export { ExecutionService, MAX_SYNC_POLLS } from "./services/executionService";
